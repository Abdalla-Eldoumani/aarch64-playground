"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { moved, reads, runs, type Activity, type Move } from "@/lib/emulator/activity";
import { pickBackend, type EmulatorBackend } from "@/lib/emulator/backend";
import { at, clobberNoteTexts, place, wipedFault } from "@/lib/emulator/clobber-note";
import { buildDisassembly, listingLength, type DecodedInstruction } from "@/lib/emulator/disassembly";
import { detectHostedMode } from "@/lib/emulator/emulator";
import type { ProgramLines, ReturnCard } from "@/lib/emulator/frame-cards";
import { callDepth, type FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type {
  AssembledProgram,
  AssembleOutcome,
  AssemblyError,
  EmulatorState,
  InputPart,
  KeptFiles,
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
import { readRefusal, serverLast } from "@/lib/emulator/mistake";
import type { FileMarks } from "@/lib/emulator/semicolon-note";
import { hasAssemblableContent, pcToSourceLine } from "@/lib/emulator/source-lines";
import { useBackendPassthroughs } from "@/lib/emulator/use-backend-passthroughs";
import { useBreakpoints } from "@/lib/emulator/use-breakpoints";
import { useConsoleOutput } from "@/lib/emulator/use-console-output";
import { useCpuView } from "@/lib/emulator/use-cpu-view";
import { useMemoryCache } from "@/lib/emulator/use-memory-cache";
import { formatSteps } from "@/lib/emulator/format-steps";
import { yieldToEventLoop } from "@/lib/emulator/run-loop";
import type { Missed } from "@/lib/emulator/run-recorder";
import { SeekTurns } from "@/lib/emulator/seek-turns";
import { parseArgs } from "@/lib/playground/args";
import { MAX_STDIN_BYTES } from "@/lib/playground/upload-guard";
import { placeLines, type ProgramFiles, type Workspace } from "@/lib/playground/file-map";
import type { AssembleResultPayload, ExternalCall, RunGoal, StateSnapshot } from "@/lib/worker/protocol";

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

export const semicolonWarning = (found: number[], source: string, workspace: Workspace) =>
  import("@/lib/emulator/semicolon-note").then(
    (m) => m.semicolonWarning(found, source, workspace),
    () => undefined,
  );

// One frozen empty list, so an assemble that dropped nothing hands the shell
// the same array and its drop notice does not re-fire.
const NO_LINES: number[] = [];

// How far real time may trail a run's slept time: under one 60 Hz tick, so a
// stall (a hidden tab's throttled timers) is made up by at most this much.
const SLEEP_CARRY_MS = 16;

// A bookmark's last steps are taken one by one, so the panes mark what the
// last one changed; all that comes before them is one run.
const LAST_STEPS = 5;

// What an assemble comes to when a reset, a load or another assemble has taken
// the machine meanwhile. That later act has an answer of its own.
const REPLACED: AssembleOutcome = { success: false, error: null, errorLine: null };

// x16 and x17 (ip0, ip1) are the linker's scratch registers: the stub a `bl
// printf` runs through writes them, the program does not. Inside a call they
// are left out of the writes, so a stop there never names a value the student
// never wrote.
function withoutCallScratch(snap: StateSnapshot): StateSnapshot {
  if (!snap.externalCall) return snap;
  return { ...snap, changedRegs: snap.changedRegs.filter((i) => i !== 16 && i !== 17) };
}

/** The frames' card an error carries, beside that error's text. */
type ErrorCard = { error: string; card: ReturnCard } | null;

/** A named save, beside the machine's own half of it. */
interface Save {
  /** Null when no program was loaded. */
  program: AssembledProgram | null;
  /** The terminal had just built it, so a run press starts the page's program. */
  isBuilt: boolean;
  steps: number;
  input: InputPart[];
  /** What had stopped the program for good. */
  fault: { error: string; card: ErrorCard; lines: AssemblyError[] } | null;
  showConsole: () => void;
}

/** A goal run: where the machine stops, and what the student asked for. */
interface Goal {
  until: RunGoal;
  target: StepTarget;
  /** gdb's n N, s N or ni N: the lines still to step, this one included. */
  lines?: number;
  /** gdb's si N: the instructions still to step. */
  steps?: number;
}

/** gdb's n or s from where `snap` stands: off its editor line at this call
 *  depth or shallower, and for s also into a call the line makes. A line of
 *  ni N is one instruction. */
function lineGoal(target: StepTarget, snap: StateSnapshot, map: LineMap): RunGoal {
  const pc = Number(BigInt(snap.pc));
  const range: RunGoal["range"] = target === "over" ? [pc, pc + 4] : lineRange(pc, map);
  const depth = snap.frames ? callDepth(snap.frames) : undefined;
  return target === "step" ? { range, depth, into: true } : { range, depth };
}

/** The input less its last `count` letters. */
function withoutEnd(parts: InputPart[], count: number): InputPart[] {
  const kept = [...parts];
  for (let left = count; left > 0; ) {
    const last = kept.pop();
    if (!last) break;
    if (last.text.length > left) kept.push({ ...last, text: last.text.slice(0, -left) });
    left -= last.text.length;
  }
  return kept;
}

/** The input with one more part. A game's keys are one text, and not a part each. */
function withPart(parts: InputPart[], part: InputPart): InputPart[] {
  const last = parts.at(-1);
  if (!last || last.isEnd || part.isEnd || last.isTyped !== part.isTyped) return [...parts, part];
  return [...parts.slice(0, -1), { ...part, text: (last.text + part.text).slice(-MAX_STDIN_BYTES) }];
}

// The same words again would leave a status's text unchanged, so unsaid.
const saying = (text: string) => (last: string | null) => (last === text ? text + " " : text);

/** `start` false holds the worker and the wasm back (an embed frame before it
 *  engages); the backend starts the first render it is true. */
export function useEmulator(start = true): EmulatorState {
  const backendRef = useRef<EmulatorBackend | null>(null);
  // What the machine is doing: activity.ts has the states and what moves
  // them, and `move` is the one place that sets it. The ref is for callbacks
  // that act before a render lands, the state for everybody who reads.
  const activityRef = useRef<Activity>("idle");
  const [activity, setActivity] = useState<Activity>("idle");
  // Counts the acts that put another machine in place. An answer that was
  // asked for before the last of them comes too late, and changes nothing.
  const machineRef = useRef(0);
  // Counts those of them that brought another program, a save or the start again:
  // what a seek leaves standing.
  const loadsRef = useRef(0);
  // `activity` reaches a component a render late, and a short run can be over
  // by then: who has to be ready before one begins hears of the move itself.
  const moveListenerRef = useRef<((by: Move) => void) | null>(null);
  const onMove = useCallback((listener: ((by: Move) => void) | null) => {
    moveListenerRef.current = listener;
  }, []);
  // Seeks, and what the student does while one is on its way.
  const turnsRef = useRef(new SeekTurns());
  const move = useCallback((by: Move) => {
    if (by === "replace") {
      loadsRef.current++;
      turnsRef.current.clear();
    }
    if (by === "replace" || by === "seek") machineRef.current++;
    setActivity((activityRef.current = moved(activityRef.current, by)));
    moveListenerRef.current?.(by);
  }, []);
  const watchMachine = useCallback(() => {
    const machine = machineRef.current;
    return () => machineRef.current !== machine;
  }, []);
  const watchProgram = useCallback(() => {
    const loads = loadsRef.current;
    return () => loadsRef.current !== loads;
  }, []);
  // The number of the run or restore that has the machine, so one that comes
  // back after a newer one started moves nothing.
  const driveRef = useRef(0);
  // The backend's `epoch` whose machine the snapshots show. It trails while an
  // act that replaces the machine has no answer yet.
  const shownEpochRef = useRef(0);
  // The machine's answer to the input sent last.
  const inputRef = useRef<Promise<unknown>>(Promise.resolve());
  // The program assembled last, by the editor or the terminal. While
  // `programLoadedRef` is up it is the one the machine holds, and all that is
  // said of lines, labels and frames is of this one.
  const programRef = useRef<AssembledProgram>({ source: "", args: [], workspace: { main: "", extras: [] }, forTool: false });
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
  const savesRef = useRef(new Map<string, Save>());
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
  // What stopped the machine for good, for a save in the task that brought it
  // there, before a render has it.
  const faultRef = useRef<Save["fault"]>(null);

  const [isLoaded, setIsLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isAssembling, setIsAssembling] = useState(false);
  const [isHalted, setIsHalted] = useState(false);
  const [program, setProgram] = useState<AssembledProgram | null>(null);
  const [gifts, setGifts] = useState(0);
  /** What a build that came with the typing has to say, and the files it wrote. */
  const unsaidRef = useRef<Array<() => void> | null>(null);
  const [isUnsaid, setIsUnsaid] = useState(false);
  const buildsRef = useRef(0);
  const markedRef = useRef(program);
  const drawnRef = useRef(program);
  useLayoutEffect(() => void (drawnRef.current = program));
  // Also until the page has seen what came of it.
  const isBuilding = useCallback(() => buildsRef.current > 0 || markedRef.current !== drawnRef.current, []);
  const [canStepBack, setCanStepBack] = useState(false);
  const [stepCount, setStepCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // The frames' card an error carries, beside that error's text: any other
  // error replaces the text, and the card no longer applies.
  const [errorCard, setErrorCard] = useState<ErrorCard>(null);
  // The error line's words for a long run's pause, so the status can tell
  // a pause from a fault; any later error or clear replaces the text.
  const [pauseText, setPauseText] = useState<string | null>(null);
  const [assemblyErrors, setAssemblyErrors] = useState<AssemblyError[]>([]);
  const [errorsIn, setErrorsIn] = useState<{ of: AssemblyError[]; files: Workspace } | null>(null);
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
  const [semicolons, setSemicolons] = useState<FileMarks[]>([]);
  // Gone at a stop too: the one place that says both would say it again after
  // the stop's words.
  const [assembleSaid, setAssembleSaid] = useState<string | null>(null);
  const programLines = useMemo<ProgramLines>(
    () => ({
      linePlace: (addr) => {
        const line = pcToSourceLineFromMap(addr, lineMapRef.current);
        return line == null ? null : place(line, programRef.current.workspace);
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
  const [wantsTerminal, setWantsTerminal] = useState(false);
  const wantsTerminalRef = useRef(false);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [hostedMode, setHostedMode] = useState(false);
  const [vfsFiles, setVfsFiles] = useState<string[]>([]);
  const keptFilesRef = useRef<KeptFiles | null>(null);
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
    holdScrollback,
    clearConsole,
    setOutputTap,
  } = useConsoleOutput(backendRef, keptFilesRef);
  const {
    pushStdin: pushStdinToBackend,
    closeStdin: closeStdinInBackend,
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
    markCurrentLine: markEditorLine,
    pushReplayFrame,
    readReplayFrames,
    resetReplayHistory,
    seekReplay,
    setCurrentLine,
  } = useCpuView();
  /** A line of the machine's program as the editor counts it, null when the
   *  terminal built that program of a file the editor does not hold. */
  const inEditor = useCallback((line: number | null | undefined): number | null => {
    const { toEditor } = programRef.current.workspace;
    return line && toEditor ? toEditor(line) : (line ?? null);
  }, []);
  const markCurrentLine = useCallback(
    (line: number | null) => markEditorLine(inEditor(line)),
    [inEditor, markEditorLine],
  );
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
    dropStrays,
  } = useBreakpoints({ backendRef, lineMapRef, programRef, programLoadedRef, codeBase });

  useEffect(() => {
    stepCountRef.current = stepCount;
  }, [stepCount]);

  // Every stdin push lands here too, because the machine keeps only the input
  // no read has consumed yet. Assemble and reset start it over with the
  // machine; the cap bounds a long terminal session's keystrokes.
  const givenRef = useRef<InputPart[]>([]);
  const inputParts = useCallback(() => givenRef.current, []);
  // What an earlier try got after the step a seek went back to goes once the
  // student gives the program anything (run-recorder.ts).
  const takeGift = useCallback((part?: InputPart) => {
    setGifts((n) => n + 1);
    const snap = snapRef.current;
    const kept = withoutEnd(givenRef.current, snap?.toCome ?? 0);
    givenRef.current = part ? withPart(kept, part) : kept;
    if (snap?.toCome) snapRef.current = { ...snap, toCome: 0 };
  }, []);
  const pushStdin = useCallback(
    (s: string, interactive?: boolean) => {
      takeGift({ text: s, isTyped: interactive });
      move("input");
      inputRef.current = pushStdinToBackend(s, interactive);
    },
    [takeGift, move, pushStdinToBackend],
  );
  const closeStdin = useCallback(() => {
    takeGift({ text: "", isEnd: true });
    move("input");
    inputRef.current = closeStdinInBackend();
  }, [takeGift, move, closeStdinInBackend]);
  const stdinGiven = useCallback(
    () => givenRef.current.map(({ text }) => text).join("").slice(-MAX_STDIN_BYTES),
    [],
  );

  // Moves a machine at rest by what the latest snapshot shows of it.
  const settle = useCallback(() => {
    const snap = snapRef.current;
    if (!snap || backendRef.current?.epoch !== shownEpochRef.current) return;
    move(snap.blocked ? "asks" : snap.halted ? "ends" : "stands");
  }, [move]);
  // Sends what puts another machine in place, or an earlier state of it. Until
  // its answer comes, every snapshot shows the machine from before.
  const replaceMachine = useCallback(
    <T>(backend: EmulatorBackend, send: () => Promise<T>): Promise<T> => {
      const sent = send();
      const { epoch } = backend;
      return sent.finally(() => {
        if (backend.epoch !== epoch) return;
        shownEpochRef.current = epoch;
        settle();
      });
    },
    [settle],
  );

  const applySnapshot = useCallback((snap: StateSnapshot) => {
    snapRef.current = snap;
    if (snap.frame > frameRef.current) {
      frameRef.current = snap.frame;
      invalidateMemory();
    }
    const pcNum = applyRegisters(withoutCallScratch(snap));
    setIsHalted(snap.halted);
    haltedRef.current = snap.halted;
    if (!snap.halted) faultRef.current = null;
    settle();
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
    const { writtenFiles: written, refusedFiles: refused } = snap;
    if (written || (refused && programLoadedRef.current)) {
      const keep = () => {
        if (written) keptFilesRef.current?.wrote(written);
        if (refused) keptFilesRef.current?.refused(refused);
      };
      if (unsaidRef.current) unsaidRef.current.push(keep);
      else keep();
    }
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
      appendNotes(clobberNoteTexts(rows, programRef.current.workspace));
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
    const call = (!runs(activityRef.current) && snap.externalCall) || null;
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
        markCurrentLine(pcToSourceLine(instrIndex, programRef.current.source));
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
    settle,
    syncSeen,
  ]);

  // Ref and state move together so the guards (refs) and the controls
  // (state) can never disagree about whether a program exists.
  const markProgramLoaded = useCallback((loaded: boolean) => {
    programLoadedRef.current = loaded;
    setProgram((markedRef.current = loaded ? { ...programRef.current } : null));
  }, []);
  const takeUnsaid = useCallback((): Array<() => void> => {
    const unsaid = unsaidRef.current ?? [];
    unsaidRef.current = null;
    setIsUnsaid(false);
    return unsaid;
  }, []);
  const tellBuild = useCallback(() => {
    for (const tell of takeUnsaid()) tell();
  }, [takeUnsaid]);

  /** A refusal as the editor shows it: on its line, and in words. */
  const surfaceRefusal = useCallback((refusal: AssembleResultPayload, workspace: ProgramFiles) => {
    const { message, errors } = readRefusal(refusal, workspace);
    setAssemblyErrors(errors);
    setError(message);
    return errors;
  }, []);
  const showRefusal = useCallback(
    (refusal: AssembleResultPayload, files: Workspace) => setErrorsIn({ of: surfaceRefusal(refusal, files), files }),
    [surfaceRefusal],
  );

  // Load the backend once `start` is true.
  useEffect(() => {
    if (!start) return;
    let cancelled = false;
    const backend = pickBackend();
    backendRef.current = backend;
    shownEpochRef.current = backend.epoch;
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
      move("replace");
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
      by: "student" | "typing" | "terminal",
      workspace: ProgramFiles = { main: source, extras: [] },
    ): Promise<AssembleOutcome> => {
      const surfaceErrors = by === "student";
      const isTyped = by === "typing";
      const backend = backendRef.current;
      if (!backend) {
        return Promise.resolve({ success: false, error: "emulator not loaded", errorLine: null });
      }
      programRef.current = { source, args, workspace, forTool: by === "terminal" };
      takeUnsaid();
      setIsUnsaid(isTyped);
      // A run on the old program ends here, as a reset ends it, so a Run
      // pressed after the assemble starts on the new one.
      move("replace");
      setStopAt(-1);
      givenRef.current = [];
      setStepCount(0);
      if (by !== "terminal") {
        setError(null);
        setAssemblyErrors([]);
        setDroppedBreakpoints(NO_LINES);
        // Console scrollback belongs to the EDITOR's debugging session. A
        // terminal build (`gcc foo.s`, `./foo`) shares the one machine but must
        // not erase what the student was reading; the terminal reports its own
        // program's output as a delta instead.
        clearScrollback();
        // While the student types, the marks of the last assemble stay on their words.
        if (surfaceErrors) {
          setSemicolons([]);
          setAssembleSaid(null);
        }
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
      if (by !== "terminal") resetReplayHistory();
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
        await replaceMachine(backend, () => backend.reset()).catch(() => {});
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
      const filesReady = keptFilesRef.current?.ready();
      const isReplaced = watchMachine();
      buildsRef.current++;
      return replaceMachine(backend, () => backend.assemble(source, args))
        .then(async ({ result }): Promise<AssembleOutcome> => {
          // Few programs have a text after a `;`, so the words load with the first.
          const found = by !== "terminal" && result.semicolons;
          const warning = found && (await semicolonWarning(found, source, workspace));
          if (isReplaced()) return REPLACED;
          const warn = () => {
            if (!warning) return;
            appendNotes([warning.note]);
            setAssembleSaid(warning.note);
            setSemicolons(warning.files);
          };
          if (!isTyped) warn();
          if (!result.success) {
            if (surfaceErrors) surfaceRefusal(result, workspace);
            const error = placeLines(result.error ?? "", workspace) || null;
            return fail({ success: false, error, errorLine: result.error_line || null });
          }
          const base = await backend.codeBase();
          // The marker, breakpoints, and disassembly all read this map.
          const flatMap = await backend.lineMap();
          const map = parseLineMap(flatMap);
          lineMapRef.current = map;
          const mapped = !isEmptyLineMap(map);
          // The gutter dots are re-keyed through the FRESH map; lines that
          // no longer resolve lose their dot, and the editor says which.
          const dropped = await rekeyAfterAssemble({ base, source, map, keepsStrays: isTyped });
          if (by !== "terminal") {
            if (dropped.length > 0) setDroppedBreakpoints(dropped);
            // `gdb b`'s labels come back only for the editor's assemble: a
            // terminal build (gcc, ./name) has always run past them.
            await gdbLabels.current?.assembled();
          }
          if (isReplaced()) return REPLACED;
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
          if (isReplaced()) return REPLACED;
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
          await filesReady;
          if (isReplaced()) return REPLACED;
          setFrameLayout((frameLayoutRef.current = layout));
          markProgramLoaded(true);
          if (isTyped) {
            unsaidRef.current = [
              () => {
                warn();
                const strays = dropStrays();
                if (strays.length > 0) setDroppedBreakpoints(strays);
              },
            ];
          }
          if (by === "terminal") move("build");
          return { success: true, error: null, errorLine: null };
        })
        .catch(async (e: unknown): Promise<AssembleOutcome> => {
          if (isReplaced()) return REPLACED;
          const message = e instanceof Error ? e.message : String(e);
          if (surfaceErrors) setError(message);
          return fail({ success: false, error: message, errorLine: null });
        })
        .finally(() => {
          buildsRef.current--;
          if (surfaceErrors) setIsAssembling(false);
        });
    },
    [
      appendNotes,
      surfaceRefusal,
      takeUnsaid,
      clearScrollback,
      preserveScrollback,
      latestSnapRef,
      markCurrentLine,
      rekeyAfterAssemble,
      dropStrays,
      gdbLabels,
      resetReplayHistory,
      markProgramLoaded,
      move,
      replaceMachine,
      watchMachine,
    ],
  );

  const assemble = useCallback(
    (source: string, args: string[] = [], workspace?: Workspace): Promise<boolean> =>
      assembleWith(source, args, "student", workspace).then((r) => r.success),
    [assembleWith],
  );
  const assembleTyped = useCallback(
    (source: string, args: string[], workspace: Workspace): Promise<boolean> =>
      assembleWith(source, args, "typing", workspace).then((r) => r.success),
    [assembleWith],
  );

  // The terminal's gcc/as path: same machine bookkeeping, but the verdict
  // comes back directly (no stale state reads) and nothing is written to the
  // editor's error markers: the terminal's error belongs to the terminal's
  // file, not the source the editor happens to show.
  const assembleForTool = useCallback(
    (source: string, args: string[] = [], workspace?: ProgramFiles): Promise<AssembleOutcome> =>
      assembleWith(source, args, "terminal", workspace),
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
    const said = strayed || wipedFault(message, line, snap?.clobberNotes ?? NO_LINES, programRef.current.workspace);
    const text = serverLast(said ? said.error : message);
    const shown = line != null && line > 0 ? `${at(place(line, programRef.current.workspace))}: ${text}` : text;
    setError(shown);
    const marked = inEditor(line);
    const lines = marked ? [{ line: marked, message: text, card: said ? said.card : undefined }] : [];
    if (marked) setAssemblyErrors(lines);
    const card = said ? { error: shown, card: said.card } : null;
    setErrorCard(card);
    if (haltedRef.current) faultRef.current = { error: shown, card, lines };
    // A wiped register's note is in the console already, from the snapshot.
    if (strayed && note && cards) appendNotes([cards.plain(strayed.card)]);
    return shown;
  }, [appendNotes, inEditor, programLines]);

  const step = useCallback(() => {
    const backend = backendRef.current;
    // Gate on a loaded program (through the ref, like run) so the controls,
    // shortcuts, palette, and terminal all share one no-program guard. A
    // halted machine executes nothing, so a step there must not count one
    // or capture a replay frame of a step that never happened. A step in the
    // middle of a run would leave a bookmark one step too far.
    if (!backend || !programLoadedRef.current || haltedRef.current || runs(activityRef.current)) return;
    tellBuild();
    move("step");
    const isReplaced = watchMachine();
    setStopAt(-1);
    pausedAtRef.current = -1;
    setError(null);
    movingRef.current = backend
      .step()
      .then(async ({ stepResult }) => {
        if (stepResult.error && snapRef.current?.frames?.[5] && !frameCards) await loadFrameCards();
        if (isReplaced()) return;
        if (stepResult.error) surfaceRuntimeError(stepResult.error, stepResult.error_line);
        // A step at a read that still waits is none, on the machine's count too.
        if (stepResult.stood) return;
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
  }, [move, pushReplayFrame, surfaceRuntimeError, tellBuild, watchMachine]);

  const stepBack = useCallback(() => {
    const backend = backendRef.current;
    // Past the oldest kept frame the machine does not move, and the counter
    // must not move without it. A live run would lose its steps to the step
    // back, so it is refused then, as the Back button is.
    if (!backend || !programLoadedRef.current || !canStepBackRef.current || runs(activityRef.current)) return;
    move("step");
    const isReplaced = watchMachine();
    setStopAt(-1);
    pausedAtRef.current = -1;
    setError(null);
    movingRef.current = replaceMachine(backend, () => backend.stepBack())
      .then(() => {
        if (isReplaced()) return;
        stepCountRef.current = Math.max(0, stepCountRef.current - 1);
        setStepCount((c) => Math.max(0, c - 1));
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      });
  }, [move, replaceMachine, watchMachine]);

  const saveState = useCallback((name: string): AssembledProgram | null => {
    const save: Save = {
      program: programLoadedRef.current ? programRef.current : null,
      isBuilt: activityRef.current === "built",
      steps: stepCountRef.current,
      input: givenRef.current,
      fault: haltedRef.current ? faultRef.current : null,
      showConsole: holdScrollback(),
    };
    savesRef.current.set(name, save);
    const wasRunning = runs(activityRef.current);
    const isReplaced = watchProgram();
    void saveStateToBackend(name).then((snap) => {
      // A run went on until the machine took the save, so its console and its
      // count (the frames' first number) are those that came with the answer.
      if (!wasRunning || !snap || isReplaced()) return;
      save.steps = snap.frames?.[0] ?? save.steps;
      save.showConsole = holdScrollback();
    });
    return save.program;
  }, [holdScrollback, saveStateToBackend, watchProgram]);

  const deleteState = useCallback((name: string) => {
    savesRef.current.delete(name);
    deleteStateFromBackend(name);
  }, [deleteStateFromBackend]);

  const loadState = useCallback(async (name: string): Promise<boolean> => {
    const backend = backendRef.current;
    if (!backend) return false;
    const save = savesRef.current.get(name);
    // The line map, the listing, the breakpoints and the frames' names come
    // with an assemble, so a save of another program has its own done first.
    const program = save?.program;
    if (program && !(programLoadedRef.current && programRef.current.source === program.source)) {
      const { source, args, workspace, forTool } = program;
      const { success } = await assembleWith(source, args, forTool ? "terminal" : "student", workspace);
      if (!success) return false;
      // Already here: the student's files are not on this machine, so nothing it writes may go into the folder.
      keptFilesRef.current?.older();
      // A terminal build runs past gdb's breakpoints, and this program is one they were set in.
      if (forTool) {
        const isGone = watchProgram();
        await gdbLabels.current?.assembled();
        if (isGone()) return false;
      }
    }
    // A live run ends here, as reset and assemble end it.
    takeUnsaid();
    move("replace");
    setStopAt(-1);
    // A seek that comes meanwhile goes on from the save, once this is done.
    const isReplaced = watchProgram();
    // A restored save is a live machine with a program in memory, so the
    // execution controls come back even when a reset preceded the load.
    // Any error banner but the save's own describes a run it never took.
    const { ok } = await replaceMachine(backend, () => backend.loadState(name));
    if (!ok || isReplaced()) return false;
    keptFilesRef.current?.older();
    faultRef.current = save?.fault ?? null;
    setError(save?.fault?.error ?? null);
    setErrorCard(save?.fault?.card ?? null);
    setAssemblyErrors(save?.fault?.lines ?? []);
    if (program) programRef.current = program;
    markProgramLoaded(true);
    if (save) {
      if (save.isBuilt) move("build");
      givenRef.current = save.input;
      save.showConsole();
      // The counter goes back to the save's own count, and the replay
      // frames describe a timeline the machine is no longer on.
      setStepCount(save.steps);
      resetReplayHistory();
    }
    return true;
  }, [assembleWith, gdbLabels, markProgramLoaded, move, replaceMachine, resetReplayHistory, takeUnsaid, watchProgram]);

  const seek = useCallback((step: number, isStep = false): Promise<number | Missed> => {
    const backend = backendRef.current;
    if (!backend || !programLoadedRef.current) return Promise.resolve("none");
    return turnsRef.current.seek(async () => {
      const was = activityRef.current;
      move(isStep && !runs(was) ? "step" : "seek");
      setStopAt(-1);
      pausedAtRef.current = -1;
      goalRef.current = null;
      const [isGone, isReplaced] = [watchProgram(), watchMachine()];
      try {
        const { seekResult, snapshot } = await replaceMachine(backend, () => backend.seek(step));
        const isMissed = typeof seekResult === "string";
        if (!isMissed && seekResult.error && snapshot?.frames?.[5] && !frameCards) await loadFrameCards();
        if (isReplaced()) return isGone() ? "changed" : "newer";
        // A miss leaves a read that a step came to as it was.
        if (!isStep && (!isMissed || was !== "asking")) move("lands");
        // It has still ended the run that was on, wherever that had got to.
        const at = isMissed ? (snapshot?.frames?.[0] ?? stepCountRef.current) : seekResult.step;
        stepCountRef.current = at;
        setStepCount(at);
        if (isMissed) return seekResult;
        setError(null);
        setAssemblyErrors([]);
        if (seekResult.error) surfaceRuntimeError(seekResult.error, seekResult.error_line, false);
        resetReplayHistory();
        pushReplayFrame(at);
        return at;
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : String(e));
        return "failed";
      }
    });
  }, [move, pushReplayFrame, replaceMachine, resetReplayHistory, surfaceRuntimeError, watchMachine, watchProgram]);

  const record = useCallback(async (around?: number): Promise<Uint32Array | Missed> => {
    const backend = backendRef.current;
    if (!backend || !programLoadedRef.current) return "none";
    const isGone = watchProgram();
    const numbers = await backend.record(around).catch(() => "failed" as const);
    return isGone() ? "changed" : numbers;
  }, [watchProgram]);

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
    if (activityRef.current === "running" || activityRef.current === "restoring") return Promise.resolve(null);
    goalRef.current = goal ?? null;
    setStopAt(-1);
    // The last stop's alert ("paused after 1,000,000 steps") describes a run
    // that is over; step clears it the same way.
    setError(null);
    tellBuild();
    move("run");
    const mine = ++driveRef.current;
    const isOn = () => activityRef.current === "running" && driveRef.current === mine;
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
        const budget = Math.max(0, Math.min(1_000_000 - spent, goal?.steps ?? Infinity));
        let input = inputRef.current;
        const { runResult, snapshot } = await backend.runUntilBreak(budget, goal?.until);
        // A run cancelled by reset/assemble, or one that finished as the
        // machine was replaced, describes a machine that no longer exists;
        // acting on it painted `unknown instruction: 0x00000000` right after
        // the student pressed Reset.
        if (runResult.cancelled || backend.epoch !== epoch) return null;
        total += runResult.steps_executed;
        if (goal?.steps != null) {
          // The step a read waits in is taken again once there is input.
          goal.steps -= Math.max(0, runResult.steps_executed - (snapshot.blocked ? 1 : 0));
          runResult.reached = runResult.step_limit_reached && goal.steps === 0;
          if (runResult.reached) runResult.step_limit_reached = false;
        }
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
          if (isOn()) continue;
        }
        // A line of gdb's n N or s N reached with lines to go: the next one
        // starts where this one stopped. The yield lets a main-thread run
        // hand the page back between lines, and Pause, an unmount or a newer
        // run stands the drive down there, as at a sleep.
        if (goal?.lines && goal.lines > 1 && runResult.reached) {
          await yieldToEventLoop();
          if (backend.epoch !== epoch) return null;
          if (isOn()) {
            goal.lines -= 1;
            goal.until = lineGoal(goal.target, snapshot, lineMapRef.current);
            spent = total;
            continue;
          }
        }
        // The words load only when a goal run first stops, so no page that
        // never steps over ships them, and before anything of the stop shows.
        const words = goal && (await import("@/lib/emulator/stop-reason").catch(() => null));
        if (snapshot.frames?.[5] && !frameCards) await loadFrameCards();
        const isStop =
          runResult.error != null ||
          runResult.hit_breakpoint ||
          runResult.reached ||
          runResult.bad_return ||
          runResult.step_limit_reached;
        // Input sent since this chunk was can reach the machine after the read
        // that ended it; the machine's answer to it says whether that read
        // still waits. Nothing is awaited between the last look here and the
        // move below, so no input falls between the two.
        let goesOn = false;
        while (!isStop && !runResult.halted && !goesOn && isOn() && inputRef.current !== input) {
          input = inputRef.current;
          await input.catch(() => {});
          goesOn = !snapRef.current?.blocked;
        }
        if (goesOn && isOn()) continue;
        if (backend.epoch !== epoch) return null;
        if (driveRef.current === mine) {
          move(isStop ? "stops" : snapRef.current?.blocked ? "waits" : "over");
          settle();
        }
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
        // A count's pause counts every line's steps.
        const result = goal.lines || goal.steps ? { ...runResult, steps_executed: total } : runResult;
        const said = words?.stopReason(goal.target, result, snapshot, frameLayoutRef.current, programLines);
        if (said?.problem) {
          setError(said.text);
          setErrorCard(said.card ? { error: said.text, card: said.card } : null);
          // The budget's pause, not a bad return (that one brings its card).
          if (runResult.step_limit_reached && !said.card) setPauseText(said.text);
        }
        else if (said) {
          setStop(saying(said.text));
          setStopAt(at);
          setAssembleSaid(null);
        }
        return said?.text ?? null;
      }
    };
    return drive().catch((e: unknown) => {
      setError(e instanceof Error ? e.message : String(e));
      if (driveRef.current === mine) move("stops");
      return null;
    });
  }, [move, programLines, pushReplayFrame, settle, showCall, surfaceRuntimeError, tellBuild]);

  // Step over and step out aim at a call depth, run to cursor at the
  // instruction the line stands for, and gdb's n and s off the line.
  const runUntil = useCallback(
    (target: StepTarget, lines = 1): Promise<string | null> => {
      const isReplaced = watchMachine();
      return movingRef.current.then(() => {
        // With nothing loaded every line reads as having no instruction.
        if (isReplaced() || !programLoadedRef.current) return null;
        if (target === "instruction") return run({ until: {}, target, steps: lines });
        const paused = goalRef.current;
        if (paused?.target === target && pausedAtRef.current === stepCountRef.current) return run(paused);
        const snap = snapRef.current;
        if (typeof target === "number") {
          const pc = resolveBreakpointAddr(target);
          if (pc != null) return run({ until: { pc }, target });
          setStop(saying(`line ${target} has no instruction to stop at`));
          setStopAt(stepCountRef.current);
          setAssembleSaid(null);
          return null;
        }
        if (!snap?.frames) return null;
        if (target === "next" || target === "step" || (target === "over" && lines > 1)) {
          return run({ until: lineGoal(target, snap, lineMapRef.current), target, lines });
        }
        const depth = callDepth(snap.frames);
        // Inside a library call, both finish the call.
        return run({ until: { depth: target === "out" && !snap.externalCall ? depth - 1 : depth }, target });
      });
    },
    [run, resolveBreakpointAddr, watchMachine],
  );

  const resumeAfterInput = useCallback(() => {
    if (activityRef.current === "answered") void run(goalRef.current);
  }, [run]);

  const pause = useCallback(() => {
    const backend = backendRef.current;
    if (!backend) return;
    move("pause");
    void backend.pause();
  }, [move]);

  const reset = useCallback(() => {
    const backend = backendRef.current;
    if (!backend) return;
    move("replace");
    setStopAt(-1);
    givenRef.current = [];
    takeUnsaid();
    setError(null);
    setAssemblyErrors([]);
    setInstructions([]);
    // The marker's state clears, but the ref keeps describing the live CPU
    // until the next assemble re-derives both.
    setCurrentLine(null);
    clearScrollback();
    setSemicolons([]);
    setAssembleSaid(null);
    setStepCount(0);
    markProgramLoaded(false);
    resetReplayHistory();
    // Not before: the answer brings what the program wrote last.
    void replaceMachine(backend, () => backend.reset()).then(() => keptFilesRef.current?.ended());
  }, [clearScrollback, setCurrentLine, resetReplayHistory, markProgramLoaded, move, replaceMachine, takeUnsaid]);

  const restoreBookmark = useCallback(
    async (
      params: {
        source: string;
        args?: string;
        stdin?: string;
        stepCount: number;
      },
      applySeeds?: () => void,
    ): Promise<{ success: boolean; stepped: number }> => {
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
      const outcome = await assembleWith(params.source, argList, "student");
      // Nobody waits for the answer of a restore that a reset, another program
      // or leaving the page ended, as when a worker is gone.
      if (outcome === REPLACED) return new Promise(() => {});
      if (!outcome.success) return { success: false, stepped: 0 };
      applySeeds?.();
      keptFilesRef.current?.older();
      // The persisted count is untrusted (an imported bundle passes a
      // bare typeof check); clamp it to the same ceiling run() uses.
      const target = Math.min(Math.max(0, Math.floor(params.stepCount)), 1_000_000);
      const [isGone, isReplaced] = [watchProgram(), watchMachine()];
      let stepped = 0;
      const mine = ++driveRef.current;
      const isOn = () => activityRef.current === "restoring" && driveRef.current === mine;
      move("restore");
      try {
        if (params.stdin) {
          givenRef.current = [{ text: params.stdin }];
          await backend.pushStdin(params.stdin);
        }
        let isOver = false;
        if (isOn() && target > LAST_STEPS) {
          // Past breakpoints and sleeps: a trip and a render for each step took
          // minutes.
          const { runResult, snapshot } = await backend.runUntilBreak(target - LAST_STEPS, { through: true });
          stepped = runResult.steps_executed;
          isOver = runResult.halted || runResult.error != null || snapshot.blocked;
          if (isOver && isOn()) {
            // It ended before its last steps, so it takes two of its own back
            // and makes them again: a step that faults leaves the register
            // marks of the step before.
            const line = pcToSourceLineFromMap(runResult.pc, lineMapRef.current);
            const noted = (snapshot.clobberNotes ?? NO_LINES).filter((_, i, rows) => rows[i | 3] === line);
            const last = Math.min(stepped, 2);
            for (let i = 0; i < last && !isReplaced(); i++) await replaceMachine(backend, () => backend.stepBack());
            for (let i = 0; i < last && !isReplaced(); i++) await backend.step();
            // The machine notes a lost register once, so not in a step made again.
            if (!isReplaced()) setNoteRows(noted);
          }
        }
        while (!isOver && stepped < target && isOn()) {
          const { stepResult } = await backend.step();
          stepped++;
          isOver = stepResult.halted || stepResult.error != null || stepResult.outcome === "waiting";
        }
      } finally {
        if (driveRef.current === mine) {
          move("over");
          settle();
        }
      }
      if (isGone()) return new Promise(() => {});
      // A seek on the bookmark's own program has the counter from here.
      if (isReplaced()) return { success: true, stepped };
      setStepCount(stepped);
      showCall();
      pushReplayFrame(stepped);
      return { success: true, stepped };
    },
    [assembleWith, move, pushReplayFrame, replaceMachine, resetReplayHistory, settle, showCall, watchMachine, watchProgram],
  );

  // What moves the machine or gives it something, each at once, or in its turn
  // while a seek is on its way.
  const inTurn = useMemo(() => {
    const turns = turnsRef.current;
    const told = <A extends unknown[]>(kind: "gift" | "move", act: (...args: A) => unknown) => (...args: A): void => {
      if (turns.isFree) act(...args);
      else turns.wait(kind, () => act(...args));
    };
    const asked = <A extends unknown[], T>(kind: "gift" | "move", act: (...args: A) => Promise<T> | null, missed: T) =>
      (...args: A): Promise<T> | null =>
        turns.isFree
          ? act(...args)
          : new Promise<T>((answer) => turns.wait(kind, () => answer(act(...args) ?? missed), () => answer(missed)));
    return {
      // The next in line counts on from the step's answer.
      step: told("move", () => (step(), movingRef.current)),
      stepBack: told("move", () => (stepBack(), movingRef.current)),
      run: asked("move", () => run(), null),
      runUntil: asked("move", runUntil, null) as typeof runUntil,
      resumeAfterInput: told("move", resumeAfterInput),
      pause: () => {
        turns.dropMoves();
        pause();
      },
      pushStdin: told("gift", pushStdin),
      closeStdin: told("gift", closeStdin),
      uploadVfsFile: told("gift", (path: string, data: Uint8Array) => {
        takeGift();
        uploadVfsFile(path, data);
      }),
      deleteVfsFile: asked("gift", (path: string) => {
        takeGift();
        return deleteVfsFile(path);
      }, false) as typeof deleteVfsFile,
      saveState: (name: string) => {
        if (turns.isFree) return saveState(name);
        turns.wait("gift", () => void saveState(name));
        return programLoadedRef.current ? programRef.current : null;
      },
      deleteState: told("gift", deleteState),
    };
  }, [
    step, stepBack, run, runUntil, resumeAfterInput, pause, pushStdin, closeStdin, takeGift, uploadVfsFile,
    deleteVfsFile, saveState, deleteState,
  ]);

  const isRunning = runs(activity);
  const blocked = reads(activity);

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
      activity,
      isRunning,
      isAssembling,
      isHalted,
      programLoaded: program !== null,
      program,
      gifts,
      error,
      paused: error != null && error === pauseText,
      errorCard: errorCard?.error === error ? errorCard.card : null,
      assemblyErrors,
      errorsIn: errorsIn?.of === assemblyErrors ? errorsIn.files : null,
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
      keptFilesRef,
      assemble,
      assembleTyped,
      tellBuild,
      isUnsaid,
      showRefusal,
      isBuilding,
      assembleForTool,
      ...inTurn,
      seek,
      record,
      canStepBack,
      stepCount,
      savedStates,
      loadState,
      onMove,
      stopReason: stopAt === stepCount && !isRunning ? stop : null,
      semicolons,
      assembleSaid,
      reset,
      toggleBreakpoint,
      clearAllBreakpoints,
      remapBreakpoints,
      getMemory,
      getMemoryMapped,
      readMemory,
      stdinGiven,
      inputParts,
      setSnapshotsPaused,
      setRealTime,
      setWindowSize,
      lint,
      putFilesBack,
      readVfsFile,
      resolveLabel,
      m4Expand,
      tryBuild,
      watchMachine: watchProgram,
      setBreakpointAddress,
      clearBreakpointAddress,
      resolveBreakpointAddr,
      gdbLabels,
      restoreBookmark,
      clearConsole,
      dirtyAddrs,
      replayFrames: readReplayFrames(),
      seekReplay,
    }),
    [
      isLoaded, loadError, registers, fpRegisters, changedFpRegs, vectorRegisters, sp, pc, nzcv, changedRegs,
      activity, isRunning, isAssembling, isHalted, program, gifts, error, pauseText, errorCard, assemblyErrors, errorsIn, breakpoints,
      droppedBreakpoints,
      currentLine, externalCall, frames, frameLayout, callCard, lineLabel, programLines, noteRows, instructions, codeBase, memoryRegions,
      stdout, stderr, notes, blocked,
      wantsTerminal, setOutputTap,
      exitCode, hostedMode, vfsFiles, canStepBack, stepCount,
      savedStates, assemble, assembleTyped, tellBuild, isUnsaid, showRefusal, isBuilding, assembleForTool, inTurn, seek, record, loadState,
      onMove, stop, stopAt, semicolons, assembleSaid, reset, toggleBreakpoint, clearAllBreakpoints, remapBreakpoints,
      getMemory, getMemoryMapped, readMemory,
      stdinGiven, inputParts, setSnapshotsPaused, setRealTime, setWindowSize, lint, putFilesBack, readVfsFile, resolveLabel, m4Expand, tryBuild, watchProgram,
      setBreakpointAddress, clearBreakpointAddress, resolveBreakpointAddr, gdbLabels, restoreBookmark,
      clearConsole, dirtyAddrs, readReplayFrames, seekReplay,
    ],
  );
}
