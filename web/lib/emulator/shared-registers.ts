/**
 * When a call may leave x19 to x28 changed, read off the program's own
 * instructions. The rule says a function puts them back, so that its caller
 * can keep values there. Two kinds of course program change one and take
 * nothing from anybody, and their calls are excused:
 *
 * - The whole program uses the register as one shared variable: some function
 *   reads the value it finds there before it sets one, and another function
 *   uses the register too, so values pass between them in it. Storing it on
 *   the stack saves it and is no such read.
 * - No function waiting for the call uses any of x19 to x28.
 */

import { decodeFields } from "@/lib/emulator/decode-fields";
import type { FunctionLayout } from "@/lib/emulator/stack-frames";

/** What one instruction does with the general registers, and where the program can go from it. */
interface Step {
  reads: number[];
  sets: number[];
  next: number[];
}

/** br and ret, through any register: bit 22 tells them apart, bits 5 to 9 name the register. */
const LEAVES = 0xd61f0000;
const LEAVES_MASK = 0xffbffc1f;

function decodeStep(word: number, pc: number): Step {
  const { fields, destIndex } = decodeFields(word);
  const base = fields.find((field) => field.label === "Rn")?.meaning;
  const saves = destIndex === null && (base === "sp/xzr" || base === "x29");
  const step: Step = { reads: [], sets: [], next: [pc + 4] };
  fields.forEach((field, i) => {
    const register = field.kind === "register" && /^[xw](\d+)$/.exec(field.meaning ?? "")?.[1];
    if (!register) return;
    // An ldp loads two registers and names one as its destination.
    if (i === destIndex || (field.label === "Rt2" && destIndex !== null)) step.sets.push(Number(register));
    else if (!saves || !field.label.startsWith("Rt")) step.reads.push(Number(register));
  });

  // The signed word offset in bits `hi` down to `lo`.
  const target = (hi: number, lo: number) => pc + ((word << (31 - hi)) >> (31 - hi + lo)) * 4;
  const top = word >>> 24;
  if ((top & 0xfc) === 0x14) step.next = [target(25, 0)]; // b
  else if (top === 0x54 || (top & 0x7e) === 0x34) step.next.push(target(23, 5)); // b.cond, cbz, cbnz
  else if ((top & 0x7e) === 0x36) {
    // tbz and tbnz, which decodeFields leaves as one unsplit word.
    step.next.push(target(18, 5));
    step.reads.push(word & 31);
  } else if ((word & LEAVES_MASK) >>> 0 === LEAVES) step.next = [];
  return step;
}

function memo<T>(work: (key: number) => T): (key: number) => T {
  const known = new Map<number, T>();
  return (key) => {
    if (!known.has(key)) known.set(key, work(key));
    return known.get(key) as T;
  };
}

/**
 * Answers why a call that left x`register` changed is excused, in words, or
 * undefined when it counts. `callers` are the entries of the functions still
 * waiting; `wordAt` gives the instruction at an address, null outside the
 * program.
 */
export function registerExcuses(functions: readonly FunctionLayout[], wordAt: (pc: number) => number | null) {
  /** Whether some path from `entry` comes to a step that is `wanted`, before one that sets `until`. */
  const meets = (entry: number, wanted: (step: Step) => boolean, until?: number): boolean => {
    const seen = new Set<number>();
    const open = [entry];
    for (let pc = open.pop(); pc !== undefined; pc = open.pop()) {
      const word = seen.has(pc) ? null : wordAt(pc);
      seen.add(pc);
      if (word === null) continue;
      const step = decodeStep(word, pc);
      if (wanted(step)) return true;
      if (until === undefined || !step.sets.includes(until)) open.push(...step.next);
    }
    return false;
  };
  const uses = (entry: number, wanted: (register: number) => boolean) =>
    meets(entry, ({ reads, sets }) => reads.some(wanted) || sets.some(wanted));
  const sharedReader = memo((register) => {
    const reader = functions.find((fn) => meets(fn.entry, ({ reads }) => reads.includes(register), register));
    return functions.some((fn) => fn !== reader && uses(fn.entry, (r) => r === register)) ? reader : undefined;
  });
  const keepsValues = memo((entry) => uses(entry, (r) => r >= 19 && r <= 28));

  return (register: number, callers: readonly number[]): string | undefined => {
    const reader = sharedReader(register);
    if (reader) {
      return `${reader.name} reads the value it finds in x${register}, so the whole program uses x${register} as one shared variable`;
    }
    return callers.some(keepsValues)
      ? undefined
      : "no function waiting for the call uses x19 to x28, so none of them loses a value";
  };
}
