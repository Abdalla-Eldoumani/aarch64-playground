"use client";

import type { ReactNode, RefObject } from "react";
import type { parseFrameSlots } from "@/lib/emulator/frame-labels";
import type { HandoffPayload } from "@/lib/playground/playground-handoff";
import { MAX_VFS_BYTES, checkUploadSize } from "@/lib/playground/upload-guard";
import type { useLaunchMode } from "@/lib/playground/use-launch-mode";
import type { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import type { createTerminalContext } from "@/lib/playground/terminal-context";
import { ConsolePanel } from "@/components/panels/ConsolePanel";
import type { DebugPanes } from "@/components/playground/RightTabs";
import { FramesView } from "@/components/playground/lazy-frames";
import { CallCard } from "@/components/playground/lazy-call-card";
import { StackTab } from "@/components/playground/StackTab";
import {
  BaseConverter,
  ChecksPanel,
  MemoryPanel,
  MemoryWatches,
  SavesPanel,
  StackPanel,
  TerminalPane,
  WatchPanel,
} from "@/components/playground/lazy-panels";
import type { FullChromeSurfaceProps } from "@/components/playground/FullChromeSurface";
import type { useFullChromeRun } from "@/components/playground/use-full-chrome-run";
import type { useSaves } from "@/components/playground/use-saves";
import type { useToast } from "@/components/ui/Toast";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";

type Drive = ReturnType<typeof useTerminalDrive>;

/** The machine panes and the checks, built during the surface's render. Not a
 *  component, so the element tree stays as it was; named as a hook, though
 *  it calls none, because it takes the surface's refs. */
export function useDebugPanes({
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
  desk,
  steps,
  isTold,
}: Pick<
  FullChromeSurfaceProps,
  | "emu"
  | "run"
  | "stepsDone"
  | "source"
  | "extraFiles"
  | "checks"
  | "setChecks"
  | "argsText"
  | "applySeeds"
  | "pinAssembledLayout"
  | "stageVfsFile"
  | "workingFiles"
> & {
  /** A program delivery that asks first when it would replace edits or checks. */
  loadProgramWithConfirm: (payload: HandoffPayload) => boolean;
  /** The files programs wrote that are not kept, and why. */
  notKept: string;
  /** Bumped on every program delivery, so the checks panel starts fresh. */
  delivery: number;
  fpValue: number;
  frameSlots: ReturnType<typeof parseFrameSlots>;
  launchMode: ReturnType<typeof useLaunchMode>["mode"];
  foregroundLive: Drive["foregroundLive"];
  terminalOwnedFrom: Drive["terminalOwnedFrom"];
  clearConsoleAll: Drive["clearConsoleAll"];
  registerTermIO: Drive["registerTermIO"];
  buildTerminalContext: () => ReturnType<typeof createTerminalContext>;
  terminalUploadRef: RefObject<HTMLInputElement | null>;
  loadedRef: ReturnType<typeof useFullChromeRun>["loadedRef"];
  saves: ReturnType<typeof useSaves>;
  toast: ReturnType<typeof useToast>;
  /** The desk, and how wide, where the tabs lie under the program. */
  desk?: "wide" | "narrow";
  /** The run's steps, where the machine's column has room for them. */
  steps?: ReactNode;
  /** Each step is said in a sentence. */
  isTold: boolean;
}): DebugPanes {
  const memoryBlock = (
    <ErrorBoundary label="memory">
      <MemoryPanel
        getMemory={emu.getMemory}
        dirtyAddrs={emu.dirtyAddrs}
        regions={emu.memoryRegions}
        sp={emu.sp}
        names={{
          source: [source, ...extraFiles.map((file) => file.body)].join("\n"),
          resolveLabel: emu.resolveLabel,
          program: emu.instructions,
        }}
      />
    </ErrorBoundary>
  );
  const framesView = (calls: "above" | "alone") => (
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
      noteRows={emu.noteRows}
      errorCard={emu.errorCard}
      programLoaded={emu.programLoaded}
      running={emu.isRunning}
      calls={calls}
      isTold={isTold}
    />
  );
  const stackBlock = (
    <ErrorBoundary label="stack">
      <StackTab
        steps={steps}
        frames={framesView("above")}
        calls={framesView("alone")}
        bytes={
          <StackPanel
            sp={emu.sp}
            getMemory={emu.getMemory}
            fp={fpValue}
            frameSlots={frameSlots}
          />
        }
      />
    </ErrorBoundary>
  );
  const ownedByTerminal = foregroundLive || launchMode === "terminal";
  const consoleBlock = (
    <ErrorBoundary label="console">
      <ConsolePanel
        isQuiet={emu.isUnsaid}
        stdout={emu.stdout}
        stderr={emu.stderr}
        notes={notKept ? [...emu.notes, notKept] : emu.notes}
        // A terminal session's calls happen in the terminal pane, which this
        // console's card would describe from the wrong place.
        call={emu.hostedMode && !ownedByTerminal && <CallCard {...emu} isBeside={desk !== undefined} />}
        blocked={emu.blocked}
        ownedByTerminal={ownedByTerminal}
        terminalOwnedFrom={terminalOwnedFrom}
        exitCode={emu.exitCode}
        vfsFiles={emu.vfsFiles}
        filesNote=" (to remove one, type rm and its name in the terminal)"
        pushStdin={emu.pushStdin}
        onInputSent={emu.resumeAfterInput}
        closeStdin={emu.closeStdin}
        uploadVfsFile={stageVfsFile}
        clearConsole={clearConsoleAll}
        desk={desk}
      />
    </ErrorBoundary>
  );
  const terminalBlock = (
    <ErrorBoundary label="terminal">
      <div className="h-full relative">
        <input
          ref={terminalUploadRef}
          type="file"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            const sizeError = checkUploadSize(f.size, MAX_VFS_BYTES, "file");
            if (sizeError) {
              toast.error(sizeError);
              e.target.value = "";
              return;
            }
            f.arrayBuffer().then((buf) => {
              stageVfsFile(f.name, new Uint8Array(buf));
            });
            e.target.value = "";
          }}
        />
        <TerminalPane
          buildContext={buildTerminalContext}
          onUploadRequest={() => terminalUploadRef.current?.click()}
          onRegisterIO={registerTermIO}
        />
      </div>
    </ErrorBoundary>
  );
  const watchBlock = (
    <ErrorBoundary label="watches">
      <WatchPanel
        registers={emu.registers}
        sp={emu.sp}
        pc={emu.pc}
        frameSlots={frameSlots}
        getMemory={emu.getMemory}
        getMemoryMapped={emu.getMemoryMapped}
        source={source}
        resolveLabel={emu.resolveLabel}
        program={emu.instructions}
      />
    </ErrorBoundary>
  );
  const memWatchBlock = (
    <ErrorBoundary label="memory watch">
      <MemoryWatches getMemory={emu.getMemory} />
    </ErrorBoundary>
  );
  const converterBlock = (
    <ErrorBoundary label="converter">
      <BaseConverter isLow={desk !== undefined} />
    </ErrorBoundary>
  );
  const savesBlock = (
    <ErrorBoundary label="saves">
      <SavesPanel
        savedStates={emu.savedStates}
        {...saves}
        source={source}
        args={argsText}
        stepCount={emu.stepCount}
        step={stepsDone}
        onLoadProgram={loadProgramWithConfirm}
        onRestoreBookmark={async (params) => {
          pinAssembledLayout(params.source, []);
          run.presses.clear();
          const verdict = await emu.restoreBookmark(params, applySeeds);
          // The restore assembled the bookmark's own program, so a run press
          // carries on from the restored step instead of starting over.
          if (verdict.success) {
            loadedRef.current = {
              workspace: { main: params.source, extras: [] },
              args: params.args ?? "",
            };
          }
          const step = verdict.success ? await run.arrivesAt(verdict.stepped, emu.program) : 0;
          return { ...verdict, step, hasFiles: emu.vfsFiles.length > 0 };
        }}
      />
    </ErrorBoundary>
  );

  const checksBlock = (
    <ErrorBoundary label="checks">
      <ChecksPanel
        key={delivery}
        checks={checks}
        onChange={setChecks}
        workspace={{ main: source, extras: extraFiles }}
        workingFiles={workingFiles}
      />
    </ErrorBoundary>
  );

  // The panes as one bundle: the tab strip and the phone layout each render
  // the same set, so neither has to name them one by one.
  const panes: DebugPanes = {
    memory: memoryBlock,
    stack: stackBlock,
    console: consoleBlock,
    terminal: terminalBlock,
    watches: watchBlock,
    converter: converterBlock,
    memwatch: memWatchBlock,
    saves: savesBlock,
    checks: checksBlock,
  };

  return panes;
}
