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

/** Where a recording has the length of the run (recording.ts). */
const TOTAL = 2;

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
  upload_vfs_file(path: string, data: Uint8Array): boolean;
  delete_vfs_file(path: string): boolean;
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

interface Program {
  source: string;
  args: string[];
}

interface Run {
  program: Program;
  given: Array<Given & { at: number }>;
  /** How many of them the machine on the page has had: not all once it went back. */
  had: number;
  /** How many of them it had at the page's last seek. */
  sought: number;
  bytes: number;
}

const copyOf = (run: Run | null | undefined): Run | null => (run ? { ...run, given: [...run.given] } : null);

function hand(machine: RunMachine, what: Given): void {
  if ("closes" in what) machine.close_stdin();
  else if ("text" in what) {
    if (what.typed) machine.push_stdin_interactive(what.text);
    else machine.push_stdin(what.text);
  } else if (what.data) machine.upload_vfs_file(what.path, what.data);
  else machine.delete_vfs_file(what.path);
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
  after("delete_vfs_file", (isRemoved, path) => isRemoved && runs.gave({ path, data: null }));
  after("save_state", (_, name) => runs.saved(name));
  after("load_state", (isThere, name) => isThere && runs.restored(name));
  after("delete_state", (_, name) => runs.forgot(name));
  // `step` takes no number, and does not mind one.
  for (const name of ["step", "run_until_break", "run_to"] as const) {
    const own = machine[name] as (steps: number, ...goal: unknown[]) => unknown;
    const go = (steps = 1, ...goal: unknown[]) => runs.goOn(steps, (most) => own.call(machine, most, ...goal));
    Object.assign(machine, { [name]: go });
  }
  return runs;
}

export class RunRecorder {
  private run: Run | null = null;
  /** What the page's machine loaded last: another program than the run's after a
   *  named save brought an older one back. */
  private last: Program | null = null;
  /** The page's machine is being given what the log has, which is not news. */
  private isHanding = false;
  private readonly saves = new Map<string, Run | null>();
  private readonly spares: { record: Spare; seek: Spare };
  // Only the newest of each is made, and none once the run is another one.
  private readonly asked = { record: 0, seek: 0 };
  private changes = 0;

  constructor(
    private readonly page: RunMachine,
    make: Make,
  ) {
    this.spares = { record: new Spare(make), seek: new Spare(make) };
  }

  /** The machine on the page holds this program at its start, or none. */
  loaded(program: Program | null): void {
    this.changes++;
    this.last = program;
    this.run = program && { program, given: [], had: 0, sought: 0, bytes: 0 };
  }

  /** The machine on the page was given this. What an earlier try was given at
   *  a later step goes, since the run takes another way from here. */
  gave(what: Given): void {
    const { run } = this;
    if (!run || this.isHanding) return;
    this.changes++;
    run.given.length = run.had;
    run.sought = Math.min(run.sought, run.had);
    run.given.push({ ...what, at: this.page.steps_taken() });
    run.had++;
    run.bytes += ENTRY_BYTES + ("text" in what ? what.text.length : "path" in what ? (what.data?.length ?? 0) : 0);
    if (run.bytes > MAX_LOG_BYTES) this.run = null;
  }

  /** The machine on the page took steps back, and what it was given in them is
   *  not in it any more: the program asks for it again. But what a seek gave it
   *  stays in the run, and comes again at its step. */
  steppedBack(): void {
    const { run } = this;
    if (!run) return;
    this.countHad(run);
    const kept = Math.max(run.had, run.sought);
    if (kept === run.given.length) return;
    this.changes++;
    run.given.length = kept;
  }

  saved(name: string): void {
    this.saves.set(name, copyOf(this.run));
  }

  restored(name: string): void {
    this.changes++;
    this.run = copyOf(this.saves.get(name));
  }

  forgot(name: string): void {
    this.saves.delete(name);
  }

  /** Takes the machine on the page on by `steps` at most: a machine that went
   *  back is given again, at its step, what the run was given there. */
  goOn<T>(steps: number, go: (steps: number) => T): T {
    const { run, page } = this;
    if (!run || run.had === run.given.length) return go(steps);
    const result = go(Math.min(steps, run.given[run.had].at - page.steps_taken()));
    this.isHanding = true;
    while (run.had < run.given.length && run.given[run.had].at <= page.steps_taken()) hand(page, run.given[run.had++]);
    this.isHanding = false;
    return result;
  }

  /**
   * The run as recording.ts reads it: from its start, or for a run longer than
   * the drawing the stretch with the machine's step `around` in its middle.
   * Null when there is no run, or the run changed or was asked for again
   * before this came.
   */
  async record(around = 0): Promise<Uint32Array | null> {
    const { run } = this;
    if (!run) return null;
    const isOver = this.watch("record");
    const machine = await this.spares.record.holding(run.program, () => this.loadedWith(run));
    if (isOver()) return null;
    const pass = (first: number, limits: number[]) => {
      machine.rewind();
      return this.again(machine, run, isOver, (steps) => {
        const numbers = machine.record(first, RECORDED_STEPS, steps, limits[0]);
        if (numbers.length === 0) return null;
        if (limits.length === 1) return numbers;
        limits.shift();
        before = numbers[TOTAL];
        return null;
      });
    };
    // It stops at `around` once, to say how many steps of the program come before.
    let before = 0;
    const end = around + LOOKED_AT_STEPS;
    const whole = await pass(0, [around, end]);
    if (!whole || isOver()) return null;
    const first = Math.min(before - RECORDED_STEPS / 2, whole[TOTAL] - RECORDED_STEPS);
    return first > 0 ? pass(first, [end]) : whole;
  }

  /**
   * Puts the machine on the page at `step` of its own run, the machine's steps
   * counted. Null, with the machine as it was, when there is no run or another
   * act came first.
   *
   * shortcut: every seek runs from the start, 0.13 s for a million steps here;
   * keep states on the way when a page goes back and forth in runs that long.
   */
  async seek(step: number): Promise<SeekResult | null> {
    const { run, page } = this;
    if (!run) return null;
    const isOver = this.watch("seek");
    // Of the seeks that stand in line, only the newest gets past this.
    await yieldToEventLoop();
    if (isOver()) return null;
    const spare = await this.spares.seek.holding(run.program, () => this.loadedWith(run));
    if (isOver()) return null;
    spare.rewind();
    spare.set_snapshots_paused(true);
    // Not steps_taken: a stop at the playground's limit counts here, as in a run.
    let at = 0;
    const result = await this.again(spare, run, isOver, (steps) => {
      const left = Math.max(0, step - at);
      // Back can take the last steps, and the page marks what the last one wrote.
      const after = left > KEPT_STEPS ? KEPT_STEPS : left > 1 ? 1 : 0;
      if (left <= KEPT_STEPS) spare.set_snapshots_paused(false);
      if (left === 1) spare.take_dirty_addrs();
      const went = spare.run_until_break(Math.min(steps, left - after)) as RawRun;
      at += went.steps_executed;
      if (at < step && went.steps_executed > 0 && !went.halted) return null;
      return { step: at, error: went.error ?? null, error_line: went.error_line ?? null };
    });
    if (!result || isOver()) return null;
    page.trade(spare);
    this.countHad(run);
    run.sought = run.given.length;
    return result;
  }

  private countHad(run: Run): void {
    run.had = run.given.filter((given) => given.at <= this.page.steps_taken()).length;
  }

  private loadedWith({ program }: Run): RunMachine | null {
    return this.last === program ? this.page : null;
  }

  private watch(job: "record" | "seek"): () => boolean {
    const mine = ++this.asked[job];
    const { changes } = this;
    return () => this.asked[job] !== mine || this.changes !== changes;
  }

  /** Makes the run again on `machine`, which stands at its start, in turns:
   *  `go` takes it on by the steps it gets at most, and answers once it is
   *  where it was going. */
  private async again<T>(
    machine: RunMachine,
    { given }: Run,
    isOver: () => boolean,
    go: (steps: number) => T | null,
  ): Promise<T | null> {
    let next = 0;
    const handDue = () => {
      while (next < given.length && given[next].at <= machine.steps_taken()) hand(machine, given[next++]);
    };
    let turn = performance.now();
    for (;;) {
      handDue();
      const due = next < given.length ? given[next].at - machine.steps_taken() : CHUNK_STEPS;
      const done = go(Math.min(CHUNK_STEPS, due));
      if (done) {
        handDue();
        return done;
      }
      if (performance.now() - turn < TURN_MS) continue;
      await yieldToEventLoop();
      if (isOver()) return null;
      turn = performance.now();
    }
  }
}

interface RawRun {
  steps_executed: number;
  halted: boolean;
  error?: string | null;
  error_line?: number | null;
}
