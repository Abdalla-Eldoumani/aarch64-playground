import { withoutComment } from "@/lib/asm/without-comment";
import { formatWord32 } from "@/lib/emulator/format-hex";
import { DATA_SIZES, LEADING_LABEL } from "@/lib/emulator/watch-expr";

/** A label in front of data, and how to read what it names. */
export interface DataName {
  name: string;
  kind: "text" | "numbers" | "floats" | "room";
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
    // A row of numbers can go on over several lines.
    for (const entry of last) if (entry.kind === kind && entry.size === size) entry.written.push(...written);
    if (kind) {
      if (waiting.length > 0) last = waiting.map((name) => ({ name, kind, size, written: [...written] }));
      for (const entry of last) if (!names.has(entry.name)) names.set(entry.name, entry);
      waiting = [];
    } else {
      last = [];
      if (!directive.startsWith(".")) waiting = [];
    }
  }
  return [...names.values()];
}

/** Whether an element is written as a number that only fits without a sign,
 *  null for an expression, which may come to one. */
function isUnsigned(written: string, size: number): boolean | null {
  const [, minus, digits] = /^(-?)(0[xb][\da-f]+|\d+)$/i.exec(written) ?? [];
  if (digits) return !minus && BigInt(digits) >= 1n << BigInt(8 * size - 1);
  return written.startsWith("'") ? false : null;
}

/** What memory holds under a name now, as the source would write it, and
 *  nothing where that is not certain. */
export function readData(
  { kind, size, written }: DataName,
  address: number,
  getMemory: (addr: number, len: number) => Uint8Array,
): string {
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
  const read = (at: number) => {
    if (kind === "floats") return size === 4 ? Number(view.getFloat32(at, true).toPrecision(7)) : view.getFloat64(at, true);
    return size === 8 ? view.getBigInt64(at, true) : size === 4 ? view.getInt32(at, true) : size === 2 ? view.getInt16(at, true) : view.getInt8(at);
  };
  const numbers = Array.from({ length: shown }, (_, i) => {
    const value = read(i * size);
    if (kind === "floats" || value >= 0) return String(value);
    const unsigned = isUnsigned(written[i], size);
    // `.byte LIMIT` may mean 200 or -56.
    return unsigned === null ? null : String(unsigned ? BigInt.asUintN(8 * size, BigInt(value)) : value);
  });
  if (numbers.includes(null)) return "";
  return numbers.join("  ") + (count > shown ? " ..." : "");
}
