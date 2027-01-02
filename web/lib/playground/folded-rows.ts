/** Which row of the sheet a line stands on while parts of the program are folded
 *  away. Monaco has the folds, and everything that is drawn beside its text by rows
 *  goes through here. */

/** The first and the last line of each part that is folded away, from the top down. */
export type Folds = ReadonlyArray<readonly [first: number, last: number]>;

export const UNFOLDED: Folds = [];

/** The row a line is on, from 1. A line that is folded away is on its heading's. */
export function rowOfLine(folds: Folds, line: number): number {
  let row = line;
  for (const [first, last] of folds) {
    if (first > line) break;
    row -= Math.min(line, last) - first + 1;
  }
  return row;
}

/** The line that a row shows. */
export function lineOfRow(folds: Folds, row: number): number {
  let line = row;
  for (const [first, last] of folds) {
    if (first > line) break;
    line += last - first + 1;
  }
  return line;
}

/** The line itself, or the heading it is folded away under. */
export const seenLine = (folds: Folds, line: number) => lineOfRow(folds, rowOfLine(folds, line));

/** Of something that each line has one of, what is left to see. */
export function inRows<T>(folds: Folds, ofLines: T[]): T[] {
  if (folds.length === 0) return ofLines;
  const starts = [0, ...folds.map(([, last]) => last)];
  return starts.flatMap((from, i) => ofLines.slice(from, i < folds.length ? folds[i][0] - 1 : undefined));
}
