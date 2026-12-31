/**
 * A recorded run as a page reads it: what every step of the program did, to
 * draw them all at once and to say each in words. The numbers come from the
 * crate (emulator/src/record.rs) as one array, which crosses from the worker
 * without a copy; every column here is a view of it.
 *
 * Two counts, and they are never mixed. A step of the page is one instruction of
 * the program, with the library call it makes and the wait for input in it:
 * `step`, `first`, `count` and `total` count those. The machine counts its own,
 * more of them, and every `ran` is that count: what the hub's `stepCount` shows,
 * what `seek` takes and what a stored bookmark holds. `ranAt` and `stepAt` go
 * from the one to the other.
 */

// By value from record.rs; its test wasm_codes.rs holds them equal.
const HEADER = 16;
const STEP_FIELDS = 10;
const END_EXITED = 1;
const END_FAULT = 2;
const END_WALL = 3;
const END_INPUT = 4;
const END_TERMINAL = 5;
const END_LIMIT = 6;

export type RecordingEnd =
  /** The program ended, by main's return or an exit. */
  | "exited"
  /** A mistake stopped it: a fault, a bad jump, a stack that ran out. */
  | "fault"
  /** The playground's own limit on instructions or on output did. */
  | "wall"
  /** It waits for input. With the input, the run is recorded again. */
  | "input"
  /** It took the terminal over (raw mode), and is not drawn from there on. */
  | "terminal"
  /** It is longer than what is looked at, or never ends. */
  | "limit";

const ENDS: Record<number, RecordingEnd> = {
  [END_EXITED]: "exited",
  [END_FAULT]: "fault",
  [END_WALL]: "wall",
  [END_INPUT]: "input",
  [END_TERMINAL]: "terminal",
  [END_LIMIT]: "limit",
};

export interface Recording {
  end: RecordingEnd;
  exitCode: number | null;
  /** The machine's words for a fault or a wall. */
  message: string | null;
  /** The editor line the run stands at in the end, or the one its fault
   *  names; null inside a library call and after the program's end. */
  line: number | null;
  pc: number;
  /** The length of the run, in steps of the program and in the machine's. Null
   *  when nobody knows it: the run goes on past what was looked at ("limit"), or
   *  past where the terminal has it ("terminal"). */
  total: number | null;
  ran: number | null;
  /** How far it was looked at, in both: its whole length when that is known, and
   *  otherwise what it is longer than. */
  seen: number;
  seenRan: number;
  /** The number of the first step recorded, from 0, and how many there are:
   *  a run longer than the drawing has only a stretch of it recorded. */
  first: number;
  count: number;
  /** One entry a step. `lines` has 0 where the program has no line map (one
   *  without a directive), `flags` holds NZCV after the step. */
  lines: Uint32Array;
  pcs: Uint32Array;
  rans: Uint32Array;
  depths: Uint32Array;
  flags: Uint32Array;
  /** Every register before the first step, low and high half: x0 to x30, sp,
   *  then v0 to v31; and NZCV. */
  registersBefore: BigUint64Array;
  flagsBefore: number;
  /** For each kind, where the entries of each step end. */
  ends: { registers: Uint32Array; memory: Uint32Array; texts: Uint32Array };
  /** How many runs of bytes a step wrote that are not kept, and 1 where code that
   *  is not the program's ran in it. */
  dropped: Uint32Array;
  calls: Uint32Array;
  /** Which register each write was to, and its old and new halves. */
  registers: Uint32Array;
  values: BigUint64Array;
  /** Address, length and place in `bytes`; stream, length and place. */
  memory: Uint32Array;
  texts: Uint32Array;
  bytes: Uint8Array;
}

export interface RecordedStep {
  line: number | null;
  pc: number;
  ran: number;
  /** How many calls deep it is, main's own steps at 1. */
  depth: number;
  flagsBefore: number;
  flags: number;
  /** What it wrote, xN as N, sp as 31, vN as 32 + N, a write that changed
   *  nothing too; of a library call only what changed. */
  registers: Array<{ register: number; before: bigint; now: bigint }>;
  /** Runs of bytes as the step left them: at most 16, and the first 64 bytes
   *  of each. `length` is the true one. */
  memory: Array<{ address: number; length: number; bytes: Uint8Array }>;
  /** How many more it wrote. */
  dropped: number;
  /** Code that is not the program's ran in this step, and part of what it wrote
   *  is that code's: the call a `bl` makes, the sort that a comparator's `ret`
   *  goes back to, the exit that main's goes to. */
  calls: boolean;
  /** What it printed, input the console echoes included: the first 256 bytes
   *  of each text, with its true length. */
  texts: Array<{ stream: "stdout" | "stderr"; length: number; bytes: Uint8Array }>;
}

/** What the crate keeps of one run of bytes, and of one text. */
const MAX_RUN_BYTES = 64;
const MAX_TEXT_BYTES = 256;

export function readRecording(numbers: Uint32Array): Recording {
  const [end, count, seen, seenRan, pc, line, hasExited, exitCode, firstWords, flagsBefore] = numbers;
  const [writes, memoryWords, textWords, byteCount, messageBytes, first] = numbers.subarray(10);
  let at = HEADER;
  const words = (length: number) => numbers.subarray(at, (at += length));
  const halves = (length: number) => {
    const { buffer, byteOffset } = words(length);
    return new BigUint64Array(buffer, byteOffset, length / 2);
  };
  const registersBefore = halves(firstWords);
  const values = halves(writes * 8);
  const columns = Array.from({ length: STEP_FIELDS }, () => words(count));
  const registers = words(writes);
  const memory = words(memoryWords);
  const texts = words(textWords);
  const kept = new Uint8Array(numbers.buffer, numbers.byteOffset + at * 4, byteCount + messageBytes);
  const goesOn = end === END_LIMIT || end === END_TERMINAL;
  return {
    end: ENDS[end],
    exitCode: hasExited ? exitCode | 0 : null,
    message: messageBytes ? new TextDecoder().decode(kept.subarray(byteCount)) : null,
    line: line || null,
    pc,
    total: goesOn ? null : seen,
    ran: goesOn ? null : seenRan,
    seen,
    seenRan,
    first,
    count,
    lines: columns[0],
    pcs: columns[1],
    rans: columns[2],
    depths: columns[3],
    flags: columns[4],
    ends: { registers: columns[5], memory: columns[6], texts: columns[7] },
    dropped: columns[8],
    calls: columns[9],
    registersBefore,
    flagsBefore,
    registers,
    values,
    memory,
    texts,
    bytes: kept.subarray(0, byteCount),
  };
}

/** The machine's count once the program has made `step` steps, which is what
 *  `seek` takes to stand there. Null outside the stretch that is recorded. */
export function ranAt({ first, count, rans, seen, seenRan }: Recording, step: number): number | null {
  return rans[step - first] ?? (step === seen && step === first + count ? seenRan : null);
}

/** The step the machine is in at its own count `ran`, the way back from `ranAt`:
 *  one more than its number once it is over. Null outside the stretch, and past
 *  what was seen of a run that goes on. */
export function stepAt({ first, count, rans, seen, seenRan, total }: Recording, ran: number): number | null {
  const next = rans.findIndex((at) => at > ran);
  if (next > 0) return first + next - 1;
  if (next === 0 || count === 0 || (total === null && ran > seenRan)) return null;
  if (first + count === seen && ran >= seenRan) return seen;
  return first + count === seen || ran === rans[count - 1] ? first + count - 1 : null;
}

/** Step `i` of a recording, counted from its first one. */
export function recordedStep(recording: Recording, i: number): RecordedStep {
  const { lines, pcs, rans, depths, flags, ends, dropped, calls, registers, values, memory, texts, bytes } = recording;
  const each = <T>(to: Uint32Array, read: (k: number) => T): T[] => {
    const from = i ? to[i - 1] : 0;
    return Array.from({ length: to[i] - from }, (_, k) => read(from + k));
  };
  const whole = (at: number) => values[at] | (values[at + 1] << 64n);
  const kept = (part: Uint32Array, k: number, most: number) => {
    const [, length, at] = part.subarray(k * 3);
    return { length, bytes: bytes.subarray(at, at + Math.min(length, most)) };
  };
  return {
    line: lines[i] || null,
    pc: pcs[i],
    ran: rans[i],
    depth: depths[i],
    flagsBefore: i ? flags[i - 1] : recording.flagsBefore,
    flags: flags[i],
    registers: each(ends.registers, (k) => ({
      register: registers[k],
      before: whole(k * 4),
      now: whole(k * 4 + 2),
    })),
    memory: each(ends.memory, (k) => ({ address: memory[k * 3], ...kept(memory, k, MAX_RUN_BYTES) })),
    dropped: dropped[i],
    calls: calls[i] === 1,
    texts: each(ends.texts, (k) => ({
      stream: texts[k * 3] === 1 ? "stdout" : "stderr",
      ...kept(texts, k, MAX_TEXT_BYTES),
    })),
  };
}
