"use client";

import type { CSSProperties } from "react";

export interface ZoomControlProps {
  scale: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onReset: () => void;
  className?: string;
  style?: CSSProperties;
}

/**
 * Zoom control: less, the percentage (click to reset), more. The buttons are
 * 24px to fit a panel header and grow to 44px on a touch screen.
 */
const BUTTON = "touch-target flex h-6 items-center justify-center rounded-[4px] px-[5px] text-soft hover:bg-hover hover:text-ink active:translate-y-px";

/** One stroke for less, two for more. */
function Sign({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 10 10" className="h-2.5 w-2.5 stroke-current" strokeWidth={1.6} aria-hidden="true" focusable={false}>
      <path d={d} />
    </svg>
  );
}

export function ZoomControl({
  scale,
  onZoomIn,
  onZoomOut,
  onReset,
  className = "",
  style,
}: ZoomControlProps) {
  const pct = Math.round(scale * 100);
  return (
    <div
      className={`flex items-center gap-0.5 ${className}`}
      role="group"
      aria-label="zoom"
      style={style}
    >
      <button
        type="button"
        onClick={onZoomOut}
        aria-label="zoom out"
        className={BUTTON}
      >
        <Sign d="M1 5h8" />
      </button>
      <button
        type="button"
        onClick={onReset}
        aria-label={`reset zoom (currently ${pct} percent)`}
        className={`${BUTTON} min-w-[2.5rem] px-1 text-value tabular-nums`}
      >
        {pct}%
      </button>
      <button
        type="button"
        onClick={onZoomIn}
        aria-label="zoom in"
        className={BUTTON}
      >
        <Sign d="M1 5h8M5 1v8" />
      </button>
    </div>
  );
}
