/**
 * The words of a recorded run: one short sentence for each step, and the few
 * characters the drawing writes beside its dot. Pure, and made step by step as
 * a page asks for them, so a long run costs nothing before it is seen.
 *
 * What a sentence may say:
 * - The names are those on the step's own line, as the student wrote them. An
 *   address has the name of the instruction that made it (trace.ts). Where that
 *   is not known the plain register, brackets or address stand.
 * - The numbers are the recording's (values.ts has a rule for each kind). How a
 *   result was made, by a sum, a comparison, a conversion, a choice or a copy,
 *   is worked out again from them. When that does not come to what the register
 *   or the flags then held (the line is not what the words took it for) the
 *   sentence is only `x9 = 42` or `sets the flags`.
 * - "because 9 > 4" is said when that comparison set the flags last and agrees
 *   with them (flow.ts); otherwise the flags themselves are the reason.
 * - A register that holds only what a library call left in it is said to be
 *   lost, whatever is done with it, and so is a copy of one.
 * - No full stop, and none longer than three lines of the machine column.
 *
 * Text out of a program is data in it, whatever it holds: a page writes these
 * strings as text, never as markup.
 *
 * Only a lazy chunk may import this folder: the alias reader and the call
 * card's escapes it uses come with the pages' larger modules.
 */

import { recordedStep, type Recording } from "@/lib/emulator/recording";
import { call, comeBack, systemCall, textOf } from "@/lib/run-words/calls";
import { branchIf, branchOnBit, branchOnZero, compare, compareIf, conditionOf, jump, select, test } from "@/lib/run-words/flow";
import {
  acrossLanes,
  addressOf,
  addWithCarry,
  arithmetic,
  bitField,
  convert,
  floatChange,
  floatMath,
  floatMove,
  floatMultiplyAdd,
  highHalf,
  inReverse,
  leadingZeros,
  logic,
  move,
  moveKeep,
  multiplyAdd,
  negate,
  not,
  pageOf,
  shift,
  widen,
} from "@/lib/run-words/math";
import { lanes, load, pair, store } from "@/lib/run-words/memory";
import { LR, registerOf, SP, V0, type ProgramText, type Register } from "@/lib/run-words/program";
import {
  bare,
  bytes,
  destinations,
  isBetween,
  LONGEST_LABEL,
  LONGEST_SENTENCE,
  made,
  stackMoves,
  Step,
  type Pattern,
  type StepWords,
} from "@/lib/run-words/step";
import { RunTrace } from "@/lib/run-words/trace";
import { hex, readingOf } from "@/lib/run-words/values";

export { LONGEST_LABEL, LONGEST_SENTENCE, type StepWords };

const doesNothing: Pattern = () => ({ sentence: "does nothing", label: "" });

const PATTERNS = new Map(
  (
    [
      ["add adds sub subs mul sdiv udiv smull umull", arithmetic],
      ["madd msub smaddl smsubl umaddl umsubl", multiplyAdd],
      ["umulh smulh", highHalf],
      ["adc adcs", addWithCarry],
      ["neg negs", negate],
      ["and ands orr eor bic bics orn eon", logic],
      ["mvn", not],
      ["clz", leadingZeros],
      ["rbit", inReverse("bits", 1)],
      ["rev", inReverse("bytes", 8)],
      ["lsl lsr asr ror lslv lsrv asrv rorv", shift],
      ["ubfx sbfx ubfiz sbfiz bfi", bitField],
      ["sxtb sxth sxtw uxtb uxth uxtw", widen],
      ["mov movz movn", move],
      ["movk", moveKeep],
      ["adr", (step) => (step.run.labelMade(step.i) ? addressOf(step, step.text(1)) : null)],
      ["adrp", pageOf],
      ["ldr ldrb ldrh ldrsb ldrsh ldrsw ldur ldurb ldurh ldursb ldursh ldursw", load],
      ["str strb strh stur sturb sturh", store],
      ["ldp stp ldpsw ldnp stnp", pair],
      ["ld1 st1", lanes],
      ["cmp cmn fcmp fcmpe", compare],
      ["tst", test],
      ["ccmp ccmn fccmp", compareIf],
      ["csel csinc csinv csneg cset csetm cinc cinv cneg fcsel", select],
      ["b br", jump],
      ["cbz cbnz", branchOnZero],
      ["tbz tbnz", branchOnBit],
      ["bl blr", call],
      ["ret", comeBack],
      ["svc", systemCall],
      ["nop", doesNothing],
      ["fmov", floatMove],
      ["fadd fsub fmul fdiv", floatMath],
      ["fmadd fmsub", floatMultiplyAdd],
      ["fneg fabs fsqrt", floatChange],
      ["fcvt scvtf ucvtf fcvtzs fcvtzu fcvtns fcvtnu fcvtas fcvtau fcvtms fcvtmu fcvtps fcvtpu", convert],
      ["addv umaxv uminv smaxv sminv faddp", acrossLanes],
    ] as Array<[string, Pattern]>
  ).flatMap(([ops, pattern]) => ops.split(" ").map((op) => [op, pattern] as const)),
);

/** Everything the words need of one run: a pass over the recording's writes. A `ProgramText` serves every
 *  recording of its program. */
export function readRun(text: ProgramText, recording: Recording): RunTrace {
  return new RunTrace(text, recording);
}

/** The words for step `i` of the recording, counted from its first one. */
export function stepWords(run: RunTrace, i: number): StepWords {
  const { end, message, count, first, total } = run.recording;
  const step = new Step(run, i);
  if (i === count - 1 && first + count === total) {
    if (end === "fault" || end === "wall") return { sentence: cut(reasonIn(message ?? "the program stopped"), LONGEST_SENTENCE), label: "" };
    if (end === "input") return { sentence: `${step.callee() || "the program"} is waiting. Type its input below.`, label: "" };
  }
  const said = lost(step) ?? before(step) ?? (PATTERNS.get(step.op) ?? (conditionOf(step.op) < 0 ? undefined : branchIf))?.(step);
  // A sum of three long numbers says less than its answer; a list is worth its first ones.
  const isTooLong = said && said.sentence.length > LONGEST_SENTENCE && destinations(step.op) === 1;
  const { sentence, label } = said && !isTooLong ? said : plainly(step);
  return { sentence: cut(sentence, LONGEST_SENTENCE), label: cut(label, LONGEST_LABEL) };
}

/** The machine's own reason for stopping: its message has the server's words on a line above it or a kind in
 *  front of it, and advice after it. */
function reasonIn(message: string): string {
  const [first, second] = message.split("\n");
  return (second ?? first.replace(/^[a-z ]+: /, "")).split(/[.:] | \(|\.$/)[0].replaceAll("`", "");
}

/** Cut before a word that does not fit, since the first half of a number is another number. */
function cut(text: string, most: number): string {
  if (text.length <= most) return text;
  const kept = text.slice(0, most - 1);
  return `${/^\s/.test(text.slice(most - 1)) ? kept : kept.replace(/\s+\S*$/, "")}\u2026`;
}

/** The step reads a register that holds only what the last call left in it. */
function lost(step: Step): StepWords | null {
  if (/^(?:ret|b|blr?|svc)$/.test(step.op)) return null;
  for (const { written, text, register } of step.operands.slice(destinations(step.op))) {
    // Of brackets and braces, the registers inside.
    const [names, words] = register ? [[written], [text]] : [written, text].map((part) => part.match(/[\w.$]+/g) ?? []);
    const numbers = words.map((word) => (register ?? registerOf(word))?.number ?? null);
    const k = numbers.findIndex((number) => number !== null && step.run.isLost(number, step.i));
    if (k < 0) continue;
    const how = step.run.isCopied(numbers[k]!, step.i) ? "holds what a call left" : "was lost in the call";
    return { sentence: `${step.op} uses ${names[k] ?? words[k]}, which ${how}`, label: "lost" };
  }
  return null;
}

/** What is the same for every instruction with one result: into sp, into the zero register, into a vector, or into
 *  what an m4 call stands for, which only the machine knows. */
function before(step: Step): StepWords | null {
  const to = step.register(0);
  if (destinations(step.op) !== 1) return null;
  if (!to) return step.text(0).startsWith("{") ? null : plainly(step);
  if (to.number === SP) return stackMoves(step);
  if (to.number === null) return { sentence: `${step.name(0)} stays 0: the result is thrown away`, label: "" };
  return to.lanes?.index === null ? made(step) : null;
}

/** `x9 = 42`: what the step wrote, for the lines no pattern is for. */
function plainly(step: Step): StepWords {
  const { run, i } = step;
  // What a library call wrote is not this line's doing.
  if (run.ranLibrary(i)) return { sentence: textOf(run, i) ?? "calls a library function", label: "" };
  const written = run.written(i).filter((register) => register !== LR || step.op !== "bl");
  const said = written.filter((register) => register !== SP).slice(0, 2).map((number) => {
    const k = [0, 1].find((each) => step.register(each)?.number === number) ?? -1;
    const whole: Register = number < V0 ? { number, bits: 64, lanes: null } : { number, bits: 128, lanes: null };
    const value = readingOf(run, step.register(k) ?? whole, i + 1);
    const name = k < 0 ? (run.nameOf(number, 64, run.line(i)) ?? (number < V0 ? `x${number}` : `v${number - V0}`)) : bare(step.name(k));
    return { sentence: `${name} ${isBetween(value)} ${value.text}`, label: value.label };
  });
  if (said.length > 0) return { sentence: said.map(({ sentence }) => sentence).join(" and "), label: said[0].label };
  if (written.includes(SP)) return stackMoves(step);
  const text = textOf(run, i);
  if (text) return { sentence: text, label: "" };
  const [stored] = recordedStep(run.recording, i).memory;
  if (stored) return { sentence: `writes ${bytes(stored.length)} at ${hex(BigInt(stored.address))}`, label: "" };
  return { sentence: step.flags === run.recording.flags[i] ? "changes nothing" : "sets the flags", label: "" };
}
