/**
 * The words of instructions that work a value out: sums, logic, shifts, moves,
 * floats and vectors. Each is worked out again from the values the step found,
 * and said only when it comes to what the register then held.
 *
 * words.ts has dealt with a destination that is sp, the zero register or a
 * vector before any of these is asked.
 */

import type { FloatWidth } from "@/lib/asm/ieee754";
import { LANE_BYTES } from "@/lib/emulator/vector-lanes";
import { FP, SP } from "@/lib/run-words/program";
import { bare, isAnswer, made, madeBy, withAside, type Pattern, type Step, type StepWords } from "@/lib/run-words/step";
import {
  about,
  allDigits,
  character,
  float,
  hex,
  inHex,
  inParentheses,
  integer,
  MINUS,
  number,
  quoted,
  type Reading,
} from "@/lib/run-words/values";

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
  // The last register of a sum may be multiplied by a power of 2 (`lsl 2`, `sxtw 2`): `3 × 4`.
  const { how, count } = changeOf(step, 2);
  const isMultiple = count > 0n && /^(?:lsl|[su]xt[bhwx])$/.test(how);
  const second = isMultiple ? number(y >> count) : step.text(3) || isUnsigned ? number(y) : b.text;
  const sum = (aside: string) => `${left} ${SIGNS[kind]} ${inParentheses(second)}${aside}${isMultiple ? timesOf(count) : ""}`;
  if (isByZero) return { sentence: `${step.name(0)} = ${sum("")}, which gives 0`, label: "0" };
  if (isUnsigned) return made(step, sum(""), integer(BigInt.asUintN(width, exact)));
  const answer = letter ? { ...result, text: letter, label: letter } : result;
  return withAside(isMultiple ? partOf(step, 2) : asideOf(step, 2, number), (aside) => madeBy(step, sum(aside), exact, answer));
};

/** fp and sp by name, since their addresses say nothing: `x9 = fp + 16 = 0x7fffffe0`. */
const ownName = (step: Step, k: number) => ([FP, SP].includes(step.register(k)?.number ?? -1) ? step.name(k) : null);

const HOW_CHANGED: Record<string, string> = { lsl: "shifted left", lsr: "shifted right", asr: "shifted right", ror: "rotated right" };

/** What is done to operand `k` before it is used, `lsr` by 2: "" and 0 for nothing. */
function changeOf(step: Step, k: number): { how: string; count: bigint } {
  const [, how = "", by = ""] = /^([a-z]+)\s*(.*)$/i.exec(step.text(k + 1)) ?? [];
  return { how: how.toLowerCase(), count: step.run.text.constant(by) ?? 0n };
}

const timesOf = (count: bigint) => ` ${SIGNS.mul} ${1n << count}`;

/** What an extension takes of operand `k`, `w2's low byte`; "" where that is the number the register holds. */
function partOf(step: Step, k: number): string {
  const { how } = changeOf(step, k);
  const register = step.register(k);
  if (!register || !/^[su]xt/.test(how)) return "";
  const isAll = step.run.amount(step.text(k), how, step.i, register) === BigInt.asIntN(register.bits, step.run.read(register, step.i));
  return isAll ? "" : `${step.name(k)}${PARTS[how[3]]?.[1] || " read as unsigned"}`;
}

/** Where the number of operand `k` comes from when no register holds it: `13 shifted right by 2`, `w2's low byte`. */
export function asideOf(step: Step, k: number, show: (value: bigint) => string): string {
  const { how, count } = changeOf(step, k);
  const register = step.register(k);
  if (!register) return "";
  if (how in HOW_CHANGED) {
    const pattern = step.run.read(register, step.i);
    const from = show(how === "asr" || how === "lsl" ? BigInt.asIntN(register.bits, pattern) : pattern);
    return count ? `${from} ${HOW_CHANGED[how]} by ${count}` : "";
  }
  const part = partOf(step, k);
  return count ? `${part || step.name(k)}${timesOf(count)}` : part;
}

const sumAndProduct = ({ op }: Step, a: Reading, b: Reading, c: Reading) =>
  `${c.text} ${op.includes("add") ? "+" : MINUS} ${inParentheses(a.text)} \u00d7 ${inParentheses(b.text)}`;

export const multiplyAdd: Pattern = (step) => {
  const read = (k: number) => {
    const reading = step.before(k);
    const isUnsigned = step.op.startsWith("u") && typeof reading?.value === "bigint" && !reading.isAddress;
    return isUnsigned ? integer(BigInt.asUintN(step.register(k)?.bits ?? 64, reading.value as bigint)) : reading;
  };
  const [a, b, c] = [read(1), read(2), read(3)];
  if (!a || !b || !c) return null;
  const sum = sumAndProduct(step, a, b, c);
  if (typeof a.value !== "bigint" || typeof b.value !== "bigint" || typeof c.value !== "bigint") return null;
  const product = a.value * b.value;
  const exact = step.op.includes("add") ? c.value + product : c.value - product;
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
  if (op === "bfi") {
    const isIn = BigInt.asUintN(Number(size), step.bitsAfter() >> start) === field;
    return isIn ? made(step, `${what} put in at bit ${start}`, inHex(step.bitsAfter())) : null;
  }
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

/** rbit and rev, whose numbers only show what happened in hex: parts of `size` bits in the other order. */
export const inReverse =
  (what: string, size: number): Pattern =>
  (step) => {
    const from = step.register(1);
    if (!from) return null;
    const pattern = step.run.read(from, step.i);
    const parts = pattern.toString(2).padStart(from.bits, "0").match(new RegExp(`.{${size}}`, "g"))!;
    if (!isAnswer(step, BigInt(`0b${parts.reverse().join("")}`))) return null;
    return made(step, `${hex(pattern)} with its ${what} in reverse`, inHex(step.bitsAfter()));
  };

export const leadingZeros: Pattern = (step) => {
  const [register, from] = [step.register(1), step.before(1)];
  if (!register || !from) return null;
  const zeros = step.run.read(register, step.i).toString(2).padStart(register.bits, "0").replace(/1.*/, "").length;
  return isAnswer(step, BigInt(zeros)) ? made(step, `the zero bits in front of ${from.text}`) : null;
};

// Moves.

export const move: Pattern = (step) => {
  const [to, from] = [step.register(0), step.register(1)];
  if (to?.number === FP && from?.number === SP) {
    return { sentence: `${step.name(0)} now marks the start of this frame`, label: "" };
  }
  if (from) return isAnswer(step, step.run.read(from, step.i)) ? made(step, from.number === null ? "" : step.name(1)) : null;
  const [written, value, by] = [step.name(1), step.run.text.constant(step.text(1)), step.text(2).replace(/\D+/, "")];
  if (value !== null && !isAnswer(step, value << BigInt(by))) return null;
  if (by) return made(step, `${written} shifted left by ${by}`, /^0x/i.test(written) ? inHex(step.bitsAfter()) : step.after());
  // A constant, a letter, a hex number or a sum of them says something its decimal does not.
  return made(step, /^-?\d+$/.test(written) ? "" : written.replace(/'(?:\\.|[^\\])'|[-*/]/g, (part) => SIGN_OF[part] ?? part));
};
const SIGN_OF: Record<string, string> = { "-": MINUS, "*": SIGNS.mul, "/": SIGNS.div };

/** movk changes 16 bits of a number built up in pieces, which only hex shows. */
export const moveKeep: Pattern = (step) => {
  const value = step.run.text.constant(step.text(1));
  if (value === null) return null;
  const from = Number(/\d+/.exec(step.text(2))?.[0] ?? 0);
  if (BigInt.asUintN(16, step.bitsAfter() >> BigInt(from)) !== value) return null;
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
  isRounded: Number.isFinite(result.value) && (result.isRounded || from.some(({ isRounded }) => isRounded)),
});

/** The number a reader sees, which six digits may have made another one. */
const asShown = ({ text }: Reading) => Number(text.replaceAll(MINUS, "-"));

/**
 * What a float instruction makes of the numbers it read, when `work` comes to
 * it from them, to within `slack`. Six digits of each may make another sum,
 * `1e6 − 1e6 ≈ 0.3`, and then all of them are shown.
 */
function floatSum(
  step: Step,
  from: Array<Reading | null>,
  work: (...values: number[]) => number,
  say: (...from: Reading[]) => string,
  slack: (...values: number[]) => number = () => 0,
): StepWords | null {
  const { width } = step;
  const read = from.filter((each) => each !== null);
  if (read.length < from.length || (width !== 32 && width !== 64)) return null;
  const result = float(step.bitsAfter(), width);
  const held = Number(result.value);
  const values = read.map(({ value }) => Number(value));
  const answer = width === 32 ? Math.fround(work(...values)) : work(...values);
  if (!Object.is(answer, held) && !(Math.abs(answer - held) <= slack(...values))) return null;
  const shown = work(...read.map(asShown));
  const isOther = read.some(({ isRounded }) => isRounded) && Math.abs(shown - held) > Math.abs(held) / 1e4;
  const said = isOther ? read.map(allDigits) : read;
  return made(step, say(...said), shown === held ? result : roundedLike(result, ...said));
}

const FLOAT_MATH: Record<string, (a: number, b: number) => number> = {
  add: (a, b) => a + b,
  sub: (a, b) => a - b,
  mul: (a, b) => a * b,
  div: (a, b) => a / b,
};

export const floatMath: Pattern = (step) => {
  const kind = kindOf(step.op);
  return floatSum(step, [step.float(1), step.float(2)], FLOAT_MATH[kind], (a, b) => `${a.text} ${SIGNS[kind]} ${inParentheses(b.text)}`);
};

/** fmadd and fmsub round once, where a product and then a sum round twice, and so have a last digit of their own. */
export const floatMultiplyAdd: Pattern = (step) => {
  const sign = step.op === "fmadd" ? 1 : -1;
  const lastDigit = step.width === 32 ? 2 ** -23 : 2 ** -52;
  return floatSum(
    step,
    [step.float(1), step.float(2), step.float(3)],
    (a, b, c) => c + sign * a * b,
    (a, b, c) => sumAndProduct(step, a, b, c),
    (a, b, c) => (Math.abs(a * b) + Math.abs(c)) * lastDigit + Number.MIN_VALUE,
  );
};

/** fneg, fabs and fsqrt. */
export const floatChange: Pattern = (step) => {
  const from = [step.float(1)];
  if (step.op === "fneg") return floatSum(step, from, (a) => -a, (a) => minusOf(a.text));
  if (step.op === "fabs") return floatSum(step, from, Math.abs, (a) => `${about(a)} without its sign`);
  return floatSum(step, from, Math.sqrt, (a) => `the square root of ${about(a)}`);
};

/** fmov between a general register and a float one copies bits, and nothing is converted. */
export const floatMove: Pattern = (step) => {
  const [to, from] = [step.register(0), step.register(1)];
  if (to?.number == null || !from || from.number === null) return made(step);
  if (!isAnswer(step, step.run.read(from, step.i))) return null;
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

/** The whole number one of ROUNDINGS makes of a float. */
function rounded(value: number, how: string): number {
  if (how === "m") return Math.floor(value);
  if (how === "p") return Math.ceil(value);
  const [whole, rest] = [Math.trunc(value), Math.abs(value % 1)];
  const isUp = how !== "z" && (rest > 0.5 || (rest === 0.5 && (how === "a" || whole % 2 !== 0)));
  return isUp ? whole + Math.sign(value) : whole;
}

export const convert: Pattern = (step) => {
  const { op, run } = step;
  const register = step.register(1);
  // With a number of fraction bits (`fcvtzs w0, d0, 4`) it works out something else.
  if (!register || step.text(2)) return null;
  if (op === "fcvt") return floatSum(step, [step.float(1)], (a) => a, () => `${step.name(1)} in ${step.width} bits`);
  if (op.endsWith("cvtf")) {
    const from = integer((op.startsWith("u") ? BigInt.asUintN : BigInt.asIntN)(register.bits, run.read(register, step.i)));
    return floatSum(step, [from], (a) => a, () => `${step.name(1)} as a float`);
  }
  const from = step.float(1);
  if (!from) return null;
  const held = (op[5] === "u" ? BigInt.asUintN : BigInt.asIntN)(step.width, step.bitsAfter());
  // A number the register has no room for goes to the largest or the least it has, which no rounding gives.
  const isHeld = (value: number) => Number.isFinite(value) && BigInt(rounded(value, op[4])) === held;
  const said = isHeld(asShown(from)) ? from : allDigits(from);
  return made(step, isHeld(Number(from.value)) ? `${about(said)} ${ROUNDINGS[op[4]]}` : "", integer(held));
};

/** addv, umaxv and faddp with one number for an answer. */
export const acrossLanes: Pattern = (step) => {
  const { op, run, i } = step;
  const from = step.register(1);
  if (!from?.lanes) return null;
  const { width, count } = from.lanes;
  const bits = LANE_BYTES[width] * 8;
  const lanes = Array.from({ length: count }, (_, index) => run.read({ number: from.number, bits, lanes: { width, count, index } }, i));
  const kind = /add|max|min/.exec(op)![0];
  const how = `${{ add: "the sum", max: "the largest", min: "the smallest" }[kind]} of ${bare(step.name(1))}'s lanes`;
  if (op.startsWith("f")) return floatSum(step, lanes.map((lane) => float(lane, bits as FloatWidth)), FLOAT_MATH.add, () => how);
  // A sum is read as its register is: a word with its sign, a byte without.
  const isSigned = kind === "add" ? bits === 32 : op.startsWith("s");
  const [first, ...others] = lanes.map((lane) => (isSigned ? BigInt.asIntN : BigInt.asUintN)(bits, lane));
  const answer = others.reduce((so, each) => (kind === "add" ? so + each : (kind === "max") === each > so ? each : so), first);
  if (kind === "add") return madeBy(step, how, answer);
  return isAnswer(step, answer) ? made(step, how) : null;
};
