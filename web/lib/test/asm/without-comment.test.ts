import { describe, expect, it } from "vitest";
import { withoutComment } from "@/lib/asm/without-comment";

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
  ])("reads %j as %j", (line, code) => {
    expect(withoutComment(line)).toBe(code);
  });
});
