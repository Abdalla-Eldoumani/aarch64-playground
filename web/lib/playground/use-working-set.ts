"use client";

import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import type { WrittenFile } from "@/lib/emulator/file-data";
import { loadPersistedVfs, savePersistedVfs } from "@/lib/playground/vfs-persist";

/** The slice of the emulator hub the working set drives. */
export type WorkingSetMachine = {
  pushStdin: (text: string) => void;
  uploadVfsFile: EmulatorState["uploadVfsFile"];
  putFilesBack: EmulatorState["putFilesBack"];
  deleteVfsFile: (path: string) => Promise<boolean>;
};

/** The files programs wrote themselves, which only the full surface keeps
 *  (written-files). */
export type WrittenFiles = {
  /** What a run finds beside the staged files. */
  files: () => WrittenFile[];
  /** The same, as a run begins with them. */
  begin: () => WrittenFile[];
  /** What the terminal's cp makes of one, and mv, which takes it `from` there; false when it is too large to be kept so. */
  put: (name: string, data: Uint8Array, from?: string) => boolean;
  /** The one in the folder now, as this tab knows it. */
  version: (name: string) => Uint8Array | undefined;
  /** `rm` takes any, another tab's too when the student saw one of that name,
   *  and mv only the version it moved. False when there is none. */
  remove: (name: string, which: Uint8Array | "any" | undefined, wasSeen: boolean) => boolean;
  /** Told the student's own files that the store hands out late: whether a run has begun without them. */
  areLate: (names: string[]) => boolean;
  /** Whether the machine shows a loaded save or bookmark. */
  isOlder: () => boolean;
  /** Why the machine's file may not be copied, or moved, in the folder, or null. */
  whyNot: (name: string, isMoved: boolean) => string | null;
  /** The student's own files that the browser did not store, or that are over its limit. */
  ownUnstored: (names: string[], isOver: boolean) => void;
  /** Whether the program wrote the file since the last assemble or load. */
  isThisRuns: (name: string) => boolean;
};

/** A program's input seeds, as its handoff brings them. */
export type InputSeeds = {
  stdin?: string;
  vfs?: Record<string, string>;
};

export type WorkingSet = {
  /** Re-apply the seeds after an assemble (which resets the whole machine). */
  applySeeds: () => void;
  /** Filled in by the full surface. */
  writtenRef: RefObject<WrittenFiles | null>;
  /** Mirror the working file set into the store, if this surface has one,
   *  once the stored files have been read back. */
  persistWorkingSet: () => void;
  /** The one write path for a user-created file (upload, redirect, fixture). */
  stageVfsFile: (name: string, data: Uint8Array | string) => void;
  /** The terminal's `cp`: a copy of a program's file is a program's, byte for
   *  byte, and one of the student's own is theirs. */
  copyVfsFile: (from: string, to: string, data: Uint8Array, isMoved?: boolean) => void;
  /** `rm`, or the end of an `mv`. */
  removeVfsFile: (path: string, isMoved?: boolean) => Promise<boolean>;
  /** Install a program handoff's inputs as the seeds every later assemble
   *  re-applies, seeding its files onto the machine now. */
  seedFromPayload: (payload: InputSeeds) => void;
  /** The staged files as assemble puts them back, never what a run wrote. */
  workingFiles: () => Record<string, Uint8Array>;
  /** Resolves once the student's stored files are among them. */
  readHome: () => Promise<void>;
};

/**
 * Everything a program needs on the machine besides its text. Assembling
 * resets the machine, files and stdin included, so every write goes through
 * stageVfsFile / removeVfsFile to keep the record assemble puts back. It
 * holds bytes, as the machine does: text would lose what is not UTF-8.
 *
 * On the full playground (`isHome`) the files are the student's home
 * directory, saved in IndexedDB; a program's fixtures land beside them (over
 * any with the same name), and stdin seeds are dropped so a program that reads
 * input waits for the student instead of answering its own scanf after every
 * assemble. Embeds and checkers keep their seeds and replace the files
 * outright: a lesson figure must see exactly its own fixtures.
 */
export function useWorkingSet(opts: {
  isHome: boolean;
  startStdin: string | undefined;
  machine: RefObject<WorkingSetMachine>;
  /** The hub is live; hydration cannot upload before it is. */
  machineLoaded: boolean;
}): WorkingSet {
  const { isHome, machine, machineLoaded } = opts;
  const seedsRef = useRef<{ stdin?: string; vfs?: Record<string, Uint8Array> }>({
    stdin: isHome ? undefined : opts.startStdin,
  });

  const writtenRef = useRef<WrittenFiles | null>(null);
  // In one message: the machine answers each with a whole snapshot to draw.
  const putBack = useCallback(
    (written: WrittenFile[] = []) => {
      const files = [...Object.entries(seedsRef.current.vfs ?? {}), ...written];
      if (files.length > 0) machine.current.putFilesBack(files);
    },
    [machine],
  );
  const applySeeds = useCallback(() => {
    const seeds = seedsRef.current;
    if (seeds.stdin) machine.current.pushStdin(seeds.stdin);
    putBack(writtenRef.current?.begin());
  }, [machine, putBack]);

  // What changed is told by what the store had, so a write before the stored
  // files are read back waits for the read.
  const storeReadRef = useRef(false);
  const writeHeldRef = useRef(false);
  /** The set as this tab last read or stored it, the one sent last, and the wait for a store that does not answer. */
  const storedRef = useRef<Record<string, Uint8Array>>({});
  const sentRef = useRef<Record<string, Uint8Array>>(undefined);
  const savesRef = useRef(Promise.resolve());
  const waitRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const persistWorkingSet = useCallback(() => {
    if (!isHome) return;
    const tell = (isOver: boolean) => {
      const files = seedsRef.current.vfs ?? {};
      const names = Object.keys({ ...storedRef.current, ...files });
      writtenRef.current?.ownUnstored(names.filter((name) => storedRef.current[name] !== files[name]), isOver);
    };
    clearTimeout(waitRef.current);
    waitRef.current = setTimeout(() => tell(false), 1_000);
    if (!storeReadRef.current) {
      writeHeldRef.current = true;
      return;
    }
    // One at a time, each the newest set, so the last word is about that one.
    savesRef.current = savesRef.current.then(async () => {
      const files = seedsRef.current.vfs ?? {};
      if (files === sentRef.current) return;
      sentRef.current = files;
      const outcome = await savePersistedVfs(files, storedRef.current);
      clearTimeout(waitRef.current);
      if (outcome === "stored") storedRef.current = files;
      tell(outcome === "over");
    });
  }, [isHome]);

  const stageVfsFile = useCallback(
    (name: string, data: Uint8Array | string) => {
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
      seedsRef.current.vfs = { ...(seedsRef.current.vfs ?? {}), [name]: bytes };
      machine.current.uploadVfsFile(name, bytes);
      persistWorkingSet();
    },
    [machine, persistWorkingSet],
  );

  /** Stores the set only when it was one of the student's own. */
  const unstage = useCallback(
    (path: string) => {
      const { [path]: body, ...rest } = seedsRef.current.vfs ?? {};
      seedsRef.current.vfs = rest;
      if (body !== undefined) persistWorkingSet();
    },
    [persistWorkingSet],
  );

  const copyVfsFile = useCallback(
    (from: string, to: string, data: Uint8Array, isMoved = false) => {
      // Its place first: a full machine has no room for both.
      if (isMoved) void machine.current.deleteVfsFile(from);
      const isTheirs = Object.hasOwn(seedsRef.current.vfs ?? {}, from);
      if (isTheirs || !writtenRef.current?.put(to, data, isMoved ? from : undefined)) {
        stageVfsFile(to, data);
        return;
      }
      machine.current.uploadVfsFile(to, data);
      unstage(to);
    },
    [machine, stageVfsFile, unstage],
  );

  const removeVfsFile = useCallback(
    async (path: string, isMoved = false) => {
      // Before the wait: the store may tell of another tab's newer one meanwhile.
      const which = isMoved ? writtenRef.current?.version(path) : "any";
      const wasTheirs = Object.hasOwn(seedsRef.current.vfs ?? {}, path);
      unstage(path);
      const wasThere = (await machine.current.deleteVfsFile(path)) || wasTheirs;
      // Now, when all that a program wrote to it before has come.
      return writtenRef.current?.remove(path, which, wasThere) ?? wasThere;
    },
    [machine, unstage],
  );

  const seedFromPayload = useCallback(
    (payload: InputSeeds) => {
      const enc = new TextEncoder();
      const own =
        payload.vfs &&
        Object.fromEntries(Object.entries(payload.vfs).map(([name, body]) => [name, enc.encode(body)]));
      const workingVfs = isHome ? { ...(seedsRef.current.vfs ?? {}), ...own } : own;
      seedsRef.current = {
        stdin: isHome ? undefined : payload.stdin,
        vfs: workingVfs,
      };
      // Seed the VFS now so the console's file list shows the program's
      // fixtures immediately; assemble re-seeds after its machine reset.
      putBack(writtenRef.current?.files());
      persistWorkingSet();
    },
    [isHome, persistWorkingSet, putBack],
  );

  // Rehydrate the home directory once the hub is live: the persisted files
  // sit underneath anything a boot handoff (share link, bundle, example)
  // already staged, so a link's fixtures win their name collisions, and a
  // write held for the read is made with the merged set. Runs once per
  // mount; embed and checker chromes never touch the store.
  const homeReadRef = useRef<Promise<void>>(undefined);
  const readHome = useCallback(
    () =>
      (homeReadRef.current ??= loadPersistedVfs()
        .then((files) => {
          if (!files || Object.keys(files).length === 0) return;
          storedRef.current = files;
          const staged = seedsRef.current.vfs ?? {};
          const added = Object.keys(files).filter((name) => !Object.hasOwn(staged, name));
          seedsRef.current.vfs = { ...files, ...staged };
          if (!writtenRef.current?.areLate(added)) putBack();
        })
        .finally(() => {
          storeReadRef.current = true;
          if (writeHeldRef.current) persistWorkingSet();
        })),
    [putBack, persistWorkingSet],
  );
  useEffect(() => {
    if (isHome && machineLoaded) void readHome();
  }, [isHome, machineLoaded, readHome]);

  const workingFiles = useCallback(() => seedsRef.current.vfs ?? {}, []);

  return {
    applySeeds,
    writtenRef,
    persistWorkingSet,
    stageVfsFile,
    copyVfsFile,
    removeVfsFile,
    seedFromPayload,
    workingFiles,
    readHome,
  };
}
