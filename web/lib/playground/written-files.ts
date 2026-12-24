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
import type { WrittenFile } from "@/lib/emulator/file-data";
import type { WorkingSetMachine, WrittenFiles } from "@/lib/playground/use-working-set";
import { openDb, STORE } from "@/lib/playground/vfs-db";

const KEY = "written-files";
/** Past these the file written longest ago goes first. Half the files the
 *  machine holds and a quarter of its bytes, so a program has room for more. */
const MAX_FILES = 16;
const MAX_BYTES = 1024 * 1024;
/** A store that never answers must not hold every run up. */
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

function edited(files: Files, edits: Edits): Files {
  const next = new Map(files);
  for (const [name, data] of edits) {
    next.delete(name);
    if (data && data.length <= MAX_BYTES) next.set(name, data);
  }
  let bytes = 0;
  for (const data of next.values()) bytes += data.length;
  for (const [name, data] of next) {
    if (next.size <= MAX_FILES && bytes <= MAX_BYTES) break;
    next.delete(name);
    bytes -= data.length;
  }
  return next;
}

/** Make `edits` in the store and answer with what it then holds. One
 *  transaction, so two tabs never undo each other's; null without a store. */
async function store(edits: Edits): Promise<Files | null> {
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
        files = edited(isFiles(read.result) ? read.result : new Map(), edits);
        if (edits.size) all.put(files, KEY);
      };
      tx.oncomplete = () => done(files);
      tx.onerror = tx.onabort = () => done(null);
    } catch {
      done(null);
    }
  });
}

const isSame = (a: Uint8Array | undefined, b: Uint8Array): boolean =>
  a?.length === b.length && a.every((byte, i) => byte === b[i]);

export function keepWrittenFiles(
  machine: RefObject<Pick<WorkingSetMachine, "uploadVfsFile" | "deleteVfsFile">>,
  staged: () => Record<string, string>,
): WrittenFiles & { wrote: (files: WrittenFile[]) => void } {
  let kept: Files = new Map();
  const unsaved: Edits = new Map();

  // One at a time, so what is written last is stored last.
  let last = Promise.resolve();
  const sync = () => {
    last = last.then(async () => {
      const sent = new Map(unsaved);
      const files = await store(sent);
      if (!files) return;
      for (const [name, data] of sent) {
        if (unsaved.get(name) === data) unsaved.delete(name);
      }
      kept = edited(files, unsaved);
    });
    return last;
  };

  const change = (name: string, data: Uint8Array | null) => {
    kept = edited(kept, new Map([[name, data]]));
    // To the end, where the newest is.
    unsaved.delete(name);
    unsaved.set(name, data);
  };

  const isStaged = (name: string) => Object.hasOwn(staged(), name);
  /** The newest first, should the machine not have room for them all. */
  const upload = (files: [string, Uint8Array][]) => {
    for (const [name, data] of files.reverse()) if (!isStaged(name)) machine.current.uploadVfsFile(name, data);
  };

  void sync();
  return {
    wrote(files) {
      for (const [name, data] of files) if (!isStaged(name)) change(name, data);
      if (unsaved.size) void sync();
    },
    remove(name) {
      change(name, null);
      void sync();
    },
    async putBack() {
      // At once, for a press on run right after; then what another tab has changed since.
      const had = kept;
      upload([...had]);
      await Promise.race([sync(), new Promise((r) => setTimeout(r, PATIENCE_MS))]);
      upload([...kept].filter(([name, data]) => !isSame(had.get(name), data)));
      for (const name of had.keys()) if (!kept.has(name) && !isStaged(name)) void machine.current.deleteVfsFile(name);
    },
  };
}
