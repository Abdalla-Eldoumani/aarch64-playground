/**
 * The finished run of a program a page opens with, for the server's HTML. The
 * site's own emulator runs it while the site is built, as it will in the
 * browser, so the picture is the run the reader's first touch brings.
 */

import fs from "node:fs";
import path from "node:path";
import { callCard, type CallCard } from "@/lib/emulator/call-cards";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import { COUNT } from "@/lib/emulator/format-steps";
import { frameBoxes } from "@/lib/emulator/frame-boxes";
import { parseLineMap } from "@/lib/emulator/line-map";
import { ranAt } from "@/lib/emulator/recording";
import { parseArgs } from "@/lib/playground/args";
import { drawnRun } from "@/lib/run-drawing/drawn-run";
import { marksOf } from "@/lib/run-drawing/positions";
import { drawingSvg, noteHtml, timelineSvg, type Note } from "@/lib/run-drawing/svg";
import { recordProgram } from "@/lib/run-words/record-program";
import { stepWords } from "@/lib/run-words/words";
import type { RunTrace } from "@/lib/run-words/trace";
import * as wasm from "@/lib/wasm/aarch64_emulator";

/** What the registers and the console show at the end of the run. */
type RunEnd = Pick<EmulatorState, "registers" | "sp" | "pc" | "nzcv" | "stdout" | "exitCode" | "blocked" | "isHalted">;

export interface RunPicture {
  drawing: string;
  /** What is written over it, for where the same run stands at its end again. */
  note?: string;
  timeline: string;
  /** The last value of each row that has one, for a sheet too narrow for the drawing. */
  values: Array<[row: number, label: string]>;
  steps: number;
  /** What its last step did. */
  sentence: string;
  end: RunEnd;
  /** What the last printf did, null where the run's last words came another way. */
  lastCall: CallCard | null;
}

let isReady = false;

/** Undefined where there is no end to draw: a run that goes on, or takes the terminal. */
export async function runPicture(
  source: string,
  { stdin = "", args = "", note: written }: { stdin?: string; args?: string; note?: Note } = {},
): Promise<RunPicture | undefined> {
  if (!isReady) {
    wasm.initSync({ module: fs.readFileSync(path.join(process.cwd(), "lib/wasm/aarch64_emulator_bg.wasm")) });
    isReady = true;
  }
  const run = await recordProgram(wasm, source, { input: stdin, isOpen: true, args: parseArgs(args), around: null });
  const { total, end } = run.recording;
  if (total === null) return undefined;
  const drawn = drawnRun(run);
  const note = written && noteHtml(drawn, written);
  return {
    drawing: drawingSvg(drawn, source.split("\n").length) + (note ?? ""),
    note,
    timeline: timelineSvg(drawn, end === "input" ? "waiting for input" : `end, step ${COUNT.format(total)}`),
    values: marksOf(drawn, 0, drawn.count - 1)
      .filter(({ next }) => next === null)
      .map(({ i, row }): [number, string] => [row, drawn.label(i)])
      .filter(([, label]) => label !== ""),
    steps: total,
    sentence: `Line ${run.line(drawn.count - 1)}: ${stepWords(run, drawn.count - 1).sentence}`,
    ...endOf(run, source, stdin, parseArgs(args)),
  };
}

function endOf({ recording }: RunTrace, source: string, stdin: string, args: string[]): Pick<RunPicture, "end" | "lastCall"> {
  const machine = new wasm.Emulator();
  try {
    machine.assemble_and_load_with_args(source, args);
    if (stdin) machine.push_stdin(stdin);
    const registers = () => {
      const { gpr, sp, pc, nzcv } = machine.get_all_registers() as { gpr: string[]; sp: string; pc: string; nzcv: number };
      return { registers: gpr, sp, pc: Number(BigInt(pc)), nzcv };
    };
    // A program that sleeps comes back at each of its sleeps.
    const runTo = (ran: number) => {
      while ((machine.run_until_break(ran - machine.steps_taken()) as { sleep_ms?: number }).sleep_ms != null && !machine.is_halted());
    };
    const { first, count, ends } = recording;
    let printed = count - 1;
    while (printed > 0 && ends.texts[printed] === ends.texts[printed - 1]) printed--;
    runTo(ranAt(recording, first + printed + 1) ?? 0);
    const then = registers();
    const layout = { numbers: [...machine.frame_layout()], names: machine.frame_names() };
    const { addrToLine } = parseLineMap([...machine.get_line_map()]);
    const lastCall = callCard([...machine.last_call()], {
      stack: frameBoxes([...machine.frames()], layout, then.registers, then.sp, then.pc),
      regions: wasm.memoryMap(),
      lineLabel: (at) => (addrToLine.has(at) ? `line ${addrToLine.get(at)}` : null),
    });
    // One more, for a run that ends asking for input.
    runTo(recording.seenRan + 1);
    const code = machine.get_exit_code();
    return {
      lastCall,
      end: {
        ...registers(),
        stdout: machine.take_stdout(),
        exitCode: code === undefined ? null : Number(code),
        blocked: machine.is_blocked(),
        isHalted: machine.is_halted(),
      },
    };
  } finally {
    machine.free();
  }
}
