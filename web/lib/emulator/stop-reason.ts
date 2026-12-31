import { at } from "@/lib/emulator/clobber-note";
import type { StepTarget } from "@/lib/emulator/emulator-state";
import { cardContext, returnCard, sayCard, type ProgramLines, type ReturnCard } from "@/lib/emulator/frame-cards";
import { callDepth, type FrameLayoutPayload } from "@/lib/emulator/frame-data";
import { formatSteps } from "@/lib/emulator/format-steps";
import type { RunResultPayload, StateSnapshot } from "@/lib/worker/protocol";

// Each goal as its pause names it: the control, or the gdb command.
const GOALS = { over: "step over", out: "step out", next: "gdb n", step: "gdb s", instruction: "gdb si N" } as const;

/** Why a goal run stopped; `problem` goes in the error line, as a bug in the
 *  program or a long run's pause does, and a bad return brings its `card`
 *  for the explainer. */
export interface StopWords {
  text: string;
  problem: boolean;
  card?: ReturnCard;
}

/**
 * Why a step over, step out, run to cursor, gdb n or gdb s stopped, in the
 * words the controls and the terminal show. The hub imports this on the first such
 * stop, so a page that never steps over never loads it. Null when there is
 * nothing to add: the error line already says why, or a step over moved one
 * instruction. A return that went to no caller or past its own caller is
 * said with the frames view's own card (frame-cards.ts).
 */
export function stopReason(
  target: StepTarget,
  result: RunResultPayload,
  snap: StateSnapshot,
  layout: FrameLayoutPayload | null,
  lines: ProgramLines,
): StopWords | null {
  const said = (text: string, problem = false): StopWords => ({ text, problem });
  const ctx = cardContext(snap.frames ?? null, layout, lines);
  const innermost = ctx?.snapshot.frames.at(-1);
  const name = innermost
    ? (ctx?.layout?.functions.find((f) => f.entry === innermost.entry)?.name ?? "this function")
    : "this function";
  const pc = BigInt(snap.pc);
  const place = lines.linePlace(Number(pc));
  const here = place ? at(place) : `0x${pc.toString(16)}${snap.externalCall ? ` in ${snap.externalCall.name}` : ""}`;

  if (result.cancelled || result.error) return null;
  if (result.bad_return && ctx) {
    const card = returnCard(ctx, BigInt(snap.registers[30] ?? 0));
    if (card) {
      sayCard(ctx, card);
      return { text: card.text, problem: true, card };
    }
  }
  if (snap.blocked) return said("waiting for input");
  if (snap.halted) {
    return said(snap.exitCode == null ? "the program stopped" : `the program exited with code ${snap.exitCode}`);
  }
  if (result.hit_breakpoint) return said(`stopped at the breakpoint on ${here}`);
  if (result.step_limit_reached) {
    const goal = typeof target === "number" ? "run to cursor" : GOALS[target];
    return said(
      `paused after ${formatSteps(result.steps_executed)}, before the ${goal} finished. ${goal} again to go on, ` +
        "or check for a loop whose exit condition never becomes true",
      true,
    );
  }
  if (!result.reached) return said(`paused at ${here}`);
  if (target === "out") return said(`returned to ${name} at ${here}`);
  // gdb's n, s and counts say where every stop is, gdb's own stop at main's
  // return included; a step over that moved one instruction says nothing.
  if ((target === "over" || typeof target === "number") && result.steps_executed < 2) return null;
  const returned = !place && snap.frames && callDepth(snap.frames) === 0;
  return said(returned ? "main has returned; the next n or s ends the program" : `reached ${here}`);
}
