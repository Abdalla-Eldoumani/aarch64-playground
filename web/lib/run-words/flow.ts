/**
 * The words of comparisons, and of the instructions they decide. A comparison
 * is said when it gives the flags the step left. A decision gives its reason as
 * the comparison that last set them, `4 ≤ 6`, when nothing between has set them
 * and it agrees with them. Otherwise the reason is the flags themselves.
 */

import { textOf } from "@/lib/run-words/calls";
import { asideOf, logicOf } from "@/lib/run-words/math";
import { isAnswer, LONGEST_LABEL, LONGEST_SENTENCE, made, Step, withAside, type Pattern, type StepWords } from "@/lib/run-words/step";
import type { RunTrace } from "@/lib/run-words/trace";
import { about, allDigits, character, integer, MINUS, number, type Reading } from "@/lib/run-words/values";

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
  mi: "<", pl: "\u2265", cc: "<", ls: "\u2264", hi: ">", cs: "\u2265",
};
/** The conditions of RELATIONS that read their numbers without a sign. */
const UNSIGNED = new Set(["cc", "ls", "hi", "cs"]);

type Value = bigint | number;
const isSo = (a: Value, relation: Relation, b: Value) =>
  ({ "=": a === b, "\u2260": a !== b, "<": a < b, "\u2264": a <= b, ">": a > b, "\u2265": a >= b })[relation];

interface Side extends Reading {
  value: Value;
  name: string;
  /** Where its number comes from when no register holds it. */
  aside: string;
}

/** The two sides of cmp, cmn, subs, ccmp and fcmp, with their values as the step found them; null where these do not
 *  give the flags it left. */
function sidesOf(step: Step): [Side, Side] | null {
  const { op } = step;
  const k = op === "subs" ? 1 : 0;
  const register = step.register(k);
  const isFloat = op.startsWith("f");
  let [a, b] = isFloat ? [step.float(k), step.float(k + 1)] : [step.before(k), step.before(k + 1)];
  if (!register || !a || !b) return null;
  if (!isFloat) {
    // A ccmp has its flags where a cmp has a shift.
    const amount = op.startsWith("ccm") ? b.value : step.amount(k + 1);
    if (typeof amount !== "bigint" || typeof a.value !== "bigint") return null;
    if (op.endsWith("mn")) b = integer(-amount);
    else if (amount !== b.value) b = integer(BigInt.asIntN(register.bits, amount));
    const letter = step.isLetter(k + 1) ? character(a.value) : null;
    if (letter) a = { ...a, text: letter, label: letter };
  }
  if (a.value === null || b.value === null || !isInFlags(step, a.value, b.value)) return null;
  const aside = isFloat || op.startsWith("ccm") ? "" : asideOf(step, k + 1, number);
  const sides: [Side, Side] = [
    { ...a, value: a.value, name: step.name(k), aside: "" },
    { ...b, value: b.value, name: step.name(k + 1), aside },
  ];
  // Two floats that only differ past their sixth digit show all of them.
  const areAlike = a.text === b.text && a.value !== b.value && typeof a.value === "number";
  return areAlike ? [allDigits(sides[0]), allDigits(sides[1])] : sides;
}

const [EQUAL, LESS] = ["eq", "lt"].map(conditionIn);

/** Whether the flags a step left are those of comparing two numbers. */
function isInFlags({ run, i }: Step, a: Value, b: Value): boolean {
  const flags = run.recording.flags[i];
  if (Number.isNaN(a) || Number.isNaN(b)) return flags === 0b0011;
  return isMet(EQUAL, flags) === (a === b) && isMet(LESS, flags) === a < b;
}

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
  return withAside(b.aside, (aside) => ({
    sentence: `${a.name} is ${about(a)}: ${word} ${right}${aside}`,
    label: isUnclear ? `${a.name} ${relation} ${b.name}` : label,
  }));
};

export const test: Pattern = (step) => {
  const told = logicOf(step, 0);
  if (!told) return null;
  const { left, right, aside, result, answer } = told;
  const flags = step.run.recording.flags[step.i];
  if (isMet(EQUAL, flags) !== (result === 0n) || isMet(LESS, flags) !== BigInt.asIntN(step.width, result) < 0n) return null;
  const label = result ? "\u2260 0" : "= 0";
  const isSaid = `${step.name(0)} is ${left}`;
  if (step.text(0) === step.text(1)) return { sentence: `${isSaid}${result ? ": not zero" : ""}`, label };
  const sum = (more: string) => `${left} and ${right}${more} = ${answer.text}${result ? ", not zero" : ""}`;
  const full = { sentence: `${isSaid}: ${sum("")}`, label };
  if (full.sentence.length > LONGEST_SENTENCE) return { sentence: sum(""), label };
  return withAside(aside, (more) => ({ sentence: `${isSaid}: ${sum(more)}`, label }));
};

/** ccmp compares only when its condition holds, and otherwise sets the flags it was given. */
export const compareIf: Pattern = (step) => {
  const reason = because(step, conditionIn(step.text(3)));
  if (reason?.isMet) {
    const compared = compare(step);
    return compared && { sentence: `${reason.text}, so it compares: ${compared.label}`, label: compared.label };
  }
  const flags = step.run.recording.flags[step.i];
  if (!reason || step.run.text.constant(step.text(2)) !== BigInt(flags)) return null;
  const four = [...flags.toString(2).padStart(4, "0")].join(" ");
  return { sentence: `${reason.text}, so it sets N Z C V to ${four} instead`, label: "no" };
};

const SETS_FLAGS = /^(?:cmp|cmn|tst|f?ccmpe?|ccmn|fcmpe?|adds|subs|ands|bics|negs|adcs|sbcs|ngcs)$/;

/** Whether a condition held as the step began, and why: `4 ≤ 6`, or `7 ≤ 6 is false`. */
function because({ run, i, flags }: Step, condition: number): { isMet: boolean; text: string } | null {
  if (condition < 0) return null;
  const met = isMet(condition, flags);
  const setter = flagSetter(run, i);
  if (setter && run.ranLibrary(setter.i)) {
    return { isMet: met, text: `${setter.callee() || "a call"} changed the flags: ${CONDITIONS[met ? condition : condition ^ 1][1]}` };
  }
  // A ccmp that did not compare leaves the comparison before it to be the reason, which went the other way.
  const skipped = setter && setter.op.includes("ccm") ? because(setter, conditionIn(setter.text(3)) ^ 1) : null;
  if (skipped?.isMet) return { isMet: met, text: skipped.text };
  const sides = setter && sidesOf(setter);
  const nan = sides && nanIn(sides);
  if (nan) return { isMet: met, text: `${nan.name} is NaN` };
  if (sides && setter.op.startsWith("fcmp") && /^v/.test(CONDITIONS[condition][0])) return { isMet: met, text: "neither is NaN" };
  const claim = setter && claimOf(setter, CONDITIONS[condition][0]);
  if (claim?.isTrue === met) return { isMet: met, text: met ? claim.text : `${claim.text} is false` };
  return { isMet: met, text: CONDITIONS[met ? condition : condition ^ 1][1] };
}

/** The step whose comparison the flags still hold as step `i` begins, or the library call that left flags of its
 *  own; null for neither. */
function flagSetter(run: RunTrace, i: number): Step | null {
  for (let j = i - 1; j >= 0; j--) {
    const step = new Step(run, j);
    if (SETS_FLAGS.test(step.op) || run.ranLibrary(j)) return step;
    // An m4 call may set some without saying so.
    if (step.flags !== run.recording.flags[j] || !/^[a-z][\w.]*$/.test(step.op)) return null;
  }
  return null;
}

/** What a condition says of the numbers the setter had, and whether that is so; null when it says nothing plain. */
function claimOf(setter: Step, condition: string): { isTrue: boolean; text: string } | null {
  const { op } = setter;
  const relation = RELATIONS[condition];
  if (!relation) return null;
  const claim = (a: Value, b: Value, left: string, right: string) => ({ isTrue: isSo(a, relation, b), text: `${left} ${relation} ${right}` });
  // What compares nothing is asked about its answer, and so is `subs i_r, i_r, 1` by `b.ne` and `b.pl`.
  if (/^(?:eq|ne|mi|pl)$/.test(condition) || (/^[lg][te]$/.test(condition) && op !== "subs")) {
    if (op === "tst") {
      const told = logicOf(setter, 0);
      if (!told) return null;
      const signed = BigInt.asIntN(setter.width, told.result);
      if (!/^(?:eq|ne)$/.test(condition)) return claim(signed, 0n, number(signed), "0");
      return claim(told.result, 0n, setter.text(0) === setter.text(1) ? told.left : `${told.left} and ${told.right}`, "0");
    }
    if (op.endsWith("s") && setter.register(0)?.number != null) {
      const { value, text } = setter.after();
      return typeof value === "bigint" ? claim(value, 0n, text, "0") : null;
    }
  }
  if (!/^(?:f?cmpe?|cmn|subs|f?ccmpe?|ccmn)$/.test(op)) return null;
  const [a, b] = sidesOf(setter) ?? [];
  if (!a || !b) return null;
  if (a.isAddress && b.isAddress) return claim(a.value, b.value, a.name, b.name);
  if (op.startsWith("f") || !UNSIGNED.has(condition)) return claim(a.value, b.value, a.text, b.text);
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

/** A jump into the library, `b printf`, has the call's work in it as a `bl` does. */
export const jump: Pattern = (step) => {
  const text = step.run.ranLibrary(step.i) ? textOf(step.run, step.i) : null;
  return { sentence: `jumps to ${targetOf(step, 0)}${text ? `, which ${text}` : ""}`, label: "" };
};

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
    if (!isAnswer(step, !reason.isMet ? 0n : op === "csetm" ? -1n : 1n)) return null;
    const { sentence, label } = made(step);
    return { sentence: sentence + why, label };
  }
  // cinc, cinv and cneg have one source and change it when the condition holds. csinc, csinv and csneg
  // have two and change the second, which they take when it does not.
  const hasOne = /^c(?:inc|inv|neg)$/.test(op);
  const isChanged = !op.endsWith("sel") && hasOne === reason.isMet;
  const k = hasOne || reason.isMet ? 1 : 2;
  const [name, register] = [step.name(k), step.register(k)];
  if (!register) return null;
  const value = step.run.read(register, step.i);
  if (!isAnswer(step, !isChanged ? value : op.endsWith("neg") ? -value : op.endsWith("inc") ? value + 1n : ~value)) return null;
  const taken = !isChanged ? name : op.endsWith("neg") ? `${MINUS}${name}` : op.endsWith("inc") ? `${name} + 1` : `not ${name}`;
  return made(step, `${taken}${why},`);
};
