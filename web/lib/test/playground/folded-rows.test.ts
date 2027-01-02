// Pins where a line stands while parts of a program are folded away or a box stands
// between two lines, and which line a row shows: what the sheet draws goes by it.
import { describe, expect, it } from "vitest";
import { inRows, lineOfRow, rowOfLine, seenLine, UNFOLDED, type Folds } from "@/lib/playground/folded-rows";

/** Ten lines: 3 to 5 are folded away under 2, and 8 under 7. */
const TWO: Folds = [[3, 5], [8, 8]];
const LINES = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

describe("the rows of a program with folds", () => {
  it("are its lines while nothing is folded", () => {
    expect(LINES.map((line) => rowOfLine(UNFOLDED, line))).toEqual(LINES);
    expect(LINES.map((row) => lineOfRow(UNFOLDED, row))).toEqual(LINES);
    expect(inRows(UNFOLDED, LINES, 0)).toBe(LINES);
  });

  it("go up by what is folded above them, and a folded line is on its heading's", () => {
    expect(LINES.map((line) => rowOfLine(TWO, line))).toEqual([1, 2, 2, 2, 2, 3, 4, 4, 5, 6]);
  });

  it("show the lines that are left, in their order", () => {
    expect([1, 2, 3, 4, 5, 6].map((row) => lineOfRow(TWO, row))).toEqual([1, 2, 6, 7, 9, 10]);
    expect(inRows(TWO, LINES, 0)).toEqual([1, 2, 6, 7, 9, 10]);
  });

  it("have a folded line seen as its heading, and any other as itself", () => {
    expect(LINES.map((line) => seenLine(TWO, line))).toEqual([1, 2, 2, 2, 2, 6, 7, 7, 9, 10]);
  });

  it("hold two parts that follow each other, and one that reaches the last line", () => {
    const folds: Folds = [[2, 4], [6, 10]];
    expect(LINES.map((line) => rowOfLine(folds, line))).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 2, 2]);
    expect(inRows(folds, LINES, 0)).toEqual([1, 5]);
  });

  it("go down by the rows of a box that stands above them, between two folds too", () => {
    /** Two rows of a box under line 6. */
    const folds: Folds = [[3, 5], [7, 6, 2], [8, 8]];
    expect(LINES.map((line) => rowOfLine(folds, line))).toEqual([1, 2, 2, 2, 2, 3, 6, 6, 7, 8]);
    expect(LINES.map((line) => seenLine(folds, line))).toEqual([1, 2, 2, 2, 2, 6, 7, 7, 9, 10]);
    expect(inRows(folds, LINES, 0)).toEqual([1, 2, 6, 0, 0, 7, 9, 10]);
  });

  it("leave a step that is on no line there", () => {
    expect(rowOfLine(TWO, 0)).toBe(0);
    expect(seenLine(TWO, 0)).toBe(0);
  });
});
