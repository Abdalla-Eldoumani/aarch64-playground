/**
 * The files programs write themselves, on the full playground. The rule is the
 * server's: there is one folder, and a file a program writes stays in it for
 * every later run, after an edit, for any other program, after a reload and in
 * another tab, until `rm` removes it. A name the student put there (an upload,
 * `>`, an example's own file) is not the program's: every run gets that one
 * back as it was put there (use-working-set).
 *
 * A run works on copies, so one rule guards the folder: a run's file takes the
 * place of the one in the folder only while that is the one the run began
 * with, or wrote itself since. It is not when the run was built before another
 * window's run, when the store answered late, when the machine had no room for
 * the file, or when the machine shows a save. `applied` asks it, and what is
 * not kept, or did not reach the machine, is named with its reason.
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
 *  the first one that asked: a store that never does costs one wait. A file
 *  that waits longer for it is named. */
const PATIENCE_MS = 1_000;

/** Why files are not kept, or not on the machine, in the console's words. */
type Reason = (names: string) => string;
const NO_ROOM: Reason = (names) =>
  `not kept for the next run: ${names}. Of the files programs write, the last 16 stay, 1 MiB together; a larger one stays as it last fit.`;
const OLDER: Reason = (names) =>
  `not kept for the next run: ${names}. Once a save or a bookmark is loaded, files stay as they were until the next assemble.`;
const CHANGED: Reason = (names) =>
  `not kept for the next run: ${names}. A program in another tab has written there since this one was assembled.`;
const STAYS: Reason = (names) =>
  `still in your folder: ${names}. A program has written there since.`;
const YOURS: Reason = (names) =>
  `not kept for the next run: ${names}. You put it there, so every run gets it as you did.`;
const LATE: Reason = (names) =>
  `not there for this run: ${names}. The browser's storage answered after the program had started. What this run writes there is not kept.`;
const CROWDED: Reason = (names) =>
  `not there for this run: ${names}. A program has room for 32 files, 4 MiB together, and your own come first. What this run writes there is not kept.`;
const UNSTORED: Reason = (names) =>
  `not stored: ${names}. The browser's storage is full or closed to this page, so a reload brings back what was there before.`;
const OVER: Reason = (names) =>
  `not stored: ${names}. The browser keeps 4 MiB of your own files, so a reload brings back what was there before.`;
type Lost = Map<string, Reason>;

/** Oldest first. */
type Files = Map<string, Uint8Array>;

/** What this tab changed that the store does not have yet. */
type Edit = {
  /** None for a removal. */
  data?: Uint8Array;
  /** The one it may take the place of. What the student does on purpose, an
   *  `rm` or a `cp` over it, takes any. */
  base?: Uint8Array | "any";
};
type Edits = Map<string, Edit>;

const isSame = (a?: Uint8Array, b?: Uint8Array): boolean =>
  a === b || (a?.length === b?.length && !!a?.every((byte, i) => byte === b?.[i]));

function isFiles(value: unknown): value is Files {
  return (
    value instanceof Map &&
    [...value].every(([name, data]) => typeof name === "string" && data instanceof Uint8Array)
  );
}

/** `files` after `edits`, and each name that did not go in or had to go. */
function applied(files: Files, edits: Edits): { next: Files; lost: Lost } {
  const next = new Map(files);
  const lost: Lost = new Map();
  for (const [name, { data, base }] of edits) {
    const now = files.get(name);
    if (now && base !== "any" && !isSame(now, base) && !isSame(now, data)) {
      lost.set(name, data ? CHANGED : STAYS);
      continue;
    }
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
  return { next, lost };
}

/** Make `edits` in the store and answer with what it held, and with what it
 *  holds now. One transaction, so two tabs never undo each other's; null when
 *  there is no store, or none that takes them. */
async function store(edits: Edits): Promise<({ before: Files } & ReturnType<typeof applied>) | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    let answer: Awaited<ReturnType<typeof store>> = null;
    const done = (said: typeof answer) => {
      db.close();
      resolve(said);
    };
    try {
      const tx = db.transaction(STORE, edits.size ? "readwrite" : "readonly");
      const all = tx.objectStore(STORE);
      const read = all.get(KEY);
      read.onsuccess = () => {
        const before: Files = isFiles(read.result) ? read.result : new Map();
        answer = { before, ...applied(before, edits) };
        if (edits.size) all.put(answer.next, KEY);
      };
      tx.oncomplete = () => done(answer);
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
  staged: () => Record<string, Uint8Array>,
  readHome: () => Promise<void>,
  tell: (notKept: string) => void,
): WrittenFiles & KeptFiles {
  /** The store as it last answered, and what it does not have yet. */
  let stored: Files = new Map();
  const unsaved: Edits = new Map();
  /** The folder as this tab has it. */
  const folder = () => applied(stored, unsaved).next;
  const isStaged = (name: string) => Object.hasOwn(staged(), name);

  /** The files of the run on the machine: as it began with them, and as it has
   *  written them since. */
  const has: Files = new Map();
  const wroteNow = new Set<string>();
  let hasRun = false;
  let isOlder = false;
  /** Whether the store has answered since the last assemble asked it, and what
   *  a run began with that did not wait for the answer. */
  let isRead = false;
  let early: Files | null = null;

  const lost: Lost = new Map();
  /** What the store does not have, of the programs' files and of the student's own. */
  let unstored: string[] = [];
  let own: Lost = new Map();
  const lose = (name: string, why: Reason) => {
    const was = lost.get(name);
    // Why the run did not have it says more than that the folder's is another.
    lost.set(name, why === CHANGED && (was === LATE || was === CROWDED) ? was : why);
    old.delete(name);
  };
  /** Named before the last press on assemble, so there was time to read it: it
   *  goes once the new run writes or lacks a file. */
  const old = new Set<string>();
  let isNewRun = false;
  const fresh = () => {
    if (!isNewRun) return;
    isNewRun = false;
    for (const name of old) lost.delete(name);
  };
  const say = () => {
    const names = new Map<Reason, Set<string>>();
    const waiting = unstored.map((name) => [name, UNSTORED] as const);
    for (const [name, why] of [...lost, ...waiting, ...own]) names.set(why, (names.get(why) ?? new Set()).add(name));
    tell([...names].map(([why, its]) => why([...its].join(", "))).join(" "));
  };

  // One at a time, so what is written last is stored last. One that waits for
  // its turn takes everything written until then.
  let last = Promise.resolve();
  let next: Promise<void> | null = null;
  let askedAt: number | null = null;
  let wait: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    wait ??= setTimeout(() => {
      wait = undefined;
      unstored = [...unsaved.keys()];
      say();
    }, PATIENCE_MS);
  };
  const sync = () => {
    arm();
    return (next ??= last =
      last.then(async () => {
        next = null;
        arm();
        const sent = new Map(unsaved);
        const answer = await store(sent);
        // A store that takes nothing may still hand out what it has.
        const seen = answer ?? (sent.size ? await store(new Map()) : null);
        clearTimeout(wait);
        wait = undefined;
        askedAt = null;
        if (seen) {
          stored = seen.next;
          isRead = true;
        }
        for (const [name, edit] of answer ? sent : []) {
          const newer = unsaved.get(name);
          if (newer === edit) unsaved.delete(name);
          // What this tab wrote meanwhile follows on it.
          else if (newer && newer.base !== "any" && !answer?.lost.has(name)) newer.base = edit.data;
        }
        const out = answer?.lost ?? applied(stored, unsaved).lost;
        for (const [name, { data }] of answer ? [] : [...unsaved]) {
          const why = out.get(name);
          // One that can never go in, or has nothing to take away.
          if (why === CHANGED || why === STAYS || (!data && !stored.has(name))) unsaved.delete(name);
        }
        unstored = [...unsaved.keys()].filter((name) => !answer || unstored.includes(name));
        for (const [name, why] of out) lose(name, why);
        if (seen && early) {
          fresh();
          for (const [name, data] of seen.before) {
            const isRemoved = (sent.get(name) ?? unsaved.get(name))?.base === "any";
            if (!isRemoved && !isStaged(name) && !isSame(data, early.get(name))) lose(name, LATE);
          }
          early = null;
        }
        say();
      }));
  };

  const change = (name: string, edit: Edit) => {
    // To the end, where the newest is.
    unsaved.delete(name);
    unsaved.set(name, edit);
    if (edit.data) has.set(name, edit.data);
    else has.delete(name);
  };
  /** What the student does in the terminal. */
  const command = (name: string, edit: Edit) => {
    change(name, edit);
    lost.delete(name);
    say();
    void sync();
  };
  /** The one in the store that the folder's follows on, or is. */
  const baseOf = (name: string) => (unsaved.has(name) ? unsaved.get(name)?.base : folder().get(name));
  /** What a program does: the rule, before the store asks it again. */
  const write = (name: string, data: Uint8Array) => {
    const now = folder().get(name);
    if (now && !isSame(now, has.get(name))) lose(name, CHANGED);
    else if (data.length > MAX_BYTES) lose(name, NO_ROOM);
    else {
      change(name, { data, base: baseOf(name) });
      if (lost.get(name) === NO_ROOM) lost.delete(name);
    }
  };

  /** The newest first, should the machine not have room for them all. */
  const files = () => [...folder()].reverse().filter(([name]) => !isStaged(name));

  const ready = async () => {
    const now = Date.now();
    askedAt ??= now;
    isRead = false;
    for (const name of lost.keys()) old.add(name);
    const patience = askedAt + PATIENCE_MS - now;
    await Promise.race([
      Promise.all([sync(), readHome()]),
      new Promise((resolve) => setTimeout(resolve, patience)),
    ]);
  };

  // Listed before the first run.
  void ready().then(() => {
    if (!hasRun && files().length > 0) machine.current.putFilesBack(files());
  });
  return {
    ready,
    files,
    begin() {
      isOlder = false;
      hasRun = isNewRun = true;
      wroteNow.clear();
      has.clear();
      for (const [name, data] of files()) has.set(name, data);
      early = isRead ? null : new Map(has);
      return files();
    },
    wrote(written) {
      fresh();
      for (const [name, data] of written) {
        wroteNow.add(name);
        if (isStaged(name)) lose(name, YOURS);
        else if (isOlder) lose(name, OLDER);
        else write(name, data);
      }
      say();
      if (unsaved.size) void sync();
    },
    refused(names) {
      fresh();
      for (const name of names) {
        has.delete(name);
        lose(name, CROWDED);
      }
      say();
    },
    older() {
      isOlder = hasRun = true;
    },
    ended() {
      isOlder = hasRun = false;
    },
    cleared() {
      lost.clear();
      say();
    },
    isOlder: () => isOlder,
    whyNot(name, isMoved) {
      if (isOlder) return "this one is from the save or the bookmark, and the later one stays. Assemble first";
      const now = folder().get(name);
      if (!isMoved || !hasRun || !now || isStaged(name) || isSame(now, has.get(name))) return null;
      return "this run did not begin with the one in your folder, which stays. cp keeps this one under another name";
    },
    put(name, data, from) {
      if (data.length > MAX_BYTES) return false;
      // Both in one edit, or the folder holds the file twice and lets another go for it.
      if (from) change(from, { base: baseOf(from) });
      command(name, { data, base: "any" });
      return true;
    },
    version: (name) => folder().get(name),
    remove(name, which, wasSeen) {
      const edit = unsaved.get(name);
      // Not the folder's word: one that had to go here may still be in the store.
      if (!wasSeen && (edit ? !edit.data : !stored.has(name))) return false;
      if (which === "any" || !edit) command(name, { base: which });
      // Else the program has written there again, and that one stays.
      else if (isSame(edit.data, which)) command(name, { base: edit.base });
      return true;
    },
    areLate(names) {
      if (!hasRun) return false;
      fresh();
      for (const name of names) lose(name, LATE);
      say();
      return true;
    },
    ownUnstored(names, isOver) {
      own = new Map(names.map((name) => [name, isOver ? OVER : UNSTORED]));
      say();
    },
    isThisRuns: (name) => wroteNow.has(name),
  };
}
