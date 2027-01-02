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
  /** Two panes in one place look like tabs; two versions of one are a switch. */
  tabs?: boolean;
}

/** One row over a pane that shows one of two things. */
export function PaneSwitch({ label, names, second, onChange, tabs = false }: PaneSwitchProps) {
  return (
    <div className="border-b border-line bg-paper px-2 py-1">
      {tabs ? (
        <div role="group" aria-label={label} className="flex gap-0.5">
          {names.map((name, at) => (
            <button key={name} type="button" aria-pressed={second === (at === 1)} onClick={() => onChange(at === 1)} className="tab">
              {name}
            </button>
          ))}
        </div>
      ) : (
        <Segmented
          label={label}
          options={names.map((name) => ({ value: name, label: name }))}
          value={names[second ? 1 : 0]}
          onChange={(name) => onChange(name === names[1])}
        />
      )}
    </div>
  );
}
