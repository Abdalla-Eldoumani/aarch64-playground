/**
 * Run one program to its end the way the server runs `./program args < input`:
 * the input is queued and then closed, so a read past it sees end of input
 * instead of waiting for a key. The practice checker grades hidden cases on
 * this, with a note of each stack rule a call broke, and the playground runs
 * its checks on it without them.
 * `runToPause` stops a frame exercise's program where its frame is to be drawn.
 */

import { wipedFault } from "@/lib/emulator/clobber-note";
import type { EmulatorInstance } from "@/lib/emulator/emulator";
import type { FrameNote, HiddenRunOutcome } from "@/lib/content/exercise-checker";
import { callDepth, type FrameLayoutPayload } from "@/lib/emulator/frame-data";
import { formatWord64 } from "@/lib/emulator/format-hex";
import { parseLineMap, pcToSourceLineFromMap } from "@/lib/emulator/line-map";
import { serverLast } from "@/lib/emulator/mistake";
import { CHUNK_STEPS, yieldToEventLoop } from "@/lib/emulator/run-loop";
import { registerUse, sharedRegisters } from "@/lib/emulator/shared-registers";
import { decodeFrameLayout, decodeFrames, hex, type FrameRow } from "@/lib/emulator/stack-frames";
import type { Workspace } from "@/lib/playground/file-map";

/** The machine methods a headless run needs; EmulatorInstance has them all. */
export type HeadlessMachine = Pick<
  EmulatorInstance,
  | "assembleAndLoadWithArgs"
  | "uploadVfsFile"
  | "pushStdin"
  | "closeStdin"
  | "runUntilBreak"
  | "isHalted"
  | "takeStdout"
  | "takeClobberNotes"
  | "getExitCode"
  | "getSp"
  | "getPc"
  | "getRegister"
  | "setRegister"
  | "getMemoryRange"
  | "frames"
  | "frameRows"
  | "frameLayout"
  | "getLineMap"
  | "setBreakpoint"
  | "clearAllBreakpoints"
>;

/**
 * One machine for every headless run on the page, made on first use. Each
 * assemble resets it, so runs cannot leak into each other, and a single
 * instance means repeated checks never pile up emulator memory.
 */
let shared: Promise<EmulatorInstance> | null = null;
let lastUse: Promise<void> = Promise.resolve();

function sharedMachine(): Promise<EmulatorInstance> {
  shared ??= import("@/lib/emulator/emulator")
    .then((m) => m.loadEmulator())
    .catch((error: unknown) => {
      // A failed load (offline, a stale chunk) must not stick for the page's life.
      shared = null;
      throw error;
    });
  return shared;
}

/**
 * Lend the page's headless machine to `use`. A run yields between slices and
 * a load resets the machine, so each use waits for the one before to end,
 * failed or not. The queue keeps no use's result alive.
 */
export function withHeadlessMachine<T>(use: (machine: HeadlessMachine) => Promise<T>): Promise<T> {
  const turn = lastUse.then(async () => use(await sharedMachine()));
  lastUse = turn.then(() => undefined, () => undefined);
  return turn;
}

/**
 * Steps one run may take. Every shipped reference solution needs well under a
 * million; the rest is room for a slower student approach, while a loop that
 * never ends gives up in a fraction of a second.
 */
export const HEADLESS_STEP_BUDGET = 5_000_000;

/** How long the runs hold the page before it gets a turn, and when it last had one: a check makes many short runs. */
const TURN_MS = 16;
let lastTurn = 0;

/**
 * Bytes checked above main's entry sp. That is the caller's frame on real
 * hardware; a local stored past the top of main's own frame lands here.
 */
const FRAME_GUARD_BYTES = 64;

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Stops one run's frame checks take: function entries, rets and returns, and
 * also sleeps, the fault that ends a run, the halt, and every `STEPS_A_STOP`
 * steps without one of these.
 *
 * shortcut: a long run is checked only in part: past these stops the rest of
 * the run goes unchecked; raise this if an exercise ever needs more.
 */
const MAX_FRAME_STOPS = 2_000;
const STEPS_A_STOP = 250_000;

/**
 * Broken rules one run keeps. Their key already makes a call broken inside a
 * loop one note, so this bounds the list for a program that breaks the rules
 * in many places. A register the program shares is kept beside them, once,
 * so that none ever takes a broken rule's place.
 */
const MAX_FRAME_NOTES = 8;

/** A `ret` through any register: the register sits in bits 5 to 9. */
const RET = 0xd65f0000;
const RET_MASK = 0xfffffc1f;

/** x19 to x28, then fp: what a call must hand back as it found them. */
const KEPT = [19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29];

/** A register as the loader leaves it. */
const ZERO = formatWord64(0n);

/**
 * The per-call frame checks, read from the call stack the frames view draws.
 * The run stops at each function's first instruction and each ret in it, and
 * at each return (a goal one call shallower than the last stop), until the
 * stops run out or a return goes to no caller or past its own, after which
 * the stack may be stale and nothing more is noted. A stop that enters a call
 * keeps x19 to x28 and fp; the stop where that call comes back to its call
 * site with sp where it began compares them. shared-registers.ts says which
 * changes the program shares. Null on a wasm build without the frames exports.
 *
 * `open` is the last stop that left a question: a call came back with a
 * register at the loader's 0 as it found it, and may have lost it all the same.
 */
function watchFrames(machine: HeadlessMachine) {
  const start = machine.frameRows();
  const payload = machine.frameLayout();
  const layout = payload && decodeFrameLayout(payload);
  if (!start || !layout) return null;
  const lines = parseLineMap(machine.getLineMap());
  const lineOf = (pc: number) => pcToSourceLineFromMap(pc, lines);
  // By exact entry, as the frames view names a call.
  const nameOf = (entry: number) => layout.functions.find((fn) => fn.entry === entry)?.name ?? hex(entry);
  // By the code it is in, as the frames view's cards name a line.
  const functionAt = (pc: number) => layout.functions.find((fn) => fn.entry <= pc && pc < fn.end)?.name ?? hex(pc);
  const program = new Map<number, number>();
  // Where the program starts, and the registers set there and in its other functions.
  const first = decodeFrames(start)?.frames[0]?.entry ?? 0;
  const setHere = new Set<number>();
  const setInCalls = new Set<number>();
  for (const fn of layout.functions) {
    machine.setBreakpoint(fn.entry);
    // A ret stop also reads a call into code no function starts at, which gets no entry stop.
    const code = machine.getMemoryRange(fn.entry, fn.end - fn.entry);
    const words = new DataView(code.buffer, code.byteOffset, code.byteLength);
    for (let at = 0; at + 4 <= code.byteLength; at += 4) {
      const word = words.getUint32(at, true);
      program.set(fn.entry + at, word);
      for (const register of registerUse(word).sets) (fn.entry === first ? setHere : setInCalls).add(register);
      if (((word & RET_MASK) >>> 0) === RET) machine.setBreakpoint(fn.entry + at);
    }
  }
  // A register that no instruction sets comes back from every call.
  const watched = KEPT.filter((register) => setHere.has(register) || setInCalls.has(register));
  const canLose = (register: number, entry: number) => register !== 29 && (setInCalls.has(register) || entry === first);
  const { isShared, untouched } = sharedRegisters(layout.functions, (pc) => program.get(pc) ?? null, first);

  const broken = new Map<string, FrameNote>();
  const shared = new Map<number, FrameNote>();
  const add = (note: FrameNote) => {
    const key = `${note.kind} ${note.fn} ${note.line} ${note.at} ${note.register}`;
    if (broken.size < MAX_FRAME_NOTES && !broken.has(key)) broken.set(key, note);
  };
  // Calls a stop saw entered, innermost last.
  const calls: { depth: number; row: FrameRow; kept: string[] }[] = [];
  const sameCall = (a: FrameRow, b: FrameRow | undefined) =>
    b !== undefined && a.entry === b.entry && a.callPc === b.callPc && a.spEntry === b.spEntry;
  let depth = callDepth(start);
  let stops = 0;
  let open: { steps: number; pc: number } | null = null;
  return {
    goal: () => (stops < MAX_FRAME_STOPS ? { depth: depth - 1 } : undefined),
    read(steps: number) {
      if (stops === MAX_FRAME_STOPS) return;
      stops += 1;
      const numbers = machine.frameRows();
      const snapshot = numbers && decodeFrames(numbers);
      if (snapshot?.badReturn) stops = MAX_FRAME_STOPS;
      if (stops === MAX_FRAME_STOPS) machine.clearAllBreakpoints();
      if (!numbers || !snapshot || snapshot.badReturn) return;
      depth = callDepth(numbers);
      const pc = machine.getPc();
      const sp = Number(machine.getSp());
      const inner = snapshot.frames.at(-1);

      let ended;
      while (calls.length > 0) {
        const top = calls[calls.length - 1];
        if (top.depth < depth || (top.depth === depth && sameCall(top.row, inner))) break;
        ended = calls.pop();
      }
      if (ended && ended.depth === depth + 1 && pc === ended.row.retAddr && sp === ended.row.spEntry) {
        const { row, kept } = ended;
        const fn = nameOf(row.entry);
        const line = lineOf(row.callPc);
        // Where the calls go back to. Past this one's own they need the whole call stack, which is asked for once, if at all.
        let waiting: FrameRow[] | undefined;
        const returns = function* () {
          yield pc;
          waiting ??= decodeFrames(machine.frames() ?? [])?.frames.reverse() ?? [];
          for (const { retAddr } of waiting) yield retAddr;
        };
        // The first function's own call, which this one is or was made inside of; past the cap it is not drawn.
        const outer = snapshot.frames[1] ?? row;
        const mayBeLoaders = (register: number) => outer.index !== 1 || untouched(register, outer.callPc);
        watched.forEach((register, i) => {
          if (machine.getRegister(register) === kept[i]) {
            if (kept[i] === ZERO && canLose(register, row.entry) && mayBeLoaders(register)) open = { steps, pc };
          } else if (register === 29) add({ kind: "fpChanged", fn, line });
          else if (!isShared(register, row.entry, returns())) add({ kind: "callee", fn, line, register });
          else if (!shared.has(register)) shared.set(register, { kind: "callee", fn, line, register, shared: true });
        });
      }

      for (const row of snapshot.frames) {
        if (row.spEntry % 16 === 0 && !row.fpHit && !row.lrHit) continue;
        const fn = nameOf(row.entry);
        const line = row.index > 0 ? lineOf(row.callPc) : null;
        if (row.spEntry % 16 !== 0) add({ kind: "sp", fn, line, by: functionAt(row.callPc) });
        // The machine records only a write that left the saved word changed.
        if (row.fpHit) add({ kind: "fp", fn, line, at: lineOf(row.fpHit.pc), by: functionAt(row.fpHit.pc) });
        if (row.lrHit) add({ kind: "lr", fn, line, at: lineOf(row.lrHit.pc), by: functionAt(row.lrHit.pc) });
      }

      if (inner && inner.index > 0 && pc === inner.entry && sp === inner.spEntry && (calls.at(-1)?.depth ?? 0) < depth) {
        calls.push({ depth, row: inner, kept: watched.map((register) => machine.getRegister(register)) });
      }
    },
    notes: () => [...broken.values(), ...shared.values()],
    open: () => open,
  };
}

/**
 * What x19 to x28 hold when a run looks for frame notes a second time. Each
 * is its own value, so a register put back from another's slot shows, and
 * each fits a w register, so one saved as a w register still comes back.
 */
const TELLTALES = KEPT.filter((register) => register < 29).map((register) => [register, 0x5a5a0000n + BigInt(register)] as const);

/**
 * `files` (name to text) go into the file system after the load, as a normal
 * run's seed files do. `notes` collects the frame notes.
 * `ws` holds the files `source` was joined from, for a fault that names a line.
 *
 * The loader leaves x19 to x28 at 0, where one that a function loses or puts
 * back from the wrong place looks kept. So when a run that kept every rule had
 * such a call, it is made again with a value in each of them, up to the last
 * of these calls, and its notes come first. A program that reads one it never
 * set goes another way on that second run: then the first run's notes stand.
 * The outcome is always the first run's, as the student saw it.
 */
export async function runHeadless(
  machine: HeadlessMachine,
  source: string,
  args: string[],
  stdin: string | undefined,
  files: Record<string, string> = {},
  notes = false,
  ws: Workspace = { main: source, extras: [] },
): Promise<HiddenRunOutcome> {
  const { outcome, open } = await runOnce(machine, source, args, stdin, files, notes, ws);
  if (!open || !outcome.finished || outcome.error !== null || outcome.frameNotes.some((note) => !note.shared)) return outcome;
  const again = await runOnce(machine, source, args, stdin, files, notes, ws, { registers: TELLTALES, steps: open.steps });
  const sameWay = again.steps === open.steps && again.pc === open.pc && outcome.stdout.startsWith(again.outcome.stdout);
  if (!sameWay) return outcome;
  const { frameNotes } = again.outcome;
  const later = outcome.frameNotes.filter(({ register }) => !frameNotes.some((note) => note.shared && note.register === register));
  return { ...outcome, frameNotes: [...frameNotes, ...later] };
}

async function runOnce(
  machine: HeadlessMachine,
  source: string,
  args: string[],
  stdin: string | undefined,
  files: Record<string, string>,
  notes: boolean,
  ws: Workspace,
  start: { registers: readonly (readonly [number, bigint])[]; steps: number } = { registers: [], steps: HEADLESS_STEP_BUDGET },
): Promise<{ outcome: HiddenRunOutcome; steps: number; pc: number; open: { steps: number; pc: number } | null }> {
  const loaded = machine.assembleAndLoadWithArgs(source, args);
  if (!loaded.success) {
    const outcome: HiddenRunOutcome = {
      assembleError: serverLast(loaded.error ?? "the program did not assemble"),
      error: null,
      errorLine: null,
      finished: false,
      stdout: "",
      exitCode: null,
      stackBalanced: null,
      frameIntact: true,
      frameNotes: [],
    };
    return { outcome, steps: 0, pc: 0, open: null };
  }
  for (const [register, value] of start.registers) machine.setRegister(register, value);
  // The load emptied the file system.
  const encoder = new TextEncoder();
  for (const [name, body] of Object.entries(files)) machine.uploadVfsFile(name, encoder.encode(body));
  if (stdin) machine.pushStdin(stdin);
  machine.closeStdin();

  // main returns to whatever lr held at entry, so a halt there is a return
  // from main, and only then does the final sp say anything about its frame.
  const entrySp = BigInt(machine.getSp());
  const returnAddress = BigInt(machine.getRegister(30));
  const guardAddress = Number(entrySp);
  const guardBefore = machine.getMemoryRange(guardAddress, FRAME_GUARD_BYTES).slice();

  let error: string | null = null;
  let errorLine: number | null = null;
  let steps = 0;
  let sinceStop = 0;
  const watch = notes ? watchFrames(machine) : null;
  try {
    while (!machine.isHalted() && error === null && steps < start.steps) {
      if (performance.now() - lastTurn >= TURN_MS) {
        await yieldToEventLoop();
        lastTurn = performance.now();
      }
      const length = Math.min(CHUNK_STEPS, start.steps - steps);
      const chunk = machine.runUntilBreak(length, watch?.goal());
      error = chunk.error;
      errorLine = chunk.error_line;
      steps += chunk.steps_executed;
      sinceStop += chunk.steps_executed;
      const stopped = chunk.hit_breakpoint || chunk.reached || chunk.bad_return || chunk.halted || error !== null;
      if (stopped || chunk.steps_executed < length || sinceStop >= STEPS_A_STOP) {
        watch?.read(steps);
        sinceStop = 0;
      }
      // A chunk that made no progress without halting cannot make any later
      // either, so it ends the run rather than spinning until the budget.
      if (chunk.steps_executed === 0 && !chunk.halted) break;
    }
  } finally {
    // The machine is shared: the next run on it must go straight through.
    if (watch) machine.clearAllBreakpoints();
  }

  const finished = machine.isHalted();
  const pc = machine.getPc();
  const returnedFromMain = finished && BigInt(pc) === returnAddress;
  const outcome: HiddenRunOutcome = {
    assembleError: null,
    error: error && serverLast(wipedFault(error, errorLine, machine.takeClobberNotes(), ws)?.error ?? error),
    errorLine,
    finished,
    stdout: machine.takeStdout(),
    exitCode: machine.getExitCode(),
    stackBalanced: returnedFromMain ? BigInt(machine.getSp()) === entrySp : null,
    frameIntact: sameBytes(guardBefore, machine.getMemoryRange(guardAddress, FRAME_GUARD_BYTES)),
    frameNotes: watch?.notes() ?? [],
  };
  return { outcome, steps, pc, open: watch?.open() ?? null };
}

/** What the frames view draws from, read at a frame exercise's pause. */
export interface PausedMachine {
  frames: number[];
  layout: FrameLayoutPayload;
  sp: number;
  fp: number;
  pc: number;
}

/**
 * Run `source` until it is about to run line `pause.line` for the
 * `pause.hit`th time, and read the call stack there. Null when the program
 * does not assemble, never gets there, or the wasm build cannot draw frames.
 */
export async function runToPause(
  machine: HeadlessMachine,
  source: string,
  pause: { line: number; hit: number },
): Promise<PausedMachine | null> {
  if (!machine.assembleAndLoadWithArgs(source, []).success) return null;
  machine.closeStdin();
  const at = parseLineMap(machine.getLineMap()).lineToAddr.get(pause.line);
  if (at === undefined) return null;
  machine.setBreakpoint(at);
  try {
    let hits = 0;
    let steps = 0;
    while (!machine.isHalted() && steps < HEADLESS_STEP_BUDGET) {
      const slice = machine.runUntilBreak(Math.min(CHUNK_STEPS, HEADLESS_STEP_BUDGET - steps));
      if (slice.error !== null || slice.steps_executed === 0) return null;
      steps += slice.steps_executed;
      if (slice.hit_breakpoint && slice.pc === at && ++hits === pause.hit) {
        const frames = machine.frames();
        const layout = machine.frameLayout();
        if (!frames || !layout) return null;
        const [sp, fp] = [machine.getSp(), machine.getRegister(29)].map(Number);
        return { frames, layout, sp, fp, pc: machine.getPc() };
      }
      if (!slice.hit_breakpoint) await yieldToEventLoop();
    }
    return null;
  } finally {
    machine.clearAllBreakpoints();
  }
}
