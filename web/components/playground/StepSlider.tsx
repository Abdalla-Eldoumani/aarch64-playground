"use client";

import { memo, useLayoutEffect, useRef } from "react";
import { acrossOf, Timeline, type Picture } from "@/components/playground/RunDrawing";
import type { DrawnRun } from "@/lib/run-drawing/positions";

interface StepSliderProps extends Picture {
  /** Where the step is, for the eye and for a screen reader. */
  tag: string;
  value: string;
  drawn: DrawnRun;
  width: number;
  onGoTo: (step: number) => void;
}

/**
 * The timeline of a run and the tag with the step shown. A range input carries
 * the keys and the words for a screen reader. The strip over it takes the
 * pointer, since a run that fits has each step where the drawing under it does.
 */
export const StepSlider = memo(function StepSlider({ tag, value, width, onGoTo, ...picture }: StepSliderProps) {
  const { lib, drawn, done } = picture;
  const input = useRef<HTMLInputElement>(null);
  const label = useRef<HTMLSpanElement>(null);
  const line = lib?.timelineOf(drawn, width);
  const at = line ? line.x(Math.max(0, done - 1)) : 0;
  // The tag stands over its step, and stays on the sheet at either end.
  useLayoutEffect(() => {
    const element = label.current;
    if (!element) return;
    const half = element.offsetWidth / 2;
    element.style.left = `${Math.max(half, Math.min(width - half, at))}px`;
  }, [at, width, tag]);
  if (!line) return null;
  const across = acrossOf((x) => onGoTo(line.doneAt(x)));
  return (
    <>
      <Timeline {...picture} width={width} />
      <input
        ref={input}
        type="range"
        min={0}
        max={drawn.total}
        value={done}
        onChange={(event) => onGoTo(Number(event.target.value))}
        aria-label="replay step slider"
        aria-valuetext={value}
        className="listing-range focus-visible:-outline-offset-2"
      />
      <span ref={label} className="listing-tag" aria-hidden="true">
        {tag}
      </span>
      <div
        className="listing-grip"
        {...across}
        onPointerDown={(event) => {
          input.current?.focus({ preventScroll: true });
          across.onPointerDown(event);
        }}
      />
    </>
  );
});
