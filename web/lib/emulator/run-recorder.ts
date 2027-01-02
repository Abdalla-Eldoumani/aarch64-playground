/**
 * The run behind the machine on the page: its program, and what the student
 * gave it at which step. The emulator has no clock and no chance of its own, so
 * another machine that is given the same at the same steps makes the same run.
 * One such machine records it (recording.ts), and one goes to any step of it
 * and changes places with the machine on the page.
 *
 * The step counts, not only the order: a read takes what has been typed by
 * then, and one that finds nothing and waits is a step too. A run that is given
 * more is recorded again from its start, which costs less than keeping track.
 *
 * Two things the page's machine has are not in the log, both of a program that
 * has the terminal pane: the pane's size, and the four-hour budget.
 */

import { CHUNK_STEPS, yieldToEventLoop } from "@/lib/emulator/run-loop";

/** The longest drawing, in steps of the program. */
export const RECORDED_STEPS = 2_500;

/** How far past the step asked for a recording looks for the run's end, in
 *  steps of the machine: as far as one Run goes. */
export const LOOKED_AT_STEPS = 1_000_000;

/** Where a recording has how many of the program's steps were seen (recording.ts). */
const SEEN = 2;

/** The steps before a seek's end that Back can still take. */
const KEPT_STEPS = 128;

/** How long a turn lasts before everything else on the thread gets one. */
const TURN_MS = 10;

/** What one run's log may hold. A run given more, such as a game played for
 *  hours, is not made again. */
const MAX_LOG_BYTES = 16 * 1024 * 1024;
const ENTRY_BYTES = 100;

/** The emulator's own methods this needs, on either backend. */
export interface RunMachine {
  assemble_and_load(source: string): unknown;
  assemble_and_load_with_args(source: string, args: string[]): unknown;
  reset(): void;
  step(): unknown;
  run_until_break(steps: number): unknown;
  run_to(steps: number, depth: number, pc: number, lo?: number, hi?: number, into?: boolean): unknown;
  step_back(): unknown;
  push_stdin(text: string): void;
  push_stdin_interactive(text: string): void;
  close_stdin(): void;
  is_blocked(): boolean;
  upload_vfs_file(path: string, data: Uint8Array): boolean;
  put_back_vfs_file(path: string, data: Uint8Array): boolean;
  delete_vfs_file(path: string): boolean;
  take_changed_files(): string[];
  save_state(name: string): void;
  load_state(name: string): boolean;
  delete_state(name: string): boolean;
  set_snapshots_paused(paused: boolean): void;
  take_dirty_addrs(): Uint32Array;
  steps_taken(): number;
  follow(other: RunMachine): void;
  rewind(): void;
  record(skip: number, room: number, budget: number, limit: number): Uint32Array;
  trade(other: RunMachine): void;
}

/** What a student gives a run: input, the end of it, or a file, which null takes away. */
type Given = { text: string; typed: boolean } | { closes: true } | { path: string; data: Uint8Array | null };

/** Where a seek came to: short of its step when the run ends or waits before it. */
export interface SeekResult {
  step: number;
  error: string | null;
  error_line: number | null;
}

/** Why an ask for a recording or a seek came to nothing. */
export type Missed =
  /** No program is loaded. */
  | "none"
  /** The run was given more than is kept (MAX_LOG_BYTES), so it cannot be made again. */
  | "unkept"
  /** The page has asked again since, and that answer counts. */
  | "newer"
  /** Another program, a reset or a named save took the run's place. */
  | "changed"
  /** The emulator failed, as when its worker is gone. */
  | "failed";

interface Program {
  source: string;
  args: string[];
}

interface Run {
  program: Program;
  given: Array<Given & { at: number }>;
  /** How many of them the machine on the page has had: not all once it went back. */
  had: number;
  bytes: number;
}

type NoRun = "none" | "unkept";

const copyOf = (run: Run | NoRun): Run | NoRun =>
  typeof run === "string" ? run : { ...run, given: [...run.given] };

const bytesOf = (what: Given): number =>
  ENTRY_BYTES + ("text" in what ? what.text.length : "path" in what ? (what.data?.length ?? 0) : 0);

function hand(machine: RunMachine, what: Given): void {
  if ("closes" in what) machine.close_stdin();
  else if ("text" in what) {
    if (what.typed) machine.push_stdin_interactive(what.text);
    else machine.push_stdin(what.text);
  } else if (what.data) machine.upload_vfs_file(what.path, what.data);
  else machine.delete_vfs_file(what.path);
}

/** Gives `machine` what is due by its step, and answers how much of the log it
 *  has had then. One that `lands` at a read stands before the read's input. */
function giveDue(machine: RunMachine, { given }: Run, had: number, lands = false): number {
  while (had < given.length && given[had].at <= machine.steps_taken()) {
    if (lands && machine.is_blocked() && !("path" in given[had])) break;
    hand(machine, given[had++]);
  }
  return had;
}

/** A machine of the recorder's own, with the program it holds. */
class Spare {
  private machine: Promise<RunMachine> | null = null;
  private program: Program | null = null;

  constructor(private readonly make: Make) {}

  /** `loaded` is a machine whose last load was this program, when there is one. */
  async holding(program: Program, loaded: () => RunMachine | null): Promise<RunMachine> {
    const machine = await (this.machine ??= Promise.resolve(this.make()));
    if (this.program !== program) {
      const other = loaded();
      if (other) machine.follow(other);
      else machine.assemble_and_load_with_args(program.source, program.args);
      this.program = program;
    }
    return machine;
  }
}

type Make = () => RunMachine | Promise<RunMachine>;

/**
 * Keeps the run of `machine`, the one on the page, from here on: each of its
 * calls that starts a run, moves it or gives it something tells the recorder,
 * so neither backend has to. `make` makes the two machines of the recorder's own.
 */
export function keepRun(machine: RunMachine, make: Make): RunRecorder {
  const runs = new RunRecorder(machine, make);
  const after = <K extends keyof RunMachine>(
    name: K,
    tell: (answer: ReturnType<RunMachine[K]>, ...asked: Parameters<RunMachine[K]>) => void,
  ) => {
    const own = machine[name] as (...asked: unknown[]) => ReturnType<RunMachine[K]>;
    const told = (...asked: Parameters<RunMachine[K]>) => {
      const answer = own.apply(machine, asked);
      tell(answer, ...asked);
      return answer;
    };
    Object.assign(machine, { [name]: told });
  };
  const load = (answer: unknown, source: string, args: string[] = []) =>
    runs.loaded((answer as { success: boolean }).success ? { source, args } : null);
  after("assemble_and_load", load);
  after("assemble_and_load_with_args", load);
  after("reset", () => runs.loaded(null));
  after("step_back", () => runs.steppedBack());
  after("push_stdin", (_, text) => runs.gave({ text, typed: false }));
  after("push_stdin_interactive", (_, text) => runs.gave({ text, typed: true }));
  after("close_stdin", () => runs.gave({ closes: true }));
  after("upload_vfs_file", (isStored, path, data) => isStored && runs.gave({ path, data }));
  after("put_back_vfs_file", (isStored, path, data) => isStored && runs.gave({ path, data }));
  after("delete_vfs_file", (isRemoved, path) => isRemoved && runs.gave({ path, data: null }));
  after("save_state", (_, name) => runs.saved(name));
  after("load_state", (isThere, name) => isThere && runs.restored(name));
  after("delete_state", (_, name) => runs.forgot(name));
  // `step` takes no number, and does not mind one.
  for (const name of ["step", "run_until_break", "run_to"] as const) {
    const own = machine[name] as (steps: number, ...goal: unknown[]) => unknown;
    const go = (steps = 1, ...goal: unknown[]) =>
      runs.goOn(steps, (most) => own.call(machine, most, ...goal), name === "step");
    Object.assign(machine, { [name]: go });
  }
  return runs;
}

export class RunRecorder {
  private run: Run | NoRun = "none";
  /** What the page's machine loaded last: another program than the run's after a
   *  named save brought an older one back. */
  private last: Program | null = null;
  /** The page's machine is being given what the log has, which is not news. */
  private isHanding = false;
  private readonly saves = new Map<string, Run | NoRun>();
  private readonly spares: { record: Spare; seek: Spare };
  // Only the newest of each is made.
  private readonly asked = { record: 0, seek: 0 };
  /** Counts what happened to the log, for a job that is on its way through it. */
  private changes = 0;

  constructor(
    private readonly page: RunMachine,
    make: Make,
  ) {
    this.spares = { record: new Spare(make), seek: new Spare(make) };
  }

  /** The machine on the page holds this program at its start, or none. */
  loaded(program: Program | null): void {
    this.last = program;
    this.run = program ? { program, given: [], had: 0, bytes: 0 } : "none";
  }

  /** The machine on the page was given this. What an earlier try was given at
   *  a later step goes, since the run takes another way from here. */
  gave(what: Given): void {
    const { run } = this;
    if (typeof run === "string" || this.isHanding) return;
    this.changes++;
    for (const later of run.given.splice(run.had)) run.bytes -= bytesOf(later);
    run.given.push({ ...what, at: this.page.steps_taken() });
    run.had++;
    run.bytes += bytesOf(what);
    if (run.bytes > MAX_LOG_BYTES) this.run = "unkept";
  }

  /** The machine on the page took a step back. What was typed later stays in it,
   *  as if typed by this step; a file that came later went with the step. */
  steppedBack(): void {
    const { run, page } = this;
    if (typeof run === "string") return;
    const now = page.steps_taken();
    const had = run.given.slice(0, run.had);
    if (had.every(({ at }) => at <= now)) return;
    this.changes++;
    const kept = had
      .filter((given) => given.at <= now || !("path" in given))
      // Input that ends before the first step is a file's, and this was a console's.
      .map((given) => ({ ...given, at: Math.min(given.at, "closes" in given ? Math.max(1, now) : now) }));
    run.given = [...kept, ...run.given.slice(run.had)];
    run.had = kept.length;
    run.bytes = run.given.reduce((sum, given) => sum + bytesOf(given), 0);
  }

  saved(name: string): void {
    this.saves.set(name, copyOf(this.run));
  }

  restored(name: string): void {
    this.run = copyOf(this.saves.get(name) ?? "none");
  }

  forgot(name: string): void {
    this.saves.delete(name);
  }

  /** How many characters of the run's input the machine on the page has yet to
   *  come to: it went back, and gets them again at their steps. */
  get toCome(): number {
    const { run } = this;
    if (typeof run === "string") return 0;
    return run.given.slice(run.had).reduce((sum, given) => sum + ("text" in given ? given.text.length : 0), 0);
  }

  /** Takes the machine on the page on by `steps` at most: a machine that went
   *  back is given again, at its step, what the run was given there. A step that
   *  comes to a read `lands` there, as a seek does; a run goes on through it. */
  goOn<T>(steps: number, go: (steps: number) => T, lands: boolean): T {
    const { run, page } = this;
    if (typeof run === "string" || run.had === run.given.length) return go(steps);
    const handDue = (isLanding: boolean) => {
      this.isHanding = true;
      run.had = giveDue(page, run, run.had, isLanding);
      this.isHanding = false;
    };
    // It may stand at a read whose input was left out.
    handDue(false);
    const next = run.given[run.had];
    const result = go(next ? Math.min(steps, next.at - page.steps_taken()) : steps);
    handDue(lands);
    return result;
  }

  /**
   * The run as recording.ts reads it: from its start, or for a run longer than
   * the drawing the stretch with the machine's step `around` in its middle.
   */
  record(around = 0): Promise<Uint32Array | Missed> {
    return this.newest("record", async (run, machine, isOver) => {
      const pass = async (first: number, limits: number[]) => {
        machine.rewind();
        const made = await again(machine, run, isOver, (steps) => {
          const numbers = machine.record(first, RECORDED_STEPS, steps, limits[0]);
          if (numbers.length === 0) return null;
          if (limits.length === 1) return numbers;
          limits.shift();
          before = numbers[SEEN];
          return null;
        });
        return made && made.came;
      };
      // It stops at `around` once, to say how many steps of the program come before.
      let before = 0;
      const end = around + LOOKED_AT_STEPS;
      const whole = await pass(0, [around, end]);
      if (!whole || isOver()) return null;
      const first = Math.min(before - RECORDED_STEPS / 2, whole[SEEN] - RECORDED_STEPS);
      return first > 0 ? pass(first, [end]) : whole;
    });
  }

  /**
   * Puts the machine on the page at `step` of its own run, the machine's steps
   * counted, or at the run's end when that comes first. At a read that waited it
   * stands before the input it got there. A miss leaves it as it was.
   *
   * shortcut: every seek runs from the start, 0.13 s for a million steps here;
   * keep states on the way when a page goes back and forth in runs that long.
   */
  seek(step: number): Promise<SeekResult | Missed> {
    return this.newest("seek", async (run, spare, isOver) => {
      const { page } = this;
      const goTo = (to: number) => {
        spare.rewind();
        spare.set_snapshots_paused(true);
        // Due as the machine gets there. What is written up to where the page was
        // is no news to it, Back can take the last steps, and the page marks what
        // the very last one wrote.
        const marks: Array<[number, () => unknown]> = [
          [Math.min(page.steps_taken(), to), () => spare.take_changed_files()],
          [to - KEPT_STEPS, () => spare.set_snapshots_paused(false)],
          [to - 1, () => spare.take_dirty_addrs()],
        ];
        marks.sort(([a], [b]) => a - b);
        // Not steps_taken: a stop at the playground's limit counts here, as in a run.
        let at = 0;
        const markDue = () => {
          while (marks.length > 0 && marks[0][0] <= at) marks.shift()![1]();
        };
        return again(spare, run, isOver, (steps) => {
          markDue();
          const next = marks.length > 0 ? marks[0][0] : to;
          const went = spare.run_until_break(Math.max(0, Math.min(steps, next - at))) as RawRun;
          at += went.steps_executed;
          markDue();
          if (at < to && went.steps_executed > 0 && !went.halted) return null;
          return { step: at, error: went.error ?? null, error_line: went.error_line ?? null };
        });
      };
      let landed = await goTo(step);
      // A run that ends before `step` has its last steps before that end.
      if (landed && landed.came.step < step) landed = await goTo(landed.came.step);
      if (!landed || isOver()) return null;
      page.trade(spare);
      run.had = landed.had;
      return landed.came;
    });
  }

  /** What `make` makes of the run, on a machine of the recorder's own. When the
   *  student gives the program something meanwhile, it is made again with that. */
  private async newest<T>(
    job: "record" | "seek",
    make: (run: Run, machine: RunMachine, isOver: () => boolean) => Promise<T | null>,
  ): Promise<T | Missed> {
    const mine = ++this.asked[job];
    const { run } = this;
    if (typeof run === "string") return run;
    const missed = () => (this.asked[job] !== mine ? "newer" : this.run !== run ? "changed" : null);
    // Of the asks that stand in line, only the newest gets past this.
    await yieldToEventLoop();
    for (;;) {
      const why = missed();
      if (why) return why;
      const { changes } = this;
      const isOver = () => missed() !== null || this.changes !== changes;
      const machine = await this.spares[job].holding(run.program, () => (this.last === run.program ? this.page : null));
      const made = isOver() ? null : await make(run, machine, isOver);
      if (made !== null) return made;
    }
  }
}

/** Makes the run again on `machine`, which stands at its start, in turns: `go`
 *  takes it on by the steps it gets at most, and answers once it is where it was
 *  going. With the answer comes how much of the log it has had. */
async function again<T>(
  machine: RunMachine,
  run: Run,
  isOver: () => boolean,
  go: (steps: number) => T | null,
): Promise<{ came: T; had: number } | null> {
  let had = 0;
  let turn = performance.now();
  for (;;) {
    had = giveDue(machine, run, had);
    const due = had < run.given.length ? run.given[had].at - machine.steps_taken() : CHUNK_STEPS;
    const came = go(Math.min(CHUNK_STEPS, due));
    if (came !== null) return { came, had: giveDue(machine, run, had, true) };
    if (performance.now() - turn < TURN_MS) continue;
    await yieldToEventLoop();
    if (isOver()) return null;
    turn = performance.now();
  }
}

interface RawRun {
  steps_executed: number;
  halted: boolean;
  error?: string | null;
  error_line?: number | null;
}
