// A program run and recorded by the real machine, with what a page has of it,
// ready to be put into words.
import { createRequire } from "node:module";
import path from "node:path";
import { recordProgram } from "@/lib/run-words/record-program";
import type { RunTrace } from "@/lib/run-words/trace";
import { stepWords, type StepWords } from "@/lib/run-words/words";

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
export async function runOf(source: string, options: { input?: string; isOpen?: boolean; args?: string[]; around?: number } = {}): Promise<RecordedRun> {
  const run = await recordProgram(wasm, source, options);
  const said = Array.from({ length: run.count }, (_, i) => ({ line: run.line(i), ...stepWords(run, i) }));
  return { run, said, at: (line, past = 0) => said.filter((step) => step.line === line)[past]?.sentence };
}
