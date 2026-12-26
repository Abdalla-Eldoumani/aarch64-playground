/**
 * The files programs write themselves, on the full playground. The rule is the
 * server's: there is one folder, and a file a program writes stays in it for
 * every later run, after an edit, for any other program, after a reload and in
 * another tab, until `rm` removes it. A name the student put there (an upload,
 * `>`, an example's own file) is not the program's: every run gets that one
 * back as it was put there (use-working-set).
 *
 * They are kept in IndexedDB, apart from the localStorage that holds the
 * student's programs, so none of them ever pushes a program out.
 */

import type { RefObject } from "react";
import type { KeptFiles } from "@/lib/emulator/emulator-state";
import type { WrittenFile } from "@/lib/emulator/file-data";
import type { WorkingSetMachine, WrittenFiles } from "@/lib/playground/use-working-set";
import { openDb, STORE } from "@/lib/playground/vfs-db";

const KEY = "written-files";
/** Past these the file written longest ago goes first. Half the files the
 *  machine holds and a quarter of its bytes, so a program has room for more. */
const MAX_FILES = 16;
const MAX_BYTES = 1024 * 1024;
/** How long an assemble waits for a store that does not answer, counted from
 *  the first one that asked: a store that never does costs one wait. */
const PATIENCE_MS = 1_000;

// Why a file is not kept.
const NO_ROOM = "Of the files programs write, the last 16 stay, 1 MiB together; a larger one stays as it was.";
const OLDER = "Once a save or a bookmark is loaded, files stay as they were until the next assemble.";
const LATE = "The browser's storage answered after the program had started, and the file it has from an earlier run stays.";

/** Oldest first. */
type Files = Map<string, Uint8Array>;
/** What this tab changed that the store does not have yet; null is a removal. */
type Edits = Map<string, Uint8Array | null>;

/** The files that are not kept, and why. */
type Lost = Map<string, string>;

const isSame = (a: Uint8Array, b?: Uint8Array): boolean =>
  a.length === b?.length && a.every((byte, i) => byte === b[i]);

function isFiles(value: unknown): value is Files {
  return (
    value instanceof Map &&
    [...value].every(([name, data]) => typeof name === "string" && data instanceof Uint8Array)
  );
}

/** `lost` gets each file there is no room for, and gives up each that has a
 *  place now. One that is too large by itself stays as it was. */
function edited(files: Files, edits: Edits, lost: Lost): Files {
  const next = new Map(files);
  for (const [name, data] of edits) {
    if (data && data.length > MAX_BYTES) {
      lost.set(name, NO_ROOM);
      continue;
    }
    lost.delete(name);
    next.delete(name);
    if (data) next.set(name, data);
  }
  let bytes = 0;
  for (const data of next.values()) bytes += data.length;
  for (const [name, data] of next) {
    if (next.size <= MAX_FILES && bytes <= MAX_BYTES) break;
    next.delete(name);
    lost.set(name, NO_ROOM);
    bytes -= data.length;
  }
  return next;
}

/** Make `edits` in the store and answer with what it then holds. One
 *  transaction, so two tabs never undo each other's; null without a store. */
async function store(edits: Edits, lost: Lost): Promise<Files | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    let files: Files | null = null;
    const done = (answer: Files | null) => {
      db.close();
      resolve(answer);
    };
    try {
      const tx = db.transaction(STORE, edits.size ? "readwrite" : "readonly");
      const all = tx.objectStore(STORE);
      const read = all.get(KEY);
      read.onsuccess = () => {
        files = edited(isFiles(read.result) ? read.result : new Map(), edits, lost);
        if (edits.size) all.put(files, KEY);
      };
      tx.oncomplete = () => done(files);
      tx.onerror = tx.onabort = () => done(null);
    } catch {
      done(null);
    }
  });
}

/**
 * `readHome` resolves once `staged`, the student's own files, are read back.
 * `tell` hears which files are not kept and why, or "".
 */
export function keepWrittenFiles(
  machine: RefObject<Pick<WorkingSetMachine, "putFilesBack">>,
  staged: () => Record<string, string>,
  readHome: () => Promise<void>,
  tell: (notKept: string) => void,
): WrittenFiles & KeptFiles {
  let kept: Files = new Map();
  const unsaved: Edits = new Map();
  /** What this run wrote, and what is not kept; the next run that writes
   *  starts the second one over, so there is time to read it. */
  const wroteNow = new Set<string>();
  const lost: Lost = new Map();
  let isNewRun = false;

  /** Whether the store has answered since the last assemble asked it. */
  let isRead = false;
  // A run that began before that did not have the store's files. What it
  // writes is held until the answer comes, and never takes the place of one
  // that it missed.
  let isEarly = true;
  const held: Files = new Map();
  const missed = new Set<string>();

  const say = () =>
    tell(
      [...new Set(lost.values())]
        .map((why) => {
          const names = [...lost.keys()].filter((name) => lost.get(name) === why);
          return `not kept for the next run: ${names.join(", ")}. ${why}`;
        })
        .join(" "),
    );

  // One at a time, so what is written last is stored last. One that waits for
  // its turn takes everything written until then.
  let last = Promise.resolve();
  let next: Promise<void> | null = null;
  let askedAt: number | null = null;
  const sync = () =>
    (next ??= last =
      last.then(async () => {
        next = null;
        const sent = new Map(unsaved);
        const files = await store(sent, lost);
        askedAt = null;
        if (!files) return;
        for (const [name, data] of sent) {
          if (unsaved.get(name) === data) unsaved.delete(name);
        }
        const before = kept;
        kept = edited(files, unsaved, lost);
        isRead = true;
        if (isEarly) {
          isEarly = false;
          for (const [name, data] of kept) if (!isSame(data, before.get(name))) missed.add(name);
          const written = [...held];
          held.clear();
          keep(written);
        }
        say();
      }));

  const change = (name: string, data: Uint8Array | null) => {
    kept = edited(kept, new Map([[name, data]]), lost);
    // To the end, where the newest is.
    unsaved.delete(name);
    unsaved.set(name, data);
  };

  const isStaged = (name: string) => Object.hasOwn(staged(), name);
  /** The newest first, should the machine not have room for them all. */
  const given = () =>
    [...edited(kept, held, lost)].reverse().filter(([name]) => !isStaged(name));

  const keep = (files: WrittenFile[]) => {
    for (const [name, data] of files) {
      if (isStaged(name)) continue;
      if (missed.has(name)) lost.set(name, LATE);
      else if (isEarly) {
        held.delete(name);
        held.set(name, data);
      } else change(name, data);
    }
    // Names the held ones that find no room.
    if (held.size) edited(kept, held, lost);
    if (unsaved.size) void sync();
  };

  const ready = async () => {
    const now = Date.now();
    askedAt ??= now;
    isRead = false;
    const patience = askedAt + PATIENCE_MS - now;
    await Promise.race([
      Promise.all([sync(), readHome()]),
      new Promise((resolve) => setTimeout(resolve, patience)),
    ]);
  };

  // Listed before the first run.
  void ready().then(() => {
    const files = given();
    if (files.length > 0) machine.current.putFilesBack(files);
  });
  return {
    ready,
    files: given,
    wrote(files, isOlder) {
      if (isNewRun) lost.clear();
      isNewRun = false;
      for (const [name] of files) {
        wroteNow.add(name);
        if (isOlder && !isStaged(name)) lost.set(name, OLDER);
      }
      if (!isOlder) keep(files);
      say();
    },
    remove(name) {
      held.delete(name);
      missed.delete(name);
      change(name, null);
      void sync();
    },
    begin() {
      wroteNow.clear();
      isNewRun = true;
      isEarly = !isRead;
      missed.clear();
    },
    isThisRuns: (name) => wroteNow.has(name),
  };
}
