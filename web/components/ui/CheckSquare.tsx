import type { JSX } from "react";

/** The pass or fail mark: a box with a tick in pen or a stroke in pencil, and a word for a screen reader. */
export function CheckSquare({ pass }: { pass: boolean }): JSX.Element {
  return (
    <span className="inline-flex shrink-0">
      <svg
        viewBox="0 0 22 22"
        className={`h-[22px] w-[22px] fill-none ${pass ? "stroke-pen" : "stroke-pencil"}`}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable={false}
      >
        <rect x="0.5" y="4.5" width="16" height="16" rx="3.5" strokeWidth={1} />
        <path d={pass ? "M4.5 13l3.5 4L17.5 2.5" : "M1 20 17.5 5.5"} strokeWidth={2} />
      </svg>
      <span className="sr-only">{pass ? "passed" : "failed"}</span>
    </span>
  );
}
