/**
 * The one highlighter: CodeBlock, the landing hero's StaticCodeView,
 * TouchEditor's colour layer and the Monaco editor (monaco-setup.ts) all
 * colour code with it. Names come from lib/asm/mnemonics, not
 * instruction-docs, to keep the hover-card text out of the landing bundle.
 * KIND_CLASS holds Tailwind classes, which is why the Tailwind content globs
 * cover lib/.
 */

import { ARM64_MNEMONIC_NAMES } from "@/lib/asm/mnemonics";
import { escapeRegExp } from "@/lib/asm/escape-regexp";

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
 * everywhere with nothing to add here. CONDITIONAL_BRANCH_RE covers `b.cond`.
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

/** The register names for monaco-setup.ts's Monaco rule, which scans a line. */
export const REGISTER_PATTERN = `\\b${REGISTER_BODY}(?![\\w.[])`;

/** The mnemonics as one regex alternation, for monaco-setup.ts's keyword rule. */
export const MNEMONIC_ALTERNATION: string = [...ARM64_MNEMONICS].map(escapeRegExp).join("|");

// The assembler takes `b.eq` and `beq` alike, but `b.nv` only with its dot.
const CONDITIONAL_BRANCH_RE =
  /^b(?:\.?(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le|al)|\.nv)$/i;
const DIRECTIVE_RE = /^\.[A-Za-z][\w.]*$/;

// The first alternative that fits where the last token ended wins, so a `;`
// inside a string never opens a comment. In order: a comment that ends on this
// line, a block comment that does not, a string (to the end of the line while
// its closing quote is missing), a `#` immediate, a word (a local label is
// `1:`, and a lane form ends in `[n]`, while a memory operand's `[` starts its
// own token), then what stays plain: a character constant, a relocation
// (`:lo12:`), a number without `#`, blanks and punctuation.
const SCAN =
  /(\/\/[^\n]*|;[^\n]*|\/\*.*?\*\/)|(\/\*[^\n]*)|("(?:[^"\\]|\\.)*"?)|(#-?\d[\w.]*)|(\d+:|[A-Za-z_.$][\w.$]*(?:\[\d+\])?:?)|'(?:[^'\\]|\\.)'|:\w+:|\d[\w.$]*|\s+|\S/g;

// Monaco's own limit for the grammars it runs. A longer line stays plain, so
// typing in one never waits for its colours.
const LONG_LINE = 20_000;

function classifyWord(word: string): TokenKind {
  if (word.endsWith(":")) return "label";
  if (DIRECTIVE_RE.test(word)) return "keyword"; // assembler directives read as keywords
  if (REGISTER_RE.test(word)) return "register";
  if (CONDITIONAL_BRANCH_RE.test(word) || ARM64_MNEMONICS.has(word.toLowerCase())) {
    return "keyword";
  }
  return "text";
}

/** Tokenize one line of A64 source. `inComment` says a block comment was open
 *  above it. A non-arm64 caller renders plain text instead. */
export function tokenizeLine(line: string, inComment = false): TokenizedLine {
  if (line.length >= LONG_LINE) return { tokens: [{ text: line, kind: "text" }], inComment };
  const tokens: Token[] = [];
  SCAN.lastIndex = 0;
  if (inComment) {
    const close = line.indexOf("*/");
    const end = close === -1 ? line.length : close + 2;
    if (end > 0) tokens.push({ text: line.slice(0, end), kind: "comment" });
    if (close === -1) return { tokens, inComment };
    SCAN.lastIndex = end;
  }
  // Before the first statement, where `#` opens a comment and not a number.
  let leading = true;
  let match: RegExpExecArray | null;
  while ((match = SCAN.exec(line)) !== null) {
    const [whole, comment, openComment, str, num, word] = match;
    if (leading && whole.startsWith("#")) {
      tokens.push({ text: line.slice(match.index), kind: "comment" });
      break;
    }
    let kind: TokenKind = "text";
    if ((comment ?? openComment) !== undefined) kind = "comment";
    else if (str !== undefined) kind = "string";
    else if (num !== undefined) kind = "number";
    else if (word !== undefined) kind = classifyWord(word);
    tokens.push({ text: whole, kind });
    if (openComment !== undefined) return { tokens, inComment: true };
    leading &&= kind === "label" || kind === "comment" || whole.trim() === "";
  }
  return { tokens, inComment: false };
}

/** Tokenize consecutive lines, a block comment carried from one to the next. */
export function tokenizeLines(lines: readonly string[], inComment = false): Token[][] {
  return lines.map((line) => {
    const result = tokenizeLine(line, inComment);
    inComment = result.inComment;
    return result.tokens;
  });
}

/** Whether a block comment is open where line `index` starts. Only a line with
 *  the next `/*` or its close can change that, so no other line is tokenized. */
export function inCommentAt(lines: readonly string[], index: number): boolean {
  let inComment = false;
  for (let i = 0; i < index; i++) {
    if (lines[i].includes(inComment ? "*/" : "/*")) {
      inComment = tokenizeLine(lines[i], inComment).inComment;
    }
  }
  return inComment;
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
