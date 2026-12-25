/**
 * The one highlighter: CodeBlock, the landing hero's StaticCodeView,
 * TouchEditor's colour layer and the Monaco editor (monaco-setup.ts) all
 * colour code with it. Names come from lib/asm/mnemonics, not
 * instruction-docs, to keep the hover-card text out of the landing bundle.
 * KIND_CLASS holds Tailwind classes, which is why the Tailwind content globs
 * cover lib/.
 */

import { isInstruction, readsAsStatement, statementAt } from "@/lib/asm/statements";

export type TokenKind =
  | "keyword"
  | "register"
  | "number"
  | "string"
  | "comment"
  | "label"
  | "text";

export interface Token {
  text: string;
  kind: TokenKind;
}

/**
 * Every register name: x/w, the SIMD&FP scalar views (b, h, s, d, q), and v
 * with an arrangement (`v3.16b`) or one lane (`v3.b[15]`).
 */
const REGISTER_BODY =
  "(?:[xw](?:30|[12]\\d|\\d)|w?sp|[xw]zr|[bhsdq](?:3[01]|[12]\\d|\\d)" +
  "|v(?:3[01]|[12]\\d|\\d)(?:\\.(?:16b|8b|8h|4h|4s|2s|2d|1d|[bhsd]\\[\\d+\\]))?)";

export const REGISTER_RE = new RegExp(`^${REGISTER_BODY}$`, "i");

// The first alternative that fits where the last token ended wins, so a `//`
// inside a string never opens a comment. In order: a comment that ends on this
// line, a block comment that does not, a string (to the end of the line while
// its closing quote is missing), a `#` immediate, a word (a local label is
// `1:`, and a lane form ends in `[n]`, while a memory operand's `[` starts its
// own token), then what stays plain: a character constant (it needs no closing
// quote), a relocation (`:lo12:`), a number without `#`, blanks, punctuation.
const SCAN =
  /(\/\/[^\n]*|\/\*.*?\*\/)|(\/\*[^\n]*)|("(?:[^"\\]|\\.)*"?)|(#-?(?:\d+(?:\.\d*)?e[-+]|\d)[\w.]*)|(\d+:|[a-z_.$][\w.$]*(?:\[\d+\])?:?)|'(?:[^'\\]|\\.)'?|:\w+:|\d[\w.$]*|\s+|\S/gi;

/** `statement` is the first word of the statement, "" for that word itself. */
function classifyWord(word: string, statement: string): TokenKind {
  if (word.endsWith(":")) return "label";
  if (REGISTER_RE.test(word)) return "register";
  // A dotted word is a directive, which reads as a keyword, unless it is a label
  // in an operand: any one after an instruction, and `.L3` after anything.
  const operand = isInstruction(statement) || (statement !== "" && word.startsWith(".L"));
  return isInstruction(word) || (!operand && /^\.[a-z]/i.test(word)) ? "keyword" : "text";
}

/** Tokenize one line of A64 source. `commentIn` is set where a line starts, or
 *  ends, inside a block comment: to the first word of the statement the comment
 *  is in, or to "" when it comes before one. `commentStart` is the column of the
 *  `;` that opens a comment as the assembler has it (`commentStarts`); without
 *  one the shape of the text after each `;` says. A non-arm64 caller renders
 *  plain text instead. */
export function tokenizeLine(
  line: string,
  commentIn?: string,
  commentStart?: number,
): { tokens: Token[]; commentIn?: string } {
  // A comment that was open goes on as if it opened here, less the opening.
  const source = commentIn === undefined ? line : `/*${line}`;
  const tokens: Token[] = [];
  let open: string | undefined;
  // Until the statement has its first word, `#` opens a comment and not a number.
  let statement = commentIn ?? "";
  let isNote = false;
  for (const match of source.matchAll(SCAN)) {
    const [text, comment, openComment, str, num, word] = match;
    if (isNote) {
      // Only a block comment that stays open matters in one.
      open = openComment;
      tokens[tokens.length - 1].text += text;
      continue;
    }
    if (text === ";") {
      const next = statementAt(source, match.index + 1);
      const column = match.index + 1 - (source.length - line.length);
      isNote = commentStart === undefined ? next.trim() !== "" && !readsAsStatement(next) : column === commentStart;
      tokens.push({ text, kind: isNote ? "comment" : "text" });
      statement = "";
      continue;
    }
    if (!statement && text[0] === "#") {
      tokens.push({ text: source.slice(match.index), kind: "comment" });
      break;
    }
    open = openComment;
    const kind =
      comment || open ? "comment" : str ? "string" : num ? "number" : word ? classifyWord(word, statement) : "text";
    tokens.push({ text, kind });
    if (!statement && kind !== "label" && kind !== "comment") statement = text.trim();
  }
  if (commentIn !== undefined) tokens[0].text = tokens[0].text.slice(2);
  return { tokens, commentIn: open && statement };
}

/** Tokenize consecutive lines, a block comment carried from one to the next.
 *  `starts` is `commentStarts` of the program, and `first` the first line's
 *  number in it. */
export function tokenizeLines(
  lines: readonly string[],
  commentIn?: string,
  starts?: ReadonlyMap<number, number>,
  first = 1,
): Token[][] {
  return lines.map((line, i) => {
    const result = tokenizeLine(line, commentIn, starts?.get(first + i));
    commentIn = result.commentIn;
    return result.tokens;
  });
}

/** The lines the assembler's answer (`commentStarts`) colours another way than
 *  their shape does, for an editor that has coloured each by its shape. */
export function recoloured(lines: readonly string[], starts: ReadonlyMap<number, number>): [line: number, tokens: Token[]][] {
  if (starts.size === 0) return [];
  const [told, guessed] = [starts, undefined].map((by) => tokenizeLines(lines, undefined, by));
  return told.flatMap((tokens, i): [number, Token[]][] => {
    const same = tokens.length === guessed[i].length && tokens.every(({ kind }, j) => kind === guessed[i][j].kind);
    return same ? [] : [[i + 1, tokens]];
  });
}

/** Per-kind Tailwind classes; colors read the per-theme `--syntax-*` tokens. */
export const KIND_CLASS: Record<TokenKind, string> = {
  keyword: "font-bold text-[var(--syntax-keyword)]",
  register: "text-[var(--syntax-register)]",
  number: "text-[var(--syntax-number)]",
  string: "text-[var(--syntax-string)]",
  comment: "italic text-[var(--syntax-comment)]",
  label: "text-[var(--syntax-label)]",
  text: "",
};
