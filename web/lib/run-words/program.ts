/**
 * A program's text, as the words of its run need it (words.ts): the
 * instruction on a line, with each operand as the student wrote it and as m4
 * hands it to the assembler, what a constant is worth, and what lies under a
 * data label.
 */

import { extractAliases } from "@/lib/asm/explain-line";
import { withoutComment } from "@/lib/asm/without-comment";
import { parseIntOperand } from "@/lib/emulator/flag-math";
import type { MemoryRegion } from "@/lib/emulator/memory-map";
import type { FunctionLayout } from "@/lib/emulator/stack-frames";
import { LANE_BYTES, type LaneWidth } from "@/lib/emulator/vector-lanes";
import { labelElementSize } from "@/lib/emulator/watch-expr";

/** What a page has of the program a recording was made of. */
export interface RunProgram {
  /** The text the machine read, all its files. */
  source: string;
  /** What the assembler made of each name in `symbolNames(source)`: a label's
   *  address, a constant's value. */
  symbols: ReadonlyMap<string, number>;
  functions: readonly FunctionLayout[];
  regions: readonly MemoryRegion[];
  /** "line 36", or "ui.s line 269" in a helper file. */
  lineLabel: (addr: number) => string | null;
}

export interface Register {
  /** As a recording numbers them: xN is N, sp 31, vN 32 + N. Null for xzr and wzr. */
  number: number | null;
  /** How much of it the operand reads. */
  bits: number;
  /** A vector's lanes in the form written, or the one lane it names. */
  lanes: { width: LaneWidth; count: number; index: number | null } | null;
}

export const FP = 29;
export const LR = 30;
export const SP = 31;
export const V0 = 32;

export function registerOf(text = ""): Register | null {
  const word = text.trim().toLowerCase();
  const named = { sp: SP, wsp: SP, fp: FP, lr: LR }[word];
  if (named) return { number: named, bits: word === "wsp" ? 32 : 64, lanes: null };
  const [, file, digits] = /^([xwbhsdqv])(\d+|zr)$/.exec(word) ?? [];
  if (file === "x" || file === "w") {
    if (Number(digits) > 30) return null;
    return { number: digits === "zr" ? null : Number(digits), bits: file === "x" ? 64 : 32, lanes: null };
  }
  if (file && Number(digits) < 32) {
    const bits = { b: 8, h: 16, s: 32, d: 64 }[file] ?? 128;
    return { number: V0 + Number(digits), bits, lanes: null };
  }
  const [, vector, count, letter, index] = /^v(\d+)\.(\d*)([bhsd])(?:\[(\d+)\])?$/.exec(word) ?? [];
  if (!vector || Number(vector) > 31) return null;
  const width = letter as LaneWidth;
  return {
    number: V0 + Number(vector),
    bits: index ? LANE_BYTES[width] * 8 : 128,
    lanes: { width, count: Number(count) || 16 / LANE_BYTES[width], index: index ? Number(index) : null },
  };
}

/** The bytes one register of a load or a store takes. */
export function widthOf(op: string, register: Register): number {
  const part = /^(?:ld|st)u?rs?([bhw])$/.exec(op)?.[1];
  return part ? { b: 1, h: 2, w: 4 }[part]! : register.bits / 8;
}

export interface Operand {
  written: string;
  /** With every m4 name replaced. */
  text: string;
  register: Register | null;
}

export interface Instruction {
  op: string;
  operands: Operand[];
}

/** What a data label's directives put there. */
interface DataLabel {
  /** Bytes an element, null where the directives disagree, undefined where they do not say (`.skip`). */
  size: number | null | undefined;
  /** More than one element of that size, or of the size asked about. */
  hasMany: (size: number | null) => boolean;
  /** What its first string directive holds, as written. */
  text: string | null;
  isFloat: boolean;
}

const NAME = String.raw`[A-Za-z_.$][\w.$]*`;
const LABELS = new RegExp(String.raw`^\s*(?:(?:${NAME}|\d+)\s*:\s*)+`);
const CONSTANT = new RegExp(String.raw`^[ \t]*(?:(${NAME})[ \t]*=(?!=)|\.(?:equ|set)[ \t]+(${NAME})[ \t]*,)(.*)$`, "gm");
const OPERANDS = /(?:\[[^\]]*\]!?|\{[^}]*\}|'(?:[^'\\]|\\.)'?|"(?:[^"\\]|\\.)*"?|[^,[\]{}"'])+/g;
/** The operators of a constant, with how tightly the assembler binds each. That is not C's way: `1<<2+3` is 7. */
const OPERATORS: Record<string, [number, (a: bigint, b: bigint) => bigint]> = {
  "+": [1, (a, b) => a + b],
  "-": [1, (a, b) => a - b],
  "|": [2, (a, b) => a | b],
  "&": [2, (a, b) => a & b],
  "^": [2, (a, b) => a ^ b],
  "*": [3, (a, b) => a * b],
  "/": [3, (a, b) => a / (b || 1n)],
  "%": [3, (a, b) => a % (b || 1n)],
  "<<": [3, (a, b) => (b < 0n || b > 63n ? 0n : a << b)],
  ">>": [3, (a, b) => (b < 0n || b > 63n ? 0n : BigInt.asUintN(64, a) >> b)],
};
const CONSTANT_PARTS = /<<|>>|'(?:\\.|[^\\])'?|[\w.$]+|\S/g;
const ESCAPED: Record<string, number> = { n: 10, t: 9, r: 13, 0: 0, "\\": 92, "'": 39, '"': 34 };

export const splitOperands = (text: string): string[] => (text.match(OPERANDS) ?? []).map((part) => part.trim());

const statementOf = (line: string) => withoutComment(line).replace(/\/\*.*?(?:\*\/|$)/g, " ");

function* constantsIn(source: string): Generator<[string, string]> {
  for (const [, assigned, set, body] of source.matchAll(CONSTANT)) yield [assigned ?? set, withoutComment(body)];
}

/** The names a page looks up for `RunProgram.symbols`: labels and constants. */
export function symbolNames(source: string): string[] {
  const names = new Set<string>();
  for (const line of source.split("\n")) {
    for (const [name] of LABELS.exec(statementOf(line))?.[0].matchAll(/[A-Za-z_.$][\w.$]*/g) ?? []) names.add(name);
  }
  for (const [name] of constantsIn(source)) names.add(name);
  return [...names];
}

export class ProgramText {
  readonly labels = new Map<string, number>();
  private readonly lines: string[];
  private readonly constants: Map<string, string>;
  private readonly aliases: Record<string, string>;
  /** The names `.req` gives, the same on every line. */
  private readonly requested: Record<string, string> = {};
  /** The text the m4 names come from, when some name stands for one thing at first and for another later. */
  private readonly redefining: string[] | null;
  private labelLines: Map<string, number> | null = null;
  private calls: Map<string, number[]> | null = null;
  /** By line, the function it is in. */
  private owners: Array<string | null> | null = null;
  private readonly words = new Map<string, ReadonlySet<string>>();
  private readonly named = new Map<Record<string, string>, ReadonlyMap<string, string>>();
  private readonly instructions = new Map<number, Instruction | null>();
  private readonly data = new Map<string, DataLabel>();
  /** By address, lowest first. */
  private readonly byAddress: Array<[string, number]>;

  constructor(readonly program: RunProgram) {
    const { source, symbols } = program;
    this.lines = source.split("\n");
    this.constants = new Map(constantsIn(source));
    for (const [name, at] of symbols) if (!this.constants.has(name)) this.labels.set(name, at);
    this.byAddress = [...this.labels].sort((a, b) => a[1] - b[1]);
    // extractAliases reads a define() alone on its line: a comment after one goes, and m4's quotes inside.
    const defines = source.replace(/\)[ \t]*(?:dnl\b|\/\/|\/\*|[;#]).*/g, ")").replace(/`([^`'\n]*)'/g, "$1");
    for (const [, name, register] of source.matchAll(/^\s*(\w+)\s+\.req\s+(\w+)/gm)) this.requested[name] ??= register;
    this.aliases = { ...this.requested, ...extractAliases(defines) };
    const isMoved = [...defines.matchAll(/^[ \t]*define\([ \t]*(\w+)[ \t]*,([^)\n]*)\)/gm)].some(
      ([, name, value]) => name in this.aliases && this.aliases[name] !== value.trim(),
    );
    this.redefining = isMoved ? defines.split("\n") : null;
  }

  /** The instruction on an editor line; null where there is none. */
  instruction(line: number): Instruction | null {
    let known = this.instructions.get(line);
    if (known === undefined) {
      const [, op, rest] = /^(\S+)\s*(.*)$/.exec(statementOf(this.lines[line - 1] ?? "").replace(LABELS, "").trim()) ?? [];
      const aliases = this.aliasesAt(line);
      const operand = (part: string): Operand => {
        const text = part.startsWith("'") ? part : expand(part, aliases);
        const written = part.replace(/\s+/g, " ").replace(/ ?, ?/g, ", ").replace(/(?<=[[{]) | (?=[\]}])/g, "");
        return { written, text, register: registerOf(text) };
      };
      known = op ? { op: op.toLowerCase(), operands: splitOperands(rest).map(operand) } : null;
      this.instructions.set(line, known);
    }
    return known;
  }

  private aliasesAt(line: number): Record<string, string> {
    if (!this.redefining) return this.aliases;
    return { ...this.requested, ...extractAliases(this.redefining.slice(0, line - 1).join("\n")) };
  }

  /** The names in force at a line that stand for a register, each with the register as the define() spells it. */
  registerNames(line: number): ReadonlyMap<string, string> {
    const aliases = this.aliasesAt(line);
    let names = this.named.get(aliases);
    if (!names) {
      const spelled = Object.keys(aliases).map((name) => [name, expand(name, aliases).toLowerCase()] as const);
      names = new Map(spelled.filter(([, register]) => /^[xwbhsdqv]\d+$/.test(register)));
      this.named.set(aliases, names);
    }
    return names;
  }

  /** The line a label stands on, from 1; 0 for none. */
  lineOfLabel(name: string): number {
    if (!this.labelLines) {
      this.labelLines = new Map();
      this.lines.forEach((text, k) => {
        if (text.includes(":")) for (const label of this.labelsOn(k + 1)) this.labelLines!.set(label, k + 1);
      });
    }
    return this.labelLines.get(name) ?? 0;
  }

  labelsOn(line: number): string[] {
    return LABELS.exec(this.lines[line - 1])?.[0].match(/[A-Za-z_.$][\w.$]*/g) ?? [];
  }

  get lineCount(): number {
    return this.lines.length;
  }

  /** The lines of a function of the program: from its label to the next function's. */
  linesOf(name: string): number[] {
    const others = new Set(this.program.functions.map((each) => each.name).filter((each) => each !== name));
    const first = this.lineOfLabel(name);
    let last = first;
    while (last > 0 && last < this.lines.length && !this.labelsOn(last + 1).some((label) => others.has(label))) last++;
    return first ? Array.from({ length: last - first + 1 }, (_, k) => first + k) : [];
  }

  /** The lines with a `bl` to a function. */
  callsOf(name: string): number[] {
    if (!this.calls) {
      this.calls = new Map();
      for (let line = 1; line <= this.lines.length; line++) {
        // Most lines of a long program are never read into operands.
        const { op, operands } = (/\bbl\b/i.test(this.lines[line - 1]) && this.instruction(line)) || {};
        if (op !== "bl" || !operands?.[0]) continue;
        const lines = this.calls.get(operands[0].text);
        if (lines) lines.push(line);
        else this.calls.set(operands[0].text, [line]);
      }
    }
    return this.calls.get(name) ?? [];
  }

  /** The function a line is in: the last function label at or above it. */
  functionOn(line: number): string | null {
    if (!this.owners) {
      const names = new Set(this.program.functions.map(({ name }) => name));
      let owner: string | null = null;
      this.owners = this.lines.map((_, k) => (owner = this.labelsOn(k + 1).find((label) => names.has(label)) ?? owner));
    }
    return this.owners[Math.min(line, this.lines.length) - 1] ?? null;
  }

  /** The words on a function's lines, outside comments. */
  wordsIn(name: string): ReadonlySet<string> {
    let words = this.words.get(name);
    if (!words) {
      const lines = this.linesOf(name).map((line) => withoutComment(this.lines[line - 1]));
      words = new Set(lines.join("\n").match(/(?<![\w.$])\w+(?![\w$])/g));
      this.words.set(name, words);
    }
    return words;
  }

  /**
   * The value of an immediate: a number, a character, a constant, and what the
   * assembler's operators make of them. Null for the rest, and the words then
   * leave it out.
   */
  constant(text: string, depth = 0): bigint | null {
    const parts = depth > 8 ? [] : (text.replace(/^\s*#/, "").match(CONSTANT_PARTS) ?? []);
    let at = 0;
    const value = (): bigint | null => {
      const part = parts[at++];
      if (part === "(") {
        const inside = upFrom(1);
        return parts[at++] === ")" ? inside : null;
      }
      if (part !== "-" && part !== "+" && part !== "~") return part === undefined ? null : this.factor(part, depth);
      const of = value();
      return of === null || part === "+" ? of : part === "-" ? -of : ~of;
    };
    /** What stands from here on, as far as its operators bind this tightly. */
    const upFrom = (level: number): bigint | null => {
      let left = value();
      while (left !== null && Object.hasOwn(OPERATORS, parts[at] ?? "")) {
        const [binds, work] = OPERATORS[parts[at]];
        if (binds < level) break;
        at++;
        const right = upFrom(binds + 1);
        left = right === null ? null : BigInt.asIntN(64, work(left, right));
      }
      return left;
    };
    const whole = upFrom(1);
    return at === parts.length ? whole : null;
  }

  private factor(text: string, depth: number): bigint | null {
    const [, escape, character] = /^'(?:\\(.)|([^\\]))'?$/.exec(text) ?? [];
    if (character) return BigInt(character.charCodeAt(0));
    if (escape) return escape in ESCAPED ? BigInt(ESCAPED[escape]) : null;
    if (/^-?0[0-7]+$/.test(text)) return BigInt(parseInt(text, 8));
    if (/^0b[01]+$/i.test(text)) return BigInt(text);
    const number = parseIntOperand(text);
    if (number !== null) return number;
    const value = this.program.symbols.get(text);
    // A negative one arrives as a number near 2^64, rounded: its own text says it.
    if (value !== undefined && Number.isSafeInteger(value)) return BigInt(value);
    const body = this.constants.get(text);
    return body === undefined ? null : this.constant(expand(body, this.aliases), depth + 1);
  }

  /** The label an address lies under: the last one at or before it in the same region. */
  labelBelow(address: number): { name: string; at: number } | null {
    const region = this.program.regions.find(({ start, end }) => address >= start && address < end);
    let below: { name: string; at: number } | null = null;
    for (const [name, at] of this.byAddress) if (at <= address && region && at >= region.start) below = { name, at };
    return below;
  }

  dataUnder(name: string): DataLabel {
    let known = this.data.get(name);
    if (!known) this.data.set(name, (known = this.readData(name)));
    return known;
  }

  private readData(name: string): DataLabel {
    let [values, bytes, text, isFloat] = [0, 0 as number | null, null as string | null, false];
    const kinds = new Set<string>();
    const first = this.lineOfLabel(name);
    let line = first;
    for (; line > 0 && line <= this.lines.length; line++) {
      const statement = statementOf(this.lines[line - 1]);
      const hasData = values > 0 || bytes !== 0 || text !== null;
      if (hasData && LABELS.test(statement)) break;
      const [, directive, rest] = /^(\S+)\s*(.*?)\s*$/.exec(statement.replace(LABELS, "").trim()) ?? [];
      if (!directive || /^\.(?:balign|p2align|align|global|globl)$/i.test(directive)) continue;
      if (/^\.(?:string|asciz|ascii)$/i.test(directive)) {
        text ??= /^"((?:[^"\\]|\\.)*)"/.exec(rest)?.[1] ?? "";
        kinds.add(".byte");
      } else if (/^\.(?:skip|space|zero)$/i.test(directive)) {
        const size = this.constant(expand(splitOperands(rest)[0] ?? "", this.aliases));
        bytes = size === null || bytes === null ? null : bytes + Number(size);
      } else if (/^\.(?:\d?byte|hword|short|word|int|long|dword|quad|xword|double|single|float)$/i.test(directive)) {
        values += splitOperands(rest).length;
        kinds.add(directive.toLowerCase());
        isFloat ||= /double|single|float/i.test(directive);
      } else break;
    }
    // From these lines alone: it reads all it is given, and a program can have thousands.
    const element = labelElementSize(this.lines.slice(first - 1, line - 1).join("\n"), name);
    // A record of a word and a dword has no elements to count.
    const isMixed = kinds.size > 1;
    const size = isMixed ? null : "size" in element ? element.size : values > 0 ? null : text !== null ? 1 : undefined;
    return {
      size,
      text,
      isFloat,
      hasMany: (asked) => text !== null || values > 1 || (values === 0 && (bytes === null || asked === null || bytes > asked)),
    };
  }
}

/** The text with every m4 name in it replaced, and the names in what they stand for. */
function expand(text: string, aliases: Record<string, string>): string {
  for (let pass = 0; pass < 8; pass++) {
    const next = text.replace(/(?<![\w.$])[A-Za-z_]\w*/g, (word) => (Object.hasOwn(aliases, word) ? aliases[word] : word));
    if (next === text) break;
    text = next;
  }
  return text;
}
