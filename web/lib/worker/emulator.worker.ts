/// <reference lib="webworker" />
/**
 * Worker entry: owns the wasm emulator. Each state change replies with a
 * fresh snapshot, and a long run also posts one about every 50ms so panels
 * keep refreshing while the page stays responsive.
 */

import init, { Emulator, memoryMap } from "@/lib/wasm/aarch64_emulator";
import { readFrameLayout, readFrames, type FrameExports } from "@/lib/emulator/frame-data";
import { readCallCard, type CallCardExports } from "@/lib/emulator/call-data";
import { putFilesBack, takeRefusedFiles, takeWrittenFiles } from "@/lib/emulator/file-data";
import { normalizeMemoryMap, type MemoryRegion } from "@/lib/emulator/memory-map";
import { keepRun, type RunRecorder } from "@/lib/emulator/run-recorder";
import { runChunked } from "@/lib/emulator/run-loop";
import { untilItComes } from "@/lib/until-it-comes";
import { isDeadInstance } from "@/lib/worker/dead-instance";
import {
  emptyStateSnapshot,
  type AssembleResultPayload,
  type ExternalCall,
  type Heartbeat,
  type Request,
  type Response,
  type SeekPayload,
  type StateSnapshot,
  type StepResultPayload,
} from "@/lib/worker/protocol";

// Every heartbeat is a postMessage, so they are paced: one per chunk would
// flood the main thread. Only the snapshot fan-out is paced; pause and epoch
// are read every chunk.
const HEARTBEAT_INTERVAL_MS = 50;

let emulator: Emulator | null = null;
let runs: RunRecorder | null = null;
let regions: MemoryRegion[] | null = null;
let frame = 0;
let pauseRequested = false;
// Bumped by every operation that replaces the machine (reset, assemble,
// loadState, stepBack, seek). A run loop that wakes into a different epoch is
// driving a machine that no longer exists and must stand down.
let runEpoch = 0;
let wasmReady: Promise<void> | null = null;

// Defer the WASM fetch + Emulator construction until the first
// state-mutating message. Keeps the initial page payload small: the
// worker boots with just the JS wrapper, and the ~200 KB compiled
// WASM blob only downloads when a student actually clicks `assemble`
// (or imports a program through any other path that mutates state).
function ensureWasm(): Promise<void> {
  if (wasmReady) return wasmReady;
  const p = untilItComes(fetchWasm)
    .then(() => {
      emulator = new Emulator();
      runs = keepRun(emulator, () => new Emulator());
    })
    .catch((e: unknown) => {
      // A transient fetch/compile failure must not brick the worker: a
      // cached rejected promise would fail every future assemble until a
      // page reload. Clear it so the next mutating message retries.
      wasmReady = null;
      throw e;
    });
  wasmReady = p;
  return p;
}

/** The file `init` fetches by itself. A fetch that got no answer is a TypeError; what does not compile is not. */
const WASM = new URL("../wasm/aarch64_emulator_bg.wasm", import.meta.url).href;
const fetchWasm = () =>
  init().catch((error: unknown) => {
    throw error instanceof TypeError ? Object.assign(error, { request: WASM }) : error;
  });

const ctx: DedicatedWorkerGlobalScope = self as unknown as DedicatedWorkerGlobalScope;

ctx.addEventListener("message", async (event: MessageEvent<Request>) => {
  const msg = event.data;
  try {
    switch (msg.kind) {
      case "init": {
        // The WASM fetch waits for the first state-mutating message.
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "assemble": {
        runEpoch++;
        await ensureWasm();
        const emu = require_emulator();
        // Taken now, as by all that replaces the machine: the assemble clears
        // the files a stopped run just wrote.
        const written = takeWrittenFiles(emu);
        const result =
          msg.args.length > 0
            ? (emu.assemble_and_load_with_args(msg.source, msg.args) as AssembleResultPayload)
            : (emu.assemble_and_load(msg.source) as AssembleResultPayload);
        bumpFrame();
        post({
          id: msg.id,
          kind: "ok",
          value: { result, snapshot: snapshot(written) },
        });
        return;
      }
      case "step": {
        await ensureWasm();
        const emu = require_emulator();
        const before = emu.steps_taken();
        const raw = emu.step() as Record<string, unknown>;
        bumpFrame();
        const stepResult: StepResultPayload = {
          pc: Number(raw.pc as bigint | number),
          halted: Boolean(raw.halted),
          error: (raw.error as string | undefined) ?? null,
          error_line: (raw.error_line as number | undefined) ?? null,
          outcome: (raw.outcome as string | undefined) ?? "advance",
          exitCode: raw.exit_code != null ? Number(raw.exit_code as bigint | number) : null,
          ...(emu.is_blocked() && emu.steps_taken() === before ? { stood: true } : {}),
        };
        post({
          id: msg.id,
          kind: "ok",
          value: { stepResult, snapshot: snapshot() },
        });
        return;
      }
      case "stepBack": {
        runEpoch++;
        await ensureWasm();
        const emu = require_emulator();
        const written = takeWrittenFiles(emu);
        const raw = emu.step_back() as Record<string, unknown>;
        bumpFrame();
        const stepResult: StepResultPayload = {
          pc: Number(raw.pc as bigint | number),
          halted: Boolean(raw.halted),
          error: (raw.error as string | undefined) ?? null,
          outcome: (raw.outcome as string | undefined) ?? "advance",
          exitCode: raw.exit_code != null ? Number(raw.exit_code as bigint | number) : null,
        };
        post({
          id: msg.id,
          kind: "ok",
          value: { stepResult, snapshot: snapshot(written) },
        });
        return;
      }
      case "runUntilBreak": {
        await ensureWasm();
        const emu = require_emulator();
        pauseRequested = false;
        const runResult = await runChunked(
          {
            runChunk: (steps) => {
              // wasm-bindgen hands back a plain record with bigint fields;
              // the protocol carries numbers.
              const until = msg.until;
              const raw = (
                until
                  ? emu.run_to(steps, until.depth ?? -1, until.pc ?? -1, until.range?.[0], until.range?.[1], until.into)
                  : emu.run_until_break(steps)
              ) as Record<string, unknown>;
              return {
                pc: Number(raw.pc as bigint | number),
                halted: Boolean(raw.halted),
                steps_executed: Number(raw.steps_executed as number),
                hit_breakpoint: Boolean(raw.hit_breakpoint),
                error: (raw.error as string | undefined) ?? null,
                error_line: (raw.error_line as number | undefined) ?? null,
                sleep_ms: (raw.sleep_ms as number | undefined) ?? null,
                reached: raw.reached === true,
                bad_return: raw.bad_return === true,
              };
            },
            isBlocked: () => emu.is_blocked(),
            isPauseRequested: () => pauseRequested,
            currentEpoch: () => runEpoch,
            onChunk: bumpFrame,
            onHeartbeat: postHeartbeat,
          },
          msg.maxSteps,
          { heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS, through: msg.until?.through },
        );
        post({
          id: msg.id,
          kind: "ok",
          value: { runResult, snapshot: snapshot() },
        });
        return;
      }
      case "record": {
        const numbers = (await runs?.record(msg.around)) ?? "none";
        post({ id: msg.id, kind: "ok", value: numbers }, typeof numbers === "string" ? [] : [numbers.buffer]);
        return;
      }
      case "seek": {
        runEpoch++;
        const written = emulator ? takeWrittenFiles(emulator) : [];
        const seekResult = (await runs?.seek(msg.step)) ?? "none";
        if (emulator) written.push(...takeWrittenFiles(emulator));
        const isLate = seekResult === "newer" || seekResult === "changed";
        if (typeof seekResult !== "string") bumpFrame();
        const value = isLate && written.length === 0 ? { seekResult } : { seekResult, snapshot: snapshot(written) };
        post<SeekPayload>({ id: msg.id, kind: "ok", value });
        return;
      }
      case "pause": {
        pauseRequested = true;
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "reset": {
        runEpoch++;
        await ensureWasm();
        const emu = require_emulator();
        const written = takeWrittenFiles(emu);
        emu.reset();
        bumpFrame();
        post({ id: msg.id, kind: "ok", value: snapshot(written) });
        return;
      }
      case "pushStdin": {
        await ensureWasm();
        const emu = require_emulator();
        // A line the student typed at a prompt is echoed by the machine at
        // consume time, so the transcript reads like a cooked-mode terminal.
        // A redirect never echoes, and neither does an older wasm build,
        // which falls back to the silent queue instead of crashing the
        // worker.
        const interactive = (emu as { push_stdin_interactive?: (s: string) => void })
          .push_stdin_interactive;
        if (msg.interactive && typeof interactive === "function") {
          interactive.call(emu, msg.text);
        } else {
          emu.push_stdin(msg.text);
        }
        bumpFrame();
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "lint": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect: an older local wasm build has no lint.
        const probe = (emu as { lint_source?: (s: string) => unknown }).lint_source;
        const warnings = typeof probe === "function" ? probe.call(emu, msg.source) : [];
        post({ id: msg.id, kind: "ok", value: warnings });
        return;
      }
      case "isRangeMapped": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect: an older local wasm build reports everything
        // mapped, so unmapped reads zero-fill.
        const probe = (emu as { is_range_mapped?: (a: number, l: number) => boolean })
          .is_range_mapped;
        const mapped = typeof probe === "function" ? probe.call(emu, msg.addr, msg.len) : true;
        post({ id: msg.id, kind: "ok", value: mapped });
        return;
      }
      case "clearAllBreakpoints": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect for an older local wasm build.
        const clear = (emu as { clear_all_breakpoints?: () => void }).clear_all_breakpoints;
        if (typeof clear === "function") clear.call(emu);
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "closeStdin": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect: an older local wasm build has no close_stdin,
        // so end-of-input quietly stays unavailable instead of crashing.
        const close = (emu as { close_stdin?: () => void }).close_stdin;
        if (typeof close === "function") close.call(emu);
        bumpFrame();
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "setSnapshotsPaused": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect: an older local wasm build keeps snapshotting.
        const set = (emu as { set_snapshots_paused?: (p: boolean) => void })
          .set_snapshots_paused;
        if (typeof set === "function") set.call(emu, msg.paused);
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "setRealTime": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect: an older local wasm build keeps today's refund caps.
        const set = (emu as { set_real_time?: (on: boolean) => void }).set_real_time;
        if (typeof set === "function") set.call(emu, msg.on);
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "setWindowSize": {
        await ensureWasm();
        const emu = require_emulator();
        // Feature-detect: an older local wasm build keeps answering ENOTTY.
        const set = (emu as { set_window_size?: (cols: number, rows: number) => void })
          .set_window_size;
        if (typeof set === "function") set.call(emu, msg.cols, msg.rows);
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "takeStdout": {
        await ensureWasm();
        const emu = require_emulator();
        post({ id: msg.id, kind: "ok", value: emu.take_stdout() });
        return;
      }
      case "takeStderr": {
        await ensureWasm();
        const emu = require_emulator();
        post({ id: msg.id, kind: "ok", value: emu.take_stderr() });
        return;
      }
      case "getMemory": {
        await ensureWasm();
        const emu = require_emulator();
        const bytes = emu.get_memory_range(msg.addr, msg.len) as Uint8Array;
        // Copy into a fresh buffer so we can transfer ownership without
        // disturbing the WASM memory.
        const copy = new Uint8Array(bytes);
        post({ id: msg.id, kind: "ok", value: copy }, [copy.buffer]);
        return;
      }
      case "getSnapshot": {
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "setBreakpoint": {
        await ensureWasm();
        const emu = require_emulator();
        emu.set_breakpoint(msg.addr);
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "clearBreakpoint": {
        await ensureWasm();
        const emu = require_emulator();
        emu.clear_breakpoint(msg.addr);
        post({ id: msg.id, kind: "ok", value: null });
        return;
      }
      case "saveState": {
        await ensureWasm();
        const emu = require_emulator();
        emu.save_state(msg.name);
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "loadState": {
        runEpoch++;
        await ensureWasm();
        const emu = require_emulator();
        const written = takeWrittenFiles(emu);
        const ok = emu.load_state(msg.name);
        bumpFrame();
        post({ id: msg.id, kind: "ok", value: { ok, snapshot: snapshot(written) } });
        return;
      }
      case "deleteState": {
        await ensureWasm();
        const emu = require_emulator();
        const ok = emu.delete_state(msg.name);
        post({ id: msg.id, kind: "ok", value: { ok, snapshot: snapshot() } });
        return;
      }
      case "listStates": {
        await ensureWasm();
        const emu = require_emulator();
        post({ id: msg.id, kind: "ok", value: emu.list_states() });
        return;
      }
      case "uploadVfsFile": {
        await ensureWasm();
        const emu = require_emulator();
        emu.upload_vfs_file(msg.path, msg.data);
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "putFilesBack": {
        await ensureWasm();
        putFilesBack(require_emulator(), msg.files);
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "listVfsFiles": {
        await ensureWasm();
        const emu = require_emulator();
        post({ id: msg.id, kind: "ok", value: emu.list_vfs_files() });
        return;
      }
      case "readVfsFile": {
        await ensureWasm();
        const emu = require_emulator();
        const bytes = emu.read_vfs_file(msg.path) as Uint8Array;
        // Copy and transfer the buffer like getMemory does so the
        // wasm-side allocation isn't pinned across postMessage.
        const copy = new Uint8Array(bytes);
        post({ id: msg.id, kind: "ok", value: copy }, [copy.buffer]);
        return;
      }
      case "deleteVfsFile": {
        await ensureWasm();
        const emu = require_emulator();
        const removed = emu.delete_vfs_file(msg.path);
        bumpFrame();
        post({ id: msg.id, kind: "ok", value: { removed, snapshot: snapshot() } });
        return;
      }
      case "m4Expand": {
        await ensureWasm();
        const emu = require_emulator();
        // Optional export: an older cached WASM answers null so the terminal
        // can explain instead of crashing the worker.
        const emulatorM4 = emu as unknown as { m4_expand?: (s: string) => unknown };
        const value = emulatorM4.m4_expand ? emulatorM4.m4_expand(msg.source) : null;
        post({ id: msg.id, kind: "ok", value });
        return;
      }
      case "tryBuild": {
        await ensureWasm();
        post({ id: msg.id, kind: "ok", value: require_emulator().try_build(msg.source, msg.object) });
        return;
      }
      case "resolveLabel": {
        await ensureWasm();
        const emu = require_emulator();
        const addr = emu.resolve_label(msg.name);
        // wasm-bindgen returns Option<u64> as bigint | undefined; flatten to
        // number | null for the JS protocol.
        const value = addr == null ? null : Number(addr);
        post({ id: msg.id, kind: "ok", value });
        return;
      }
      case "clearConsole": {
        await ensureWasm();
        const emu = require_emulator();
        emu.clear_console();
        post({ id: msg.id, kind: "ok", value: snapshot() });
        return;
      }
      case "codeBase": {
        await ensureWasm();
        const emu = require_emulator();
        post({ id: msg.id, kind: "ok", value: Number(emu.code_base()) });
        return;
      }
      case "lineMap": {
        await ensureWasm();
        const emu = require_emulator();
        // Flat `[addr, line, addr, line, ...]` editor-line map from the
        // most recent hosted assemble; empty for bare-metal programs.
        post({ id: msg.id, kind: "ok", value: Array.from(emu.get_line_map()) });
        return;
      }
      case "memoryMap": {
        await ensureWasm();
        post({ id: msg.id, kind: "ok", value: readMemoryMap() });
        return;
      }
      case "frameLayout": {
        await ensureWasm();
        post({ id: msg.id, kind: "ok", value: readFrameLayout(require_emulator() as unknown as FrameExports) });
        return;
      }
      default: {
        const _exhaustive: never = msg;
        post({
          id: (msg as Request).id,
          kind: "error",
          message: `unknown request kind: ${JSON.stringify(_exhaustive)}`,
        });
      }
    }
  } catch (e) {
    if (isDeadInstance(e)) {
      // Dropping them makes the next mutating message build a fresh machine
      // instead of wedging the playground until the student reloads the page.
      emulator = runs = null;
      wasmReady = null;
    }
    post({
      id: msg.id,
      kind: "error",
      message: e instanceof Error ? e.message : String(e),
    });
  }
});

function require_emulator(): Emulator {
  if (!emulator) {
    throw new Error("emulator not initialized; send `init` first");
  }
  return emulator;
}

function bumpFrame(): void {
  frame++;
}

/**
 * The emulator's address bands, read once since the layout never changes. An
 * older wasm build has no map, and the memory panel falls back to its own list.
 */
function readMemoryMap(): MemoryRegion[] {
  if (regions) return regions;
  const probe = memoryMap as (() => unknown) | undefined;
  regions = typeof probe === "function" ? normalizeMemoryMap(probe()) : [];
  return regions;
}

function snapshot(written = emulator ? takeWrittenFiles(emulator) : []): StateSnapshot {
  if (!emulator) {
    // WASM is instantiated lazily on the first mutating message, so `init`
    // and any pre-assemble snapshot run with no emulator.
    return emptyStateSnapshot(frame);
  }
  const refused = takeRefusedFiles(emulator);
  const regs = emulator.get_all_registers() as {
    gpr: string[];
    sp: string;
    pc: string;
    nzcv: number;
  };
  const changed = emulator.get_changed_registers() as Uint8Array;
  // Optional FP surface: present once the emulator crate ships it; the
  // worker keeps working against an older cached WASM by sending [].
  const emulatorFp = emulator as unknown as {
    get_fp_registers?: () => string[];
    get_changed_fp_registers?: () => Uint8Array;
    get_vector_registers?: () => string[];
  };
  const fpRegisters = emulatorFp.get_fp_registers?.() ?? [];
  const changedFp = emulatorFp.get_changed_fp_registers?.() ?? new Uint8Array(0);
  // The full 128-bit file, feature-detected the same way: [] on an older
  // cached WASM, which is what hides the v-view.
  const vectorRegisters = emulatorFp.get_vector_registers?.() ?? [];
  // Optional terminal-mode surface, feature-detected the same way.
  const emulatorTerm = emulator as unknown as { wants_terminal?: () => boolean };
  const wantsTerminal = emulatorTerm.wants_terminal?.() ?? false;
  // The external call the pc sits inside, read on every snapshot (the
  // wasm side only reads state). Optional export: an older cached WASM
  // reports null, which hides the feature.
  const externalCall = readExternalCall(emulator);
  // Drain stdout/stderr so React can append the delta as new bytes
  // arrive (versus polling the full buffer each frame).
  const stdoutDelta = emulator.take_stdout();
  const stderrDelta = emulator.take_stderr();
  // Optional display counters, feature-detected like every other surface:
  // absent on an older cached WASM, and the web then keeps its scrollback
  // append-only.
  const emulatorSeen = emulator as unknown as {
    stdout_seen?: () => number;
    stderr_seen?: () => number;
  };
  const stdoutSeen = emulatorSeen.stdout_seen?.();
  const stderrSeen = emulatorSeen.stderr_seen?.();
  // Drained like stdout; absent on an older cached WASM.
  const emulatorNotes = emulator as unknown as { take_clobber_notes?: () => Uint32Array };
  const clobberNotes = emulatorNotes.take_clobber_notes?.();
  // Worked out per snapshot (the chain walk grows with depth); absent on
  // an older cached WASM.
  const frames = readFrames(emulator as unknown as FrameExports);
  const callCard = readCallCard(emulator as unknown as CallCardExports);
  const exit = emulator.get_exit_code();
  return {
    frame,
    registers: regs.gpr,
    fpRegisters,
    vectorRegisters,
    sp: regs.sp,
    pc: regs.pc,
    nzcv: regs.nzcv,
    changedRegs: Array.from(changed),
    changedFpRegs: Array.from(changedFp),
    halted: emulator.is_halted(),
    blocked: emulator.is_blocked(),
    exitCode: exit == null ? null : Number(exit),
    canStepBack: emulator.can_step_back(),
    stdoutDelta,
    stderrDelta,
    ...(stdoutSeen != null ? { stdoutSeen } : {}),
    ...(stderrSeen != null ? { stderrSeen } : {}),
    ...(runs?.toCome ? { toCome: runs.toCome } : {}),
    ...(clobberNotes?.length ? { clobberNotes: Array.from(clobberNotes) } : {}),
    ...(frames ? { frames } : {}),
    ...(callCard ? { callCard } : {}),
    vfsFiles: emulator.list_vfs_files(),
    ...(written.length ? { writtenFiles: written } : {}),
    ...(refused.length ? { refusedFiles: refused } : {}),
    savedStates: emulator.list_states(),
    wantsTerminal,
    externalCall,
    // Drain the dirty addresses. They accumulate between snapshot
    // calls, so failing to drain would make them grow unbounded.
    dirtyAddrs: Array.from(emulator.take_dirty_addrs()).map(Number),
  };
}

/**
 * The current pc's external-call context, normalized from the wasm side's
 * snake_case payload (the StepResult convention) to the protocol's camelCase.
 */
function readExternalCall(emu: Emulator): ExternalCall | null {
  const probe = (emu as unknown as { hostCallContext?: () => unknown }).hostCallContext;
  if (typeof probe !== "function") return null;
  const raw = probe.call(emu) as
    | { name: string; call_site_pc: bigint | number; call_site_line?: number | null }
    | null
    | undefined;
  if (!raw) return null;
  return {
    name: raw.name,
    callSitePc: Number(raw.call_site_pc),
    callSiteLine: raw.call_site_line ?? null,
  };
}

function post<T>(response: Response<T>, transfer: Transferable[] = []): void {
  ctx.postMessage(response, transfer);
}

function postHeartbeat(): void {
  const heartbeat: Heartbeat = {
    id: -1,
    kind: "heartbeat",
    snapshot: snapshot(),
  };
  ctx.postMessage(heartbeat);
}
