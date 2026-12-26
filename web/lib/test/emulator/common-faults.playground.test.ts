import { createRequire } from "node:module";
import path from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEmulator } from "@/lib/emulator/use-emulator";

// What a student reads when a program builds and then goes wrong, on the hub
// over the real node build. The mistakes a build refuses are the crate's
// (emulator/tests/common-mistakes.txt).
const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
type Machine = InstanceType<typeof wasm.Emulator>;
const machines: Machine[] = [];

vi.mock("@/lib/emulator/emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/emulator")>();
  return {
    ...real,
    loadEmulator: async () => {
      const emu = new wasm.Emulator();
      machines.push(emu);
      return new real.EmulatorInstance(emu);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
  };
});

beforeEach(() => window.localStorage.setItem("aarch64-playground:backend", "main"));

afterEach(() => {
  cleanup();
  for (const emu of machines.splice(0)) emu.free();
});

/** `body` is lines 4 on of a main that saves fp and lr on line 3; `data` comes last. */
const main = (body: string, data = "") => `        .global main
        .text
main:   stp     x29, x30, [sp, -16]!
${body}
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
${data}`;

/** The mistake, the program with it, and what the error opens with and must hold. */
const FAULTS: [string, string, string, ...string[]][] = [
  [
    "an ldr without its =",
    main("        ldr     x9, total\n        ldr     w0, [x9]", "        .data\n        .balign 8\ntotal:  .dword  1234567"),
    "line 5: memory fault: the program tried to read 0x000000000012d687, ",
    "`ldr xN, label` lost its `=`",
  ],
  [
    "a small number used as an address",
    main("        mov     x9, 5\n        ldr     w0, [x9]"),
    "line 5: stopped: tried to read from address 0x5",
  ],
  [
    "printf without its string in x0",
    main("        mov     x0, 0\n        bl      printf"),
    "line 5: ",
    "printf",
  ],
  [
    "a store into .rodata",
    main("        ldr     x9, =limit\n        str     w0, [x9]", "        .section .rodata\nlimit:  .word   10"),
    "line 5: ",
    ".rodata",
    ".data",
  ],
  [
    "sp moved by 8",
    main("        sub     sp, sp, 8\n        str     x0, [sp]\n        add     sp, sp, 8"),
    "line 5: ",
    "not a multiple of 16",
  ],
  [
    "a loop past the end of its array",
    main("        ldr     x9, =nums\nloop:   ldr     w10, [x9], 4\n        b       loop", "        .data\nnums:   .word   1, 2, 3"),
    "line 5: memory fault: the program tried to read 0x",
    "past the end of the program's data",
    "check its count",
  ],
  [
    "an index below 0",
    main("        ldr     x9, =nums\n        ldr     w10, [x9, -4]", "        .data\nnums:   .word   1, 2, 3"),
    "line 5: memory fault: the program tried to read 0x",
    "before the start of the program's data",
    "check the first index the loop uses",
  ],
  [
    "a library call on a large local array nothing has filled",
    main("        sub     sp, sp, 32, lsl 12\n        mov     x0, sp\n        bl      puts"),
    "line 6: memory fault: the program tried to read 0x",
    "a part of the stack nothing has been written to",
    "Fill the local array",
  ],
  [
    "a missing ret",
    "        .global main\n        .text\nmain:   mov     w0, 0\n",
    "line 3: ",
    "ran past the last instruction",
  ],
  [
    "a loop that never ends",
    main("loop:   b       loop"),
    "line 4: ",
    "ceiling",
  ],
  [
    "a ret to a return address that was overwritten",
    "        .global main\n        .text\nmain:   mov     x30, 0\n        ret\n",
    "line 4: ",
    "0x0",
  ],
];

describe("a common mistake that only a run shows", () => {
  it.each(FAULTS)("names the line and the cause of %s", async (_, source, opening, ...held) => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await act(async () => {
      await expect(view.result.current.assemble(source)).resolves.toBe(true);
    });
    await act(async () => {
      await view.result.current.run();
    });
    await waitFor(() => expect(view.result.current.error).not.toBeNull());
    // An endless loop pauses at every million steps, until the ceiling.
    while (/^paused after/.test(view.result.current.error ?? "")) await act(async () => void (await view.result.current.run()));
    const { error } = view.result.current;
    expect(error?.slice(0, opening.length)).toBe(opening);
    for (const words of held) expect(error).toContain(words);
    // The signal is the last thing said, and only once.
    expect(error?.replace(/\n(Segmentation fault|Bus error)$/, "")).not.toMatch(/Segmentation fault|Bus error/);
  }, 60_000);
});
