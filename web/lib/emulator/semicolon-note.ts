/**
 * The words for the text after a `;`, which the assembler took for more
 * statements or for a comment (lib/asm/statements.ts). The editor marks each
 * place with them, and an assemble says them once in the console, which a
 * phone shows too.
 */
import type { Semicolon } from "@/lib/asm/statements";
import { at, place } from "@/lib/emulator/clobber-note";
import type { Workspace } from "@/lib/playground/file-map";

/** The rows as the machine hands them over, three numbers for each: the line, the column, and 1 for statements. */
export function readSemicolons(flat: readonly number[]): Semicolon[] {
  const rows: Semicolon[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) rows.push({ line: flat[i], column: flat[i + 1], runs: flat[i + 2] === 1 });
  return rows;
}

const RUNS = "the text after `;` runs as another statement, here and on the server. A comment starts with `//`.";
// Not that the server refuses it: it has instructions and directives that the playground does not.
const COMMENT = "the text after `;` is only a comment here, but code to the server. Write the comment with `//`.";

/** What the editor says of one place. */
export const semicolonText = ({ runs }: Pick<Semicolon, "runs">): string => {
  const text = runs ? RUNS : COMMENT;
  return text[0].toUpperCase() + text.slice(1);
};

/** Lines named one by one in a note; the rest are counted. */
const NAMED = 4;

/** At most two notes: the lines whose text runs, and the lines whose text is a comment. */
export function semicolonNotes(rows: readonly Semicolon[], ws: Workspace): string[] {
  return [true, false].flatMap((runs) => {
    const lines = rows.filter((row) => row.runs === runs).map(({ line }) => at(place(line, ws)));
    if (lines.length === 0) return [];
    const named = lines.slice(0, NAMED);
    const more = lines.length - named.length;
    const last = more > 0 ? `${more} more` : named.pop();
    const where = named.length > 0 ? `${named.join(", ")} and ${last}` : last!;
    return [`${where.replace(/^line/, "Line")}: ${runs ? RUNS : COMMENT}`.replaceAll("`", "")];
  });
}
