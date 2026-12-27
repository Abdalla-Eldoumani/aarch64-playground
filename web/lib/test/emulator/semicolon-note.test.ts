// @vitest-environment node
// The words for a text after a `;`: which stretch of a line is marked, what the
// one note for a program says, and where the marks are after an edit.
import { describe, expect, it } from "vitest";
import { KIND_CLASS } from "@/lib/asm/highlight-arm64";
import { marksNow, semicolonWarning, type FileMarks } from "@/lib/emulator/semicolon-note";
import { combineSources, type SourceFile } from "@/lib/playground/file-map";

const SAID = "the text after ; is only a comment here, but code to the server. Write the comment with //.";

const RUNS = "the text after ; runs as another statement, here and on the server. A comment starts with //.";

const told = (main: string, rows: number[], extras: SourceFile[] = []) =>
  semicolonWarning(rows, combineSources(main, extras), { main, extras });

/** A comment on each of these lines, told without its column. */
const warn = (main: string, found: number[], extras: SourceFile[] = []) =>
  told(main, found.flatMap((line) => [line, 0, 0]), extras);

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

describe("the mark of what the assembler told", () => {
  it("goes from its `;` to the end of its text, or to the comment behind it", () => {
    const line = "nop ; mov w0, ';' ; ret /* a */ ; the end // b";
    const { files } = told(`${line}\nnop ; ret // c`, [1, 5, 1, 1, 33, 0, 2, 5, 1]);
    expect(marked({ files, note: "" })).toEqual(["; mov w0, ';' ; ret", "; the end", "; ret"]);
    expect(files[0].marks.map(({ runs }) => runs)).toEqual([true, false, true]);
  });

  it("brings the line's tokens where the shape of a text says something else", () => {
    // `b done` has the shape of a statement, and `seti(7)` of none. A line like the third is as it looks.
    const { files } = told("nop ; b done\nnop ; seti(7) ; b done\nnop ; ret ; the end", [1, 5, 0, 2, 5, 1, 2, 15, 0, 3, 5, 1, 3, 11, 0]);
    const drawn = files[0].marks.map(({ tokens }) => tokens?.filter(({ kind }) => kind === "comment").map(({ text }) => text));
    expect(drawn).toEqual([["; b done"], ["; b done"], undefined, undefined, undefined]);
    expect(files[0].marks[1].tokens?.map(({ text }) => text).join("")).toBe("nop ; seti(7) ; b done");
    expect(Object.keys(KIND_CLASS)).toContain(files[0].marks[1].tokens?.[0].kind);
  });

  it("knows a comment that opened on a line above", () => {
    const { files } = told("nop /* a\n; b */ ; b done", [2, 8, 0]);
    expect(marked({ files, note: "" })).toEqual(["; b done"]);
    expect(files[0].marks[0].tokens?.map(({ text, kind }) => [text, kind])).toEqual([["; b */", "comment"], [" ", "text"], ["; b done", "comment"]]);
  });

  it("is on a macro's body for what runs too, once for each kind", () => {
    const two = "define(two, `nop ; add w0, w0, $1 ; the sum')";
    const { files, note } = told(`${two}\ntwo(1)\ntwo(2)`, [2, 0, 1, 2, 0, 0, 3, 0, 1, 3, 0, 0]);
    expect(files[0].marks.map(({ line, runs }) => [line, runs])).toEqual([[1, true], [1, false]]);
    expect(note).toBe(`Line 1: ${SAID} Line 1: ${RUNS}`);
  });
});

describe("the note", () => {
  const main = "nop ; a\n".repeat(9);

  it("says what is a comment first, and what runs after it", () => {
    expect(told(main, [3, 5, 1, 5, 5, 0, 7, 5, 1]).note).toBe(`Line 5: ${SAID} Line 3 and line 7: ${RUNS}`);
    expect(told(main, [3, 5, 1]).note).toBe(`Line 3: ${RUNS}`);
  });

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
  const marks = [1, 2, 3, 4].map((line) => ({ line, column: 3, end: 6, runs: false }));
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
