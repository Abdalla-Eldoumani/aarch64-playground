"use client";

/**
 * The feedback the quiz, blanks, and prediction blocks share. A wrong attempt
 * sees only the hint, never the explanation, so it cannot read its way to the
 * answer.
 */

import type { JSX } from "react";

export function FeedbackAlert({
  isCorrect,
  explanation,
  hint,
}: {
  /** Whether the student's submission passed the block's check. */
  isCorrect: boolean;
  /** Rendered only after a correct attempt. */
  explanation: string;
  /** Optional guidance rendered on a failed attempt. */
  hint?: string;
}): JSX.Element {
  return (
    <div role="status" className="note w-full">
      <b className={isCorrect ? "text-pen" : "text-pencil"}>{isCorrect ? "Correct" : "Hint"}</b>
      <p>
        {isCorrect ? explanation : (hint ?? "That is not it. Re-read the question and check each option against what the instruction actually does.")}
      </p>
    </div>
  );
}
