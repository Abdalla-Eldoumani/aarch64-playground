"use client";

import { useCallback, type RefObject } from "react";
import type { EmulatorBackend } from "@/lib/emulator/backend";
import type { LintWarning } from "@/lib/emulator/emulator-state";
import type { WrittenFile } from "@/lib/emulator/file-data";
import type { AssembleResultPayload, StateSnapshot } from "@/lib/worker/protocol";

export interface BackendPassthroughs {
  /** Both resolve once the machine has the input. */
  pushStdin: (s: string, interactive?: boolean) => Promise<unknown>;
  closeStdin: () => Promise<unknown>;
  setSnapshotsPaused: (paused: boolean) => void;
  setRealTime: (on: boolean) => void;
  setWindowSize: (cols: number, rows: number) => void;
  lint: (source: string) => Promise<LintWarning[]>;
  uploadVfsFile: (path: string, data: Uint8Array) => void;
  putFilesBack: (files: WrittenFile[]) => void;
  readVfsFile: (path: string) => Promise<Uint8Array>;
  readMemory: (addr: number, len: number) => Promise<Uint8Array>;
  deleteVfsFile: (path: string) => Promise<boolean>;
  resolveLabel: (name: string) => Promise<number | null>;
  m4Expand: (
    source: string,
  ) => Promise<{ success: boolean; text?: string; error?: string; error_line?: number } | null>;
  tryBuild: (source: string, object: boolean) => Promise<AssembleResultPayload>;
  /** Resolves with the moment the machine saved. */
  saveState: (name: string) => Promise<StateSnapshot | undefined>;
  deleteState: (name: string) => void;
}

/**
 * The hub methods that only forward to the backend behind a null check:
 * stdin, the virtual files, saved states, and tool queries. They keep no
 * state (results reach React through the snapshot listener); anything that
 * touches hub state, such as loadState or clearConsole, lives with that
 * state instead.
 */
export function useBackendPassthroughs(
  backendRef: RefObject<EmulatorBackend | null>,
): BackendPassthroughs {
  // `interactive` is the console box's typed line, which the machine echoes
  // as a read consumes it. Every other caller is a redirect (seeds, a `<`
  // file, the terminal pane, which already echoes what it drew) and leaves
  // it off.
  const pushStdin = useCallback(
    async (s: string, interactive?: boolean) => backendRef.current?.pushStdin(s, interactive),
    [backendRef],
  );

  const closeStdin = useCallback(async () => backendRef.current?.closeStdin(), [backendRef]);

  // Live terminal sessions pause the step-back ring, since stepping back
  // mid-session has no meaning. The drive resumes it when it stands down.
  const setSnapshotsPaused = useCallback(
    (paused: boolean) => {
      const backend = backendRef.current;
      if (!backend) return;
      void backend.setSnapshotsPaused(paused);
    },
    [backendRef],
  );

  // Live terminal sessions also wait out every sleep in real time, so the
  // machine gives a paced program the four-hour refund caps.
  const setRealTime = useCallback(
    (on: boolean) => {
      const backend = backendRef.current;
      if (!backend) return;
      void backend.setRealTime(on);
    },
    [backendRef],
  );

  // The terminal pane's size for TIOCGWINSZ, while the pane drives a program.
  const setWindowSize = useCallback(
    (cols: number, rows: number) => {
      const backend = backendRef.current;
      if (!backend) return;
      void backend.setWindowSize(cols, rows);
    },
    [backendRef],
  );

  const lint = useCallback(
    async (source: string): Promise<LintWarning[]> => {
      const backend = backendRef.current;
      if (!backend) return [];
      try {
        return await backend.lint(source);
      } catch {
        // Advisory only: a lint failure must never surface as a problem.
        return [];
      }
    },
    [backendRef],
  );

  const uploadVfsFile = useCallback(
    (path: string, data: Uint8Array) => {
      const backend = backendRef.current;
      if (!backend) return;
      void backend.uploadVfsFile(path, data);
    },
    [backendRef],
  );

  const putFilesBack = useCallback(
    (files: WrittenFile[]) => void backendRef.current?.putFilesBack(files),
    [backendRef],
  );

  const readVfsFile = useCallback(
    async (path: string) => {
      const backend = backendRef.current;
      if (!backend) return new Uint8Array();
      return backend.readVfsFile(path);
    },
    [backendRef],
  );

  const readMemory = useCallback(
    async (addr: number, len: number) => {
      const backend = backendRef.current;
      if (!backend) return new Uint8Array();
      return backend.getMemory(addr, len);
    },
    [backendRef],
  );

  const deleteVfsFile = useCallback(
    async (path: string) => {
      const backend = backendRef.current;
      if (!backend) return false;
      const result = await backend.deleteVfsFile(path);
      return result.removed;
    },
    [backendRef],
  );

  const resolveLabel = useCallback(
    async (name: string) => {
      const backend = backendRef.current;
      if (!backend) return null;
      return backend.resolveLabel(name);
    },
    [backendRef],
  );

  const m4Expand = useCallback(
    async (source: string) => {
      const backend = backendRef.current;
      if (!backend) return null;
      return backend.m4Expand(source);
    },
    [backendRef],
  );

  const tryBuild = useCallback(
    async (source: string, object: boolean): Promise<AssembleResultPayload> =>
      (await backendRef.current?.tryBuild(source, object)) ??
      { success: false, error: "emulator not loaded", instruction_count: 0 },
    [backendRef],
  );

  const saveState = useCallback(
    async (name: string) => (name ? backendRef.current?.saveState(name) : undefined),
    [backendRef],
  );

  const deleteState = useCallback(
    (name: string) => {
      const backend = backendRef.current;
      if (!backend) return;
      void backend.deleteState(name);
    },
    [backendRef],
  );

  return {
    pushStdin,
    closeStdin,
    setSnapshotsPaused,
    setRealTime,
    setWindowSize,
    lint,
    uploadVfsFile,
    putFilesBack,
    readVfsFile,
    readMemory,
    deleteVfsFile,
    resolveLabel,
    m4Expand,
    tryBuild,
    saveState,
    deleteState,
  };
}
