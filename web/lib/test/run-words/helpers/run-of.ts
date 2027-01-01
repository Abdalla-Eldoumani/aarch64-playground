// A program run and recorded by the real machine, with what a page has of it,
// ready to be put into words.
import { createRequire } from "node:module";
import path from "node:path";
import { parseLineMap } from "@/lib/emulator/line-map";
import { readRecording } from "@/lib/emulator/recording";
import { keepRun } from "@/lib/emulator/run-recorder";
import { decodeFrameLayout } from "@/lib/emulator/stack-frames";
import { ProgramText, symbolNames } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";
import { readRun, stepWords, type StepWords } from "@/lib/run-words/words";
import { made } from "@/lib/test/emulator/made";

const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);

export interface Said extends StepWords {
  line: number;
}

export interface RecordedRun {
  run: RunTrace;
  /** The words of every step, in order. */
  said: Said[];
  /** The sentence of the first step on a line, or of the one after `past` earlier ones there. */
  at: (line: number, past?: number) => string;
}

/** `around` is the machine's step in the middle of the recording, for a run longer than one. More input may
 *  come while it `isOpen`. */
export async function runOf(source: string, { input = "", isOpen = false, args = [] as string[], around = 0 } = {}): Promise<RecordedRun> {
  const machines: Array<InstanceType<typeof wasm.Emulator>> = [];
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
    const recording = readRecording(made(await runs.record(around)));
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
    const run = readRun(text, recording);
    const said = Array.from({ length: run.count }, (_, i) => ({ line: run.line(i), ...stepWords(run, i) }));
    return { run, said, at: (line, past = 0) => said.filter((step) => step.line === line)[past]?.sentence };
  } finally {
    for (const machine of machines) machine.free();
  }
}
