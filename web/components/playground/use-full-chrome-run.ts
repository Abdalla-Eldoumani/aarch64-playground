"use client";

import { useCallback, useEffect, useRef } from "react";
import type { useLaunchMode } from "@/lib/playground/use-launch-mode";
import type { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import { sameWorkspace, type Workspace } from "@/lib/playground/file-map";
import type { LiveBuild } from "@/lib/playground/use-live-build";
import type { FullChromeSurfaceProps } from "@/components/playground/FullChromeSurface";
import type { RightTab } from "@/components/playground/RightTabs";

type Drive = ReturnType<typeof useTerminalDrive>;

/** The run press and its relatives: assemble and run, and the terminal launch. */
export function useFullChromeRun({
  emu,
  emuRef,
  act,
  source,
  extraFiles,
  argsText,
  assembleWithHistory,
  requestPane,
  requestTerminalRun,
  launchMode,
}: Pick<FullChromeSurfaceProps, "emu" | "emuRef" | "source" | "extraFiles" | "argsText"> & {
  act: LiveBuild["act"];
  assembleWithHistory: FullChromeSurfaceProps["assemble"];
  requestPane: (pane: RightTab) => void;
  requestTerminalRun: Drive["requestTerminalRun"];
  launchMode: ReturnType<typeof useLaunchMode>["mode"];
}) {
  // Assemble, then hand the terminal pane over. The assemble must land first,
  // or the drive's programLoaded check ends the new session at once.
  const launchInteractive = useCallback(async () => {
    const ok = await assembleWithHistory();
    // The failure already renders in Controls' error box, and the pane is
    // left alone: a failed assemble must not wipe the terminal.
    if (!ok) return;
    requestPane("term");
    requestTerminalRun();
  }, [assembleWithHistory, requestPane, requestTerminalRun]);

  // Ctrl+Enter: assemble, then run it the way a run press would. Terminal
  // mode's one-action launch already is exactly that.
  const assembleAndRun = useCallback(async () => {
    if (launchMode === "terminal") {
      await launchInteractive();
      return;
    }
    if (await assembleWithHistory()) emuRef.current.run();
  }, [launchMode, launchInteractive, assembleWithHistory, emuRef]);

  // The workspace and args the machine last assembled from here, so a run
  // press can tell the student's edits from the program that is loaded.
  const loadedRef = useRef<{ workspace: Workspace; args: string } | null>(null);
  const noteAssembled = (workspace: Workspace, args: string) => {
    loadedRef.current = { workspace, args };
  };

  // Run plays on from the step that is showing. It starts the program on
  // screen from the top, as a lesson's run does, when nothing is loaded, the
  // program finished, the terminal's gcc has just put another one in the
  // machine, or the text, files or args are not the ones built last, as where
  // they do not build. In terminal mode a loaded program is handed the pane: the
  // tab switches, and the attach effect starts the drive once the pane's io
  // registration lands.
  const handleRun = useCallback(() => {
    if (emu.isAssembling || emu.isRunning) return;
    if (!emu.programLoaded) {
      void assembleAndRun();
      return;
    }
    act(() => {
      const { programLoaded, isHalted, activity, run } = emuRef.current;
      const loaded = loadedRef.current;
      const edited =
        loaded !== null &&
        (loaded.args !== argsText ||
          !sameWorkspace(loaded.workspace, { main: source, extras: extraFiles }));
      if (!programLoaded || isHalted || edited || activity === "built") {
        void assembleAndRun();
      } else if (launchMode === "terminal") {
        requestPane("term");
        requestTerminalRun();
      } else run();
    });
  }, [emu, emuRef, act, argsText, source, extraFiles, assembleAndRun, launchMode, requestPane, requestTerminalRun]);
  const handleRunRef = useRef(handleRun);
  useEffect(() => {
    handleRunRef.current = handleRun;
  }, [handleRun]);

  // Whether the composite launch has somewhere to land: only the terminal
  // mode owns the pane at run press, and only this surface has a pane.
  const launchable = launchMode === "terminal";

  return {
    launchInteractive,
    assembleAndRun,
    loadedRef,
    noteAssembled,
    handleRun,
    handleRunRef,
    launchable,
  };
}
