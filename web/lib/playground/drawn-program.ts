/**
 * Everything that reads, words and draws a recorded run, as the one chunk that
 * a page loads with its first built program (page-run.ts).
 */

import type { AssembledProgram, EmulatorState } from "@/lib/emulator/emulator-state";
import { readRecording } from "@/lib/emulator/recording";
import { decodeFrameLayout } from "@/lib/emulator/stack-frames";
import { ProgramText, symbolNames } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";
import { readRun } from "@/lib/run-words/words";

export { ranAt, stepAt } from "@/lib/emulator/recording";
export { paintDrawing, paintTimeline } from "@/lib/run-drawing/canvas";
export { drawnRun } from "@/lib/run-drawing/drawn-run";
export { doneAt, marksOf, newest, penAt, placeOf, timelineOf, type DrawnRun } from "@/lib/run-drawing/positions";
export { listRoom, registerGroups } from "@/lib/run-words/registers";
export { stepWords } from "@/lib/run-words/words";

type Machine = Pick<EmulatorState, "resolveLabel" | "frameLayout" | "memoryRegions" | "lineLabel">;

/** The program's text with its names looked up: made once for each build. */
export async function readText(machine: Machine, { source }: AssembledProgram): Promise<ProgramText> {
  const { frameLayout, memoryRegions: regions, lineLabel } = machine;
  const found = await Promise.all(symbolNames(source).map(async (name) => [name, await machine.resolveLabel(name)] as const));
  return new ProgramText({
    source,
    symbols: new Map(found.filter((entry): entry is [string, number] => entry[1] !== null)),
    functions: (frameLayout && decodeFrameLayout(frameLayout)?.functions) ?? [],
    regions,
    lineLabel,
  });
}

export const readTrace = (text: ProgramText, numbers: Uint32Array): RunTrace => readRun(text, readRecording(numbers));
