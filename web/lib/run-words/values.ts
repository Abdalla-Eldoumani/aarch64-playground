/**
 * How the words of a run write a value (words.ts), one rule for each kind:
 *
 * - A number is a decimal, read as the register was: `w` as a signed 32-bit
 *   number, `x` as a signed 64-bit one. A minus is U+2212.
 * - Only and, or, xor and not turn to hex, all of their numbers at once, when
 *   one of them is 256 or more, and so do numbers whose bits move and what a
 *   constant written in hex is shifted to.
 * - An address is its name, or hex when it has none. What an instruction made
 *   of numbers is a number, also where it would fit an address.
 * - A byte that is a letter shows it: alone out of a string, after its number
 *   from anywhere else, where it may be a small number.
 * - A float has 6 significant digits, with ≈ in front when that cut some off;
 *   NaN and infinity are words. A float instruction is told by the bits it read
 *   as it read them, so 15 that no scvtf has converted is 7.4e−323 in its sum.
 * - Text has quotes round it, C's escapes for a quote, a line break and a byte
 *   that is no letter, and is cut at 40 characters.
 */

import { floatValue, type FloatWidth } from "@/lib/asm/ieee754";
import { escaped } from "@/lib/emulator/call-cards";
import { regionFor } from "@/lib/emulator/memory-map";
import { LANE_BYTES } from "@/lib/emulator/vector-lanes";
import { LR, SP, type Register } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";

export const MINUS = "\u2212";
const LONGEST_TEXT = 40;

export interface Reading {
  text: string;
  /** The short form beside a step of the drawing. */
  label: string;
  value: bigint | number | null;
  isAddress: boolean;
  isRounded: boolean;
}

export const number = (value: bigint | number): string => String(value).replace("e+", "e").replaceAll("-", MINUS);
export const hex = (value: bigint): string => `0x${value.toString(16)}`;
/** A rounded float in the middle of a sentence. */
export const about = ({ text, isRounded }: Reading): string => (isRounded ? `about ${text}` : text);
/** A negative number after a sign. */
export const inParentheses = (text: string): string => (text.startsWith(MINUS) ? `(${text})` : text);

const plain = (text: string, value: bigint | number | null, isRounded = false): Reading => ({
  text,
  label: isRounded ? `\u2248${text}` : text,
  value,
  isAddress: false,
  isRounded,
});

export const integer = (value: bigint): Reading => plain(number(value), value);
export const inHex = (value: bigint): Reading => plain(value === 0n ? "0" : hex(value), value);

export function float(bits: bigint, width: FloatWidth): Reading {
  const value = floatValue(bits, width);
  if (Number.isNaN(value)) return plain("NaN", value);
  if (!Number.isFinite(value)) return plain(value < 0 ? `${MINUS}infinity` : "infinity", value);
  const shown = Number(value.toPrecision(6));
  const isRounded = (width === 32 ? Math.fround(shown) : shown) !== value;
  return plain(Object.is(value, -0) ? `${MINUS}0` : number(shown), value, isRounded);
}

/** A float with nothing cut off, for two that only differ past their sixth digit. */
export const allDigits = <T extends Reading>(reading: T): T =>
  typeof reading.value === "number" && Number.isFinite(reading.value) ? { ...reading, text: number(reading.value), isRounded: false } : reading;

/** A letter, or a line break and its like, as C writes one; null for any other byte. */
export function character(value: bigint): string | null {
  const named: Record<string, string> = { 9: "\\t", 10: "\\n", 13: "\\r", 39: "\\'", 92: "\\\\" };
  const code = Number(value);
  if (named[code]) return `'${named[code]}'`;
  return code > 31 && code < 127 ? `'${String.fromCharCode(code)}'` : null;
}

/** Text that is already escaped, cut between two characters and never inside an escape. */
export function quoted(text: string, isCut = false): string {
  let shown = "";
  for (const [part] of text.matchAll(/\\x[0-9a-f]{1,2}|\\[0-7]{1,3}|\\.|./gsu)) {
    if (shown.length + part.length > LONGEST_TEXT) {
      isCut = true;
      break;
    }
    shown += part;
  }
  return `"${shown}${isCut ? "\u2026" : ""}"`;
}

/** What was printed, less the line break most printing ends in. */
export function printed(bytes: Uint8Array, length: number): string {
  const isWhole = bytes.length === length;
  const end = isWhole && length > 1 && bytes[length - 1] === 10 ? length - 1 : bytes.length;
  return quoted(escaped([...bytes.subarray(0, end)]), !isWhole);
}

/** What a register held as step `i` began. */
export function readingOf(run: RunTrace, register: Register, i: number): Reading {
  const { number: index, bits, lanes } = register;
  if (index === null) return integer(0n);
  if (run.isLost(index, i)) return { ...plain("what a call left", null), label: "lost" };
  const held = run.read(register, i);
  if (index > SP) {
    if (lanes && lanes.index === null) return lanesOf(run, register, i);
    if ((bits === 32 || bits === 64) && holdsFloat(run, register, i)) return float(held, bits);
    if (bits === 128) return lanesOf(run, { ...register, lanes: run.lanesFor(null, index, i) }, i);
    return integer(lanes || bits > 16 ? BigInt.asIntN(bits, held) : held);
  }
  const name = bits === 64 ? run.addressName(index, i) : null;
  if (name === null) return integer(BigInt.asIntN(bits, held));
  const at = Number(held);
  const line = name || regionFor(at, run.text.program.regions)?.name !== ".text" ? null : run.text.program.lineLabel(at);
  const text = name ? `the address of ${name}` : line && index === LR ? `the way back to ${line}` : hex(held);
  return { text, label: name || line || hex(held), value: BigInt.asIntN(64, held), isAddress: true, isRounded: false };
}

/** What a float instruction finds in a d or s register, whatever put the bits there; null for any other register. */
export function floatOf(run: RunTrace, register: Register, i: number): Reading | null {
  const { number: index, bits } = register;
  const isScalar = index !== null && index > SP && (bits === 32 || bits === 64);
  return isScalar && !run.isLost(index, i) ? float(run.read(register, i), bits) : null;
}

/** A vector as a list of its lanes. Bytes and halfwords have no sign, as ldrb and ldrh read them,
 *  unless the instruction that made them reads one. */
function lanesOf(run: RunTrace, register: Register, i: number): Reading {
  const { width, count } = register.lanes!;
  const bits = LANE_BYTES[width] * 8;
  const held = run.held(register.number!, i);
  const isFloat = bits > 16 && holdsFloat(run, register, i);
  const maker = run.instruction(run.writerBefore(register.number!, i))?.op ?? "";
  const isSigned = maker.startsWith("s") || (bits > 16 && !maker.startsWith("u"));
  const lanes = Array.from({ length: count }, (_, lane) => {
    const value = BigInt.asUintN(bits, held >> BigInt(lane * bits));
    return isFloat ? float(value, bits as FloatWidth) : integer(isSigned ? BigInt.asIntN(bits, value) : value);
  });
  const texts = lanes.map(({ text }) => text);
  const shown = `[${(count > 8 ? [...texts.slice(0, 4), "\u2026", texts[count - 1]] : texts).join(", ")}]`;
  const label = shown.length > 24 ? `[${texts[0]}, ${texts[1]}, \u2026]` : shown;
  return { ...plain(shown, null), label, isRounded: isFloat && lanes.some(({ isRounded }) => isRounded) };
}

/** Whether the bits a load put in a d or s register are those of a whole number, on its way to scvtf: as a float a
 *  small one is next to nothing, and one below 0 is NaN. */
function isWhole(bits: bigint, width: FloatWidth, hasIntegers: boolean): boolean {
  return (bits !== 0n && bits >> (width === 32 ? 23n : 52n) === 0n) || (hasIntegers && Number.isNaN(floatValue(bits, width)));
}

/** Whether the bits of a vector register are floats: by the instruction that made them, and for a load of lanes
 *  by the directive of the data. A d or s register that nothing says more about is one. */
function holdsFloat(run: RunTrace, register: Register, i: number, hops = 0): boolean {
  const writer = run.writerBefore(register.number!, i);
  const { op, operands } = run.instruction(writer) ?? { op: "", operands: [] };
  const isScalar = register.lanes === null;
  if (writer < 0 || hops > 20) return isScalar;
  if (/^(?:f(?!cvt.[su]|cm)|[su]cvtf)/.test(op)) return true;
  if (/^ld/.test(op)) {
    const access = run.access(writer);
    const data = run.dataOf(access ? run.accessName(writer, access, 1) : operands[1].text);
    if (!isScalar || data?.isFloat) return data?.isFloat ?? false;
    return !isWhole(run.read(register, i), register.bits as FloatWidth, data?.size === register.bits / 8);
  }
  const source = /^(?:mov|dup|ins|ext|zip|uzp|trn|bi[ft]|bsl|rev)/.test(op) ? operands[1]?.register : null;
  if (source?.number != null && source.number > SP) return holdsFloat(run, source, writer, hops + 1);
  return isScalar && run.ranLibrary(writer);
}
