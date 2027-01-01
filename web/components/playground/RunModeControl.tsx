"use client";

import { Segmented } from "@/components/ui/Segmented";
import type { LaunchMode } from "@/lib/playground/playground-handoff";

// The visible label stays the bare surface name; the accessible name spells
// out the sentence the control makes ("run in the terminal") and contains
// the visible word, so speech input still matches what is on screen.
const OPTIONS: { value: LaunchMode; label: string }[] = [
  { value: "console", label: "Console" },
  { value: "terminal", label: "Terminal" },
];

interface RunModeControlProps {
  mode: LaunchMode;
  onChange: (next: LaunchMode) => void;
  /** A foreground session owns the pane: flipping the mode under it would
   *  move the console's ownership badge mid-run. */
  disabled?: boolean;
}

/**
 * Shown only for examples that work both ways (`interactive` in the catalog).
 */
export function RunModeControl({ mode, onChange, disabled = false }: RunModeControlProps) {
  return (
    <div
      className="run-in flex shrink-0 items-center gap-2"
      title={disabled ? "a terminal session is running" : undefined}
    >
      <span className="hidden text-button font-medium whitespace-nowrap text-soft sm:inline">
        Run in
      </span>
      <Segmented
        label="run in"
        options={OPTIONS.map(({ value, label }) => ({ value, label, ariaLabel: `run in the ${value}`, disabled }))}
        value={mode}
        onChange={onChange}
        large
      />
    </div>
  );
}
