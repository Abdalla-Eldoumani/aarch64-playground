// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readSemicolons, semicolonNotes, semicolonText } from "@/lib/emulator/semicolon-note";

const RUNS = "the text after ; runs as another statement, here and on the server. A comment starts with //.";
const COMMENT = "the text after ; is only a comment here, but code to the server. Write the comment with //.";
const ONE_FILE = { main: "\n".repeat(20), extras: [] };
/** The machine's rows for these lines, all of one kind. */
const rows = (runs: 0 | 1, ...lines: number[]) => readSemicolons(lines.flatMap((line) => [line, 9, runs]));

describe("semicolonNotes", () => {
  it("says once what runs, and once what is a comment", () => {
    expect(semicolonNotes([...rows(1, 3), ...rows(0, 5)], ONE_FILE)).toEqual([`Line 3: ${RUNS}`, `Line 5: ${COMMENT}`]);
    expect(semicolonNotes([], ONE_FILE)).toEqual([]);
  });

  it("names a few lines and counts the rest", () => {
    expect(semicolonNotes(rows(0, 3, 5), ONE_FILE)).toEqual([`Line 3 and line 5: ${COMMENT}`]);
    expect(semicolonNotes(rows(0, 3, 5, 7, 9), ONE_FILE)[0]).toMatch(/^Line 3, line 5, line 7 and line 9: /);
    expect(semicolonNotes(rows(0, 3, 5, 7, 9, 11, 13), ONE_FILE)[0]).toMatch(/^Line 3, line 5, line 7, line 9 and 2 more: /);
  });

  it("names a helper file and its own line", () => {
    const ws = { main: "ret\nret", extras: [{ name: "util.s", body: "nop\nnop ; two" }] };
    expect(semicolonNotes(rows(0, 5), ws)[0]).toMatch(/^util\.s line 2: /);
  });
});

it("words one place for the editor, with its marks", () => {
  expect(semicolonText({ runs: true })).toBe("The text after `;` runs as another statement, here and on the server. A comment starts with `//`.");
  expect(semicolonText({ runs: false })).toMatch(/^The text after `;` is only a comment here, but code to the server\. Write the comment with `\/\/`\.$/);
});
