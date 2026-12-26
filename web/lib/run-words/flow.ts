/**
 * The words of comparisons, and of the instructions they decide. A decision
 * gives its reason as the comparison that last set the flags, `4 ≤ 6`, when
 * nothing between has set them and it agrees with them. Otherwise the reason is
 * the flags themselves.
 */

import { logicOf } from "@/lib/run-words/math";
import { LONGEST_LABEL, LONGEST_SENTENCE, made, Step, type Pattern, type StepWords } from "@/lib/run-words/step";
import type { RunTrace } from "@/lib/run-words/trace";
import { about, character, integer, MINUS, number, type Reading } from "@/lib/run-words/values";

// In pairs, each beside its opposite, with what the flags are when it holds.
const CONDITIONS: Array<[string, string]> = [
  ["eq", "Z is 1"],
  ["ne", "Z is 0"],
  ["cs", "C is 1"],
  ["cc", "C is 0"],
  ["mi", "N is 1"],
  ["pl", "N is 0"],
  ["vs", "V is 1"],
  ["vc", "V is 0"],
  ["hi", "C is 1 and Z is 0"],
  ["ls", "C is 0 or Z is 1"],
  ["ge", "N equals V"],
  ["lt", "N differs from V"],
  ["gt", "Z is 0 and N equals V"],
  ["le", "Z is 1 or N differs from V"],
];

/** A condition's place in the list, -1 for any other word. */
function conditionIn(text: string): number {
  const word = text.trim().toLowerCase();
  const name = { hs: "cs", lo: "cc" }[word] ?? word;
  return CONDITIONS.findIndex(([each]) => each === name);
}

/** The condition of `b.eq` and `beq`, -1 for an instruction that is no such branch. */
export const conditionOf = (op: string): number => conditionIn(/^b\.?([a-z]{2})$/.exec(op)?.[1] ?? "");

function isMet(condition: number, flags: number): boolean {
  const [n, z, c, v] = [8, 4, 2, 1].map((bit) => (flags & bit) !== 0);
  const first = [z, c, n, v, c && !z, n === v, !z && n === v][condition >> 1];
  return condition % 2 === 0 ? first : !first;
}

type Relation = "=" | "\u2260" | "<" | "\u2264" | ">" | "\u2265";
const RELATIONS: Record<string, Relation> = {
  eq: "=", ne: "\u2260", lt: "<", le: "\u2264", gt: ">", ge: "\u2265",
  cc: "<", ls: "\u2264", hi: ">", cs: "\u2265",
};
/** The conditions of RELATIONS that read their numbers without a sign. */
const UNSIGNED = new Set(["cc", "ls", "hi", "cs"]);
/** After fcmp a plain "less" is mi. The others hold for NaN too, which has words of its own. */
const FLOAT_RELATIONS: Record<string, Relation> = { ...RELATIONS, mi: "<", pl: "\u2265" };

type Value = bigint | number;
const isSo = (a: Value, relation: Relation, b: Value) =>
  ({ "=": a === b, "\u2260": a !== b, "<": a < b, "\u2264": a <= b, ">": a > b, "\u2265": a >= b })[relation];

interface Side extends Reading {
  value: Value;
  name: string;
}

/** The two sides of cmp, cmn, subs, ccmp and fcmp, with their values as the step found them. */
function sidesOf(step: Step): [Side, Side] | null {
  const { op } = step;
  const k = op === "subs" ? 1 : 0;
  const register = step.register(k);
  let [a, b] = [step.before(k), step.before(k + 1)];
  if (!register || !a || !b) return null;
  if (!op.startsWith("f")) {
    // A ccmp has its flags where a cmp has a shift.
    const amount = op.startsWith("ccm") ? b.value : step.amount(k + 1);
    if (typeof amount !== "bigint" || typeof a.value !== "bigint") return null;
    if (op.endsWith("mn")) b = integer(-amount);
    else if (amount !== b.value) b = integer(BigInt.asIntN(register.bits, amount));
    const letter = step.isLetter(k + 1) ? character(a.value) : null;
    if (letter) a = { ...a, text: letter, label: letter };
  }
  if (a.value === null || b.value === null) return null;
  const sides: [Side, Side] = [{ ...a, value: a.value, name: step.name(k) }, { ...b, value: b.value, name: step.name(k + 1) }];
  // Two floats that only differ past their sixth digit show all of them.
  const areAlike = a.text === b.text && a.value !== b.value && typeof a.value === "number";
  return areAlike ? [allDigits(sides[0]), allDigits(sides[1])] : sides;
}

const allDigits = (side: Side): Side => ({ ...side, text: number(side.value), isRounded: false });

const nanIn = (sides: [Side, Side]) => sides.find(({ value }) => Number.isNaN(value));

export const compare: Pattern = (step) => {
  const sides = sidesOf(step);
  if (!sides) return null;
  const [a, b] = sides;
  const nan = nanIn(sides);
  if (nan) return { sentence: `${nan.name} is NaN, which compares with nothing`, label: "NaN" };
  const [word, relation] = a.value < b.value ? ["less than", "<"] : a.value > b.value ? ["more than", ">"] : ["equal to", "="];
  const right = a.isAddress && b.isAddress ? b.name : b.text;
  // Numbers that look the same or do not fit have their names in the drawing.
  const label = `${a.label} ${relation} ${b.label}`;
  const isUnclear = label.length > LONGEST_LABEL || (relation !== "=" && a.label === b.label);
  return { sentence: `${a.name} is ${about(a)}: ${word} ${right}`, label: isUnclear ? `${a.name} ${relation} ${b.name}` : label };
};

export const test: Pattern = (step) => {
  const told = logicOf(step, 0);
  if (!told) return null;
  const { left, right, result, answer } = told;
  const isSelf = step.text(0) === step.text(1);
  const sum = `${left} and ${right} = ${answer.text}${result ? ", not zero" : ""}`;
  const isSaid = `${step.name(0)} is ${left}`;
  const full = isSelf ? `${isSaid}${result ? ": not zero" : ""}` : `${isSaid}: ${sum}`;
  return { sentence: full.length > LONGEST_SENTENCE ? sum : full, label: result ? "\u2260 0" : "= 0" };
};

/** ccmp compares only when its condition holds, and otherwise sets the flags it was given. */
export const compareIf: Pattern = (step) => {
  const reason = because(step, conditionIn(step.text(3)));
  const [flags, compared] = [step.run.text.constant(step.text(2)), compare(step)];
  if (!reason || !compared || flags === null) return null;
  if (reason.isMet) return { sentence: `${reason.text}, so it compares: ${compared.label}`, label: compared.label };
  const four = [...flags.toString(2).padStart(4, "0")].join(" ");
  return { sentence: `${reason.text}, so it sets N Z C V to ${four} instead`, label: "no" };
};

const SETS_FLAGS = /^(?:cmp|cmn|tst|f?ccmpe?|ccmn|fcmpe?|adds|subs|ands|bics|negs|adcs|sbcs|ngcs)$/;

/** Whether a condition held as the step began, and why: `4 ≤ 6`, or `7 ≤ 6 is false`. */
function because({ run, i, flags }: Step, condition: number): { isMet: boolean; text: string } | null {
  if (condition < 0) return null;
  const met = isMet(condition, flags);
  const setter = flagSetter(run, i);
  const nan = setter && nanIn(sidesOf(setter) ?? [NO_SIDE, NO_SIDE]);
  if (nan) return { isMet: met, text: `${nan.name} is NaN` };
  if (setter?.op.startsWith("fcmp") && /^v/.test(CONDITIONS[condition][0])) return { isMet: met, text: "neither is NaN" };
  const claim = setter && claimOf(setter, CONDITIONS[condition][0]);
  if (claim?.isTrue === met) return { isMet: met, text: met ? claim.text : `${claim.text} is false` };
  return { isMet: met, text: CONDITIONS[met ? condition : condition ^ 1][1] };
}
const NO_SIDE: Side = { ...integer(0n), value: 0n, name: "" };

/** The step whose comparison the flags still hold as step `i` begins, or null. */
function flagSetter(run: RunTrace, i: number): Step | null {
  for (let j = i - 1; j >= 0; j--) {
    const step = new Step(run, j);
    if (SETS_FLAGS.test(step.op)) return step;
    // A library call leaves flags of its own, and an m4 call may set some without saying so.
    if (step.flags !== run.recording.flags[j] || !/^[a-z][\w.]*$/.test(step.op)) return null;
  }
  return null;
}

/** What a condition says of the numbers the setter had, and whether that is so; null when it says nothing plain. */
function claimOf(setter: Step, condition: string): { isTrue: boolean; text: string } | null {
  const { op } = setter;
  const isFloat = op.startsWith("f");
  const relation = (isFloat ? FLOAT_RELATIONS : RELATIONS)[condition];
  if (!relation) return null;
  const claim = (a: Value, b: Value, left: string, right: string) => ({ isTrue: isSo(a, relation, b), text: `${left} ${relation} ${right}` });
  if (condition === "eq" || condition === "ne") {
    if (op === "tst") {
      const told = logicOf(setter, 0);
      if (!told) return null;
      return claim(told.result, 0n, setter.text(0) === setter.text(1) ? told.left : `${told.left} and ${told.right}`, "0");
    }
    // An instruction that keeps its answer is asked about the answer: `subs i_r, i_r, 1`, then `b.ne`.
    if (op.endsWith("s") && setter.register(0)?.number != null) {
      const { value, text } = setter.after();
      return typeof value === "bigint" ? claim(value, 0n, text, "0") : null;
    }
  }
  const isConditional = op.includes("ccm");
  if (!/^(?:f?cmpe?|cmn|subs)$/.test(op) && !isConditional) return null;
  if (isConditional && !isMet(conditionIn(setter.text(3)), setter.flags)) return null;
  const [a, b] = sidesOf(setter) ?? [];
  if (!a || !b) return null;
  if (a.isAddress && b.isAddress) return claim(a.value, b.value, a.name, b.name);
  if (isFloat || !UNSIGNED.has(condition)) return claim(a.value, b.value, a.text, b.text);
  if (op.endsWith("mn")) return null;
  const width = setter.register(op === "subs" ? 1 : 0)!.bits;
  const [x, y] = [a, b].map(({ value }) => BigInt.asUintN(width, value as bigint));
  const text = (side: Side, value: bigint) => (side.text.startsWith(MINUS) ? number(value) : side.text);
  return claim(x, y, text(a, x), text(b, y));
}

// Jumps and choices.

/** Where a jump goes: the label as written, or for `1b` and a register the line that ran next. */
function targetOf(step: Step, k: number): string {
  const { run, i } = step;
  if (!/^\d+[bf]$/.test(step.text(k)) && step.op !== "br") return step.name(k);
  return (i + 1 < run.count && run.text.program.lineLabel(run.recording.pcs[i + 1])) || step.name(k);
}

export const jump: Pattern = (step) => ({ sentence: `jumps to ${targetOf(step, 0)}`, label: "" });

/** `4 ≤ 6, so it jumps to tri_loop`, the target in operand `k`. */
const goesOn = (step: Step, why: string, jumps: boolean, k: number): StepWords => ({
  sentence: `${why}, so it ${jumps ? `jumps to ${targetOf(step, k)}` : "carries on"}`,
  label: jumps ? "yes" : "no",
});

export const branchIf: Pattern = (step) => {
  const reason = because(step, conditionOf(step.op));
  return reason && goesOn(step, reason.text, reason.isMet, 0);
};

export const branchOnZero: Pattern = (step) => {
  const [register, value] = [step.register(0), step.before(0)];
  if (!register || !value) return null;
  const isZero = step.run.read(register, step.i) === 0n;
  return goesOn(step, `${step.name(0)} is ${value.text}`, isZero === (step.op === "cbz"), 1);
};

export const branchOnBit: Pattern = (step) => {
  const [register, bit] = [step.register(0), step.run.text.constant(step.text(1))];
  if (!register || bit === null) return null;
  const isSet = (step.run.read(register, step.i) >> bit) & 1n;
  return goesOn(step, `bit ${bit} of ${step.name(0)} is ${isSet}`, (isSet === 0n) === (step.op === "tbz"), 2);
};

/** csel and its kin: `w0 = a_r, because 9 > 4, = 9`. */
export const select: Pattern = (step) => {
  const { op } = step;
  const reason = because(step, conditionIn(step.text(step.operands.length - 1)));
  if (!reason) return null;
  const why = `, because ${reason.text}`;
  if (op.startsWith("cset")) {
    const { sentence, label } = made(step);
    return { sentence: sentence + why, label };
  }
  // cinc, cinv and cneg have one source and change it when the condition holds. csinc, csinv and csneg
  // have two and change the second, which they take when it does not.
  const hasOne = /^c(?:inc|inv|neg)$/.test(op);
  const isChanged = !op.endsWith("sel") && hasOne === reason.isMet;
  const name = step.name(hasOne || reason.isMet ? 1 : 2);
  const taken = !isChanged ? name : op.endsWith("neg") ? `${MINUS}${name}` : op.endsWith("inc") ? `${name} + 1` : `not ${name}`;
  return made(step, `${taken}${why},`);
};
