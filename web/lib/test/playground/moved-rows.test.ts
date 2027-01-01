import { describe, expect, it } from "vitest";
import { movedRows } from "@/lib/playground/moved-rows";

const WORDS = ["one", "two", "three", "four"];
const TEXT = WORDS.join("\n");

/** Where each of the four rows is after the edits. */
function after(...edits: string[]): number[] {
  let [rows, text] = [null as number[] | null, TEXT];
  for (const next of edits) [rows, text] = [movedRows(rows, text, next), next];
  return rows ?? [1, 2, 3, 4];
}

describe("movedRows", () => {
  it("leaves every row where it is while a line is typed in", () => {
    expect(movedRows(null, TEXT, "one\ntwo, 2\nthree\nfour")).toBeNull();
    expect(movedRows(null, TEXT, TEXT)).toBeNull();
  });

  it("moves the rows below a new line, and the row it was begun in front of", () => {
    expect(after("one\ntwo\n\nthree\nfour"), "at the end of two").toEqual([1, 2, 4, 5]);
    expect(after("one\n\ntwo\nthree\nfour"), "in front of two").toEqual([1, 3, 4, 5]);
    expect(after("one\nt\nwo\nthree\nfour"), "in the middle of two").toEqual([1, 2, 4, 5]);
    expect(after(`\n${TEXT}`), "in front of them all").toEqual([2, 3, 4, 5]);
    expect(after(`${TEXT}\n`), "after them all").toEqual([1, 2, 3, 4]);
  });

  it("takes the place of a row that is gone, and gives no two of them one place", () => {
    expect(after("one\nthree\nfour"), "two cut out, which begins as three does").toEqual([1, 0, 2, 3]);
    expect(after("one\ntwothree\nfour"), "three joined to two").toEqual([1, 2, 0, 3]);
    expect(after("one"), "all but the first").toEqual([1, 0, 0, 0]);
    expect(after("new\ntext\nof five\nlines\nhere"), "another text").toEqual([1, 2, 3, 4]);
  });

  it("follows one edit after another, also far from the one that does not build", () => {
    expect(after("one,\ntwo\nthree\nfour", "one,\ntwo\nthree\n\nfour")).toEqual([1, 2, 3, 5]);
    expect(after(`\n${TEXT}`, "\none\nthree\nfour", "one\nthree\nfour")).toEqual([1, 0, 2, 3]);
  });
});
