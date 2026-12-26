/**
 * The words for a text after a `;`. The course server's assembler reads it as
 * another statement. Here it runs as one when it assembles, and is a comment
 * when it does not, and an assemble hands over which it was
 * (emulator/src/frontend/statements.rs). The editor marks each text, and the
 * console says it once for all of them, which a phone shows too.
 */
import { tokenizeLine, type Token } from "@/lib/asm/highlight-arm64";
import { at } from "@/lib/emulator/clobber-note";
import { countLines, type Workspace } from "@/lib/playground/file-map";

/** One text: its line, and its columns from the `;` on, from 1. */
export interface Mark {
  line: number;
  column: number;
  end: number;
  /** Whether it runs, or is only a comment here. */
  runs: boolean;
  /** Its line as the assembler read it, where the shape of a text says
   *  something else to the highlighter. */
  tokens?: Token[];
}

/** The texts of one file, null for main.asm, as the machine read its `text`. */
export interface FileMarks {
  file: string | null;
  text: string;
  marks: Mark[];
}

export const RUNS =
  "The text after `;` runs as another statement, here and on the server. A comment starts with `//`.";
export const SEMICOLON =
  "The text after `;` is only a comment here, but code to the server. Write the comment with `//`.";

/** Lines the note names of each kind; it counts the rest. */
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

/**
 * Word what an assemble found in `source`, which the files of `ws` are joined
 * in. `rows` has three numbers for each text: its line, the column of its `;`
 * or 0 when a macro wrote that, and 1 when it runs.
 */
export function semicolonWarning(
  rows: readonly number[],
  source: string,
  ws: Workspace,
): { note: string; files: FileMarks[] } {
  const lines = source.split(/\r?\n/);
  const texts = new Map<number, Omit<Mark, "runs">>();
  const defines = new Map<string, Omit<Mark, "runs">>();
  // Each line's tokens by its shape, and the comment that is open above it.
  let commentIn: string | undefined;
  const read = lines.map((code, i) => {
    const above = commentIn;
    const { tokens, ...after } = tokenizeLine(code, above);
    commentIn = after.commentIn;
    let column = 1;
    for (const [nth, { text }] of tokens.entries()) {
      // The first may go on with a comment of the line above.
      if (text[0] === ";" && (nth > 0 || above === undefined)) {
        const define = /^\s*define\(\s*`?(\w+)/.exec(code);
        const rest = code.slice(column - 1);
        const mark = { line: i + 1, column, end: column + lengthOf(define ? rest.replace(/'\s*\)\s*$/, "") : rest) };
        if (mark.end > column) texts.set(mark.line, mark);
        if (mark.end > column && define) defines.set(define[1], mark);
        break;
      }
      column += text.length;
    }
    return { tokens, above };
  });

  const marks = new Map<string, Mark>();
  for (let i = 0; i + 2 < rows.length; i += 3) {
    const [line, column, runs, nextLine, nextColumn] = rows.slice(i, i + 5);
    const code = lines[line - 1];
    // A line without a text of its own uses a macro with one in its body.
    const used = code.match(/\w+/g)?.find((word) => defines.has(word));
    const mark: Mark = {
      ...((column ? undefined : texts.get(line) ?? defines.get(used ?? "")) ?? { line, column: 1, end: code.length + 1 }),
      runs: runs === 1,
    };
    if (column) {
      // What runs ends where a comment starts, which has a mark of its own.
      const comment = !mark.runs ? column : nextLine === line ? nextColumn : Infinity;
      const text = code.slice(column - 1, mark.runs ? comment - 1 : undefined);
      Object.assign(mark, { column, end: column + lengthOf(text) });
      const { tokens, above } = read[line - 1];
      const told = tokenizeLine(code, above, comment).tokens;
      const differs = told.length !== tokens.length || told.some(({ kind }, j) => kind !== tokens[j].kind);
      if (differs && rows[i - 3] !== line) mark.tokens = told;
    }
    marks.set(`${mark.line}:${mark.column}:${runs}`, mark);
  }
  const sorted = [...marks.values()].sort((a, b) => a.line - b.line);

  let above = 0;
  const places: { runs: boolean; where: string }[] = [];
  const files = [{ name: null, body: ws.main }, ...ws.extras].map(({ name, body }) => {
    const end = above + countLines(body);
    const own = sorted
      .filter(({ line }) => line > above && line <= end)
      .map((mark) => ({ ...mark, line: mark.line - above }));
    for (const { line, runs } of own) places.push({ runs, where: at({ file: name, line, text: "" }) });
    // The line that starts the next file is no line of either.
    above = end + 1;
    return { file: name, text: body, marks: own.slice(0, MARKED) };
  });
  const said = [SEMICOLON, RUNS].flatMap((words) => {
    const all = places.filter(({ runs }) => runs === (words === RUNS));
    if (all.length === 0) return [];
    const named = all.slice(0, NAMED).map(({ where }) => where);
    const more = all.length - named.length;
    const last = more > 0 ? `${more} more` : named.pop();
    const where = named.length > 0 ? `${named.join(", ")} and ${last}` : `${last}`;
    return [`${where.replace(/^line/, "Line")}: t${words.slice(1)}`];
  });
  return { note: said.join(" ").replaceAll("`", ""), files };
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
