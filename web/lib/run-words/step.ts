/**
 * One step of a run with its line read, and the forms most sentences take. The
 * files beside this one hold the patterns (math.ts, memory.ts, flow.ts,
 * calls.ts); words.ts says which instruction has which.
 */

import { SP, type Operand, type Register } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";
import { character, floatOf, hex, integer, number, readingOf, type Reading } from "@/lib/run-words/values";

/** Three lines of 28 characters in the machine column. */
export const LONGEST_SENTENCE = 84;
export const LONGEST_LABEL = 24;

export interface StepWords {
  sentence: string;
  /** "" beside a step that has nothing to show. */
  label: string;
}

/** Null when the step is not what the pattern is for, and `x9 = 42` stands. */
export type Pattern = (step: Step) => StepWords | null;

export class Step {
  readonly op: string;
  /** Operand 0 is the first one written. */
  readonly operands: Operand[];

  constructor(
    readonly run: RunTrace,
    readonly i: number,
  ) {
    ({ op: this.op, operands: this.operands } = run.instruction(i) ?? { op: "", operands: [] });
  }

  /** An operand as the student wrote it, without the # of a number. */
  name(k: number): string {
    return this.operands[k]?.written.replace(/^#/, "") ?? "";
  }

  text(k: number): string {
    return this.operands[k]?.text.replace(/^#/, "") ?? "";
  }

  register(k: number): Register | null {
    return this.operands[k]?.register ?? null;
  }

  /** The bits of the register the first operand names. */
  get width(): number {
    return this.register(0)?.bits ?? 64;
  }

  /** NZCV as the step found it. */
  get flags(): number {
    const { flags, flagsBefore } = this.run.recording;
    return this.i ? flags[this.i - 1] : flagsBefore;
  }

  /** What operand `k` was worth as the step began: a register's value or an immediate's. */
  before(k: number): Reading | null {
    const [register, text] = [this.register(k), this.text(k)];
    if (register) return readingOf(this.run, register, this.i);
    const value = this.run.text.constant(text);
    if (value === null) {
      const float = /^-?[\d.]+(?:e[-+]?\d+)?$/i.test(text) ? Number(text) : null;
      return float === null ? null : { ...integer(0n), text: number(float), label: number(float), value: float };
    }
    const letter = this.isLetter(k) ? character(value) : null;
    return { ...integer(value), ...(letter && { text: letter, label: letter }) };
  }

  /** Operand `k` as a float instruction reads it. */
  float(k: number): Reading | null {
    const register = this.register(k);
    if (register) return floatOf(this.run, register, this.i);
    const given = this.before(k);
    return given && { ...given, value: Number(given.value) };
  }

  /** What register operand `k` held once the step was over. */
  after(k = 0): Reading {
    const register = this.register(k);
    return register ? readingOf(this.run, register, this.i + 1) : integer(0n);
  }

  /** The bits of the first operand's register once the step was over. */
  bitsAfter(): bigint {
    const to = this.register(0);
    return to ? this.run.read(to, this.i + 1) : 0n;
  }

  /** The value of operand `k` with what the next one does to it (`lsl 2`, `sxtw`). */
  amount(k: number): bigint | null {
    return this.run.amount(this.text(k), this.operands[k + 1]?.text, this.i, this.register(k));
  }

  /** Operand `k` is a character constant. */
  isLetter(k: number): boolean {
    return /^'(?:\\.|[^\\])'?$/.test(this.text(k));
  }

  /** The library function the step calls, "" for a system call or one through a register, null for no call out. */
  callee(): string | null {
    return this.op === "svc" ? "" : this.run.libraryCall(this.i);
  }
}

/** The sentence with something said in passing, ` (13 shifted right by 2)`, where that does not make it too long. */
export function withAside(aside: string, say: (aside: string) => StepWords | null): StepWords | null {
  const full = aside ? say(` (${aside})`) : null;
  return full && full.sentence.length <= LONGEST_SENTENCE ? full : say("");
}

/** How many of an instruction's first operands it writes. */
export function destinations(op: string): number {
  if (/^(?:st|cm[np]|tst|fcmp|f?ccm|[ct]bn?z|ret|svc|nop|brk|b(?:$|\.|l|r|eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ge|gt|lt|le))/.test(op)) return 0;
  return /^ldn?p/.test(op) ? 2 : 1;
}

/** The name a result goes under: `v0` for `v0.4s`, whose lanes the value shows. */
export const bare = (name: string): string => name.replace(/\.\d*[bhsd]$/i, "");

export const isBetween = ({ isRounded }: Reading): string => (isRounded ? "\u2248" : "=");

/** `total_r = 11 + 5 = 16`: how the value was made, then the value. */
export function made(step: Step, how = "", result = step.after()): StepWords {
  const said = [bare(step.name(0)), ...(how ? ["=", how] : []), isBetween(result), result.text];
  return { sentence: said.join(" "), label: result.label };
}

export const bytes = (count: bigint | number): string => `${count} byte${Number(count) === 1 ? "" : "s"}`;

export function stackMoves({ run, i }: Step): StepWords {
  const by = BigInt.asIntN(64, run.held(SP, i + 1) - run.held(SP, i));
  if (by === 0n) return { sentence: "sp stays where it is", label: "" };
  return { sentence: `sp moves ${by < 0n ? "down" : "up"} ${bytes(by < 0n ? -by : by)}`, label: hex(run.held(SP, i + 1)) };
}

/** Whether an answer worked out is what the register then held, at the register's width. */
export const isAnswer = (step: Step, answer: bigint): boolean => BigInt.asUintN(step.width, answer) === step.bitsAfter();

/** A sum and its answer, `2147483647 + 1, which wraps to −2147483648` for one the register has no room for. */
export function madeBy(step: Step, sum: string, exact: bigint, result = step.after()): StepWords | null {
  if (!isAnswer(step, exact)) return null;
  if (BigInt.asIntN(step.width, exact) === exact || result.value === exact) return made(step, sum, result);
  return { sentence: `${step.name(0)} = ${sum}, which wraps to ${result.text}`, label: result.label };
}
