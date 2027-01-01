/**
 * The finished run of a program a page opens with, for the server's HTML. The
 * site's own emulator runs it while the site is built, as it will in the
 * browser, so the picture is the run the reader's first touch brings.
 */

import fs from "node:fs";
import path from "node:path";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import { COUNT } from "@/lib/emulator/format-steps";
import { parseArgs } from "@/lib/playground/args";
import { drawnRun } from "@/lib/run-drawing/drawn-run";
import { marksOf } from "@/lib/run-drawing/positions";
import { drawingSvg, timelineSvg } from "@/lib/run-drawing/svg";
import { recordProgram } from "@/lib/run-words/record-program";
import * as wasm from "@/lib/wasm/aarch64_emulator";

/** What the registers and the console show at the end of the run. */
export type RunEnd = Pick<EmulatorState, "registers" | "sp" | "pc" | "nzcv" | "stdout" | "exitCode" | "blocked" | "isHalted">;

export interface RunPicture {
  drawing: string;
  timeline: string;
  /** The last value of each row that has one, for a sheet too narrow for the drawing. */
  values: Array<[row: number, label: string]>;
  steps: number;
  end: RunEnd;
}

let isReady = false;

/** Undefined where there is no end to draw: a run that goes on, or takes the terminal. */
export async function runPicture(source: string, { stdin = "", args = "" } = {}): Promise<RunPicture | undefined> {
  if (!isReady) {
    wasm.initSync({ module: fs.readFileSync(path.join(process.cwd(), "lib/wasm/aarch64_emulator_bg.wasm")) });
    isReady = true;
  }
  const run = await recordProgram(wasm, source, { input: stdin, isOpen: true, args: parseArgs(args), around: null });
  const { total, end } = run.recording;
  if (total === null) return undefined;
  const drawn = drawnRun(run);
  return {
    drawing: drawingSvg(drawn, source.split("\n").length),
    timeline: timelineSvg(drawn, end === "input" ? "waiting for input" : `end, step ${COUNT.format(total)}`),
    values: marksOf(drawn, 0, drawn.count - 1)
      .filter(({ next }) => next === null)
      .map(({ i, row }): [number, string] => [row, drawn.label(i)])
      .filter(([, label]) => label !== ""),
    steps: total,
    end: endOf(source, stdin, parseArgs(args)),
  };
}

function endOf(source: string, stdin: string, args: string[]): RunEnd {
  const machine = new wasm.Emulator();
  try {
    machine.assemble_and_load_with_args(source, args);
    if (stdin) machine.push_stdin(stdin);
    // A program that sleeps comes back at each of its sleeps.
    while ((machine.run_until_break(1_000_000) as { sleep_ms?: number }).sleep_ms != null && !machine.is_halted());
    const { gpr, sp, pc, nzcv } = machine.get_all_registers() as { gpr: string[]; sp: string; pc: string; nzcv: number };
    const code = machine.get_exit_code();
    return {
      registers: gpr,
      sp,
      pc: Number(BigInt(pc)),
      nzcv,
      stdout: machine.take_stdout(),
      exitCode: code === undefined ? null : Number(code),
      blocked: machine.is_blocked(),
      isHalted: machine.is_halted(),
    };
  } finally {
    machine.free();
  }
}
