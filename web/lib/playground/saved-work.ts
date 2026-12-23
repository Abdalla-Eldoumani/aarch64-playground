/**
 * Storing the student's own work, and the one rule for a browser with no room:
 *
 * A recent program goes only while the store is full, one at a time. First
 * one that is whole somewhere else, open or in another of the list, then a
 * version the student typed over, then the oldest. The one being filed never
 * goes, nor does the newest that something replaced, which the page last said
 * is under recent, unless it is open again. A write that would need one of
 * those fails and changes nothing, so whatever is about to replace a program
 * asks first.
 *
 * Kept small and free of the workspace code, because the practice pages load
 * it too.
 */

import { writeStored } from "@/lib/hooks/use-stored-setting";
import { KEY_CURRENT, safeGetItem, safeRemoveItem, safeSetItem } from "@/lib/playground/safe-storage";

export const KEY_FILES = "aarch64-playground:multi-files";
export const KEY_RECENT = "aarch64-playground:auto-save:recent";

/** A program as storage holds it, unchecked: another tab, an older build or a hand edit wrote it. */
type Stored = { body?: unknown; files?: unknown; kept?: unknown; savedAt?: unknown } | null;

function readList(key: string): Stored[] {
  try {
    const list = JSON.parse(safeGetItem(key) ?? "[]") as unknown;
    if (Array.isArray(list)) return list as Stored[];
  } catch {
    // malformed, as good as empty
  }
  return [];
}

/** Whether `other` has all of `program`: main.asm, unless that is blank, and every file by its name and text. */
export function isWithin(program: Stored, other: Stored): boolean {
  const filesOf = (p: Stored) => (Array.isArray(p?.files) ? (p.files as ({ name?: unknown } & Stored)[]) : []);
  const main = typeof program?.body === "string" ? program.body : "";
  return (
    (main.trim() === "" || main === other?.body) &&
    filesOf(program).every((f) => filesOf(other).some((o) => o?.name === f?.name && o?.body === f?.body))
  );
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

/**
 * `list`, then without the program that goes first, then without the next, down to the ones that stay. `open` is
 * stored beside it, and `filed` is the one being filed.
 */
function shorter(list: Stored[], open: Stored, filed?: Stored): Stored[][] {
  const lists = [list];
  const left = () => lists[lists.length - 1];
  const drop = (gone: Stored, holder?: Stored) => {
    // An older program that has all of it takes its age and place, or the promise would go with the older one.
    if (gone?.kept && holder && left().indexOf(holder) > left().indexOf(gone)) {
      const younger = { ...holder, savedAt: gone.savedAt };
      lists.push(left().filter((e) => e !== holder).map((e) => (e === gone ? younger : e)));
    } else lists.push(left().filter((e) => e !== gone));
  };
  const oldestFirst = () => left().filter((e) => e !== filed).reverse();
  const newest = () => left().find((e) => e?.kept);

  const promised = newest();
  for (const e of oldestFirst()) {
    if (isWithin(e, open)) drop(e);
    else if (e !== promised) {
      // A version goes before any kept one, so it cannot hold one's copy.
      const holder = left().find((other) => other !== e && (other?.kept || !e?.kept) && isWithin(e, other));
      if (holder) drop(e, holder);
    }
  }
  for (const e of oldestFirst()) if (!e?.kept) drop(e);
  const stays = newest();
  for (const e of oldestFirst()) if (e !== stays) drop(e);
  return lists;
}

/** Writes `values` and as much of `list` as fits beside them, or nothing. Returns the way back. */
export function makeRoom(
  values: Record<string, string>,
  open: Stored,
  list: Stored[],
  filed?: Stored,
): (() => void) | null {
  const lists = shorter(list, open, filed);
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
