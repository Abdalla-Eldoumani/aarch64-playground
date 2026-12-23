/**
 * Storing the student's own work, and the one rule for a browser with no room:
 *
 * A recent program goes only while the store is full, one at a time. First
 * one whose files are all stored somewhere else, then a version the student
 * typed over, then the oldest. The one being filed never goes, nor does the
 * newest that something replaced, which the page last said is under recent,
 * unless it is open again. A write that would need one of those fails and
 * changes nothing, so whatever is about to replace a program asks first.
 *
 * Kept small and free of the workspace code, because the practice pages load
 * it too.
 */

import { writeStored } from "@/lib/hooks/use-stored-setting";
import { KEY_CURRENT, safeGetItem, safeRemoveItem, safeSetItem } from "@/lib/playground/safe-storage";

export const KEY_FILES = "aarch64-playground:multi-files";
export const KEY_RECENT = "aarch64-playground:auto-save:recent";

/** A program as storage holds it, unchecked: another tab, an older build or a hand edit wrote it. */
type Stored = { body?: unknown; files?: unknown; kept?: unknown } | null;

function readList(key: string): Stored[] {
  try {
    const list = JSON.parse(safeGetItem(key) ?? "[]") as unknown;
    if (Array.isArray(list)) return list as Stored[];
  } catch {
    // malformed, as good as empty
  }
  return [];
}

function textsOf(program: Stored): Set<unknown> {
  const files = Array.isArray(program?.files) ? (program.files as Stored[]) : [];
  const texts = [program, ...files].map((file) => file?.body);
  return new Set(texts.filter((text) => typeof text === "string" && text.trim() !== ""));
}

/** Writes all of `values` or none. What shrinks goes first, to make the room the rest needs. Returns the way back. */
export function storeAll(values: Record<string, string>): (() => void) | null {
  const changed = Object.entries(values)
    .map(([key, value]) => ({ key, value, was: safeGetItem(key) }))
    .filter(({ value, was }) => value !== was)
    .sort((a, b) => a.value.length - (a.was?.length ?? 0) - (b.value.length - (b.was?.length ?? 0)));
  const undo = (count: number) => {
    // Backwards, so the store is never fuller than it has been.
    for (const { key, was } of changed.slice(0, count).reverse()) {
      if (was === null) safeRemoveItem(key);
      else safeSetItem(key, was);
    }
  };
  const failed = changed.findIndex(({ key, value }) => !safeSetItem(key, value));
  if (failed < 0) return () => undo(changed.length);
  undo(failed);
  return null;
}

/** The next recent program to go, or -1. `open` is stored beside the list, and `filed` is the one being filed. */
function firstToGo(list: Stored[], open: Stored, filed?: Stored): number {
  const copies = new Map<unknown, number>();
  for (const program of [open, ...list]) {
    for (const text of textsOf(program)) copies.set(text, (copies.get(text) ?? 0) + 1);
  }
  const promised = list.find((entry) => entry?.kept);
  const opened = textsOf(open);
  const mayGo: ((entry: Stored) => boolean)[] = [
    (entry) =>
      [...textsOf(entry)].every((text) => (entry === promised ? opened.has(text) : copies.get(text)! > 1)),
    (entry) => !entry?.kept,
    (entry) => entry !== promised,
  ];
  for (const may of mayGo) {
    const oldest = list.map((entry) => entry !== filed && may(entry)).lastIndexOf(true);
    if (oldest >= 0) return oldest;
  }
  return -1;
}

/** Writes `values` and as much of `list` as fits beside them, or nothing. Returns the way back. */
export function makeRoom(
  values: Record<string, string>,
  open: Stored,
  list: Stored[],
  filed?: Stored,
): (() => void) | null {
  const lists = [list];
  for (let left = list, out; (out = firstToGo(left, open, filed)) >= 0; lists.push(left)) {
    left = left.filter((_, i) => i !== out);
  }
  const store = (gone: number) => storeAll({ ...values, [KEY_RECENT]: JSON.stringify(lists[gone]) });
  // The fewest that make room, by halves: every try writes the whole list.
  let [fewest, most] = [0, lists.length - 1];
  while (fewest < most) {
    const gone = (fewest + most) >> 1;
    const undo = store(gone);
    undo?.();
    if (undo) most = gone;
    else fewest = gone + 1;
  }
  return store(fewest);
}

/**
 * A write of the student's own work: the open program, a bookmark, a practice
 * answer. `open` is the program that will be the open one, when that changes.
 */
export function storeWork(values: Record<string, string>, open?: Stored): boolean {
  if (storeAll(values)) return true;
  const stays = open ?? { body: safeGetItem(KEY_CURRENT), files: readList(KEY_FILES) };
  if (!makeRoom(values, stays, readList(KEY_RECENT))) return false;
  // The recent menu on this page hears that the list is shorter.
  writeStored(KEY_RECENT, safeGetItem(KEY_RECENT) ?? "[]");
  return true;
}
