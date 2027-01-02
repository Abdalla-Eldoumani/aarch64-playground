/**
 * A whole run of a program on a machine of its own, where there is no page with
 * one: when the site is built, and in a test.
 */

import { parseLineMap } from "@/lib/emulator/line-map";
import { readRecording } from "@/lib/emulator/recording";
import { keepRun } from "@/lib/emulator/run-recorder";
import { decodeFrameLayout } from "@/lib/emulator/stack-frames";
import { ProgramText, symbolNames } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";
import { readRun } from "@/lib/run-words/words";

type Wasm = Pick<typeof import("@/lib/wasm/aarch64_emulator"), "Emulator" | "memoryMap">;

/** `around` is the machine's step in the middle of the recording, for a run
 *  longer than one; null is the end of it. More input may come while it `isOpen`. */
export async function recordProgram(
  wasm: Wasm,
  source: string,
  { input = "", isOpen = false, args = [] as string[], around = 0 as number | null } = {},
): Promise<RunTrace> {
  const machines: Array<InstanceType<Wasm["Emulator"]>> = [];
  const make = () => {
    const machine = new wasm.Emulator();
    machines.push(machine);
    return machine;
  };
  try {
    const machine = make();
    const runs = keepRun(machine, make);
    const loaded = machine.assemble_and_load_with_args(source, args) as { success: boolean; error?: string };
    if (!loaded.success) throw new Error(`does not build: ${loaded.error}`);
    if (input) machine.push_stdin(input);
    if (!isOpen) machine.close_stdin();
    const record = async (at: number) => {
      const numbers = await runs.record(at);
      if (typeof numbers === "string") throw new Error(`nothing was recorded: ${numbers}`);
      return readRecording(numbers);
    };
    let recording = await record(around ?? 0);
    if (around === null && recording.seenRan > recording.rans[recording.count - 1]) recording = await record(recording.seenRan);
    const symbols = new Map<string, number>();
    for (const name of symbolNames(source)) {
      const at = machine.resolve_label(name);
      if (at !== undefined) symbols.set(name, Number(at));
    }
    const { addrToLine } = parseLineMap([...machine.get_line_map()]);
    const text = new ProgramText({
      source,
      symbols,
      functions: decodeFrameLayout({ numbers: [...machine.frame_layout()], names: machine.frame_names() })?.functions ?? [],
      regions: wasm.memoryMap(),
      lineLabel: (at) => (addrToLine.has(at) ? `line ${addrToLine.get(at)}` : null),
    });
    return readRun(text, recording);
  } finally {
    for (const machine of machines) machine.free();
  }
}
