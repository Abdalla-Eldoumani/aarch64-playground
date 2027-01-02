"use client";

import {
  loadEmulator,
  loadMemoryMap,
  type EmulatorInstance,
} from "@/lib/emulator/emulator";
import type { LintWarning } from "@/lib/emulator/emulator-state";
import type { WrittenFile } from "@/lib/emulator/file-data";
import type { FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type { MemoryRegion } from "@/lib/emulator/memory-map";
import { runChunked } from "@/lib/emulator/run-loop";
import type { Missed, RunRecorder } from "@/lib/emulator/run-recorder";
import {
  emptyStateSnapshot,
  type AssembleResultPayload,
  type RunGoal,
  type RunResultPayload,
  type SeekPayload,
  type StateSnapshot,
  type StepResultPayload,
} from "@/lib/worker/protocol";
import { spawnEmulatorWorker } from "@/lib/worker/client";
import { safeGetItem } from "@/lib/playground/safe-storage";

/**
 * Async surface every emulator backend exposes. WorkerClient (lib/worker)
 * serves this from a separate thread; MainThreadBackend wraps the in-process
 * EmulatorInstance with Promise.resolve so useEmulator can treat both
 * paths identically.
 */
export interface EmulatorBackend {
  init(): Promise<StateSnapshot>;
  assemble(
    source: string,
    args: string[],
  ): Promise<{ result: AssembleResultPayload; snapshot: StateSnapshot }>;
  step(): Promise<{ stepResult: StepResultPayload; snapshot: StateSnapshot }>;
  stepBack(): Promise<{ stepResult: StepResultPayload; snapshot: StateSnapshot }>;
  /** With `until`, the run also stops where the goal says (step over, step
   *  out, run to cursor). */
  runUntilBreak(
    maxSteps: number,
    until?: RunGoal,
  ): Promise<{ runResult: RunResultPayload; snapshot: StateSnapshot }>;
  /** The run from its start as numbers lib/emulator/recording reads, made on
   *  a machine of its own with what the program has been given so far. In a run
   *  longer than the drawing, the stretch around the machine's step `around`. */
  record(around?: number): Promise<Uint32Array | Missed>;
  /** Put the machine at `step` of its run, as if it had been stepped there. */
  seek(step: number): Promise<SeekPayload>;
  pause(): Promise<void>;
  reset(): Promise<StateSnapshot>;
  /** Queue stdin. `interactive` is a line typed at a prompt: the machine
   *  echoes it into stdout as a read consumes it. A redirect leaves it off. */
  pushStdin(text: string, interactive?: boolean): Promise<StateSnapshot>;
  /** Signal end-of-input (ctrl-d / a fully-queued redirect). */
  closeStdin(): Promise<StateSnapshot>;
  /** Pause/resume the step-back snapshot ring (live terminal sessions,
   *  where stepping back has no meaning). */
  setSnapshotsPaused(paused: boolean): Promise<void>;
  /** Live terminal sessions wait out every sleep in real time, so the
   *  machine may give a paced program four hours of refunds. */
  setRealTime(on: boolean): Promise<void>;
  /** The terminal pane's columns and rows while it drives the program;
   *  (0, 0) takes the size away. */
  setWindowSize(cols: number, rows: number): Promise<void>;
  getMemory(addr: number, len: number): Promise<Uint8Array>;
  /** Whether every page in the range is mapped (watch fault display). */
  isRangeMapped(addr: number, len: number): Promise<boolean>;
  /** Pre-assembly structural lint warnings (advisory, line + remedy). */
  lint(source: string): Promise<LintWarning[]>;
  setBreakpoint(addr: number): Promise<void>;
  clearBreakpoint(addr: number): Promise<void>;
  /** Remove every breakpoint at once (program switch / re-assemble). */
  clearAllBreakpoints(): Promise<void>;
  saveState(name: string): Promise<StateSnapshot>;
  loadState(name: string): Promise<{ ok: boolean; snapshot: StateSnapshot }>;
  deleteState(name: string): Promise<{ ok: boolean; snapshot: StateSnapshot }>;
  uploadVfsFile(path: string, data: Uint8Array): Promise<StateSnapshot>;
  putFilesBack(files: WrittenFile[]): Promise<StateSnapshot>;
  readVfsFile(path: string): Promise<Uint8Array>;
  deleteVfsFile(path: string): Promise<{ removed: boolean; snapshot: StateSnapshot }>;
  resolveLabel(name: string): Promise<number | null>;
  /** Standalone m4 pass; null when the WASM predates the export. */
  m4Expand(source: string): Promise<{ success: boolean; text?: string; error?: string; error_line?: number } | null>;
  /** Whether a source builds, as a program or as an `object` file, with the
   *  machine left as it is. */
  tryBuild(source: string, object: boolean): Promise<AssembleResultPayload>;
  clearConsole(): Promise<StateSnapshot>;
  codeBase(): Promise<number>;
  /** Flat `[addr, line, addr, line, ...]` editor-line map from the most
   *  recent assemble; empty for the bare-metal path. */
  lineMap(): Promise<number[]>;
  /** The emulator's address bands, read once from the wasm module; empty
   *  on a build that predates the export. */
  memoryMap(): Promise<MemoryRegion[]>;
  /** The last assemble's frame layout (lib/emulator/frame-data); null on
   *  a wasm build that predates it. */
  frameLayout(): Promise<FrameLayoutPayload | null>;
  /** Moved by every operation that cancels a run in flight (assemble,
   *  stepBack, reset, loadState, seek, dispose): a drive that saw it move is
   *  driving a machine that no longer exists. */
  readonly epoch: number;
  /** Subscribe to state-snapshot events: every response and every heartbeat. */
  onSnapshot(listener: (snap: StateSnapshot) => void): () => void;
  /** Release the machine when its owner unmounts. */
  dispose(): void;
}

/**
 * MainThreadBackend wraps EmulatorInstance to expose the same async
 * surface as WorkerClient. State snapshots are constructed on the
 * main thread after each call. Used as a fallback when Worker is
 * unavailable (SSR, sandboxed iframes) and for tests.
 */
class MainThreadBackend implements EmulatorBackend {
  private emu: EmulatorInstance | null = null;
  private runs: RunRecorder | null = null;
  private loading: Promise<StateSnapshot> | null = null;
  private regions: MemoryRegion[] | null = null;
  private frame = 0;
  // Bumped by every machine-replacing operation; a run loop that wakes
  // into a different epoch stands down (see runUntilBreak).
  private runEpoch = 0;
  private pauseRequested = false;
  private listeners = new Set<(snap: StateSnapshot) => void>();

  get epoch(): number {
    return this.runEpoch;
  }

  init(): Promise<StateSnapshot> {
    return (this.loading = this.load());
  }

  private async load(): Promise<StateSnapshot> {
    // In a chunk of its own, which a page with a worker never asks for.
    const [emu, { keepRun }] = await Promise.all([loadEmulator(), import("@/lib/emulator/run-recorder")]);
    this.emu = emu;
    this.runs = keepRun(emu.machine, async () => (await loadEmulator()).machine);
    return this.snapshot();
  }

  async assemble(
    source: string,
    args: string[],
  ): Promise<{ result: AssembleResultPayload; snapshot: StateSnapshot }> {
    this.runEpoch++;
    const emu = this.requireEmu();
    // Taken now, as by all that replaces the machine: the assemble clears the
    // files a stopped run just wrote.
    const written = emu.takeWrittenFiles();
    const result = args.length > 0
      ? emu.assembleAndLoadWithArgs(source, args)
      : emu.assembleAndLoad(source);
    this.frame++;
    return this.notifyAndReturn({ result, snapshot: this.snapshot(written) });
  }

  async step(): Promise<{ stepResult: StepResultPayload; snapshot: StateSnapshot }> {
    const emu = this.requireEmu();
    const before = emu.machine.steps_taken();
    const raw = emu.step();
    const stepResult: StepResultPayload = {
      pc: raw.pc,
      halted: raw.halted,
      error: raw.error,
      error_line: raw.error_line,
      outcome: raw.outcome ?? "advance",
      exitCode: raw.exitCode,
      ...(emu.isBlocked() && emu.machine.steps_taken() === before ? { stood: true } : {}),
    };
    this.frame++;
    return this.notifyAndReturn({ stepResult, snapshot: this.snapshot() });
  }

  async stepBack(): Promise<{ stepResult: StepResultPayload; snapshot: StateSnapshot }> {
    this.runEpoch++;
    const emu = this.requireEmu();
    const written = emu.takeWrittenFiles();
    const raw = emu.stepBack();
    const stepResult: StepResultPayload = {
      pc: raw.pc,
      halted: raw.halted,
      error: raw.error,
      error_line: raw.error_line,
      outcome: raw.outcome ?? "advance",
      exitCode: raw.exitCode,
    };
    this.frame++;
    return this.notifyAndReturn({ stepResult, snapshot: this.snapshot(written) });
  }

  async runUntilBreak(
    maxSteps: number,
    until?: RunGoal,
  ): Promise<{ runResult: RunResultPayload; snapshot: StateSnapshot }> {
    const emu = this.requireEmu();
    this.pauseRequested = false;
    const runResult = await runChunked(
      {
        // The typed wrapper already coerced the wasm record.
        runChunk: (steps) => emu.runUntilBreak(steps, until),
        isBlocked: () => emu.isBlocked(),
        isPauseRequested: () => this.pauseRequested,
        currentEpoch: () => this.runEpoch,
        onChunk: () => {
          this.frame++;
        },
        // In process, a heartbeat is a direct listener call rather than a
        // postMessage, so it rides every chunk instead of a pace.
        onHeartbeat: () => this.notify(this.snapshot()),
      },
      maxSteps,
      // Except on a way past sleeps: updates that come as fast as the page
      // draws them keep React from ever drawing the page a link leads to.
      until?.through ? { through: true, heartbeatIntervalMs: 250 } : undefined,
    );
    // Through notifyAndReturn like every other operation here: the hub
    // reads run state from snapshot events, and on the worker path the
    // client already fans the response snapshot out the same way.
    return this.notifyAndReturn({ runResult, snapshot: this.snapshot() });
  }

  async record(around?: number): Promise<Uint32Array | Missed> {
    return this.runs?.record(around) ?? "none";
  }

  async seek(step: number): Promise<SeekPayload> {
    this.runEpoch++;
    const written = this.emu?.takeWrittenFiles() ?? [];
    const seekResult = (await this.runs?.seek(step)) ?? "none";
    written.push(...(this.emu?.takeWrittenFiles() ?? []));
    if (typeof seekResult !== "string") this.frame++;
    // The page has a later act's machine then, and that act's answer shows it.
    else if ((seekResult === "newer" || seekResult === "changed") && written.length === 0) return { seekResult };
    return this.notifyAndReturn({ seekResult, snapshot: this.snapshot(written) } as SeekPayload);
  }

  async pause(): Promise<void> {
    // Observed by runUntilBreak at its between-chunk yield, mirroring the
    // worker's flag.
    this.pauseRequested = true;
  }

  async reset(): Promise<StateSnapshot> {
    this.runEpoch++;
    const emu = this.requireEmu();
    const written = emu.takeWrittenFiles();
    emu.reset();
    this.frame++;
    return this.notifyAndReturn(this.snapshot(written));
  }

  async pushStdin(text: string, interactive = false): Promise<StateSnapshot> {
    this.requireEmu().pushStdin(text, interactive);
    this.frame++;
    return this.notifyAndReturn(this.snapshot());
  }

  async closeStdin(): Promise<StateSnapshot> {
    this.requireEmu().closeStdin();
    this.frame++;
    return this.notifyAndReturn(this.snapshot());
  }

  async setSnapshotsPaused(paused: boolean): Promise<void> {
    this.requireEmu().setSnapshotsPaused(paused);
  }

  async setRealTime(on: boolean): Promise<void> {
    this.requireEmu().setRealTime(on);
  }

  async setWindowSize(cols: number, rows: number): Promise<void> {
    this.requireEmu().setWindowSize(cols, rows);
  }

  async getMemory(addr: number, len: number): Promise<Uint8Array> {
    return this.requireEmu().getMemoryRange(addr, len);
  }

  async setBreakpoint(addr: number): Promise<void> {
    this.requireEmu().setBreakpoint(addr);
  }

  async clearBreakpoint(addr: number): Promise<void> {
    this.requireEmu().clearBreakpoint(addr);
  }

  async clearAllBreakpoints(): Promise<void> {
    this.requireEmu().clearAllBreakpoints();
  }

  async isRangeMapped(addr: number, len: number): Promise<boolean> {
    return this.requireEmu().isRangeMapped(addr, len);
  }

  async lint(source: string): Promise<LintWarning[]> {
    return this.requireEmu().lintSource(source);
  }

  async saveState(name: string): Promise<StateSnapshot> {
    this.requireEmu().saveState(name);
    return this.notifyAndReturn(this.snapshot());
  }

  async loadState(name: string): Promise<{ ok: boolean; snapshot: StateSnapshot }> {
    this.runEpoch++;
    const emu = this.requireEmu();
    const written = emu.takeWrittenFiles();
    const ok = emu.loadState(name);
    if (ok) this.frame++;
    return this.notifyAndReturn({ ok, snapshot: this.snapshot(written) });
  }

  async deleteState(name: string): Promise<{ ok: boolean; snapshot: StateSnapshot }> {
    const ok = Boolean(this.requireEmu().deleteState(name));
    return this.notifyAndReturn({ ok, snapshot: this.snapshot() });
  }

  async uploadVfsFile(path: string, data: Uint8Array): Promise<StateSnapshot> {
    this.requireEmu().uploadVfsFile(path, data);
    return this.notifyAndReturn(this.snapshot());
  }

  async putFilesBack(files: WrittenFile[]): Promise<StateSnapshot> {
    // The page can have read its files before the emulator is here.
    if (!this.emu) await this.loading;
    this.requireEmu().putFilesBack(files);
    return this.notifyAndReturn(this.snapshot());
  }

  async readVfsFile(path: string): Promise<Uint8Array> {
    const bytes = this.requireEmu().readVfsFile(path);
    return bytes;
  }

  async deleteVfsFile(path: string): Promise<{ removed: boolean; snapshot: StateSnapshot }> {
    const removed = this.requireEmu().deleteVfsFile(path);
    if (removed) this.frame++;
    return this.notifyAndReturn({ removed, snapshot: this.snapshot() });
  }

  async resolveLabel(name: string): Promise<number | null> {
    return this.requireEmu().resolveLabel(name);
  }

  async m4Expand(source: string) {
    return this.requireEmu().m4Expand(source);
  }

  async tryBuild(source: string, object: boolean): Promise<AssembleResultPayload> {
    return this.requireEmu().tryBuild(source, object);
  }

  async clearConsole(): Promise<StateSnapshot> {
    this.requireEmu().clearConsole();
    return this.notifyAndReturn(this.snapshot());
  }

  async codeBase(): Promise<number> {
    return this.requireEmu().codeBase();
  }

  async lineMap(): Promise<number[]> {
    return this.requireEmu().getLineMap();
  }

  async memoryMap(): Promise<MemoryRegion[]> {
    // Read once and kept: the bands are fixed for the life of the module.
    if (!this.regions) this.regions = await loadMemoryMap();
    return this.regions;
  }

  async frameLayout(): Promise<FrameLayoutPayload | null> {
    return this.requireEmu().frameLayout();
  }

  onSnapshot(listener: (snap: StateSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Stands the run down only: the glue's finalizer frees the machine, and a late call must not hit a freed one.
  dispose(): void {
    this.runEpoch++;
  }

  private requireEmu(): EmulatorInstance {
    if (!this.emu) {
      throw new Error("emulator not initialized; call init() first");
    }
    return this.emu;
  }

  private snapshot(written = this.emu?.takeWrittenFiles() ?? []): StateSnapshot {
    if (!this.emu) {
      return emptyStateSnapshot(this.frame);
    }
    const refused = this.emu.takeRefusedFiles();
    const regs = this.emu.getAllRegisters();
    // Feature-detected display counters: null on an older wasm build, and
    // the key then stays off the snapshot so the hub skips the unprint.
    const stdoutSeen = this.emu.stdoutSeen();
    const stderrSeen = this.emu.stderrSeen();
    const clobberNotes = this.emu.takeClobberNotes();
    const frames = this.emu.frames();
    const callCard = this.emu.callCard();
    return {
      frame: this.frame,
      registers: regs.gpr,
      fpRegisters: this.emu.getFpRegisters(),
      vectorRegisters: this.emu.getVectorRegisters(),
      sp: regs.sp,
      pc: regs.pc,
      nzcv: regs.nzcv,
      changedRegs: Array.from(this.emu.getChangedRegisters()),
      changedFpRegs: Array.from(this.emu.getChangedFpRegisters()),
      halted: this.emu.isHalted(),
      blocked: this.emu.isBlocked(),
      exitCode: this.emu.getExitCode(),
      canStepBack: this.emu.canStepBack(),
      stdoutDelta: this.emu.takeStdout(),
      stderrDelta: this.emu.takeStderr(),
      ...(stdoutSeen != null ? { stdoutSeen } : {}),
      ...(stderrSeen != null ? { stderrSeen } : {}),
      ...(this.runs?.toCome ? { toCome: this.runs.toCome } : {}),
      ...(clobberNotes.length ? { clobberNotes } : {}),
      ...(frames ? { frames } : {}),
      ...(callCard ? { callCard } : {}),
      vfsFiles: this.emu.listVfsFiles(),
      ...(written.length ? { writtenFiles: written } : {}),
      ...(refused.length ? { refusedFiles: refused } : {}),
      savedStates: this.emu.listStates(),
      wantsTerminal: this.emu.wantsTerminal(),
      externalCall: this.emu.hostCallContext(),
      dirtyAddrs: this.emu.takeDirtyAddrs(),
    };
  }

  private notify(snap: StateSnapshot): void {
    for (const listener of this.listeners) listener(snap);
  }

  private notifyAndReturn<T>(payload: T): T {
    if (typeof payload === "object" && payload !== null) {
      const obj = payload as { snapshot?: StateSnapshot };
      if (obj.snapshot) this.notify(obj.snapshot);
      else if (looksLikeSnapshot(payload)) this.notify(payload as unknown as StateSnapshot);
    }
    return payload;
  }
}

function looksLikeSnapshot(v: unknown): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    "frame" in (v as object) &&
    "registers" in (v as object)
  );
}

/**
 * The worker when one can start, else the main thread. Setting the
 * `aarch64-playground:backend` storage key to "main" forces the main thread.
 */
export function pickBackend(): EmulatorBackend {
  const force = safeGetItem("aarch64-playground:backend");
  if (force === "main") {
    return new MainThreadBackend();
  }
  const worker = spawnEmulatorWorker();
  if (worker) return worker;
  return new MainThreadBackend();
}
