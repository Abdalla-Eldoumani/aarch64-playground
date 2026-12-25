/**
 * Which registers a program shares between its functions, read off its own
 * instructions. The rule for calls says a function puts x19 to x28 back. A
 * program may instead keep one of them as a variable of the whole program: a
 * counter main sets and a helper adds to, or a result a helper leaves for
 * main. A call that left a register changed shares it when a value goes from
 * one function to another in it:
 *
 * - into the call: the function reads the value it finds there before it sets
 *   one, and another function sets the register;
 * - or out of it: the program reads the register after the call, before
 *   anything sets it.
 *
 * What is left is a register the function used for itself alone, which it had
 * to save. A function that destroys a value its caller still needs is read
 * from like the second kind. That is for the output to show, since the
 * program then goes on with a wrong value, and a hidden case is graded on its
 * output first.
 */

import type { FunctionLayout } from "@/lib/emulator/stack-frames";

/** The general registers one instruction reads and sets, by number; 31 is sp or the zero register. */
export interface RegisterUse {
  reads: number[];
  sets: number[];
  /** Of the reads, the registers a store only puts on the stack, through sp or fp. */
  stacked: number[];
}

const NONE: RegisterUse = { reads: [], sets: [], stacked: [] };

/**
 * Read from the instruction's class and its register fields, for every
 * instruction the assembler knows (register-use.playground.test.ts holds
 * this to what the machine does with each). The implied x0 to x8 of a system
 * call and x30 of a call are left out.
 */
export function registerUse(word: number): RegisterUse {
  const bits = (hi: number, lo: number) => (word >>> lo) & ((1 << (hi - lo + 1)) - 1);
  const [d, n, a, m] = [bits(4, 0), bits(9, 5), bits(14, 10), bits(20, 16)];
  const uses = (reads: number[], sets: number[]): RegisterUse => ({ reads, sets, stacked: [] });

  if (bits(28, 26) === 0b100) {
    // With an immediate.
    const group = bits(25, 23);
    const keepsRest = bits(30, 29) === (group === 5 ? 3 : 1); // movk; bfm and its aliases
    if (group < 2) return uses([], [d]); // adr, adrp
    if (group === 5) return uses(keepsRest ? [d] : [], [d]); // movz, movn, movk
    if (group === 6) return uses(keepsRest ? [n, d] : [n], [d]); // the bit fields
    if (group === 7) return uses([n, m], [d]); // extr
    return uses([n], [d]); // add, sub, and, orr, eor
  }
  if (bits(28, 26) === 0b101) {
    if (bits(30, 26) === 0b01101) return uses([d], []); // cbz, cbnz, tbz, tbnz
    if (bits(31, 25) === 0b1101011) return uses([n], []); // br, blr, ret
    return NONE;
  }
  if (bits(27, 27) === 1 && bits(25, 25) === 0) return loadStoreUse(bits, d, n, a, m);
  if (bits(27, 25) === 0b101) {
    if (bits(28, 24) === 0b11011) return uses([n, m, a], [d]); // madd and its kin
    if (bits(28, 21) === 0b11010110 && bits(30, 30) === 1) return uses([n], [d]); // rbit, rev, clz, cls
    if (bits(28, 21) === 0b11010010) return uses(bits(11, 11) ? [n] : [n, m], []); // ccmp, ccmn
    return uses([n, m], [d]);
  }
  // Floating point and vectors: only what crosses to or from a general register.
  if (bits(30, 24) === 0b0011110 && (bits(21, 21) === 0 || bits(15, 10) === 0)) {
    // scvtf, ucvtf and fmov read one; the fcvt family and fmov set one.
    return [2, 3, 7].includes(bits(18, 16)) ? uses([n], []) : uses([], [d]);
  }
  if (bits(29, 21) === 0b001110000 && bits(15, 15) === 0 && bits(10, 10) === 1) {
    const copy = bits(14, 11);
    if (copy === 1 || copy === 3) return uses([n], []); // dup, ins
    if (copy === 5 || copy === 7) return uses([], [d]); // smov, umov
  }
  return NONE;
}

function loadStoreUse(
  bits: (hi: number, lo: number) => number,
  t: number,
  n: number,
  t2: number,
  m: number,
): RegisterUse {
  const vector = bits(26, 26) === 1;
  const moves = (registers: number[], load: boolean, address: number[], movesBase: boolean): RegisterUse => {
    const data = vector ? [] : registers;
    return {
      reads: load ? address : [...address, ...data],
      sets: [...(load ? data : []), ...(movesBase ? [n] : [])],
      stacked: load || (n !== 31 && n !== 29) ? [] : data.filter((register) => !address.includes(register)),
    };
  };
  switch (bits(29, 28)) {
    case 0b00: // vector structures: bit 23 moves the base, by a register unless that is 31
      return vector ? moves([], true, bits(23, 23) && m !== 31 ? [n, m] : [n], bits(23, 23) === 1) : NONE;
    case 0b01: // ldr from the literal pool
      return moves([t], true, [], false);
    case 0b10: // pairs
      return moves([t, t2], bits(22, 22) === 1, [n], bits(23, 23) === 1);
    default: {
      const load = vector ? bits(22, 22) === 1 : bits(23, 22) !== 0;
      const indexed = bits(24, 24) === 0 && bits(21, 21) === 1;
      return moves([t], load, indexed ? [n, m] : [n], bits(24, 24) === 0 && !indexed && bits(10, 10) === 1);
    }
  }
}

/** What the code from some place on does with a register. */
interface Fate {
  /** Some path reads the value it finds there. */
  read: boolean;
  /** Some path comes to the end of its function with that value. */
  passed: boolean;
}

/** br, blr and ret: bits 21 and 22 tell them apart, bits 5 to 9 name the register. */
const BY_REGISTER = 0xd61f0000;
const BY_REGISTER_MASK = 0xff9ffc1f;

/** Whether the instruction is `mov xto, xfrom`, or the same of their w halves. */
const isMov = (word: number, to: number, from: number) => (word & 0x7fffffff) === (0x2a0003e0 | (from << 16) | to);

function memo<T>(work: (key: number) => T): (key: number) => T {
  const known = new Map<number, T>();
  return (key) => {
    if (!known.has(key)) known.set(key, work(key));
    return known.get(key) as T;
  };
}

/**
 * Two questions about x`register`, read off the instructions of a program that
 * starts at `start`. `wordAt` gives the one at an address, null outside it.
 *
 * `isShared`: whether the program shares it, asked when the call that entered
 * `entry` has left it changed. `returns` are the addresses the calls go back
 * to: that call's first, then those of the functions still waiting, main's
 * last.
 *
 * `untouched`: whether the program's first function may come to `site` before
 * anything set the register. Of a site outside that function it says yes.
 */
export function sharedRegisters(functions: readonly FunctionLayout[], wordAt: (pc: number) => number | null, start: number) {
  /** Where a jump at `pc` goes: its signed word offset is in bits `hi` down to `lo`. */
  const jump = (word: number, pc: number, hi: number, lo: number) =>
    pc + ((word << (31 - hi)) >> (31 - hi + lo)) * 4;

  // Every function a call can enter, with the places other functions' bl's
  // to it come back to: the layout's functions, and any other place in the
  // program a bl goes to.
  const sites = new Map<number, number[]>(functions.map((fn) => [fn.entry, []]));
  for (const fn of functions) {
    for (let pc = fn.entry; pc < fn.end; pc += 4) {
      const word = wordAt(pc) ?? 0;
      const target = jump(word, pc, 25, 0);
      if (word >>> 26 !== 0b100101 || target === fn.entry || wordAt(target) === null) continue;
      sites.set(target, [...(sites.get(target) ?? []), pc + 4]);
    }
  }
  // What no other function's bl goes to is reached through a pointer, as qsort's compare function is.
  const callbacks = [...sites].filter(([, from]) => from.length === 0).map(([entry]) => entry);

  const uses = memo((register) => {
    const setters = functions.filter((fn) => {
      for (let pc = fn.entry; pc < fn.end; pc += 4) if (registerUse(wordAt(pc) ?? 0).sets.includes(register)) return true;
      return false;
    });
    const fates = new Map<number, Fate>([...sites.keys()].map((entry) => [entry, { read: false, passed: false }]));

    /**
     * Whether `word` in `fn` keeps the register in one of x9 to x15 the way
     * others save it on the stack. Only a function that goes nowhere else can,
     * and nothing may read the copy but a mov back, in it or after it.
     */
    const keepsAside = (fn: FunctionLayout, word: number): boolean => {
      const copy = word & 31;
      if (register < 19 || copy < 9 || copy > 15 || !isMov(word, copy, register)) return false;
      for (let pc = fn.entry; pc < fn.end; pc += 4) {
        const at = wordAt(pc) ?? 0;
        const target = jump(at, pc, 25, 0);
        if ((at >>> 26 & 0b11111) === 0b00101 && (target < fn.entry || target >= fn.end)) return false; // b, bl
        if ((at & BY_REGISTER_MASK) >>> 0 === BY_REGISTER && (at >>> 21 & 3) !== 2) return false; // br, blr
        const { reads, sets } = registerUse(at);
        const moves = isMov(at, copy, register) || isMov(at, register, copy);
        if (!moves && (reads.includes(copy) || sets.includes(copy))) return false;
      }
      const from = sites.get(fn.entry) ?? [];
      return from.length > 0 && from.every((at) => !uses(copy).after(at).read);
    };

    /**
     * Follow every path from there until the register is set. A function
     * that was `called` and stores the register on the stack saves it there
     * if it sets one, and puts it back: there the value comes through.
     * With a `site`, coming there is what counts as a read.
     */
    const follow = (from: number, called: boolean, site?: number): Fate => {
      const READ = { read: true, passed: true };
      const seen = new Set<number>();
      const open = [from];
      let passed = false;
      for (let pc = open.pop(); pc !== undefined; pc = open.pop()) {
        if (seen.has(pc)) continue;
        seen.add(pc);
        if (pc === site) return READ;
        const within = pc;
        const isIn = (fn: FunctionLayout) => fn.entry <= within && within < fn.end;
        const setter = setters.find(isIn);
        const word = wordAt(pc);
        if (word === null) {
          passed = true; // a b into a library function, which returns to this one's caller
          continue;
        }
        const { reads, sets, stacked } = registerUse(word);
        if (called && setter && (stacked.includes(register) || keepsAside(setter, word))) passed = true;
        else if (site === undefined && reads.includes(register)) return READ;
        if (sets.includes(register)) continue;

        const top = word >>> 24;
        let goesOn = true;
        // The program's functions a bl or blr here can enter; none for a library's.
        let entered: Fate[] = [];
        if ((word & BY_REGISTER_MASK) >>> 0 === BY_REGISTER) {
          const kind = (word >>> 21) & 3;
          goesOn = kind === 1;
          if (kind === 1) entered = [...fates.values()]; // blr
          else passed = true; // ret, or a br to where one goes
          // A br also picks its place while the program runs, as a switch does: anywhere in its own function.
          const fn = kind === 0 && functions.find(isIn);
          if (fn) for (let to = fn.entry; to < fn.end; to += 4) open.push(to);
        } else if ((top & 0xfc) === 0x94) {
          const fate = fates.get(jump(word, pc, 25, 0)); // bl
          if (fate) entered = [fate];
          else if (callbacks.some((entry) => fates.get(entry)?.read)) return READ;
        } else if ((top & 0xfc) === 0x14) {
          goesOn = false;
          open.push(jump(word, pc, 25, 0)); // b
        } else if (top === 0x54 || (top & 0x7e) === 0x34) {
          open.push(jump(word, pc, 23, 5)); // b.cond, cbz, cbnz
        } else if ((top & 0x7e) === 0x36) {
          open.push(jump(word, pc, 18, 5)); // tbz, tbnz
        }

        if (site === undefined && entered.some((fate) => fate.read)) return READ;
        if (goesOn && (entered.length === 0 || entered.some((fate) => fate.passed))) open.push(pc + 4);
      }
      return { read: false, passed };
    };

    // Each function in terms of the ones it calls, again until nothing new comes out.
    for (let settled = false; !settled; ) {
      settled = true;
      for (const [entry, before] of fates) {
        const now = follow(entry, true);
        if (now.read === before.read && now.passed === before.passed) continue;
        settled = false;
        fates.set(entry, now);
      }
    }
    return {
      readsWhatItFinds: (entry: number) => fates.get(entry)?.read === true && setters.some((fn) => fn.entry !== entry),
      after: memo((at) => follow(at, false)),
      untouched: memo((site) => follow(start, false, site).read),
    };
  });

  const isShared = (register: number, entry: number, returns: readonly number[]): boolean => {
    const { readsWhatItFinds, after } = uses(register);
    // A function that leaves a result there for one of its callers leaves it at each call, though none uses this one.
    if (readsWhatItFinds(entry) || sites.get(entry)?.some((at) => after(at).read)) return true;
    for (const at of returns) {
      const { read, passed } = after(at);
      if (read || !passed) return read;
    }
    return false;
  };
  const inFirst = (site: number) => functions.some((fn) => fn.entry === start && start <= site && site < fn.end);
  return { isShared, untouched: (register: number, site: number) => !inFirst(site) || uses(register).untouched(site) };
}
