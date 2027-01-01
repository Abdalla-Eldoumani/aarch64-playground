"use client";

import type { ReactNode } from "react";

export interface SegmentedProps<T extends string> {
  /** Accessible name of the group, e.g. "difficulty". */
  label: string;
  options: readonly { value: T; label: ReactNode; ariaLabel?: string; title?: string; disabled?: boolean }[];
  value: T;
  onChange: (next: T) => void;
  /** Taller, for a row of filters on a page. */
  large?: boolean;
  /** The id of a longer explanation of the choice. */
  describedBy?: string;
  className?: string;
}

/** A switch between a few choices that are all on screen: the pressed one is filled. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  large = false,
  describedBy,
  className = "",
}: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} aria-describedby={describedBy} className={`segmented ${large ? "segmented-large" : ""} ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          aria-label={option.ariaLabel}
          title={option.title}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
