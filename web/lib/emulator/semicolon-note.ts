/**
 * The warning for a text after a `;`: a comment here, and a statement to the
 * course server's assembler. An assemble hands over the lines that have one
 * (emulator/src/frontend/semicolons.rs). The editor marks each text, and the
 * console says it once for all of them, which a phone shows too.
 */
import { tokenizeLines } from "@/lib/asm/highlight-arm64";
import { at } from "@/lib/emulator/clobber-note";
import { countLines, type Workspace } from "@/lib/playground/file-map";

/** One text: its line, and its columns from the `;` on, from 1. */
export interface Mark {
  line: number;
  column: number;
  end: number;
}

/** The texts of one file, null for main.asm, as the machine read its `text`. */
export interface FileMarks {
  file: string | null;
  text: string;
  marks: Mark[];
}

export const SEMICOLON =
  "The text after `;` is only a comment here, but code to the server. Write the comment with `//`.";

/** Lines the note names; it counts the rest. */
const NAMED = 4;
/** Marks for one file. More would slow the editor down, and the note counts them all. */
const MARKED = 1000;

// A comment, a `;` or blanks; or else a string, a character, any other sign.
const PARTS = /(\/\/.*|\/\*.*?(?:\*\/|$)|[;\s]*;\s*#.*|[;\s]+)|"(?:[^"\\]|\\.)*"?|'\\?.'?|./g;

/** How far the text goes that starts at a `;`: 0 for none. */
function lengthOf(text: string): number {
  let length = 0;
  for (const part of text.matchAll(PARTS)) if (!part[1]) length = part.index + part[0].length;
  return length;
}

/** Word the `found` lines of `source`, which the files of `ws` are joined in. */
export function semicolonWarning(
  found: readonly number[],
  source: string,
  ws: Workspace,
): { note: string; files: FileMarks[] } {
  const lines = source.split(/\r?\n/);
  const texts = new Map<number, Mark>();
  const defines = new Map<string, Mark>();
  tokenizeLines(lines).forEach((tokens, i) => {
    let column = 1;
    for (const { text, kind } of tokens) {
      if (kind === "comment" && text[0] === ";") {
        const define = /^\s*define\(\s*`?(\w+)/.exec(lines[i]);
        const mark = { line: i + 1, column, end: column + lengthOf(define ? text.replace(/'\s*\)\s*$/, "") : text) };
        if (mark.end > column) texts.set(mark.line, mark);
        if (mark.end > column && define) defines.set(define[1], mark);
      }
      column += text.length;
    }
  });
  // A line without a text of its own uses a macro with one in its body.
  const marks = new Set(
    found.map((line) => {
      const code = lines[line - 1];
      const used = code.match(/\w+/g)?.find((word) => defines.has(word));
      return texts.get(line) ?? defines.get(used ?? "") ?? { line, column: 1, end: code.length + 1 };
    }),
  );
  const sorted = [...marks].sort((a, b) => a.line - b.line);

  let above = 0;
  const named: string[] = [];
  const files = [{ name: null, body: ws.main }, ...ws.extras].map(({ name, body }) => {
    const end = above + countLines(body);
    const own = sorted
      .filter(({ line }) => line > above && line <= end)
      .slice(0, MARKED)
      .map((mark) => ({ ...mark, line: mark.line - above }));
    for (const { line } of own.slice(0, NAMED - named.length)) named.push(at({ file: name, line, text: "" }));
    // The line that starts the next file is no line of either.
    above = end + 1;
    return { file: name, text: body, marks: own };
  });
  const more = sorted.length - named.length;
  const last = more > 0 ? `${more} more` : named.pop();
  const where = named.length > 0 ? `${named.join(", ")} and ${last}` : `${last}`;
  return { note: `${where.replace(/^line/, "Line")}: t${SEMICOLON.slice(1)}`.replaceAll("`", ""), files };
}

/** The marks on the lines the file has now. A line edited since has none. */
export function marksNow({ text, marks }: FileMarks, now: string): Mark[] {
  const [was, is] = [text, now].map((file) => file.split(/\r?\n/));
  const length = Math.min(was.length, is.length);
  let top = 0;
  while (top < length && was[top] === is[top]) top++;
  let bottom = 0;
  while (bottom < length - top && was[was.length - 1 - bottom] === is[is.length - 1 - bottom]) bottom++;
  return marks
    .filter(({ line }) => line <= top || line > was.length - bottom)
    .map((mark) => (mark.line <= top ? mark : { ...mark, line: mark.line + is.length - was.length }));
}
