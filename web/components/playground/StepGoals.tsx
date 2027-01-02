"use client";

import { CURSOR, OUT, OVER, RunSign } from "@/components/playground/RunSign";
import type { StepGoal } from "@/lib/emulator/emulator-state";

const GOALS: [StepGoal, string, string][] = [
  ["over", "Step over", OVER],
  ["out", "Step out", OUT],
  ["cursor", "Run to cursor", CURSOR],
];

/** A frame's step over, step out and run to cursor, in its run row. */
export function StepGoals({ onRunUntil, disabled }: { onRunUntil: (goal: StepGoal) => void; disabled: boolean }) {
  return GOALS.map(([goal, words, sign]) => (
    <button key={goal} type="button" onClick={() => onRunUntil(goal)} disabled={disabled} aria-label={words.toLowerCase()} className="btn">
      <RunSign path={sign} />
      {words}
    </button>
  ));
}
