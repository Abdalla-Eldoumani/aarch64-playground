/**
 * The registers a program uses, in the groups a page lists them in, as they
 * stand after a step of its recorded run. Which ones, and in what order:
 *
 * - "Your variables" are the ones the program gives a name, from the start of
 *   the run, and x19 to x28 (d8 to d15) without a name once they are written.
 * - "Arguments and results" are x0 to x7 (d0 to d7), "Scratch" the rest, each
 *   from the step that first writes it. A register the program's own text never
 *   mentions is left out, however many of them a library call overwrites.
 * - "Frame" is fp, lr and sp, always.
 *
 * Within a group they go by number, so a row never moves, and one that is there
 * stays to the end of the run. Nothing is dropped when there are many: the list
 * scrolls. `listRoom` says ahead how long it gets.
 */

import { regionFor } from "@/lib/emulator/memory-map";
import { FP, LR, registerOf, SP, V0, type ProgramText, type Register } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";
import { hex, readingOf } from "@/lib/run-words/values";

export interface RegisterRow {
  /** As a recording numbers it: xN is N, sp 31, vN 32 + N. */
  register: number;
  /** "w19": in the width the program uses it. */
  plain: string;
  /** What the student calls it, null for one without a name here. */
  name: string | null;
  value: string;
  /** What it was before the step. */
  was: string;
  hasChanged: boolean;
  /** A call was allowed to destroy it, and nothing has been written since. */
  isLost: boolean;
  wasLost: boolean;
  /** All its bits, for the hex. */
  bits: bigint;
  wasBits: bigint;
  /** It holds an address, by where the value came from: a number may look like one. */
  isAddress: boolean;
}

export interface RegisterGroup {
  title: "Your variables" | "Arguments and results" | "Scratch" | "Frame";
  rows: RegisterRow[];
}

/** The length of a list: its rows, and the titles over its groups. */
export interface ListRoom {
  rows: number;
  titles: number;
}

type File = "x" | "d";

/** The registers the program names and the ones `lines` use, each in the widest form it has there. */
function registersUsed(run: RunTrace, file: File, lines: Iterable<number>): Map<number, Register> {
  const used = new Map<number, Register>();
  const note = (text: string) => {
    for (const [word] of text.matchAll(/(?<![\w.$'"])[a-z]+\d*/gi)) {
      const register = registerOf(word);
      if (register?.number == null || register.number > SP !== (file === "d")) continue;
      if ((used.get(register.number)?.bits ?? 0) < register.bits) used.set(register.number, register);
    }
  };
  for (const register of run.text.registerNames(run.text.lineCount).values()) note(register);
  for (const line of lines) for (const { text } of run.text.instruction(line)?.operands ?? []) note(text);
  return used;
}

const linesThatRan = (run: RunTrace) => new Set(Array.from({ length: run.count }, (_, i) => run.line(i)));

/** The registers in their groups, each group by number: of the ones without a name here, those that `isSeen` lets in. */
function grouped(run: RunTrace, file: File, used: Map<number, Register>, isSeen: (number: number) => boolean) {
  const base = file === "x" ? 0 : V0;
  const among = (from: number, to: number, test: (number: number) => boolean) =>
    [...used.values()]
      .filter(({ number }) => number! >= base + from && number! <= base + to && test(number!))
      .sort((a, b) => a.number! - b.number!);
  const names = new Set([...run.text.registerNames(run.text.lineCount)].map(([, text]) => registerOf(text)?.number));
  const isNamed = (number: number) => number !== FP && number !== LR && names.has(number);
  const isKept = (number: number) => (file === "x" ? number > 18 && number < FP : number > 39 && number < 48);
  const frame: Register[] = file === "x" ? [FP, LR, SP].map((number) => ({ number, bits: 64, lanes: null })) : [];
  const groups: { title: RegisterGroup["title"]; registers: Register[] }[] = [
    { title: "Your variables", registers: among(0, 31, (number) => isNamed(number) || (isKept(number) && isSeen(number))) },
    { title: "Arguments and results", registers: among(0, 7, (number) => !isNamed(number) && isSeen(number)) },
    { title: "Scratch", registers: among(8, 31, (number) => !isNamed(number) && !isKept(number) && number < (base ? 64 : FP) && isSeen(number)) },
    { title: "Frame", registers: frame },
  ];
  return groups.filter((group) => group.registers.length > 0);
}

const rooms = new WeakMap<ProgramText, ListRoom>();

/**
 * How long the longer of the two lists is as the program ends, with a row for
 * the pc: a column made for it stands still at every step. Worked out once for
 * a program, whatever its input does to later runs. Of one that is not recorded
 * from its start to its end, every register that its text mentions counts.
 */
export function listRoom(run: RunTrace): ListRoom {
  let room = rooms.get(run.text);
  if (!room) {
    const { total, end } = run.recording;
    const isWhole = run.count === total && end !== "input";
    const lines = isWhole ? linesThatRan(run) : Array.from({ length: run.text.lineCount }, (_, at) => at + 1);
    const isSeen = (number: number) => !isWhole || run.writerBefore(number, run.count) >= 0;
    const [x, d] = (["x", "d"] as const).map((file) => {
      const groups = grouped(run, file, registersUsed(run, file, lines), isSeen);
      const rows = groups.reduce((sum, { registers }) => sum + registers.length, file === "x" ? 1 : 0);
      return { rows, titles: groups.length };
    });
    room = x.rows + x.titles >= d.rows + d.titles ? x : d;
    rooms.set(run.text, room);
  }
  return room;
}

const known = new WeakMap<RunTrace, Partial<Record<File, Map<number, Register>>>>();

/** After step `i` of the recording, or before all of it for -1. `file` is x or d, the panel's two views. */
export function registerGroups(run: RunTrace, i: number, file: File = "x"): RegisterGroup[] {
  let files = known.get(run);
  if (!files) known.set(run, (files = {}));
  const used = (files[file] ??= registersUsed(run, file, linesThatRan(run)));
  const base = file === "x" ? 0 : V0;
  const line = i < 0 ? run.line(0) : run.line(i);

  const row = (register: Register): RegisterRow => {
    const number = register.number!;
    return {
      register: number,
      plain: number === SP ? "sp" : `${register.bits === 32 ? (base ? "s" : "w") : file}${number - base}`,
      name: number === FP ? "fp" : number === LR ? "lr" : run.nameOf(number, register.bits, line),
      value: valueOf(run, register, i + 1),
      was: valueOf(run, register, Math.max(i, 0)),
      hasChanged: i >= 0 && run.wrote(number, i) && run.held(number, i) !== run.held(number, i + 1),
      isLost: isLost(run, number, i + 1),
      wasLost: isLost(run, number, Math.max(i, 0)),
      bits: run.held(number, i + 1),
      wasBits: run.held(number, Math.max(i, 0)),
      isAddress: register.bits === 64 && number <= SP && !run.isLost(number, i + 1) && run.addressName(number, i + 1) !== null,
    };
  };
  // A recording that starts later than the run has not seen the first writes.
  const isSeen = (number: number) => run.recording.first > 0 || run.writerBefore(number, i + 1) >= 0;
  return grouped(run, file, used, isSeen).map(({ title, registers }) => ({ title, rows: registers.map(row) }));
}

const isLost = (run: RunTrace, number: number, i: number) => run.isLost(number, i) && !run.isCopied(number, i);

/** A value as the list shows it: an address in the data by its name alone, one in the stack, whose slot the page
 *  names beside it, as it is, and lr by the line it goes back to. */
function valueOf(run: RunTrace, register: Register, i: number): string {
  const { number, bits } = register;
  if (isLost(run, number!, i)) return "lost in the call";
  if (number === LR) {
    const at = Number(run.held(LR, i));
    const isLibrary = run.text.program.regions.some(({ name, start, end }) => name === "host stubs" && at >= start && at < end);
    const depth = run.recording.depths[Math.min(i, run.count - 1)];
    return run.text.program.lineLabel(at) ?? (!isLibrary ? hex(run.held(LR, i)) : depth === 1 ? "exit" : "the library");
  }
  const reading = readingOf(run, bits === 128 ? { ...register, bits: 64 } : register, i);
  if (reading.isAddress && regionFor(Number(reading.value), run.text.program.regions)?.name === "stack") return hex(run.held(number!, i));
  return reading.isAddress ? reading.label : `${reading.isRounded ? "\u2248" : ""}${reading.text}`;
}
