"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import type { FullChromeBridge } from "@/components/playground/FullChromeSurface";
import { useEmulator } from "@/lib/emulator/use-emulator";
import type { LintWarning, StepGoal } from "@/lib/emulator/emulator-state";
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
import { useAutoplay, useScrollHold } from "@/lib/playground/use-autoplay";
import { usePageRun } from "@/lib/playground/use-page-run";
import { useWorkingSet } from "@/lib/playground/use-working-set";
import type { Action } from "@/lib/playground/commands";
import { buildPaletteCommands } from "@/lib/playground/palette-commands";
import { Editor } from "@/components/playground/lazy-editor";
import { FramesView } from "@/components/playground/lazy-frames";
import { CallCard } from "@/components/playground/lazy-call-card";
import { StaticCodeView } from "@/components/playground/StaticCodeView";
import { RegisterPanel } from "@/components/panels/RegisterPanel";
import { ConsolePanel } from "@/components/panels/ConsolePanel";
import { EmbedLayout } from "@/components/playground/EmbedLayout";
import { Sheet } from "@/components/playground/Sheet";
import {
  combineSources,
  type SourceFile,
} from "@/components/playground/MultiFileTabs";
import { FullChromeSurface } from "@/components/playground/lazy-full-chrome";
import { MAIN_FILE, resolveLine } from "@/lib/playground/file-map";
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
type Press = "run" | "step" | "check" | StepGoal;

const cameFrom = (source: string, { stem, files }: Pick<OpenProgram, "stem" | "files"> = {}) => ({
  source,
  stem,
  marks: stem === undefined ? undefined : marksOf({ body: source, files }),
});

const NOTHING_SHARED: readonly number[] = [];

type EmbeddableCoreProps = EmbeddablePlaygroundProps & {
  registerHandle: (handle: EmbeddablePlaygroundHandle | null) => void;
  /** The outer wrapper, which the autoplay walk watches to hold off screen. */
  frameRef: RefObject<HTMLDivElement | null>;
  /** False until a press, focus or scroll asks for the machine. */
  engaged?: boolean;
};

export function EmbeddableCore({
  chrome,
  startSource,
  startFiles,
  startSaved,
  startArgs,
  startStdin,
  startCursor,
  startChecks,
  fromShare,
  readOnly,
  staticEditor,
  registerView,
  registerHeadingLevel,
  autoplay,
  autoplaySteps = 8,
  onAutoplayChange,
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
  registerHandle,
  frameRef,
  engaged = true,
}: EmbeddableCoreProps) {
  const emu = useEmulator(engaged);
  // Engaged as well as loaded: the hub's test fake reports loaded from the start.
  const ready = engaged && emu.isLoaded;
  const run = usePageRun(emu);
  const stepsDone = useSyncExternalStore(run.subscribe, run.stepsDone, run.stepsDone);
  const canStepBack = emu.programLoaded && !emu.isRunning && (stepsDone ?? emu.stepCount) > 0;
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
      const pinned = assembledLayoutRef.current;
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
    [chrome, openProgram, fileProgram, seedFromPayload, setExtraFiles],
  );

  // Joins the helper files onto main so `bl func` resolves across files, and
  // re-applies the input seeds after a success, since assembling reset the
  // machine. Returns whether it worked so assemble-and-run can stop there.
  const assembleWithHistory = useCallback(async (): Promise<boolean> => {
    // The assemble resets the machine and empties the console, so a
    // previous session's watermark points at bytes that are gone.
    fullRef.current?.onAssemble();
    if (source.trim().length > 0) fileProgram({ ...openProgram(), kept: false });
    const combined =
      extraFiles.length > 0 ? combineSources(source, extraFiles) : source;
    // Pin the workspace the machine is about to see BEFORE awaiting: every
    // combined line it reports back is numbered against exactly these
    // buffers, however much the student types while the assemble is in
    // flight.
    pinAssembledLayout(source, extraFiles);
    const ok = await emu.assemble(combined, parseArgs(argsText), {
      main: source,
      extras: extraFiles,
    });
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
    pinAssembledLayout,
  ]);


  // Embed and checker have no assemble button, so run assembles first when
  // nothing is loaded, the source or args changed (`runKey`), or the program
  // finished; only a paused or blocked unchanged program resumes. A failed
  // assemble skips the run. `fromTop` is Ctrl+Enter's assemble-and-run.
  const runKey = `${argsText}\n${source}`;
  // A press while that assemble is in flight is dropped: a second assemble
  // resets the machine after the first queued its seeds, so both seeds land
  // and a reading program gets its input twice.
  const embedAssemblingRef = useRef(false);
  const assembleEmbed = useCallback(async () => {
    embedAssemblingRef.current = true;
    try {
      lastRunSourceRef.current = runKey;
      const ok = await emu.assemble(source, parseArgs(argsText));
      if (ok) applySeeds();
      return ok;
    } finally {
      embedAssemblingRef.current = false;
    }
  }, [emu, source, argsText, runKey, applySeeds]);
  const runEmbed = useCallback(async (fromTop = false) => {
    if (embedAssemblingRef.current) return;
    const stale =
      fromTop ||
      emu.instructions.length === 0 ||
      lastRunSourceRef.current !== runKey ||
      emu.isHalted;
    if (stale && !(await assembleEmbed())) return;
    emu.run();
  }, [emu, runKey, assembleEmbed]);

  // Step has the same cold-start problem Run has: a bare step would advance
  // over empty memory. Same gate, so the first press assembles, re-seeds, and
  // then advances one word. A step on a finished program restarts it from the
  // top, exactly as Run does.
  const freshEmbed = useCallback(async () => {
    if (embedAssemblingRef.current) return false;
    const stale =
      emu.instructions.length === 0 ||
      lastRunSourceRef.current !== runKey ||
      emu.isHalted;
    return !stale || (await assembleEmbed());
  }, [emu, runKey, assembleEmbed]);
  const stepEmbed = useCallback(async () => {
    if (await freshEmbed()) run.step(1);
  }, [run, freshEmbed]);

  // Back cannot pass a blocked read (the machine just re-blocks), so while
  // stdin is awaited it no-ops. One guard, two callers: the imperative handle
  // and the embed's back button.
  const handleStepBack = useCallback(() => run.step(-1), [run]);



  // Run and reset go through the full surface when it is mounted: in terminal
  // mode a run press hands the pane over instead of running, and a reset has
  // to stand a live foreground session down first. Embed and checker have
  // neither, so they take the machine straight.
  const runProgram = useCallback(() => {
    const full = fullRef.current;
    if (full) full.run();
    else emuRef.current.run();
  }, []);
  const resetMachine = useCallback(() => {
    const full = fullRef.current;
    if (full) full.resetMachine();
    else {
      endCheck();
      emuRef.current.reset();
    }
  }, [endCheck]);

  // F9 outside the editor and the palette's breakpoint row act on this line.
  // Only main.asm's caret reaches the shell; on another file's tab the
  // editor's own F9 does it.
  const caretLine = activeFile === MAIN_FILE ? cursor.line : null;
  const toggleBreakpointAtCaret = useCallback(() => {
    if (caretLine == null) toast.show("put the caret on a line in the editor, then press F9");
    else emu.toggleBreakpoint(caretLine);
  }, [caretLine, emu, toast]);
  // Step over, step out and run to cursor. The embed's cold or finished
  // machine assembles first, as its step does; full chrome's wait for one.
  const runUntil = useCallback(
    async (goal: StepGoal) => {
      const target = goal === "cursor" ? caretLine : goal;
      if (target == null) toast.show("put the caret on a line in main.asm first");
      else if (chrome === "full" || (await freshEmbed())) void emuRef.current.runUntil(target);
    },
    [caretLine, chrome, freshEmbed, toast],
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
        step: () => run.step(1),
        stepBack: () => run.step(-1),
        runUntil: (goal) => void runUntil(goal),
        run: () => runProgram(),
        pause: () => emu.pause(),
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
    [emu, assembleWithHistory, runProgram, resetMachine, source, setSource, caretLine, toggleBreakpointAtCaret, runUntil, toast, onOpenShareDialog, onOpenShortcutsHelp, onToggleTheme],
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

  // Autoplay: the landing hero's hands-off walk. The hub reaches it as emuRef,
  // never as a render value; the reason is in the hook.
  const walk = useAutoplay({
    enabled: Boolean(autoplay),
    steps: autoplaySteps,
    machineLoaded: ready,
    machine: emuRef,
    source,
    args: argsText,
    applySeeds,
    frame: frameRef,
    onChange: onAutoplayChange,
  });
  // The walk's own box scrolls wait for a reader who is scrolling the page.
  const holdScroll = useScrollHold(Boolean(autoplay));

  const currentState = useEmbeddableState({ emu, emuRef, onStateChangeRef });

  // Check grades a run of the current source, never what a stale run left
  // behind, which could pass code the student already changed. It uses the
  // authored args, not the box's: the expected output was written for them.
  // The emulator bounds the run; the 10 s cap on the poll is only a safety net.
  const checkKey = `${startArgs ?? ""}\n${source}`;
  const checkEmbed = useCallback(async (signal: AbortSignal) => {
    // A run that stopped short of its end (parked on a read, paused, faulted)
    // is not a result to grade, so it runs again from the top like a stale one.
    // A faulted Run may also have read input the student typed.
    if (
      emu.instructions.length === 0 ||
      lastRunSourceRef.current !== checkKey ||
      !emuRef.current.isHalted ||
      emuRef.current.error != null
    ) {
      lastRunSourceRef.current = checkKey;
      // A check that ends meanwhile takes its run with it: the output would
      // still come, and on a phone bring the console up over the code.
      const stop = () => emuRef.current.reset();
      signal.addEventListener("abort", stop);
      const ok = await emu.assemble(source, parseArgs(startArgs ?? ""));
      // A failed assemble must not reach the grader (mirroring runEmbed):
      // grading the stale machine marked structural checks green against
      // source that never built. The editor markers and the error banner
      // already say why nothing was graded.
      if (!ok || signal.aborted) return;
      // Same post-assemble seeding as Run: the exercise's stdin and
      // fixtures must be on the freshly reset machine before it runs.
      applySeeds();
      // Then end of input, as `./program < input` gives on the servers: a
      // read past the authored input sees end of file instead of waiting
      // for a key nobody will press. Run keeps the input open for typing.
      emu.closeStdin();
      emu.run();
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
  }, [emu, source, startArgs, checkKey, onCheck, currentState, applySeeds]);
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
        void runEmbedRef.current(true);
      },
      // Run, step, and back cannot pass a blocked read (the machine just
      // re-blocks), so while stdin is awaited they no-op like the disabled
      // buttons; assemble and reset stay live as the two real exits.
      run: () => {
        if (!emuRef.current.blocked) runProgram();
      },
      pause: () => emuRef.current.pause(),
      step: () => {
        if (!emuRef.current.blocked) run.step(1);
      },
      stepBack: handleStepBack,
      runUntil: (goal: StepGoal) => {
        if (!emuRef.current.blocked) void runUntilRef.current(goal);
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
      walk,
    }),
    // `toast` is referentially stable (useToast memoizes it); notifyError
    // reads it, so it belongs in the dependency list.
    [loadSource, runProgram, resetMachine, toast, handleStepBack, walk],
  );

  // A press that needs the machine before it has loaded (the press that
  // engaged the frame, or one while the hub starts) is done once it can be.
  // The last such press wins.
  const queuedRef = useRef<Press | null>(null);
  const doPress = useCallback(
    (press: Press) => {
      if (press === "run") void runEmbed();
      else if (press === "step") void stepEmbed();
      else if (press === "check") void startCheck();
      else void runUntil(press);
    },
    [runEmbed, stepEmbed, startCheck, runUntil],
  );
  const pressWhenReady = useCallback(
    (press: Press) => {
      if (ready) doPress(press);
      else {
        if (press !== "check") endCheck();
        queuedRef.current = press;
      }
    },
    [ready, doPress, endCheck],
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
    const press = queuedRef.current;
    if (!ready || press === null) return;
    queuedRef.current = null;
    doPress(press);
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
    () => emu.notes.filter((note) => !sharedRegisters.some((register) => note.includes(` reads x${register}, but `))),
    [emu.notes, sharedRegisters],
  );
  const noteRows = useMemo(
    () => emu.noteRows.filter((_, i, rows) => !sharedRegisters.includes(rows[i - (i % 4)])),
    [emu.noteRows, sharedRegisters],
  );

  if (emu.loadError) {
    return (
      <div className="flex flex-col flex-1 min-h-0 items-center justify-center gap-3 px-6 text-center">
        <span className="text-sm text-[var(--danger)]">failed to load emulator</span>
        <pre className="text-xs text-[var(--text-secondary)] max-w-xl whitespace-pre-wrap">
          {emu.loadError}
        </pre>
        <span className="text-xs text-[var(--text-secondary)]">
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
      <div className="flex flex-1 min-h-0 items-center justify-center text-[var(--text-secondary)]">
        loading emulator...
      </div>
    );
  }

  // embed / checker: the shared core plus a minimal control set. The panels
  // are built here, from the hub, and handed over as nodes; full-only panels
  // (and their code) never load on these surfaces at all.
  if (chrome !== "full") {
    // A host that names the file its program writes gets the d and v views
    // too; every other embed keeps the x registers alone.
    const floatFiles =
      registerView === undefined
        ? {}
        : {
            openOn: registerView,
            fpRegisters: emu.fpRegisters,
            changedFpRegs: emu.changedFpRegs,
            vectorRegisters: emu.vectorRegisters,
            source,
            currentLine: emu.currentLine,
          };
    return (
      <EmbedLayout
        showRun={showRun}
        showReset={showReset}
        showStep={showStep}
        showBack={showBack}
        showCheck={chrome === "checker" && showCheck}
        args={showArgs ? { value: argsText, onChange: setArgsText } : undefined}
        isRunning={emu.isRunning}
        // Deliberately no programLoaded test: that is what keeps the
        // cold-start assemble-first press reachable by pointer.
        canStep={!emu.isRunning && !emu.blocked}
        canStepBack={canStepBack}
        error={emu.error}
        onRun={() => pressWhenReady("run")}
        onReset={resetMachine}
        onStep={() => pressWhenReady("step")}
        onStepBack={handleStepBack}
        onRunUntil={pressWhenReady}
        stopReason={emu.stopReason}
        assembleSaid={emu.assembleSaid}
        onCheck={pressCheck}
        checking={checking}
        runStatus={{
          programLoaded: emu.programLoaded,
          isRunning: emu.isRunning,
          isHalted: emu.isHalted,
          blocked: emu.blocked,
          exitCode: emu.exitCode,
          stepCount: stepsDone ?? 0,
          failed: emu.error != null && !emu.paused,
          paused: emu.paused,
          registers: emu.registers,
          sp: emu.sp,
          changedRegs: emu.changedRegs,
        }}
        hasOutput={emu.stdout.length + emu.stderr.length > 0}
        editor={
          staticEditor ? (
            <StaticCodeView
              value={source}
              currentLine={emu.currentLine}
              holdScroll={holdScroll}
            />
          ) : !engaged ? (
            // The lazy editor's own placeholder: Monaco loads only once the
            // frame is in use.
            <div className="flex flex-1 min-h-0 items-center justify-center text-[var(--text-secondary)] text-sm">
              loading editor...
            </div>
          ) : (
            <Sheet run={run} files={null} currentLine={emu.currentLine}>
              {(sheet) => (
                <Editor
                  sheet={sheet}
                  value={source}
                  onChange={readOnly ? () => {} : setSource}
                  currentLine={sheet.lit}
                  currentLineInCall={emu.externalCall != null}
                  breakpoints={emu.breakpoints}
                  onToggleBreakpoint={emu.toggleBreakpoint}
                  assemblyErrors={emu.assemblyErrors}
                  lintWarnings={lintWarnings}
                  semicolons={emu.semicolons[0]}
                  onCursorChange={setCursor}
                  focusRequest={errorFocus}
                  followCurrentLine={!emu.isRunning && emu.stepCount > 0}
                  onRunShortcut={readOnly ? undefined : handle.assembleAndRun}
                  readOnly={readOnly}
                />
              )}
            </Sheet>
          )
        }
        registers={
          <RegisterPanel
            {...floatFiles}
            registers={emu.registers}
            changedRegs={emu.changedRegs}
            sp={emu.sp}
            pc={emu.pc}
            nzcv={emu.nzcv}
            frames={emu.frames}
            frameLayout={emu.frameLayout}
            running={emu.isRunning}
            headingLevel={registerHeadingLevel}
            holdScroll={holdScroll}
          />
        }
        stack={
          <FramesView
            frames={emu.frames}
            frameLayout={emu.frameLayout}
            registers={emu.registers}
            sp={emu.sp}
            pc={emu.pc}
            getMemory={emu.getMemory}
            readMemory={emu.readMemory}
            dirtyAddrs={emu.dirtyAddrs}
            memoryRegions={emu.memoryRegions}
            lineLabel={emu.lineLabel}
            programLines={emu.programLines}
            noteRows={noteRows}
            errorCard={emu.errorCard}
            programLoaded={emu.programLoaded}
            running={emu.isRunning}
          />
        }
        console={
          <ConsolePanel
            stdout={emu.stdout}
            stderr={emu.stderr}
            notes={notes}
            call={emu.hostedMode && <CallCard {...emu} />}
            blocked={emu.blocked}
            exitCode={emu.exitCode}
            vfsFiles={emu.vfsFiles}
            pushStdin={emu.pushStdin}
            onInputSent={emu.resumeAfterInput}
            echoStdin={chrome !== "checker"}
            keyHints={false}
            stepButton={showStep}
            holdScroll={holdScroll}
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
        emu={emu}
        emuRef={emuRef}
        run={run}
        stepsDone={stepsDone}
        canStepBack={canStepBack}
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
        onRunUntil={(goal) => void runUntil(goal)}
      />
    );
  }
}
