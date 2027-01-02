import { expect, it } from "vitest";
import { rowCodes } from "@/lib/playground/row-codes";

const at = (address: number, hex: string, line?: number) => ({ address, hex, text: "", line });

it("puts the address and the word of a line's first instruction on its row, for the rows of that file", () => {
  const all = [at(0x400000, "0xd2800069", 2), at(0x400004, "0xd503201f", 2), at(0x400008, "0xd65f03c0", 5), at(0x40000c, "0x00000000")];
  expect(rowCodes(3, all)).toEqual(["", "400000 d2800069", ""]);
  expect(rowCodes(1, all, (line) => Math.max(0, line - 4))).toEqual(["400008 d65f03c0"]);
});
