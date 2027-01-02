"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { FullChromeBridge } from "@/components/playground/FullChromeSurface";
import { useEmulator } from "@/lib/emulator/use-emulator";
import type { LintWarning, StepGoal } from "@/lib/emulator/emulator-state";
import type { IsVoid } from "@/lib/emulator/newest-press";
import { hasAssemblableContent } from "@/lib/emulator/source-lines";
import { loadSavedProgram, useAutoSave, useRecentPrograms, type Typed } from "@/lib/playground/auto-save";
import {
  hasMark,
  isSites,
  leavesBehind,
  marksOf,
  nameForRecents,
  type NextProgram,
  type OpenProgram,
} from "@/lib/playground/recent-programs";
import type { HandoffPayload } from "@/lib/playground/playground-handoff";
import type { ProgramCheck } from "@/lib/playground/program-checks";
import { parseArgs } from "@/lib/playground/args";
import { formatAsm } from "@/lib/asm/asm-formatter";
import { rowCodes } from "@/lib/playground/row-codes";
import { useLiveBuild } from "@/lib/playground/use-live-build";
import { usePageRun } from "@/lib/playground/use-page-run";
import { useWorkingSet } from "@/lib/playground/use-working-set";
import type { Action } from "@/lib/playground/commands";
import { buildPaletteCommands } from "@/lib/playground/palette-commands";
import { Editor } from "@/components/playground/lazy-editor";
import { FramesView } from "@/components/playground/lazy-frames";
import { CallCard } from "@/components/playground/lazy-call-card";
import { RegisterPanel } from "@/components/panels/RegisterPanel";
import { ConsolePanel } from "@/components/panels/ConsolePanel";
import { EmbedLayout } from "@/components/playground/EmbedLayout";
import { RunSentence } from "@/components/playground/RunSentence";
import { Sheet } from "@/components/playground/Sheet";
import {
  combineSources,
  type SourceFile,
} from "@/components/playground/MultiFileTabs";
import { FullChromeSurface } from "@/components/playground/lazy-full-chrome";
import { countLines, MAIN_FILE, resolveLine, type Workspace } from "@/lib/playground/file-map";
import { useEmbeddableState } from "@/components/playground/use-embeddable-state";
import { useToast } from "@/components/ui/Toast";
import type {
  EmbeddablePlaygroundHandle,
  EmbeddablePlaygroundProps,
} from "@/components/playground/EmbeddablePlayground";

// ---------------------------------------------------------------------------
// Inner core: mounted from the first render, so a press or text that engages a
// frame lands on the control it was aimed at. The hub's worker and wasm wait
// for `engaged`, which the outer component sets.
// ---------------------------------------------------------------------------

/** An embed control that needs the machine loaded. */
type Press = "run" | "step" | "back" | "check" | StepGoal | { goTo: number | (() => number | null) };

const cameFrom = (source: string, { stem, files }: Pick<OpenProgram, "stem" | "files"> = {}) => ({
  source,
  stem,
  marks: stem === undefined ? undefined : marksOf({ body: source, files }),
});

const NOTHING_SHARED: readonly number[] = [];
const NO_FILES: SourceFile[] = [];
const never = () => () => {};

type EmbeddableCoreProps = EmbeddablePlaygroundProps & {
  registerHandle: (handle: EmbeddablePlaygroundHandle | null) => void;
  /** False until a press, focus or scroll asks for the machine. */
  engaged?: boolean;
};

export function EmbeddableCore({
  chrome,
  startSource,
  serverSource,
  startFiles,
  startSaved,
  startArgs,
  startStdin,
  startCursor,
  startChecks,
  fromShare,
  picture,
  readOnly,
  staticEditor,
  registerView,
  registerHeadingLevel,
  showRun = true,
  showReset = true,
  showStep = true,
  showBack = true,
  showCheck = true,
  showArgs = false,
  onStateChange,
  onSourceChange,
  onCheckStart,
  onCheck,
  sharedRegisters = NOTHING_SHARED,
  onOpenCommandPalette,
  onOpenShortcutsHelp,
  onOpenShareDialog,
  onToggleTheme,
  fileName,
  lead,
  tail,
  registerHandle,
  engaged = true,
}: EmbeddableCoreProps) {
  const emu = useEmulator(engaged);
  // Engaged as well as loaded: the hub's test fake reports loaded from the start.
  const ready = engaged && emu.isLoaded;
  const run = usePageRun(emu);
  const stepsDone = useSyncExternalStore(run.subscribe, run.stepsDone, run.stepsDone);
  const isBackAtStart = useSyncExternalStore(run.subscribe, run.isBackAtStart, run.isBackAtStart);
  const isDrawing = useSyncExternalStore(run.subscribe, run.isDrawing, run.isDrawing);
  // The hub as a latest-value ref (synced in the effect further down, with
  // the other such refs). Declared here because callbacks and hooks all the
  // way through the body read the machine through it: the hub is a NEW object
  // after every snapshot, so a closure over the render's object freezes
  // mid-command state.
  const emuRef = useRef(emu);
  // The full surface's own actions, published from inside it once its chunk
  // lands. Null on embed and checker, which never load that module, and null
  // for the first frames of full chrome, which is why the handle waits for it.
  const fullRef = useRef<FullChromeBridge | null>(null);
  const [fullReady, setFullReady] = useState(false);
  const registerFullChrome = useCallback((bridge: FullChromeBridge | null) => {
    fullRef.current = bridge;
    setFullReady(bridge !== null);
  }, []);
  // `typed` goes with the text: true only when the editor says the student made
  // the edit. Every other way a program gets in says nothing and is not saved
  // on leaving.
  const [{ source, typed }, setBuffer] = useState<{ source: string; typed: Typed }>({
    source: startSource ?? "",
    typed: false,
  });
  const sourceRef = useRef(source);
  // The check under way, from its press to its verdict. It judges one source:
  // another one, a reset or leaving ends it.
  const checkRef = useRef<AbortController | null>(null);
  const [checking, setChecking] = useState(false);
  const endCheck = useCallback(() => {
    if (!checkRef.current) return;
    checkRef.current.abort();
    checkRef.current = null;
    setChecking(false);
  }, []);
  useLayoutEffect(() => endCheck, [source, endCheck]);
  // What the last visit left open, and whether that is what opens now.
  const [saved] = useState(() => startSaved ?? loadSavedProgram());
  const isSaved = !fromShare && saved.body === startSource;
  // The example the open program came from, its main.asm as it came in, and what tells that some of it is left.
  const [came] = useState(() => cameFrom(source, isSaved ? saved : {}));
  const cameRef = useRef(came);
  const setSource = useCallback((next: string, typed: Typed = false) => {
    // Another text brought in is no version of the example, nor is what an undo brings back from before it.
    const isOther = !typed || (typed !== true && sourceRef.current === cameRef.current.source);
    if (isOther && next !== sourceRef.current) cameRef.current = cameFrom(next);
    setBuffer((was) => (was.source === next ? was : { source: next, typed }));
  }, []);
  // Advisory pre-assembly lint: frame-balance and m4-hygiene warnings and the
  // frame check, refreshed shortly after the student stops typing. Warnings,
  // never errors: assembling stays available regardless.
  const [lintWarnings, setLintWarnings] = useState<LintWarning[]>([]);
  const [argsText, setArgsText] = useState(startArgs ?? "");
  const [cursor, setCursor] = useState<{ line: number; column: number }>(
    startCursor ?? { line: 1, column: 1 },
  );
  const [extraFiles, setFiles] = useState<SourceFile[]>(startFiles ?? saved.files);
  // A change to the files is the student's own unless the caller says a
  // program brought them; `typed` covers the text and the files together.
  const setExtraFiles = useCallback((next: SourceFile[], typed: Typed = true) => {
    setFiles(next);
    if (typed) setBuffer((was) => (was.typed === typed ? was : { ...was, typed }));
  }, []);
  // Latest-value refs for the buffers, synced with the others further down.
  // Declared here because the effects and callbacks below already read them.
  const extraFilesRef = useRef(extraFiles);
  const argsRef = useRef(argsText);
  // The checks panel's list (full chrome only), never saved; every program
  // handoff replaces it with the payload's checks or none.
  const [checks, setChecks] = useState<ProgramCheck[]>(startChecks ?? []);
  const [activeFile, setActiveFile] = useState<number>(-1);
  // The workspace as the machine last saw it. Lines the machine reports
  // (current line, errors, faults) resolve against this, not the live buffers,
  // or an unrelated edit moved the marker or an error into another file.
  const [assembledLayout, setAssembledLayout] = useState<{
    main: string;
    extras: SourceFile[];
  } | null>(null);

  // Jump to the first error in the file that owns it. The nonce re-fires the
  // jump when the student re-assembles unchanged code.
  const [errorFocus, setErrorFocus] = useState<{ line: number; nonce: number } | null>(null);
  // An error that comes back with a save of the program on screen was jumped
  // to when it was new, and leaves the caret alone.
  const jumpedRef = useRef(new WeakSet<object>());
  // Read through a ref, not the layout state, so the jump keeps its single
  // dependency on the errors themselves.
  const assembledLayoutRef = useRef<{ main: string; extras: SourceFile[] } | null>(null);
  const pinAssembledLayout = useCallback((main: string, extras: SourceFile[]) => {
    const layout = { main, extras };
    assembledLayoutRef.current = layout;
    setAssembledLayout(layout);
  }, []);
  useEffect(() => {
    const first = emu.assemblyErrors[0];
    if (first && first.line > 0 && !jumpedRef.current.has(emu.assemblyErrors)) {
      jumpedRef.current.add(emu.assemblyErrors);
      const pinned = emuRef.current.errorsIn ?? assembledLayoutRef.current;
      const loc = resolveLine(
        first.line,
        pinned?.main ?? sourceRef.current,
        pinned?.extras ?? extraFilesRef.current,
      );
      setActiveFile(loc.file);
      // A keyboard in the terminal pane stays there; the line is still marked.
      if (!document.activeElement?.closest('[role="application"]')) {
        setErrorFocus({ line: loc.line, nonce: Date.now() });
      }
    }
  }, [emu.assemblyErrors]);
  const toast = useToast();

  // A dot set before assembling can sit where nothing runs (below the last
  // instruction). The assemble drops it, and the student is told which one
  // and why rather than watching it vanish.
  useEffect(() => {
    const dropped = emu.droppedBreakpoints;
    if (dropped.length === 0) return;
    const pinned = assembledLayoutRef.current;
    const where = dropped.map((line) => {
      const loc = resolveLine(
        line,
        pinned?.main ?? sourceRef.current,
        pinned?.extras ?? extraFilesRef.current,
      );
      return `${loc.name} line ${loc.line}`;
    });
    toast.info(
      dropped.length === 1
        ? `removed the breakpoint on ${where[0]}: no instruction runs at or after that line`
        : `removed the breakpoints on ${where.join(", ")}: no instruction runs at or after those lines`,
    );
  }, [emu.droppedBreakpoints, toast]);

  // Replacing the program text drops the launch mode: it belongs to the
  // program that set it, and a stale mode would send an unrelated
  // program's run to the terminal pane.
  const loadSource = useCallback((next: string, _label?: string) => {
    setSource(next);
    fullRef.current?.onSourceReplaced();
  }, [setSource]);


  // The site's own program as it was opened. Null when what is open came from
  // anywhere else: it may be the student's work.
  const siteProgramRef = useRef<NextProgram | null>(
    fromShare || (isSaved && !saved.site)
      ? null
      : { source: startSource ?? "", files: isSaved ? saved.files : startFiles },
  );
  // The program on screen as a recent entry holds it, or with other `files`,
  // or as its text was when it was assembled. No args is left unsaid: a
  // phone's args box may not have restored this program's yet.
  const openProgram = useCallback((files = extraFilesRef.current, body = sourceRef.current): OpenProgram => {
    const open = { body, files };
    const { stem, marks } = cameRef.current;
    return {
      ...open,
      args: argsRef.current || undefined,
      launch: fullRef.current?.launch(),
      stem: marks && hasMark(marks, open) ? stem : undefined,
      site: siteProgramRef.current !== null && !leavesBehind(open, siteProgramRef.current),
    };
  }, []);
  // Only the full playground persists to the shared auto-save buffer; embed
  // and checker surfaces carry host-supplied programs that must not overwrite
  // the user's saved playground work.
  const withTheirs = useAutoSave(source, chrome === "full", typed, extraFiles, openProgram, saved);
  const recent = useRecentPrograms(chrome === "full", withTheirs);
  const { push } = recent;
  // `next` is what takes its place; an assemble and an undo have none. All but
  // the site's own is kept, unless `open` is only a version of what stays open.
  const fileProgram = useCallback(
    (open: OpenProgram, next?: NextProgram) =>
      push(nameForRecents(open.body), open.body, { kept: !open.site, ...open }, next),
    [push],
  );

  // A boot buffer that arrived through a handoff (a share link or bundle
  // opened in a fresh tab) displaced the autosave before the first
  // debounced write could run; keep that prior work reachable through
  // recents instead of silently overwriting it. On a normal boot the
  // autosave IS the start buffer, so nothing is pushed. In a layout effect,
  // so that it comes before useAutoSave's first effect, as in every other
  // load: filing calls off the save that is waiting, and that is the start
  // buffer's own from then on.
  useLayoutEffect(() => {
    if (chrome !== "full") return;
    const start = { source: startSource ?? "", files: startFiles ?? saved.files };
    if (leavesBehind(saved, start)) fileProgram(saved, start);
    // Mount-only: the boot buffer comparison is meaningful exactly once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Input seeds and the working file set: what the machine needs on it that
  // is not the program text, and the record assemble's reset restores from.
  const {
    applySeeds,
    writtenRef,
    stageVfsFile,
    copyVfsFile,
    removeVfsFile,
    seedFromPayload,
    workingFiles,
    readHome,
  } = useWorkingSet({
    isHome: chrome === "full",
    startStdin,
    machine: emuRef,
    machineLoaded: ready,
  });


  // What the embed last assembled, for the run and check gates further down.
  // Declared here because loadProgram clears it.
  const lastRunSourceRef = useRef<string | null>(null);
  // Every press that moves the program goes through these (newest-press.ts). A
  // function here that is told `isVoid` is the work of one, and begins none itself.
  const { presses } = run;
  const loadProgram = useCallback(
    (payload: HandoffPayload, isSave = false) => {
      // The replaced program stays recoverable through recents, helper files
      // and all; repeats do not stack up there.
      const open = openProgram();
      if (chrome === "full" && leavesBehind(open, payload)) fileProgram(open, payload);
      siteProgramRef.current = isSites(payload) ? payload : null;
      cameRef.current = cameFrom(payload.source, payload);
      jumpedRef.current = new WeakSet();
      // A new program starts on a clean machine, breakpoints included: reset
      // keeps them for the same program, but a shorter new one could inherit
      // dots no click can reach. A save brings the dots it had, and gdb's
      // labels are looked up in its program as after any assemble.
      if (isSave) emuRef.current.remapBreakpoints(() => null);
      else emuRef.current.clearAllBreakpoints();
      presses.clear();
      emuRef.current.reset();
      // The payload's stdin and files become this program's seeds; the working
      // set decides which reach the machine (the full playground drops stdin so
      // a reading program waits for the student at the console).
      seedFromPayload(payload);
      setBuffer({ source: payload.source, typed: false });
      // A program handoff replaces the whole workspace: stale helper
      // files from earlier work must not concatenate into the new
      // program at its next assemble.
      setExtraFiles(payload.files ?? [], false);
      setActiveFile(-1);
      setChecks(payload.checks ?? []);
      // The launch mode, the console watermark and the shared-program banner
      // all live on the full surface; it settles them and hands back the value
      // the args box should take, which for a two-faced example its mode owns.
      setArgsText(fullRef.current?.onProgramLoaded(payload) ?? payload.args ?? "");
      setCursor(payload.cursor ?? { line: 1, column: 1 });
      lastRunSourceRef.current = null;
    },
    [chrome, presses, openProgram, fileProgram, seedFromPayload, setExtraFiles],
  );

  // Whether the text does not build while the machine has a program: that one
  // stays, and the student is told why. True too where a newer press came meanwhile.
  const isRefused = useCallback(async (files: Workspace, isVoid: IsVoid): Promise<boolean> => {
    const { program, tryBuild, showRefusal, watchMachine } = emuRef.current;
    const text = combineSources(files.main, files.extras);
    if (!program || program.forTool || !hasAssemblableContent(text)) return false;
    // It was built from this very text, so the press need not wait for a try.
    if (program.source === text) return false;
    const isReplaced = watchMachine();
    const tried = await tryBuild(text, false);
    if (isVoid()) return true;
    if (tried.success) return false;
    if (!isReplaced()) showRefusal(tried, files);
    return true;
  }, []);

  // Joins the helper files onto main so `bl func` resolves across files, and
  // re-applies the input seeds after a success, since assembling reset the
  // machine. Returns whether it worked so assemble-and-run can stop there.
  const assembleNow = useCallback(async (isVoid: IsVoid): Promise<boolean> => {
    if (source.trim().length > 0) fileProgram({ ...openProgram(), kept: false });
    const files = { main: source, extras: extraFiles };
    if (await isRefused(files, isVoid)) return false;
    // The assemble resets the machine and empties the console, so a
    // previous session's watermark points at bytes that are gone.
    fullRef.current?.onAssemble(files, argsText);
    // Pin the workspace the machine is about to see BEFORE awaiting: every
    // combined line it reports back is numbered against exactly these
    // buffers, however much the student types while the assemble is in
    // flight.
    pinAssembledLayout(source, extraFiles);
    const ok = await emu.assemble(combineSources(source, extraFiles), parseArgs(argsText), files);
    if (ok) applySeeds();
    return ok;
  }, [
    source,
    openProgram,
    fileProgram,
    emu,
    extraFiles,
    argsText,
    applySeeds,
    isRefused,
    pinAssembledLayout,
  ]);
  const assembleWithHistory = useCallback(async () => (await presses.begin(assembleNow)) === true, [presses, assembleNow]);

  // An embed and a checker have main.asm alone: the helper files are the
  // playground's own.
  const runKey = `${argsText}\n${source}`;
  // How many of its assembles are on their way. The live build stays out of them.
  const assemblingRef = useRef(0);
  const assembleEmbed = useCallback(async (isVoid: IsVoid) => {
    assemblingRef.current++;
    try {
      if (await isRefused({ main: source, extras: NO_FILES }, isVoid)) return false;
      lastRunSourceRef.current = runKey;
      const ok = await emu.assemble(source, parseArgs(argsText));
      if (ok) applySeeds();
      return ok;
    } finally {
      assemblingRef.current--;
    }
  }, [emu, source, argsText, runKey, applySeeds, isRefused]);

  // The text is built as it is typed, and the frames' program once the reader
  // touches it: it stands then where the page's picture of it does.
  const files = useMemo(
    () => ({ main: source, extras: chrome === "full" ? extraFiles : NO_FILES }),
    [chrome, source, extraFiles],
  );
  const opensAtEndRef = useRef(picture !== undefined);
  // F9 outside the editor and the palette's breakpoint row act on this line.
  // Only main.asm's caret reaches the shell; on another file's tab the
  // editor's own F9 does it.
  const caretLine = activeFile === MAIN_FILE ? cursor.line : null;
  const live = useLiveBuild({
    emu,
    emuRef,
    run,
    isReady: ready && (chrome !== "full" || fullReady),
    files,
    args: argsText,
    caretLine,
    isTaken: () => assemblingRef.current > 0 || (fullRef.current?.hasSession() ?? false),
    opensAt: () => ({ step: 0, isAtEnd: opensAtEndRef.current }),
    applySeeds,
    onBuilt: (files, args) => {
      opensAtEndRef.current = false;
      lastRunSourceRef.current = `${args}\n${files.main}`;
      fullRef.current?.onAssemble(files, args);
      pinAssembledLayout(files.main, files.extras);
    },
  });
  const { act, step, goTo, pause, shown } = live;
  const [isPictured, setIsPictured] = useState(picture !== undefined);
  if (isPictured && (shown.program !== null || source !== startSource)) setIsPictured(false);
  const canStepBack = isPictured || (shown.programLoaded && !shown.isRunning && (stepsDone ?? shown.stepCount) > 0);
  // A program built with the typing is one the student works on once they act on it.
  const wasUnsaid = useRef(false);
  useEffect(() => {
    const isTold = wasUnsaid.current && !emu.isUnsaid && emu.program !== null;
    wasUnsaid.current = emu.isUnsaid;
    if (isTold && chrome === "full") fileProgram({ ...openProgram(), kept: false });
  }, [emu.isUnsaid, emu.program, chrome, fileProgram, openProgram]);

  // Embed and checker have no assemble button, so run assembles first when
  // nothing is loaded, the source or args changed (`runKey`), or the program
  // finished; an unchanged program plays on from where it stands. A failed
  // assemble skips the run. `fromTop` is Ctrl+Enter's assemble-and-run.
  const runEmbed = useCallback(async (isVoid: IsVoid, fromTop = false) => {
    const { instructions, isHalted, isRunning } = emuRef.current;
    const stale =
      fromTop ||
      instructions.length === 0 ||
      lastRunSourceRef.current !== runKey ||
      isHalted;
    if (stale ? !(await assembleEmbed(isVoid)) || isVoid() : isRunning) return;
    emuRef.current.run();
  }, [runKey, assembleEmbed]);

  // A step on a finished program restarts it from the top, exactly as Run does.
  // Where the text does not build it goes on in the program that is drawn.
  const freshEmbed = useCallback(async (isVoid: IsVoid) => {
    const { instructions, isHalted } = emuRef.current;
    const stale =
      instructions.length === 0 ||
      (!live.older && lastRunSourceRef.current !== runKey) ||
      isHalted;
    return !stale || ((await assembleEmbed(isVoid)) && !isVoid());
  }, [live.older, runKey, assembleEmbed]);
  // For a press whose turn comes later: the text may be another by then.
  const freshEmbedRef = useRef(freshEmbed);
  useLayoutEffect(() => {
    freshEmbedRef.current = freshEmbed;
  }, [freshEmbed]);

  // Run and reset go through the full surface when it is mounted: in terminal
  // mode a run press hands the pane over instead of running, and a reset has
  // to stand a live foreground session down first. Embed and checker have
  // neither, so they take the machine straight.
  const runProgram = useCallback(() => {
    const full = fullRef.current;
    if (full) full.run();
    else act(() => void emuRef.current.run());
  }, [act]);
  const { restart } = live;
  const resetMachine = useCallback(() => {
    presses.clear();
    opensAtEndRef.current = false;
    setIsPictured(false);
    endCheck();
    restart(() => {
      const full = fullRef.current;
      if (full) full.resetMachine();
      else emuRef.current.reset();
    });
  }, [presses, endCheck, restart]);

  const toggleBreakpoint = useCallback(
    (line: number) => {
      if (emu.toggleBreakpoint(line, live.older !== null)) return;
      const loc = resolveLine(line, sourceRef.current, extraFilesRef.current);
      toast.info(`no breakpoint on ${loc.name} line ${loc.line}: no instruction runs at or after that line`);
    },
    [emu, live.older, toast],
  );
  const toggleBreakpointAtCaret = useCallback(() => {
    if (caretLine == null) toast.show("put the caret on a line in the editor, then press F9");
    else toggleBreakpoint(caretLine);
  }, [caretLine, toggleBreakpoint, toast]);
  // Step over, step out and run to cursor. The embed's cold or finished
  // machine assembles first, as its step does; full chrome's wait for one.
  const runUntil = useCallback(
    (goal: StepGoal) => {
      const target = goal === "cursor" ? caretLine : goal;
      if (target == null) toast.show("put the caret on a line in main.asm first");
      else
        act(async (isVoid) => {
          if (chrome === "full" || (await freshEmbedRef.current(isVoid))) await run.begun(emuRef.current.runUntil(target));
        });
    },
    [act, caretLine, chrome, run, toast],
  );

  // The command Action[] is built from the state that lives here (source,
  // launch mode, hub) and surfaced through the handle so a host-rendered
  // palette reuses it. The table itself is a pure function of these deps.
  const buildCommands = useCallback(
    (): Action[] =>
      buildPaletteCommands({
        blocked: emu.blocked,
        programLoaded: emu.programLoaded,
        isRunning: emu.isRunning,
        canStepBack,
        launchable: fullRef.current?.launchable() ?? false,
        source,
        caretLine,
        toggleBreakpoint: toggleBreakpointAtCaret,
        assemble: () => void assembleWithHistory(),
        step: () => step(1),
        stepBack: () => step(-1),
        runUntil,
        run: () => runProgram(),
        pause,
        reset: () => resetMachine(),
        launchInteractive: () => fullRef.current?.launchInteractive(),
        formatSource: () => {
          const next = formatAsm(source);
          setSource(next, true);
          toast.show("source formatted");
        },
        openShare: () => onOpenShareDialog?.(),
        openShortcuts: () => onOpenShortcutsHelp?.(),
        openTutorials: () => fullRef.current?.openTutorials(),
        openWalkthrough: () => fullRef.current?.openWalkthrough(),
        openConverter: () => fullRef.current?.openConverter(),
        toggleTheme: () => onToggleTheme?.(),
      }),
    [emu, canStepBack, step, pause, assembleWithHistory, runProgram, resetMachine, source, setSource, caretLine, toggleBreakpointAtCaret, runUntil, toast, onOpenShareDialog, onOpenShortcutsHelp, onToggleTheme],
  );

  // Latest-value refs so the imperative handle stays a stable object while
  // still reading live editor / hub state when the host calls a method. The
  // react-hooks rules forbid writing a ref during render, so they are synced
  // in a layout effect: every layout effect in a commit runs before any
  // passive one, so a child's effect reads this render's hub. Synced in a
  // passive effect, they lagged the terminal's self-attach in the same
  // commit, which then missed the chunk that turned raw mode on.
  const cursorRef = useRef(cursor);
  const checksRef = useRef(checks);
  const onStateChangeRef = useRef(onStateChange);
  const onSourceChangeRef = useRef(onSourceChange);
  const assembleRef = useRef(assembleWithHistory);
  const runEmbedRef = useRef(runEmbed);
  const loadProgramRef = useRef(loadProgram);
  const buildCommandsRef = useRef(buildCommands);
  const toggleBreakpointRef = useRef(toggleBreakpointAtCaret);
  const runUntilRef = useRef(runUntil);
  useLayoutEffect(() => {
    emuRef.current = emu;
    sourceRef.current = source;
    extraFilesRef.current = extraFiles;
    argsRef.current = argsText;
    cursorRef.current = cursor;
    checksRef.current = checks;
    onStateChangeRef.current = onStateChange;
    onSourceChangeRef.current = onSourceChange;
    assembleRef.current = assembleWithHistory;
    runEmbedRef.current = runEmbed;
    loadProgramRef.current = loadProgram;
    buildCommandsRef.current = buildCommands;
    toggleBreakpointRef.current = toggleBreakpointAtCaret;
    runUntilRef.current = runUntil;
  }, [emu, source, extraFiles, argsText, cursor, checks, onStateChange, onSourceChange, assembleWithHistory, runEmbed, loadProgram, buildCommands, toggleBreakpointAtCaret, runUntil]);

  // The buffer itself, which onStateChange deliberately does not mirror (its
  // ten fields are the machine's outcome, not the editor's). Fires on mount
  // too, so a host that persists the buffer sees the value it started from
  // and can tell an untouched program from an edited one.
  useEffect(() => {
    onSourceChangeRef.current?.(source, typed !== false);
  }, [source, typed]);

  // A static view that is not read-only is a caller mistake: there is no input
  // path to honour, so the program would silently be uneditable.
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" && staticEditor && !readOnly) {
      console.warn(
        "EmbeddablePlayground: staticEditor renders a read-only view; pass readOnly too.",
      );
    }
  }, [staticEditor, readOnly]);

  const currentState = useEmbeddableState({ emu: shown, emuRef, onStateChangeRef });

  // Check grades a run of the current source, never what a stale run left
  // behind, which could pass code the student already changed. It uses the
  // authored args, not the box's: the expected output was written for them.
  // The emulator bounds the run; the 10 s cap on the poll is only a safety net.
  const checkKey = `${startArgs ?? ""}\n${source}`;
  const checkEmbed = useCallback(async (signal: AbortSignal) => {
    // A run that stopped short of its end (parked on a read, paused, faulted)
    // is not a result to grade, so it runs again from the top like a stale one.
    // A faulted Run may also have read input the student typed, and a program
    // that was built with the typing has had what was typed before it.
    if (
      emu.instructions.length === 0 ||
      lastRunSourceRef.current !== checkKey ||
      !emuRef.current.isHalted ||
      emuRef.current.isUnsaid ||
      emuRef.current.error != null
    ) {
      lastRunSourceRef.current = checkKey;
      // A check that ends meanwhile takes its run with it: the output would
      // still come, and on a phone bring the console up over the code.
      const stop = () => emuRef.current.reset();
      signal.addEventListener("abort", stop);
      const isOn = await presses.begin(async (isVoid) => {
        const ok = await emu.assemble(source, parseArgs(startArgs ?? ""));
        // A failed assemble must not reach the grader (mirroring runEmbed):
        // grading the stale machine marked structural checks green against
        // source that never built. The editor markers and the error banner
        // already say why nothing was graded.
        if (!ok || signal.aborted || isVoid()) return false;
        // Same post-assemble seeding as Run: the exercise's stdin and
        // fixtures must be on the freshly reset machine before it runs.
        applySeeds();
        // Then end of input, as `./program < input` gives on the servers: a
        // read past the authored input sees end of file instead of waiting
        // for a key nobody will press. Run keeps the input open for typing.
        emu.closeStdin();
        emu.run();
        return true;
      });
      if (isOn !== true) return;
      const startedAt = Date.now();
      // emuRef (the hub is a new object every render) shows the run a render
      // late: with no step taken and no error it is still the unrun machine.
      do {
        await new Promise<void>((resolve) => setTimeout(resolve, 16));
      } while (
        (emuRef.current.isRunning || (emuRef.current.stepCount === 0 && emuRef.current.error == null)) &&
        Date.now() - startedAt < 10_000
      );
      signal.removeEventListener("abort", stop);
    }
    if (!signal.aborted) await onCheck?.(currentState(), signal);
  }, [emu, presses, source, startArgs, checkKey, onCheck, currentState, applySeeds]);
  const startCheck = useCallback(async () => {
    const check = checkRef.current;
    if (!check) return; // it ended while it waited for the emulator
    try {
      await checkEmbed(check.signal);
    } finally {
      if (checkRef.current === check) {
        checkRef.current = null;
        setChecking(false);
      }
    }
  }, [checkEmbed]);

  // Stable handle identity; every method reads through a latest-value ref so
  // the object never needs rebuilding (no re-registration churn).
  const handle = useMemo<EmbeddablePlaygroundHandle>(
    () => ({
      assemble: () => assembleRef.current(),
      // The full surface owns the run press (terminal mode hands the pane
      // over), so it owns this too; embed and checker run the machine.
      assembleAndRun: () => {
        const full = fullRef.current;
        if (full) {
          full.assembleAndRun();
          return;
        }
        // The embed's own run, from the top: main.asm alone, as its run press
        // assembles it. The workspace assemble would link the playground's
        // stored helper files into a lesson's program and file it in recents.
        void presses.begin((isVoid) => runEmbedRef.current(isVoid, true));
      },
      // Run, step, and back cannot pass a blocked read (the machine just
      // re-blocks), so while stdin is awaited they no-op like the disabled
      // buttons; assemble and reset stay live as the two real exits.
      run: () => {
        if (!emuRef.current.blocked) runProgram();
      },
      pause,
      step: () => {
        if (!emuRef.current.blocked) step(1);
      },
      stepBack: () => step(-1),
      runUntil: (goal: StepGoal) => {
        if (!emuRef.current.blocked) runUntilRef.current(goal);
      },
      reset: () => resetMachine(),
      notifyError: (message: string) => toast.error(message),
      loadSource: (next: string) => loadSource(next),
      loadProgram: (payload: HandoffPayload) => {
        if (fullRef.current?.mayOpen(payload) ?? true) loadProgramRef.current(payload);
      },
      getSource: () => sourceRef.current,
      getFiles: () => extraFilesRef.current,
      getArgs: () => argsRef.current,
      getCursor: () => cursorRef.current,
      getChecks: () => checksRef.current,
      getCommands: () => buildCommandsRef.current(),
      toggleBreakpoint: () => toggleBreakpointRef.current(),
    }),
    // `toast` is referentially stable (useToast memoizes it); notifyError
    // reads it, so it belongs in the dependency list.
    [loadSource, runProgram, resetMachine, toast, step, pause, presses],
  );

  // A press that needs the machine before it has loaded (the press that
  // engaged the frame, or one while the hub starts) is done once it can be.
  const doPress = useCallback(
    (press: Press) => {
      if (typeof press === "object") return goTo(press.goTo);
      if (press === "check") return void startCheck();
      if (press === "back") return step(-1);
      // Nothing is there that it could wait for, and it builds by itself.
      if (press === "run" && emuRef.current.program === null && presses.isFree) return void presses.begin(runEmbedRef.current);
      opensAtEndRef.current = false;
      if (press === "run") act((isVoid) => runEmbedRef.current(isVoid));
      else if (press !== "step") runUntil(press);
      else
        act(async (isVoid) => {
          if (await freshEmbedRef.current(isVoid)) await run.step(1, isVoid);
        });
    },
    [act, goTo, presses, run, step, startCheck, runUntil],
  );
  const queuedRef = useRef<{ press: Press; isVoid: IsVoid } | null>(null);
  const pressWhenReady = useCallback(
    (press: Press) => {
      if (ready) return doPress(press);
      if (press !== "check") endCheck();
      presses.clear();
      queuedRef.current = { press, isVoid: presses.watch() };
    },
    [ready, presses, doPress, endCheck],
  );
  const pressCheck = useCallback(() => {
    if (checkRef.current) return; // it is of this source, or it would have ended
    const check = new AbortController();
    checkRef.current = check;
    setChecking(true);
    onCheckStart?.(check.signal);
    pressWhenReady("check");
  }, [onCheckStart, pressWhenReady]);
  useEffect(() => {
    const queued = queuedRef.current;
    if (!ready || !queued) return;
    queuedRef.current = null;
    if (!queued.isVoid()) doPress(queued.press);
  }, [ready, doPress]);

  // Register the handle only once the hub is loaded, so a queued host action
  // (flushed by the outer component on registration) lands on a live backend.
  // Full chrome waits for the surface's bridge too: a queued loadProgram that
  // arrived first would adopt no launch mode and drop no watermark.
  useEffect(() => {
    if (!ready) return;
    if (chrome === "full" && !fullReady) return;
    registerHandle(handle);
    return () => registerHandle(null);
  }, [chrome, ready, fullReady, handle, registerHandle]);



  // 400ms: long enough that a typing burst lints once, short enough that a
  // paused student sees warnings. A frame nobody has used has no editor yet,
  // and each frame on the page would re-render for nothing.
  useEffect(() => {
    if (!engaged) return;
    const handle = window.setTimeout(() => {
      void emuRef.current
        .lint(combineSources(source, extraFiles))
        .then(setLintWarnings)
        .catch(() => setLintWarnings([]));
    }, 400);
    return () => window.clearTimeout(handle);
  }, [engaged, source, extraFiles]);

  // What the machine says of a call that did not put a register back, less
  // the registers the host found the program sharing: in words for the
  // console, and in rows of four, the register first, for the stack view.
  const notes = useMemo(
    () => shown.notes.filter((note) => !sharedRegisters.some((register) => note.includes(` reads x${register}, but `))),
    [shown.notes, sharedRegisters],
  );
  const noteRows = useMemo(
    () => shown.noteRows.filter((_, i, rows) => !sharedRegisters.includes(rows[i - (i % 4)])),
    [shown.noteRows, sharedRegisters],
  );
  // An embed's own rows. Before its program is there they are empty.
  const rows = useMemo(() => countLines(source), [source]);
  const codes = useMemo(() => rowCodes(rows, shown.instructions), [rows, shown.instructions]);

  const written = useSyncExternalStore(never, () => source, () => serverSource ?? source);
  // The sheet goes along with the line that runs next after a step, a stop or a
  // way back to the start: not during a run, not where an assemble leaves the
  // student, and not for a build that came with the typing.
  const isFollowing = isBackAtStart || (!shown.isRunning && shown.stepCount > 0 && !shown.isUnsaid);
  // Before the first step it shows where the program begins, or the mistake that
  // stops it, for a text that somebody else wrote and for an Assemble.
  const isAtStart = !shown.isRunning && shown.stepCount === 0;
  const isAssembled = !shown.isUnsaid && shown.program !== null;
  const isNew = typed === false && (chrome === "full" || !engaged);
  const opensFor = !isAtStart ? null : isAssembled ? shown.program : isNew ? source : null;

  if (emu.loadError) {
    return (
      <div className="flex flex-col flex-1 min-h-0 items-center justify-center gap-3 px-6 text-center">
        <span className="text-button text-pencil">failed to load emulator</span>
        <pre className="text-label text-soft max-w-xl whitespace-pre-wrap">
          {emu.loadError}
        </pre>
        <span className="text-label text-soft">
          check the browser console for details, then reload the page
        </span>
      </div>
    );
  }

  // Full chrome keeps the loading beat: it is the page's primary content and
  // there is nothing else to show. Embed and checker paint their whole frame
  // immediately and let the registers and console fill in behind it, so the
  // layout is identical before and after the hub arrives and the host page's
  // largest element is not withheld for three init round trips.
  if (!emu.isLoaded && chrome === "full") {
    return (
      <div className="flex flex-1 min-h-0 items-center justify-center text-soft">
        loading emulator...
      </div>
    );
  }

  // embed / checker: the shared core plus a minimal control set. The panels
  // are built here, from the hub, and handed over as nodes; full-only panels
  // (and their code) never load on these surfaces at all.
  if (chrome !== "full") {
    // Until the reader touches it, the frame shows its program's finished run.
    // A read that the run stands at takes no focus yet.
    const seen = isPictured && picture ? { ...shown, ...picture.end, blocked: false } : shown;
    // Where that run ended, in the page's picture or on the machine.
    const isAtPicture =
      picture !== undefined &&
      (isPictured || (source === startSource && stepsDone === picture.steps && seen.stdout === picture.end.stdout));
    // A host that names the file its program writes gets the d and v views
    // too; every other embed keeps the x registers alone.
    const floatFiles =
      registerView === undefined
        ? {}
        : {
            openOn: registerView,
            fpRegisters: seen.fpRegisters,
            changedFpRegs: seen.changedFpRegs,
            vectorRegisters: seen.vectorRegisters,
            source,
            currentLine: seen.currentLine,
          };
    return (
      <EmbedLayout
        showRun={showRun}
        showReset={showReset}
        showStep={showStep}
        showBack={showBack}
        showCheck={chrome === "checker" && showCheck}
        args={showArgs ? { value: argsText, onChange: setArgsText } : undefined}
        isRunning={seen.isRunning}
        // Deliberately no programLoaded test: that is what keeps the
        // cold-start assemble-first press reachable by pointer.
        canStep={!seen.isRunning && !seen.blocked}
        canStepBack={canStepBack}
        error={seen.error}
        isPaused={seen.paused}
        onRun={() => pressWhenReady("run")}
        onReset={resetMachine}
        onStep={() => pressWhenReady("step")}
        onStepBack={() => pressWhenReady("back")}
        onRunUntil={pressWhenReady}
        stopReason={seen.stopReason}
        assembleSaid={seen.assembleSaid}
        onCheck={pressCheck}
        checking={checking}
        isQuiet={seen.isUnsaid}
        isWaiting={seen.blocked}
        isHalted={seen.isHalted}
        hasOutput={seen.stdout.length + seen.stderr.length > 0}
        lead={lead}
        tail={tail}
        sentence={<RunSentence run={run} atRest={isPictured ? picture?.sentence : undefined} hasStep={showStep} />}
        editor={
          <Sheet
            run={run}
            onGoTo={(goTo) => pressWhenReady({ goTo })}
            files={fileName && <span className="listing-name">{fileName}</span>}
            codes={codes}
            currentLine={seen.currentLine}
            older={live.older?.main}
            isBroken={live.isBroken}
            isQuiet={seen.isUnsaid}
            source={written}
            breakpoints={seen.breakpoints}
            onToggleBreakpoint={toggleBreakpoint}
            assemblyErrors={seen.assemblyErrors}
            followCurrentLine={isFollowing}
            opensFor={opensFor}
            picture={isPictured ? picture : undefined}
            note={!isPictured && isAtPicture ? picture.note : undefined}
            // Monaco loads only once the frame is in use.
            isAwake={engaged}
            readOnly={readOnly}
          >
            {staticEditor
              ? undefined
              : (sheet) => (
                  <Editor
                    sheet={sheet}
                    value={source}
                    onChange={readOnly ? () => {} : setSource}
                    currentLine={sheet.lit}
                    currentLineInCall={seen.externalCall != null}
                    breakpoints={seen.breakpoints}
                    onToggleBreakpoint={toggleBreakpoint}
                    assemblyErrors={seen.assemblyErrors}
                    lintWarnings={lintWarnings}
                    semicolons={seen.semicolons[0]}
                    onCursorChange={setCursor}
                    focusRequest={errorFocus}
                    followCurrentLine={isFollowing}
                    onRunShortcut={readOnly ? undefined : handle.assembleAndRun}
                    readOnly={readOnly}
                  />
                )}
          </Sheet>
        }
        registers={
          <RegisterPanel
            {...floatFiles}
            registers={seen.registers}
            changedRegs={seen.changedRegs}
            sp={seen.sp}
            pc={seen.pc}
            nzcv={seen.nzcv}
            frames={seen.frames}
            frameLayout={seen.frameLayout}
            running={seen.isRunning}
            headingLevel={registerHeadingLevel}
            isQuiet={seen.isUnsaid}
          />
        }
        stack={
          <FramesView
            frames={seen.frames}
            frameLayout={seen.frameLayout}
            registers={seen.registers}
            sp={seen.sp}
            pc={seen.pc}
            getMemory={seen.getMemory}
            readMemory={seen.readMemory}
            dirtyAddrs={seen.dirtyAddrs}
            memoryRegions={seen.memoryRegions}
            lineLabel={seen.lineLabel}
            programLines={seen.programLines}
            noteRows={noteRows}
            errorCard={seen.errorCard}
            programLoaded={seen.programLoaded}
            running={seen.isRunning}
          />
        }
        console={
          <ConsolePanel
            stdout={seen.stdout}
            stderr={seen.stderr}
            notes={notes}
            call={(seen.hostedMode || isAtPicture) && <CallCard {...seen} resting={isAtPicture ? picture.lastCall : null} />}
            blocked={seen.blocked}
            isQuiet={seen.isUnsaid}
            exitCode={isDrawing ? null : seen.exitCode}
            vfsFiles={seen.vfsFiles}
            pushStdin={emu.pushStdin}
            onInputSent={emu.resumeAfterInput}
            echoStdin={chrome !== "checker"}
            keyHints={false}
            stepButton={showStep}
            closeStdin={emu.closeStdin}
            uploadVfsFile={stageVfsFile}
            clearConsole={emu.clearConsole}
          />
        }
      />
    );
  }

  if (chrome === "full") {
    return (
      <FullChromeSurface
        emu={shown}
        emuRef={emuRef}
        run={run}
        stepsDone={stepsDone}
        isFollowing={isFollowing}
        opensFor={opensFor}
        live={live}
        restart={resetMachine}
        canStepBack={canStepBack}
        toggleBreakpoint={toggleBreakpoint}
        source={source}
        setSource={setSource}
        sourceRef={sourceRef}
        extraFiles={extraFiles}
        setExtraFiles={setExtraFiles}
        extraFilesRef={extraFilesRef}
        activeFile={activeFile}
        setActiveFile={setActiveFile}
        argsText={argsText}
        setArgsText={setArgsText}
        checks={checks}
        setChecks={setChecks}
        setCursor={setCursor}
        lintWarnings={lintWarnings}
        errorFocus={errorFocus}
        assembledLayout={assembledLayout}
        pinAssembledLayout={pinAssembledLayout}
        assemble={assembleWithHistory}
        assembleNow={assembleNow}
        loadProgram={loadProgram}
        recent={recent}
        openProgram={openProgram}
        fileProgram={fileProgram}
        withTheirs={withTheirs}
        applySeeds={applySeeds}
        stageVfsFile={stageVfsFile}
        copyVfsFile={copyVfsFile}
        removeVfsFile={removeVfsFile}
        workingFiles={workingFiles}
        readHome={readHome}
        writtenRef={writtenRef}
        fromShare={fromShare}
        onOpenCommandPalette={onOpenCommandPalette}
        onOpenShortcutsHelp={onOpenShortcutsHelp}
        onOpenShareDialog={onOpenShareDialog}
        registerBridge={registerFullChrome}
        onRunUntil={runUntil}
      />
    );
  }
}
