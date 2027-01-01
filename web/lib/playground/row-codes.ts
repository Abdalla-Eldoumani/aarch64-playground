import type { DecodedInstruction } from "@/lib/emulator/disassembly";
import type { ProgramLines } from "@/lib/emulator/frame-cards";

/** The address and machine code of each row of a program's file, "" where there is none. */
export function rowCodes(
  { name, body }: { name: string | null; body: string },
  instructions: DecodedInstruction[],
  programLines: ProgramLines,
): string[] {
  const rows = body.split("\n").map(() => "");
  for (const { address, hex } of instructions) {
    const at = programLines.linePlace(address);
    if (at && at.file === name && !rows[at.line - 1]) rows[at.line - 1] = `${address.toString(16)} ${hex.slice(2)}`;
  }
  return rows;
}
