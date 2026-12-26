import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import { sharedRegisters } from "@/lib/emulator/shared-registers";
import { decodeFrameLayout } from "@/lib/emulator/stack-frames";
import { readFrameLayout } from "@/lib/emulator/frame-data";

// Whether x19 is one variable of the whole program, asked of real machine
// code when a call to helper has come back with it changed.

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");
const emu = new Emulator();
afterAll(() => emu.free());

const lines = (code: string) => code.split("; ").map((line) => (/^\w+:/.test(line) ? line : `        ${line}`));
const fn = (name: string, code: string) => ["        .balign 4", `        .global ${name}`, `${name}:`, ...lines(code)];

interface Program {
  helper: string;
  /** main, up to the call: it sets x19, as a starter's placeholder does. */
  before?: string;
  /** main, from the call to its end. */
  after?: string;
  /** How main ends, the next function right behind it. */
  leave?: string;
  /** A function that called main, from there to its end. */
  outer?: string;
  /** Other functions, by name, laid out after main. */
  others?: Record<string, string>;
}

function shares({ helper, before = "mov x19, 5", after = "nop", leave = "ret", outer, others = {} }: Program): boolean {
  const source = [
    "        .text",
    ...fn("helper", `${helper}; ret`),
    ...fn("main", `stp x29, x30, [sp, -32]!; mov x29, sp; ${before}; bl helper; back: nop; ${after}; ldp x29, x30, [sp], 32; ${leave}`),
    ...(outer ? fn("outer", `stp x29, x30, [sp, -16]!; bl main; outer_back: nop; ${outer}; ldp x29, x30, [sp], 16; ret`) : []),
    ...Object.entries(others).flatMap(([name, code]) => fn(name, / br? \w+$/.test(code) ? code : `${code}; ret`)),
    "",
  ].join("\n");
  const loaded = emu.assemble_and_load(source) as { success: boolean; error?: string };
  expect(loaded.error).toBeUndefined();
  const layout = readFrameLayout(emu);
  const { functions } = (layout && decodeFrameLayout(layout)) ?? { functions: [] };
  const [start, end] = [functions[0].entry, functions[functions.length - 1].end];
  const wordAt = (pc: number) => (pc < start || pc >= end ? null : Buffer.from(emu.get_memory_range(pc, 4)).readInt32LE());
  const at = (label: string) => Number(emu.resolve_label(label));
  // The last return goes to the C runtime, outside the program.
  return sharedRegisters(functions, wordAt)(19, at("helper"), [at("back"), ...(outer ? [at("outer_back")] : []), 0]);
}

const SETS = "mov x19, x0; add x19, x19, 1";

describe("a register a helper leaves for the rest of the program", () => {
  it.each([
    ["main reads it", "mov x0, x19"],
    ["main compares it as a w register", "cmp w19, 3"],
    ["main stores it in a local", "str x19, [sp, 16]"],
    ["main reads it where a b goes", "b 1f; nop; 1: mov x0, x19"],
    ["main reads it on the taken side of a cbz", "cbz x0, 1f; b 2f; 1: mov x0, x19; 2: nop"],
    ["... of a tbz", "tbz x0, 3, 1f; b 2f; 1: mov x0, x19; 2: nop"],
    ["... of a b.cond", "b.eq 1f; b 2f; 1: mov x0, x19; 2: nop"],
    ["main reads it in a case a br picks", "adr x9, 1f; br x9; 1: mov x0, x19"],
    ["main reads it after a library call", "bl puts; mov x0, x19"],
    ["main has no use for it after this call, but has after another", "mov x19, 0; bl helper; mov x0, x19"],
  ])("is shared when %s", (_, after) => {
    expect(shares({ helper: SETS, after })).toBe(true);
  });

  it.each([
    ["main never reads it", "mov x0, 0"],
    ["main sets it first", "mov x19, 0; mov x0, x19"],
    ["only the function behind main's ret reads it", "nop", "ret"],
    ["only the function behind a br that ends main reads it", "nop", "br x30"],
  ])("is not when %s", (_, after, leave?: string) => {
    expect(shares({ helper: SETS, after, leave, others: { show: "mov x0, x19" } })).toBe(false);
  });

  it.each([
    ["a function main calls next reads it", { show: "mov x1, x19" }, "bl show", true],
    ["... or one that function calls, however they call each other", { show: "cbz x0, 1f; bl count; 1: nop", count: "add x0, x0, x19; bl show" }, "bl show", true],
    ["... or one main reaches through a register", { show: "mov x1, x19" }, "adr x9, show; blr x9", true],
    ["main reads it after a function that saves it and puts it back", { own: "str x19, [sp, -16]!; mov x19, 1; ldr x19, [sp], 16" }, "bl own; mov x0, x19", true],
    ["main reads it after a function that ends in a b to a library function", { say: "add x0, x0, 1; b puts" }, "bl say; mov x0, x19", true],
    ["... or that returns with a br", { say: "add x0, x0, 1; br x30" }, "bl say; mov x0, x19", true],
    ["a function that stores it in a local reads it", { show: "str x19, [sp, -16]!; ldr x1, [sp], 16" }, "bl show", true],
    ["a function a library call is given reads it", { by_x19: "add x0, x0, x19" }, "adr x3, by_x19; bl qsort", true],
    ["main reads what another function set since", { again: "mov x19, 1" }, "bl again; mov x0, x19", false],
    ["another function only saves it", { own: "str x19, [sp, -16]!; mov x19, 1; ldr x19, [sp], 16" }, "bl own", false],
    ["another function only keeps it in x9 meanwhile", { own: "mov x9, x19; mov x19, 1; mov x19, x9" }, "bl own", false],
    ["... and forgets to put it back", { own: "mov w15, w19; mov x19, 1" }, "bl own", false],
    ["main reads it after a function that kept it in x9", { own: "mov x9, x19; mov x19, 1; mov x19, x9" }, "bl own; mov x0, x19", true],
    ["another function adds to it in x9", { count: "mov x9, x19; add x9, x9, 1; mov x19, x9" }, "bl count", true],
    ["another function trades it for x20 through x9", { swap: "mov x9, x19; mov x19, x20; mov x20, x9" }, "bl swap", true],
    ["another function leaves it for main in x9", { take: "mov x9, x19; mov x19, 0" }, "bl take; mov x0, x9", true],
    ["... or for one further out", { take: "mov x9, x19; mov x19, 0", pass: "stp x29, x30, [sp, -16]!; bl take; ldp x29, x30, [sp], 16" }, "bl pass; mov x0, x9", true],
    ["... or for one that calls it both ways", { take: "mov x9, x19; mov x19, 0" }, "bl take; mov x9, 0; adr x10, take; blr x10; mov x0, x9", true],
    ["... or for one that called itself", { take: "mov x9, x19; mov x19, 0", down: "stp x29, x30, [sp, -16]!; cbz x0, 1f; mov x0, 0; bl down; mov x0, x9; b 2f; 1: bl take; 2: ldp x29, x30, [sp], 16" }, "bl down", true],
    ["another function hands it on in x9", { pass: "mov x9, x19; mov x19, 0; b show", show: "mov x0, x9" }, "bl pass", true],
    ["... by a cbz", { pass: "mov x9, x19; mov x19, 0; cbz x19, show", show: "mov x0, x9" }, "bl pass", true],
    ["... by a tbz", { pass: "mov x9, x19; mov x19, 0; tbz x19, 3, show", show: "mov x0, x9" }, "bl pass", true],
    ["... by running into it", { pass: "mov x9, x19; mov x19, 0; .global show; show: mov x0, x9" }, "bl pass", true],
    ["... through a register", { pass: "mov x9, x19; mov x19, 0; adr x10, show; br x10", show: "mov x0, x9" }, "bl pass", true],
    ["another function hands it on in x0", { pass: "mov x0, x19; mov x19, 0" }, "bl pass", true],
  ])("follows the calls main makes: %s", (_, others, after, expected) => {
    expect(shares({ helper: SETS, after, others })).toBe(expected);
  });
});

describe("a register a helper leaves for a function further out", () => {
  it.each([
    ["is shared when that function reads it", "nop", "mov x0, x19", true],
    ["is not when main sets it on the way", "mov x19, 0", "mov x0, x19", false],
    ["is not when that function sets it first", "nop", "mov x19, 0; mov x0, x19", false],
  ])("%s", (_, after, outer, expected) => {
    expect(shares({ helper: SETS, after, outer })).toBe(expected);
  });
});

describe("a register a helper is given", () => {
  it.each([
    ["adds to it", "add x19, x19, 1"],
    ["halves it", "lsr x19, x19, 1"],
    ["keeps its low byte", "uxtb w19, w19"],
    ["puts bits in it", "bfi x19, x0, 0, 4"],
    ["picks between it and another", "csel x19, x0, x19, gt"],
    ["tests a bit of it", "tbnz x19, 40, 1f; mov x19, 0; 1: nop"],
    ["stores it through a pointer", "str x19, [x9]; mov x19, 0"],
    ["moves it to a floating point register", "fmov d0, x19; mov x19, 0"],
    ["saves it, and reads it before it sets one", "str x19, [sp, -16]!; add x19, x19, 1; add sp, sp, 16"],
    ["reads it on one of two paths", "cbz x0, 1f; mov x19, 1; 1: add x0, x19, 1; mov x19, x0"],
  ])("is shared when it %s", (_, helper) => {
    expect(shares({ helper })).toBe(true);
  });

  it.each([
    ["shifts another into it", "lsl x19, x0, 1; add x0, x19, 1"],
    ["takes a condition in it", "cset x19, eq; add x0, x19, 1"],
    ["widens another into it", "sxtw x19, w0; add x0, x19, 1"],
    ["loads it as the second of a pair", "ldp x9, x19, [x0]; add x0, x19, 1"],
    ["saves it on the stack and sets it", "stp x19, x20, [sp, -16]!; mov x19, 7; add sp, sp, 16"],
    ["has its loop above the setup it jumps to", "b 2f; 1: add x19, x19, 1; cmp x19, 9; b.lt 1b; b 3f; 2: mov x19, 0; b 1b; 3: nop"],
  ])("is its own when it %s", (_, helper) => {
    expect(shares({ helper })).toBe(false);
  });

  it("is its own when only the function itself reads it after its own call: it lost its own value", () => {
    expect(shares({ helper: "stp x29, x30, [sp, -16]!; mov x19, x0; cbz x0, 1f; mov x0, 0; bl helper; add x0, x0, x19; 1: ldp x29, x30, [sp], 16" })).toBe(false);
  });

  it("is its own when no other function sets it: it only forgot to", () => {
    expect(shares({ helper: "add x19, x19, x0", before: "mov x20, 5" })).toBe(false);
  });
});
