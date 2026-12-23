"use client";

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

function savedWhen(savedAt: number): string {
  const when = new Date(savedAt);
  const time = { hour: "numeric", minute: "2-digit" } as const;
  return when.toDateString() === new Date().toDateString()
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
  const tellApart = (texts: string[], more: (index: number) => string) =>
    texts.map((text, i) =>
      texts.indexOf(text) === texts.lastIndexOf(text) ? text : withEnding(text, more(i)),
    );
  const timed = tellApart(labels, (i) => `, ${savedWhen(entries[i].savedAt)}`);
  return tellApart(timed, (i) => ` #${i + 1}`);
}

/** Up to 2.10.0 clearing the list left the helper files a load had displaced, so losing them asks. */
function mayClear(entries: RecentEntry[]): boolean {
  const pairs = entries.filter((entry) => entry.files).length;
  if (pairs === 0) return true;
  const what =
    entries.length === 1
      ? "the program in it and its helper files"
      : `all ${entries.length} programs in it, ${pairs === 1 ? "one" : pairs} of them with helper files`;
  return window.confirm(
    `Clear the recent list? It deletes ${what}, and you cannot get them back. ` +
      "Press OK to delete them, or Cancel to keep the list.",
  );
}

/**
 * No width cap here: the Select caps its own (max-w-[14rem]), so a long
 * program name cannot push the header past a 375px screen.
 */
export function RecentPrograms({ entries, onLoad, onClear }: RecentProgramsProps) {
  const disabled = entries.length === 0;
  const labels = labelsFor(entries);
  const options = entries.map((entry, i) => ({ value: entry.id, label: labels[i] }));
  if (entries.length > 0) {
    options.push({ value: "__clear__", label: "clear history" });
  }
  return (
    <Select
      placeholder="recent..."
      ariaLabel="load recent program"
      disabled={disabled}
      groups={[{ options }]}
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
