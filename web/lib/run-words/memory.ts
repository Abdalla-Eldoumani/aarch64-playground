/**
 * The words of loads and stores: the place by the name the student gave it,
 * and the value. A frame made or given up, and a register put away for the
 * caller, say what they are for instead.
 */

import { LANE_BYTES } from "@/lib/emulator/vector-lanes";
import { FP, LR, registerOf, SP, widthOf, type Register } from "@/lib/run-words/program";
import { addressOf } from "@/lib/run-words/math";
import { bare, bytes, isAnswer, isBetween, made, type Pattern, type Step, type StepWords } from "@/lib/run-words/step";
import type { Access } from "@/lib/run-words/trace";
import { character, integer, readingOf, type Reading } from "@/lib/run-words/values";

/** The sentence with how the instruction also moved its base register, before the rest or after it, as it happens. */
function withMove({ base, baseName, moves, movesFirst }: Access, sentence: string): string {
  if (!moves) return sentence;
  const way = base.number === SP ? (moves < 0 ? "down" : "up") : moves < 0 ? "back" : "on";
  const move = `${baseName} moves ${way} ${bytes(Math.abs(moves))}`;
  return movesFirst ? `${move}, and ${sentence}` : `${sentence}, and ${move}`;
}

/** The place a load or store reaches: its name, or the brackets as written, which also have the name of a
 *  record's part, `[book_r, book_pages]`. */
const placeOf = ({ run, i }: Step, access: Access, width: number) =>
  (access.field ? null : run.accessName(i, access, width)) ?? (access.moves ? `[${access.baseName}]` : access.written);

/** A byte's value: the letter alone out of a string, or after its number from elsewhere. */
function byteAt(step: Step, place: string, reading: Reading): Reading {
  const letter = typeof reading.value === "bigint" ? character(reading.value) : null;
  const isString = step.run.dataOf(place)?.text != null;
  // Below a space it is a line break in a string, and a small number anywhere else.
  if (!letter || (!isString && Number(reading.value) < 32)) return reading;
  return { ...reading, text: isString ? letter : `${reading.text} ${letter}`, label: letter };
}

export const load: Pattern = (step) => {
  const { run, i, op } = step;
  const [to, access] = [step.register(0), run.access(i)];
  if (!to) return null;
  if (!access) return loadOfName(step);
  const kept = putsBack(step, access, [0]);
  if (kept) return kept;
  if (to.bits === 128 && !to.lanes) return wholeVector(step, access, to);
  const width = widthOf(op, to);
  const place = placeOf(step, access, width);
  const { sentence, label } = made(step, place, width === 1 ? byteAt(step, place, step.after()) : step.after());
  return { sentence: withMove(access, sentence), label };
};

/** `ldr x0, =fmt`, `ldr x0, =1000`, and `ldr x0, limit`, which is two steps. */
function loadOfName(step: Step): StepWords | null {
  const { run, i } = step;
  const label = run.labelMade(i);
  if (run.takesAddress(i)) {
    const [number] = run.written(i);
    const { number: to, bits } = step.register(0)!;
    const name = number === to && bits === 64 ? step.name(0) : `x${number}`;
    return { sentence: `${name} = the address of ${step.name(1)}, which the next step loads from`, label: step.name(1) };
  }
  if (label) return addressOf(step, label.name!);
  const name = step.name(1).replace(/^=\s*/, "");
  const value = name === step.name(1) ? null : run.text.constant(name);
  if (value !== null && !isAnswer(step, value)) return null;
  return made(step, /^-?\d/.test(name) ? "" : name);
}

export const store: Pattern = (step) => {
  const { run, i, op } = step;
  const [from, access] = [step.register(0), run.access(i)];
  if (!from || !access) return null;
  const kept = putsAway(step, access, [0]);
  if (kept) return kept;
  if (from.bits === 128) return wholeVector(step, access, from);
  const width = widthOf(op, from);
  const place = placeOf(step, access, width);
  let value = width < 4 ? integer(BigInt.asUintN(width * 8, run.read(from, i))) : readingOf(run, from, i);
  if (width === 1) value = byteAt(step, place, value);
  return { sentence: withMove(access, `${place} ${isBetween(value)} ${value.text}`), label: value.label };
};

export const pair: Pattern = (step) => {
  const { run, i, op } = step;
  const [access, first, second] = [run.access(i), step.register(0), step.register(1)];
  if (!access || !first || !second) return null;
  const isLoad = op.startsWith("ld");
  if (first.number === FP && second.number === LR && isInFrame(access)) return frame(step, access, isLoad);
  const kept = (isLoad ? putsBack : putsAway)(step, access, [0, 1]);
  if (kept) return kept;
  const width = op === "ldpsw" ? 4 : first.bits / 8;
  const names = isLoad ? [step.name(0), step.name(1)] : [placeOf(step, access, width), secondPlace(step, access, width)];
  const name = run.accessName(i, access, 1);
  const values = [first, second].map((register) => {
    const lanes = register.bits === 128 ? run.lanesFor(name, register.number!, i) : null;
    return readingOf(run, { ...register, lanes }, isLoad ? i + 1 : i);
  });
  const said = values.map((value, k) => `${names[k]} ${isBetween(value)} ${value.text}`);
  return { sentence: withMove(access, said.join(" and ")), label: values.map(({ label }) => label).join(", ") };
};

/** Where the second register of a pair goes: `nums[1]`, `copy_s + 8`, or brackets with the next offset. */
function secondPlace({ run, i }: Step, access: Access, width: number): string {
  if (access.slot) return run.slotPart(access.slot, width, i);
  if (access.field) return `[${access.baseName}, ${access.field} + ${width}]`;
  if (access.address === null) return "the next one";
  const address = access.address + width;
  const base = Number(run.held(access.base.number, access.movesFirst ? i + 1 : i));
  return run.accessName(i, { ...access, address }, width) ?? `[${access.baseName}, ${address - base}]`;
}

// Frames, and the registers a function keeps for its caller.

/** The first and the last instruction of a function: `stp fp, lr, [sp, -32]!` and `ldp fp, lr, [sp], 32`. */
function frame(step: Step, { moves }: Access, isLoad: boolean): StepWords {
  const names = namesOf(step, [0, 1]);
  const owner = step.run.functionAt(step.run.recording.pcs[step.i]);
  const say = (sentence: string) => ({ sentence, label: "" });
  if (isLoad) return say(`puts ${names} back${moves ? " and gives the frame up" : ""}`);
  if (!moves) return say(`saves ${names} in the frame`);
  return say(`makes ${owner ? `${owner}'s` : "a"} frame, ${bytes(-moves)}, and saves ${names} in it`);
}

const isInFrame = ({ base }: Access) => base.number === SP || base.number === FP;

/** x19 to x30 and d8 to d15, which a function hands back as it found them. */
function isKept(register: Register | null): register is Register & { number: number } {
  const number = register?.number ?? 0;
  return register?.bits === 64 && ((number > 18 && number < SP) || (number > 39 && number < 48));
}

/** Whether a register still held the caller's value at a step, its own call's first one or a later one. */
function isCallers({ run, i }: Step, register: number, at: number): boolean {
  const began = run.firstStepOfCall(i);
  return began >= 0 && run.writerBefore(register, at) < Math.max(began, 1);
}

const namesOf = (step: Step, which: number[]) => which.map((k) => step.name(k)).join(" and ");

/** A store into the frame that puts a caller's register away, before the function has written it. */
function putsAway(step: Step, access: Access, which: number[]): StepWords | null {
  const isSaving = which.map((k) => step.register(k)).every((each) => isKept(each) && isCallers(step, each.number, step.i));
  if (!isSaving || !isInFrame(access)) return null;
  const label = which.map((k) => step.before(k)?.label).join(", ");
  return { sentence: withMove(access, `saves ${namesOf(step, which)} in ${access.slot ?? "the frame"}`), label };
}

/** The load that puts back what such a store of the same call put away. */
function putsBack(step: Step, access: Access, which: number[]): StepWords | null {
  const { address } = access;
  if (address === null || !isInFrame(access)) return null;
  const isRestoring = which.every((k) => {
    const register = step.register(k);
    if (!isKept(register)) return false;
    const stored = step.run.storeTo(address + k * 8, step.i);
    return stored?.register === register.number && isCallers(step, register.number, stored.step);
  });
  if (!isRestoring) return null;
  return { sentence: withMove(access, `puts ${namesOf(step, which)} back`), label: which.map((k) => step.after(k).label).join(", ") };
}

// Vectors.

/** `out[0] to out[3]`: the first and the last element a vector load or store reaches. */
function placesOf(step: Step, access: Access, each: number, all: number): string {
  const from = placeOf(step, access, each);
  if (access.address === null) return from;
  const last = { ...access, slot: null, address: access.address + all - each };
  const to = step.run.accessName(step.i, last, each);
  return to && to !== from ? `${from} to ${to}` : from;
}

/** `ldr q0` and `str q0`, whose lanes the operand does not say. */
function wholeVector(step: Step, access: Access, register: Register): StepWords {
  const { run, i } = step;
  const isLoad = step.op.startsWith("ld");
  const lanes = run.lanesFor(run.accessName(i, access, 1), register.number!, i);
  const value = readingOf(run, { ...register, lanes }, isLoad ? i + 1 : i);
  const place = isLoad ? step.name(0) : placesOf(step, access, LANE_BYTES[lanes.width], 16);
  return { sentence: withMove(access, `${place} ${isBetween(value)} ${value.text}`), label: value.label };
}

/** ld1 and st1: `v0 = [2, 4, 6, 8]`, `out[0] to out[3] = [2, 4, 6, 8]`. */
export const lanes: Pattern = (step) => {
  const { run, i, op } = step;
  const access = run.access(i);
  const inBraces = (text: string) => text.replace(/[{}\s]/g, "").split(",");
  const names = inBraces(step.name(0)).map(bare);
  const registers = inBraces(step.text(0)).map(registerOf).filter((each) => each !== null);
  const form = registers[0]?.lanes;
  if (!access || !form || registers.length !== names.length) return null;
  const isLoad = op.startsWith("ld");
  const each = LANE_BYTES[form.width];
  const values = registers.map((register) => readingOf(run, register, isLoad ? i + 1 : i));
  const [{ label }] = values;
  if (isLoad) return { sentence: withMove(access, names.map((name, k) => `${name} ${isBetween(values[k])} ${values[k].text}`).join(" and ")), label };
  const place = placesOf(step, access, each, form.index === null ? each * form.count * registers.length : each);
  const stored = registers.length > 1 ? `= ${names.join(" and ")}` : `${isBetween(values[0])} ${values[0].text}`;
  return { sentence: withMove(access, `${place} ${stored}`), label };
};
