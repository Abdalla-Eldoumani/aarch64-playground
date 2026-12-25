// Code blocks, the landing page, the phone editor and the desktop editor all
// color code with this highlighter. That they draw it alike is checked where
// Monaco runs (components/test/playground/monaco-setup.colours.test.tsx).

import { describe, expect, it } from "vitest";
import { KIND_CLASS, recoloured, tokenizeLine, tokenizeLines, type TokenKind } from "@/lib/asm/highlight-arm64";
import { REFERENCE_INSTRUCTIONS } from "@/lib/content/reference-data";
import { HERO_PROGRAM } from "@/lib/content/landing-content";

const kinds = (line: string): TokenKind[] => tokenizeLine(line).tokens.map((t) => t.kind);
const textOf = (line: string, kind: TokenKind): string[] =>
  tokenizeLine(line).tokens.filter((t) => t.kind === kind).map((t) => t.text);

describe("tokenizeLine", () => {
  it("classifies a mnemonic, its registers, and a # immediate", () => {
    expect(kinds("        add     x0, x1, #4")).toEqual([
      "text",
      "keyword",
      "text",
      "register",
      "text",
      "text",
      "register",
      "text",
      "text",
      "number",
    ]);
  });

  it("takes a // comment to end of line, ahead of any word inside it", () => {
    const comments = textOf("        mov x0, 1 // add x1", "comment");
    expect(comments).toEqual(["// add x1"]);
    expect(kinds("        mov x0, 1 // add x1")).not.toContain("label");
  });

  it("marks a trailing-colon word as a label and a leading-dot word as a keyword", () => {
    expect(kinds("main:   .global main")).toEqual([
      "label",
      "text",
      "keyword",
      "text",
      "text",
    ]);
  });

  it("colors a conditional branch and a bare register alias", () => {
    expect(kinds("        b.lt sp")).toEqual(["text", "keyword", "text", "register"]);
  });

  it("colors every view of the SIMD&FP file, arrangement and lane included", () => {
    for (const reg of ["b3", "h3", "s3", "d3", "q3", "v0", "v31"]) {
      expect(textOf(`        fmov ${reg}`, "register"), reg).toEqual([reg]);
    }
    expect(textOf("        add v3.16b, v7.8h, v21.2d", "register")).toEqual([
      "v3.16b",
      "v7.8h",
      "v21.2d",
    ]);
    // A lane form is one token, index and all.
    expect(textOf("        ins v3.b[15], w7", "register")).toEqual([
      "v3.b[15]",
      "w7",
    ]);
    // A memory operand's bracket still stands on its own.
    expect(textOf("        ldr q0, [x7]", "register")).toEqual(["q0", "x7"]);
    // v32 is not a register, so the name stays plain text.
    expect(textOf("        add v32.16b, v1.16b, v2.16b", "register")).toEqual([
      "v1.16b",
      "v2.16b",
    ]);
  });

  it("colors every mnemonic the reference documents, vector ones included", () => {
    const plain = REFERENCE_INSTRUCTIONS.map((i) => i.mnemonic).filter(
      (m) => m !== "b.cond",
    );
    const missed = plain.filter(
      (m) => !kinds(`        ${m} x0`).includes("keyword"),
    );
    expect(missed, "documented mnemonics the highlighter leaves plain").toEqual(
      [],
    );
    // The three that motivated deriving the set instead of curating one.
    for (const m of ["movi", "addv", "sqadd"]) {
      expect(textOf(`        ${m} v1.4s`, "keyword"), m).toEqual([m]);
    }
  });

  it("takes a quoted string whole", () => {
    expect(textOf('msg:    .string "hello\\n"', "string")).toEqual(['"hello\\n"']);
  });

  it("round-trips every line: the token texts concatenate back to the input", () => {
    // A one-character slip in a pattern would lose or repeat text here.
    for (const line of HERO_PROGRAM.split("\n")) {
      expect(tokenizeLine(line).tokens.map((t) => t.text).join("")).toBe(line);
    }
  });
});

/** The coloured tokens of a line, each as its text and its kind. */
const coloured = (line: string, commentIn?: string): [string, TokenKind][] =>
  tokenizeLine(line, commentIn)
    .tokens.filter((t) => t.kind !== "text")
    .map((t) => [t.text, t.kind]);

describe("a register name", () => {
  it("is taken whole", () => {
    for (const [text, expected] of [
      ["v3.16b, v7.8h", "v3.16b"],
      ["v3.b[15], w7", "v3.b[15]"],
      ["q0, [x7]", "q0"],
      ["sp, -16", "sp"],
      ["wsp, w0", "wsp"],
      ["x30, x29", "x30"],
      ["v31.2d", "v31.2d"],
      ["d15", "d15"],
    ] as const) {
      expect(coloured(text)[0], text).toEqual([expected, "register"]);
    }
  });

  it("colours no part of a name the register file does not have", () => {
    for (const text of ["v32", "x31", "w31", "b32", "q32", "d32", "v1label", "v3.3s", "0x10", "total_x0"]) {
      expect(coloured(text), text).toEqual([]);
    }
  });
});

// Each of these was wrong in the desktop editor, which had rules of its own.
describe("a name, a string or a directive", () => {
  it.each<[string, [string, TokenKind][]]>([
    ["        .text", [[".text", "keyword"]]],
    ["total_str:  .word 5", [["total_str:", "label"], [".word", "keyword"]]],
    ["        ldr     x0, =total_str", [["ldr", "keyword"], ["x0", "register"]]],
    ["str:    nop", [["str:", "label"], ["nop", "keyword"]]],
    ['fmt:    .string "mark: %d; add // x0"', [["fmt:", "label"], [".string", "keyword"], ['"mark: %d; add // x0"', "string"]]],
    ['        .string "a \\"b\\" ; c" // d', [[".string", "keyword"], ['"a \\"b\\" ; c"', "string"], ["// d", "comment"]]],
    ["        mov     w0, 0x10", [["mov", "keyword"], ["w0", "register"]]],
    ["define(add_r, x19)", [["x19", "register"]]],
  ])("is one token, whatever words it holds: %s", (line, expected) => {
    expect(coloured(line)).toEqual(expected);
  });
});

// Every line here was put to GNU as 2.42, and each is coloured as it read it.
describe("what the assembler reads", () => {
  it.each<[string, [string, TokenKind][]]>([
    ["        add     x0, x0, :lo12:fmt", [["add", "keyword"], ["x0", "register"], ["x0", "register"]]],
    ["        cmp     w0, 'b'", [["cmp", "keyword"], ["w0", "register"]]],
    ["        cmp     w0, ';' // semicolon", [["cmp", "keyword"], ["w0", "register"], ["// semicolon", "comment"]]],
    ["        cmp     w0, '\"' // quote", [["cmp", "keyword"], ["w0", "register"], ["// quote", "comment"]]],
    ["        cmp     w0, '\\'' // quote", [["cmp", "keyword"], ["w0", "register"], ["// quote", "comment"]]],
    ["        cmp     w0, 'b", [["cmp", "keyword"], ["w0", "register"]]],
    ["        cmp     w0, '; // semicolon", [["cmp", "keyword"], ["w0", "register"], ["// semicolon", "comment"]]],
    ["1:      b       1b", [["1:", "label"], ["b", "keyword"]]],
    ["# mov x0, 1", [["# mov x0, 1", "comment"]]],
    ["        # mov x0, 1", [["# mov x0, 1", "comment"]]],
    ["here:   # mov x0, 1", [["here:", "label"], ["# mov x0, 1", "comment"]]],
    ["        fmov    d0, #1.5", [["fmov", "keyword"], ["d0", "register"], ["#1.5", "number"]]],
    ["        mov     w1, #0b1", [["mov", "keyword"], ["w1", "register"], ["#0b1", "number"]]],
    ["        fmov    d0, #2.5e-1", [["fmov", "keyword"], ["d0", "register"], ["#2.5e-1", "number"]]],
    ["        mov     w0, #0x1e-5", [["mov", "keyword"], ["w0", "register"], ["#0x1e", "number"]]],
    ["        beq     done", [["beq", "keyword"]]],
    ["        b.nv    done", [["b.nv", "keyword"]]],
    ["        bnv     done", []],
    ["        b.al    done", [["b.al", "keyword"]]],
    ["        bal     done", []],
    ["        b.foo   done", []],
    ['        .string "open ; mov', [[".string", "keyword"], ['"open ; mov', "string"]]],
    ["        nop ; mov w0, 7", [["nop", "keyword"], ["mov", "keyword"], ["w0", "register"]]],
    ["        nop ; add the two", [["nop", "keyword"], ["; add the two", "comment"]]],
    ["        nop ; mov w0, 7 ; the count ; ret", [["nop", "keyword"], ["mov", "keyword"], ["w0", "register"], ["; the count ; ret", "comment"]]],
    ["        nop ; done: # the end", [["nop", "keyword"], ["done:", "label"], ["# the end", "comment"]]],
    ["        nop ; // the end", [["nop", "keyword"], ["// the end", "comment"]]],
    ["        nop ;", [["nop", "keyword"]]],
  ])("is what is coloured: %s", (line, expected) => {
    expect(coloured(line)).toEqual(expected);
  });
});

describe("what the assembler answered for a line", () => {
  const LINE = "nop ; b done ; mov w0, 7";
  const comment = (start?: number) => tokenizeLine(LINE, undefined, start).tokens.filter((t) => t.kind === "comment").map((t) => t.text);

  it("goes before the shape of the text after its `;`", () => {
    expect(comment()).toEqual([]);
    expect(comment(5)).toEqual(["; b done ; mov w0, 7"]);
    expect(comment(14)).toEqual(["; mov w0, 7"]);
    expect(tokenizeLine("nop ; seven", undefined, Infinity).tokens.map((t) => t.kind)).not.toContain("comment");
  });

  it("changes the colours of the lines where the two differ, and of no other", () => {
    const lines = ["nop ; the count", LINE, "nop ; ret", "two */ nop ; b done"];
    const starts = new Map([[1, 5], [2, 5], [3, Infinity], [4, 12]]);
    expect(recoloured(lines, starts).map(([line, tokens]) => [line, tokens.at(-1)])).toEqual([
      [2, { text: "; b done ; mov w0, 7", kind: "comment" }],
      [4, { text: "; b done", kind: "comment" }],
    ]);
    expect(recoloured(["/* one", ...lines.slice(3)], new Map([[2, 12]]))[0][1][0]).toEqual({ text: "two */", kind: "comment" });
    expect(recoloured(lines, new Map())).toEqual([]);
  });
});

describe("a label that starts with a dot", () => {
  it.each<[string, [string, TokenKind][]]>([
    ["        b.gt    .Lsearch_done", [["b.gt", "keyword"]]],
    ["        ldr     x0, =.LC0", [["ldr", "keyword"], ["x0", "register"]]],
    ["        b       .loop", [["b", "keyword"]]],
    ["        .word   .L3, .L4", [[".word", "keyword"]]],
  ])("is plain in an operand: %s", (line, expected) => {
    expect(coloured(line)).toEqual(expected);
  });

  it.each<[string, [string, TokenKind][]]>([
    [".L3:    nop", [[".L3:", "label"], ["nop", "keyword"]]],
    ["        .long   5", [[".long", "keyword"]]],
    ["here:   .LONG   5", [["here:", "label"], [".LONG", "keyword"]]],
    ["add_r   .req    x19", [[".req", "keyword"], ["x19", "register"]]],
    ["        .section .rodata", [[".section", "keyword"], [".rodata", "keyword"]]],
  ])("is told from a label's own line and a directive: %s", (line, expected) => {
    expect(coloured(line)).toEqual(expected);
  });
});

describe("a block comment", () => {
  it("ends at its close, and not at a slash of its own opening", () => {
    expect(coloured("mov /* add */ x0")).toEqual([["mov", "keyword"], ["/* add */", "comment"], ["x0", "register"]]);
    expect(tokenizeLine("nop /*/ add")).toEqual({
      tokens: [
        { text: "nop", kind: "keyword" },
        { text: " ", kind: "text" },
        { text: "/*/ add", kind: "comment" },
      ],
      commentIn: "nop",
    });
  });

  it("does not open inside a string or a line comment", () => {
    for (const line of ['.string "/*"', "// /*", "'/' * 2"]) {
      expect(tokenizeLine(line).commentIn, line).toBeUndefined();
    }
  });

  const LINES = ["nop /* one", "", "mov x0, 1", "two */ nop // three /*", "# four", "ret"];

  it("carries over the lines below, blank ones too, until it closes", () => {
    expect(tokenizeLines(LINES).map((tokens) => tokens.filter((t) => t.kind !== "text").map((t) => t.text))).toEqual([
      ["nop", "/* one"],
      [""],
      ["mov x0, 1"],
      ["two */", "nop", "// three /*"],
      ["# four"],
      ["ret"],
    ]);
  });

  it("goes on from the lines above when only the lower ones are asked for", () => {
    expect(tokenizeLines(LINES.slice(2), "nop")).toEqual(tokenizeLines(LINES).slice(2));
  });

  it("leaves the statement it is in as it was, so a # after it is a number and a dotted name a label", () => {
    const below = (lines: string[]) => tokenizeLines(lines)[1].filter((t) => t.kind !== "text").map((t) => t.text);
    expect(below(["mov w0, /* one", "two */ #5"])).toEqual(["two */", "#5"]);
    expect(below(["b /* one", "two */ .loop"])).toEqual(["two */"]);
    expect(below(["here: /* one", "two */ #5 is a note"])).toEqual(["two */", "#5 is a note"]);
  });
});

describe("KIND_CLASS", () => {
  it("names a --syntax-* custom property for every kind but plain text", () => {
    for (const kind of Object.keys(KIND_CLASS) as TokenKind[]) {
      if (kind === "text") {
        expect(KIND_CLASS[kind]).toBe("");
        continue;
      }
      expect(KIND_CLASS[kind]).toMatch(/var\(--syntax-/);
    }
  });
});
