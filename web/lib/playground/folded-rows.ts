/** Which row of the sheet a line stands on while parts of the program are folded
 *  away, or a box of Monaco's stands between two lines. Monaco has both, and
 *  everything that is drawn beside its text by rows goes through here. */

/** The first and the last line of each part that is folded away, from the top down. A box
 *  folds none, so its last line is the one before its first, and takes some rows itself. */
export type Folds = ReadonlyArray<readonly [first: number, last: number, rows?: number]>;

export const UNFOLDED: Folds = [];

/** The row a line is on, from 1. A line that is folded away is on its heading's. */
export function rowOfLine(folds: Folds, line: number): number {
  let row = line;
  for (const [first, last, rows = 0] of folds) {
    if (first > line) break;
    row += rows - (Math.min(line, last) - first + 1);
  }
  return row;
}

/** The line that a row shows, where one does. */
export function lineOfRow(folds: Folds, row: number): number {
  let line = row;
  for (const [first, last, rows = 0] of folds) {
    if (first > line) break;
    line += last - first + 1 - rows;
  }
  return line;
}

/** The line itself, or the heading it is folded away under. */
export const seenLine = (folds: Folds, line: number) => lineOfRow(folds, rowOfLine(folds, line));

/** Of something that each line has one of, what each row shows, and `none` beside a box. */
export function inRows<T>(folds: Folds, ofLines: T[], none: T): T[] {
  if (folds.length === 0) return ofLines;
  const starts = [0, ...folds.map(([, last]) => last)];
  return starts.flatMap((from, i) => {
    if (i === folds.length) return ofLines.slice(from);
    const [first, , rows = 0] = folds[i];
    return [...ofLines.slice(from, first - 1), ...Array<T>(rows).fill(none)];
  });
}
