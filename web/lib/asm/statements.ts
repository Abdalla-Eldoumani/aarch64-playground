/**
 * What a `;` is on the page. The rule is the assembler's
 * (emulator/src/frontend/statements.rs): what follows one is another
 * statement when it assembles, and a comment to the end of the line when it
 * does not. Only the assembler can say which, since `; b done` turns on
 * whether the program has a `done:`. The editor goes by its answer once there
 * is one (lib/emulator/semicolon-note.ts). Until then, and for every other
 * reader of a line, the text's shape says, which is wrong only where a name is.
 */

import { ARM64_MNEMONIC_NAMES } from "@/lib/asm/mnemonics";

// Tests tie these names to the assembler's own SUPPORTED_MNEMONICS, so a new
// instruction is known here with nothing to add. BRANCH_RE covers `b.cond`.
const ARM64_MNEMONICS: ReadonlySet<string> = new Set(ARM64_MNEMONIC_NAMES);
const CONDITION = "eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le";
const BRANCH_RE = new RegExp(`^b(?:\\.?(?:${CONDITION})|\\.(?:al|nv))$`, "i");
/** What an operand reads as a register, a shift or a condition, whatever a line makes of the name. */
const OPERAND_WORD = new RegExp(
  `^(?:[xwbhsdqv]\\d+|v\\d+\\..+|w?sp|[xw]zr|fp|lr|ip[01]|ls[lr]|asr|ror|[su]xt[bhwx]|${CONDITION}|al|nv)$`,
  "i",
);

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
  const [labels = ""] = LABELS.exec(code) ?? [];
  const rest = code.slice(labels.length);
  const [, word = "", after = ""] = /^([\w.$]*)\s*(.*)$/.exec(rest) ?? [];
  // The names it gives a meaning.
  const given = /^\.(?:set|equ|l?comm)$/i.test(word) ? after.split(",")[0] : /^(?:=|\.req\b)/i.test(after) ? word : "";
  if (`${labels} ${given}`.split(/[\s:]+/).some((name) => OPERAND_WORD.test(name))) return false;
  // A `#` opens a comment where a statement could start.
  if (rest === "" || rest[0] === "#") return code !== "";
  if (/^[a-z_.$]/i.test(word) && after.startsWith("=")) return /^=[^=]/.test(after) && !TWO_IN_A_ROW.test(after);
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
