/**
 * The one highlighter: CodeBlock, the landing hero's StaticCodeView,
 * TouchEditor's colour layer and the Monaco editor (monaco-setup.ts) all
 * colour code with it. Names come from lib/asm/mnemonics, not
 * instruction-docs, to keep the hover-card text out of the landing bundle.
 * KIND_CLASS holds Tailwind classes, which is why the Tailwind content globs
 * cover lib/.
 */

import { ARM64_MNEMONIC_NAMES } from "@/lib/asm/mnemonics";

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

export interface TokenizedLine {
  tokens: Token[];
  /** A block comment is still open at the end of the line. */
  inComment: boolean;
}

/**
 * Every mnemonic the playground assembles. Tests tie the list to the
 * assembler's own SUPPORTED_MNEMONICS, so a new instruction is coloured
 * everywhere with nothing to add here. KEYWORD_RE covers `b.cond`.
 */
const ARM64_MNEMONICS: ReadonlySet<string> = new Set(ARM64_MNEMONIC_NAMES);

/**
 * Every register name: x/w, the SIMD&FP scalar views (b, h, s, d, q), and v
 * with an arrangement (`v3.16b`) or one lane (`v3.b[15]`).
 */
const REGISTER_BODY =
  "(?:[xw](?:30|[12]\\d|\\d)|sp|xzr|wzr|[bhsdq](?:3[01]|[12]\\d|\\d)" +
  "|v(?:3[01]|[12]\\d|\\d)(?:\\.(?:16b|8b|8h|4h|4s|2s|2d|1d|[bhsd]\\[\\d+\\]))?)";

export const REGISTER_RE = new RegExp(`^${REGISTER_BODY}$`, "i");

// A directive, which reads as a keyword, or a conditional branch: GNU as takes
// `b.eq` and `beq` alike, but `b.al` and `b.nv` only with the dot.
const KEYWORD_RE =
  /^(?:\.[a-z][\w.]*|b\.?(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)|b\.(?:al|nv))$/i;

// The first alternative that fits where the last token ended wins, so a `;`
// inside a string never opens a comment. In order: a comment that ends on this
// line, a block comment that does not, a string (to the end of the line while
// its closing quote is missing), a `#` immediate, a word (a local label is
// `1:`, and a lane form ends in `[n]`, while a memory operand's `[` starts its
// own token), then what stays plain: a character constant (it needs no closing
// quote), a relocation (`:lo12:`), a number without `#`, blanks, punctuation.
const SCAN =
  /(\/\/[^\n]*|;[^\n]*|\/\*.*?\*\/)|(\/\*[^\n]*)|("(?:[^"\\]|\\.)*"?)|(#-?(?:\d+(?:\.\d*)?e[-+]|\d)[\w.]*)|(\d+:|[a-z_.$][\w.$]*(?:\[\d+\])?:?)|'(?:[^'\\]|\\.)'?|:\w+:|\d[\w.$]*|\s+|\S/gi;

function classifyWord(word: string): TokenKind {
  if (word.endsWith(":")) return "label";
  if (REGISTER_RE.test(word)) return "register";
  return KEYWORD_RE.test(word) || ARM64_MNEMONICS.has(word.toLowerCase()) ? "keyword" : "text";
}

/** Tokenize one line of A64 source. `inComment` says a block comment was open
 *  above it. A non-arm64 caller renders plain text instead. */
export function tokenizeLine(line: string, inComment = false): TokenizedLine {
  // A comment that was open goes on as if it opened here, less the opening.
  const source = inComment ? `/*${line}` : line;
  const tokens: Token[] = [];
  let open: string | undefined;
  // Before the first statement, where `#` opens a comment and not a number.
  let leading = true;
  for (const match of source.matchAll(SCAN)) {
    const [text, comment, openComment, str, num, word] = match;
    if (leading && text[0] === "#") {
      tokens.push({ text: source.slice(match.index), kind: "comment" });
      break;
    }
    open = openComment;
    const kind =
      comment || open ? "comment" : str ? "string" : num ? "number" : word ? classifyWord(word) : "text";
    tokens.push({ text, kind });
    leading &&= kind === "label" || kind === "comment" || !text.trim();
  }
  if (inComment) tokens[0].text = tokens[0].text.slice(2);
  return { tokens, inComment: open !== undefined };
}

/** Tokenize consecutive lines, a block comment carried from one to the next. */
export function tokenizeLines(lines: readonly string[], inComment = false): Token[][] {
  return lines.map((line) => {
    const result = tokenizeLine(line, inComment);
    inComment = result.inComment;
    return result.tokens;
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
