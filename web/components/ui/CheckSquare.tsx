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
        <rect x="1" y="3.5" width="17" height="17" rx="3" strokeWidth={1.6} />
        <path d={pass ? "M5 12.5l4 4.5L19 2" : "M1.5 19 18.5 5"} strokeWidth={2.4} />
      </svg>
      <span className="sr-only">{pass ? "passed" : "failed"}</span>
    </span>
  );
}
