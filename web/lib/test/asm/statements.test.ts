import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { tokenizeLine, tokenizeLines, type Token } from "@/lib/asm/highlight-arm64";
import { readsAsStatement } from "@/lib/asm/statements";

describe("readsAsStatement", () => {
  it.each([
    "mov w0, 7", "ret", "nop", "b done", "bl printf", "b.eq done", "beq done", "B DONE", "add x0, x0, x1, lsl 3",
    "ldr x0, [x1, x2, lsl 3]", "stp x29, x30, [sp, -16]!", "ld1 {v0.4s, v1.4s}, [x0]", "mov w0, ' '", "cmp w0, 'a",
    "done:", "1: nop", "a: b: mov w0, 7", ".balign 4", '.string "the count, is it?"', ".global main", "count = 0",
    "i .req x19", "total = x1 + 1", ".set size, 8", "x9a = 1", "sp1:", "/* seven */ mov w0, 7", ".end of loop", "done: # the end",
  ])("takes %j for a statement", (text) => {
    expect(readsAsStatement(text)).toBe(true);
  });

  it.each([
    "", "  ", "the count", "count == 0", "x0 = x1 + 1", "lo = 0", "x9:", "here: LR: nop", "v0.4s = 5",
    ".set w19, 5", ".lcomm sp, 8", "fp .req x29", "add the two", "add one to the count", "add x0, x0, 1 to the count", "ret to caller",
    "b to the loop", "mov", "mov w0", "x0 = x1 plus one", "x0 is the count", "if (a == b)", "i++", "* * *", "-----",
    "note: this is it", "adds one", "loop until done", "branch, link", "a, b, c", "= the sum", "42",
  ])("takes %j for a note", (text) => {
    expect(readsAsStatement(text)).toBe(false);
  });

  // The programs the assembler is held to, each with what the course tools
  // make of it (emulator/tests/statements.rs says how to read them).
  it("draws no text that runs as a comment, but for a line m4 changes", () => {
    const { Emulator } = createRequire(import.meta.url)(
      path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
    ) as typeof import("@/lib/wasm-node/aarch64_emulator");
    const emu = new Emulator();
    const table = readFileSync(path.join(process.cwd(), "../emulator/tests/statements.txt"), "utf8");
    const comment = (tokens: Token[]) => tokens.filter(({ kind }) => kind === "comment").map(({ text }) => text).join("");
    const hidden: string[] = [];
    let asked = 0;
    for (const program of table.replace(/\r\n/g, "\n").split("\n\n")) {
      const under = (mark: string) => program.split("\n").filter((l) => l.startsWith(mark)).map((l) => l.slice(2));
      const lines = [...under("m "), ".data", ...under("d "), ".text", ".global main", "main:", ...under("| "), "ret", "helper: ret"];
      const { semicolons: rows = [] } = emu.assemble_and_load(lines.join("\n")) as { semicolons?: number[] };
      const guesses = tokenizeLines(lines).map(comment);
      for (let i = 0; i < rows.length; i += 3) {
        const [line, column, runs] = rows.slice(i, i + 3);
        // A line's comment has a row of its own, behind the one of what runs.
        if (column === 0 || (runs && rows[i + 3] === line)) continue;
        asked++;
        const inside = tokenizeLines(lines.slice(0, line - 1)).at(-1)?.at(-1)?.text.startsWith("/*") ? "" : undefined;
        const told = comment(tokenizeLine(lines[line - 1], inside, runs ? Infinity : column).tokens);
        if (guesses[line - 1].length > told.length) hidden.push(guesses[line - 1]);
      }
    }
    emu.free();
    expect(asked).toBeGreaterThan(200);
    // A macro's name, m4's own words, and its quotes.
    expect(hidden).toEqual(["; seven", "; seti(7)", "; dnl a note", "; later", "; `mov w0, 7'", "; add one"]);
  });
});

