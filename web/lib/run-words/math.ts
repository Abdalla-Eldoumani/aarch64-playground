/**
 * The words of instructions that work a value out: sums, logic, shifts, moves,
 * floats and vectors. Each sum is worked out again from the values the step
 * found, and said only when it comes to what the register then held.
 *
 * words.ts has dealt with a destination that is sp, the zero register or a
 * vector before any of these is asked.
 */

import { FP, SP } from "@/lib/run-words/program";
import { bare, isAnswer, made, madeBy, withAside, type Pattern, type Step, type StepWords } from "@/lib/run-words/step";
import { about, character, hex, inHex, inParentheses, integer, MINUS, number, quoted, type Reading } from "@/lib/run-words/values";

const SIGNS: Record<string, string> = { add: "+", sub: MINUS, mul: "\u00d7", div: "\u00f7" };
const kindOf = (op: string) => /add|sub|mul|div/.exec(op)![0];

/** What a name's address makes of a line: `x0 = the address of fmt, "tri(%d) = %d\n"`. */
export function addressOf(step: Step, name: string): StepWords {
  const result = step.after();
  const { text } = step.run.text.dataUnder(name);
  const hasText = text !== null && result.text === `the address of ${name}`;
  return { sentence: `${step.name(0)} = ${result.text}${hasText ? `, ${quoted(text)}` : ""}`, label: result.label };
}

export const arithmetic: Pattern = (step) => {
  const { run, i, op, width } = step;
  if ((step.register(0)?.number ?? 0) > SP) return made(step);
  const label = run.labelMade(i);
  if (label) return addressOf(step, label.name!);
  const [a, b, plus, from] = [step.before(1), step.before(2), step.amount(2), step.register(1)];
  if (typeof a?.value !== "bigint" || !from || !b || plus === null) return null;
  const result = step.after();
  // What an address moves by is a number of bytes the new name says better.
  if (result.isAddress && result.text.startsWith("the ")) return made(step);

  const kind = kindOf(op);
  const isUnsigned = op.startsWith("u");
  const [x, y] = isUnsigned ? [BigInt.asUintN(from.bits, a.value), BigInt.asUintN(from.bits, plus)] : [a.value, plus];
  const isByZero = kind === "div" && y === 0n;
  const exact = kind === "add" ? x + y : kind === "sub" ? x - y : kind === "mul" ? x * y : isByZero ? 0n : x / y;
  if (!isAnswer(step, exact)) return null;
  if (a.isAddress && b.isAddress) return made(step, `${step.name(1)} ${SIGNS[kind]} ${step.name(2)}`);

  // A letter less a letter is a number, and a number on top of one is a letter.
  const isLetter = step.isLetter(2);
  const letter = isLetter && kind === "add" ? character(BigInt.asUintN(width, exact)) : null;
  const left = (isLetter && kind === "sub" && character(x)) || (isUnsigned ? number(x) : ownName(step, 1) ?? a.text);
  const sum = `${left} ${SIGNS[kind]} ${secondPart(step, b, y)}`;
  if (isByZero) return { sentence: `${step.name(0)} = ${sum}, which gives 0`, label: "0" };
  if (isUnsigned) return made(step, sum, integer(BigInt.asUintN(width, exact)));
  const answer = letter ? { ...result, text: letter, label: letter } : result;
  return withAside(isMultiple(step) ? "" : asideOf(step, 2, number), (aside) => madeBy(step, sum + aside, exact, answer));
};

/** fp and sp by name, since their addresses say nothing: `x9 = fp + 16 = 0x7fffffe0`. */
const ownName = (step: Step, k: number) => ([FP, SP].includes(step.register(k)?.number ?? -1) ? step.name(k) : null);

const HOW_CHANGED: Record<string, string> = { lsl: "shifted left", lsr: "shifted right", asr: "shifted right", ror: "rotated right" };

/** What is done to operand `k` before it is used, `lsr` by 2: "" and 0 for nothing. */
function changeOf(step: Step, k: number): { how: string; count: bigint } {
  const [, how = "", by = ""] = /^([a-z]+)\s*(.*)$/i.exec(step.text(k + 1)) ?? [];
  return { how: how.toLowerCase(), count: step.run.text.constant(by) ?? 0n };
}

/** The last register of a sum is multiplied by a power of 2 (`lsl 2`, `sxtw 2`), which a sum says as `3 × 4`. */
const isMultiple = (step: Step): boolean => /^(?:lsl|[su]xt[wx])$/.test(changeOf(step, 2).how) && changeOf(step, 2).count > 0n;

/** The last number of a sum, `y`, with its own sign in parentheses. */
function secondPart(step: Step, { text }: Reading, y: bigint): string {
  if (isMultiple(step)) return `${inParentheses(text)} \u00d7 ${1n << changeOf(step, 2).count}`;
  return inParentheses(step.text(3) || step.op.startsWith("u") ? number(y) : text);
}

/** Where the number of operand `k` comes from when no register holds it: `13 shifted right by 2`, `w2's low byte`. */
export function asideOf(step: Step, k: number, show: (value: bigint) => string): string {
  const { how, count } = changeOf(step, k);
  const register = step.register(k);
  if (!register) return "";
  const pattern = step.run.read(register, step.i);
  if (how in HOW_CHANGED) {
    const from = show(how === "asr" || how === "lsl" ? BigInt.asIntN(register.bits, pattern) : pattern);
    return count ? `${from} ${HOW_CHANGED[how]} by ${count}` : "";
  }
  const [bits, part] = PARTS[how[3]] ?? PARTS.w;
  const isWhole = bits === 32 || step.run.amount(step.text(k), how, step.i, register) === BigInt.asIntN(register.bits, pattern);
  return isWhole ? "" : `${step.name(k)}${part}`;
}

export const multiplyAdd: Pattern = (step) => {
  const read = (k: number) => {
    const reading = step.before(k);
    const isUnsigned = step.op.startsWith("u") && typeof reading?.value === "bigint" && !reading.isAddress;
    return isUnsigned ? integer(BigInt.asUintN(step.register(k)?.bits ?? 64, reading.value as bigint)) : reading;
  };
  const [a, b, c] = [read(1), read(2), read(3)];
  if (!a || !b || !c) return null;
  const isSum = step.op.includes("add");
  const sum = `${c.text} ${isSum ? "+" : MINUS} ${inParentheses(a.text)} \u00d7 ${inParentheses(b.text)}`;
  if (step.op.startsWith("f")) return made(step, sum, roundedLike(step.after(), a, b, c));
  if (typeof a.value !== "bigint" || typeof b.value !== "bigint" || typeof c.value !== "bigint") return null;
  const product = a.value * b.value;
  const exact = isSum ? c.value + product : c.value - product;
  // An address and what it moves by are the whole story: `elem_r = the address of roster + 3 × 12`.
  if (c.isAddress && isAnswer(step, exact)) return { sentence: `${step.name(0)} = ${sum}`, label: step.after().label };
  return madeBy(step, sum, exact);
};

export const highHalf: Pattern = (step) => {
  const read = step.op.startsWith("u") ? BigInt.asUintN : BigInt.asIntN;
  const [x, y] = [1, 2].map((k) => read(64, step.run.read(step.register(k)!, step.i)));
  const high = (x * y) >> 64n;
  const how = `the high 64 bits of ${number(x)} \u00d7 ${inParentheses(number(y))}`;
  return isAnswer(step, high) ? made(step, how, integer(high)) : null;
};

export const addWithCarry: Pattern = (step) => {
  const [a, b] = [step.before(1), step.before(2)];
  const carry = BigInt((step.flags >> 1) & 1);
  if (typeof a?.value !== "bigint" || typeof b?.value !== "bigint") return null;
  return madeBy(step, `${a.text} + ${inParentheses(b.text)} + a carry of ${carry}`, a.value + b.value + carry);
};

/** The sign taken of a number: `−(−8)`, and `−(42)` too, which `= −42` can follow. */
const minusOf = (text: string) => `${MINUS}(${text})`;

export const negate: Pattern = (step) => {
  const by = step.amount(1);
  if (by === null) return null;
  return withAside(asideOf(step, 1, number), (aside) => madeBy(step, aside ? MINUS + aside.trim() : minusOf(number(by)), -by));
};

// Logic and bits.

const LOGIC: Record<string, [string, (a: bigint, b: bigint) => bigint]> = {
  and: ["and", (a, b) => a & b],
  ands: ["and", (a, b) => a & b],
  tst: ["and", (a, b) => a & b],
  orr: ["or", (a, b) => a | b],
  orn: ["or not", (a, b) => a | ~b],
  eor: ["xor", (a, b) => a ^ b],
  eon: ["xor not", (a, b) => a ^ ~b],
  bic: ["and not", (a, b) => a & ~b],
  bics: ["and not", (a, b) => a & ~b],
};

interface Logic {
  left: string;
  right: string;
  /** Where the right side comes from when no register holds it. */
  aside: string;
  result: bigint;
  /** The answer in the base the other two are in. */
  answer: Reading;
}

/** Both sides of a logic instruction, the first in operand `k`, and its answer, all in decimal or all in hex. */
export function logicOf(step: Step, k: number): Logic | null {
  const [register, second] = [step.register(k), step.amount(k + 1)];
  if (!register || second === null) return null;
  const [a, b] = [step.run.read(register, step.i), BigInt.asUintN(register.bits, second)];
  const result = BigInt.asUintN(register.bits, LOGIC[step.op][1](a, b));
  const isHex = [a, b, result].some((value) => value > 255n);
  const show = isHex ? inHex : integer;
  const isAsWritten = isHex && /^0x/i.test(step.text(k + 1));
  const aside = asideOf(step, k + 1, (value) => show(BigInt.asUintN(register.bits, value)).text);
  return { left: show(a).text, right: isAsWritten ? step.name(k + 1) : show(b).text, aside, result, answer: show(result) };
}

export const logic: Pattern = (step) => {
  const told = logicOf(step, 1);
  if (!told || !isAnswer(step, told.result)) return null;
  return withAside(told.aside, (aside) => made(step, `${told.left} ${LOGIC[step.op][0]} ${told.right}${aside}`, told.answer));
};

export const not: Pattern = (step) => {
  const from = step.amount(1);
  if (from === null || !isAnswer(step, ~from)) return null;
  const [a, result] = [BigInt.asUintN(step.width, from), step.bitsAfter()];
  const show = a > 255n || result > 255n ? inHex : integer;
  const whence = asideOf(step, 1, (value) => show(BigInt.asUintN(step.width, value)).text);
  return withAside(whence, (aside) => made(step, `not ${show(a).text}${aside}`, show(result)));
};

export const shift: Pattern = (step) => {
  const { op, width } = step;
  const [from, by] = [step.register(1), step.before(2)];
  if (!from || typeof by?.value !== "bigint") return null;
  // A shift by a register takes only its low bits, so by 33 a w register moves by 1.
  const count = BigInt.asUintN(width === 64 ? 6 : 5, by.value);
  const distance = count === by.value ? `${count}` : `${by.text}, which counts as ${count},`;
  const pattern = step.run.read(from, step.i);
  const signed = BigInt.asIntN(width, pattern);
  const say = (answer: bigint, how: string, result?: Reading) => (isAnswer(step, answer) ? made(step, `${how} by ${distance}`, result) : null);
  switch (op.slice(0, 3)) {
    case "lsl":
      return say(signed << count, `${number(signed)} shifted left`);
    case "lsr":
      return say(pattern >> count, `${number(pattern)} shifted right`);
    case "asr":
      return say(signed >> count, `${number(signed)} shifted right`);
    default:
      return say((pattern >> count) | (pattern << (BigInt(width) - count)), `${hex(pattern)} rotated right`, inHex(step.bitsAfter()));
  }
};

export const bitField: Pattern = (step) => {
  const { op, run } = step;
  const [from, start, size] = [step.register(1), run.text.constant(step.text(2)), run.text.constant(step.text(3))];
  if (from?.number == null || start === null || size === null) return null;
  const source = run.read(from, step.i);
  const field = (op.startsWith("s") ? BigInt.asIntN : BigInt.asUintN)(Number(size), op.endsWith("bfx") ? source >> start : source);
  const what = `${size} bit${size === 1n ? "" : "s"} of ${step.name(1)}`;
  if (op === "bfi") return made(step, `${what} put in at bit ${start}`, inHex(step.bitsAfter()));
  if (op.endsWith("bfx")) return isAnswer(step, field) ? made(step, `${what} from bit ${start}`) : null;
  return isAnswer(step, field << start) ? made(step, `${what} moved up to bit ${start}`) : null;
};

const PARTS: Record<string, [number, string]> = { b: [8, "'s low byte"], h: [16, "'s low 16 bits"], w: [32, ""] };

export const widen: Pattern = (step) => {
  const from = step.register(1);
  if (!from) return null;
  const isSigned = step.op.startsWith("s");
  const [bits, part] = PARTS[step.op[3]];
  const answer = (isSigned ? BigInt.asIntN : BigInt.asUintN)(bits, step.run.read(from, step.i));
  if (!isAnswer(step, answer)) return null;
  return made(step, `${step.name(1)}${part} widened${isSigned ? ", keeping its sign" : " with zeros"}`);
};

/** rbit and rev, whose numbers only show what happened in hex. */
export const inReverse =
  (what: string): Pattern =>
  (step) => {
    const from = step.register(1);
    return from && made(step, `${hex(step.run.read(from, step.i))} with its ${what} in reverse`, inHex(step.bitsAfter()));
  };

export const leadingZeros: Pattern = (step) => made(step, `the zero bits in front of ${step.before(1)?.text}`);

// Moves.

export const move: Pattern = (step) => {
  const [to, from] = [step.register(0), step.register(1)];
  if (to?.number === FP && from?.number === SP) {
    return { sentence: `${step.name(0)} now marks the start of this frame`, label: "" };
  }
  if (from) return made(step, from.number === null ? "" : step.name(1));
  const written = step.name(1);
  if (step.text(2)) {
    const result = /^0x/i.test(written) ? inHex(step.bitsAfter()) : step.after();
    return made(step, `${written} shifted left by ${step.text(2).replace(/\D+/, "")}`, result);
  }
  // A constant, a letter, a hex number or a sum of them says something its decimal does not.
  return made(step, /^-?\d+$/.test(written) ? "" : written.replace(/'(?:\\.|[^\\])'|[-*/]/g, (part) => SIGN_OF[part] ?? part));
};
const SIGN_OF: Record<string, string> = { "-": MINUS, "*": SIGNS.mul, "/": SIGNS.div };

/** movk changes 16 bits of a number built up in pieces, which only hex shows. */
export const moveKeep: Pattern = (step) => {
  const value = step.run.text.constant(step.text(1));
  if (value === null) return null;
  const from = Number(/\d+/.exec(step.text(2))?.[0] ?? 0);
  const result = inHex(step.bitsAfter());
  const sentence = `${step.name(0)} = ${result.text}, with ${inHex(value).text} put in bits ${from} to ${from + 15}`;
  return { sentence, label: result.label };
};

/** adrp makes only the first part of an address, and an add or a load brings the rest. */
export const pageOf: Pattern = (step) => {
  const name = step.run.labelMade(step.i)?.name;
  return name ? { sentence: `${step.name(0)} = the start of the 4096-byte page ${name} is in`, label: hex(step.bitsAfter()) } : null;
};

// Floats and vectors.

/** An answer that is only about right when one of the numbers in front of it is. */
const roundedLike = (result: Reading, ...from: Reading[]): Reading => ({
  ...result,
  isRounded: result.isRounded || from.some(({ isRounded }) => isRounded),
});

export const floatMath: Pattern = (step) => {
  const [a, b] = [step.before(1), step.before(2)];
  if (!a || !b) return null;
  return made(step, `${a.text} ${SIGNS[kindOf(step.op)]} ${inParentheses(b.text)}`, roundedLike(step.after(), a, b));
};

/** fneg, fabs and fsqrt. */
export const floatChange: Pattern = (step) => {
  const a = step.before(1);
  if (!a) return null;
  if (step.op === "fneg") return made(step, minusOf(a.text), roundedLike(step.after(), a));
  return made(step, step.op === "fabs" ? `${about(a)} without its sign` : `the square root of ${about(a)}`);
};

/** fmov between a general register and a float one copies bits, and nothing is converted. */
export const floatMove: Pattern = (step) => {
  const [to, from] = [step.register(0), step.register(1)];
  if (to?.number == null || !from || from.number === null) return made(step);
  if (to.number > SP === from.number > SP) return made(step, bare(step.name(1)));
  // The bits of a float mean nothing as a decimal, those of a sum of lanes do.
  const isFloat = typeof step.before(1)?.value === "number";
  return made(step, `the bits of ${step.name(1)}`, to.number < SP && isFloat ? inHex(step.bitsAfter()) : step.after());
};

const ROUNDINGS: Record<string, string> = {
  z: "without its fraction",
  n: "rounded to the nearest, a tie to even",
  a: "rounded to the nearest, a tie away from 0",
  m: "rounded down",
  p: "rounded up",
};

export const convert: Pattern = (step) => {
  const from = step.before(1);
  // With a number of fraction bits (`fcvtzs w0, d0, 4`) it works out something else.
  if (!from || step.text(2)) return null;
  if (step.op === "fcvt") return made(step, `${step.name(1)} in ${step.width} bits`);
  if (step.op.endsWith("cvtf")) return made(step, `${step.name(1)} as a float`);
  return made(step, `${about(from)} ${ROUNDINGS[step.op[4]]}`);
};

/** addv, umaxv and faddp with one number for an answer. */
export const acrossLanes: Pattern = (step) => {
  const how = { add: "the sum", max: "the largest", min: "the smallest" }[/add|max|min/.exec(step.op)![0]];
  return made(step, step.register(1)?.lanes ? `${how} of ${bare(step.name(1))}'s lanes` : "");
};
