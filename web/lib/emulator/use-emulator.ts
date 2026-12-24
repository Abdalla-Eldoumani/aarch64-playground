"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { pickBackend, type EmulatorBackend } from "@/lib/emulator/backend";
import { at, clobberNoteTexts, place, wipedFault } from "@/lib/emulator/clobber-note";
import { buildDisassembly, listingLength, type DecodedInstruction } from "@/lib/emulator/disassembly";
import { detectHostedMode } from "@/lib/emulator/emulator";
import type { ProgramLines, ReturnCard } from "@/lib/emulator/frame-cards";
import { callDepth, type FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type {
  AssembleOutcome,
  AssemblyError,
  EmulatorState,
  StepTarget,
} from "@/lib/emulator/emulator-state";
import {
  emptyLineMap,
  isEmptyLineMap,
  parseLineMap,
  lineRange,
  lineToAddrFromMap,
  pcToSourceLineFromMap,
  type LineMap,
} from "@/lib/emulator/line-map";
import type { MemoryRegion } from "@/lib/emulator/memory-map";
import { hasAssemblableContent, pcToSourceLine } from "@/lib/emulator/source-lines";
import { useBackendPassthroughs } from "@/lib/emulator/use-backend-passthroughs";
import { useBreakpoints } from "@/lib/emulator/use-breakpoints";
import { useConsoleOutput } from "@/lib/emulator/use-console-output";
import { useCpuView } from "@/lib/emulator/use-cpu-view";
import { useMemoryCache } from "@/lib/emulator/use-memory-cache";
import { formatSteps } from "@/lib/emulator/format-steps";
import { yieldToEventLoop } from "@/lib/emulator/run-loop";
import { parseArgs } from "@/lib/playground/args";
import { MAX_STDIN_BYTES } from "@/lib/playground/upload-guard";
import type { Workspace } from "@/lib/playground/file-map";
import type { ExternalCall, RunGoal, StateSnapshot } from "@/lib/worker/protocol";

// The hub is the import site every consumer already uses, so the contract
// and the helpers it owns stay reachable from here.
export type { AssembleOutcome, AssemblyError, DecodedInstruction, EmulatorState };
export { indexedInstructionText, stripSourceLines } from "@/lib/emulator/source-lines";
export {
  appendBounded,
  CONSOLE_TRIM_MARKER,
  MAX_CONSOLE_CHARS,
} from "@/lib/emulator/use-console-output";

// The card words, kept once their chunk has come. A stop after a bad return
// waits for them, so its alert lands in the render that ends the run: drawn
// a frame later, the panes jumped up and back, and WebKit reported the
// panel group's resize as a ResizeObserver loop. The chunk is named so its
// bundle budget can glob it; the frames chunk loads it too.
let frameCards: typeof import("@/lib/emulator/frame-cards") | null = null;
const loadFrameCards = () =>
  import(/* webpackChunkName: "frame-cards" */ "@/lib/emulator/frame-cards").then(
    (m) => (frameCards = m),
    () => null,
  );

// One frozen empty list, so an assemble that dropped nothing hands the shell
// the same array and its drop notice does not re-fire.
const NO_LINES: number[] = [];

// How far real time may trail a run's slept time: under one 60 Hz tick, so a
// stall (a hidden tab's throttled timers) is made up by at most this much.
const SLEEP_CARRY_MS = 16;

// x16 and x17 (ip0, ip1) are the linker's scratch registers: the stub a `bl
// printf` runs through writes them, the program does not. Inside a call they
// are left out of the writes, so a stop there never names a value the student
// never wrote.
function withoutCallScratch(snap: StateSnapshot): StateSnapshot {
  if (!snap.externalCall) return snap;
  return { ...snap, changedRegs: snap.changedRegs.filter((i) => i !== 16 && i !== 17) };
}

/** A goal run: where the machine stops, and what the student asked for. */
interface Goal {
  until: RunGoal;
  target: StepTarget;
  /** gdb's n N or s N: the lines still to step, this one included. */
  lines?: number;
}

/** gdb's n or s from where `snap` stands: off its editor line at this call
 *  depth or shallower, and for s also into a call the line makes. */
function lineGoal(target: StepTarget, snap: StateSnapshot, map: LineMap): RunGoal {
  const range = lineRange(Number(BigInt(snap.pc)), map);
  const depth = snap.frames ? callDepth(snap.frames) : undefined;
  return target === "step" ? { range, depth, into: true } : { range, depth };
}

// The same words again would leave a status's text unchanged, so unsaid.
const saying = (text: string) => (last: string | null) => (last === text ? text + " " : text);

/** `start` false holds the worker and the wasm back (an embed frame before it
 *  engages); the backend starts the first render it is true. */
export function useEmulator(start = true): EmulatorState {
  const backendRef = useRef<EmulatorBackend | null>(null);
  const runningRef = useRef(false);
  // Bumped by every run, so a drive woken from a sleep knows whether a newer
  // run has taken over, and by Pause, so input sent before it starts nothing.
  const driveRef = useRef(0);
  // Settled once the run in flight is over, or when none has started yet.
  const runOverRef = useRef<Promise<unknown>>(Promise.resolve());
  const sourceRef = useRef("");
  // The files that source joins: the notes name lines per file.
  const workspaceRef = useRef<Workspace>({ main: "", extras: [] });
  const frameRef = useRef(0);
  // Authoritative linker address -> editor-line map for the current
  // assembly. Empty until the first successful hosted assemble; an empty
  // map signals the legacy source-text line-count fallback (bare-metal,
  // where instruction index and non-label source line are already 1:1).
  const lineMapRef = useRef<LineMap>(emptyLineMap());
  // Live halted flag for the run() guard. The embed and checker call a
  // `run` captured before their awaited assemble, so a state-closure
  // guard would still see the pre-assemble halt and silently skip the
  // run; the ref always reflects the latest snapshot.
  const haltedRef = useRef(false);
  // Run, step, and step back do nothing until an assemble succeeds: an empty
  // machine decodes zeroed memory ("unknown instruction: 0x00000000") and
  // fills the replay ring with steps that never ran. A ref, like haltedRef,
  // so callbacks captured before an awaited assemble see the fresh flag.
  const programLoadedRef = useRef(false);
  // The latest snapshot's canStepBack flag, for the same reason as haltedRef:
  // Back acts on it before a render lands.
  const canStepBackRef = useRef(false);
  // Set when a RUN stopped at a read, so the console's answer can resume it.
  // Every other way the machine moves on clears it.
  const runBlockedRef = useRef(false);
  // A named save's step count, keyed by name: the machine restores its
  // registers and memory, and the counter has to come back with them.
  const savedStepsRef = useRef<Map<string, number>>(new Map());
  const stepCountRef = useRef(0);
  // The latest snapshot whole: a step over reads the call depth from it.
  const snapRef = useRef<StateSnapshot | null>(null);
  // The goal a stopped run had, so the console's answer resumes the same one.
  const goalRef = useRef<Goal | null>(null);
  // The step count a goal run paused at on the 1,000,000-step run chunk: the
  // same goal pressed there goes on to the same depth or line. A step or Back
  // clears it at once, since the count it is checked against lags a render.
  const pausedAtRef = useRef(-1);
  // The step or Back still in flight. A goal waits for it, or it would aim
  // from the snapshot before that step (the worker answers a task later).
  const movingRef = useRef<Promise<unknown>>(Promise.resolve());

  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [isAssembling, setIsAssembling] = useState(false);
  const [isHalted, setIsHalted] = useState(false);
  const [programLoaded, setProgramLoaded] = useState(false);
  const [canStepBack, setCanStepBack] = useState(false);
  const [stepCount, setStepCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // The frames' card an error carries, beside that error's text: any other
  // error replaces the text, and the card no longer applies.
  const [errorCard, setErrorCard] = useState<{ error: string; card: ReturnCard } | null>(null);
  // The error line's words for a long run's pause, so the status can tell
  // a pause from a fault; any later error or clear replaces the text.
  const [pauseText, setPauseText] = useState<string | null>(null);
  const [assemblyErrors, setAssemblyErrors] = useState<AssemblyError[]>([]);
  const [droppedBreakpoints, setDroppedBreakpoints] = useState<number[]>(NO_LINES);
  const [externalCall, setExternalCall] = useState<ExternalCall | null>(null);
  // The last snapshot's call, kept while a run hides it: a run's final
  // snapshot lands before the run is over, so the stop shows it from here.
  const lastCallRef = useRef<ExternalCall | null>(null);
  const [frames, setFrames] = useState<number[] | null>(null);
  const [callCard, setCallCard] = useState<number[] | null>(null);
  const [frameLayout, setFrameLayout] = useState<FrameLayoutPayload | null>(null);
  const frameLayoutRef = useRef<FrameLayoutPayload | null>(null);
  // Why the last goal run stopped, shown at the step count it stopped on until
  // the machine moves: any move sets that to -1, since a count can come back
  // to the number on a machine that never stopped there. The words stay, so
  // the next stop can tell it repeats them.
  const [stop, setStop] = useState<string | null>(null);
  const [stopAt, setStopAt] = useState(-1);
  const programLines = useMemo<ProgramLines>(
    () => ({
      linePlace: (addr) => {
        const line = pcToSourceLineFromMap(addr, lineMapRef.current);
        return line == null ? null : place(line, workspaceRef.current);
      },
      lineAddr: (line) => lineToAddrFromMap(line, lineMapRef.current),
    }),
    [],
  );
  const lineLabel = useCallback((addr: number) => {
    const p = programLines.linePlace(addr);
    return p && at(p);
  }, [programLines]);
  // The clobber note rows the latest snapshot brought: the frames view words
  // a caller reading x19 to x28 at the step that read it.
  const [noteRows, setNoteRows] = useState<number[]>(NO_LINES);
  const [instructions, setInstructions] = useState<DecodedInstruction[]>([]);
  const [codeBase, setCodeBase] = useState(0x400000);
  const [memoryRegions, setMemoryRegions] = useState<MemoryRegion[]>([]);
  const [blocked, setBlocked] = useState(false);
  const [wantsTerminal, setWantsTerminal] = useState(false);
  const wantsTerminalRef = useRef(false);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [hostedMode, setHostedMode] = useState(false);
  const [vfsFiles, setVfsFiles] = useState<string[]>([]);
  const [savedStates, setSavedStates] = useState<string[]>([]);
  // Most-recent snapshot's `(addr, len)` writes. Drives memory-cell
  // diff highlighting in the replay scrubber and MemoryPanel. Cleared
  // whenever a snapshot reports no writes (assemble, reset, or a
  // non-storing step) so stale ranges never linger.
  const [dirtyAddrs, setDirtyAddrs] = useState<Array<[number, number]>>([]);

  const { getMemory, getMemoryMapped, invalidate: invalidateMemory } =
    useMemoryCache(backendRef);
  const {
    stdout,
    stderr,
    appendStdout,
    appendStderr,
    notes,
    appendNotes,
    syncSeen,
    clearScrollback,
    preserveScrollback,
    clearConsole,
    setOutputTap,
  } = useConsoleOutput(backendRef);
  const {
    pushStdin: pushStdinToBackend,
    closeStdin,
    setSnapshotsPaused,
    setRealTime,
    setWindowSize,
    lint,
    uploadVfsFile,
    readVfsFile,
    readMemory,
    deleteVfsFile,
    resolveLabel,
    m4Expand,
    saveState: saveStateToBackend,
    deleteState: deleteStateFromBackend,
  } = useBackendPassthroughs(backendRef);
  const {
    registers,
    sp,
    pc,
    nzcv,
    changedRegs,
    fpRegisters,
    changedFpRegs,
    vectorRegisters,
    currentLine,
    applyRegisters,
    latestSnapRef,
    markCurrentLine,
    pushReplayFrame,
    readReplayFrames,
    resetReplayHistory,
    seekReplay,
    setCurrentLine,
  } = useCpuView();
  const {
    breakpoints,
    toggleBreakpoint,
    remapBreakpoints,
    clearAllBreakpoints,
    setBreakpointAddress,
    clearBreakpointAddress,
    gdbLabels,
    resolveBreakpointAddr,
    rekeyAfterAssemble,
  } = useBreakpoints({ backendRef, lineMapRef, sourceRef, programLoadedRef, codeBase });

  useEffect(() => {
    stepCountRef.current = stepCount;
  }, [stepCount]);

  // Every stdin push lands here too, because the machine keeps only the input
  // no read has consumed yet. Assemble and reset start it over with the
  // machine; the cap bounds a long terminal session's keystrokes.
  const stdinLogRef = useRef("");
  const pushStdin = useCallback(
    (s: string, interactive?: boolean) => {
      stdinLogRef.current = (stdinLogRef.current + s).slice(-MAX_STDIN_BYTES);
      pushStdinToBackend(s, interactive);
    },
    [pushStdinToBackend],
  );
  const stdinGiven = useCallback(() => stdinLogRef.current, []);

  const applySnapshot = useCallback((snap: StateSnapshot) => {
    snapRef.current = snap;
    if (snap.frame > frameRef.current) {
      frameRef.current = snap.frame;
      invalidateMemory();
    }
    const pcNum = applyRegisters(withoutCallScratch(snap));
    setIsHalted(snap.halted);
    haltedRef.current = snap.halted;
    setBlocked(snap.blocked);
    canStepBackRef.current = snap.canStepBack;
    // A halted machine wants no terminal: the emulator sets raw mode (a
    // termios call) but never clears it on exit, so the flag would outlive
    // the program that set it.
    const wantsTerm = snap.wantsTerminal && !snap.halted;
    wantsTerminalRef.current = wantsTerm;
    setWantsTerminal(wantsTerm);
    setExitCode(snap.exitCode);
    setCanStepBack(snap.canStepBack);
    setVfsFiles(snap.vfsFiles);
    setSavedStates(snap.savedStates);
    if (snap.stdoutDelta) appendStdout(snap.stdoutDelta);
    if (snap.stderrDelta) appendStderr(snap.stderrDelta);
    // The machine's cumulative display counters are the scrollback's
    // absolute coordinates. A step back or a restored save rolls them
    // BACK, and the transcript unprints with them so a re-run reprints
    // without duplicating itself. A wasm build that predates the counters
    // sends neither, and the scrollback stays append-only as before.
    if (snap.stdoutSeen != null) syncSeen("stdout", snap.stdoutSeen);
    if (snap.stderrSeen != null) syncSeen("stderr", snap.stderrSeen);
    setFrames(snap.frames ?? null);
    setCallCard(snap.callCard ?? null);
    // Worded against the files just assembled, whose joined lines the rows name.
    const rows = snap.clobberNotes?.length ? snap.clobberNotes : NO_LINES;
    setNoteRows(rows);
    if (rows.length) {
      appendNotes(clobberNoteTexts(rows, workspaceRef.current));
      // Rows for x19 to x28 are a caller reading what a call left changed,
      // worded in a chunk of their own.
      void loadFrameCards().then((m) => {
        if (!m) return;
        const cards = m.calleeCards(rows, programLines, frameLayoutRef.current);
        if (cards.length) appendNotes(cards.map(m.plain));
      });
    }
    // An external call shows only while paused: a run passes through one on
    // every printf, and showing it mid-run would flicker the card and drag
    // the marker back to the call site on every heartbeat.
    lastCallRef.current = snap.externalCall ?? null;
    const call = (!runningRef.current && snap.externalCall) || null;
    setExternalCall(call);
    const map = lineMapRef.current;
    // No program, no marker: snapshots that arrive while the machine is
    // empty (boot heartbeats, reset, a failed assemble) must not resurrect
    // a stale line through the previous program's map.
    if (!programLoadedRef.current) {
      markCurrentLine(null);
    } else if (call) {
      // Inside a libc call the pc is a trampoline word or a synthetic stub;
      // the line the student is on is the `bl` that got there (null when the
      // map cannot name it, which reads as "no line").
      markCurrentLine(call.callSiteLine);
    } else if (!isEmptyLineMap(map)) {
      markCurrentLine(pcToSourceLineFromMap(pcNum, map));
    } else {
      const instrIndex = (pcNum - codeBase) / 4;
      if (instrIndex >= 0) {
        markCurrentLine(pcToSourceLine(instrIndex, sourceRef.current));
      }
    }
    // dirtyAddrs are kept apart from the memory cache so the memory
    // panel + replay scrubber can highlight changed cells without
    // forcing a full memory cache invalidation.
    if (snap.dirtyAddrs && snap.dirtyAddrs.length > 0) {
      // The flat array is `[addr, len, addr, len, ...]`.
      const pairs: Array<[number, number]> = [];
      for (let i = 0; i + 1 < snap.dirtyAddrs.length; i += 2) {
        pairs.push([snap.dirtyAddrs[i], snap.dirtyAddrs[i + 1]]);
      }
      setDirtyAddrs(pairs);
    } else {
      // No writes in this snapshot (a non-storing step, or assemble/reset):
      // drop the previous frame's ranges so stale cells stop highlighting.
      setDirtyAddrs((last) => (last.length > 0 ? [] : last));
    }
  }, [
    appendNotes,
    appendStderr,
    appendStdout,
    applyRegisters,
    codeBase,
    invalidateMemory,
    markCurrentLine,
    programLines,
    syncSeen,
  ]);

  // Ref and state move together so the guards (refs) and the controls
  // (state) can never disagree about whether a program exists.
  const markProgramLoaded = useCallback((loaded: boolean) => {
    programLoadedRef.current = loaded;
    setProgramLoaded(loaded);
  }, []);

  // Load the backend once `start` is true.
  useEffect(() => {
    if (!start) return;
    let cancelled = false;
    const backend = pickBackend();
    backendRef.current = backend;
    const unsubscribe = backend.onSnapshot((snap) => {
      if (!cancelled) applySnapshot(snap);
    });
    backend
      .init()
      .then(async (snap) => {
        if (cancelled) return;
        applySnapshot(snap);
        const base = await backend.codeBase();
        if (cancelled) return;
        setCodeBase(base);
        // The address bands ride the same one-time round trip as codeBase:
        // fixed for the life of the module, so nothing re-reads them. The
        // table only labels a panel, so a failure degrades to the panel's
        // own section list instead of failing the whole boot.
        const regions = await backend.memoryMap().catch(() => []);
        if (cancelled) return;
        setMemoryRegions(regions);
        setIsLoaded(true);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(msg);
      });
    return () => {
      cancelled = true;
      // A run waiting out a sleep stands down like a pause: the main-thread
      // backend has no worker to terminate, so the drive would run on.
      runningRef.current = false;
      unsubscribe();
      backend.dispose();
    };
    // applySnapshot depends on codeBase but we want this to run once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start]);

  const assembleWith = useCallback(
    (
      source: string,
      args: string[],
      surfaceErrors: boolean,
      workspace: Workspace = { main: source, extras: [] },
    ): Promise<AssembleOutcome> => {
      const backend = backendRef.current;
      if (!backend) {
        return Promise.resolve({ success: false, error: "emulator not loaded", errorLine: null });
      }
      sourceRef.current = source;
      workspaceRef.current = workspace;
      // A run on the old program ends here, as a reset ends it, so a Run
      // pressed after the assemble starts on the new one.
      runningRef.current = false;
      setIsRunning(false);
      runBlockedRef.current = false;
      setStopAt(-1);
      stdinLogRef.current = "";
      if (surfaceErrors) {
        setError(null);
        setAssemblyErrors([]);
        setDroppedBreakpoints(NO_LINES);
        // Console scrollback and the step counter belong to the EDITOR's
        // debugging session. A terminal build (`gcc foo.s`, `./foo`) shares
        // the one machine but must not erase what the student was reading;
        // the terminal reports its own program's output as a delta instead.
        setStepCount(0);
        clearScrollback();
      } else {
        // The build still resets the machine's display counters to zero,
        // and a zeroed counter would unprint that reading. Reclassifying
        // the scrollback as history parks it out of the counters' reach.
        preserveScrollback();
      }
      // The old program stops counting the moment an attempt starts; the flag
      // comes back only on success. A failed assemble leaves the controls gated.
      markProgramLoaded(false);
      // The replay ring is the editor's scrubber history and seeking only
      // repaints React state (never the CPU), so a terminal build leaves it
      // standing beside the counter it belongs to.
      if (surfaceErrors) resetReplayHistory();
      // Drop any prior line map; a failed assemble or the bare-metal path
      // then falls back to the legacy line-count heuristic.
      lineMapRef.current = emptyLineMap();
      detectHostedMode(source).then(setHostedMode).catch(() => {});

      // A failure can leave the old program in the machine (the bare-metal
      // assembler clears it only on success; an empty or thrown attempt never
      // reaches it). The reset's snapshot returns every pane to the cold-load
      // state, and is awaited so a caller's seeds land after the wipe.
      const fail = async (outcome: AssembleOutcome): Promise<AssembleOutcome> => {
        setInstructions([]);
        setFrameLayout((frameLayoutRef.current = null));
        await backend.reset().catch(() => {});
        return outcome;
      };

      if (!hasAssemblableContent(source)) {
        if (surfaceErrors) setError("no instructions to assemble");
        return fail({
          success: false,
          error: "no instructions to assemble",
          errorLine: null,
        });
      }

      // Returned so callers with no Assemble button (the embed and checker
      // Run) can await it. Only the editor's assemble marks that button busy;
      // a terminal build did not come from it.
      if (surfaceErrors) setIsAssembling(true);
      return backend
        .assemble(source, args)
        .then(async ({ result }): Promise<AssembleOutcome> => {
          if (!result.success) {
            // A non-positive line means "no line available" (a few linker
            // errors); Monaco clamps a 0 range to line 1, which paints the
            // error onto an unrelated first line.
            const errorLine =
              result.error_line != null && result.error_line > 0 ? result.error_line : null;
            if (surfaceErrors) {
              const errors: AssemblyError[] = [];
              if (errorLine != null && result.error != null) {
                errors.push({ line: errorLine, message: result.error });
              }
              setAssemblyErrors(errors);
              setError(result.error ?? null);
            }
            return fail({
              success: false,
              error: result.error ?? null,
              errorLine,
            });
          }
          const base = await backend.codeBase();
          // The marker, breakpoints, and disassembly all read this map.
          const flatMap = await backend.lineMap();
          const map = parseLineMap(flatMap);
          lineMapRef.current = map;
          const mapped = !isEmptyLineMap(map);
          // The gutter dots are re-keyed through the FRESH map; lines that
          // no longer resolve lose their dot, and the editor says which.
          const dropped = await rekeyAfterAssemble({ base, source, map });
          if (surfaceErrors) {
            if (dropped.length > 0) setDroppedBreakpoints(dropped);
            // `gdb b`'s labels come back only for the editor's assemble: a
            // terminal build (gcc, ./name) has always run past them.
            await gdbLabels.current?.assembled();
          }
          // The post-assemble snapshot was applied while the loaded flag was
          // still down (and before this map existed), so it left no marker.
          // Recompute the entry marker from the live PC now: through the map
          // when there is one, through the index fallback when the program
          // is bare-metal, so the entry frame highlights without a step.
          const entryPc = latestSnapRef.current.pc;
          const entryLine = mapped
            ? pcToSourceLineFromMap(entryPc, map)
            : pcToSourceLine((entryPc - base) / 4, source);
          markCurrentLine(entryLine);
          // One bulk read for the whole code region: a per-instruction loop
          // costs instruction_count worker round-trips per assemble.
          const count = listingLength(base, result.instruction_count, map);
          const codeBytes =
            count > 0 ? await backend.getMemory(base, count * 4) : new Uint8Array(0);
          setInstructions(
            buildDisassembly({
              base,
              count,
              codeBytes,
              source,
              map,
            }),
          );
          const layout = await backend.frameLayout().catch(() => null);
          setFrameLayout((frameLayoutRef.current = layout));
          markProgramLoaded(true);
          return { success: true, error: null, errorLine: null };
        })
        .catch((e: unknown): Promise<AssembleOutcome> => {
          const message = e instanceof Error ? e.message : String(e);
          if (surfaceErrors) setError(message);
          return fail({ success: false, error: message, errorLine: null });
        })
        .finally(() => {
          if (surfaceErrors) setIsAssembling(false);
        });
    },
    [
      clearScrollback,
      preserveScrollback,
      latestSnapRef,
      markCurrentLine,
      rekeyAfterAssemble,
      gdbLabels,
      resetReplayHistory,
      markProgramLoaded,
    ],
  );

  const assemble = useCallback(
    (source: string, args: string[] = [], workspace?: Workspace): Promise<boolean> =>
      assembleWith(source, args, true, workspace).then((r) => r.success),
    [assembleWith],
  );

  // The terminal's gcc/as path: same machine bookkeeping, but the verdict
  // comes back directly (no stale state reads) and nothing is written to the
  // editor's error markers: the terminal's error belongs to the terminal's
  // file, not the source the editor happens to show.
  const assembleForTool = useCallback(
    (source: string, args: string[] = [], workspace?: Workspace): Promise<AssembleOutcome> =>
      assembleWith(source, args, false, workspace),
    [assembleWith],
  );

  /**
   * Surface a runtime stop with its editor line when the wasm side could
   * resolve one: the banner carries "line N" and the editor gets a line
   * marker, so a fault raised inside printf or a syscall points at the
   * call site instead of at nothing. Returns the words the error line shows.
   */
  const surfaceRuntimeError = useCallback((message: string, line?: number | null, note = true): string => {
    // After a return that went to no caller or past its own caller (frames
    // header slot 5), the frame may show the cause: then its card stands in
    // for the crate's guess, in the console too (not for a run's pause, which
    // repeats every chunk).
    // The callers load the words first (loadFrameCards).
    const snap = snapRef.current;
    const cards = snap?.frames?.[5] ? frameCards : null;
    const ctx = snap && cards?.cardContext(snap.frames ?? null, frameLayoutRef.current, programLines);
    const strayed = snap && ctx && cards?.faultText(message, ctx, BigInt(snap.registers[30] ?? 0), BigInt(snap.pc));
    // Only the notes that came with the fault: none is kept for a later one.
    const said = strayed || wipedFault(message, line, snap?.clobberNotes ?? NO_LINES, workspaceRef.current);
    const text = said ? said.error : message;
    const shown = line != null && line > 0 ? `line ${line}: ${text}` : text;
    setError(shown);
    if (line != null && line > 0) setAssemblyErrors([{ line, message: text, card: said ? said.card : undefined }]);
    setErrorCard(said ? { error: shown, card: said.card } : null);
    // A wiped register's note is in the console already, from the snapshot.
    if (strayed && note && cards) appendNotes([cards.plain(strayed.card)]);
    return shown;
  }, [appendNotes, programLines]);

  const step = useCallback(() => {
    const backend = backendRef.current;
    // Gate on a loaded program (through the ref, like run) so the controls,
    // shortcuts, palette, and terminal all share one no-program guard. A
    // halted machine executes nothing, so a step there must not count one
    // or capture a replay frame of a step that never happened.
    if (!backend || !programLoadedRef.current || haltedRef.current) return;
    runBlockedRef.current = false;
    setStopAt(-1);
    pausedAtRef.current = -1;
    setError(null);
    movingRef.current = backend
      .step()
      .then(async ({ stepResult }) => {
        if (stepResult.error && snapRef.current?.frames?.[5] && !frameCards) await loadFrameCards();
        if (stepResult.error) surfaceRuntimeError(stepResult.error, stepResult.error_line);
        // A goal sent in the same task counts on from here before this renders.
        stepCountRef.current += 1;
        setStepCount((c) => {
          const next = c + 1;
          // currentLineRef + latestSnapRef are already updated because
          // notifyAndReturn fires the listener before the promise
          // resolves.
          pushReplayFrame(next);
          return next;
        });
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
  }, [pushReplayFrame, surfaceRuntimeError]);

  const stepBack = useCallback(() => {
    const backend = backendRef.current;
    // Past the oldest kept frame the machine does not move, and the counter
    // must not move without it. A live run would lose its steps to the step
    // back, so it is refused then, as the Back button is.
    if (!backend || !programLoadedRef.current || !canStepBackRef.current || runningRef.current) return;
    runBlockedRef.current = false;
    setStopAt(-1);
    pausedAtRef.current = -1;
    setError(null);
    movingRef.current = backend
      .stepBack()
      .then(() => {
        stepCountRef.current = Math.max(0, stepCountRef.current - 1);
        setStepCount((c) => Math.max(0, c - 1));
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  const saveState = useCallback((name: string) => {
    savedStepsRef.current.set(name, stepCountRef.current);
    saveStateToBackend(name);
  }, [saveStateToBackend]);

  const deleteState = useCallback((name: string) => {
    savedStepsRef.current.delete(name);
    deleteStateFromBackend(name);
  }, [deleteStateFromBackend]);

  const loadState = useCallback((name: string) => {
    const backend = backendRef.current;
    if (!backend) return;
    // A live run ends here, as reset and assemble end it.
    runningRef.current = false;
    setIsRunning(false);
    runBlockedRef.current = false;
    setStopAt(-1);
    // A restored save is a live machine with a program in memory, so the
    // execution controls come back even when a reset preceded the load.
    // Any error banner describes a run the restored state never took.
    void backend.loadState(name).then(({ ok }) => {
      if (ok) {
        setError(null);
        markProgramLoaded(true);
        // The counter goes back to the save's own count, and the replay
        // frames describe a timeline the machine is no longer on.
        const saved = savedStepsRef.current.get(name);
        if (saved != null) {
          setStepCount(saved);
          resetReplayHistory();
        }
      }
    });
  }, [markProgramLoaded, resetReplayHistory]);

  // A run's last snapshot hid any library call, since the run was still on. A
  // stop inside printf, or at a scanf's read, marks the `bl` line.
  const showCall = useCallback(() => {
    const call = lastCallRef.current;
    if (!call || !programLoadedRef.current) return;
    setExternalCall(call);
    markCurrentLine(call.callSiteLine);
  }, [markCurrentLine]);

  // With a goal, a step over, step out or run to cursor: it resolves to the
  // words for why it stopped, null for a plain run or nothing to say.
  const run = useCallback((goal?: Goal | null): Promise<string | null> | null => {
    const backend = backendRef.current;
    // Guard through the refs, not state: callers that await an assemble
    // and then invoke a run captured earlier (the embed's Run, the
    // checker) must see the fresh post-assemble halt and loaded flags.
    // The in-flight guard stops a second concurrent loop (hold-F5, the
    // palette's Run) from stacking another 1M-step budget on the machine.
    if (!backend || !programLoadedRef.current || haltedRef.current) return null;
    if (runningRef.current) return Promise.resolve(null);
    goalRef.current = goal ?? null;
    runBlockedRef.current = false;
    setStopAt(-1);
    // The last stop's alert ("paused after 1,000,000 steps") describes a run
    // that is over; step clears it the same way.
    setError(null);
    setIsRunning(true);
    setRestoring(false);
    runningRef.current = true;
    const mine = ++driveRef.current;
    const drive = async (): Promise<string | null> => {
      let total = 0;
      // The steps gdb's n N or s N took on its lines before this one: one
      // 1,000,000-step budget covers the whole count, so a huge one pauses.
      let spent = 0;
      // Where this run's sleeps have reached on the clock; the first anchors it.
      let deadline: number | null = null;
      for (;;) {
        // Noted before the chunk, so a reset or assemble sent while it ran counts.
        const epoch = backend.epoch;
        // A line with sleeps in it can run past the budget; the next one gets none.
        const budget = Math.max(0, 1_000_000 - spent);
        const { runResult, snapshot } = await backend.runUntilBreak(budget, goal?.until);
        // A run cancelled by reset/assemble, or one that finished as the
        // machine was replaced, describes a machine that no longer exists;
        // acting on it painted `unknown instruction: 0x00000000` right after
        // the student pressed Reset.
        if (runResult.cancelled || backend.epoch !== epoch) return null;
        total += runResult.steps_executed;
        // A pacing pause (nanosleep): wait until the deadline it moves on,
        // so a chunk's round trip and a late timer come out of the next
        // wait. The timeline never trails now by more than SLEEP_CARRY_MS.
        // No time left still yields once, so a main-thread run cannot hold
        // the page. A machine replaced meanwhile ends the drive as a
        // cancelled run does. Pause, an unmount or a newer run stands it
        // down; the steps so far land on the counter below.
        if (
          runResult.sleep_ms != null &&
          !runResult.halted &&
          !runResult.error &&
          !runResult.hit_breakpoint &&
          !runResult.reached &&
          !runResult.bad_return
        ) {
          const now = performance.now();
          deadline = deadline == null ? now : Math.max(deadline, now - SLEEP_CARRY_MS);
          deadline += Math.max(1, Math.min(runResult.sleep_ms, 2000));
          const wait = deadline - now;
          await (wait > 0 ? new Promise<void>((resolve) => setTimeout(resolve, wait)) : yieldToEventLoop());
          if (backend.epoch !== epoch) return null;
          if (runningRef.current && driveRef.current === mine) continue;
        }
        // A line of gdb's n N or s N reached with lines to go: the next one
        // starts where this one stopped. The yield lets a main-thread run
        // hand the page back between lines, and Pause, an unmount or a newer
        // run stands the drive down there, as at a sleep.
        if (goal?.lines && goal.lines > 1 && runResult.reached) {
          await yieldToEventLoop();
          if (backend.epoch !== epoch) return null;
          if (runningRef.current && driveRef.current === mine) {
            goal.lines -= 1;
            goal.until = lineGoal(goal.target, snapshot, lineMapRef.current);
            spent = total;
            continue;
          }
        }
        runBlockedRef.current = snapshot.blocked && !runResult.error;
        if (snapshot.frames?.[5] && !frameCards) await loadFrameCards();
        showCall();
        setStepCount((c) => {
          const next = c + total;
          if (runResult.error) surfaceRuntimeError(runResult.error, runResult.error_line);
          // A goal's pause has its own words, from stopReason below.
          else if (runResult.step_limit_reached && !goal) {
            setPauseText(
              surfaceRuntimeError(
                `paused after ${formatSteps(total)} without finishing. ` +
                  "press run to continue, or check for a loop whose exit condition never becomes true",
                null,
                false,
              ),
            );
          }
          // Approximate replay capture: only the final frame of the run
          // chunk is captured. Per-step granularity would require a
          // Rust delta in the snapshot.
          pushReplayFrame(next);
          return next;
        });
        if (!goal) return null;
        // The count the setter above lands on; its effect has not run yet.
        const at = stepCountRef.current + total;
        pausedAtRef.current = runResult.step_limit_reached ? at : -1;
        // The words load only when a goal run first stops, so no page that
        // never steps over ships them.
        const { stopReason } = await import("@/lib/emulator/stop-reason");
        // A count's pause counts every line's steps.
        const result = goal.lines ? { ...runResult, steps_executed: total } : runResult;
        const said = stopReason(goal.target, result, snapshot, frameLayoutRef.current, programLines);
        if (said?.problem) {
          setError(said.text);
          setErrorCard(said.card ? { error: said.text, card: said.card } : null);
          // The budget's pause, not a bad return (that one brings its card).
          if (runResult.step_limit_reached && !said.card) setPauseText(said.text);
        }
        else if (said) {
          setStop(saying(said.text));
          setStopAt(at);
        }
        return said?.text ?? null;
      }
    };
    const over = drive()
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
        return null;
      })
      .finally(() => {
        // Once a newer run has started, the running flags are its own.
        if (driveRef.current !== mine) return;
        setIsRunning(false);
        runningRef.current = false;
      });
    runOverRef.current = over;
    return over;
  }, [programLines, pushReplayFrame, showCall, surfaceRuntimeError]);

  // Step over and step out aim at a call depth, run to cursor at the
  // instruction the line stands for, and gdb's n and s off the line.
  const runUntil = useCallback(
    (target: StepTarget, lines = 1): Promise<string | null> =>
      movingRef.current.then(() => {
        // With nothing loaded every line reads as having no instruction.
        if (!programLoadedRef.current) return null;
        const paused = goalRef.current;
        if (paused?.target === target && pausedAtRef.current === stepCountRef.current) return run(paused);
        const snap = snapRef.current;
        if (typeof target === "number") {
          const pc = resolveBreakpointAddr(target);
          if (pc != null) return run({ until: { pc }, target });
          setStop(saying(`line ${target} has no instruction to stop at`));
          setStopAt(stepCountRef.current);
          return null;
        }
        if (!snap?.frames) return null;
        if (target === "next" || target === "step") {
          return run({ until: lineGoal(target, snap, lineMapRef.current), target, lines });
        }
        const depth = callDepth(snap.frames);
        // Inside a library call, both finish the call.
        return run({ until: { depth: target === "out" && !snap.externalCall ? depth - 1 : depth }, target });
      }),
    [run, resolveBreakpointAddr],
  );

  // Input sent while a run is on can reach the machine after the run's read
  // found none, so it waits for that run to be over. Only a stop at a read
  // goes on, and only when no Pause or newer run came between.
  const resumeAfterInput = useCallback(() => {
    const drive = driveRef.current;
    const goOn = () => {
      if (!runBlockedRef.current || driveRef.current !== drive) return;
      runBlockedRef.current = false;
      void run(goalRef.current);
    };
    // At once when that run is over: without a worker the input has already
    // ended the wait, and a render before the run would show neither.
    if (!runningRef.current) goOn();
    void runOverRef.current.then(goOn);
  }, [run]);

  const pause = useCallback(() => {
    const backend = backendRef.current;
    if (!backend) return;
    runningRef.current = false;
    driveRef.current++;
    runBlockedRef.current = false;
    setIsRunning(false);
    void backend.pause();
  }, []);

  const reset = useCallback(() => {
    const backend = backendRef.current;
    if (!backend) return;
    runningRef.current = false;
    runBlockedRef.current = false;
    setStopAt(-1);
    stdinLogRef.current = "";
    setIsRunning(false);
    setError(null);
    setAssemblyErrors([]);
    setInstructions([]);
    // The marker's state clears, but the ref keeps describing the live CPU
    // until the next assemble re-derives both.
    setCurrentLine(null);
    clearScrollback();
    setStepCount(0);
    markProgramLoaded(false);
    resetReplayHistory();
    void backend.reset();
  }, [clearScrollback, setCurrentLine, resetReplayHistory, markProgramLoaded]);

  const restoreBookmark = useCallback(
    async (params: {
      source: string;
      args?: string;
      stdin?: string;
      stepCount: number;
    }): Promise<{ success: boolean; stepped: number }> => {
      const backend = backendRef.current;
      if (!backend) return { success: false, stepped: 0 };
      resetReplayHistory();
      // Tokenize with the shared quoting-aware parser, not a bare
      // whitespace split: a bookmarked `"hello world"` is one argv entry
      // everywhere else, so the restore must not split it into two.
      const argList = params.args ? parseArgs(params.args) : [];
      // One assemble path for every program delivery: a direct
      // backend.assemble call would skip the line-map refresh, hosted-mode
      // detection, the instruction decode, and the entry marker, leaving the
      // debugger describing the PREVIOUS program (both link at CODE_BASE, so
      // stale lookups hit rather than miss).
      const outcome = await assembleWith(params.source, argList, true);
      if (!outcome.success) return { success: false, stepped: 0 };
      if (params.stdin) {
        stdinLogRef.current = params.stdin.slice(-MAX_STDIN_BYTES);
        await backend.pushStdin(params.stdin);
      }
      // The persisted count is untrusted (an imported bundle passes a
      // bare typeof check); clamp it to the same ceiling run() uses.
      const target = Math.min(Math.max(0, Math.floor(params.stepCount)), 1_000_000);
      let { epoch } = backend;
      let stepped = 0;
      // All but the last step is one run, past breakpoints and sleeps: a trip
      // and a render for each step took minutes. The page shows it as a run,
      // so Pause stops it where it is.
      const mine = ++driveRef.current;
      const going = () => runningRef.current && driveRef.current === mine;
      runningRef.current = true;
      setIsRunning(true);
      setRestoring(true);
      try {
        let over = target === 0;
        let noted = NO_LINES;
        if (target > 1) {
          const { runResult, snapshot } = await backend.runUntilBreak(target - 1, { through: true });
          stepped = runResult.steps_executed;
          over = runResult.halted || runResult.error != null || snapshot.blocked;
          const line = pcToSourceLineFromMap(runResult.pc, lineMapRef.current);
          noted = (snapshot.clobberNotes ?? NO_LINES).filter((_, i, rows) => rows[i | 3] === line);
        }
        // The last one is a step, so the panes mark what it changed and no
        // more. A program that stopped before it takes its own last two again:
        // a step that faults leaves the register marks of the step before.
        if (going()) {
          const last = over ? Math.min(stepped, 2) : 1;
          for (let i = 0; over && i < last && backend.epoch === epoch; i++) {
            const back = backend.stepBack();
            epoch = backend.epoch;
            await back;
          }
          for (let i = 0; i < last && backend.epoch === epoch; i++) await backend.step();
          if (!over) stepped++;
          // The machine notes a lost register once, so not in a step made again.
          else if (backend.epoch === epoch) setNoteRows(noted);
        }
      } finally {
        if (driveRef.current === mine) {
          runningRef.current = false;
          setIsRunning(false);
        }
      }
      // A reset, another program or leaving the page ended it: nobody waits
      // for an answer, as when a worker is gone.
      if (backend.epoch !== epoch) return new Promise(() => {});
      setStepCount(stepped);
      showCall();
      pushReplayFrame(stepped);
      return { success: true, stepped };
    },
    [assembleWith, pushReplayFrame, resetReplayHistory, showCall],
  );

  // Memoized return so consumers' useCallback/useMemo dependents don't
  // see a fresh object every render.
  return useMemo(
    () => ({
      isLoaded,
      loadError,
      registers,
      fpRegisters,
      changedFpRegs,
      vectorRegisters,
      sp,
      pc,
      nzcv,
      changedRegs,
      isRunning,
      restoring,
      isAssembling,
      isHalted,
      programLoaded,
      error,
      paused: error != null && error === pauseText,
      errorCard: errorCard?.error === error ? errorCard.card : null,
      assemblyErrors,
      breakpoints,
      droppedBreakpoints,
      currentLine,
      externalCall,
      frames,
      frameLayout,
      callCard,
      lineLabel,
      programLines,
      noteRows,
      instructions,
      codeBase,
      memoryRegions,
      stdout,
      stderr,
      notes,
      blocked,
      wantsTerminal,
      setOutputTap,
      exitCode,
      hostedMode,
      vfsFiles,
      assemble,
      assembleForTool,
      step,
      stepBack,
      canStepBack,
      stepCount,
      savedStates,
      saveState,
      loadState,
      deleteState,
      run,
      runUntil,
      stopReason: stopAt === stepCount && !isRunning ? stop : null,
      pause,
      reset,
      toggleBreakpoint,
      clearAllBreakpoints,
      remapBreakpoints,
      getMemory,
      getMemoryMapped,
      readMemory,
      pushStdin,
      stdinGiven,
      resumeAfterInput,
      closeStdin,
      setSnapshotsPaused,
      setRealTime,
      setWindowSize,
      lint,
      uploadVfsFile,
      readVfsFile,
      deleteVfsFile,
      resolveLabel,
      m4Expand,
      setBreakpointAddress,
      clearBreakpointAddress,
      gdbLabels,
      restoreBookmark,
      clearConsole,
      dirtyAddrs,
      replayFrames: readReplayFrames(),
      seekReplay,
    }),
    [
      isLoaded, loadError, registers, fpRegisters, changedFpRegs, vectorRegisters, sp, pc, nzcv, changedRegs,
      isRunning, restoring, isAssembling, isHalted, programLoaded, error, pauseText, errorCard, assemblyErrors, breakpoints,
      droppedBreakpoints, resumeAfterInput,
      currentLine, externalCall, frames, frameLayout, callCard, lineLabel, programLines, noteRows, instructions, codeBase, memoryRegions,
      stdout, stderr, notes, blocked,
      wantsTerminal, setOutputTap,
      exitCode, hostedMode, vfsFiles, canStepBack, stepCount,
      savedStates, assemble, assembleForTool, step, stepBack, saveState, loadState,
      deleteState, run, runUntil, stop, stopAt, pause, reset, toggleBreakpoint, clearAllBreakpoints, remapBreakpoints,
      getMemory, getMemoryMapped, readMemory,
      pushStdin, stdinGiven, closeStdin, setSnapshotsPaused, setRealTime, setWindowSize, lint, uploadVfsFile, readVfsFile, deleteVfsFile, resolveLabel, m4Expand,
      setBreakpointAddress, clearBreakpointAddress, gdbLabels, restoreBookmark,
      clearConsole, dirtyAddrs, readReplayFrames, seekReplay,
    ],
  );
}
