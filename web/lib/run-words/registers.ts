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
 * scrolls.
 */

import { FP, LR, registerOf, SP, V0, type Register } from "@/lib/run-words/program";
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
}

export interface RegisterGroup {
  title: "Your variables" | "Arguments and results" | "Scratch" | "Frame";
  rows: RegisterRow[];
}

type File = "x" | "d";

/** The registers the program names and the ones the lines that ran use, each in the widest form it has there. */
function registersUsed(run: RunTrace, file: File): Map<number, Register> {
  const used = new Map<number, Register>();
  const note = (text: string) => {
    for (const [word] of text.matchAll(/(?<![\w.$'"])[a-z]+\d*/gi)) {
      const register = registerOf(word);
      if (register?.number == null || register.number > SP !== (file === "d")) continue;
      if ((used.get(register.number)?.bits ?? 0) < register.bits) used.set(register.number, register);
    }
  };
  for (const register of run.text.registerNames(run.text.lineCount).values()) note(register);
  const lines = new Set(Array.from({ length: run.count }, (_, i) => run.line(i)));
  for (const line of lines) for (const { text } of run.text.instruction(line)?.operands ?? []) note(text);
  return used;
}

const known = new WeakMap<RunTrace, Partial<Record<File, Map<number, Register>>>>();

/** After step `i` of the recording, or before all of it for -1. `file` is x or d, the panel's two views. */
export function registerGroups(run: RunTrace, i: number, file: File = "x"): RegisterGroup[] {
  let files = known.get(run);
  if (!files) known.set(run, (files = {}));
  const used = (files[file] ??= registersUsed(run, file));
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
    };
  };
  // A recording that starts later than the run has not seen the first writes.
  const isSeen = (number: number) => run.recording.first > 0 || run.writerBefore(number, i + 1) >= 0;
  const rows = (from: number, to: number, test: (number: number) => boolean) =>
    [...used.values()]
      .filter(({ number }) => number! >= base + from && number! <= base + to && test(number!))
      .sort((a, b) => a.number! - b.number!)
      .map(row);
  const names = new Set([...run.text.registerNames(run.text.lineCount)].map(([, text]) => registerOf(text)?.number));
  const isNamed = (number: number) => number !== FP && number !== LR && names.has(number);
  const isKept = (number: number) => (file === "x" ? number > 18 && number < FP : number > 39 && number < 48);
  const frame = [FP, LR, SP].map((number) => row({ number, bits: 64, lanes: null }));
  const groups: RegisterGroup[] = [
    { title: "Your variables", rows: rows(0, 31, (number) => isNamed(number) || (isKept(number) && isSeen(number))) },
    { title: "Arguments and results", rows: rows(0, 7, (number) => !isNamed(number) && isSeen(number)) },
    { title: "Scratch", rows: rows(8, 31, (number) => !isNamed(number) && !isKept(number) && number < (base ? 64 : FP) && isSeen(number)) },
    { title: "Frame", rows: file === "x" ? frame : [] },
  ];
  return groups.filter((group) => group.rows.length > 0);
}

const isLost = (run: RunTrace, number: number, i: number) => run.isLost(number, i) && !run.isCopied(number, i);

/** A value as the list shows it: an address by its name alone, lr by the line it goes back to. */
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
  return reading.isAddress ? reading.label : `${reading.isRounded ? "\u2248" : ""}${reading.text}`;
}
