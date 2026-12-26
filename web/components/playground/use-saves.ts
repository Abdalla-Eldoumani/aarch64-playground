"use client";

import { useRef, type RefObject } from "react";
import { parseArgs } from "@/lib/playground/args";
import { MAIN_FILE, planBreakpointRemap, resolveLine, sameWorkspace, type Workspace } from "@/lib/playground/file-map";
import type { OpenProgram } from "@/lib/playground/recent-programs";
import type { ProgramCheck } from "@/lib/playground/program-checks";
import type { FullChromeSurfaceProps } from "@/components/playground/FullChromeSurface";
import type { useFullChromeRun } from "@/components/playground/use-full-chrome-run";
import type { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import type { useWorkspaceImport } from "@/components/playground/use-workspace-import";
import type { useToast } from "@/components/ui/Toast";

/** What the page adds to a save, whose machine, text and console are the hub's. */
interface SavedPage {
  workspace: Workspace;
  /** The same program as a recent entry holds it. */
  open: OpenProgram;
  args: string;
  tab: number;
  isAtStart: boolean;
  breakpoints: number[];
  checks: ProgramCheck[];
  ownedFrom: number | null;
}

/** The args as a line that `parseArgs` splits back into them. Here and not beside it, since every page has that module. */
const formatArgs = (args: string[]) =>
  args.map((arg) => (/^[^\s"'\\]+$/.test(arg) ? arg : `"${arg.replace(/["\\]/g, "\\$&")}"`)).join(" ");

/**
 * The acts of the saves panel. Going back to a save shows the text its program
 * was built from, brought in the way every other load is. Where the editor
 * holds that text already, nothing in it moves, its breakpoints included.
 */
export function useSaves({
  emu,
  emuRef,
  source,
  extraFiles,
  activeFile,
  argsText,
  setArgsText,
  checks,
  openProgram,
  openSaved,
  pinAssembledLayout,
  setActiveFile,
  tabStaysRef,
  loadedRef,
  terminalOwnedFrom,
  setTerminalOwnedFrom,
  toast,
}: Pick<
  FullChromeSurfaceProps,
  | "emu"
  | "emuRef"
  | "source"
  | "extraFiles"
  | "activeFile"
  | "argsText"
  | "setArgsText"
  | "checks"
  | "openProgram"
  | "pinAssembledLayout"
  | "setActiveFile"
> &
  Pick<ReturnType<typeof useWorkspaceImport>, "openSaved"> &
  Pick<ReturnType<typeof useFullChromeRun>, "loadedRef"> &
  Pick<ReturnType<typeof useTerminalDrive>, "terminalOwnedFrom" | "setTerminalOwnedFrom"> & {
    tabStaysRef: RefObject<boolean>;
    toast: ReturnType<typeof useToast>;
  }) {
  const pagesRef = useRef(new Map<string, SavedPage>());

  const onSaveState = (name: string) => {
    const program = emu.programLoaded ? emu.saveState(name) : null;
    if (!program) {
      toast.show("assemble the program first. a save holds where it stands");
      return;
    }
    const { workspace } = program;
    const { main, extras } = workspace;
    // By name: the tabs can have changed since the assemble. Files that the
    // terminal built together have no main.asm, so theirs is the one it stands in.
    const tab = extras.findIndex((file) => file.name === extraFiles[activeFile]?.name);
    // The dots are on the lines of the text as it is now.
    const moved = planBreakpointRemap(emu.breakpoints, { main: source, extras: extraFiles }, workspace);
    const isTyped = JSON.stringify(parseArgs(argsText)) === JSON.stringify(program.args);
    pagesRef.current.set(name, {
      workspace,
      open: openProgram(extras, main),
      args: isTyped ? argsText : formatArgs(program.args),
      tab: tab === MAIN_FILE && !main ? resolveLine(emu.currentLine ?? 2, main, extras).file : tab,
      isAtStart: emu.stepCount === 0,
      breakpoints: [...emu.breakpoints].flatMap((line) => (moved ? (moved.get(line) ?? []) : line)),
      checks,
      ownedFrom: terminalOwnedFrom,
    });
  };

  const onLoadState = async (name: string) => {
    const page = pagesRef.current.get(name);
    if (!page) return;
    const { workspace, args } = page;
    const isShown = sameWorkspace(workspace, { main: source, extras: extraFiles });
    if (!isShown) {
      if (!openSaved({ ...page.open, args }, name, page.checks)) return;
      setActiveFile(page.tab);
      tabStaysRef.current = !page.isAtStart;
    }
    setArgsText(args);
    // Before the hub assembles it: every line it reports counts in this one.
    pinAssembledLayout(workspace.main, workspace.extras);
    if (!(await emu.loadState(name))) {
      tabStaysRef.current = false;
      return;
    }
    // A run press carries on from here instead of starting over.
    loadedRef.current = { workspace, args };
    setTerminalOwnedFrom(page.ownedFrom);
    if (!isShown) for (const line of page.breakpoints) emuRef.current.toggleBreakpoint(line);
  };

  const onDeleteState = (name: string) => {
    pagesRef.current.delete(name);
    emu.deleteState(name);
  };

  return { onSaveState, onLoadState, onDeleteState };
}
