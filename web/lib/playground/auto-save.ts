"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOnLeave } from "@/lib/hooks/use-on-leave";
import { subscribeStored, writeStored } from "@/lib/hooks/use-stored-setting";
import { isSourceFiles, type SourceFile } from "@/lib/playground/file-map";
import {
  fileBefore,
  nameForRecents,
  readRecents,
  recentsUnder,
  storeRecents,
  toEntry,
  withEntry,
  type NextProgram,
  type OpenProgram,
  type RecentEntry,
} from "@/lib/playground/recent-programs";
import { KEY_CURRENT, loadAutoSavedBuffer, safeGetItem } from "@/lib/playground/safe-storage";
import { isWithin, KEY_FILES, KEY_RECENT, storeAll, storeWork } from "@/lib/playground/saved-work";

export { loadAutoSavedBuffer };

/** Where a run starts (use-launch-mode writes it). */
const KEY_LAUNCH = "aarch64-playground:terminal-program";
const DEBOUNCE_MS = 500;

/** The helper files saved beside main.asm. */
export function loadSavedFiles(): SourceFile[] {
  try {
    const parsed = JSON.parse(safeGetItem(KEY_FILES) ?? "[]") as unknown;
    if (isSourceFiles(parsed)) return parsed;
  } catch {
    // malformed localStorage payload; fall through to the empty list.
  }
  return [];
}

/** The program the last visit left open, which may be the student's own. Its args are with the args box. */
export function loadSavedProgram(): OpenProgram {
  return {
    body: loadAutoSavedBuffer() ?? "",
    files: loadSavedFiles(),
    launch: safeGetItem(KEY_LAUNCH) ?? undefined,
    kept: true,
  };
}

/**
 * Whether this page is the embedded playground. Read from the address, because
 * the page draws itself as the full playground once before React says so, and
 * what an embed shows must never be saved as the student's own work.
 */
export function isEmbedAddress(): boolean {
  return new URLSearchParams(window.location.search).get("embed") === "1";
}

type Open = { body: string; files?: SourceFile[] };

const isSaved = (open: Open, saved: Open): boolean =>
  open.body === saved.body && (!open.files || JSON.stringify(open.files) === JSON.stringify(saved.files));

/**
 * Save the open program once it has been still for 500ms, so typing does not
 * write on every key; an edit to a helper file is written at once. main.asm
 * and the files go together or not at all. Leaving sooner saves only what the
 * student `typed`: a program that came in any other way keeps the saved work
 * it would have replaced. Embedded copies (the hero, lessons, exercises) pass
 * `false` for `enabled` so their program never overwrites the playground's
 * saved work.
 */
export function useAutoSave(
  body: string,
  enabled: boolean = true,
  typed: boolean = false,
  files?: SourceFile[],
): void {
  // The saved program as this page last read or wrote it.
  const savedRef = useRef<Open | null>(null);
  const typedRef = useRef<Open | null>(null);
  const shownRef = useRef<Open>({ body, files });
  const save = useCallback((open: Open, isShown = true) => {
    const saved = savedRef.current;
    if (saved && !isSaved(open, saved) && !isEmbedAddress()) {
      const stored = loadSavedProgram();
      // Another tab saved a program since, and this one takes its place: it is listed if there is room.
      const theirs = !isSaved(saved, stored) && !isWithin(stored, open);
      if (theirs && !readRecents().some((e) => isWithin(stored, e))) {
        const entry = toEntry(nameForRecents(stored.body), { ...stored, kept: false });
        writeStored(KEY_RECENT, JSON.stringify(withEntry(entry, readRecents())));
      }
      const values = { [KEY_CURRENT]: open.body, ...(open.files && { [KEY_FILES]: JSON.stringify(open.files) }) };
      // One replaced since is listed already, and takes only the room there is. With none now, leaving tries again.
      if (!(isShown ? storeWork(values, open) : storeAll(values))) return;
      savedRef.current = open;
    }
    // Forgotten last: Firefox can cut a closing tab off at the write, and the next leave event must still find it.
    typedRef.current = null;
  }, []);
  useEffect(() => {
    if (!enabled) return;
    savedRef.current ??= loadSavedProgram();
    const open = { body, files };
    const fileEdited = typed && files !== shownRef.current.files;
    shownRef.current = open;
    if (typed) typedRef.current = open;
    if (fileEdited) {
      save(open);
      return;
    }
    const id = setTimeout(() => save(open), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [body, files, enabled, typed, save]);
  useOnLeave(
    useCallback(() => {
      // A full store took in the program on screen the moment it was loaded, and what was typed before it is listed.
      const [typed, shown] = [typedRef.current, shownRef.current];
      if (typed && !isSaved(shown, loadSavedProgram())) save(typed, typed === shown);
    }, [save]),
  );
}

/**
 * The programs the student assembled, and the ones something replaced: the
 * list in storage, plus what storage had no room for, which stays listed for
 * as long as this page is open. `push` says whether it stored the program.
 * With `next`, the program taking its place, a `kept` one may cost the list
 * others; every other push takes only the room there is.
 */
export function useRecentPrograms(enabled: boolean = true): {
  entries: RecentEntry[];
  push: (name: string, body: string, rest?: Omit<OpenProgram, "body">, next?: NextProgram) => boolean;
  clear: () => void;
} {
  const [entries, setEntries] = useState<RecentEntry[]>(() => (enabled ? readRecents() : []));
  const unstoredRef = useRef<RecentEntry[]>([]);
  const relist = useCallback(() => {
    const all = unstoredRef.current.reduceRight((list, e) => withEntry(e, list), readRecents());
    setEntries(all.sort((a, b) => b.savedAt - a.savedAt));
  }, []);
  useEffect(() => (enabled ? subscribeStored(KEY_RECENT, relist) : undefined), [enabled, relist]);

  const push = useCallback(
    (name: string, body: string, rest: Omit<OpenProgram, "body"> = {}, next?: NextProgram): boolean => {
      if (isEmbedAddress()) return false;
      const entry = toEntry(name, { ...rest, body });
      const fits =
        next && entry.kept ? fileBefore(next, entry) : storeRecents(withEntry(entry, recentsUnder(next)));
      const unstored = unstoredRef.current;
      unstoredRef.current = fits
        ? unstored.filter((e) => e.id !== entry.id && (e.kept || e.body !== body))
        : withEntry(entry, unstored);
      relist();
      return fits;
    },
    [relist],
  );

  const clear = useCallback(() => {
    unstoredRef.current = [];
    storeRecents([]);
    setEntries([]);
  }, []);

  return { entries, push, clear };
}
