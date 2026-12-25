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

/** Oldest first. */
type Files = Map<string, Uint8Array>;
/** What this tab changed that the store does not have yet; null is a removal. */
type Edits = Map<string, Uint8Array | null>;

function isFiles(value: unknown): value is Files {
  return (
    value instanceof Map &&
    [...value].every(([name, data]) => typeof name === "string" && data instanceof Uint8Array)
  );
}

/** `lost` gets each file there is no room for, and gives up each that has a
 *  place now. One that is too large by itself stays as it was. */
function edited(files: Files, edits: Edits, lost: Set<string>): Files {
  const next = new Map(files);
  for (const [name, data] of edits) {
    if (data && data.length > MAX_BYTES) {
      lost.add(name);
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
    lost.add(name);
    bytes -= data.length;
  }
  return next;
}

/** Make `edits` in the store and answer with what it then holds. One
 *  transaction, so two tabs never undo each other's; null without a store. */
async function store(edits: Edits, lost: Set<string>): Promise<Files | null> {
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
 * `tell` hears the names of the files that found no room.
 */
export function keepWrittenFiles(
  machine: RefObject<Pick<WorkingSetMachine, "uploadVfsFile">>,
  staged: () => Record<string, string>,
  readHome: () => Promise<void>,
  tell: (names: string) => void,
): WrittenFiles & KeptFiles {
  let kept: Files = new Map();
  const unsaved: Edits = new Map();
  /** What this run wrote, and what found no room; the next run that writes
   *  starts the second one over, so there is time to read it. */
  const wroteNow = new Set<string>();
  const lost = new Set<string>();
  let isNewRun = false;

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
        kept = edited(files, unsaved, lost);
        tell([...lost].join(", "));
      }));

  const change = (name: string, data: Uint8Array | null) => {
    kept = edited(kept, new Map([[name, data]]), lost);
    // To the end, where the newest is.
    unsaved.delete(name);
    unsaved.set(name, data);
  };

  const isStaged = (name: string) => Object.hasOwn(staged(), name);
  /** The newest first, should the machine not have room for them all. */
  const upload = () => {
    for (const [name, data] of [...kept].reverse()) {
      if (!isStaged(name)) machine.current.uploadVfsFile(name, data, true);
    }
  };

  const ready = async () => {
    const now = Date.now();
    askedAt ??= now;
    const patience = askedAt + PATIENCE_MS - now;
    await Promise.race([
      Promise.all([sync(), readHome()]),
      new Promise((resolve) => setTimeout(resolve, patience)),
    ]);
  };

  // Listed before the first run.
  void ready().then(upload);
  return {
    ready,
    wrote(files) {
      if (isNewRun) lost.clear();
      isNewRun = false;
      for (const [name, data] of files) {
        wroteNow.add(name);
        if (!isStaged(name)) change(name, data);
      }
      tell([...lost].join(", "));
      if (unsaved.size) void sync();
    },
    remove(name) {
      change(name, null);
      void sync();
    },
    putBack() {
      wroteNow.clear();
      isNewRun = true;
      upload();
    },
    isFromBefore: (name) => !isStaged(name) && !wroteNow.has(name),
  };
}
