"use client";

import { Segmented } from "@/components/ui/Segmented";

interface PaneSwitchProps {
  /** The group's name for a screen reader. */
  label: string;
  /** The two views, in the order they show. */
  names: readonly [string, string];
  /** Whether the second view is the one showing. */
  second: boolean;
  onChange: (second: boolean) => void;
}

/** A pane's two versions, one row over what it shows. */
export function PaneSwitch({ label, names, second, onChange }: PaneSwitchProps) {
  return (
    <div className="border-b border-line bg-paper px-2 py-1">
      <Segmented
        label={label}
        options={names.map((name) => ({ value: name, label: name }))}
        value={names[second ? 1 : 0]}
        onChange={(name) => onChange(name === names[1])}
      />
    </div>
  );
}
