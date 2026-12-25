"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useOnLeave } from "@/lib/hooks/use-on-leave";
import { subscribeStored } from "@/lib/hooks/use-stored-setting";
import { isSourceFiles, type SourceFile } from "@/lib/playground/file-map";
import {
  fileBefore,
  KEY_EXAMPLE,
  readRecents,
  recentsUnder,
  sameProgram,
  savedAs,
  savedFrom,
  storeRecents,
  toEntry,
  withEntry,
  withSavedOver,
  type NextProgram,
  type OpenProgram,
  type RecentEntry,
  type WithTheirs,
} from "@/lib/playground/recent-programs";
import { KEY_CURRENT, loadAutoSavedBuffer, safeGetItem } from "@/lib/playground/safe-storage";
import { isWithin, KEY_FILES, KEY_RECENT, storeWork } from "@/lib/playground/saved-work";

export { loadAutoSavedBuffer };

/** Where a run starts (use-launch-mode writes it). */
const KEY_LAUNCH = "aarch64-playground:terminal-program";
const DEBOUNCE_MS = 500;

/** The helper files saved beside main.asm. */
export function loadSavedFiles(text = safeGetItem(KEY_FILES)): SourceFile[] {
  try {
    const parsed = JSON.parse(text ?? "[]") as unknown;
    if (isSourceFiles(parsed)) return parsed;
  } catch {
    // malformed localStorage payload; fall through to the empty list.
  }
  return [];
}

export type SavedProgram = OpenProgram & { files: SourceFile[] };

/**
 * The program the last visit left open, which may be the student's own, or
 * the one in what `read` gives. Its args are with the args box.
 */
export function loadSavedProgram(read = safeGetItem): SavedProgram {
  const [body, files] = [read(KEY_CURRENT) ?? "", loadSavedFiles(read(KEY_FILES))];
  return { body, files, launch: safeGetItem(KEY_LAUNCH) ?? undefined, ...savedFrom(body, files, read(KEY_EXAMPLE)) };
}

/**
 * Whether this page is the embedded playground. Read from the address, because
 * the page draws itself as the full playground once before React says so, and
 * what an embed shows must never be saved as the student's own work.
 */
export function isEmbedAddress(): boolean {
  return new URLSearchParams(window.location.search).get("embed") === "1";
}

/**
 * Whether the student made the edit. False for a program that came in some
 * other way, "undone" for what an undo brings back, and "held" when the list
 * has that already and had no room for what the undo took away: the saved
 * program is its only copy, and stays until the student types again.
 */
export type Typed = boolean | "undone" | "held";
type Open = OpenProgram & { typed?: Typed };

const isSaved = (open: OpenProgram, saved: OpenProgram): boolean =>
  open.body === saved.body && (!open.files || JSON.stringify(open.files) === JSON.stringify(saved.files));

const nothing = () => ({});

/**
 * Save the open program once it has been still for 500ms, so typing does not
 * write on every key; an edit to a helper file is written at once. main.asm
 * and the files go together or not at all. Leaving sooner saves only what the
 * student `typed`: a program that came in any other way keeps the saved work
 * it would have replaced. Embedded copies (the hero, lessons, exercises) pass
 * `false` for `enabled` so their program never overwrites the playground's
 * saved work. `about` gives what else is known of the open program, and
 * `atStart` the saved one that this page opened with or over. `onUnsaved`
 * hears once that what is typed finds no room, and again only after a save
 * has landed in between.
 */
export function useAutoSave(
  body: string,
  enabled: boolean = true,
  typed: Typed = false,
  files?: SourceFile[],
  about: () => Partial<OpenProgram> = nothing,
  atStart?: OpenProgram,
  onUnsaved: () => void = nothing,
): WithTheirs {
  // The saved program as this page last read or wrote it, at first as the first render had it. By the first effect
  // another tab can have saved, and its program would pass for one that is open here.
  const [first] = useState(() => atStart ?? loadSavedProgram());
  const savedRef = useRef(first);
  const typedRef = useRef<Open | null>(null);
  const shownRef = useRef<Open>({ body, files });
  const waitingRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toldRef = useRef(false);
  const withTheirs = useCallback<WithTheirs>((open, read = readRecents, replaces = false) => {
    if (replaces) clearTimeout(waitingRef.current);
    const [mine, theirs] = [savedRef.current, loadSavedProgram()];
    if (isSaved(mine, theirs)) return null;
    // What the other tab listed when it last did this is an older version of what this page has now.
    const older = read().find((e) => e.turn && sameProgram(e, mine));
    const version = older?.turn === "version" ? [{ ...older, kept: undefined, turn: undefined }] : [];
    const list = read().flatMap((e) => (e === older ? version : [e]));
    if (theirs.site || isWithin(theirs, open)) return older ? { list, holding: [] } : null;
    const listed = withSavedOver(theirs, list);
    return { list: listed.list, holding: [listed.holder] };
  }, []);
  const save = useCallback(
    (open: Open, isShown = true) => {
      const saved = savedRef.current;
      if (open.typed === "held") return;
      // What was typed and taken back is saved again too, once another tab has saved over it.
      const isDone = isSaved(open, saved) && (!open.typed || isSaved(open, loadSavedProgram()));
      if (!isDone && !isEmbedAddress()) {
        // One replaced since is listed already, and an undo costs nothing. No kept program goes for an example.
        const mayGo = !isShown || open.typed === "undone" ? "nothing" : open.site ? "copies" : "any";
        const stored = storeWork(savedAs(open), { open, mayGo, ...withTheirs(open) });
        if (!stored && open.typed === true && !toldRef.current) {
          toldRef.current = true;
          onUnsaved();
        }
        // With no room now, leaving tries again.
        if (!stored) return;
        toldRef.current = false;
        savedRef.current = open;
      }
      // Forgotten last: Firefox can cut a closing tab off at the write, and the next leave event must still find it.
      typedRef.current = null;
    },
    [withTheirs, onUnsaved],
  );
  useEffect(() => {
    if (!enabled) return;
    const open: Open = { ...about(), body, files, typed };
    // With no room for both programs, a load has saved this one already, or none.
    const stored = loadSavedProgram();
    if (!typed && (isSaved(open, stored) || isWithin(stored, { body: "" }))) savedRef.current = stored;
    const { current: before } = shownRef;
    if (typed === "undone") {
      if (before.typed === "held") open.typed = "held";
      // An undo right after typing still has some of what was typed and not saved.
      if (before === typedRef.current && before.typed === true && !before.site) open.typed = true;
    }
    const fileEdited = typed && files !== before.files;
    shownRef.current = open;
    if (typed) typedRef.current = open;
    if (fileEdited) {
      save(open);
      return;
    }
    waitingRef.current = setTimeout(() => save(open), DEBOUNCE_MS);
    return () => clearTimeout(waitingRef.current);
  }, [body, files, enabled, typed, save, about]);
  useOnLeave(
    useCallback(() => {
      // A full store took in the program on screen the moment it was loaded, and what was typed before it is listed.
      const [typed, shown] = [typedRef.current, shownRef.current];
      if (typed && !isSaved(shown, loadSavedProgram())) save(typed, typed === shown);
    }, [save]),
  );
  return withTheirs;
}

/**
 * The programs the student assembled, and the ones something replaced: the
 * list in storage, plus what storage had no room for, which stays listed for
 * as long as this page is open. `push` says whether it stored the program.
 * With `next`, the program taking its place, a `kept` one may cost the list
 * others; every other push takes only the room there is. `withTheirs` is
 * useAutoSave's, for the other tab's program that `next` may be saved over.
 */
export function useRecentPrograms(
  enabled: boolean = true,
  withTheirs?: WithTheirs,
): {
  entries: RecentEntry[];
  push: (name: string, body: string, rest?: Omit<OpenProgram, "body">, next?: NextProgram) => boolean;
  clear: () => void;
} {
  const [entries, setEntries] = useState<RecentEntry[]>(() => (enabled ? readRecents() : []));
  const unstoredRef = useRef<RecentEntry[]>([]);
  const relist = useCallback((text?: string | null) => {
    const all = unstoredRef.current.reduceRight((list, e) => withEntry(e, list), readRecents(text ?? undefined));
    setEntries([...all].sort((a, b) => b.savedAt - a.savedAt));
  }, []);
  useEffect(() => (enabled ? subscribeStored(KEY_RECENT, relist) : undefined), [enabled, relist]);

  const push = useCallback(
    (name: string, body: string, rest: Omit<OpenProgram, "body"> = {}, next?: NextProgram): boolean => {
      if (isEmbedAddress()) return false;
      const entry = toEntry(name, { ...rest, body });
      const fits =
        next && entry.kept
          ? fileBefore(next, entry, withTheirs)
          : storeRecents(withEntry(entry, recentsUnder(next)));
      const unstored = unstoredRef.current;
      unstoredRef.current = fits
        ? unstored.filter((e) => e.id !== entry.id && (e.kept || e.body !== body))
        : withEntry(entry, unstored);
      relist();
      return fits;
    },
    [relist, withTheirs],
  );

  const clear = useCallback(() => {
    unstoredRef.current = [];
    storeRecents([]);
    setEntries([]);
  }, []);

  return { entries, push, clear };
}
