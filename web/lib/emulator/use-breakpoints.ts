"use client";

import { useCallback, useRef, useState, type RefObject } from "react";
import type { EmulatorBackend } from "@/lib/emulator/backend";
import { isEmptyLineMap, lineToAddrFromMap, type LineMap } from "@/lib/emulator/line-map";
import { sourceLineToInstrIndex } from "@/lib/emulator/source-lines";
import type { ProgramFiles } from "@/lib/playground/file-map";

export interface Breakpoints {
  /** The gutter lines carrying a dot. */
  breakpoints: Set<number>;
  /** False where no stop is possible: no instruction at or after the line.
   *  A text ahead of its build keeps the dot, and the build has the word. */
  toggleBreakpoint: (line: number, isAhead?: boolean) => boolean;
  remapBreakpoints: (remap: (line: number) => number | null) => void;
  clearAllBreakpoints: () => void;
  setBreakpointAddress: (addr: number) => Promise<void>;
  /** Leaves the stop when a gutter dot is on the same instruction. */
  clearBreakpointAddress: (addr: number) => Promise<void>;
  /** Where the terminal keeps `gdb b`'s breakpoints for this machine. */
  gdbLabels: RefObject<GdbLabels | null>;
  /** The instruction a line stands for: its own, or the next one after a
   *  label, blank or comment line; null past the last. */
  resolveBreakpointAddr: (line: number) => number | null;
  /**
   * Re-key the gutter dots through a fresh assembly's line map. The CPU
   * deliberately keeps its address set across an assemble, but those
   * addresses belong to the previous assembly of possibly different
   * source, so they are cleared and re-armed from the surviving lines.
   * Resolves the lines that had no instruction at or after them, in order.
   */
  rekeyAfterAssemble: (params: RekeyOf) => Promise<number[]>;
  /** Drops the dots that `keepsStrays` left where nothing runs, and answers with their lines. */
  dropStrays: () => number[];
}

interface RekeyOf {
  base: number;
  source: string;
  map: LineMap;
  /** The student is typing: a dot with nothing to stop at yet stays. */
  keepsStrays: boolean;
}

/**
 * `gdb b`'s breakpoints, which the terminal keeps by label. gdb sets a
 * breakpoint again by name when the program restarts, so the hub calls
 * `assembled` once the editor's assemble has re-armed the gutter. It calls
 * `cleared` when another program drops every breakpoint, and with an
 * address when the last gutter dot on that instruction goes, as gdb's
 * `clear` deletes every breakpoint on a line.
 */
export interface GdbLabels {
  assembled(): Promise<void>;
  cleared(addr?: number): void;
}

/**
 * Breakpoints in both of their forms: the editor LINES a student clicked
 * and the CPU ADDRESSES those lines resolve to. The two are not 1:1 (labels,
 * blanks, and comments forward-resolve to the next instruction), so the
 * address set is kept keyed by the lines sharing it, and a CPU breakpoint is
 * cleared only when the last of its dots goes.
 */
export function useBreakpoints({
  backendRef,
  lineMapRef,
  programRef,
  programLoadedRef,
  codeBase,
}: {
  backendRef: RefObject<EmulatorBackend | null>;
  lineMapRef: RefObject<LineMap>;
  programRef: RefObject<{ source: string; workspace: ProgramFiles }>;
  programLoadedRef: RefObject<boolean>;
  codeBase: number;
}): Breakpoints {
  const [breakpoints, setBreakpoints] = useState<Set<number>>(new Set());
  // The same set, readable synchronously: the re-key has to report which
  // dots it dropped, and a state updater runs too late to tell it.
  const linesRef = useRef<Set<number>>(new Set());
  // Which gutter LINES share each armed CPU address.
  const bpLinesByAddrRef = useRef<Map<number, Set<number>>>(new Map());
  const gdbLabels = useRef<GdbLabels | null>(null);

  const commit = useCallback((next: Set<number>) => {
    linesRef.current = next;
    setBreakpoints(next);
  }, []);

  /** An editor line as the machine's program counts it, null when the terminal
   *  built that program and it has no such file. */
  const inProgram = useCallback(
    (line: number) => {
      const { toProgram } = programRef.current.workspace;
      return toProgram ? toProgram(line) : line;
    },
    [programRef],
  );

  // Resolve an editor line to an instruction address via the
  // authoritative reverse map: a breakpoint on a label, blank, or
  // comment line lands on the next real instruction. Fall back to index
  // counting only when the map is empty (bare-metal, already 1:1).
  const resolveBreakpointAddr = useCallback(
    (editorLine: number): number | null => {
      const line = inProgram(editorLine);
      if (line === null) return null;
      const map = lineMapRef.current;
      if (!isEmptyLineMap(map)) {
        return lineToAddrFromMap(line, map);
      }
      const instrIndex = sourceLineToInstrIndex(line, programRef.current.source);
      return instrIndex === null ? null : codeBase + instrIndex * 4;
    },
    [codeBase, inProgram, lineMapRef, programRef],
  );

  const toggleBreakpoint = useCallback(
    (line: number, isAhead = false) => {
      const backend = backendRef.current;
      const next = new Set(linesRef.current);
      const addr = resolveBreakpointAddr(line);
      if (!backend || addr === null) {
        // With a program loaded, a line that resolves nowhere cannot stop
        // anything, and gdb refuses it too ("No line 99 in the current file").
        // Before one is, or the machine itself, in a file the terminal's program does not have, or
        // in a text typed since, nothing resolves yet: the dot is the
        // student's intent, and the assemble's re-key arms or drops it.
        if (!next.delete(line)) {
          if (!isAhead && programLoadedRef.current && inProgram(line) !== null) return false;
          next.add(line);
        }
        commit(next);
        return true;
      }
      const byAddr = bpLinesByAddrRef.current;
      const lines = byAddr.get(addr) ?? new Set<number>();
      if (next.has(line)) {
        next.delete(line);
        lines.delete(line);
        // The CPU breakpoint goes only with the last dot on this
        // instruction.
        if (lines.size === 0) {
          byAddr.delete(addr);
          void backend.clearBreakpoint(addr);
          gdbLabels.current?.cleared(addr);
        } else {
          byAddr.set(addr, lines);
        }
      } else {
        next.add(line);
        if (lines.size === 0) void backend.setBreakpoint(addr);
        lines.add(line);
        byAddr.set(addr, lines);
      }
      commit(next);
      return true;
    },
    [backendRef, inProgram, resolveBreakpointAddr, programLoadedRef, commit],
  );

  const dropStrays = useCallback(() => {
    const isStray = (line: number) => inProgram(line) !== null && resolveBreakpointAddr(line) === null;
    const strays = [...linesRef.current].filter(isStray).sort((a, b) => a - b);
    if (strays.length > 0) commit(new Set([...linesRef.current].filter((line) => !strays.includes(line))));
    return strays;
  }, [commit, inProgram, resolveBreakpointAddr]);

  /** Re-number the gutter lines without touching the CPU: the armed
   *  addresses still describe the program currently in memory, and the
   *  assemble that follows an edit clears and re-arms them all anyway. */
  const remapBreakpoints = useCallback(
    (remap: (line: number) => number | null) => {
      const moved = new Map<number, Set<number>>();
      for (const [addr, lines] of bpLinesByAddrRef.current) {
        const next = new Set<number>();
        for (const line of lines) {
          const to = remap(line);
          if (to != null) next.add(to);
        }
        if (next.size > 0) moved.set(addr, next);
      }
      bpLinesByAddrRef.current = moved;
      const next = new Set<number>();
      for (const line of linesRef.current) {
        const to = remap(line);
        if (to != null) next.add(to);
      }
      commit(next);
    },
    [commit],
  );

  /** Drop every breakpoint, gutter and CPU alike: a different program's
   *  dots and addresses must never survive into this one. */
  const clearAllBreakpoints = useCallback(() => {
    bpLinesByAddrRef.current = new Map();
    commit(new Set());
    gdbLabels.current?.cleared();
    const backend = backendRef.current;
    if (backend) void backend.clearAllBreakpoints();
  }, [backendRef, commit]);

  const setBreakpointAddress = useCallback(
    async (addr: number) => {
      const backend = backendRef.current;
      if (!backend) return;
      await backend.setBreakpoint(addr);
    },
    [backendRef],
  );

  const clearBreakpointAddress = useCallback(
    async (addr: number) => {
      const backend = backendRef.current;
      if (!backend || bpLinesByAddrRef.current.has(addr)) return;
      await backend.clearBreakpoint(addr);
    },
    [backendRef],
  );

  const rekeyAfterAssemble = useCallback(
    async ({ base, source, map, keepsStrays }: RekeyOf) => {
      const backend = backendRef.current;
      if (!backend) return [];
      const mapped = !isEmptyLineMap(map);
      await backend.clearAllBreakpoints();
      // Read after the await: a dot toggled while the clear was in flight
      // belongs to this program too.
      const byAddr = new Map<number, Set<number>>();
      const survivors = new Set<number>();
      const dropped: number[] = [];
      for (const line of linesRef.current) {
        const at = inProgram(line);
        if (at === null) {
          // It waits for a program that has its file.
          survivors.add(line);
          continue;
        }
        const addr = mapped
          ? lineToAddrFromMap(at, map)
          : (() => {
              const idx = sourceLineToInstrIndex(at, source);
              return idx === null ? null : base + idx * 4;
            })();
        if (addr === null) {
          if (keepsStrays) survivors.add(line);
          else dropped.push(line);
          continue;
        }
        survivors.add(line);
        const lines = byAddr.get(addr) ?? new Set<number>();
        if (lines.size === 0) void backend.setBreakpoint(addr);
        lines.add(line);
        byAddr.set(addr, lines);
      }
      bpLinesByAddrRef.current = byAddr;
      commit(survivors);
      return dropped.sort((a, b) => a - b);
    },
    [backendRef, commit, inProgram],
  );

  return {
    breakpoints,
    toggleBreakpoint,
    remapBreakpoints,
    clearAllBreakpoints,
    setBreakpointAddress,
    clearBreakpointAddress,
    gdbLabels,
    resolveBreakpointAddr,
    rekeyAfterAssemble,
    dropStrays,
  };
}
