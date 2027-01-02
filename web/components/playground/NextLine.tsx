"use client";

import { useSyncExternalStore } from "react";
import { DecodeStrip } from "@/components/panels/DecodeStrip";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";

/** How a finished program ended. main's number is said only where it is the one
 *  the shell gets: of a 256 that has a byte, 0. */
function endOf({ run, step }: PageRunView, exitCode: number | null, x0 = "0x0"): string {
  if (exitCode === null) return "It stopped without an exit code";
  const isAtEnd = run !== null && step === run.recording.total;
  const hasReturned = isAtEnd && run.instruction(run.count - 1)?.op === "ret" && BigInt.asIntN(32, BigInt(x0)) === BigInt(exitCode);
  return hasReturned ? `main returned ${exitCode}` : `It exited with code ${exitCode}`;
}

interface NextLineProps {
  run: PageRun;
  emu: Pick<
    EmulatorState,
    "currentLine" | "instructions" | "pc" | "externalCall" | "blocked" | "programLoaded" | "isHalted" | "exitCode" | "registers" | "lineLabel"
  >;
  /** The text the machine reads, all its files. */
  source: string;
  /** A program in the terminal goes through library calls all the time, and its
   *  input lands there, so words about a call would be wrong. */
  isInTerminal: boolean;
  /** The run ended on a mistake, which is told over this. */
  hasFailed: boolean;
  /** A short window: the line's meaning takes one line. */
  isShort: boolean;
}

/** The line the next step runs, or how the program ended. */
export function NextLine({ run, emu, source, isInTerminal, hasFailed, isShort }: NextLineProps) {
  const view = useSyncExternalStore(run.subscribe, run.read, run.read);
  const { externalCall, pc } = emu;
  return (
    <DecodeStrip
      source={source}
      currentLine={emu.currentLine}
      place={emu.lineLabel(externalCall?.callSitePc ?? pc)}
      encodingHex={emu.instructions.find(({ address }) => address === pc)?.hex ?? null}
      externalCall={externalCall && !isInTerminal ? { name: externalCall.name, waiting: emu.blocked } : null}
      sessionStarted={emu.programLoaded}
      compact={isShort}
      ended={emu.isHalted && !hasFailed ? endOf(view, emu.exitCode, emu.registers[0]) : null}
    />
  );
}
