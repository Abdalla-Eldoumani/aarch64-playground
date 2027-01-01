"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EmulatorState } from "@/lib/emulator/use-emulator";
import type { LintWarning, StepGoal } from "@/lib/emulator/emulator-state";
import type { IsVoid } from "@/lib/emulator/newest-press";
import {
  DESK_MIN_WIDTH,
  FIELD_WORDS_MIN_HEIGHT,
  WIDE_MIN_WIDTH,
  useBreakpoint,
  useMinHeight,
  useMinWidth,
  usePhoneShape,
  useScreenHeight,
} from "@/lib/hooks/use-breakpoint";
import type { Typed, useRecentPrograms } from "@/lib/playground/auto-save";
import type { NextProgram, OpenProgram, WithTheirs } from "@/lib/playground/recent-programs";
import { forgetBackup, programFromBackup } from "@/lib/playground/old-backup";
import { keepWrittenFiles } from "@/lib/playground/written-files";
import type { HandoffPayload } from "@/lib/playground/playground-handoff";
import type { PageRun } from "@/lib/playground/page-run";
import type { LiveBuild } from "@/lib/playground/use-live-build";
import type { Workspace } from "@/lib/playground/file-map";
import type { ProgramCheck } from "@/lib/playground/program-checks";
import { parseFrameSlots } from "@/lib/emulator/frame-labels";
import { collectDiagnostic } from "@/lib/playground/diagnostic-bundle";
import { formatAsm } from "@/lib/asm/asm-formatter";
import { useLaunchMode } from "@/lib/playground/use-launch-mode";
import type { WorkingSet } from "@/lib/playground/use-working-set";
import { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import { createTerminalContext } from "@/lib/playground/terminal-context";
import { useUnsavedNotice } from "@/lib/playground/use-unsaved-notice";
import type { Built } from "@/lib/terminal/build";
import { getImportTarget } from "@/lib/hooks/use-import-target";
import { Editor } from "@/components/playground/lazy-editor";
import { Sheet } from "@/components/playground/Sheet";
import { RegisterPanel } from "@/components/panels/RegisterPanel";
import { Controls } from "@/components/playground/Controls";
import { DecodeStrip } from "@/components/panels/DecodeStrip";
import { FirstRunState } from "@/components/playground/FirstRunState";
import { FullLayout } from "@/components/playground/FullLayout";
import { PlaygroundHeaderBand } from "@/components/playground/PlaygroundHeaderBand";
import { ArgsInput } from "@/components/playground/ArgsInput";
import { ConsoleActions } from "@/components/panels/ConsolePanel";
import { RunModeControl } from "@/components/playground/RunModeControl";
import { RunReport } from "@/components/playground/RunReport";
import { RightTabs, type RightTab } from "@/components/playground/RightTabs";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import { BYTES_KEY } from "@/components/playground/StackTab";
import { PointerContext, useSlotPointer } from "@/components/panels/slot-pointer";
import {
  MultiFileTabs,
  type SourceFile,
} from "@/components/playground/MultiFileTabs";
import {
  InstructionView,
  InterfaceWalkthrough,
  TutorialRunner,
} from "@/components/playground/lazy-panels";
import { validateFileName } from "@/lib/playground/file-map";
import { useToast } from "@/components/ui/Toast";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { fileStub, useWorkspaceImport } from "@/components/playground/use-workspace-import";
import { useFullChromeRun } from "@/components/playground/use-full-chrome-run";
import { useSaves } from "@/components/playground/use-saves";

import { useActiveFile } from "@/components/playground/use-active-file";
import { useDebugPanes } from "@/components/playground/use-debug-panes";

/** What the page says about the program, on one line over its files. */
interface Note {
  words: string;
  isProblem?: boolean;
}
const NOT_SAVED =
  "The browser's storage for this site is full, so the program on screen is not saved. Export it to keep it.";

/**
 * The full-chrome actions the shell defers to. This surface loads lazily, so
 * it publishes them upward on mount and the shell reads them through a ref,
 * falling back to the plain machine in embed and checker.
 */
export type FullChromeBridge = {
  /** A program handoff landed: adopt its launch and return the value the args
   *  box should take, drop the previous session's watermark, and set the
   *  shared-program banner. */
  onProgramLoaded: (payload: HandoffPayload) => string;
  /** An assemble of the workspace on screen is about to reset the machine
   *  and empty the console. */
  onAssemble: (files: Workspace, args: string) => void;
  /** Whether a program from a link may take the place of the one on screen,
   *  asking the student when something would be gone for good. */
  mayOpen: (payload: HandoffPayload) => boolean;
  /** Where a run starts, as a recent entry keeps it. */
  launch: () => OpenProgram["launch"];
  /** The buffer was replaced without a payload, so the launch mode it
   *  belonged to goes with it. */
  onSourceReplaced: () => void;
  /** Empty the machine through the drive, so a live foreground session stands down. */
  resetMachine: () => void;
  /** A session in the terminal pane has the machine. */
  hasSession: () => boolean;
  /** Run, which in terminal mode hands the pane over instead. */
  run: () => void;
  /** Ctrl+Enter: assemble, then run the way a run press would. */
  assembleAndRun: () => void;
  /** Whether the composite launch has somewhere to land. */
  launchable: () => boolean;
  launchInteractive: () => void;
  openConverter: () => void;
  openTutorials: () => void;
  openWalkthrough: () => void;
};

export interface FullChromeSurfaceProps {
  /** The hub, and the latest-value ref every callback reads it through: the
   *  hub is a new object after every snapshot. */
  emu: EmulatorState;
  emuRef: React.RefObject<EmulatorState>;
  /** The run as the page counts it, and how many of its steps are done: null
   *  while nobody knows, as in a run. */
  run: PageRun;
  stepsDone: number | null;
  /** The tab and the sheet go along with the line that runs next. */
  isFollowing: boolean;
  /** As the sheet takes it. */
  opensFor: unknown;
  live: LiveBuild;
  /** Reset, which has the program stand at its start again. */
  restart: () => void;
  canStepBack: boolean;
  /** By the line in the files joined. Says why where none can be set. */
  toggleBreakpoint: (line: number) => void;
  source: string;
  /** `typed` marks the student's own edit, which leaving the page saves. */
  setSource: (next: string, typed?: Typed) => void;
  sourceRef: React.RefObject<string>;
  extraFiles: SourceFile[];
  /** The student's own change unless `typed` is false. */
  setExtraFiles: (next: SourceFile[], typed?: Typed) => void;
  extraFilesRef: React.RefObject<SourceFile[]>;
  activeFile: number;
  setActiveFile: (next: number) => void;
  argsText: string;
  setArgsText: (next: string) => void;
  /** The checks panel's list; the shell holds it so a share link can carry it. */
  checks: ProgramCheck[];
  setChecks: React.Dispatch<React.SetStateAction<ProgramCheck[]>>;
  setCursor: (next: { line: number; column: number }) => void;
  lintWarnings: LintWarning[];
  errorFocus: { line: number; nonce: number } | null;
  /** The workspace as the machine last saw it; every combined-string line the
   *  machine reports is numbered against it. */
  assembledLayout: { main: string; extras: SourceFile[] } | null;
  /** Set before anything but the shell's assemble has a program assembled. */
  pinAssembledLayout: (main: string, extras: SourceFile[]) => void;
  /** The shell's assemble, which pins that layout and pushes to recents. */
  assemble: () => Promise<boolean>;
  /** The same as part of another press, which a newer one makes void. */
  assembleNow: (isVoid: IsVoid) => Promise<boolean>;
  /** `isSave` when a save is what brings the program back. */
  loadProgram: (payload: HandoffPayload, isSave?: boolean) => void;
  recent: ReturnType<typeof useRecentPrograms>;
  /** The program on screen as a recent entry holds it, or with other files or
   *  another main.asm, and the way to file it before `next` takes its place. */
  openProgram: (files?: SourceFile[], body?: string) => OpenProgram;
  fileProgram: (open: OpenProgram, next?: NextProgram) => boolean;
  withTheirs: WithTheirs;
  applySeeds: WorkingSet["applySeeds"];
  stageVfsFile: WorkingSet["stageVfsFile"];
  copyVfsFile: WorkingSet["copyVfsFile"];
  removeVfsFile: WorkingSet["removeVfsFile"];
  workingFiles: WorkingSet["workingFiles"];
  readHome: WorkingSet["readHome"];
  writtenRef: WorkingSet["writtenRef"];
  /** A share-link boot: raises the banner over the header band. */
  fromShare?: boolean;
  onOpenCommandPalette?: () => void;
  onOpenShortcutsHelp?: () => void;
  onOpenShareDialog?: () => void;
  /** Published on mount, cleared on unmount. */
  registerBridge: (bridge: FullChromeBridge | null) => void;
  /** The shell's step over, step out and run to cursor (it knows the caret). */
  onRunUntil: (goal: StepGoal) => void;
}

// What gcc and as made in the terminal. The student's files outlast a visit to
// another page of the site, and so does this.
const terminalBuilt = new Map<string, Built>();

/**
 * The playground's own half of the shared shell. Its own module, loaded
 * through dynamic(), so the landing hero, which mounts the shell, never ships
 * the layouts, the terminal drive, or the launch tables. The hub crosses into
 * here because the launch-mode and terminal-drive hooks live nowhere else.
 */
export function FullChromeSurface({
  emu,
  emuRef,
  run,
  stepsDone,
  isFollowing,
  opensFor,
  live,
  restart,
  canStepBack,
  toggleBreakpoint,
  source,
  setSource,
  sourceRef,
  extraFiles,
  setExtraFiles,
  extraFilesRef,
  activeFile,
  setActiveFile,
  argsText,
  setArgsText,
  checks,
  setChecks,
  setCursor,
  lintWarnings,
  errorFocus,
  assembledLayout,
  pinAssembledLayout,
  assemble: assembleWithHistory,
  assembleNow,
  loadProgram,
  recent,
  openProgram,
  fileProgram,
  withTheirs,
  applySeeds,
  stageVfsFile,
  copyVfsFile,
  removeVfsFile,
  workingFiles,
  readHome,
  writtenRef,
  fromShare,
  onOpenCommandPalette,
  onOpenShortcutsHelp,
  onOpenShareDialog,
  registerBridge,
  onRunUntil,
}: FullChromeSurfaceProps) {
  const toast = useToast();
  const bp = useBreakpoint();
  const phone = usePhoneShape();
  const height = useScreenHeight();
  const isDesk = useMinWidth(DESK_MIN_WIDTH) && phone === null;
  const isWide = useMinWidth(WIDE_MIN_WIDTH);
  const hasFieldWords = useMinHeight(FIELD_WORDS_MIN_HEIGHT) || phone !== null;
  // A link that carried checks opens on them. A phone keeps its code view:
  // its layout takes no pane request from before it mounted.
  const [pickedTab, setActiveTab] = useState<RightTab>(() =>
    fromShare && checks.length > 0 ? "checks" : isDesk ? "console" : "memory",
  );
  // The desk shows the stack beside the program and has no tab for it, and a
  // tablet shows the disassembly so: a window resized across the line between
  // them goes to the console.
  const activeTab = pickedTab === (isDesk ? "stack" : "disasm") ? "console" : pickedTab;
  // The view the phone layout has on screen; the desktop tab state above
  // says nothing about a phone.
  const [phonePane, setPhonePane] = useState("code");
  const shownPane = phone ? phonePane : activeTab;
  // The stack tab's own copy of the bytes choice switches this one too, and
  // the frames open the debug column taller.
  const [showBytes, setShowBytes] = usePersistedFlag(BYTES_KEY);
  // Mirrors the palette's converter action into the phone layout, where the
  // desktop tab state has nothing to show.
  const [paneRequest, setPaneRequest] = useState<{ pane: string; nonce: number } | null>(null);
  // Bringing a pane forward takes both: the desktop tab state, and the nonce
  // the phone layout's pane switcher watches.
  const requestPane = useCallback((pane: RightTab) => {
    setActiveTab(pane);
    setPaneRequest({ pane, nonce: Date.now() });
  }, []);
  // A pressed pointer chip shows the stack's frames. The desk has the stack on
  // screen already, and its tab stays in front.
  const pointer = useSlotPointer(
    useCallback(() => {
      if (!isDesk) requestPane("stack");
      setShowBytes(false);
    }, [isDesk, requestPane, setShowBytes]),
    emu.isRunning,
  );
  const [shareBanner, setShareBanner] = useState(Boolean(fromShare));
  // Counts program deliveries. The checks panel remounts on each, so the last
  // program's run report and note go with it.
  const [delivery, setDelivery] = useState(0);
  // The editor keeps one undo list per path. A tab's path is its name, kept
  // through a rename; a name a closed or renamed tab had gets a new one, and so
  // does every helper of the next program.
  const [paths, setPaths] = useState<Record<string, string>>({});
  const pathOf = (name: string) => paths[name] ?? name;
  const unusedPath = (name: string) => ({ [name]: `${name}/${Date.now()}` });
  const [tutorialOpen, setTutorialOpen] = useState(false);
  // Each bump opens the walkthrough where the student left it.
  const [walkthroughRequest, setWalkthroughRequest] = useState(0);
  const openWalkthrough = useCallback(() => setWalkthroughRequest((n) => n + 1), []);
  // Who owns the pane when this program's run is pressed: a live terminal
  // session (the visualizer example, or the student's own choice) or the
  // classic console flow. The hook owns the persistence, the example stem
  // the mode belongs to, and the args box the two-faced examples move.
  const {
    mode: launchMode,
    stem: exampleStem,
    modeRef: launchModeRef,
    offersControl: offersRunMode,
    changeMode: handleLaunchModeChange,
    adoptLaunch,
    reset: resetLaunch,
  } = useLaunchMode({ args: argsText, setArgs: setArgsText });
  const importTarget = getImportTarget(activeFile);
  // What the page says about the program stands on the sheet until it is
  // dismissed. A phone may be showing another view, so there it is a slip, and
  // so is what comes while the line has a problem to tell: a remark, and under
  // the notice that the program is not saved anything else.
  const [note, setNote] = useState<Note | null>(null);
  const noteRef = useRef<Note | null>(null);
  const putNote = useCallback((next: Note | null) => {
    noteRef.current = next;
    setNote(next);
  }, []);
  const notes = useMemo(
    () =>
      phone !== null
        ? toast
        : {
            ...toast,
            show: (words: string) => (noteRef.current?.isProblem ? toast.show(words) : putNote({ words })),
            error: (words: string) =>
              noteRef.current?.words === NOT_SAVED ? toast.error(words) : putNote({ words, isProblem: true }),
          },
    [toast, phone, putNote],
  );
  const {
    noteLoaded,
    loadedFilesRef,
    loadedChecksRef,
    handleImport,
    handleImportMany,
    handleDrop,
    fileBeforeRemoving,
    fileBeforeUndo,
    loadProgramWithConfirm,
    mayOpen,
    openRecent,
    openSaved,
    restoreArgs,
  } = useWorkspaceImport({
    source,
    sourceRef,
    setSource,
    extraFiles,
    extraFilesRef,
    setExtraFiles,
    activeFile,
    checks,
    setChecks,
    openProgram,
    fileProgram,
    withTheirs,
    setArgsText,
    toast: notes,
    onPhone: phone !== null,
    resetLaunch,
    loadProgram,
  });
  // The helper files 2.10.0 had set aside become a recent program, once: the
  // slot is emptied when the entry is stored, and until then it is only listed.
  const fileProgramRef = useRef(fileProgram);
  useEffect(() => {
    const program = programFromBackup();
    if (program && fileProgramRef.current(program)) forgetBackup();
  }, []);
  useUnsavedNotice(
    source,
    extraFiles,
    assembledLayout,
    openProgram,
    useCallback(
      (isLost: boolean) => {
        if (isLost && phone !== null) toast.error(NOT_SAVED);
        else if (isLost) putNote({ words: NOT_SAVED, isProblem: true });
        else if (noteRef.current?.words === NOT_SAVED) putNote(null);
      },
      [phone, toast, putNote],
    ),
  );
  // What programs write is kept for the next run.
  const { keptFilesRef } = emu;
  const [notKept, setNotKept] = useState("");
  useEffect(() => {
    const files = keepWrittenFiles(emuRef, workingFiles, readHome, setNotKept);
    writtenRef.current = files;
    keptFilesRef.current = files;
    return () => {
      writtenRef.current = null;
      keptFilesRef.current = null;
    };
  }, [emuRef, workingFiles, readHome, writtenRef, keptFilesRef]);
  // The terminal pane's foreground sessions: the shared drive, the console
  // watermark a session leaves behind, and the two rising edges (a blocked
  // read, a raw-mode program) that decide which pane comes forward.
  const {
    terminalOwnedFrom,
    setTerminalOwnedFrom,
    foregroundLive,
    dropTerminalWatermark,
    resetMachine,
    clearConsoleAll,
    requestTerminalRun,
    registerTermIO,
    driveForeground,
  } = useTerminalDrive({
    machine: emuRef,
    wantsTerminal: emu.wantsTerminal,
    activity: emu.activity,
    stdout: emu.stdout,
    onMove: emu.onMove,
    launchModeRef,
    terminalTabActive: shownPane === "term",
    isUnsaid: emu.isUnsaid,
    requestPane,
  });
  const {
    launchInteractive,
    assembleAndRun,
    loadedRef,
    noteAssembled,
    handleRun,
    launchable,
  } = useFullChromeRun({
    emuRef,
    presses: run.presses,
    act: live.act,
    source,
    extraFiles,
    argsText,
    assembleNow,
    requestPane,
    requestTerminalRun,
    launchMode,
  });

  const tabStaysRef = useRef(false);
  const saves = useSaves({
    run,
    emu,
    emuRef,
    source,
    sourceRef,
    extraFiles,
    extraFilesRef,
    activeFile,
    argsText,
    restoreArgs,
    checks,
    openProgram,
    openSaved,
    assembledLayout,
    pinAssembledLayout,
    setActiveFile,
    tabStaysRef,
    loadedRef,
    terminalOwnedFrom,
    setTerminalOwnedFrom,
    toast,
  });

  // Published upward once, as a stable object reading the live values through
  // a ref: the shell built the callbacks that call these before this module
  // had loaded.
  const liveRef = useRef({
    adoptLaunch,
    dropTerminalWatermark,
    noteAssembled,
    resetLaunch,
    resetMachine,
    foregroundLive,
    assembleAndRun,
    launchable,
    launchInteractive,
    handleRun,
    mayOpen,
    launch: launchMode === "terminal" ? launchMode : undefined,
  });
  useEffect(() => {
    liveRef.current = {
      adoptLaunch,
      dropTerminalWatermark,
      noteAssembled,
      resetLaunch,
      resetMachine,
      foregroundLive,
      assembleAndRun,
      launchable,
      launchInteractive,
      handleRun,
      mayOpen,
      launch: launchMode === "terminal" ? launchMode : undefined,
    };
  });
  useEffect(() => {
    const bridge: FullChromeBridge = {
      onProgramLoaded: (payload) => {
        const launchOwner = payload.launch === "terminal" ? "terminal" : "console";
        // Adopting the launch settles the args box too: a two-faced example's
        // mode owns it, and only otherwise does the payload's own value stand.
        const nextArgs = liveRef.current.adoptLaunch(
          payload.stem ?? null,
          launchOwner,
          payload.args ?? "",
        );
        // A new program starts on a fresh console; no session owns it yet.
        liveRef.current.dropTerminalWatermark();
        setShareBanner(Boolean(payload.fromShare));
        setDelivery((n) => n + 1);
        if (payload.checks && payload.checks.length > 0) requestPane("checks");
        noteLoaded(payload.source);
        loadedFilesRef.current = new Map((payload.files ?? []).map((f) => [f.name, f.body]));
        if (payload.checks) loadedChecksRef.current = payload.checks;
        return nextArgs;
      },
      onAssemble: (files, args) => {
        liveRef.current.dropTerminalWatermark();
        liveRef.current.noteAssembled(files, args);
      },
      mayOpen: (payload) => liveRef.current.mayOpen(payload),
      launch: () => liveRef.current.launch,
      onSourceReplaced: () => liveRef.current.resetLaunch(),
      resetMachine: () => liveRef.current.resetMachine(),
      hasSession: () => liveRef.current.foregroundLive,
      run: () => liveRef.current.handleRun(),
      assembleAndRun: () => liveRef.current.assembleAndRun(),
      launchable: () => liveRef.current.launchable,
      launchInteractive: () => liveRef.current.launchInteractive(),
      openConverter: () => requestPane("convert"),
      openTutorials: () => setTutorialOpen(true),
      openWalkthrough,
    };
    registerBridge(bridge);
    return () => registerBridge(null);
  }, [registerBridge, requestPane, openWalkthrough, noteLoaded, loadedFilesRef, loadedChecksRef]);

  const {
    isMain,
    editorValue,
    onEditorChange,
    decodeSource,
    activeErrors,
    activeLint,
    activeSemicolons,
    activeCurrentLine,
    rowOf,
    codes,
    activeBreakpoints,
    toggleBreakpointInActive,
    controlsError,
  } = useActiveFile({
    emu,
    isFollowing,
    toggleBreakpoint,
    source,
    setSource,
    sourceRef,
    extraFiles,
    setExtraFiles,
    extraFilesRef,
    activeFile,
    setActiveFile,
    lintWarnings,
    assembledLayout,
    fileBeforeUndo,
    tabStaysRef,
  });

  const frameSlots = useMemo(() => parseFrameSlots(source), [source]);
  const fpValue = useMemo(() => {
    const raw = emu.registers[29];
    if (!raw) return 0;
    const clean = raw.startsWith("0x") ? raw.slice(2) : raw;
    return parseInt(clean, 16) || 0;
  }, [emu.registers]);

  // Hidden file picker the terminal's `upload` command triggers.
  const terminalUploadRef = useRef<HTMLInputElement>(null);

  // The context hands the shell refs, never the render's hub object, and the
  // deps are all stable, so this callback's identity holds and the terminal
  // pane never re-initializes underneath an open session.
  const buildTerminalContext = useCallback(
    () =>
      createTerminalContext({
        machine: emuRef,
        presses: run.presses,
        workspace: () => ({ main: sourceRef.current, extras: extraFilesRef.current }),
        pinLayout: pinAssembledLayout,
        applySeeds,
        workingFiles,
        stageVfsFile,
        copyVfsFile,
        removeVfsFile,
        writtenRef,
        driveForeground,
        built: terminalBuilt,
      }),
    [stageVfsFile, copyVfsFile, removeVfsFile, writtenRef, applySeeds, workingFiles, driveForeground, emuRef, run, sourceRef, extraFilesRef, pinAssembledLayout],
  );

  // ---- full chrome: the maximal configuration (the playground) ----
  const fileTabs = (
    <MultiFileTabs
      files={extraFiles}
      activeIndex={activeFile}
      onSelect={setActiveFile}
      onAdd={(name) => {
        // A second tab with the same name strands one of them: a re-import
        // refreshes only the first. A tab called main.asm is worse: it still
        // concatenates, and `resolveLine` labels its diagnostics main.asm
        // too, so the student hunts the error in the wrong buffer.
        const reason = validateFileName(name, extraFiles);
        if (reason) {
          toast.error(reason);
          return;
        }
        const clean = name.trim();
        const next: SourceFile = { name: clean, body: fileStub(clean) };
        const idx = extraFiles.length;
        setExtraFiles([...extraFiles, next]);
        setActiveFile(idx);
      }}
      onRemove={(idx) => {
        const { name } = extraFiles[idx];
        if (!fileBeforeRemoving(extraFiles[idx])) return;
        setPaths({ ...paths, ...unusedPath(name) });
        const next = extraFiles.filter((_, i) => i !== idx);
        setExtraFiles(next);
        if (activeFile === idx) setActiveFile(-1);
        else if (activeFile > idx) setActiveFile(activeFile - 1);
      }}
      onRename={(idx, name) => {
        const reason = validateFileName(name, extraFiles, idx);
        if (reason) {
          toast.error(reason);
          return;
        }
        const clean = name.trim();
        const was = extraFiles[idx].name;
        setPaths({ ...paths, ...unusedPath(was), [clean]: pathOf(was) });
        setExtraFiles(
          extraFiles.map((f, i) => (i === idx ? { ...f, name: clean } : f)),
        );
      }}
    />
  );
  const helper = extraFiles[activeFile]?.name;
  const older = live.older && (isMain ? live.older.main : (live.older.extras.find(({ name }) => name === helper)?.body ?? ""));
  const noteLine = (
    <div role="status" className="flex-none">
      {(note !== null || shareBanner) && (
        // A new line for new words, so that they are read out whole.
        <div key={note?.words} className="flex items-center justify-between gap-2 border-b border-line bg-paper py-1 pl-[22px] pr-2.5 text-button text-ink">
          <span className={note?.isProblem ? "text-pencil" : ""}>{note?.words ?? "loaded a shared program from the URL"}</span>
          <button type="button" onClick={() => (note ? putNote(null) : setShareBanner(false))} className="tab">
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
  const editorBlock = (
    <div className="flex h-full flex-col" data-walkthrough="editor">
      {phone === null && noteLine}
      <div className="min-h-0 flex-1">
        <Sheet
          run={run}
          onGoTo={live.goTo}
          files={fileTabs}
          rowOf={rowOf}
          codes={codes}
          keepsCodes
          currentLine={activeCurrentLine}
          older={older}
          isBroken={live.isBroken}
          isQuiet={emu.isUnsaid}
          source={editorValue}
          breakpoints={activeBreakpoints}
          onToggleBreakpoint={toggleBreakpointInActive}
          assemblyErrors={activeErrors}
          followCurrentLine={isFollowing}
          opensFor={opensFor}
        >
          {(sheet) => (
            <Editor
              sheet={sheet}
              value={editorValue}
              path={isMain ? "main" : `${delivery}/${pathOf(extraFiles[activeFile]?.name ?? "")}`}
              onChange={onEditorChange}
              onDropFile={handleDrop}
              currentLine={sheet.lit}
              currentLineInCall={emu.externalCall != null}
              breakpoints={activeBreakpoints}
              onToggleBreakpoint={toggleBreakpointInActive}
              assemblyErrors={activeErrors}
              lintWarnings={activeLint}
              semicolons={activeSemicolons}
              onCursorChange={isMain ? setCursor : undefined}
              focusRequest={errorFocus}
              followCurrentLine={isFollowing}
              onRunShortcut={assembleAndRun}
              onFormat={() => {
                if (!isMain) return;
                const next = formatAsm(source);
                setSource(next, true);
                toast.show("source formatted");
              }}
            />
          )}
        </Sheet>
      </div>
    </div>
  );

  // The listing is its own scroll box, so it can follow the pc.
  const disasmBlock =
    emu.instructions.length === 0 ? (
      // Cold load / nothing assembled: FirstRunState replaces
      // InstructionView's bare line with a
      // what-this-is / what-to-press lead.
      <div className="h-full overflow-auto">
        <FirstRunState onAssemble={assembleWithHistory} />
      </div>
    ) : (
      <ErrorBoundary label="disassembly">
        <InstructionView
          instructions={emu.instructions}
          pc={emu.pc}
          running={emu.isRunning}
          // Inside a libc call the pc is a trampoline word, which the
          // listing does not hold; mark and follow the `bl` instead.
          anchorPc={emu.externalCall?.callSitePc ?? null}
        />
      </ErrorBoundary>
    );

  const regsBlock = (
    <ErrorBoundary label="registers">
      <div className="h-full flex flex-col overflow-y-auto" data-walkthrough="registers">
        {/* The always-on decode strip heads the registers column: the
            plain-language gloss plus the live bit-field view of the word under
            the program counter. */}
        <DecodeStrip
          source={decodeSource}
          currentLine={emu.currentLine}
          encodingHex={
            emu.instructions.find((instr) => instr.address === emu.pc)?.hex ?? null
          }
          externalCall={
            // A live terminal session steps through libc calls constantly and
            // its input lands in the terminal pane, so the card's console
            // wording would be wrong there; the strip reads as it does for any
            // other run.
            emu.externalCall && !foregroundLive
              ? { name: emu.externalCall.name, waiting: emu.blocked }
              : null
          }
          sessionStarted={emu.programLoaded}
          // Without them the line under the fields names the registers.
          compact={!hasFieldWords}
        />
        {/* A short pane (a phone on its side, a pane dragged to its floor, an
            iPad's tall touch strip) squeezed the list to nothing under the
            strips. The list keeps its header and three rows (13rem for 44px
            cells, and on a phone, whose view holds nothing else) and the pane
            scrolls as one box, the box the follow moves. */}
        <div className={`flex-1 ${phone ? "min-h-[13rem]" : "min-h-[7.25rem] [@media(pointer:coarse)]:min-h-[13rem]"}`}>
          <RegisterPanel
            registers={emu.registers}
            changedRegs={emu.changedRegs}
            fpRegisters={emu.fpRegisters}
            changedFpRegs={emu.changedFpRegs}
            vectorRegisters={emu.vectorRegisters}
            source={decodeSource}
            currentLine={emu.currentLine}
            sp={emu.sp}
            pc={emu.pc}
            nzcv={emu.nzcv}
            frames={emu.frames}
            frameLayout={emu.frameLayout}
            running={emu.isRunning}
            isQuiet={emu.isUnsaid}
          />
        </div>
      </div>
    </ErrorBoundary>
  );

  // Every panel block wraps in its own ErrorBoundary: the blocks mount in three
  // different layouts, so wrapping at the definition covers them all, and a tab
  // switch remounts a failed one fresh. The editor stays unwrapped on purpose;
  // with the buffer surface itself broken, the route-level fault page is the
  // right fallback.
  const panes = useDebugPanes({
    emu,
    run,
    stepsDone,
    source,
    extraFiles,
    checks,
    setChecks,
    argsText,
    loadProgramWithConfirm,
    applySeeds,
    stageVfsFile,
    workingFiles,
    notKept,
    delivery,
    fpValue,
    frameSlots,
    launchMode,
    foregroundLive,
    terminalOwnedFrom,
    clearConsoleAll,
    registerTermIO,
    buildTerminalContext,
    terminalUploadRef,
    loadedRef,
    pinAssembledLayout,
    saves,
    toast,
    desk: isDesk ? (isWide ? "wide" : "narrow") : undefined,
  });

  // Output or a note that lands while another tab is up (a run's printf behind
  // the memory view) marks the console tab until the student opens it. The
  // length seen is adjusted during render, not in an effect, so the mark
  // never paints a frame after the console is already showing; a cleared
  // console resets it.
  const outputLength = emu.stdout.length + emu.stderr.length;
  const consoleLength = outputLength + emu.notes.length;
  const [seenLength, setSeenLength] = useState(0);
  if (seenLength !== consoleLength && (shownPane === "console" || consoleLength < seenLength)) {
    setSeenLength(consoleLength);
  }
  const consoleUnread = shownPane !== "console" && consoleLength > seenLength;

  // A run that stops because the program finished brings the console
  // forward on a phone, where the code view gave no sign the run was over. A
  // stop at a breakpoint, a pause, or a read leaves the view alone, and so
  // does a finish reached by stepping or by a bookmark. The halt lands a beat
  // before the run is over, so both are read once it is.
  const [lastActivity, setLastActivity] = useState(emu.activity);
  if (lastActivity !== emu.activity) {
    setLastActivity(emu.activity);
    if (phone && lastActivity === "running" && emu.isHalted && outputLength > 0) {
      setPaneRequest((prev) => ({ pane: "console", nonce: (prev?.nonce ?? 0) + 1 }));
    }
  }

  const rightTabs = (
    <RightTabs
      activeTab={activeTab}
      onSelectTab={setActiveTab}
      consoleBlocked={emu.blocked}
      consoleUnread={consoleUnread}
      panes={panes}
      disassembly={isDesk ? disasmBlock : undefined}
      actions={
        isDesk && isWide && <ConsoleActions uploadVfsFile={stageVfsFile} clearConsole={clearConsoleAll} />
      }
    />
  );

  // The bug-report snapshot, gathered when its dialog opens rather than per
  // render: it reads memory and the virtual files out of the machine, which
  // the toolbar must not have to hold. Lines the machine reports count in the
  // assembled layout; the program it carries is the one on screen. A student
  // sends it to someone, so of the files on the machine it names their own and
  // the ones this run wrote, and none that an earlier program left there.
  const buildDiagnostic = () => {
    const machine = emuRef.current;
    const isTheirs = (name: string) => Object.hasOwn(workingFiles(), name);
    const isThisRuns = (name: string) => machine.programLoaded && writtenRef.current?.isThisRuns(name);
    return collectDiagnostic({
      machine: {
        ...machine,
        stepCount: run.stepsDone() ?? machine.stepCount,
        vfsFiles: machine.vfsFiles.filter((name) => isTheirs(name) || isThisRuns(name)),
      },
      workspace: { main: source, extras: extraFiles },
      assembled: assembledLayout,
      args: argsText,
      userAgent: navigator.userAgent,
    });
  };

  const runSetup = (
    <>
      {offersRunMode && (
        <RunModeControl
          mode={launchMode}
          onChange={handleLaunchModeChange}
          // A live session owns the pane; flipping the mode under it
          // would move the console's ownership badge mid-run.
          disabled={foregroundLive}
        />
      )}
      <ArgsInput source={source} value={argsText} onChange={setArgsText} />
    </>
  );
  const tools = (
    <PlaygroundHeaderBand
      compact={phone !== null}
      onLoadProgram={loadProgramWithConfirm}
      example={exampleStem}
      source={source}
      files={extraFiles}
      importTarget={importTarget}
      onImport={handleImport}
      onImportMany={handleImportMany}
      recent={{
        entries: recent.entries,
        open: openRecent,
        clear: () => {
          recent.clear();
          forgetBackup();
        },
      }}
      runSetup={runSetup}
      onShare={() => onOpenShareDialog?.()}
      onTutorials={() => setTutorialOpen(true)}
      buildDiagnostic={buildDiagnostic}
      onOpenCommandPalette={() => onOpenCommandPalette?.()}
      onOpenShortcuts={() => onOpenShortcutsHelp?.()}
      onWalkthrough={openWalkthrough}
    />
  );
  const report = (
    <RunReport
      // A long run that has just stopped is still being counted.
      stepCount={stepsDone ?? (emu.stepCount > 0 ? null : 0)}
      isRunning={emu.isRunning}
      isHalted={emu.isHalted}
      blocked={emu.blocked}
      error={controlsError}
      errorCard={emu.errorCard}
      stopReason={emu.stopReason}
      assembleSaid={emu.assembleSaid}
      compact={phone !== null}
    />
  );
  const controls = (
    <Controls
      onAssemble={assembleWithHistory}
      onStep={() => live.step(1)}
      onStepBack={() => live.step(-1)}
      canStepBack={canStepBack}
      onRunUntil={onRunUntil}
      onRun={handleRun}
      onPause={live.pause}
      onReset={restart}
      isRunning={emu.isRunning}
      isAssembling={emu.isAssembling}
      isHalted={emu.isHalted}
      programLoaded={emu.programLoaded}
      blocked={emu.blocked}
      compact={phone !== null}
      beside={runSetup}
    >
      {!isDesk && report}
    </Controls>
  );

  return (
    <>
      {/* Ahead of the tools, so the first-visit offer is the first
          stop a Tab from the top reaches. */}
      <InterfaceWalkthrough openRequest={walkthroughRequest} />

      <PointerContext.Provider value={pointer}>
        <FullLayout
          breakpoint={bp}
          phone={phone}
          isDesk={isDesk}
          isWide={isWide}
          height={height}
          // A phone may have another view than the code on screen.
          tools={phone === null ? tools : <>{tools}{noteLine}</>}
          controls={controls}
          report={report}
          editor={editorBlock}
          disassembly={disasmBlock}
          registers={regsBlock}
          rightTabs={rightTabs}
          framesOpen={activeTab === "stack" && !showBytes}
          terminal={activeTab !== "term" ? undefined : emu.wantsTerminal ? "taken" : "open"}
          panes={panes}
          consoleBlocked={emu.blocked}
          consoleUnread={consoleUnread}
          paneRequest={paneRequest ?? undefined}
          onPaneShown={setPhonePane}
          runStatus={{
            programLoaded: emu.programLoaded,
            isRunning: emu.isRunning,
            isHalted: emu.isHalted,
            blocked: emu.blocked,
            exitCode: emu.exitCode,
            stepCount: stepsDone,
            failed: controlsError != null && !emu.paused,
            paused: emu.paused,
            registers: emu.registers,
            sp: emu.sp,
            changedRegs: emu.changedRegs,
          }}
        />
      </PointerContext.Provider>

      <TutorialRunner
        open={tutorialOpen}
        onClose={() => setTutorialOpen(false)}
        onLoadSnippet={(src, label, args, stdin) => {
          // A snippet is a program delivery. Its stdin must ride as a
          // seed, not an immediate push: the assemble the tutorial asks
          // for next resets the machine, which would wipe a pushed queue
          // and re-apply the previous program's inputs instead.
          if (loadProgramWithConfirm({ source: src, label, args, stdin, site: true })) setTutorialOpen(false);
        }}
        onStartWalkthrough={() => {
          setTutorialOpen(false);
          openWalkthrough();
        }}
        getRegister={(name) => {
          const lower = name.toLowerCase();
          if (lower === "sp") return emu.sp;
          if (lower === "pc") return String(emu.pc);
          const m = lower.match(/^[xw](\d+)$/);
          if (!m) return null;
          const idx = Number(m[1]);
          if (idx < 0 || idx > 30) return null;
          return emu.registers[idx] ?? null;
        }}
      />
    </>
  );
}
