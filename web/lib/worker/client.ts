"use client";

import type { EmulatorBackend } from "@/lib/emulator/backend";
import type { LintWarning } from "@/lib/emulator/emulator-state";
import type { WrittenFile } from "@/lib/emulator/file-data";
import type { FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type { MemoryRegion } from "@/lib/emulator/memory-map";
import type { Missed } from "@/lib/emulator/run-recorder";
import { untilItComes } from "@/lib/until-it-comes";
import type {
  AssembleResultPayload,
  Request,
  RunGoal,
  RunResultPayload,
  SeekPayload,
  StateSnapshot,
  StepResultPayload,
  WorkerMessage,
} from "@/lib/worker/protocol";

type SnapshotListener = (snap: StateSnapshot) => void;

/**
 * Promise-returning proxy over the emulator worker. Callers get back
 * an async surface mirroring the in-process EmulatorInstance, plus an
 * `onSnapshot` subscription that fires for every state change
 * (response snapshot or run-loop heartbeat).
 */
export class WorkerClient implements EmulatorBackend {
  private worker: Worker;
  private disposed = false;
  private nextId = 1;
  private pending = new Map<
    number,
    { msg: Request; resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();
  private listeners = new Set<SnapshotListener>();
  // The worker keeps its own run epoch in its thread (emulator.worker.ts),
  // out of synchronous reach; this one moves as each request that bumps it
  // is sent, so the page sees the machine replaced before the worker does.
  private runEpoch = 0;

  /** `again` makes another worker when this one's script does not come. */
  constructor(worker: Worker, again: () => Worker = () => worker) {
    this.worker = worker;
    let tries = 0;
    untilItComes(() => {
      if (tries++ && !this.disposed) this.worker = again();
      return this.start();
    }).catch((error: Error) => this.fail(error));
  }

  /** Resolves at the worker's first word. An error before it is a script that
   *  did not come when the event has no message, and the script's own when it has. */
  private start(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    const { worker } = this;
    return new Promise((speaks, fails) => {
      let spoke = false;
      worker.addEventListener("message", (e: MessageEvent<WorkerMessage>) => {
        spoke = true;
        speaks();
        this.hear(e.data);
      });
      worker.addEventListener("error", (e: ErrorEvent) => {
        const error = new Error(e.message || "worker error");
        if (spoke) this.fail(error);
        // A browser does not tell where a worker's script comes from, so the request is empty.
        else fails(e.message ? error : Object.assign(error, { request: "" }));
      });
      for (const { msg } of this.pending.values()) worker.postMessage(msg);
    });
  }

  private hear(msg: WorkerMessage): void {
    if (msg.kind === "heartbeat") {
      this.notify(msg.snapshot);
      return;
    }
    const slot = this.pending.get(msg.id);
    if (!slot) return;
    this.pending.delete(msg.id);
    if (msg.kind === "ok") {
      // If the value carries a snapshot, fire the listener too so the
      // caller can update React state without unwrapping every method.
      if (typeof msg.value === "object" && msg.value !== null && "snapshot" in (msg.value as object)) {
        const snap = (msg.value as { snapshot: StateSnapshot }).snapshot;
        this.notify(snap);
      } else if (looksLikeSnapshot(msg.value)) {
        this.notify(msg.value as StateSnapshot);
      }
      slot.resolve(msg.value);
    } else {
      slot.reject(new Error(msg.message));
    }
  }

  private fail(error: Error): void {
    for (const slot of this.pending.values()) slot.reject(error);
    this.pending.clear();
  }

  get epoch(): number {
    return this.runEpoch;
  }

  onSnapshot(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async init(): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "init" });
  }

  assemble(
    source: string,
    args: string[] = [],
  ): Promise<{ result: AssembleResultPayload; snapshot: StateSnapshot }> {
    this.runEpoch++;
    return this.send({ id: 0, kind: "assemble", source, args });
  }

  step(): Promise<{ stepResult: StepResultPayload; snapshot: StateSnapshot }> {
    return this.send({ id: 0, kind: "step" });
  }

  stepBack(): Promise<{ stepResult: StepResultPayload; snapshot: StateSnapshot }> {
    this.runEpoch++;
    return this.send({ id: 0, kind: "stepBack" });
  }

  runUntilBreak(
    maxSteps: number,
    until?: RunGoal,
  ): Promise<{ runResult: RunResultPayload; snapshot: StateSnapshot }> {
    return this.send({ id: 0, kind: "runUntilBreak", maxSteps, until });
  }

  record(around?: number): Promise<Uint32Array | Missed> {
    return this.send({ id: 0, kind: "record", around });
  }

  seek(step: number): Promise<SeekPayload> {
    this.runEpoch++;
    return this.send({ id: 0, kind: "seek", step });
  }

  pause(): Promise<void> {
    return this.send<null>({ id: 0, kind: "pause" }).then(() => undefined);
  }

  reset(): Promise<StateSnapshot> {
    this.runEpoch++;
    return this.send<StateSnapshot>({ id: 0, kind: "reset" });
  }

  pushStdin(text: string, interactive = false): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "pushStdin", text, interactive });
  }

  closeStdin(): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "closeStdin" });
  }

  setSnapshotsPaused(paused: boolean): Promise<void> {
    return this.send<void>({ id: 0, kind: "setSnapshotsPaused", paused });
  }

  setRealTime(on: boolean): Promise<void> {
    return this.send<void>({ id: 0, kind: "setRealTime", on });
  }

  setWindowSize(cols: number, rows: number): Promise<void> {
    return this.send<void>({ id: 0, kind: "setWindowSize", cols, rows });
  }

  clearAllBreakpoints(): Promise<void> {
    return this.send<void>({ id: 0, kind: "clearAllBreakpoints" });
  }

  isRangeMapped(addr: number, len: number): Promise<boolean> {
    return this.send<boolean>({ id: 0, kind: "isRangeMapped", addr, len });
  }

  lint(source: string): Promise<LintWarning[]> {
    return this.send<LintWarning[]>({
      id: 0,
      kind: "lint",
      source,
    });
  }

  takeStdout(): Promise<string> {
    return this.send<string>({ id: 0, kind: "takeStdout" });
  }

  takeStderr(): Promise<string> {
    return this.send<string>({ id: 0, kind: "takeStderr" });
  }

  getMemory(addr: number, len: number): Promise<Uint8Array> {
    return this.send<Uint8Array>({ id: 0, kind: "getMemory", addr, len });
  }

  getSnapshot(): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "getSnapshot" });
  }

  setBreakpoint(addr: number): Promise<void> {
    return this.send<null>({ id: 0, kind: "setBreakpoint", addr }).then(() => undefined);
  }

  clearBreakpoint(addr: number): Promise<void> {
    return this.send<null>({ id: 0, kind: "clearBreakpoint", addr }).then(() => undefined);
  }

  saveState(name: string): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "saveState", name });
  }

  loadState(name: string): Promise<{ ok: boolean; snapshot: StateSnapshot }> {
    this.runEpoch++;
    return this.send({ id: 0, kind: "loadState", name });
  }

  deleteState(name: string): Promise<{ ok: boolean; snapshot: StateSnapshot }> {
    return this.send({ id: 0, kind: "deleteState", name });
  }

  listStates(): Promise<string[]> {
    return this.send<string[]>({ id: 0, kind: "listStates" });
  }

  uploadVfsFile(path: string, data: Uint8Array): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "uploadVfsFile", path, data });
  }

  putFilesBack(files: WrittenFile[]): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "putFilesBack", files });
  }

  listVfsFiles(): Promise<string[]> {
    return this.send<string[]>({ id: 0, kind: "listVfsFiles" });
  }

  readVfsFile(path: string): Promise<Uint8Array> {
    return this.send<Uint8Array>({ id: 0, kind: "readVfsFile", path });
  }

  deleteVfsFile(path: string): Promise<{ removed: boolean; snapshot: StateSnapshot }> {
    return this.send({ id: 0, kind: "deleteVfsFile", path });
  }

  resolveLabel(name: string): Promise<number | null> {
    return this.send<number | null>({ id: 0, kind: "resolveLabel", name });
  }

  m4Expand(
    source: string,
  ): Promise<{ success: boolean; text?: string; error?: string; error_line?: number } | null> {
    return this.send({ id: 0, kind: "m4Expand", source });
  }

  tryBuild(source: string, object: boolean): Promise<AssembleResultPayload> {
    return this.send({ id: 0, kind: "tryBuild", source, object });
  }

  clearConsole(): Promise<StateSnapshot> {
    return this.send<StateSnapshot>({ id: 0, kind: "clearConsole" });
  }

  codeBase(): Promise<number> {
    return this.send<number>({ id: 0, kind: "codeBase" });
  }

  lineMap(): Promise<number[]> {
    return this.send<number[]>({ id: 0, kind: "lineMap" });
  }

  memoryMap(): Promise<MemoryRegion[]> {
    return this.send<MemoryRegion[]>({ id: 0, kind: "memoryMap" });
  }

  frameLayout(): Promise<FrameLayoutPayload | null> {
    return this.send<FrameLayoutPayload | null>({ id: 0, kind: "frameLayout" });
  }

  // Pending requests are dropped, not rejected: the hub fires many without
  // a catch, and its owner is gone, so a rejection would only surface as an
  // unhandled error.
  dispose(): void {
    this.runEpoch++;
    this.disposed = true;
    this.worker.terminate();
    this.pending.clear();
    this.listeners.clear();
  }

  private notify(snap: StateSnapshot): void {
    for (const listener of this.listeners) listener(snap);
  }

  private send<T>(request: Request): Promise<T> {
    const id = this.nextId++;
    const msg = { ...request, id };
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        msg,
        resolve: (v) => resolve(v as T),
        reject,
      });
      this.worker.postMessage(msg);
    });
  }
}

function looksLikeSnapshot(v: unknown): boolean {
  return (
    typeof v === "object" &&
    v !== null &&
    "frame" in (v as object) &&
    "registers" in (v as object) &&
    "halted" in (v as object)
  );
}

/**
 * Spawn the emulator worker. Returns `null` when `Worker` isn't
 * available; the caller should fall back to the in-process backend.
 */
export function spawnEmulatorWorker(): WorkerClient | null {
  if (typeof Worker === "undefined") return null;
  try {
    const newWorker = () => new Worker(new URL("./emulator.worker.ts", import.meta.url), { type: "module" });
    return new WorkerClient(newWorker(), newWorker);
  } catch {
    return null;
  }
}
