// @vitest-environment node
import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import { combineSources, type SourceFile } from "@/lib/playground/file-map";

// The line combineSources writes before each file, read by the real assembler
// as the start of one: gcc assembles every file on its own.
const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");

const emu = new Emulator();
afterAll(() => emu.free());

const MAIN = ["        .text", "        .balign 4", "        .global main", "main:", "        ret"];
const assemble = (main: string[], second: string[]): string | null => {
  const extras: SourceFile[] = [{ name: "second.s", body: second.join("\n") }];
  const source = combineSources([...MAIN, ...main].join("\n"), extras);
  return (emu.assemble_and_load_with_args(source, []) as { error?: string | null }).error ?? null;
};

describe("files joined by combineSources", () => {
  it("ends a file at its .end and reads the next one", () => {
    expect(assemble(["        .end", "not read"], ["        .data", "n:      .word 7"])).toBeNull();
    expect(emu.resolve_label("n")).toBeDefined();
  });

  it("starts a file in .text, whatever section the one before it ended in", () => {
    expect(assemble(["        .bss", "buf:    .skip 8"], ["two:    ret"])).toBeNull();
    expect(emu.resolve_label("two")! - emu.resolve_label("main")!).toBe(4n);
  });

  it("starts a file's data where its own .balign can hold", () => {
    const rec = ["        .data", "        .byte 1", "        .balign 8", "rec:    .dword 2"];
    expect(assemble(["        .data", "tag:    .byte 1"], rec)).toBeNull();
    // 8 for the file's own start, and 8 more for its .balign.
    expect(emu.resolve_label("rec")! - emu.resolve_label("tag")!).toBe(16n);
  });
});
