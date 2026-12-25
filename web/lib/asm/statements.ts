/**
 * What a `;` is on the page. The rule is the assembler's
 * (emulator/src/frontend/statements.rs): what follows one is another
 * statement when it assembles, and a comment to the end of the line when it
 * does not. Only the assembler can say which, since `; b done` turns on
 * whether the program has a `done:`. So the editor goes by its answer, which
 * comes with the lint (`commentStarts`), and everything that reads a line
 * without one goes by the text's shape, which is wrong only where a name is.
 */

import { ARM64_MNEMONIC_NAMES } from "@/lib/asm/mnemonics";

// Tests tie these names to the assembler's own SUPPORTED_MNEMONICS, so a new
// instruction is known here with nothing to add. BRANCH_RE covers `b.cond`.
const ARM64_MNEMONICS: ReadonlySet<string> = new Set(ARM64_MNEMONIC_NAMES);
const BRANCH_RE = /^b(?:\.?(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)|\.(?:al|nv))$/i;

export const isInstruction = (word: string): boolean => ARM64_MNEMONICS.has(word.toLowerCase()) || BRANCH_RE.test(word);

/** A string, or a character, which needs no closing quote: `'a;` is one and then a `;`. */
const LITERAL = `"(?:[^"\\\\]|\\\\.)*"?|'(?:\\\\.|[^\\\\])'?`;
const LABELS = /^(?:[\w.$]+\s*:\s*)+/;
// In order: a block comment, which reads as a blank, a string or a character, any other text.
const STATEMENT = new RegExp(`^(?:/\\*.*?\\*/|${LITERAL}|/(?![/*])|[^;"'/]+)*`);
const COMMENT_OR_LITERAL = new RegExp(`/\\*.*?\\*/|${LITERAL}`, "g");
const PARTS = /\[[^\]]*\]?|\{[^}]*\}?|\([^)]*\)?|,|[^,[{(]+/g;
// Two words or numbers with only a blank between them, which no operand has but a shift with its amount.
const TWO_IN_A_ROW = /[\w)\]][ \t]+[\w(]/;
const SHIFT = /\b(?:lsl|lsr|asr|ror|msl|[su]xt[bhwx])[ \t]+/gi;
/** The instructions that can do with fewer than two operands. */
const SHORT = /^(?:b|bl|br|blr|ret|nop|svc|brk|b\.?[a-z]{2})$/i;

/** A line's text from `at` up to the next `;` or comment. */
export const statementAt = (line: string, at = 0): string => STATEMENT.exec(line.slice(at))?.[0] ?? "";

/** Whether a text after a `;` has the shape of a statement. */
export function readsAsStatement(text: string): boolean {
  const code = text.replace(COMMENT_OR_LITERAL, (part) => (part.startsWith("/*") ? " " : "0")).trim();
  const rest = code.replace(LABELS, "");
  // A `#` opens a comment where a statement could start.
  if (rest === "" || rest[0] === "#") return code !== "";
  const [, word = "", after = ""] = /^([\w.$]*)\s*(.*)$/.exec(rest) ?? [];
  if (/^[a-z_.$]/i.test(word) && after.startsWith("=")) return /^==?[^=]/.test(after) && !TWO_IN_A_ROW.test(after);
  if (/^\.req\s+\w+$/i.test(after) || /^\.end$/i.test(word)) return true;
  if (!isInstruction(word) && !/^\.[a-z]/i.test(word)) return false;
  const operands = after === "" ? [] : splitOperands(after);
  if (operands.some((operand) => operand === "" || TWO_IN_A_ROW.test(operand.replace(SHIFT, "")))) return false;
  return word.startsWith(".") || operands.length > (SHORT.test(word) ? -1 : 1);
}

/** The texts between the commas outside brackets. */
function splitOperands(text: string): string[] {
  const operands = [""];
  for (const part of text.match(PARTS) ?? []) {
    if (part === ",") operands.push("");
    else operands[operands.length - 1] += part;
  }
  return operands.map((operand) => operand.trim());
}

/** What the assembler found after a `;` (a row of the lint, or of an assemble). */
export interface Semicolon {
  line: number;
  /** The `;`'s column, from 1, or 0 when a macro wrote it. */
  column: number;
  /** Whether more statements follow it, or a comment does. */
  runs: boolean;
}

/** For each line the assembler has read a `;` on, the column of the one that
 *  opens a comment, or Infinity for none. A row whose `;` has moved since is
 *  left out: `lines` are as they stand, and the rows as they were a moment ago. */
export function commentStarts(rows: readonly object[], lines: readonly string[]): Map<number, number> {
  const starts = new Map<number, number>();
  for (const { line, column, runs } of rows.filter((row): row is Semicolon => "runs" in row)) {
    if (lines[line - 1]?.[column - 1] !== ";") continue;
    starts.set(line, Math.min(starts.get(line) ?? Infinity, runs ? Infinity : column));
  }
  return starts;
}
