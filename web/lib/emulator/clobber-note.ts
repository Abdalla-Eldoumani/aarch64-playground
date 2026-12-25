/**
 * The console note for a register a program read after a library call had
 * overwritten it. The machine reports plain numbers, four per note
 * (`[register, readBy, callPc, readPc]`, from the wasm
 * `take_clobber_notes`), and the words live here, beside the source they
 * take function names from.
 */
import type { ReturnCard } from "@/lib/emulator/frame-cards";
import { pcToSourceLineFromMap, textOf, type LineMap } from "@/lib/emulator/line-map";
import { MAIN_FILE, resolveLine, type Workspace } from "@/lib/playground/file-map";

/** What a library call leaves in each 64 bits of a caller-saved register. */
export const CLOBBER_HEX = "deadbeefdeadbeef";

/** Whether vector register `index` went from `prev` to `next` ("0x" + 32 hex
 *  digits) only by a library call's overwrite: the pattern in both halves,
 *  or, for v8-v15, in the top half above an unchanged low half. */
export function isCallLeftover(index: number, prev?: string, next?: string): boolean {
  if (next?.slice(2, 18) !== CLOBBER_HEX) return false;
  const low = next.slice(18);
  return index >= 8 && index < 16 ? prev?.slice(18) === low : low === CLOBBER_HEX;
}

/** What read the register: an instruction, a library call taking it as an
 *  argument, or main's return handing it back as the exit status. */
const READ_BY_CALL = 1;
const READ_BY_MAIN_RETURN = 2;

/** The code the machine gives the condition flags: 31, which no x register
 *  uses (x0-x30 are 0-30, d0-d31 are 32-63). */
const FLAGS = 31;

/** A row for x19 to x28 is a caller reading what a returning function
 *  failed to put back, not a library call's leftovers: the stack frames
 *  view words those. */
const isCalleeSaved = (code: number) => code >= 19 && code <= 28;

/** A line the machine reported, found in the file it belongs to. */
export interface Place {
  /** The helper file's name, or null for the main buffer. */
  file: string | null;
  line: number;
  /** The line, or for an instruction that shares it (`mov x0, 1 ; ret`) its own statement. */
  text: string;
}

/** Where the instruction at an address is written, null outside the program. */
export type PlaceOf = (addr: number) => Place | null;

/** `PlaceOf` for the program of an assemble. */
export const placeOf = (map: LineMap, ws: Workspace): PlaceOf => (addr) => {
  const line = pcToSourceLineFromMap(addr, map);
  if (line == null) return null;
  const p = place(line, ws);
  return { ...p, text: textOf(p.text, map.spans.get(addr)) };
};

/** The machine numbers lines in the one string the files were joined into;
 *  a student reads them per file. */
export function place(line: number, ws: Workspace): Place {
  const loc = resolveLine(line, ws.main, ws.extras);
  const main = loc.file === MAIN_FILE;
  const body = main ? ws.main : ws.extras[loc.file].body;
  return { file: main ? null : loc.name, line: loc.line, text: body.split(/\r?\n/)[loc.line - 1] ?? "" };
}

/** "line 16", or "ui.s line 269" in a helper file. */
export function at(p: Place): string {
  return p.file ? `${p.file} line ${p.line}` : `line ${p.line}`;
}

/** The same, starting a sentence. */
function startAt(p: Place): string {
  return p.file ? at(p) : `Line ${p.line}`;
}

/** "the printf call on line 16", naming the function from the `bl` that made
 *  it; one the machine could not map is just "a library call". */
function callAt(p: Place | null): string {
  if (!p) return "a library call";
  const callee = /\bbl\s+([A-Za-z_.$][\w.$]*)/i.exec(p.text)?.[1];
  return `the ${callee ?? "library"} call on ${at(p)}`;
}

/** The instruction on a line, past any labels: "b.eq" in "again: b.eq done". */
function mnemonic(text: string): string | undefined {
  return /^\s*(?:[A-Za-z_.$][\w.$]*:\s*)*([A-Za-z][\w.]*)/.exec(text)?.[1];
}

/** Word the rows against the program the machine assembled. */
export function clobberNoteTexts(rows: readonly number[], placeOf: PlaceOf): string[] {
  const notes: string[] = [];
  for (let i = 0; i + 3 < rows.length; i += 4) {
    const [code, readBy, callPc, readPc] = rows.slice(i, i + 4);
    if (isCalleeSaved(code)) continue;
    const call = callAt(placeOf(callPc));
    const read = placeOf(readPc);
    if (code === FLAGS) {
      const op = read && mnemonic(read.text);
      const reader = read ? (op ? `${op} on ${at(read)}` : startAt(read)) : "The program";
      notes.push(
        `${reader} reads the flags, but ${call} overwrote them. A library call ` +
          "may change the condition flags (NZCV), so compare again after the call.",
      );
      continue;
    }
    const isX = code < 32;
    const reg = isX ? `x${code}` : `d${code - 32}`;
    if (readBy === READ_BY_MAIN_RETURN) {
      notes.push(
        `main returns ${reg} as its exit status, but ${call} overwrote it. ` +
          "Set w0 after the last call, for example with mov w0, 0.",
      );
      continue;
    }
    const readingCall = callAt(read);
    const reader =
      readBy === READ_BY_CALL
        ? `${readingCall[0].toUpperCase()}${readingCall.slice(1)} reads ${reg} as an argument`
        : read
          ? `${startAt(read)} reads ${reg}`
          : `The program reads ${reg}`;
    const changed = isX ? "x0 to x18" : "d0 to d7 and d16 to d31";
    const kept = isX ? "x19 to x28" : "d8 to d15";
    const fix =
      readBy === READ_BY_CALL
        ? `Set ${reg} again right before that call, from a copy kept in ${kept} or on the stack.`
        : `Keep a value that must survive a call in ${kept}, or save it on the stack.`;
    notes.push(
      `${reader}, but ${call} overwrote it. ${reg} is caller-saved: a library ` +
        `function may change ${changed} without putting them back, so the caller ` +
        `has to keep anything it still needs. ${fix}`,
    );
  }
  return notes;
}

/** A load whose x registers are all in its brackets. `ld1 {v0.2d}, [x9], x10`
 *  is left out: it reads x10 without making this address from it. */
const LOAD = /^ld(u?r|p)(s?[bhw])?$/i;

/**
 * A fault at an address made from what a library call left in a register,
 * reworded: the register was loaded right and lost in the call, so its note
 * stands in for the crate's guess about a missing `=`. Only a note of the
 * faulting instruction itself is proof: an address made from the leftovers
 * stops the program at its first use, so that note is this fault's own and
 * names the last call to wipe the register. A note of another one, on the same
 * line too, can be about another register, or older than a later call, since
 * each register is noted once. `rows` are the notes of the run that met the
 * fault, and `pc` where it stopped. Null for any other fault, and for a
 * store's, whose message guesses at no `=`.
 */
export function wipedFault(
  message: string,
  pc: number,
  rows: readonly number[],
  placeOf: PlaceOf,
): { error: string; card: ReturnCard } | null {
  const at = placeOf(pc);
  if (!at || !message.includes("which no section covers")) return null;
  if (!mnemonic(at.text)?.match(LOAD)) return null;
  for (let i = 0; i + 3 < rows.length; i += 4) {
    // x0 to x18: the flags and the d registers make no address, and x19 on is the frames view's.
    if (rows[i + 3] !== pc || rows[i] > 18) continue;
    const [text] = clobberNoteTexts(rows.slice(i, i + 4), placeOf);
    return {
      error: `${message.slice(0, message.indexOf(". ") + 1)} ${text}`,
      card: { event: `register ${rows[i]} read at ${pc}`, text, cause: "wiped" },
    };
  }
  return null;
}
