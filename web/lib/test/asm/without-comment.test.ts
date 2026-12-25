import { describe, expect, it } from "vitest";
import { statementsOn, withoutComment } from "@/lib/asm/without-comment";

describe("withoutComment", () => {
  it.each([
    ["        mov x0, 1 // add x1", "        mov x0, 1 "],
    ["        mov x0, 1 ; note", "        mov x0, 1 "],
    ["# a line of its own", ""],
    ["  # indented", "  "],
    ["main: # after a label", "main: "],
    ["a: b: # after two", "a: b: "],
    // After the first word, a `#` marks a number.
    ["        mov x0, #1", "        mov x0, #1"],
    ["        mov x0, #1 // one", "        mov x0, #1 "],
    ['url:    .string "http://a;b#c"', 'url:    .string "http://a;b#c"'],
    ['q:      .string "\\"//" // quote', 'q:      .string "\\"//" '],
    ["        cmp w0, ';' // a semicolon", "        cmp w0, ';' "],
    ["        cmp w0, '# // hash", "        cmp w0, '# "],
    ["        ret", "        ret"],
    // What follows a `;` and is a statement runs, on the server too.
    ["        nop ; mov x0, 1", "        nop ; mov x0, 1"],
    ["        nop ; mov x0, 1 // one", "        nop ; mov x0, 1 "],
    ["        nop ; mov x0, 1 ; one ; ret", "        nop ; mov x0, 1 "],
    ["        nop ; # one", "        nop ; "],
    ["        nop ;", "        nop ;"],
    ["; a note", ""],
  ])("reads %j as %j", (line, code) => {
    expect(withoutComment(line)).toBe(code);
  });
});

describe("statementsOn", () => {
  it.each([
    ["        nop ; mov x0, 1 ; one ; ret // end", ["        nop ", " mov x0, 1 "]],
    ["done: # the end", ["done: "]],
    ["// a note", [""]],
    ['a: .string "x;y" ; .byte 1', ['a: .string "x;y" ', " .byte 1"]],
  ])("cuts %j", (line, statements) => {
    expect(statementsOn(line)).toEqual(statements);
  });
});
