"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOnLeave } from "@/lib/hooks/use-on-leave";
import { subscribeStored } from "@/lib/hooks/use-stored-setting";
import { isSourceFiles, sameWorkspace, type SourceFile } from "@/lib/playground/file-map";
import {
  readRecents,
  storeNewest,
  storeRecents,
  toEntry,
  withEntry,
  type OpenProgram,
  type RecentEntry,
} from "@/lib/playground/recent-programs";
import { safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";
import { KEY_CURRENT, KEY_RECENT, loadAutoSavedBuffer, storeWork } from "@/lib/playground/saved-work";

export { loadAutoSavedBuffer };

const KEY_FILES = "aarch64-playground:multi-files";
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

/** The program the last visit left open. Its args are not here: the args box keeps those by program. */
export function loadSavedProgram(): OpenProgram {
  return {
    body: loadAutoSavedBuffer() ?? "",
    files: loadSavedFiles(),
    launch: safeGetItem(KEY_LAUNCH) ?? undefined,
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

type Saved = { text: string | null; files?: SourceFile[] };

/** Stores what changed since `was`. Both or neither: one program's text never sits beside another's files. */
function storeOpen(open: { text: string; files?: SourceFile[] }, was: Saved): boolean {
  const files = open.files === was.files ? undefined : open.files;
  return storeWork(() => {
    const before = safeGetItem(KEY_FILES);
    if (files && !safeSetItem(KEY_FILES, JSON.stringify(files))) return false;
    if (open.text === was.text || safeSetItem(KEY_CURRENT, open.text)) return true;
    if (files) safeSetItem(KEY_FILES, before ?? "[]");
    return false;
  });
}

const sameFiles = (a: SourceFile[], b: SourceFile[]) =>
  sameWorkspace({ main: "", extras: a }, { main: "", extras: b });

/**
 * Save the open program once it has been still for 500ms, so typing does not
 * write on every key; an edit to a helper file is written at once. Leaving
 * sooner saves only what the student `typed`: a program that came in any other
 * way keeps the saved work it would have replaced. Embedded copies (the hero,
 * lessons, exercises) pass `false` for `enabled` so their program never
 * overwrites the playground's saved work.
 */
export function useAutoSave(
  value: string,
  enabled: boolean = true,
  typed: boolean = false,
  files?: SourceFile[],
): void {
  const savedRef = useRef<Saved | null>(null);
  const typedRef = useRef<{ text: string; files?: SourceFile[] } | null>(null);
  const seenFilesRef = useRef(files);
  const save = useCallback((open: { text: string; files?: SourceFile[] } | null) => {
    const was = savedRef.current;
    if (open !== null && was !== null && !isEmbedAddress() && storeOpen(open, was)) {
      savedRef.current = open;
    }
    // Forgotten last: Firefox can cut a closing tab off at the write, and the next leave event must still find it.
    typedRef.current = null;
  }, []);
  useEffect(() => {
    if (!enabled) return;
    // Files this page only read back are not written again over another tab's.
    savedRef.current ??= {
      text: null,
      files: files && sameFiles(files, loadSavedFiles()) ? files : undefined,
    };
    const open = { text: value, files };
    const fileEdited = typed && files !== seenFilesRef.current;
    seenFilesRef.current = files;
    if (typed) typedRef.current = open;
    if (fileEdited) {
      save(open);
      return;
    }
    const id = setTimeout(() => save(open), DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [value, files, enabled, typed, save]);
  useOnLeave(useCallback(() => save(typedRef.current), [save]));
}

/**
 * Why a program is filed. "replaced" is the one that counts: something takes
 * its place, so the oldest entries go when there is no room for it. An
 * assembled one is still open, and a found one (an old backup) is stored
 * where it was, so neither costs an entry.
 */
export type Filing = "assembled" | "replaced" | "found";

/**
 * The programs the student assembled, and the ones something replaced: the
 * list in storage, plus what storage had no room for, which stays listed for
 * as long as this page is open. `push` says whether it stored the program;
 * room-to-file says beforehand whether it would.
 */
export function useRecentPrograms(enabled: boolean = true): {
  entries: RecentEntry[];
  push: (name: string, body: string, rest?: Omit<OpenProgram, "body">, how?: Filing) => boolean;
  clear: () => void;
} {
  const [entries, setEntries] = useState<RecentEntry[]>(() => (enabled ? readRecents() : []));
  const unstoredRef = useRef<RecentEntry[]>([]);
  // The version this page assembled last, by id.
  const assembledRef = useRef<string | null>(null);
  const relist = useCallback(
    () => setEntries(unstoredRef.current.reduceRight((list, e) => withEntry(e, list), readRecents())),
    [],
  );
  useEffect(() => (enabled ? subscribeStored(KEY_RECENT, relist) : undefined), [enabled, relist]);

  const push = useCallback(
    (
      name: string,
      body: string,
      rest: Omit<OpenProgram, "body"> = {},
      how: Filing = "assembled",
    ): boolean => {
      if (isEmbedAddress()) return false;
      const entry = toEntry(name, { ...rest, body }, how !== "assembled");
      let stored = readRecents();
      if (how === "assembled") {
        // A helper changed since the last assemble: the same program's newer version, not one more of the ten.
        const older = assembledRef.current;
        stored = stored.filter((e) => e.id !== older || e.kept || e.body !== body);
        assembledRef.current = entry.id;
      }
      const store = how === "replaced" ? storeNewest : storeRecents;
      const all = storeRecents(withEntry(entry, [...unstoredRef.current, ...stored]));
      const fits = all || store(withEntry(entry, stored));
      if (all) unstoredRef.current = [];
      else if (!fits) unstoredRef.current = withEntry(entry, unstoredRef.current);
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
