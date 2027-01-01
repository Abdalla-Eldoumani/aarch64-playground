"use client";

import { useCallback, useEffect, useRef } from "react";
import type { IsVoid, Presses } from "@/lib/emulator/newest-press";
import type { useLaunchMode } from "@/lib/playground/use-launch-mode";
import type { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import { sameWorkspace, type Workspace } from "@/lib/playground/file-map";
import type { LiveBuild } from "@/lib/playground/use-live-build";
import type { FullChromeSurfaceProps } from "@/components/playground/FullChromeSurface";
import type { RightTab } from "@/components/playground/RightTabs";

type Drive = ReturnType<typeof useTerminalDrive>;

/** The run press and its relatives: assemble and run, and the terminal launch. */
export function useFullChromeRun({
  emuRef,
  presses,
  act,
  source,
  extraFiles,
  argsText,
  assembleNow,
  requestPane,
  requestTerminalRun,
  launchMode,
}: Pick<FullChromeSurfaceProps, "emuRef" | "source" | "extraFiles" | "argsText" | "assembleNow"> & {
  presses: Presses;
  act: LiveBuild["act"];
  requestPane: (pane: RightTab) => void;
  requestTerminalRun: Drive["requestTerminalRun"];
  launchMode: ReturnType<typeof useLaunchMode>["mode"];
}) {
  // Assemble, then hand the terminal pane over. The assemble must land first,
  // or the drive's programLoaded check ends the new session at once.
  const launchNow = useCallback(async (isVoid: IsVoid) => {
    const ok = await assembleNow(isVoid);
    // The failure already renders in Controls' error box, and the pane is
    // left alone: a failed assemble must not wipe the terminal.
    if (!ok || isVoid()) return;
    requestPane("term");
    requestTerminalRun();
  }, [assembleNow, requestPane, requestTerminalRun]);
  const launchInteractive = useCallback(() => void presses.begin(launchNow), [presses, launchNow]);

  // Ctrl+Enter: assemble, then run it the way a run press would. Terminal
  // mode's one-action launch already is exactly that.
  const assembleAndRunNow = useCallback(async (isVoid: IsVoid) => {
    if (launchMode === "terminal") await launchNow(isVoid);
    else if ((await assembleNow(isVoid)) && !isVoid()) void emuRef.current.run();
  }, [launchMode, launchNow, assembleNow, emuRef]);
  const assembleAndRun = useCallback(() => void presses.begin(assembleAndRunNow), [presses, assembleAndRunNow]);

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
  const runNow = async (isVoid: IsVoid) => {
    const { isRunning, programLoaded, isHalted, activity, run } = emuRef.current;
    if (isRunning) return;
    const loaded = loadedRef.current;
    const edited =
      loaded !== null &&
      (loaded.args !== argsText ||
        !sameWorkspace(loaded.workspace, { main: source, extras: extraFiles }));
    if (!programLoaded || isHalted || edited || activity === "built") {
      await assembleAndRunNow(isVoid);
    } else if (launchMode === "terminal") {
      requestPane("term");
      requestTerminalRun();
    } else void run();
  };
  // Read when its turn comes: the text and the machine may be others by then.
  const runNowRef = useRef(runNow);
  useEffect(() => {
    runNowRef.current = runNow;
  });
  const handleRun = useCallback(() => {
    const { programLoaded, isAssembling } = emuRef.current;
    const press = (isVoid: IsVoid) => runNowRef.current(isVoid);
    // Nothing is there that it could wait for, and it builds by itself.
    if (!programLoaded && !isAssembling && presses.isFree) void presses.begin(press);
    else act(press);
  }, [emuRef, presses, act]);

  // Whether the composite launch has somewhere to land: only the terminal
  // mode owns the pane at run press, and only this surface has a pane.
  const launchable = launchMode === "terminal";

  return {
    launchInteractive,
    assembleAndRun,
    loadedRef,
    noteAssembled,
    handleRun,
    launchable,
  };
}
