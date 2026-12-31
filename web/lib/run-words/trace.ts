/**
 * What each register held at each step of a recording, and what an address in
 * one is called. A recording has numbers only, so a name is followed back to
 * the instruction that made the address: `ldr x9, =nums` is where `nums[1]`
 * comes from, `add x1, fp, a_s` where `a_s` does, through copies, sums, stores
 * and calls. The frames view names an address by the machine's live frames
 * (`slotAt`), which a recording does not have. An address no such instruction
 * is found for goes without a name, but for the one that lies in the data: the
 * label there is the assembler's.
 */

import { CLOBBER_HEX } from "@/lib/emulator/clobber-note";
import { regionFor } from "@/lib/emulator/memory-map";
import type { Recording } from "@/lib/emulator/recording";
import { pcToSourceLine } from "@/lib/emulator/source-lines";
import { LANE_BYTES, type LaneWidth } from "@/lib/emulator/vector-lanes";
import {
  FP,
  LR,
  registerOf,
  SP,
  splitOperands,
  V0,
  widthOf,
  type Instruction,
  type Operand,
  type ProgramText,
  type Register,
} from "@/lib/run-words/program";

/** Where an address came from: a label, a slot of a frame, or a place without a name. */
interface Place {
  name: string | null;
  at: number;
  /** The step that made it, for the frame a slot is in; -1 for a label, which every function shares. */
  step: number;
}

/** A register holds an address, a number, or something the recording does not say the source of. */
type Origin = Place | "number" | "unknown";

export interface Access {
  base: Register & { number: number };
  baseName: string;
  /** Null where the offset is an expression the words do not work out. */
  address: number | null;
  /** The offset as written, when it is a name and the base is fp or sp. */
  slot: string | null;
  /** The same from any other base: the part of a record the student gave a name. */
  field: string | null;
  isIndexed: boolean;
  /** How far the instruction moves the base, and whether it does so first. */
  moves: number;
  movesFirst: boolean;
  /** The brackets as written. */
  written: string;
}

/** Library functions that hand back a block of their own, and those that hand back a pointer into one they are given. */
const NEW_BLOCK = new Set(["malloc", "calloc", "realloc", "fopen"]);
const INTO_ARGUMENT: Record<string, number> = {
  strcpy: 0, strncpy: 0, strcat: 0, strchr: 0, strstr: 0, strtok: 0, memset: 0, memcpy: 0, memmove: 0, fgets: 0, bsearch: 1,
};

export class RunTrace {
  readonly count: number;
  /** For each register, its writes in order, as places in `recording.registers`. */
  private readonly writesTo: number[][] = Array.from({ length: 64 }, () => []);
  private readonly stepOfWrite: Uint32Array;
  /** The first step of the call each step is in; -1 when that lies before the recording. */
  private readonly entered: Int32Array;
  /** Functions the program only hands out by address, as to qsort: the frame layout knows those a `bl` names. */
  private readonly calledByAddress = new Map<number, string>();
  private readonly hasLines: boolean;
  private readonly origins = new Map<number, Origin>();
  /** The registers some line that ran loads or stores by. */
  private bases: Set<number> | null = null;
  private stores: Map<number, number[]> | null = null;
  /** By name and line, how the run finds its places under it (`reachOf`). */
  private reaches: Map<string, Map<number, number[]>> | null = null;

  constructor(
    readonly text: ProgramText,
    readonly recording: Recording,
  ) {
    const { count, ends, registers, depths, pcs } = recording;
    this.count = count;
    this.hasLines = recording.lines.some((line) => line > 0);
    this.stepOfWrite = new Uint32Array(registers.length);
    for (let i = 0, k = 0; i < count; i++) {
      for (; k < ends.registers[i]; k++) {
        this.writesTo[registers[k]].push(k);
        this.stepOfWrite[k] = i;
      }
    }
    this.entered = new Int32Array(count);
    const open: number[] = [];
    for (let i = 0; i < count; i++) {
      const depth = depths[i];
      const isNew = i === 0 ? recording.first === 0 : depth > depths[i - 1] || pcs[i] === pcs[open[depth]];
      if (isNew) open[depth] = i;
      if (isNew && i > 0 && !text.program.functions.some(({ entry }) => entry === pcs[i])) {
        const label = this.label(BigInt(pcs[i]));
        if (label) this.calledByAddress.set(pcs[i], label);
      }
      this.entered[i] = open[depth] ?? -1;
    }
  }

  line(i: number): number {
    const { lines, pcs } = this.recording;
    const { regions, source } = this.text.program;
    // A step without a line is padding between functions. A program without a
    // directive has no line map at all, and its lines are counted.
    if (this.hasLines) return lines[i];
    return pcToSourceLine((pcs[i] - (regions.find(({ name }) => name === ".text")?.start ?? 0)) / 4, source) ?? 0;
  }

  instruction(i: number): Instruction | null {
    return this.text.instruction(this.line(i));
  }

  functionAt(pc: number): string | null {
    const found = this.text.program.functions.find(({ entry, end }) => entry <= pc && pc < end);
    let [entry, name] = [found?.entry ?? 0, found?.name ?? null];
    for (const [at, label] of this.calledByAddress) if (at <= pc && at > entry) [entry, name] = [at, label];
    return name;
  }

  /**
   * The student's one name for a register at a line, or null. A name for the
   * width asked about comes before one for the other, and of two names for it
   * the one the function there uses.
   */
  nameOf(register: number, bits: number, line: number): string | null {
    const spelled = register > SP ? `${{ 32: "s", 64: "d" }[bits] ?? "v"}${register - V0}` : `${bits === 32 ? "w" : "x"}${register}`;
    const names = [...this.text.registerNames(line)].filter(([, text]) => registerOf(text)?.number === register);
    const exact = names.filter(([, text]) => text === spelled);
    const candidates = (exact.length > 0 ? exact : names).map(([name]) => name);
    if (candidates.length < 2) return candidates[0] ?? null;
    const owner = this.text.functionOn(line);
    const own = owner ? candidates.filter((name) => this.text.wordsIn(owner).has(name)) : [];
    return own.length === 1 ? own[0] : null;
  }

  firstStepOfCall(i: number): number {
    return this.entered[i];
  }

  /** The last write of a register before step `i`, or -1. */
  private writeBefore(register: number, i: number): number {
    const to = i > 0 ? this.recording.ends.registers[i - 1] : 0;
    const list = this.writesTo[register];
    let [low, high] = [0, list.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (list[middle] < to) low = middle + 1;
      else high = middle;
    }
    return low > 0 ? list[low - 1] : -1;
  }

  /** The step that last wrote a register before step `i`, or -1. */
  writerBefore(register: number, i: number): number {
    const k = this.writeBefore(register, i);
    return k < 0 ? -1 : this.stepOfWrite[k];
  }

  /** All the bits a register held as step `i` began; at `count`, as the recording ended. */
  held(register: number, i: number): bigint {
    const { values, registersBefore } = this.recording;
    const k = this.writeBefore(register, i);
    const [low, high] = k < 0 ? registersBefore.subarray(register * 2) : values.subarray(k * 4 + 2);
    return register < V0 ? low : low | (high << 64n);
  }

  wrote(register: number, i: number): boolean {
    return this.writerBefore(register, i + 1) === i;
  }

  /** The registers step `i` wrote. */
  written(i: number): number[] {
    const { ends, registers } = this.recording;
    return [...registers.subarray(i ? ends.registers[i - 1] : 0, ends.registers[i])];
  }

  /** Whether a register holds only what a library call left there, or a copy of that. */
  isLost(register: number, i: number): boolean {
    const held = this.held(register, i);
    // Every copy has the low half, and few numbers do.
    if (BigInt.asUintN(32, held) !== BigInt(`0x${CLOBBER_HEX.slice(8)}`)) return false;
    if (!this.isCopied(register, i)) return held === BigInt(`0x${register < V0 ? CLOBBER_HEX : CLOBBER_HEX.repeat(2)}`);
    const writer = this.writerBefore(register, i);
    const { op, operands } = this.instruction(writer) ?? { op: "", operands: [] };
    if (/^f?mov$/.test(op)) return operands[1]?.register?.number != null && this.isLost(operands[1].register.number, writer);
    const access = /^ld[rp]$/.test(op) ? this.access(writer) : null;
    if (access?.address == null) return false;
    const store = this.storeTo(access.address + (operands[0].register?.number === register ? 0 : 8), writer);
    return store?.register != null && this.isLost(store.register, store.step);
  }

  /** A line of the program wrote what a register holds, and no library call did. */
  isCopied(register: number, i: number): boolean {
    const writer = this.writerBefore(register, i);
    return writer >= 0 && !this.ranLibrary(writer);
  }

  /** Code that is not the program's ran in step `i`, and part of what it wrote is that code's: a call of the C
   *  library, or the `ret` of a compare function, which qsort goes on from. */
  ranLibrary(i: number): boolean {
    return this.recording.calls[i] === 1;
  }

  /** The library function step `i` called; "" for one called through a register, null for any other step. */
  libraryCall(i: number): string | null {
    const { op, operands: [target] = [] } = this.instruction(i) ?? {};
    if (op === "bl" && target) return this.text.labels.has(target.text) ? null : target.text;
    if (op !== "blr" || target?.register?.number == null) return null;
    return this.functionAt(Number(this.held(target.register.number, i))) === null ? "" : null;
  }

  /** Step `i` calls a library function that calls one of the program's next, as qsort does its compare function. */
  isCallback(i: number): boolean {
    const { depths, pcs } = this.recording;
    return i + 1 < this.count && this.libraryCall(i) !== null && depths[i + 1] > depths[i] && this.functionAt(pcs[i + 1]) !== null;
  }

  /** The label that stands exactly at an address. */
  private label(value: bigint): string | null {
    const below = value < BigInt(Number.MAX_SAFE_INTEGER) ? this.text.labelBelow(Number(value)) : null;
    return below && below.at === Number(value) ? below.name : null;
  }

  /** Where what a register holds as step `i` begins came from. */
  private origin(register: number, i: number): Origin {
    const k = this.writeBefore(register, i);
    if (k < 0) return this.isUnseenNumber(register, this.held(register, i)) ? "number" : "unknown";
    let origin = this.origins.get(k);
    if (!origin) this.origins.set(k, (origin = this.makerOf(register, this.stepOfWrite[k])));
    return origin;
  }

  /** In a recording that starts in the middle of a run, what no step says the source of is taken for an address only
   *  in a register the program loads or stores by, and where it is a label's. */
  private isUnseenNumber(register: number, value: bigint): boolean {
    if (this.recording.first === 0 || register >= FP || this.label(value)) return false;
    if (!this.bases) {
      this.bases = new Set();
      for (const line of new Set(Array.from({ length: this.count }, (_, i) => this.line(i)))) {
        for (const { text } of this.text.instruction(line)?.operands ?? []) {
          const base = /^\[\s*(\w+)/.exec(text);
          if (base) this.bases.add(registerOf(base[1])?.number ?? -1);
        }
      }
    }
    return !this.bases.has(register);
  }

  private makerOf(register: number, i: number): Origin {
    const value = Number(this.held(register, i + 1));
    const unnamed: Place = { name: null, at: value, step: i };
    if (register === SP || register === FP || register === LR) return unnamed;
    const called = this.libraryCall(i);
    if (this.isCallback(i)) return "unknown";
    if (called !== null) {
      if (register !== 0 || value === 0) return "number";
      if (NEW_BLOCK.has(called)) return unnamed;
      return called in INTO_ARGUMENT ? this.origin(INTO_ARGUMENT[called], i) : "number";
    }
    const { op, operands } = this.instruction(i) ?? { op: "", operands: [] };
    if (operands.length === 0 || this.ranLibrary(i)) return "unknown";
    const [to, ...from] = operands;
    const access = this.access(i);
    if (access?.base.number === register && access.moves) return this.origin(register, i);
    // An m4 call stands for the register.
    if (!to.register && op !== "svc") return "unknown";
    if (operands.find((each) => each.register?.number === register)?.register?.bits !== 64) return "number";
    if (access) {
      const into = to.register?.number === register ? 0 : 8;
      const origin = this.loaded(access.address === null ? null : access.address + into, access.base.number, value, i);
      return origin === "unknown" && this.isUnseenNumber(register, BigInt(value)) ? "number" : origin;
    }
    const label = this.labelMade(i);
    if (label) return label;
    if (op === "ldr" && this.takesAddress(i - 1)) return this.loaded(Number(this.held(register, i)), register, value, i);
    const sources = from.map((each) => each.register?.number);
    const [first, second] = sources.map((number) => (number == null ? "number" : this.origin(number, i)) as Origin);
    switch (op) {
      case "mov":
        return sources[0] === SP || sources[0] === FP ? unnamed : (first ?? "number");
      case "add":
      case "sub":
      case "adds":
      case "subs": {
        if (sources[0] === SP || sources[0] === FP) {
          return { ...unnamed, name: isName(from[1]?.written) && sources[1] == null ? from[1].written : null };
        }
        if (typeof first === "object" && typeof second === "object") return op.startsWith("sub") ? "number" : "unknown";
        if (typeof first === "object") return first;
        if (typeof second === "object" && op.startsWith("add")) return second;
        return first === "unknown" || second === "unknown" ? "unknown" : "number";
      }
      case "and":
      case "bic":
        return typeof first === "object" ? unnamed : "number";
      case "madd":
      case "smaddl":
      case "umaddl": {
        const base = sources[2] == null ? "number" : this.origin(sources[2], i);
        return typeof base === "object" ? base : "number";
      }
      case "csel":
        return (sources[0] != null && Number(this.held(sources[0], i)) === value ? first : second) ?? "number";
      case "adrp":
        return unnamed;
      default:
        return "number";
    }
  }

  /** The name whose address step `i` makes: `ldr x0, =nums`, `adr x0, nums`, `add x0, x0, :lo12:nums`. */
  labelMade(i: number): Place | null {
    const { op, operands } = this.instruction(i) ?? { op: "", operands: [] };
    const last = operands[operands.length - 1];
    const takesAddress = this.takesAddress(i);
    const lead = op === "ldr" && !takesAddress ? /^=\s*/ : op.startsWith("adr") || takesAddress ? /^/ : op === "add" ? /^#?:lo12:/ : null;
    if (!last || !lead?.test(last.text)) return null;
    const nameIn = (text: string) => /^[A-Za-z_.$][\w.$]*/.exec(text.replace(lead, ""))?.[0];
    const [name, written] = [nameIn(last.text), nameIn(last.written)];
    if (!name) return null;
    const at = this.text.labels.get(name);
    if (at !== undefined) return { name, at, step: -1 };
    const made = this.written(i)[0];
    if (op === "adrp" || made === undefined) return null;
    const place = { at: Number(this.held(made, i + 1)), step: -1 };
    // m4 has made another word of a label that has a register's name: the student's own stands.
    if (written && this.text.lineOfLabel(written) > 0) return { name: written, ...place };
    // A name of the C library, such as stdin, is on no line of the program.
    return op === "ldr" && this.text.constant(name) === null ? { name, ...place } : null;
  }

  /** A load that has a name and no `=`, `ldr x0, limit`, is two instructions of the machine on one line. This is the
   *  first of them, which takes the address. */
  takesAddress(i: number): boolean {
    const { op, operands } = this.instruction(i) ?? { op: "", operands: [] };
    if (!/^ldr(?:sw)?$/.test(op) || !/^[A-Za-z_.$]/.test(operands[1]?.text ?? "")) return false;
    const [pc, { program }] = [this.recording.pcs[i], this.text];
    return program.lineLabel(pc) !== null && program.lineLabel(pc) === program.lineLabel(pc + 4);
  }

  /** What a load found at an address it had from register `base`: one some step stored there, or one the program's
   *  data has. */
  private loaded(address: number | null, base: number, value: number, i: number): Origin {
    if (address === null) return "unknown";
    const from = this.origin(base, i);
    // What stdin holds is an address of the C library's own.
    const isLibrary = typeof from === "object" && from.step < 0 && this.text.lineOfLabel(from.name ?? "") === 0;
    if (isLibrary) return { name: null, at: value, step: i };
    const store = this.storeTo(address, i);
    if (store) return store.register !== null && store.register < V0 ? this.origin(store.register, store.step) : "number";
    const label = this.label(BigInt(value));
    if (label) return { name: label, at: value, step: -1 };
    return this.dataLabelAt(address) ? "number" : "unknown";
  }

  /** The last write to an address before step `i`, in the recording, and the register it stored: null for a
   *  library call's, and for a store of another width. */
  storeTo(address: number, i: number): { step: number; register: number | null } | null {
    const { memory, ends } = this.recording;
    if (!this.stores) {
      this.stores = new Map();
      for (let step = 0, k = 0; step < this.count; step++) {
        for (; k < ends.memory[step]; k++) {
          for (let at = memory[k * 3]; at < memory[k * 3] + Math.min(memory[k * 3 + 1], 16); at += 8) {
            const steps = this.stores.get(at);
            if (steps) steps.push(step);
            else this.stores.set(at, [step]);
          }
        }
      }
    }
    const step = this.stores.get(address)?.findLast((each) => each < i);
    if (step === undefined) return null;
    const { op, operands } = this.instruction(step) ?? { op: "", operands: [] };
    const start = memory[(step ? ends.memory[step - 1] : 0) * 3];
    const from = operands[op === "stp" && address !== start ? 1 : 0]?.register;
    return { step, register: /^st(?:r|p|ur)$/.test(op) && from?.bits === 64 ? from.number : null };
  }

  /** The value of an operand that may be shifted or widened: a register, or an immediate. */
  amount(text: string, modifier: string | undefined, i: number, register = registerOf(text)): bigint | null {
    let value = register ? BigInt.asIntN(register.bits, this.read(register, i)) : this.text.constant(text);
    const [, how, by] = /^([a-z]+)\s*(.*)$/i.exec(modifier ?? "") ?? [];
    if (value === null || !how) return value;
    const count = by ? this.text.constant(by) : 0n;
    if (count === null) return null;
    const [, sign, size] = /^([su])xt([bhwx])$/i.exec(how) ?? [];
    if (sign) {
      const bits = { b: 8, h: 16, w: 32, x: 64 }[size.toLowerCase()]!;
      value = sign.toLowerCase() === "s" ? BigInt.asIntN(bits, value) : BigInt.asUintN(bits, value);
      return value << count;
    }
    if (/^lsl$/i.test(how)) return value << count;
    if (/^asr$/i.test(how)) return value >> count;
    if (/^ror$/i.test(how) && register) {
      const pattern = BigInt.asUintN(register.bits, value);
      return BigInt.asUintN(register.bits, (pattern >> count) | (pattern << (BigInt(register.bits) - count)));
    }
    return /^lsr$/i.test(how) && register ? BigInt.asUintN(register.bits, value) >> count : null;
  }

  /** The bits an operand reads of its register as step `i` begins. */
  read({ number, bits, lanes }: Register, i: number): bigint {
    if (number === null) return 0n;
    return BigInt.asUintN(bits, this.held(number, i) >> BigInt((lanes?.index ?? 0) * bits));
  }

  /** The brackets of a load or a store, worked out as step `i` found the registers in them. */
  access(i: number): Access | null {
    const { operands } = this.instruction(i) ?? { operands: [] };
    const at = operands.findIndex(({ text }) => text.startsWith("["));
    if (at < 0) return null;
    const inside = (text: string) => splitOperands(text.replace(/^\[|\]!?$/g, ""));
    const [baseText, offset, modifier] = inside(operands[at].text);
    const [baseName, slot] = inside(operands[at].written);
    const base = registerOf(baseText);
    if (base?.number == null) return null;
    const [before, after] = [Number(this.held(base.number, i)), Number(this.held(base.number, i + 1))];
    const movesFirst = operands[at].text.endsWith("!");
    const moves = movesFirst || operands[at + 1] ? after - before : 0;
    const low = /^:lo12:(.*)$/.exec(offset ?? "");
    const plus = low
      ? BigInt((this.text.labels.get(low[1]) ?? 0) & 0xfff)
      : offset
        ? this.amount(offset, modifier, i)
        : 0n;
    const isIndexed = registerOf(offset) !== null;
    const isFrame = base.number === SP || base.number === FP;
    const name = !isIndexed && isName(slot) ? slot : null;
    return {
      base: { ...base, number: base.number },
      baseName,
      address: movesFirst ? after : plus === null ? null : before + Number(plus),
      slot: isFrame && !moves ? name : null,
      field: isFrame || moves ? null : name,
      isIndexed,
      moves,
      movesFirst,
      written: operands[at].written.replace(/!$/, ""),
    };
  }

  private dataLabelAt(address: number) {
    const region = regionFor(address, this.text.program.regions)?.name;
    return region && /^\.(?:data|bss|rodata|text)$/.test(region) ? this.text.labelBelow(address) : null;
  }

  /** What the student calls the memory a load or store of `width` bytes reaches, or null. */
  accessName(i: number, access: Access, width: number): string | null {
    if (access.slot) return access.slot;
    if (access.address === null) return null;
    let origin = this.origin(access.base.number, i);
    if (origin === "unknown") {
      const label = this.dataLabelAt(access.address);
      if (label) origin = { ...label, step: -1 };
    }
    return typeof origin === "object" ? this.nameIn(origin, access.address, width, access.isIndexed, i) : null;
  }

  /** Whether a value lies in the machine's memory, at the stack's far end, where sp starts, or in the C library's own
   *  data, two pages past its stubs. */
  private isPlace(value: number): boolean {
    const { regions } = this.text.program;
    const isPast = ({ name, end }: (typeof regions)[number]) =>
      (name === "stack" && end === value) || (name === "host stubs" && value >= end && value < end + 8192);
    return regionFor(value, regions) !== null || regions.some(isPast);
  }

  /** What an address in a register is called ("" for one without a name), or null when what it holds is a number. */
  addressName(register: number, i: number): string | null {
    const held = this.held(register, i);
    if (held > BigInt(Number.MAX_SAFE_INTEGER) || held === 0n) return null;
    const value = Number(held);
    let origin = this.origin(register, i);
    if (origin === "unknown") {
      const label = this.label(held);
      if (label) origin = { name: label, at: value, step: -1 };
      else return this.isPlace(value) ? "" : null;
    }
    if (typeof origin !== "object") return null;
    // What is left of an address after `and x9, x9, 15` is a number again.
    return this.nameIn(origin, value, null, false, i) ?? (this.isPlace(value) ? "" : null);
  }

  /** The brackets of a place in a frame that no line has a name for: `[fp, 16]`, after `add x1, fp, 16`. */
  bracketsOf(register: number, i: number): string | null {
    const origin = this.origin(register, i);
    const base = typeof origin === "object" ? this.instruction(origin.step)?.operands[1] : null;
    const number = base?.register?.number;
    if (typeof origin !== "object" || !base || (number !== SP && number !== FP)) return null;
    const offset = this.held(register, i) - this.held(number, origin.step);
    return `${this.ownerOf(origin.step, i)}[${base.written}${offset ? `, ${offset}` : ""}]`;
  }

  /**
   * Whether what lies under a name is records, and not values of `size` bytes in
   * a row as `name[2]` would say. The run shows it: some line reaches a part by a
   * name of its own (`[book_r, PAGES]`), takes two parts at once (`ldp x0, x1,
   * [x9]`) or goes on by another size (`madd x9, i_r, size_r, base_r`), and none
   * goes from one value to the next.
   */
  private holdsRecords(name: string, size: number): boolean {
    return this.reachesOf(name).some((each) => !each.includes(size)) && !this.isRow(name, size);
  }

  /** Some line goes from one value of `size` bytes under a name to the next. */
  private isRow(name: string, size: number): boolean {
    return this.reachesOf(name).some((each) => each.every((by) => by === size));
  }

  private reachesOf(name: string): number[][] {
    this.reaches ??= this.reachesByName();
    return [...(this.reaches.get(name)?.values() ?? [])].filter((each) => each.length > 0);
  }

  private reachesByName(): Map<string, Map<number, number[]>> {
    const found = new Map<string, Map<number, number[]>>();
    for (let i = 0; i < this.count; i++) {
      const reach = this.reachOf(i);
      const origin = reach && this.origin(reach.base, i);
      if (!origin || typeof origin !== "object" || origin.name === null) continue;
      const lines = found.get(origin.name) ?? new Map<number, number[]>();
      found.set(origin.name, lines);
      // Of an index and the size it is multiplied by, the size is the one that stays the same.
      const known = lines.get(this.line(i));
      lines.set(this.line(i), known ? known.filter((by) => reach.by.includes(by)) : reach.by);
    }
    return found;
  }

  /** The register step `i` finds a place from and the size it goes on by, or both numbers of the product that is
   *  one; 0 for a part with a name. Null where the step says nothing of it. */
  private reachOf(i: number): { base: number; by: number[] } | null {
    const { op, operands } = this.instruction(i) ?? { op: "", operands: [] };
    const from = (base: number | null | undefined, by: number[] | null) => (base == null || !by ? null : { base, by });
    const productAt = (step: number, parts: Operand[]) => parts.map(({ text }) => Number(this.amount(text, undefined, step)));
    /** What an index was multiplied by, on the line itself (`lsl 3`) or on the one that made it. */
    const scaleOf = (index: number, shift = ""): number[] | null => {
      const maker = this.instruction(this.writerBefore(index, i));
      if (!/\d$/.test(shift) && /^(?:mul|[su]mull)$/.test(maker?.op ?? "")) {
        return productAt(this.writerBefore(index, i), maker!.operands.slice(1, 3));
      }
      const count = /\d$/.test(shift) ? shift.replace(/^[a-z]+/i, "") : maker?.op === "lsl" ? maker.operands[2].text : "";
      const places = this.text.constant(count);
      return places === null ? null : [2 ** Number(places)];
    };
    if (/^(?:ld|st)/.test(op)) {
      const [access, value] = [this.access(i), operands[0].register];
      // Several values at once say nothing of the size of one.
      if (!access || !value || value.bits === 128) return null;
      const width = widthOf(op, value);
      const isPair = /^(?:ld|st)n?p$/.test(op) && width === 8 && !access.moves;
      if (access.field || isPair) return from(access.base.number, [0]);
      if (Math.abs(access.moves) === width) return from(access.base.number, [width]);
      if (!access.isIndexed) return null;
      const [, index, shift] = splitOperands(operands[operands.length - 1].text.replace(/^\[|\]$/g, ""));
      return from(access.base.number, scaleOf(registerOf(index)!.number ?? -1, shift) ?? [width]);
    }
    if (/^[su]?madd/.test(op)) return from(operands[3]?.register?.number, productAt(i, operands.slice(1, 3)));
    if (op !== "add") return null;
    const [to, base, plus, shift] = operands;
    if (plus?.register?.number != null) return from(base.register?.number, scaleOf(plus.register.number, shift?.text));
    // `add book_r, book_r, BOOK_SIZE`
    const isStep = isName(plus?.written) && to.register?.number === base?.register?.number;
    return isStep ? from(base.register?.number, productAt(i, [plus])) : null;
  }

  /** What lies some bytes into a slot of the frame step `i` runs in: the second register of a pair. */
  slotPart(name: string, offset: number, i: number): string {
    return this.nameIn({ name, at: 0, step: i }, offset, offset, false, i)!;
  }

  /** What the program's data has under a name an access was given: null for a slot of a frame. */
  dataOf(place: string | null) {
    const label = place?.split(/\[| \+/)[0] ?? "";
    return this.text.labels.has(label) ? this.text.dataUnder(label) : null;
  }

  /** The lanes to show a whole vector register in when the operand names none: by the data it was loaded from,
   *  or by the instruction that made it. */
  lanesFor(place: string | null, register: number, i: number): NonNullable<Register["lanes"]> {
    const size = this.dataOf(place)?.size;
    const width = (Object.keys(LANE_BYTES) as LaneWidth[]).find((each) => LANE_BYTES[each] === size);
    if (width) return { width, count: 16 / LANE_BYTES[width], index: null };
    const maker = this.instruction(this.writerBefore(register, i));
    return maker?.operands[0]?.register?.lanes ?? { width: "b", count: 16, index: null };
  }

  private nameIn({ name, at, step }: Place, address: number, width: number | null, isIndexed: boolean, i: number): string | null {
    const offset = address - at;
    if (name === null || offset < 0) return null;
    if (step < 0) {
      const data = this.text.dataUnder(name);
      const size = data.size === undefined ? width : data.size;
      const isMany = data.hasMany(size) && !(size && this.holdsRecords(name, size));
      if (offset === 0 && (width === null || !isMany || !size)) return name;
      return size && isMany && offset % size === 0 ? `${name}[${offset / size}]` : `${name} + ${offset}`;
    }
    const own = this.ownerOf(step, i) + name;
    const isListed = this.text.program.functions.some(({ arrays }) => arrays.some((array) => array.name === name));
    const isArray = isIndexed || isListed || (width !== null && this.isRow(name, width));
    const isRecords = width !== null && this.holdsRecords(name, width);
    if (offset === 0 && (width === null || !isArray || isRecords)) return own;
    return width && isArray && !isRecords && offset % width === 0 ? `${own}[${offset / width}]` : `${own} + ${offset}`;
  }

  /** Whose frame a slot named at `step` is in, when it is not the one step `i` runs in. */
  private ownerOf(step: number, i: number): string {
    if (this.entered[step] === this.entered[i]) return "";
    const { pcs } = this.recording;
    const owner = this.functionAt(pcs[step]);
    return owner && owner !== this.functionAt(pcs[i]) ? `${owner}'s ` : "an earlier call's ";
  }
}

/** A name, and not a number or a register. */
const isName = (text = "") => /^[A-Za-z_]\w*$/.test(text) && registerOf(text) === null;
