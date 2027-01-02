"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import type { RunPicture } from "@/lib/content/run-pictures";
import type { RegView, StepGoal } from "@/lib/emulator/emulator-state";
import type { HandoffPayload } from "@/lib/playground/playground-handoff";
import type { ProgramCheck } from "@/lib/playground/program-checks";
import type { SavedProgram } from "@/lib/playground/auto-save";
import type { Action } from "@/lib/playground/commands";
import { answerPress, takeEarlyPresses } from "@/lib/playground/early-press";
import type { SourceFile } from "@/components/playground/MultiFileTabs";
import { EmbeddableCore } from "@/components/playground/EmbeddableCore";

/**
 * One emulator surface for the playground, the landing hero, lessons, and
 * exercises. Its inner core, EmbeddableCore, owns the `useEmulator()` hub
 * and renders the panels; the hub crosses one boundary only, into
 * FullChromeSurface. `chrome` picks which controls and panels show.
 */
export type EmbeddableChrome = "full" | "embed" | "checker";

/**
 * The ten machine fields a host reads, for its own output and for the
 * practice checker. Defined once here; consumers import it.
 */
export type EmbeddableState = {
  registers: string[];
  sp: string;
  pc: number;
  nzcv: number;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  isRunning: boolean;
  isHalted: boolean;
  error: string | null;
};

/**
 * Imperative handle the host drives the component through. The page-level
 * keyboard shortcuts, command palette, and share dialog all act through
 * this rather than reaching into the hub.
 */
export type EmbeddablePlaygroundHandle = {
  assemble(): void;
  /** Ctrl+Enter: assemble the workspace, then run it if that succeeded. */
  assembleAndRun(): void;
  run(): void;
  pause(): void;
  step(): void;
  stepBack(): void;
  /** Step over, step out or run to cursor (main.asm's caret line). */
  runUntil(goal: StepGoal): void;
  reset(): void;
  /** Swap the editor text only (an exercise's restore-starter); a new
   *  program goes through loadProgram so the last run's state is cleared. */
  loadSource(source: string, label?: string): void;
  /** Deliver a complete program handoff (example, share link, bundle):
   *  preserves the replaced buffer in recents, resets the machine, then
   *  applies source, args, cursor, and the stdin/vfs input seeds. */
  loadProgram(payload: HandoffPayload): void;
  getSource(): string;
  getFiles(): SourceFile[];
  getArgs(): string;
  getCursor(): { line: number; column: number };
  /** The checks panel's list (empty outside the full playground). */
  getChecks(): ProgramCheck[];
  /** The command Action[] built inside the component so a host-rendered
   *  palette has no duplicate logic. */
  getCommands(): Action[];
  /** F9 outside the editor: set or clear a breakpoint on main.asm's caret
   *  line. Inside the editor, the editor's own F9 takes the key. */
  toggleBreakpoint(): void;
  /** Surface a host-page failure (bad share link, failed example fetch) through
   *  this component's toast instance. The page entry's own react-hot-toast
   *  binding is a separate module instance in the production chunk graph, so
   *  toasts dispatched there never reach the mounted Toaster; this component's
   *  binding reaches it. */
  notifyError(message: string): void;
};

export type EmbeddablePlaygroundProps = {
  chrome: EmbeddableChrome;
  startSource?: string;
  /** What the server has in the place of a `startSource` that only this browser
   *  knows, as a kept answer. Shown until the page's scripts take over. */
  serverSource?: string;
  /** Extra files a share-link boot carried. Defined (even empty) means
   *  "replace the persisted files strip"; undefined leaves it alone. */
  startFiles?: SourceFile[];
  /** Full chrome: the saved program as the host read it when it chose
   *  `startSource`. Read again here, it could be one that another window has
   *  saved since. */
  startSaved?: SavedProgram;
  startArgs?: string;
  startStdin?: string;
  startCursor?: { line: number; column: number };
  /** Full chrome: the checks a share link carried. */
  startChecks?: ProgramCheck[];
  /** The host knows a program arrived from a share link; drives the banner. */
  fromShare?: boolean;
  /** Embed chrome: the finished run of `startSource` as the server drew it
   *  (`runPicture`), which the frame shows until the reader touches it. The page
   *  draws `PICTURE_STYLE` once. Left out, the frame shows its code alone. */
  picture?: RunPicture;
  /** Hero = read-only; lessons and exercises editable. */
  readOnly?: boolean;
  /** Embed and checker only: the program stays in the plain view that every
   *  frame begins with, and the editor never loads. It takes no input, so pass
   *  `readOnly` too. */
  staticEditor?: boolean;
  /** Embed chrome: the register file the host's program writes (the reference
   *  bench knows it). Given, the registers panel carries the d and v views and
   *  opens on this one; left out, it shows the x registers alone. */
  registerView?: RegView;
  /** Embed chrome: the registers panel's heading level, one below the host's
   *  section heading (a lesson or reference entry passes 3, a pitfall card 4).
   *  Defaults to 2. */
  registerHeadingLevel?: 2 | 3 | 4;
  showRun?: boolean;
  showReset?: boolean;
  /** Embed/checker step and back. On by default; the landing's demo opts out. */
  showStep?: boolean;
  showBack?: boolean;
  /** Check only applies in checker chrome. */
  showCheck?: boolean;
  /** Embed/checker only: an args box in the control band, seeded from
   *  `startArgs`, for a program that reads its command line. Run and step
   *  use what it holds; Check always uses `startArgs`. */
  showArgs?: boolean;
  onStateChange?: (state: EmbeddableState) => void;
  /** Every editor buffer value, including the first, and whether the student
   *  typed it. The practice checker persists the student's work from here;
   *  nothing else listens. */
  onSourceChange?: (source: string, typed: boolean) => void;
  /** Checker's Check button was pressed. The signal aborts when another
   *  source, a reset or leaving ends the check before it is over. */
  onCheckStart?: (signal: AbortSignal) => void;
  /** Gets the machine state after a run of the source that was checked. The
   *  check is over once the promise settles; a press before that does nothing. */
  onCheck?: (state: EmbeddableState, signal: AbortSignal) => void | Promise<void>;
  /** Checker only: the registers (19 to 28) the last check found the whole
   *  program sharing. The console and the stack view then keep back their
   *  note that a call should have put one back. */
  sharedRegisters?: readonly number[];
  // Page-chrome hooks: the host renders these modals and owns the theme;
  // the component's full-chrome header triggers them so there is no
  // duplicated palette / share / theme logic.
  onOpenCommandPalette?: () => void;
  onOpenShortcutsHelp?: () => void;
  onOpenShareDialog?: () => void;
  onToggleTheme?: () => void;
  className?: string;
  /** Embed and checker: how many lines of the program are in sight. Left out,
   *  as many as it has, from 12 to 28. */
  rows?: number;
  /** Embed and checker: the program's name, on the sheet's top line. */
  fileName?: string;
  /** Embed and checker: the page's own button before the run's, and its links at
   *  the end of that row. A press on one of them does not start the machine. */
  lead?: ReactNode;
  tail?: ReactNode;
};

/** Not one of the page's own buttons in the run row (EmbedLayout). */
const isInProgram = (event: Event) => !(event.target as Element).closest("[data-beside]");

function joinClasses(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// Outer component: owns the lazy-engage gate and the imperative handle, and
// hosts the data-embed wrapper. The hub's worker and wasm wait for `engaged`.
// ---------------------------------------------------------------------------

export const EmbeddablePlayground = forwardRef<
  EmbeddablePlaygroundHandle,
  EmbeddablePlaygroundProps
>(function EmbeddablePlayground(props, ref) {
  const { chrome, startSource = "", startArgs, className } = props;
  const [lines] = useState(() => startSource.split("\n").length);
  const wrapperRef = useRef<HTMLDivElement>(null);
  // Full chrome is the primary in-viewport content, so it engages on mount,
  // preserving the loading -> ready flow. Embed/checker defer to the lazy
  // trigger effect below so a multi-embed page does not spin up N workers.
  const [engaged, setEngaged] = useState(() => chrome === "full");
  // A click, a tap, a key, or focus is a user asking for the machine now. The
  // controls stay mounted through it, so the press itself still lands.
  const engage = useCallback(() => setEngaged(true), []);

  // After the current task: a press that lands while React is still starting
  // is one React goes on to answer itself, and that must not count twice.
  useEffect(() => {
    const id = setTimeout(() => {
      if (wrapperRef.current) for (const button of takeEarlyPresses(wrapperRef.current)) button.click();
    });
    return () => clearTimeout(id);
  }, []);

  // A frame that is only read keeps its scroll boxes out of the reader's way
  // until they reach in with a click, a tap, or focus (globals.css,
  // data-hands-off). A swipe or a wheel turn over the frame fires no click.
  const [readerIn, setReaderIn] = useState(false);
  const handsOff = Boolean(props.staticEditor) && !readerIn;
  useEffect(() => {
    const node = wrapperRef.current;
    if (!handsOff || !node) return;
    const reachIn = (event: Event) => isInProgram(event) && setReaderIn(true);
    node.addEventListener("click", reachIn);
    node.addEventListener("focusin", reachIn);
    return () => {
      node.removeEventListener("click", reachIn);
      node.removeEventListener("focusin", reachIn);
    };
  }, [handsOff]);

  const innerHandleRef = useRef<EmbeddablePlaygroundHandle | null>(null);
  const pendingRef = useRef<Array<(handle: EmbeddablePlaygroundHandle) => void>>([]);

  const registerHandle = useCallback(
    (handle: EmbeddablePlaygroundHandle | null) => {
      innerHandleRef.current = handle;
      if (handle && pendingRef.current.length > 0) {
        const queued = pendingRef.current;
        pendingRef.current = [];
        for (const apply of queued) apply(handle);
      }
    },
    [],
  );

  // An action that arrives before the hub is engaged engages it first and
  // replays once the inner core registers its handle.
  const runOrQueue = useCallback(
    (apply: (handle: EmbeddablePlaygroundHandle) => void) => {
      const handle = innerHandleRef.current;
      if (handle) {
        apply(handle);
        return;
      }
      pendingRef.current.push(apply);
      setEngaged(true);
    },
    [],
  );

  useEffect(() => {
    if (engaged) return;
    const node = wrapperRef.current;
    if (!node) return;

    // Coming into view is not a user asking, and a frame that is only read
    // stays as the server drew it. An exercise is there to be worked on, so its
    // editor comes then. The observer fires the moment the tree hydrates, and
    // starting the core's module worker in that same commit lands inside the
    // hydration long task; one idle slot moves it clear, and the timeout bounds
    // the wait so a busy thread cannot leave the frame dead.
    let idleHandle: number | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const engageWhenIdle = () => {
      // The observer reports every intersection change, not just the first.
      if (idleHandle !== null || idleTimer !== null) return;
      if (typeof requestIdleCallback === "function") {
        idleHandle = requestIdleCallback(engage, { timeout: 1200 });
      } else {
        idleTimer = setTimeout(engage, 0);
      }
    };
    let observer: IntersectionObserver | null = null;
    if (chrome === "checker" && typeof IntersectionObserver !== "undefined") {
      observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) engageWhenIdle();
      });
      observer.observe(node);
    }
    // A click with nothing before it is a screen reader's or voice control's press.
    // A press on the run's picture is a pointer's alone: it is kept from selecting text.
    const asks = ["pointerdown", "mousedown", "touchstart", "keydown", "focusin", "click"];
    const onAsk = (event: Event) => isInProgram(event) && engage();
    for (const ask of asks) node.addEventListener(ask, onAsk);
    return () => {
      observer?.disconnect();
      // A callback that survives the unmount would setEngaged on a gone tree.
      if (idleHandle !== null && typeof cancelIdleCallback === "function") {
        cancelIdleCallback(idleHandle);
      }
      if (idleTimer !== null) clearTimeout(idleTimer);
      for (const ask of asks) node.removeEventListener(ask, onAsk);
    };
  }, [chrome, engaged, engage]);

  useImperativeHandle(
    ref,
    () => ({
      assemble: () => runOrQueue((handle) => handle.assemble()),
      assembleAndRun: () => runOrQueue((handle) => handle.assembleAndRun()),
      run: () => runOrQueue((handle) => handle.run()),
      pause: () => runOrQueue((handle) => handle.pause()),
      step: () => runOrQueue((handle) => handle.step()),
      stepBack: () => runOrQueue((handle) => handle.stepBack()),
      runUntil: (goal: StepGoal) => runOrQueue((handle) => handle.runUntil(goal)),
      reset: () => runOrQueue((handle) => handle.reset()),
      loadSource: (next: string, label?: string) =>
        runOrQueue((handle) => handle.loadSource(next, label)),
      loadProgram: (payload: HandoffPayload) =>
        runOrQueue((handle) => handle.loadProgram(payload)),
      notifyError: (message: string) =>
        runOrQueue((handle) => handle.notifyError(message)),
      getSource: () => innerHandleRef.current?.getSource() ?? startSource,
      getFiles: () => innerHandleRef.current?.getFiles() ?? [],
      getArgs: () => innerHandleRef.current?.getArgs() ?? startArgs ?? "",
      getCursor: () =>
        innerHandleRef.current?.getCursor() ?? { line: 1, column: 1 },
      getChecks: () => innerHandleRef.current?.getChecks() ?? [],
      getCommands: () => innerHandleRef.current?.getCommands() ?? [],
      toggleBreakpoint: () => innerHandleRef.current?.toggleBreakpoint(),
    }),
    [runOrQueue, startSource, startArgs],
  );

  // data-embed marks the wrapper in embed mode as a host-facing hook so a
  // parent page or iframe can detect and style the embedded surface. The
  // reduced chrome itself is selected by the chrome prop, not this attribute.
  return (
    <div
      ref={wrapperRef}
      data-embed={chrome === "embed" ? "1" : undefined}
      data-hands-off={handsOff || undefined}
      data-asleep=""
      onClickCapture={answerPress}
      className={joinClasses("flex flex-col flex-1 min-h-0", chrome !== "full" && "embed-frame", className)}
      style={chrome === "full" ? undefined : ({ "--rows": props.rows ?? Math.min(28, Math.max(12, lines)) } as CSSProperties)}
    >
      <EmbeddableCore {...props} engaged={engaged} registerHandle={registerHandle} />
    </div>
  );
});
