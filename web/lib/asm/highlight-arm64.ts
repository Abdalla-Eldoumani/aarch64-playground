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

// Tests tie these names to the assembler's own SUPPORTED_MNEMONICS, so a new
// instruction is coloured with nothing to add here. BRANCH_RE covers `b.cond`.
const ARM64_MNEMONICS: ReadonlySet<string> = new Set(ARM64_MNEMONIC_NAMES);

/**
 * Every register name: x/w, the SIMD&FP scalar views (b, h, s, d, q), and v
 * with an arrangement (`v3.16b`) or one lane (`v3.b[15]`).
 */
const REGISTER_BODY =
  "(?:[xw](?:30|[12]\\d|\\d)|w?sp|[xw]zr|[bhsdq](?:3[01]|[12]\\d|\\d)" +
  "|v(?:3[01]|[12]\\d|\\d)(?:\\.(?:16b|8b|8h|4h|4s|2s|2d|1d|[bhsd]\\[\\d+\\]))?)";

export const REGISTER_RE = new RegExp(`^${REGISTER_BODY}$`, "i");

// GNU as takes `b.eq` and `beq` alike, but `b.al` and `b.nv` only with the dot.
const BRANCH_RE = /^b(?:\.?(?:eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)|\.(?:al|nv))$/i;

// The first alternative that fits where the last token ended wins, so a `;`
// inside a string never opens a comment. In order: a comment that ends on this
// line, a block comment that does not, a string (to the end of the line while
// its closing quote is missing), a `#` immediate, a word (a local label is
// `1:`, and a lane form ends in `[n]`, while a memory operand's `[` starts its
// own token), a number without `#`, unless it is a jump to a local label
// (`1b`), then what stays plain: a character constant (it needs no closing
// quote), a relocation (`:lo12:`), blanks, punctuation.
const SCAN =
  /(\/\/[^\n]*|;[^\n]*|\/\*.*?\*\/)|(\/\*[^\n]*)|("(?:[^"\\]|\\.)*"?)|(#-?(?:\d+(?:\.\d*)?e[-+]|\d)[\w.]*)|(\d+:|[a-z_.$][\w.$]*(?:\[\d+\])?:?)|((?!\d+[bf]\b)\d[\w.$]*)|'(?:[^'\\]|\\.)'?|:\w+:|\d[\w.$]*|\s+|\S/gi;

const isInstruction = (word: string) => ARM64_MNEMONICS.has(word.toLowerCase()) || BRANCH_RE.test(word);

/** `statement` is the first word of the statement, "" for that word itself. */
function classifyWord(word: string, statement: string): TokenKind {
  if (word.endsWith(":")) return "label";
  if (REGISTER_RE.test(word)) return "register";
  if (!statement && word === "define") return "keyword";
  // A dotted word is a directive, which reads as a keyword, unless it is a label
  // in an operand: any one after an instruction, and `.L3` after anything.
  const operand = isInstruction(statement) || (statement !== "" && word.startsWith(".L"));
  return isInstruction(word) || (!operand && /^\.[a-z]/i.test(word)) ? "keyword" : "text";
}

/** Tokenize one line of A64 source. `commentIn` is set where a line starts, or
 *  ends, inside a block comment: to the first word of the statement the comment
 *  is in, or to "" when it comes before one. A non-arm64 caller renders plain
 *  text instead. */
export function tokenizeLine(line: string, commentIn?: string): { tokens: Token[]; commentIn?: string } {
  // A comment that was open goes on as if it opened here, less the opening.
  const source = commentIn === undefined ? line : `/*${line}`;
  const tokens: Token[] = [];
  let open: string | undefined;
  // Until the statement has its first word, `#` opens a comment and not a number.
  let statement = commentIn ?? "";
  for (const match of source.matchAll(SCAN)) {
    const [text, comment, openComment, str, immediate, word, bare] = match;
    if (!statement && text[0] === "#") {
      tokens.push({ text: source.slice(match.index), kind: "comment" });
      break;
    }
    open = openComment;
    const kind =
      comment || open
        ? "comment"
        : str
          ? "string"
          : immediate || bare
            ? "number"
            : word
              ? classifyWord(word, statement)
              : "text";
    tokens.push({ text, kind });
    if (!statement && kind !== "label" && kind !== "comment") statement = text.trim();
  }
  if (commentIn !== undefined) tokens[0].text = tokens[0].text.slice(2);
  return { tokens, commentIn: open && statement };
}

/** Tokenize consecutive lines, a block comment carried from one to the next. */
export function tokenizeLines(lines: readonly string[], commentIn?: string): Token[][] {
  return lines.map((line) => {
    const result = tokenizeLine(line, commentIn);
    commentIn = result.commentIn;
    return result.tokens;
  });
}

/** What a token is drawn as: a directive and m4's define are the printer's words, as a label is. */
export const drawnAs = ({ text, kind }: Token): TokenKind =>
  kind === "keyword" && !isInstruction(text) ? "label" : kind;

/** An instruction is bold, a label is in the printer's ink, a comment is handwritten, a number has an ink of its own, and the rest is plain ink. */
export const KIND_CLASS: Record<TokenKind, string> = {
  keyword: "font-semibold text-ink",
  register: "text-ink",
  number: "text-code-number",
  string: "text-ink",
  comment: "font-pen text-soft",
  label: "font-semibold text-print",
  text: "",
};
