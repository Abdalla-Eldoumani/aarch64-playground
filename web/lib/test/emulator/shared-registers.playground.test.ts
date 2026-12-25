import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import { EmulatorInstance } from "@/lib/emulator/emulator";
import { registerExcuses } from "@/lib/emulator/shared-registers";
import { decodeFrameLayout } from "@/lib/emulator/stack-frames";

// Which functions read the x19 they find, asked of real machine code: main
// keeps a value in x19 and calls helper, whose body each case gives.

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");

const emu = new Emulator();
const machine = new EmulatorInstance(emu);
afterAll(() => emu.free());

const MAIN_USES_X19 = "mov     x19, 5";

/** The excuse for helper's change to x19 under main, undefined when it counts. */
function excuse(body: string[], mainLine = MAIN_USES_X19): string | undefined {
  const source = [
    "        .text",
    "        .balign 4",
    "        .global helper",
    "helper:",
    ...body,
    "        ret",
    "        .balign 4",
    "        .global main",
    "main:",
    "        stp     x29, x30, [sp, -16]!",
    "        mov     x29, sp",
    `        ${mainLine}`,
    "        bl      helper",
    "        ldp     x29, x30, [sp], 16",
    "        ret",
    "",
  ].join("\n");
  const loaded = machine.assembleAndLoadWithArgs(source, []);
  expect(loaded.error ?? null).toBeNull();
  const payload = machine.frameLayout();
  const { functions } = (payload && decodeFrameLayout(payload)) ?? { functions: [] };
  const main = functions.find((fn) => fn.name === "main");
  expect(functions.map((fn) => fn.name)).toEqual(["helper", "main"]);
  const end = functions[1].end;
  const wordAt = (pc: number) => {
    if (pc < functions[0].entry || pc >= end) return null;
    const bytes = machine.getMemoryRange(pc, 4);
    return new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true);
  };
  return registerExcuses(functions, wordAt)(19, [main?.entry ?? 0]);
}

describe("a register the whole program shares", () => {
  it.each([
    ["adds to the value", ["        add     x19, x19, 1"]],
    ["compares it in w form", ["        cmp     w19, 3", "        mov     x19, 0"]],
    ["tests it with cbz", ["        cbz     x19, 1f", "        mov     x19, 0", "1:"]],
    ["tests one bit of it", ["        tbnz    x19, 40, 1f", "        mov     x19, 0", "1:"]],
    ["stores it through a pointer", ["        str     x19, [x9]", "        mov     x19, 0"]],
    ["loads through it", ["        ldr     x19, [x19, 8]"]],
    ["saves it, then reads it before it sets one", ["        str     x19, [sp, -16]!", "        add     x19, x19, 1", "        ldr     x19, [sp], 16"]],
    ["reads it on one of two paths", ["        cbz     x0, 1f", "        mov     x19, 1", "1:      add     x0, x19, 1"]],
  ])("is one some function reads as it finds it: helper %s", (_, body) => {
    expect(excuse(body)).toBe("helper reads the value it finds in x19, so the whole program uses x19 as one shared variable");
  });

  it.each([
    ["sets it first", ["        mov     x19, x0", "        add     x0, x19, x19"]],
    ["saves it on the stack and sets it", ["        stp     x19, x20, [sp, -16]!", "        mov     x19, 7", "        add     sp, sp, 16"]],
    ["loads it as the second of a pair", ["        ldp     x9, x19, [x0]", "        add     x0, x19, 1"]],
    ["has its loop above the setup it jumps to", ["        b       2f", "1:      add     x19, x19, 1", "        cmp     x19, 9", "        b.lt    1b", "        b       3f", "2:      mov     x19, 0", "        b       1b", "3:"]],
  ])("is not one a function starts afresh: helper %s", (_, body) => {
    expect(excuse(body)).toBeUndefined();
  });

  it("is not one that a single function uses, and its change is excused only when main keeps nothing in x19 to x28", () => {
    const forgotToSet = ["        add     x19, x19, x0"];
    expect(excuse(forgotToSet, "mov     x20, 5")).toBeUndefined();
    expect(excuse(forgotToSet, "mov     x9, 5")).toBe("no function waiting for the call uses x19 to x28, so none of them loses a value");
  });
});
