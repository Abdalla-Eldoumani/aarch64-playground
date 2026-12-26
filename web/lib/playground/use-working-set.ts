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
  /** A run begins with them. */
  begin: () => void;
  remove: (name: string) => void;
  /** Whether the program wrote the file since the last assemble or load. */
  isThisRuns: (name: string) => boolean;
};

/** A program's input seeds: what assemble's machine reset has to put back. */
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
  removeVfsFile: (path: string) => Promise<boolean>;
  /** Install a program handoff's inputs as the seeds every later assemble
   *  re-applies, seeding its files onto the machine now. */
  seedFromPayload: (payload: InputSeeds) => void;
  /** The staged files as assemble puts them back, never what a run wrote. */
  workingFiles: () => Record<string, string>;
  /** Resolves once the student's stored files are among them. */
  readHome: () => Promise<void>;
};

/**
 * Everything a program needs on the machine besides its text. Assembling
 * resets the machine, files and stdin included, so every write goes through
 * stageVfsFile / removeVfsFile to keep the record assemble puts back.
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
  const seedsRef = useRef<InputSeeds>({
    stdin: isHome ? undefined : opts.startStdin,
  });

  const writtenRef = useRef<WrittenFiles | null>(null);
  // In one message: the machine answers each with a whole snapshot to draw.
  const putBack = useCallback(() => {
    const enc = new TextEncoder();
    const staged = Object.entries(seedsRef.current.vfs ?? {}).map(
      ([name, body]): WrittenFile => [name, enc.encode(body)],
    );
    const files = [...staged, ...(writtenRef.current?.files() ?? [])];
    if (files.length > 0) machine.current.putFilesBack(files);
  }, [machine]);
  const applySeeds = useCallback(() => {
    const seeds = seedsRef.current;
    if (seeds.stdin) machine.current.pushStdin(seeds.stdin);
    writtenRef.current?.begin();
    putBack();
  }, [machine, putBack]);

  // The store keeps one whole set, so a write before the stored files are
  // read back would replace them with only this tab's; it waits for the read.
  const storeReadRef = useRef(false);
  const writeHeldRef = useRef(false);
  const persistWorkingSet = useCallback(() => {
    if (!isHome) return;
    if (!storeReadRef.current) {
      writeHeldRef.current = true;
      return;
    }
    void savePersistedVfs(seedsRef.current.vfs ?? {});
  }, [isHome]);

  const stageVfsFile = useCallback(
    (name: string, data: Uint8Array | string) => {
      const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
      const body = typeof data === "string" ? data : new TextDecoder().decode(data);
      seedsRef.current.vfs = { ...(seedsRef.current.vfs ?? {}), [name]: body };
      machine.current.uploadVfsFile(name, bytes);
      persistWorkingSet();
    },
    [machine, persistWorkingSet],
  );

  const removeVfsFile = useCallback(
    async (path: string) => {
      if (seedsRef.current.vfs && path in seedsRef.current.vfs) {
        const next = { ...seedsRef.current.vfs };
        delete next[path];
        seedsRef.current.vfs = next;
      }
      const removed = await machine.current.deleteVfsFile(path);
      // Now, when all that a program wrote to it before has come.
      writtenRef.current?.remove(path);
      persistWorkingSet();
      return removed;
    },
    [machine, persistWorkingSet],
  );

  const seedFromPayload = useCallback(
    (payload: InputSeeds) => {
      const workingVfs = isHome
        ? { ...(seedsRef.current.vfs ?? {}), ...(payload.vfs ?? {}) }
        : payload.vfs;
      seedsRef.current = {
        stdin: isHome ? undefined : payload.stdin,
        vfs: workingVfs,
      };
      // Seed the VFS now so the console's file list shows the program's
      // fixtures immediately; assemble re-seeds after its machine reset.
      putBack();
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
          seedsRef.current.vfs = { ...files, ...(seedsRef.current.vfs ?? {}) };
          putBack();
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
    removeVfsFile,
    seedFromPayload,
    workingFiles,
    readHome,
  };
}
