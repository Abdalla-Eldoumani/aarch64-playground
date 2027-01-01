import { expect, it } from "vitest";
import type { DecodedInstruction } from "@/lib/emulator/disassembly";
import type { ProgramLines } from "@/lib/emulator/frame-cards";
import { rowCodes } from "@/lib/playground/row-codes";

const at = (address: number, hex: string) => ({ address, hex }) as DecodedInstruction;

it("puts the address and the word of a line's first instruction on its row, for the rows of that file", () => {
  const places = new Map([
    [0x400000, { file: null, line: 2 }],
    [0x400004, { file: null, line: 2 }],
    [0x400008, { file: "twice.s", line: 1 }],
  ]);
  const lines = { linePlace: (address: number) => places.get(address) ?? null } as unknown as ProgramLines;
  const all = [at(0x400000, "0xd2800069"), at(0x400004, "0xd503201f"), at(0x400008, "0xd65f03c0"), at(0x40000c, "0x00000000")];
  expect(rowCodes({ name: null, body: "main:\n  mov x9, 3\n// end" }, all, lines)).toEqual(["", "400000 d2800069", ""]);
  expect(rowCodes({ name: "twice.s", body: "ret" }, all, lines)).toEqual(["400008 d65f03c0"]);
});
