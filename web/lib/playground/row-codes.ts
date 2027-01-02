import type { DecodedInstruction } from "@/lib/emulator/disassembly";

/** The address and machine code of each of a file's `count` rows, "" where there
 *  is none. `rowOf` is the row of a line of the program, 0 for another file's. */
export function rowCodes(count: number, instructions: DecodedInstruction[], rowOf = (line: number) => line): string[] {
  const rows = Array<string>(count).fill("");
  for (const { address, hex, line } of instructions) {
    const row = line && rowOf(line);
    if (row && row <= count) rows[row - 1] ||= `${address.toString(16)} ${hex.slice(2)}`;
  }
  return rows;
}
