// @vitest-environment node
// The warning for a text after a `;`: which stretch of a line it marks, what
// the one note for a program says, and where the marks are after an edit.
import { describe, expect, it } from "vitest";
import { marksNow, semicolonWarning, type FileMarks } from "@/lib/emulator/semicolon-note";
import { combineSources, type SourceFile } from "@/lib/playground/file-map";

const SAID = "the text after ; is only a comment here, but code to the server. Write the comment with //.";

const warn = (main: string, found: number[], extras: SourceFile[] = []) =>
  semicolonWarning(found, combineSources(main, extras), { main, extras });

/** What is marked, as the text of each mark. */
const marked = ({ files }: ReturnType<typeof warn>) =>
  files.flatMap(({ text, marks }) => marks.map(({ line, column, end }) => text.split(/\r?\n/)[line - 1].slice(column - 1, end - 1)));

describe("the mark", () => {
  it.each([
    ["nop ; the count", "; the count"],
    ["nop ; the count   // and more", "; the count"],
    ["nop ; one ; two /* a */", "; one ; two"],
    ["nop ; /* a */ one // b", "; /* a */ one"],
    ["nop ; one ; # b", "; one"],
    ["nop ; one ;  ;", "; one"],
    ["mov w1, ';' ; one", "; one"],
    ['.string "a;b" ; "c // d" one', '; "c // d" one'],
    ["nop ; don't // do", "; don't"],
    ["nop ; \u{1f600} one\r", "; \u{1f600} one"],
  ])("of %j goes from its `;` to the end of its text", (line, text) => {
    expect(marked(warn(`first:\n${line}\nret`, [2]))).toEqual([text]);
  });

  it("knows a comment that opened on a line above", () => {
    expect(marked(warn("nop /* a\n; b */ ; one\nret", [2]))).toEqual(["; one"]);
  });

  it("is on the text of a macro's body, once, and on the line when that is not found", () => {
    const two = "define(two, `nop ; one')";
    const once = warn(`${two}\ntwo\ntwo // again`, [2, 3]);
    expect(marked(once)).toEqual(["; one"]);
    expect(once.note).toBe(`Line 1: ${SAID}`);
    expect(marked(warn("define(two, `$1\n; $2')\ntwo(nop, nop)", [3]))).toEqual(["two(nop, nop)"]);
    // The line's own text comes first, and a comment after a define is one of its own.
    expect(marked(warn(`${two}\ntwo ; three`, [2]))).toEqual(["; three"]);
    expect(marked(warn("define(i_r, w19) ; the index (i)", [1]))).toEqual(["; the index (i)"]);
    // A `;` with nothing for the server after it is not the text that was found.
    expect(marked(warn(`${two}\ntwo ; // three`, [2]))).toEqual(["; one"]);
  });

  it("is kept for the first thousand of a file, and the note counts them all", () => {
    const lines = Array.from({ length: 1500 }, (_, i) => i + 1);
    const { files, note } = warn("nop ; a\n".repeat(1500), lines);
    expect(files[0].marks).toHaveLength(1000);
    expect(note).toBe(`Line 1, line 2, line 3, line 4 and 1496 more: ${SAID}`);
  });
});

describe("the note", () => {
  const main = "nop ; a\n".repeat(9);

  it("names a few lines and counts the rest", () => {
    expect(warn(main, [3]).note).toBe(`Line 3: ${SAID}`);
    expect(warn(main, [3, 5]).note).toBe(`Line 3 and line 5: ${SAID}`);
    expect(warn(main, [3, 5, 7, 9]).note).toBe(`Line 3, line 5, line 7 and line 9: ${SAID}`);
    expect(warn(main, [1, 3, 5, 7, 9]).note).toBe(`Line 1, line 3, line 5, line 7 and 1 more: ${SAID}`);
  });

  it("names a helper file and its own line, where the mark is too", () => {
    const util = { name: "util.s", body: "util:\nnop ; b" };
    // main.asm is ten lines, its last one empty, and line 11 starts util.s.
    const { files, note } = warn(main, [2, 13], [{ name: "a.s", body: "" }, util].slice(1));
    expect(note).toBe(`Line 2 and util.s line 2: ${SAID}`);
    expect(files.map(({ file, marks }) => [file, marks.map(({ line }) => line)])).toEqual([[null, [2]], ["util.s", [2]]]);
  });
});

describe("the marks after an edit", () => {
  const text = "a ; 1\nb ; 2\nc ; 3\nd ; 4";
  const marks = [1, 2, 3, 4].map((line) => ({ line, column: 3, end: 6 }));
  const now = (edited: string) => marksNow({ file: null, text, marks } satisfies FileMarks, edited).map(({ line }) => line);

  it("stay on the lines that are as they were, wherever those are now", () => {
    expect(now(text)).toEqual([1, 2, 3, 4]);
    expect(now("a ; 1\nb // 2\nc ; 3\nd ; 4")).toEqual([1, 3, 4]);
    expect(now("a ; 1\nnew\nb ; 2\nc ; 3\nd ; 4")).toEqual([1, 3, 4, 5]);
    expect(now("a ; 1\nd ; 4")).toEqual([1, 2]);
    expect(now("a ; 1\na ; 1\nb ; 2\nc ; 3\nd ; 4")).toEqual([1, 3, 4, 5]);
    expect(now("another program")).toEqual([]);
  });
});
