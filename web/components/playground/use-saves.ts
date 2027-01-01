"use client";

import { useRef, type RefObject } from "react";
import { planBreakpointRemap, sameWorkspace, type Workspace } from "@/lib/playground/file-map";
import type { OpenProgram } from "@/lib/playground/recent-programs";
import type { ProgramCheck } from "@/lib/playground/program-checks";
import type { FullChromeSurfaceProps } from "@/components/playground/FullChromeSurface";
import type { useFullChromeRun } from "@/components/playground/use-full-chrome-run";
import type { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import type { useWorkspaceImport } from "@/components/playground/use-workspace-import";
import type { useToast } from "@/components/ui/Toast";

/** What the page adds to a save, whose machine, text and console are the hub's. */
interface SavedPage {
  /** What the editor gets back. */
  workspace: Workspace;
  /** The same program as a recent entry holds it. */
  open: OpenProgram;
  args: string;
  tab: number;
  isAtStart: boolean;
  breakpoints: number[];
  checks: ProgramCheck[];
  ownedFrom: number | null;
  /** What the machine's lines count in, and what a run press compares the page with. */
  layout: Workspace;
  loaded: ReturnType<typeof useFullChromeRun>["loadedRef"]["current"];
}

/**
 * The acts of the saves panel. Going back to a save shows the text its program
 * was built from, brought in the way every other load is. A program that the
 * terminal built has its text in the terminal's files, which may be what m4
 * made of the code in the editor, so its save brings back what the editor held.
 * Where the editor holds it already, nothing in it moves; a breakpoint past the
 * last line of the save's program goes, as it goes when `gcc` builds that one.
 */
export function useSaves({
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
}: Pick<
  FullChromeSurfaceProps,
  | "run"
  | "emu"
  | "emuRef"
  | "source"
  | "sourceRef"
  | "extraFiles"
  | "extraFilesRef"
  | "activeFile"
  | "argsText"
  | "checks"
  | "openProgram"
  | "assembledLayout"
  | "pinAssembledLayout"
  | "setActiveFile"
> &
  Pick<ReturnType<typeof useWorkspaceImport>, "openSaved" | "restoreArgs"> &
  Pick<ReturnType<typeof useFullChromeRun>, "loadedRef"> &
  Pick<ReturnType<typeof useTerminalDrive>, "terminalOwnedFrom" | "setTerminalOwnedFrom"> & {
    tabStaysRef: RefObject<boolean>;
    toast: ReturnType<typeof useToast>;
  }) {
  const pagesRef = useRef(new Map<string, SavedPage>());
  const pressRef = useRef(0);
  // The breakpoints of the text a load brought in, until the machine has its lines.
  const dotsRef = useRef<number[]>([]);

  const onSaveState = (name: string) => {
    const program = emu.programLoaded ? emu.saveState(name) : null;
    if (!program) {
      toast.show("assemble the program first. a save holds where it stands");
      return;
    }
    const here = { main: source, extras: extraFiles };
    const loaded = loadedRef.current;
    const workspace = program.forTool ? here : program.workspace;
    const args = program.forTool || !loaded ? argsText : loaded.args;
    // The dots are on the lines of the text as it is now.
    const moved = planBreakpointRemap(emu.breakpoints, here, workspace);
    pagesRef.current.set(name, {
      workspace,
      open: { ...openProgram(workspace.extras, workspace.main), args },
      args,
      // By name: the tabs can have changed since the assemble. Not found is main.asm's -1.
      tab: workspace.extras.findIndex((file) => file.name === extraFiles[activeFile]?.name),
      isAtStart: emu.stepCount === 0,
      breakpoints: [...emu.breakpoints].flatMap((line) => (moved ? (moved.get(line) ?? []) : line)),
      checks,
      ownedFrom: terminalOwnedFrom,
      layout: assembledLayout ?? here,
      loaded: program.forTool ? loaded : { workspace, args },
    });
  };

  const onLoadState = async (name: string) => {
    const page = pagesRef.current.get(name);
    if (!page) return;
    const { workspace, args, layout } = page;
    const isShown = sameWorkspace(workspace, { main: source, extras: extraFiles });
    if (!isShown) {
      const areHeld = [...pagesRef.current.values()].some((other) => other.checks === checks);
      if (!openSaved(page.open, name, page.checks, areHeld)) return;
      setActiveFile(page.tab);
      tabStaysRef.current = !page.isAtStart;
      dotsRef.current = page.breakpoints;
    }
    restoreArgs(workspace.main, args);
    // Before the hub assembles it: every line it reports counts in this one.
    pinAssembledLayout(layout.main, layout.extras);
    const press = ++pressRef.current;
    const isBack = (await run.presses.begin(() => emu.loadState(name))) === true;
    // A newer load has the page now, with its tab and its breakpoints.
    if (press !== pressRef.current) return;
    // They come with their text, also where an assemble took this load's place.
    if (sameWorkspace(workspace, { main: sourceRef.current, extras: extraFilesRef.current })) {
      for (const line of dotsRef.current) {
        if (!emuRef.current.breakpoints.has(line)) emuRef.current.toggleBreakpoint(line);
      }
    }
    dotsRef.current = [];
    if (!isBack) {
      tabStaysRef.current = false;
      return;
    }
    // A run press carries on from here instead of starting over.
    loadedRef.current = page.loaded;
    setTerminalOwnedFrom(page.ownedFrom);
  };

  const onDeleteState = (name: string) => {
    pagesRef.current.delete(name);
    emu.deleteState(name);
  };

  return { onSaveState, onLoadState, onDeleteState };
}
