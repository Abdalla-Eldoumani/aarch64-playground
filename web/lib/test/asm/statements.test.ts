import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { tokenizeLines } from "@/lib/asm/highlight-arm64";
import { commentStarts, readsAsStatement } from "@/lib/asm/statements";

describe("readsAsStatement", () => {
  it.each([
    "mov w0, 7", "ret", "nop", "b done", "bl printf", "b.eq done", "beq done", "B DONE", "add x0, x0, x1, lsl 3",
    "ldr x0, [x1, x2, lsl 3]", "stp x29, x30, [sp, -16]!", "ld1 {v0.4s, v1.4s}, [x0]", "mov w0, ' '", "cmp w0, 'a",
    "done:", "1: nop", "a: b: mov w0, 7", ".balign 4", '.string "the count, is it?"', ".global main", "count = 0",
    "count == 0", "i .req x19", "x0 = x1 + 1", "/* seven */ mov w0, 7", ".end of loop", "done: # the end",
  ])("takes %j for a statement", (text) => {
    expect(readsAsStatement(text)).toBe(true);
  });

  it.each([
    "", "  ", "the count", "add the two", "add one to the count", "add x0, x0, 1 to the count", "ret to caller",
    "b to the loop", "mov", "mov w0", "x0 = x1 plus one", "x0 is the count", "if (a == b)", "i++", "* * *", "-----",
    "note: this is it", "adds one", "loop until done", "branch, link", "a, b, c", "= the sum", "42",
  ])("takes %j for a note", (text) => {
    expect(readsAsStatement(text)).toBe(false);
  });

  // The programs the assembler is held to, each with what the course tools
  // make of it (emulator/tests/semicolons.rs says how to read them).
  it("draws no text that runs as a comment, but for a line m4 changes", () => {
    const { Emulator } = createRequire(import.meta.url)(
      path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
    ) as typeof import("@/lib/wasm-node/aarch64_emulator");
    const emu = new Emulator();
    const table = readFileSync(path.join(process.cwd(), "../emulator/tests/semicolons.txt"), "utf8");
    const comments = (lines: string[], starts?: ReadonlyMap<number, number>) =>
      tokenizeLines(lines, undefined, starts).map((tokens) => tokens.filter(({ kind }) => kind === "comment").map(({ text }) => text).join(""));
    const hidden: string[] = [];
    let asked = 0;
    for (const program of table.replace(/\r\n/g, "\n").split("\n\n")) {
      const under = (mark: string) => program.split("\n").filter((l) => l.startsWith(mark)).map((l) => l.slice(2));
      const lines = [...under("m "), ".data", ...under("d "), ".text", ".global main", "main:", ...under("| "), "ret", "helper: ret"];
      const starts = commentStarts(emu.lint_source(lines.join("\n")) as object[], lines);
      asked += starts.size;
      const [told, guessed] = [comments(lines, starts), comments(lines)];
      hidden.push(...guessed.filter((comment, i) => comment.length > told[i].length));
    }
    emu.free();
    expect(asked).toBeGreaterThan(200);
    // A macro's name, m4's own words, and its quotes.
    expect(hidden).toEqual(["; seven", "; seti(7)", "; dnl a note", "; later", "; `mov w0, 7'", "; add one"]);
  });
});

describe("commentStarts", () => {
  const LINES = ["nop ; mov x0, 1 ; the count", "nop ; ret", "nop ; twice(w0) // a macro with a `;` in it"];

  it("gives a line's comment the column of its `;`, and Infinity to one with none", () => {
    const rows = [
      { line: 1, column: 5, runs: true },
      { line: 1, column: 17, runs: false },
      { line: 2, column: 5, runs: true },
      { line: 3, column: 0, runs: false },
      { line: 1, message: "a warning of the lint" },
    ];
    expect([...commentStarts(rows, LINES)]).toEqual([
      [1, 17],
      [2, Infinity],
    ]);
  });

  it("leaves out a row whose line has changed since", () => {
    expect(commentStarts([{ line: 2, column: 5, runs: false }], ["", ...LINES]).get(2)).toBe(5);
    expect(commentStarts([{ line: 1, column: 5, runs: false }, { line: 9, column: 5, runs: true }], ["", ...LINES]).size).toBe(0);
  });
});
