import { formatFloatValue, type FloatWidth } from "@/lib/asm/ieee754";
import { withoutComment } from "@/lib/asm/without-comment";
import { formatWord32 } from "@/lib/emulator/format-hex";
import { DATA_SIZES, LEADING_LABEL } from "@/lib/emulator/watch-expr";

/** A label in front of data, and how to read what it names. "mixed" is data of
 *  more than one kind or size, or a label the source has twice: there is no one
 *  way to read it. */
export interface DataName {
  name: string;
  kind: "text" | "numbers" | "floats" | "room" | "mixed";
  /** Bytes of one element, where it has elements. Text with no zero byte after
   *  it has one for each letter. */
  size: number;
  /** The elements as the source writes them. */
  written: string[];
}

const FLOATS = new Set([".single", ".float", ".double"]);
const TEXT = new Set([".ascii", ".asciz", ".string"]);
const ROOM = new Set([".skip", ".space", ".zero", ".fill"]);
/** What stands between two commas, which a string and a character may hold. */
const ELEMENT = /(?:"(?:\\.|[^"\\])*"?|'\\?.'?|[^,"'])+/g;
const ESCAPE = /\\(?:x[0-9a-f]+|[0-7]{1,3}|.)/gi;

/** As many elements, and as many letters, as a name shows. */
const MOST_NUMBERS = 12;
const MOST_LETTERS = 60;

/** Every label of `source` that data follows, in the order it is written. */
export function dataNames(source: string): DataName[] {
  const names = new Map<string, DataName>();
  let waiting: string[] = [];
  let last: DataName[] = [];
  for (const statement of source.replace(/\/\*[\s\S]*?\*\//g, " ").split("\n").map(withoutComment)) {
    let rest = statement;
    for (let m = LEADING_LABEL.exec(rest); m; m = LEADING_LABEL.exec(rest)) {
      waiting.push(m[1]);
      last = [];
      rest = rest.slice(m[0].length);
    }
    const directive = rest.trim().split(/\s/)[0].toLowerCase();
    if (directive === "") continue;
    const size = DATA_SIZES.get(directive) ?? (directive === ".ascii" ? 1 : 0);
    const kind = FLOATS.has(directive) ? "floats" : TEXT.has(directive) ? "text" : size ? "numbers" : ROOM.has(directive) ? "room" : null;
    const written = (rest.trim().slice(directive.length).match(ELEMENT) ?? []).map((element) => element.trim());
    if (!kind) last = [];
    else if (waiting.length > 0) {
      last = waiting.map((name) => ({ name, kind: names.has(name) ? "mixed" : kind, size, written: [...written] }));
      for (const entry of last) names.set(entry.name, entry);
    } else {
      // A row of numbers can go on over several lines, and a text too, whose
      // zero byte may come with the last of them.
      for (const entry of last) {
        if (entry.kind !== kind || (kind !== "text" && entry.size !== size)) entry.kind = "mixed";
        entry.size = Math.min(entry.size, size);
        entry.written.push(...written);
      }
    }
    // After any other directive, a `.balign` say, the data is not at the label.
    waiting = [];
  }
  return [...names.values()];
}

const NUMBER = /^-?(?:0[xb][\da-f]+|\d+)$/i;

/** Whether the source writes a number that fits its size only without a sign. */
const isLarge = (element: string, size: number) =>
  NUMBER.test(element) && !element.startsWith("-") && BigInt(element) >= 1n << BigInt(8 * size - 1);

/** What memory holds under a name now, as the source would write it, and
 *  nothing where that is not certain. */
export function readData(
  { kind, size, written }: DataName,
  address: number,
  getMemory: (addr: number, len: number) => Uint8Array,
): string {
  if (kind === "mixed") return "";
  if (kind === "room") return formatWord32(address);
  if (kind === "text") {
    const letters = size
      ? written.reduce((sum, text) => sum + new TextEncoder().encode(text.slice(1, -1).replace(ESCAPE, "x")).length, 0)
      : Infinity;
    const bytes = getMemory(address, Math.min(letters, MOST_LETTERS));
    const end = bytes.indexOf(0);
    const text = new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end));
    return `${JSON.stringify(text)}${end < 0 && bytes.length > 0 && bytes.length < letters ? "..." : ""}`;
  }
  const count = written.length;
  const shown = Math.min(count, MOST_NUMBERS);
  const bytes = getMemory(address, shown * size);
  if (bytes.length < shown * size) return "";
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const read = (at: number) =>
    size === 8 ? view.getBigUint64(at, true) : BigInt(size === 4 ? view.getUint32(at, true) : size === 2 ? view.getUint16(at, true) : view.getUint8(at));
  // By how the source writes them, so that after a store the same bits are still
  // the same number: without a minus among them, bytes have no sign, and wider
  // numbers have none where one of them is too large for it.
  const isSignless = !written.some((element) => element.startsWith("-")) && (size === 1 || written.some((element) => isLarge(element, size)));
  const numbers = Array.from({ length: shown }, (_, i) => {
    const bits = read(i * size);
    if (kind === "floats") return formatFloatValue(bits, (8 * size) as FloatWidth);
    const signed = BigInt.asIntN(8 * size, bits);
    if (signed >= 0n) return String(signed);
    // `.byte LIMIT` may mean 200 or -56.
    if (!NUMBER.test(written[i]) && !written[i].startsWith("'")) return null;
    return String(isSignless || isLarge(written[i], size) ? bits : signed);
  });
  if (numbers.includes(null)) return "";
  return numbers.join("  ") + (count > shown ? " ..." : "");
}
