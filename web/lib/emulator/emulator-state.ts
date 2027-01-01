import type { RefObject } from "react";
import type { Activity, Move } from "@/lib/emulator/activity";
import type { DecodedInstruction } from "@/lib/emulator/disassembly";
import type { WrittenFile } from "@/lib/emulator/file-data";
import type { ProgramLines, ReturnCard } from "@/lib/emulator/frame-cards";
import type { FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type { MemoryRegion } from "@/lib/emulator/memory-map";
import type { Mistake } from "@/lib/emulator/mistake";
import type { ReplayFrame } from "@/lib/emulator/replay";
import type { Missed } from "@/lib/emulator/run-recorder";
import type { FileMarks } from "@/lib/emulator/semicolon-note";
import type { GdbLabels } from "@/lib/emulator/use-breakpoints";
import type { ProgramFiles, Workspace } from "@/lib/playground/file-map";
import type { AssembleResultPayload, ExternalCall } from "@/lib/worker/protocol";

/**
 * What the emulator hub hands the playground, panels, terminal, and tests. A
 * key added here must also be filled in use-emulator.ts and in the shared
 * test fake.
 */

/** What a run with a goal runs until: "over" the call on this line (or
 *  just this instruction), "out" of this function, an editor line (run to
 *  cursor), or gdb's n ("next": off this editor line, over a call), s
 *  ("step": off it, into a call to the program's own code) and si N. */
export type StepTarget = "over" | "out" | "next" | "step" | "instruction" | number;

/** The same three as the controls name them: run to cursor is the caret's
 *  line in main.asm, which only the shell knows. */
export type StepGoal = "over" | "out" | "cursor";

/** A register file the registers panel can show: x0-x30, d0-d31, or v0-v31. */
export type RegView = "x" | "d" | "v";

export interface AssemblyError {
  line: number;
  message: string;
  /** The refusal `message` words: the word to mark on the line, and the fix. */
  mistake?: Mistake;
  /** The frames' card a runtime error carries, for the editor's hover. */
  card?: ReturnCard;
}

/** A finding of the playground's own frame check as `lint_source` hands it
 *  over: `check` is the rule, the frame's bytes, then each slot's offset and
 *  width; `names` the function's and the slots' names as written. The editor
 *  words it (lib/emulator/frame-check.ts). */
export interface FrameCheckRow {
  line: number;
  check: number[];
  names: string[];
}

/** One advisory lint row: a worded warning, or a frame check finding. */
export type LintWarning = AssemblyError | FrameCheckRow;

/** The direct verdict of one assemble attempt, returned to tool callers
 *  (the terminal's gcc) so they never read error state that has not
 *  flushed through React yet. */
export interface AssembleOutcome {
  success: boolean;
  /** The refusal as a terminal prints it, the server's words first. */
  error: string | null;
  errorLine: number | null;
}

/** What the full playground does with the files programs write. It is told
 *  what becomes of the machine's files, in the order it happens. */
export interface KeptFiles {
  /** The program wrote them; each is as it is now. */
  wrote: (files: WrittenFile[]) => void;
  /** The machine had no room for them. */
  refused: (names: string[]) => void;
  /** The machine shows an older moment than the files kept: a loaded save, or
   *  a bookmark from its first step on. */
  older: () => void;
  /** A reset took the program and its files away. */
  ended: () => void;
  /** The console was cleared, and with it what it said of them. */
  cleared: () => void;
  /** Resolves once the page holds the files the next run finds, or has
   *  waited long enough for the browser's store. */
  ready: () => Promise<void>;
}

/** What an assemble was given: the files joined, and as they are in the tabs. */
export interface AssembledProgram {
  source: string;
  args: string[];
  workspace: ProgramFiles;
  /** Built by the terminal, whose files are not the editor's. */
  forTool: boolean;
}

/** One thing the program was given to read. */
export interface InputPart {
  text: string;
  /** Typed at a prompt, so the machine echoes it as a read takes it. */
  isTyped?: boolean;
  /** The end of the input. */
  isEnd?: boolean;
}

export interface EmulatorState {
  isLoaded: boolean;
  loadError: string | null;
  registers: string[];
  /** d0-d31 as raw IEEE-754 bit patterns ("0x..."); [] until the loaded WASM
   *  ships the FP surface, which is the UI's cue to hide the d-view. */
  fpRegisters: string[];
  /** v0-v31 as "0x" + 32 hex digits; [] until the loaded WASM ships the vector
   *  surface, which is the UI's cue to hide the v-view. */
  vectorRegisters: string[];
  sp: string;
  pc: number;
  nzcv: number;
  changedRegs: Set<number>;
  changedFpRegs: Set<number>;
  /** What the machine is doing. `isRunning` and `blocked` are read off it. */
  activity: Activity;
  isRunning: boolean;
  /** True while an assemble is in flight. The FIRST assemble also fetches
   *  and compiles the wasm inside the worker, which can take visible time
   * on a cold load; without this flag that first click looks like a hang. */
  isAssembling: boolean;
  isHalted: boolean;
  /** True only while a successfully assembled (or state-restored) program
   *  is in the machine. `run`, `step`, and `stepBack` are inert without
   *  one; reset and a failed assemble drop the flag. */
  programLoaded: boolean;
  /** That program, another object for each build and each loaded save, and how
   *  often input or a file was given to it: what a recording is made of. */
  program: AssembledProgram | null;
  gifts: number;
  error: string | null;
  /** `error` is a long run's pause (Run's, or a step over's, step out's or
   *  run to cursor's after 1,000,000 steps), not a fault. */
  paused: boolean;
  /** The frames' card `error` carries in place of the crate's guess, or a
   *  goal's stop on a bad return: the explainer picks its fix from the
   *  card's cause. Null for any other error. */
  errorCard: ReturnCard | null;
  assemblyErrors: AssemblyError[];
  /** The files their lines count in, where that is not the program in the
   *  machine: a text that did not build, which left the machine as it was. */
  errorsIn: Workspace | null;
  breakpoints: Set<number>;
  /** Breakpoint lines the last assemble dropped because no instruction runs
   *  at or after them, else empty. Each drop gives a new array, so the shell
   *  can say why a dot vanished. */
  droppedBreakpoints: number[];
  currentLine: number | null;
  /** The library call the paused pc is inside, else null. When set,
   *  `currentLine` is the calling line, since the call's own steps run no
   *  line the student wrote. Null mid-run, where calls pass too fast to
   *  show, and on older wasm builds. */
  externalCall: ExternalCall | null;
  /** The call stack numbers as of the last snapshot, null before a
   *  program loads and on a wasm build without them. Raw on purpose:
   *  `decodeFrames` (lib/emulator/stack-frames) ships with the view that
   *  reads them, not with every page the hub runs on. */
  frames: number[] | null;
  /** The last assemble's frame layout for `decodeFrameLayout`; null
   *  beside a failed assemble and on a wasm build without it. */
  frameLayout: FrameLayoutPayload | null;
  /** The printf or scanf call the last snapshot's step ran, raw for the
   *  call card's own chunk; null when it ran neither. */
  callCard: number[] | null;
  /** "line 16", or "ui.s line 269" in a helper file: the line holding the
   *  instruction at `addr` in the program last assembled, else null. */
  lineLabel: (addr: number) => string | null;
  /** The same lines as places (file, line, text), and back from a line the
   *  machine reported to its first instruction: the frames view's cards
   *  quote the instruction and name its function. */
  programLines: ProgramLines;
  /** The clobber note rows the latest snapshot brought (`take_clobber_notes`
   *  numbers), so the frames view can word a caller reading x19 to x28 at
   *  the step that read it. */
  noteRows: number[];
  instructions: DecodedInstruction[];
  codeBase: number;
  /**
   * The emulator's address bands, read once at load. Empty on a wasm build
   * that predates the export, which is the memory panel's cue to fall back
   * to its own section list.
   */
  memoryRegions: MemoryRegion[];
  stdout: string;
  stderr: string;
  /** Plain-language notes about the run, shown under the output: today, a
   *  caller-saved register read after a library call overwrote it. */
  notes: string[];
  /** The program stands at a read, whether or not its input lets it go on. */
  blocked: boolean;
  /** True once the running program put the terminal in raw mode; the
   *  terminal pane takes over I/O and the console stays quiet. */
  wantsTerminal: boolean;
  /** Route program stdout away from the console (into the terminal
   *  pane) while a tap is set; pass null to restore console routing. */
  setOutputTap: (tap: ((text: string) => void) | null) => void;
  exitCode: number | null;
  hostedMode: boolean;
  vfsFiles: string[];
  /** Filled in by the full playground. A program counts as loaded only once
   *  `ready` has resolved, so no run starts before its files can be there. */
  keptFilesRef: RefObject<KeptFiles | null>;
  /** Resolves true on a successful assemble, false on any failure, so
   *  callers can chain work (input seeding, run) on a loaded program.
   *  `workspace` is the files `source` joins, when it joins more than one:
   *  the notes name lines per file through it. */
  assemble: (source: string, args?: string[], workspace?: Workspace) => Promise<boolean>;
  /** Assemble a text that builds (`tryBuild`) while the student types: nothing
   *  is said of it, and no breakpoint goes, before `tellBuild`, which the next
   *  act on the program calls. */
  assembleTyped: (source: string, args: string[], workspace: Workspace) => Promise<boolean>;
  tellBuild: () => void;
  /** True until then. Nobody asked for what the machine does meanwhile, so it
   *  takes no focus, opens no pane and scrolls nothing. */
  isUnsaid: boolean;
  /** Say why a text the student asked for does not build. The machine keeps what it has. */
  showRefusal: (refusal: AssembleResultPayload, workspace: Workspace) => void;
  /** An assemble is on its way, whoever asked for it. Known at once. */
  isBuilding: () => boolean;
  /** Assemble for the terminal toolchain: same machine bookkeeping, but
   *  the precise verdict comes back directly and the editor's error
   *  markers stay untouched. */
  assembleForTool: (
    source: string,
    args?: string[],
    workspace?: ProgramFiles,
  ) => Promise<AssembleOutcome>;
  step: () => void;
  stepBack: () => void;
  canStepBack: boolean;
  /** The machine's own steps, more than the program's (recording.ts). */
  stepCount: number;
  savedStates: string[];
  /** Answers with the program the save is of, null when none is loaded. */
  saveState: (name: string) => AssembledProgram | null;
  /** Machine, console and step count go back to the save. When the machine
   *  holds another program, the save's own is assembled first, so lines,
   *  labels and breakpoints are its own too. False when there is no such save
   *  or something else took the machine meanwhile. */
  loadState: (name: string) => Promise<boolean>;
  deleteState: (name: string) => void;
  /** Resolves once the program has stopped, for whatever reason. Null when
   *  there is nothing to run: no program is loaded, or it is over. */
  run: () => Promise<string | null> | null;
  /** Step over, step out, run to cursor, or `lines` editor lines of gdb's n
   *  or s (stopping sooner at a breakpoint, an input wait or the end), at run
   *  speed. Resolves to the words for why it stopped (also `stopReason`), null
   *  when there is nothing to say; a stop that is the program's own bug lands
   *  in `error`. */
  runUntil: (target: StepTarget, lines?: number) => Promise<string | null>;
  /** The listener hears of each move of `activity` at once: of a run before the machine does. */
  onMove: (listener: ((by: Move) => void) | null) => void;
  /** Why the last step over, step out or run to cursor stopped, until the
   *  machine moves again. */
  stopReason: string | null;
  /** The texts after a `;` in each file of the last assemble. */
  semicolons: FileMarks[];
  /** What the last assemble noted in the console, for a screen reader. */
  assembleSaid: string | null;
  pause: () => void;
  reset: () => void;
  /** False where no stop is possible: no instruction at or after the line. */
  toggleBreakpoint: (line: number) => boolean;
  /** Drop every breakpoint, gutter and CPU alike (program switch). */
  clearAllBreakpoints: () => void;
  /** Move every breakpoint line through `remap` (null drops it). Lines count
   *  through all the files joined, so an edit that changes one file's length
   *  renumbers them; remapping keeps each on its own instruction. */
  remapBreakpoints: (remap: (line: number) => number | null) => void;
  /** Cached bytes for `[addr, addr + len)`. A miss returns an empty array
   *  and fetches in the background; the bytes arrive on a later render. */
  getMemory: (addr: number, len: number) => Uint8Array;
  /** Whether the range is mapped: true/false once known, null while
   *  the async verdict is in flight (render a pending placeholder). */
  getMemoryMapped: (addr: number, len: number) => boolean | null;
  /** The bytes of `[addr, addr + len)` read from the machine itself, for a
   *  reader that cannot wait a render for `getMemory`'s cache (the
   *  diagnostic bundle). Empty when no machine is loaded. */
  readMemory: (addr: number, len: number) => Promise<Uint8Array>;
  /** Queue stdin. `interactive` marks a line typed at a prompt, which the
   *  machine echoes as a read takes it so the console reads like a terminal.
   *  Redirects leave it off, since a redirect prints nothing, and so do the
   *  terminal's own keys, which the pane echoes itself. */
  pushStdin: (s: string, interactive?: boolean) => void;
  /** Everything pushed to stdin since the last assemble or reset (its last
   *  100 KiB): the machine drops input once a read consumes it, and a bug
   *  report needs what the program was given. */
  stdinGiven: () => string;
  /** The same piece by piece, to give it again. */
  inputParts: () => InputPart[];
  /** Go on with a run whose read has its input: whoever answers a waiting
   *  program asks for it. A step that reached a read waits for the next step
   *  instead, and input sent while a run is on needs no asking. */
  resumeAfterInput: () => void;
  /** Pause/resume the step-back snapshot ring (terminal sessions). */
  setSnapshotsPaused: (paused: boolean) => void;
  /** Wait out sleeps in real time: the four-hour refund caps (terminal
   *  sessions). A load or reset turns it off. */
  setRealTime: (on: boolean) => void;
  /** The terminal pane's columns and rows for TIOCGWINSZ, answered only
   *  while the step-back ring is paused; (0, 0) takes the size away, and
   *  a load or reset clears it. */
  setWindowSize: (cols: number, rows: number) => void;
  /** Signal end-of-input (ctrl-d): getchar sees EOF, scanf finishes. */
  closeStdin: () => void;
  uploadVfsFile: (path: string, data: Uint8Array) => void;
  /** Puts copies the page held on the machine, all in one message. A machine
   *  whose program has taken a step refuses them: the program may have written
   *  to the files since. */
  putFilesBack: (files: WrittenFile[]) => void;
  readVfsFile: (path: string) => Promise<Uint8Array>;
  deleteVfsFile: (path: string) => Promise<boolean>;
  resolveLabel: (name: string) => Promise<number | null>;
  /** Pre-assembly structural lint: advisory warnings with a line and a
   *  one-line remedy, then the frame check's findings. Empty on a wasm
   *  build that predates the export. */
  lint: (source: string) => Promise<LintWarning[]>;
  /** Standalone m4 pass for the terminal; null when the WASM predates it. */
  m4Expand: (source: string) => Promise<{ success: boolean; text?: string; error?: string; error_line?: number } | null>;
  /** Whether a source builds, as a program or as an `object` file, with the
   *  machine left as it is: a run goes on meanwhile. */
  tryBuild: (source: string, object: boolean) => Promise<AssembleResultPayload>;
  /** From here on: whether an assemble, a reset or a load has put another
   *  machine in place. Known at once, where the state is a render behind. */
  watchMachine: () => () => boolean;
  /** Address-based breakpoint setter, used by `gdb b <label>` once the
   *  label resolves. The line-based `toggleBreakpoint` stays the
   *  primary path for the gutter UI. */
  setBreakpointAddress: (addr: number) => Promise<void>;
  /** Leaves the stop when a gutter dot is on the same instruction. */
  clearBreakpointAddress: (addr: number) => Promise<void>;
  /** The run from its start, as the numbers lib/emulator/recording reads, with
   *  the input and files it has been given so far; of a run longer than 2,500
   *  steps, the stretch around the machine's step `around`. A word instead says
   *  why there is none. */
  record: (around?: number) => Promise<Uint32Array | Missed>;
  /** Put the machine at `step` of this run, forward or back, its own steps
   *  counted as `stepCount` does (recording.ts's `ranAt`). It ends a run that is
   *  on, and what the student does meanwhile waits for it (seek-turns.ts).
   *  Resolves to the step it stands at, short of `step` where the run ends or
   *  waits for input, or to a word for why it stayed where it was. Where it is
   *  a step that the student takes, input starts nothing at a read it comes to. */
  seek: (step: number, isStep?: boolean) => Promise<number | Missed>;
  /** The instruction that a dot on this line of the editor's stops at. */
  resolveBreakpointAddr: (line: number) => number | null;
  /** Where the terminal keeps `gdb b`'s breakpoints for this machine; the
   *  editor's assemble sets them again and loading a program clears them. */
  gdbLabels: RefObject<GdbLabels | null>;
  /** Rebuild a bookmark: assemble its source and args, queue its stdin, and
   *  step to `stepCount`. `applySeeds` puts its files on the machine first, as
   *  after every assemble. `success` is false when the source no longer
   *  assembles; `stepped` is how far it got before a halt, fault, or read. */
  restoreBookmark: (
    params: {
      source: string;
      args?: string;
      stdin?: string;
      stepCount: number;
    },
    applySeeds?: () => void,
  ) => Promise<{ success: boolean; stepped: number }>;
  clearConsole: () => void;
  /**
   * Most-recent snapshot's `(addr, len)` memory writes. Drives the
   * replay scrubber's memory-diff highlighting
   */
  dirtyAddrs: Array<[number, number]>;
  /**
   * Last N captured frames for the replay scrubber. Populated after
   * every step and run stop. Capacity 128.
   */
  replayFrames: ReplayFrame[];
  /**
   * Apply a captured frame's registers/PC/currentLine to React state
   * for visual scrubbing. Does not touch the underlying CPU; the next
   * forward `step` resumes from the live PC.
   */
  seekReplay: (frameIndex: number) => void;
}
