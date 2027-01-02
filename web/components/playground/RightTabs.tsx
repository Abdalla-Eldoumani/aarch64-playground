"use client";

import type { ReactNode } from "react";
import { useState } from "react";

/** The panes that take turns beside or under the code. */
export type RightTab =
  | "console"
  | "term"
  | "memory"
  | "stack"
  | "watches"
  | "memwatch"
  | "convert"
  | "saves"
  | "checks"
  | "disasm";

/**
 * Rendered nodes, not hub fields: the shell owns the one `useEmulator()` hub,
 * so the layouts that only arrange these panes never touch it.
 */
export interface DebugPanes {
  memory: ReactNode;
  stack: ReactNode;
  console: ReactNode;
  terminal: ReactNode;
  watches: ReactNode;
  converter: ReactNode;
  memwatch: ReactNode;
  saves: ReactNode;
  checks: ReactNode;
}

// In the order the strip shows them, with the pane each one brings forward. The
// first two fill their panel and scroll inside it.
const TABS: readonly { id: RightTab; words: string; pane?: keyof DebugPanes | "disassembly" }[] = [
  { id: "console", words: "Console" },
  { id: "term", words: "Terminal" },
  { id: "memory", words: "Memory", pane: "memory" },
  { id: "stack", words: "Stack", pane: "stack" },
  { id: "watches", words: "Watches", pane: "watches" },
  { id: "memwatch", words: "Memory watches", pane: "memwatch" },
  { id: "convert", words: "Converter", pane: "converter" },
  { id: "saves", words: "Saves", pane: "saves" },
  { id: "checks", words: "Checks", pane: "checks" },
  { id: "disasm", words: "Disassembly", pane: "disassembly" },
];

export interface RightTabsProps {
  activeTab: RightTab;
  onSelectTab: (tab: RightTab) => void;
  /** Marks the console tab while the machine waits on a stdin read. */
  consoleBlocked: boolean;
  /** Marks the console tab when output arrived while another tab was up. */
  consoleUnread?: boolean;
  panes: DebugPanes;
  /** The disassembly, where it has a tab. There the stack has a place of its
   *  own in the machine's column, and no tab. */
  disassembly?: ReactNode;
  /** At the right of the tabs, whichever is in front. */
  actions?: ReactNode;
}

/**
 * The shell owns the selected tab so a command-palette action can bring a
 * pane forward; which panes have been mounted stays in here.
 */
export function RightTabs({
  activeTab,
  onSelectTab,
  consoleBlocked,
  consoleUnread = false,
  panes,
  disassembly,
  actions,
}: RightTabsProps) {
  const tabs = TABS.filter((tab) => tab.id !== (disassembly === undefined ? "disasm" : "stack"));
  const pane = tabs.find((tab) => tab.id === activeTab)?.pane;
  // The terminal mounts lazily on first use and then stays mounted (it hides
  // with CSS in the panel below): a live session must survive tab switches.
  // A latch adjusted during render, not in an effect: the flip only ever
  // happens on the render that selects the tab, so the pane mounts in that
  // same commit rather than one paint later.
  const [termOpened, setTermOpened] = useState(false);
  if (activeTab === "term" && !termOpened) setTermOpened(true);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-none items-start gap-1 pl-3 pr-2.5 pt-1.5">
        <div className="min-w-0 flex-1 [container-type:inline-size]">
          {/* Nine names lie closer together where the row is short. */}
          <div
            className="flex flex-wrap gap-px [@container(660px<=width<732px)]:[&>.tab]:px-1.5 [@container(width<660px)]:[&>.tab]:px-1"
            role="tablist"
            aria-label="debug view"
          >
            {tabs.map(({ id, words }) => {
              const selected = activeTab === id;
              // The dot is drawn for sight; the same fact rides in the tab's
              // name for a screen reader, since a colored dot alone says nothing.
              const dotReason =
                id !== "console" || selected
                  ? null
                  : consoleBlocked
                    ? "waiting for input"
                    : consoleUnread
                      ? "new output"
                      : null;
              return (
                <button
                  key={id}
                  id={`right-tab-${id}`}
                  role="tab"
                  aria-selected={selected}
                  aria-controls={`right-panel-${id}`}
                  className="tab relative focus-visible:-outline-offset-2"
                  onClick={() => onSelectTab(id)}
                >
                  {words}
                  {dotReason && (
                    <>
                      <span aria-hidden="true" className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-pen" />
                      <span className="sr-only">, {dotReason}</span>
                    </>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        {actions}
      </div>
      <div
        className="min-h-0 flex-1 overflow-hidden"
        role="tabpanel"
        id={`right-panel-${activeTab}`}
        aria-labelledby={`right-tab-${activeTab}`}
      >
        {activeTab === "console" && <div className="flex h-full flex-col">{panes.console}</div>}
        {/* The terminal stays MOUNTED once opened and hides with CSS.
            Unmounting it disposed xterm and dropped the io registration, so
            switching to another tab mid-session killed a running program's
            screen and its input, so the student had to re-run it. `hidden`
            keeps the DOM node (and the session) alive. */}
        {termOpened && <div className={activeTab === "term" ? "h-full" : "hidden"}>{panes.terminal}</div>}
        {pane && (
          <div key={activeTab} className="h-full overflow-auto">
            {pane === "disassembly" ? disassembly : panes[pane]}
          </div>
        )}
      </div>
    </div>
  );
}
