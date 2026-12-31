"use client";

export interface SegmentedProps<T extends string> {
  /** Accessible name of the group, e.g. "difficulty". */
  label: string;
  options: readonly { value: T; label: string; ariaLabel?: string; disabled?: boolean }[];
  value: T;
  onChange: (next: T) => void;
  /** Taller, for a row of filters on a page. */
  large?: boolean;
  className?: string;
}

/** A switch between a few choices that are all on screen: the pressed one is filled. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  large = false,
  className = "",
}: SegmentedProps<T>) {
  return (
    <div role="group" aria-label={label} className={`segmented ${large ? "segmented-large" : ""} ${className}`}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          aria-label={option.ariaLabel}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
