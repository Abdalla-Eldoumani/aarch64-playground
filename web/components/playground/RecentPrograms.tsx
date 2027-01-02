"use client";

import { useMemo } from "react";
import type { RecentEntry } from "@/lib/playground/recent-programs";
import { Select } from "@/components/ui/Select";

export interface RecentProgramsProps {
  entries: RecentEntry[];
  onLoad: (entry: RecentEntry) => void;
  onClear: () => void;
}

/** What fits on one line of a 375px screen's sheet. */
const LABEL_CHARS = 48;
const MAX_FILE_NAME_SHOWN = 24;

/** `text` with `ending` after it, the text cut short when the two are too long. */
const withEnding = (text: string, ending: string) =>
  `${text.slice(0, LABEL_CHARS - ending.length).trimEnd()}${ending}`;

const isToday = (at: number) => new Date(at).toDateString() === new Date().toDateString();

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** What a program is listed under, by the day it was last saved. */
function dayOf({ savedAt }: RecentEntry): string {
  if (isToday(savedAt)) return "Today";
  return Date.now() - savedAt < WEEK_MS ? "This week" : "Older";
}

function savedWhen(savedAt: number): string {
  const when = new Date(savedAt);
  const time = { hour: "numeric", minute: "2-digit" } as const;
  return isToday(savedAt)
    ? when.toLocaleTimeString(undefined, time)
    : when.toLocaleString(undefined, { month: "short", day: "numeric", ...time });
}

/**
 * Each program's name and its helper files. Two that would read the same also
 * say when they were saved, and their place in the list if that is the same too.
 */
function labelsFor(entries: RecentEntry[]): string[] {
  const labels = entries.map(({ name, files = [] }) => {
    const [first] = files;
    const count = `${files.length} file${files.length === 1 ? "" : "s"}`;
    const named = files.length === 1 && first.name.length <= MAX_FILE_NAME_SHOWN;
    return withEnding(name || "(untitled)", first ? ` + ${named ? first.name : count}` : "");
  });
  const tellApart = (texts: string[], more: (index: number) => string) => {
    const times = new Map<string, number>();
    for (const text of texts) times.set(text, (times.get(text) ?? 0) + 1);
    return texts.map((text, i) => (times.get(text) === 1 ? text : withEnding(text, more(i))));
  };
  const timed = tellApart(labels, (i) => `, ${savedWhen(entries[i].savedAt)}`);
  return tellApart(timed, (i) => ` #${i + 1}`);
}

/** Asks when the list holds what may be the only copy of a program. */
function mayClear(entries: RecentEntry[]): boolean {
  if (!entries.some((entry) => entry.kept)) return true;
  const pairs = entries.filter((entry) => entry.files).length;
  const one = entries.length === 1;
  const files = one ? " and its helper files" : `, ${pairs === 1 ? "one" : pairs} of them with helper files`;
  const what = `${one ? "the program" : `all ${entries.length} programs`} in it${pairs > 0 ? files : ""}`;
  const them = one && pairs === 0 ? "it" : "them";
  return window.confirm(
    `Clear the recent list? It deletes ${what}, and you cannot get ${them} back. ` +
      `Press OK to delete ${them}, or Cancel to keep the list.`,
  );
}

/**
 * No width cap here: the Select caps its own (max-w-[14rem]), so a long
 * program name cannot push the header past a 375px screen.
 */
export function RecentPrograms({ entries, onLoad, onClear }: RecentProgramsProps) {
  const disabled = entries.length === 0;
  const labels = useMemo(() => labelsFor(entries), [entries]);
  const groups = ["Today", "This week", "Older"]
    .map((label) => ({
      label,
      options: entries.flatMap((entry, i) => (dayOf(entry) === label ? [{ value: entry.id, label: labels[i] }] : [])),
    }))
    .filter((group) => group.options.length > 0);
  return (
    <Select
      placeholder="Recent"
      quiet
      ariaLabel="load recent program"
      disabled={disabled}
      groups={[...groups, { options: [{ value: "__clear__", label: "clear history" }] }]}
      onSelect={(id) => {
        if (id === "__clear__") {
          if (mayClear(entries)) onClear();
        } else {
          const entry = entries.find((x) => x.id === id);
          if (entry) onLoad(entry);
        }
      }}
    />
  );
}
