import { useLayoutEffect } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, act, waitFor, cleanup } from "@testing-library/react";
import type { EmulatorBackend } from "@/lib/emulator/backend";
import type { FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type { MemoryRegion } from "@/lib/emulator/memory-map";
import { combineSources } from "@/lib/playground/file-map";
import { MAX_STDIN_BYTES } from "@/lib/playground/upload-guard";
import type {
  AssembleResultPayload,
  RunGoal,
  RunResultPayload,
  StateSnapshot,
  StepResultPayload,
} from "@/lib/worker/protocol";

// The hoisted backend mock reads this lazily inside `pickBackend`, so each
// test installs its own backend before rendering the hook.
const h = vi.hoisted(() => ({ backend: undefined as unknown }));

vi.mock("@/lib/emulator/backend", () => ({
  pickBackend: () => h.backend,
}));

// detectHostedMode normally awaits the WASM module, which is browser-only
// and excluded from the test build. Stub it so the hook never reaches wasm.
vi.mock("@/lib/emulator/emulator", () => ({
  detectHostedMode: () => Promise.resolve(true),
}));

import type { KeptFiles } from "@/lib/emulator/emulator-state";
import {
  CONSOLE_TRIM_MARKER,
  MAX_CONSOLE_CHARS,
  appendBounded,
  indexedInstructionText,
  stripSourceLines,
  useEmulator,
} from "@/lib/emulator/use-emulator";

describe("appendBounded", () => {
  it("passes output through untouched under the cap", () => {
    expect(appendBounded("hello ", "world")).toBe("hello world");
  });

  it("keeps the newest output and marks the trim visibly", () => {
    const prev = "x".repeat(MAX_CONSOLE_CHARS);
    const next = appendBounded(prev, "TAIL");
    expect(next.startsWith(CONSOLE_TRIM_MARKER)).toBe(true);
    expect(next.endsWith("TAIL")).toBe(true);
    expect(next.length).toBe(MAX_CONSOLE_CHARS + CONSOLE_TRIM_MARKER.length);
  });
});

const CODE_BASE = 0x400000;
const ENTRY_PC_HEX = "0x0000000000400000";

function toHex(n: number): string {
  return "0x" + n.toString(16).padStart(16, "0");
}

// A hosted m4 + data program whose `main` prologue (the first real
// instruction) is editor line 9. The legacy line-count fallback counts the
// `define` line as instruction index 0 and so puts the marker on line 1; only
// the authoritative address->line map lands it on the prologue.
const HOSTED_SOURCE = [
  "define(a, x19)",
  "",
  "        .data",
  'msg:    .string "hi"',
  "",
  "        .text",
  "        .global main",
  "main:",
  "        stp     x29, x30, [sp, -16]!",
  "        mov     x29, sp",
  "        mov     x0, 0",
  "        ldp     x29, x30, [sp], 16",
  "        ret",
].join("\n");

const PROLOGUE_LINE = 9;

// A bare-metal program with no m4/data/label lines, so the linker emits an
// empty line map and the hook falls back to index-based line counting.
const BARE_SOURCE = ["mov x0, 1", "mov x1, 2", "ret"].join("\n");

// addr -> editor line for the five .text instructions, skipping the
// define/data/label lines just as the linker's line map does.
const FLAT_LINE_MAP = [
  CODE_BASE, 9,
  CODE_BASE + 4, 10,
  CODE_BASE + 8, 11,
  CODE_BASE + 12, 12,
  CODE_BASE + 16, 13,
];

function snap(overrides: Partial<StateSnapshot> = {}): StateSnapshot {
  return {
    frame: 0,
    registers: Array(31).fill("0x0000000000000000"),
    sp: "0x0000000080000000",
    pc: ENTRY_PC_HEX,
    nzcv: 0,
    changedRegs: [],
    fpRegisters: [],
    vectorRegisters: [],
    changedFpRegs: [],
    halted: false,
    blocked: false,
    exitCode: null,
    canStepBack: false,
    stdoutDelta: "",
    stderrDelta: "",
    vfsFiles: [],
    savedStates: [],
    wantsTerminal: false,
    dirtyAddrs: [],
    ...overrides,
  };
}

// A trampoline word: a real in-call pc, deliberately absent from the line
// map, because the two words a hosted call runs through are not instructions
// the student wrote.
const TRAMPOLINE_PC = CODE_BASE + 0x40;

// Two bands with a gap between them, in the shape the wasm export delivers.
const REGIONS: MemoryRegion[] = [
  { name: ".data", start: 0x00600000, end: 0x00700000 },
  { name: "stack", start: 0x7f800000, end: 0x80000000 },
];

interface BackendConfig {
  instructionCount: number;
  lineMapFlat: number[];
  memoryRegions: MemoryRegion[];
  assembleSuccess: boolean;
  assembleError?: string;
  assembleErrorLine?: number;
  assembleThrows: boolean;
  /** The lines an assemble finds a text after a `;` on. */
  semicolons?: number[];
  /** What a failed assemble leaves in the machine. The bare-metal assembler
   *  clears the machine only on success, so a failure can keep the old one. */
  failedAssembleSnapshot: Partial<StateSnapshot>;
  stepResult: StepResultPayload;
  stepThrows: boolean;
  stepBackThrows: boolean;
  runResult: RunResultPayload;
  /** What the machine looks like where a run stops (blocked on a read, say). */
  runSnapshot: Partial<StateSnapshot>;
  runThrows: boolean;
  runDeferred: boolean;
  resolveLabelValue: number | null;
  readVfsBytes: Uint8Array;
  deleteVfsRemoved: boolean;
  loadStateOk: boolean;
  deleteStateOk: boolean;
  memBytes: Uint8Array;
  frameLayout: FrameLayoutPayload | null;
}

// Records every backend interaction so a test can assert the hook forwards
// the right argument without reaching into private state.
interface BackendCalls {
  assemble: Array<[string, string[]]>;
  step: number;
  stepBack: number;
  run: number[];
  /** The goal beside each run, in the same order. */
  until: Array<RunGoal | undefined>;
  reset: number;
  pause: number;
  clearConsole: number;
  setBreakpoint: number[];
  clearBreakpoint: number[];
  pushStdin: string[];
  /** The echo flag beside each pushStdin, in the same order. */
  pushStdinInteractive: Array<boolean | undefined>;
  saveState: string[];
  loadState: string[];
  deleteState: string[];
  uploadVfsFile: Array<[string, Uint8Array]>;
  putFilesBack: Array<Array<[string, Uint8Array]>>;
  readVfsFile: string[];
  deleteVfsFile: string[];
  resolveLabel: string[];
  getMemory: Array<[number, number]>;
  setWindowSize: Array<[number, number]>;
}

// Like MainThreadBackend and WorkerClient, the fake fires each snapshot at the
// listener BEFORE the call's promise resolves, so the hook has applied it by
// the time the step and run callbacks read it.
/** The full playground's half of the files, which hears nothing but what a test asks. */
const keptFiles = (some: Partial<KeptFiles>): KeptFiles => ({
  wrote: () => {},
  refused: () => {},
  older: () => {},
  cleared: () => {},
  ended: () => {},
  ready: async () => {},
  ...some,
});

function makeBackend(config: Partial<BackendConfig> = {}) {
  const cfg: BackendConfig = {
    instructionCount: 5,
    lineMapFlat: FLAT_LINE_MAP,
    memoryRegions: REGIONS,
    assembleSuccess: true,
    assembleThrows: false,
    failedAssembleSnapshot: {},
    stepResult: { pc: CODE_BASE, halted: false, error: null, outcome: "advance", exitCode: null },
    stepThrows: false,
    stepBackThrows: false,
    runResult: { pc: CODE_BASE, halted: false, steps_executed: 5, hit_breakpoint: false, error: null },
    runSnapshot: {},
    runThrows: false,
    runDeferred: false,
    resolveLabelValue: CODE_BASE,
    readVfsBytes: new Uint8Array([1, 2, 3]),
    deleteVfsRemoved: true,
    loadStateOk: true,
    deleteStateOk: true,
    memBytes: new Uint8Array(4),
    frameLayout: null,
    ...config,
  };

  let listener: ((s: StateSnapshot) => void) | null = null;
  let frame = 0;
  let runResolve: (() => void) | null = null;
  // Moved by every call that replaces the machine, as the real backends' is.
  let epoch = 0;

  const calls: BackendCalls = {
    assemble: [],
    step: 0,
    stepBack: 0,
    run: [],
    until: [],
    reset: 0,
    pause: 0,
    clearConsole: 0,
    setBreakpoint: [],
    clearBreakpoint: [],
    pushStdin: [],
    pushStdinInteractive: [],
    saveState: [],
    loadState: [],
    deleteState: [],
    uploadVfsFile: [],
    putFilesBack: [],
    readVfsFile: [],
    deleteVfsFile: [],
    resolveLabel: [],
    getMemory: [],
    setWindowSize: [],
  };

  function fire(overrides: Partial<StateSnapshot> = {}): StateSnapshot {
    const s = snap({ frame: ++frame, ...overrides });
    listener?.(s);
    return s;
  }

  const backend: EmulatorBackend = {
    get epoch() {
      return epoch;
    },
    onSnapshot(l) {
      listener = l;
      return () => {
        listener = null;
      };
    },
    init() {
      return Promise.resolve(snap({ frame: 0 }));
    },
    codeBase() {
      return Promise.resolve(CODE_BASE);
    },
    lineMap() {
      return Promise.resolve(cfg.lineMapFlat);
    },
    memoryMap() {
      return Promise.resolve(cfg.memoryRegions);
    },
    frameLayout() {
      return Promise.resolve(cfg.frameLayout);
    },
    getMemory(addr, len) {
      calls.getMemory.push([addr, len]);
      return Promise.resolve(cfg.memBytes);
    },
    assemble(source, args) {
      epoch++;
      calls.assemble.push([source, args]);
      if (cfg.assembleThrows) return Promise.reject(new Error("boom"));
      const result: AssembleResultPayload = cfg.assembleSuccess
        ? { success: true, instruction_count: cfg.instructionCount, semicolons: cfg.semicolons }
        : {
            success: false,
            error: cfg.assembleError,
            error_line: cfg.assembleErrorLine,
            instruction_count: 0,
            semicolons: cfg.semicolons,
          };
      const s = fire(cfg.assembleSuccess ? {} : cfg.failedAssembleSnapshot);
      return Promise.resolve({ result, snapshot: s });
    },
    step() {
      calls.step++;
      if (cfg.stepThrows) return Promise.reject(new Error("step boom"));
      // A real step keeps a frame to go back to.
      const s = fire({ canStepBack: true });
      return Promise.resolve({ stepResult: cfg.stepResult, snapshot: s });
    },
    // use-emulator.seek.test.ts has these two, on a real machine.
    record: async () => "none",
    seek: async () => ({ seekResult: "none" }),
    stepBack() {
      epoch++;
      calls.stepBack++;
      if (cfg.stepBackThrows) return Promise.reject(new Error("stepback boom"));
      const s = fire({ canStepBack: true });
      const stepResult: StepResultPayload = {
        pc: CODE_BASE,
        halted: false,
        error: null,
        outcome: "advance",
        exitCode: null,
      };
      return Promise.resolve({ stepResult, snapshot: s });
    },
    runUntilBreak(maxSteps, until) {
      calls.run.push(maxSteps);
      calls.until.push(until);
      if (cfg.runThrows) return Promise.reject(new Error("run boom"));
      if (cfg.runDeferred) {
        return new Promise((resolve) => {
          runResolve = () => {
            const s = fire(cfg.runSnapshot);
            resolve({ runResult: cfg.runResult, snapshot: s });
          };
        });
      }
      const s = fire(cfg.runSnapshot);
      return Promise.resolve({ runResult: cfg.runResult, snapshot: s });
    },
    pause() {
      calls.pause++;
      return Promise.resolve();
    },
    reset() {
      epoch++;
      calls.reset++;
      return Promise.resolve(fire());
    },
    pushStdin(text, interactive) {
      calls.pushStdin.push(text);
      calls.pushStdinInteractive.push(interactive);
      return Promise.resolve(fire());
    },
    closeStdin() {
      return Promise.resolve(fire());
    },
    setSnapshotsPaused() {
      return Promise.resolve();
    },
    setRealTime() {
      return Promise.resolve();
    },
    setWindowSize(cols, rows) {
      calls.setWindowSize.push([cols, rows]);
      return Promise.resolve();
    },
    clearAllBreakpoints() {
      return Promise.resolve();
    },
    isRangeMapped() {
      return Promise.resolve(true);
    },
    lint() {
      return Promise.resolve([]);
    },
    setBreakpoint(addr) {
      calls.setBreakpoint.push(addr);
      return Promise.resolve();
    },
    clearBreakpoint(addr) {
      calls.clearBreakpoint.push(addr);
      return Promise.resolve();
    },
    saveState(name) {
      calls.saveState.push(name);
      return Promise.resolve(fire({ savedStates: [name] }));
    },
    loadState(name) {
      epoch++;
      calls.loadState.push(name);
      return Promise.resolve({ ok: cfg.loadStateOk, snapshot: fire() });
    },
    deleteState(name) {
      calls.deleteState.push(name);
      return Promise.resolve({ ok: cfg.deleteStateOk, snapshot: fire() });
    },
    uploadVfsFile(path, data) {
      calls.uploadVfsFile.push([path, data]);
      return Promise.resolve(fire({ vfsFiles: [path] }));
    },
    putFilesBack(files) {
      calls.putFilesBack.push(files);
      return Promise.resolve(fire({ vfsFiles: files.map(([name]) => name) }));
    },
    readVfsFile(path) {
      calls.readVfsFile.push(path);
      return Promise.resolve(cfg.readVfsBytes);
    },
    deleteVfsFile(path) {
      calls.deleteVfsFile.push(path);
      return Promise.resolve({ removed: cfg.deleteVfsRemoved, snapshot: fire() });
    },
    resolveLabel(name) {
      calls.resolveLabel.push(name);
      return Promise.resolve(cfg.resolveLabelValue);
    },
    async m4Expand() {
      return null;
    },
    async tryBuild(source, object) {
      return { success: true, instruction_count: 0, needs: [[`${source} ${object}`, 1]] };
    },
    clearConsole() {
      calls.clearConsole++;
      return Promise.resolve(fire());
    },
    dispose() {},
  };

  return {
    backend,
    calls,
    fire,
    // Exposed so a test can flip outcomes mid-run (a successful assemble
    // followed by a failing one exercises the loaded-program state machine).
    cfg,
    triggerRun: () => runResolve?.(),
  };
}

async function mountLoaded(fake: { backend: EmulatorBackend }) {
  h.backend = fake.backend;
  const view = renderHook(() => useEmulator());
  await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
  return view;
}

// Mount with a program already assembled: step/stepBack/run gate on a
// successful assemble, so tests that exercise execution start here.
async function mountAssembled(fake: { backend: EmulatorBackend }) {
  const view = await mountLoaded(fake);
  await act(async () => {
    await expect(view.result.current.assemble(HOSTED_SOURCE)).resolves.toBe(true);
  });
  return view;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("useEmulator load + snapshot application", () => {
  it("reports load error when backend init rejects", async () => {
    h.backend = {
      onSnapshot: () => () => {},
      init: () => Promise.reject(new Error("wasm failed to load")),
      dispose: () => {},
    };
    const { result } = renderHook(() => useEmulator());
    await waitFor(() => expect(result.current.loadError).toBe("wasm failed to load"));
    expect(result.current.isLoaded).toBe(false);
  });

  it("applies every field of a snapshot to state", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    const regs = Array.from({ length: 31 }, (_, i) => toHex(i));
    const told: unknown[] = [];
    result.current.keptFilesRef.current = keptFiles({ wrote: (files) => void told.push(files) });

    act(() => {
      fake.fire({
        registers: regs,
        sp: "0x00000000abcd0000",
        pc: "0x000000000040002a",
        nzcv: 0b1010,
        changedRegs: [3, 7],
        halted: true,
        blocked: true,
        exitCode: 42,
        canStepBack: true,
        vfsFiles: ["data.bin"],
        writtenFiles: [["data.bin", new Uint8Array([7])]],
        savedStates: ["chk1"],
        stdoutDelta: "hello ",
        stderrDelta: "warn",
      });
    });

    expect(result.current.registers).toEqual(regs);
    expect(result.current.sp).toBe("0x00000000abcd0000");
    expect(result.current.pc).toBe(0x40002a);
    expect(result.current.nzcv).toBe(0b1010);
    expect(Array.from(result.current.changedRegs).sort((a, b) => a - b)).toEqual([3, 7]);
    expect(result.current.isHalted).toBe(true);
    expect(result.current.blocked).toBe(true);
    expect(result.current.exitCode).toBe(42);
    expect(result.current.canStepBack).toBe(true);
    expect(result.current.vfsFiles).toEqual(["data.bin"]);
    expect(told).toEqual([[["data.bin", new Uint8Array([7])]]]);
    expect(result.current.savedStates).toEqual(["chk1"]);
    expect(result.current.stdout).toBe("hello ");
    expect(result.current.stderr).toBe("warn");
  });

  it("blocks on stdin when a snapshot reports blocked", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    expect(result.current.blocked).toBe(false);
    act(() => {
      fake.fire({ blocked: true });
    });
    expect(result.current.blocked).toBe(true);
  });

  it("surfaces a zero exit code distinct from null", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    expect(result.current.exitCode).toBeNull();
    act(() => {
      fake.fire({ exitCode: 0 });
    });
    expect(result.current.exitCode).toBe(0);
  });

  it("accumulates stdout and stderr deltas across snapshots", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      fake.fire({ stdoutDelta: "foo" });
    });
    act(() => {
      fake.fire({ stdoutDelta: "bar" });
    });
    expect(result.current.stdout).toBe("foobar");
    act(() => {
      fake.fire({ stderrDelta: "e1" });
    });
    act(() => {
      fake.fire({ stderrDelta: "e2" });
    });
    expect(result.current.stderr).toBe("e1e2");
  });

  it("words a note's lines per file in the workspace it assembled", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    const helper = { name: "util.s", body: "util:\n        bl      puts\n        add     x1, x9, 1" };
    const combined = combineSources(HOSTED_SOURCE, [helper]);
    await act(async () => {
      await result.current.assemble(combined, [], { main: HOSTED_SOURCE, extras: [helper] });
    });
    // HOSTED_SOURCE is 13 lines and the boundary comment is 14, so the
    // helper's lines 2 and 3 are 16 and 17 of the joined string.
    act(() => {
      fake.fire({ clobberNotes: [9, 0, 16, 17] });
    });
    expect(result.current.notes).toHaveLength(1);
    expect(result.current.notes[0]).toMatch(
      /^util\.s line 3 reads x9, but the puts call on util\.s line 2 overwrote it\./,
    );
  });

  it("warns once of the texts after a `;` when the editor's program is assembled", async () => {
    const source = `${HOSTED_SOURCE}\n// ; none\nnop ; one\nnop ; two`;
    const at = source.split("\n").length;
    const fake = makeBackend({ semicolons: [at - 1, at] });
    const { result } = await mountLoaded(fake);
    await act(async () => {
      await result.current.assemble(source);
    });
    const said = `Line ${at - 1} and line ${at}: the text after ; is only a comment here, but code to the server. Write the comment with //.`;
    expect(result.current.notes).toEqual([said]);
    expect(result.current.assembleSaid).toBe(said);
    expect(result.current.semicolons).toEqual([
      { file: null, text: source, marks: [{ line: at - 1, column: 5, end: 10 }, { line: at, column: 5, end: 10 }] },
    ]);

    // The terminal's builds leave the editor's words as they are.
    await act(async () => {
      await result.current.assembleForTool("nop ; one\n".repeat(at));
    });
    expect(result.current.notes).toEqual([said]);
    expect(result.current.semicolons[0].text).toBe(source);

    // A program that is refused has its warning too, and the next one has none.
    Object.assign(fake.cfg, { assembleSuccess: false, assembleError: "no", assembleErrorLine: 1 });
    await act(async () => {
      await result.current.assemble(source);
    });
    expect(result.current.notes).toEqual([said]);
    Object.assign(fake.cfg, { assembleSuccess: true, semicolons: undefined });
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect([result.current.notes, result.current.assembleSaid, result.current.semicolons]).toEqual([[], null, []]);
  });

  it("unprints stdout down to a snapshot whose display counter moved back", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      fake.fire({ stdoutDelta: "Enter n: ", stdoutSeen: 9 });
    });
    act(() => {
      fake.fire({ stdoutDelta: "21\ntwice 42\n", stdoutSeen: 21 });
    });
    expect(result.current.stdout).toBe("Enter n: 21\ntwice 42\n");
    // Step back over the read: the machine reports the frame's counter, so
    // the answer and its echo come off the transcript and a re-run reprints
    // them exactly once.
    act(() => {
      fake.fire({ stdoutSeen: 9 });
    });
    expect(result.current.stdout).toBe("Enter n: ");
  });

  it("unprints stderr the same way", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      fake.fire({ stderrDelta: "warn\n", stderrSeen: 5 });
    });
    act(() => {
      fake.fire({ stderrSeen: 0 });
    });
    expect(result.current.stderr).toBe("");
  });

  it("leaves the transcript append-only when the snapshot carries no counters", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    // An older wasm build sends neither counter, so nothing may unprint:
    // this is the pre-counter behavior, byte for byte.
    act(() => {
      fake.fire({ stdoutDelta: "foo", stderrDelta: "e1" });
    });
    act(() => {
      fake.fire({ stdoutDelta: "bar", stderrDelta: "e2" });
    });
    act(() => {
      fake.fire();
    });
    expect(result.current.stdout).toBe("foobar");
    expect(result.current.stderr).toBe("e1e2");
  });

  it("exposes dirty memory ranges as address/length pairs", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      fake.fire({ dirtyAddrs: [0x1000, 4, 0x2000, 8] });
    });
    expect(result.current.dirtyAddrs).toEqual([
      [0x1000, 4],
      [0x2000, 8],
    ]);
  });

  it("drops the dirty ranges when a snapshot writes nothing", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      fake.fire({ dirtyAddrs: [0x1000, 4] });
    });
    expect(result.current.dirtyAddrs).toEqual([[0x1000, 4]]);
    act(() => {
      fake.fire();
    });
    expect(result.current.dirtyAddrs).toEqual([]);
  });
});

describe("useEmulator assemble", () => {
  it("marks a hosted program's prologue line and decodes instructions", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      // Success resolves true so callers can chain input seeding on it.
      await expect(result.current.assemble(HOSTED_SOURCE)).resolves.toBe(true);
    });

    // The authoritative map must move the marker to the prologue right after
    // assemble, with no step required.
    await waitFor(() => expect(result.current.currentLine).toBe(PROLOGUE_LINE));
    expect(result.current.instructions).toHaveLength(5);
    expect(result.current.instructions[0].address).toBe(CODE_BASE);
    expect(result.current.instructions[0].hex).toBe("0x00000000");
    expect(result.current.instructions[0].text).toContain("stp");
  });

  it("counts a program as loaded only once the files of the full playground are ready", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    for (const assemble of ["assemble", "assembleForTool"] as const) {
      let isReady = () => {};
      const ready = vi.fn(() => new Promise<void>((resolve) => (isReady = resolve)));
      result.current.keptFilesRef.current = keptFiles({ ready });
      let done: Promise<unknown> = Promise.resolve();
      await act(async () => {
        done = result.current[assemble](HOSTED_SOURCE);
        // Asked at the press, so the store and the assembler work side by side.
        expect(ready).toHaveBeenCalledTimes(1);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(result.current.instructions).toHaveLength(5);
      expect(result.current.programLoaded).toBe(false);
      act(() => {
        expect(result.current.run()).toBeNull();
        result.current.step();
      });
      expect([fake.calls.run, fake.calls.step]).toEqual([[], 0]);
      await act(async () => {
        isReady();
        await done;
      });
      expect(result.current.programLoaded).toBe(true);
    }
  });

  it("counts the machine as older from the assemble on that a save of another program needs", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    act(() => void result.current.saveState("mine"));
    await act(async () => void (await result.current.assemble(`// another\n${HOSTED_SOURCE}`)));
    const older = vi.fn();
    result.current.keptFilesRef.current = keptFiles({ older });
    // The machine then stands without the student's files, whatever becomes of the save.
    fake.cfg.loadStateOk = false;
    await act(async () => expect(await result.current.loadState("mine")).toBe(false));
    expect(older).toHaveBeenCalledTimes(1);
  });

  it("keeps no file of a build that came with the typing once another takes its place, also one that comes after that press", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    const hub = () => result.current;
    const kept: string[] = [];
    hub().keptFilesRef.current = keptFiles({ wrote: (files) => files.forEach(([name]) => kept.push(name)) });
    const writes = (name: string) => void fake.fire({ writtenFiles: [[name, new Uint8Array()]] });
    act(() => void hub().saveState("mine"));
    const workspace = { main: HOSTED_SOURCE, extras: [] };
    const presses: Array<() => unknown> = [
      () => hub().assemble(HOSTED_SOURCE),
      () => hub().assembleTyped(HOSTED_SOURCE, [], workspace),
      () => hub().assembleForTool(HOSTED_SOURCE),
      () => hub().loadState("mine"),
      () => hub().reset(),
    ];
    for (const press of presses) {
      await act(async () => void (await hub().assembleTyped(HOSTED_SOURCE, [], workspace)));
      await act(async () => {
        writes("before the press");
        const done = press();
        // The machine had sent this answer before the press came to it.
        writes("after the press");
        await done;
      });
    }
    expect(kept).toEqual([]);
    // What a run that was seen wrote last is kept, however late it comes.
    await act(async () => void (await hub().assemble(HOSTED_SOURCE)));
    await act(async () => {
      const done = hub().assemble(HOSTED_SOURCE);
      writes("a run's own");
      await done;
    });
    expect(kept).toEqual(["a run's own"]);
  });

  it("says what becomes of the machine's files in the order it happens", async () => {
    const fake = makeBackend({ runDeferred: true });
    const { result } = await mountAssembled(fake);
    const told: string[] = [];
    result.current.keptFilesRef.current = {
      wrote: (files) => files.forEach(([name]) => told.push(`wrote ${name}`)),
      refused: (names) => void told.push(`refused ${names.join()}`),
      older: () => void told.push("older"),
      ended: () => void told.push("ended"),
      cleared: () => {},
      ready: async () => {},
    };
    const writes = (name: string) => act(() => void fake.fire({ writtenFiles: [[name, new Uint8Array()]] }));
    writes("run");
    act(() => void fake.fire({ refusedFiles: ["large"] }));
    await act(async () => result.current.loadState("early"));
    writes("save");
    const applySeeds = vi.fn(() => {
      expect(result.current.activity).not.toBe("restoring");
      told.push("begins");
    });
    let restored: Promise<unknown> = Promise.resolve();
    await act(async () => {
      restored = result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 60 }, applySeeds);
      // What a run of the save wrote last comes while the next program is on its way.
      fake.fire({ writtenFiles: [["last of the save", new Uint8Array()]] });
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect([applySeeds.mock.calls.length, fake.calls.run]).toEqual([1, [55]]);
    writes("replay");
    await act(async () => {
      fake.triggerRun();
      await restored;
    });
    await act(async () => result.current.reset());
    // Nothing runs, so nothing misses it.
    act(() => void fake.fire({ refusedFiles: ["large"] }));
    fake.cfg.loadStateOk = false;
    await act(async () => result.current.loadState("ghost"));
    expect(told).toEqual([
      "wrote run",
      "refused large",
      "older",
      "wrote save",
      "wrote last of the save",
      "begins",
      "older",
      "wrote replay",
      "ended",
    ]);
  });

  it("leaves a machine that was reset meanwhile without a program", async () => {
    const { result } = await mountLoaded(makeBackend());
    let isReady = () => {};
    const ready = () => new Promise<void>((resolve) => (isReady = resolve));
    result.current.keptFilesRef.current = keptFiles({ ready });
    await act(async () => {
      const done = result.current.assemble(HOSTED_SOURCE);
      await new Promise((resolve) => setTimeout(resolve, 20));
      result.current.reset();
      isReady();
      expect(await done).toBe(false);
    });
    expect(result.current.programLoaded).toBe(false);
  });

  it("reads the listing on to the last instruction when .text holds data", async () => {
    // A string above main fills the first two words, so the five
    // instructions end two words past instruction_count.
    const fake = makeBackend({
      lineMapFlat: FLAT_LINE_MAP.map((v, i) => (i % 2 === 0 ? v + 8 : v)),
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });

    expect(fake.calls.getMemory).toContainEqual([CODE_BASE, 7 * 4]);
    expect(result.current.instructions).toHaveLength(7);
    expect(result.current.instructions[0].text).toBe(".word 0x00000000");
    expect(result.current.instructions[6].text).toBe("ret");
  });

  it("records assembly errors with line and message on failure", async () => {
    const fake = makeBackend({
      assembleSuccess: false,
      assembleError: "bad instruction",
      assembleErrorLine: 3,
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await expect(result.current.assemble(HOSTED_SOURCE)).resolves.toBe(false);
    });

    expect(result.current.assemblyErrors).toEqual([{ line: 3, message: "bad instruction" }]);
    expect(result.current.error).toBe("bad instruction");
    expect(result.current.instructions).toEqual([]);
  });

  it("tryBuild asks the machine about a source and leaves the program in it", async () => {
    const { result } = await mountAssembled(makeBackend());
    const isReplaced = result.current.watchMachine();
    expect((await result.current.tryBuild("bl far", true)).needs).toEqual([["bl far true", 1]]);
    expect([result.current.programLoaded, isReplaced()]).toEqual([true, false]);
    act(() => result.current.reset());
    expect(isReplaced()).toBe(true);
  });

  it("assembleForTool returns the precise verdict and never touches error state", async () => {
    const fake = makeBackend({
      assembleSuccess: false,
      assembleError: "unknown mnemonic `MOVQ`: check the spelling, or look it up in the instruction reference to see whether the playground implements it",
      assembleErrorLine: 2,
    });
    const { result } = await mountLoaded(fake);

    let verdict: { success: boolean; error: string | null; errorLine: number | null } | null =
      null;
    await act(async () => {
      verdict = await result.current.assembleForTool(HOSTED_SOURCE);
    });

    // The caller gets the full verdict directly...
    expect(verdict).toEqual({
      success: false,
      error: "unknown mnemonic `MOVQ`: check the spelling, or look it up in the instruction reference to see whether the playground implements it",
      errorLine: 2,
    });
    // ...and the editor-facing error surface stays exactly as it was.
    expect(result.current.error).toBeNull();
    expect(result.current.assemblyErrors).toEqual([]);
  });

  it("sets a bare error without a line when the failure has no error_line", async () => {
    const fake = makeBackend({
      assembleSuccess: false,
      assembleError: "general failure",
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });

    expect(result.current.error).toBe("general failure");
    expect(result.current.assemblyErrors).toEqual([]);
  });

  it("rejects empty/comment-only source before reaching the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await expect(result.current.assemble("\n   \n// comment\nlabel:")).resolves.toBe(false);
    });

    expect(result.current.error).toBe("no instructions to assemble");
    expect(result.current.instructions).toEqual([]);
    expect(fake.calls.assemble).toEqual([]);
  });

  // Every assemble attempt wipes the machine, so a failure leaves no program:
  // the disassembly, and the decode strip that reads it, must not keep
  // showing the one that was there before.
  it.each([
    ["the assembler rejects the source", { assembleSuccess: false, assembleError: "bad instruction" }],
    ["the backend call throws", { assembleThrows: true }],
  ] as const)("drops the previous program's instructions when %s", async (_why, failure) => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    expect(result.current.instructions).toHaveLength(5);

    Object.assign(fake.cfg, failure);
    await act(async () => {
      await expect(result.current.assemble(HOSTED_SOURCE)).resolves.toBe(false);
    });

    expect(result.current.instructions).toEqual([]);
  });

  it("drops the previous program's instructions when a terminal build fails", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    expect(result.current.instructions).toHaveLength(5);

    fake.cfg.assembleSuccess = false;
    await act(async () => {
      await result.current.assembleForTool(HOSTED_SOURCE);
    });

    expect(result.current.instructions).toEqual([]);
  });

  // A machine stepped four times (x0 = 7, x1 = 12, a frame pushed), which the
  // fake's failed assemble leaves in place as the bare-metal assembler does.
  const STEPPED: Partial<StateSnapshot> = {
    registers: [
      "0x0000000000000007",
      "0x000000000000000c",
      ...Array<string>(29).fill("0x0000000000000000"),
    ],
    sp: "0x000000007ffffff0",
    pc: "0x0000000000400010",
    changedRegs: [1],
  };

  // The registers, stack and memory panes read the machine, so after any kind
  // of failure the machine is wiped and the view matches a cold load.
  it.each([
    ["the assembler rejects the source", { assembleSuccess: false, assembleError: "bad" }, "editor"],
    ["the backend call throws", { assembleThrows: true }, "editor"],
    ["a terminal build fails", { assembleSuccess: false }, "terminal"],
    ["the source has no instructions", {}, "empty"],
  ] as const)("returns the registers to the cold-load state when %s", async (_why, failure, via) => {
    const fake = makeBackend({ failedAssembleSnapshot: STEPPED });
    const { result } = await mountLoaded(fake);
    const cold = {
      registers: result.current.registers,
      sp: result.current.sp,
      pc: result.current.pc,
    };
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    act(() => {
      fake.fire(STEPPED);
    });
    expect(result.current.pc).toBe(0x400010);

    Object.assign(fake.cfg, failure);
    await act(async () => {
      if (via === "terminal") await result.current.assembleForTool(HOSTED_SOURCE);
      else await result.current.assemble(via === "empty" ? "// nothing here" : HOSTED_SOURCE);
    });

    expect(result.current.registers).toEqual(cold.registers);
    expect(result.current.sp).toBe(cold.sp);
    expect(result.current.pc).toBe(cold.pc);
    expect(result.current.changedRegs.size).toBe(0);
    expect(fake.calls.reset).toBe(1);
  });

  it("captures a thrown backend error in the catch path", async () => {
    const fake = makeBackend({ assembleThrows: true });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await expect(result.current.assemble(HOSTED_SOURCE)).resolves.toBe(false);
    });

    expect(result.current.error).toBe("boom");
  });
});

describe("useEmulator stepping and running", () => {
  // HOSTED_SOURCE's main as one function (lines 9 to 13), and its frame
  // record 16 bytes below the stack top.
  const MAIN_ONLY = { numbers: [1, CODE_BASE, CODE_BASE + 20, 0, 16, 1, 0, 0], names: ["main"] };
  const RECORD = 0x7ffffff0;

  // main's ret on line 13 took an lr the store on line 10 overwrote at step
  // 5, and the next fetch faulted there. The frames numbers: a header whose
  // slots 5 to 7 hold that return and 10 to 16 the call it came from (main,
  // with its lr hit), then main's one row with that hit.
  it("puts the frames' card in place of a fault's guess, in the run row and the console", async () => {
    const frames = [
      7, 0, 0, 0, 0, 7, CODE_BASE + 16, 0x7_0000_0006, 1, 0,
      0, CODE_BASE, 0xffff0000, 0, 0, 5, CODE_BASE + 4,
      0, CODE_BASE, 0, 0xffff0000, RECORD + 16, RECORD, 0, RECORD, 0, 0, 0, 0, -1, -1, 5, CODE_BASE + 4, -1, -1,
    ];
    const registers = Array<string>(31).fill("0x0000000000000000");
    registers[30] = "0x0000000700000006";
    const first = "memory fault: the program tried to read 0x0000000700000006, which no section covers.";
    const fake = makeBackend({
      frameLayout: MAIN_ONLY,
      runResult: {
        pc: 0x7_0000_0006,
        halted: true,
        steps_executed: 1,
        hit_breakpoint: false,
        error: `${first} The base register does not hold an address`,
      },
      runSnapshot: { frames, registers, pc: "0x0000000700000006", halted: true },
    });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    const card =
      "main's ret on line 13 jumped to 0x700000006 instead of going back to the C runtime, " +
      "because line 10 in main overwrote the saved lr in main's frame at step 5.";
    await waitFor(() => expect(result.current.error).toBe(`${first} ${card}`));
    expect(result.current.notes).toEqual([card]);
    expect(result.current.errorCard).toMatchObject({ text: card, cause: "overwritten" });
  });

  // The same return with nothing behind it in the frame (no store reached
  // main's saved lr): the run row and the console say what the crate says.
  it("keeps a fault's own words when the frame shows no cause", async () => {
    const frames = [
      7, 0, 0, 0, 0, 7, CODE_BASE + 16, 0, 1, 0,
      0, CODE_BASE, 0xffff0000, 0, 0, 0, 0,
      0, CODE_BASE, 0, 0xffff0000, RECORD + 16, RECORD, 0, RECORD, 0, 0, 0, 0, -1, -1, 0, 0, -1, -1,
    ];
    const error = "memory fault: the program tried to read 0x0000000000000000, which no section covers. The base register does not hold an address";
    const fake = makeBackend({
      frameLayout: MAIN_ONLY,
      runResult: { pc: 0, halted: true, steps_executed: 1, hit_breakpoint: false, error },
      runSnapshot: { frames, pc: "0x0000000000000000", halted: true },
    });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toBe(error));
    expect(result.current.notes).toEqual([]);
    expect(result.current.errorCard).toBeNull();
  });

  // main calls show on line 12 before saving lr (flags 1), so its ret on
  // line 13 comes back to itself, the return address of that last call,
  // until the ceiling. The run row quotes the call as code; the console's
  // note reads as every other note does, with no backticks.
  it("notes a card in the console without the marks around its code", async () => {
    const frames = [
      7, 0, 0, 0, 0, 7, CODE_BASE + 16, CODE_BASE + 16, 1, 0,
      0, CODE_BASE, 0xffff0000, 1, CODE_BASE + 16, 0, 0,
      0, CODE_BASE, 0, 0xffff0000, RECORD + 16, RECORD, 0, 0, 4, 1, 0, 0, -1, -1, 0, 0, -1, -1,
    ];
    const ceiling = "stopped after 10 million steps, which is the playground's ceiling. The usual cause is a loop";
    const fake = makeBackend({
      frameLayout: MAIN_ONLY,
      runResult: { pc: CODE_BASE + 16, halted: true, steps_executed: 1, hit_breakpoint: false, error: ceiling },
      runSnapshot: { frames, pc: "0x0000000000400010", halted: true },
    });
    const { result } = await mountLoaded(fake);
    const lines = HOSTED_SOURCE.split("\n");
    lines[11] = "        bl      show";
    await act(async () => {
      await expect(result.current.assemble(lines.join("\n"))).resolves.toBe(true);
    });
    await act(async () => {
      result.current.run();
    });
    const card =
      "main's ret on line 13 went back into main instead of going back to the C runtime, because main " +
      "called out with `bl show` on line 12 before saving lr, so lr still held that call's return address.";
    await waitFor(() => expect(result.current.error).toBe(`${ceiling}\n${card}`));
    expect(result.current.notes).toEqual([card.replaceAll("`", "")]);
  });

  // The same return, met by a run that paused at its million steps: the card
  // goes under the pause, and the console stays quiet (a pause repeats).
  it("puts the card under a run's pause without a console note", async () => {
    const frames = [
      7, 0, 0, 0, 0, 7, CODE_BASE + 16, 0x7_0000_0006, 1, 0,
      0, CODE_BASE, 0xffff0000, 0, 0, 5, CODE_BASE + 4,
      0, CODE_BASE, 0, 0xffff0000, RECORD + 16, RECORD, 0, RECORD, 0, 0, 0, 0, -1, -1, 5, CODE_BASE + 4, -1, -1,
    ];
    const fake = makeBackend({
      frameLayout: MAIN_ONLY,
      runResult: {
        pc: CODE_BASE,
        halted: false,
        steps_executed: 1_000_000,
        hit_breakpoint: false,
        error: null,
        step_limit_reached: true,
      },
      runSnapshot: { frames },
    });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toMatch(/\nmain's ret on line 13 jumped to 0x700000006 /));
    expect(result.current.error).toMatch(/^paused after 1,000,000 steps without finishing\. /);
    expect(result.current.notes).toEqual([]);
  });

  it("says a bad return's card under the first pause alone, until a new load", async () => {
    const at = (step: number) => [
      step, 0, 0, 0, 0, 7, CODE_BASE + 16, 0x7_0000_0006, 1, 0,
      0, CODE_BASE, 0xffff0000, 0, 0, 5, CODE_BASE + 4,
      0, CODE_BASE, 0, 0xffff0000, RECORD + 16, RECORD, 0, RECORD, 0, 0, 0, 0, -1, -1, 5, CODE_BASE + 4, -1, -1,
    ];
    const newLayout = () => ({ numbers: MAIN_ONLY.numbers, names: MAIN_ONLY.names });
    const fake = makeBackend({
      frameLayout: newLayout(),
      runResult: {
        pc: CODE_BASE,
        halted: false,
        steps_executed: 1_000_000,
        hit_breakpoint: false,
        error: null,
        step_limit_reached: true,
      },
      runSnapshot: { frames: at(1_000_000) },
    });
    const { result } = await mountAssembled(fake);
    const withCard = /^paused after 1,000,000 steps without finishing\. [^\n]*\nmain's ret on line 13 /;
    const alone = /^paused after 1,000,000 steps without finishing\. [^\n]*$/;
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toMatch(withCard));

    fake.cfg.runSnapshot = { frames: at(2_000_000) };
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toMatch(alone));
    expect(result.current.paused).toBe(true);
    expect(result.current.errorCard).toMatchObject({ cause: "overwritten" });

    // Every assemble hands over a new layout: the new load has not heard it.
    fake.cfg.frameLayout = newLayout();
    fake.cfg.runSnapshot = { frames: at(1_000_000) };
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toMatch(withCard));
  });

  // Drawn a frame after the run's end, the alert left the panes a frame to
  // jump up and back, which WebKit reported as a ResizeObserver loop.
  it("ends a paused run and shows its card in one commit", async () => {
    const frames = [
      7, 0, 0, 0, 0, 7, CODE_BASE + 16, 0x7_0000_0006, 1, 0,
      0, CODE_BASE, 0xffff0000, 0, 0, 5, CODE_BASE + 4,
      0, CODE_BASE, 0, 0xffff0000, RECORD + 16, RECORD, 0, RECORD, 0, 0, 0, 0, -1, -1, 5, CODE_BASE + 4, -1, -1,
    ];
    const fake = makeBackend({
      frameLayout: MAIN_ONLY,
      runDeferred: true,
      runResult: {
        pc: CODE_BASE,
        halted: false,
        steps_executed: 1_000_000,
        hit_breakpoint: false,
        error: null,
        step_limit_reached: true,
      },
      runSnapshot: { frames },
    });
    h.backend = fake.backend;
    const commits: Array<[boolean, string | null]> = [];
    const { result } = renderHook(() => {
      const hub = useEmulator();
      useLayoutEffect(() => {
        commits.push([hub.isRunning, hub.error]);
      });
      return hub;
    });
    await waitFor(() => expect(result.current.isLoaded).toBe(true));
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    act(() => {
      void result.current.run();
    });
    expect(result.current.isRunning).toBe(true);
    commits.length = 0;
    await act(async () => {
      fake.triggerRun();
    });
    await waitFor(() => expect(result.current.error).toMatch(/\nmain's ret on line 13 jumped to 0x700000006 /));
    // No commit between the run's end and its alert.
    const ended = commits.filter(([running]) => !running);
    expect(ended.length).toBeGreaterThan(0);
    for (const [, error] of ended) {
      expect(error).toMatch(/^paused after 1,000,000 steps without finishing\. [^\n]*\nmain's ret on line 13 /);
    }
  });

  // A row for x19 (code 19): the ret on line 13 left it, line 11 read it.
  it("notes a caller reading x19 a call left changed, and hands the row to the frames view", async () => {
    const fake = makeBackend({ frameLayout: MAIN_ONLY, runSnapshot: { clobberNotes: [19, 0, 13, 11] } });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.notes).toHaveLength(1));
    expect(result.current.notes[0]).toMatch(
      /^Line 11 in main reads x19, but main changed it and its ret on line 13 did not put it back\. /,
    );
    expect(result.current.noteRows).toEqual([19, 0, 13, 11]);
  });

  it("step advances the step counter and clears prior errors", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));
    expect(result.current.error).toBeNull();
    expect(fake.calls.step).toBe(1);
  });

  it("step surfaces a step-result error while still counting the step", async () => {
    const fake = makeBackend({
      stepResult: { pc: CODE_BASE, halted: false, error: "trap", outcome: "error", exitCode: null },
    });
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.error).toBe("trap"));
    expect(result.current.stepCount).toBe(1);
  });

  it("step records a rejected backend call as an error", async () => {
    const fake = makeBackend({ stepThrows: true });
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.error).toBe("step boom"));
    expect(result.current.stepCount).toBe(0);
  });

  it("stepBack decrements the step counter and clamps at zero", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));

    await act(async () => {
      result.current.stepBack();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(0));

    await act(async () => {
      result.current.stepBack();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(0));
    expect(fake.calls.stepBack).toBe(2);
  });

  it("stepBack records a rejected backend call as an error", async () => {
    const fake = makeBackend({ stepBackThrows: true });
    const { result } = await mountAssembled(fake);
    act(() => {
      fake.fire({ canStepBack: true });
    });

    await act(async () => {
      result.current.stepBack();
    });
    await waitFor(() => expect(result.current.error).toBe("stepback boom"));
  });

  it("stepBack past the oldest kept frame moves neither the machine nor the counter", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));
    // The ring ran out: the machine reports nothing left to undo.
    act(() => {
      fake.fire({ canStepBack: false });
    });

    await act(async () => {
      result.current.stepBack();
    });
    expect(fake.calls.stepBack).toBe(0);
    expect(result.current.stepCount).toBe(1);
  });

  it("step on a halted machine neither executes nor counts", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));
    act(() => {
      fake.fire({ halted: true, exitCode: 0 });
    });

    await act(async () => {
      result.current.step();
      result.current.step();
    });
    expect(fake.calls.step).toBe(1);
    expect(result.current.stepCount).toBe(1);
  });

  it("resumes a run that stopped at a read once the console answers it", async () => {
    const fake = makeBackend({ runSnapshot: { blocked: true } });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.isRunning).toBe(false));
    expect(result.current.blocked).toBe(true);

    fake.cfg.runSnapshot = {};
    await act(async () => {
      result.current.pushStdin("3 4\n", true);
      result.current.resumeAfterInput();
    });
    await waitFor(() => expect(fake.calls.run).toHaveLength(2));
    await waitFor(() => expect(result.current.stepCount).toBe(10));

    // Nothing is waiting any more, so a second answer starts nothing.
    await act(async () => {
      result.current.resumeAfterInput();
    });
    expect(fake.calls.run).toHaveLength(2);
  });

  it("leaves a step that stopped at a read for the next step", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.step();
    });
    act(() => {
      fake.fire({ blocked: true });
    });

    await act(async () => {
      result.current.pushStdin("7\n", true);
      result.current.resumeAfterInput();
    });
    expect(fake.calls.run).toHaveLength(0);
  });

  it("does not resume a blocked run the student reset away", async () => {
    const fake = makeBackend({ runSnapshot: { blocked: true } });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.isRunning).toBe(false));
    await act(async () => {
      result.current.reset();
    });
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });

    await act(async () => {
      result.current.resumeAfterInput();
    });
    expect(fake.calls.run).toHaveLength(1);
  });

  // A line can be on its way when a run stops for good: it is kept, and starts nothing.
  const STOPS: Array<[string, Partial<RunResultPayload>, Partial<StateSnapshot>, number?]> = [
    ["a breakpoint", { hit_breakpoint: true }, {}],
    ["the line the cursor is on", { reached: true }, {}, PROLOGUE_LINE + 1],
    ["the end of the function it steps out of", { bad_return: true }, {}],
    ["an error", { error: "boom" }, {}],
    ["the 1,000,000-step pause", { step_limit_reached: true }, {}],
    ["the program's end", { halted: true }, { halted: true, exitCode: 0 }],
  ];
  it.each(STOPS)("starts nothing for input sent while a run stops at %s", async (_, stop, runSnapshot, line) => {
    const fake = makeBackend({
      runDeferred: true,
      runSnapshot,
      runResult: { pc: CODE_BASE, halted: false, steps_executed: 5, hit_breakpoint: false, error: null, ...stop },
    });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      void (line ? result.current.runUntil(line) : result.current.run());
    });
    await act(async () => {
      result.current.pushStdin("5\n", true);
      result.current.resumeAfterInput();
    });
    await act(async () => fake.triggerRun());
    await waitFor(() => expect(result.current.isRunning).toBe(false));
    expect(result.current.activity).toBe(stop.halted ? "ended" : "stopped");
    await act(async () => {
      result.current.pushStdin("6\n", true);
      result.current.resumeAfterInput();
    });
    expect(fake.calls.run).toHaveLength(1);
  });

  it("run adds the executed step count and clears the running flag", async () => {
    const fake = makeBackend({
      runResult: { pc: CODE_BASE, halted: false, steps_executed: 7, hit_breakpoint: false, error: null },
    });
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(7));
    expect(result.current.isRunning).toBe(false);
    expect(fake.calls.run).toEqual([1_000_000]);
  });

  it("run surfaces a run-result error", async () => {
    const fake = makeBackend({
      runResult: { pc: CODE_BASE, halted: false, steps_executed: 3, hit_breakpoint: false, error: "run trap" },
    });
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toBe("run trap"));
    expect(result.current.stepCount).toBe(3);
  });

  it("clears the step-limit alert when the run is resumed", async () => {
    const fake = makeBackend({
      runResult: {
        pc: CODE_BASE,
        halted: false,
        steps_executed: 1_000_000,
        hit_breakpoint: false,
        error: null,
        step_limit_reached: true,
      },
    });
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toMatch(/^paused after 1,000,000 steps/));

    // Run again: while it runs, nothing says it is paused.
    fake.cfg.runDeferred = true;
    act(() => {
      result.current.run();
    });
    expect(result.current.isRunning).toBe(true);
    expect(result.current.error).toBeNull();
    await act(async () => {
      fake.triggerRun();
    });
  });

  it("run records a rejected backend call and still clears the running flag", async () => {
    const fake = makeBackend({ runThrows: true });
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.error).toBe("run boom"));
    expect(result.current.isRunning).toBe(false);
  });

  it("run is a no-op once the program has halted", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    act(() => {
      fake.fire({ halted: true });
    });
    expect(result.current.isHalted).toBe(true);

    act(() => {
      result.current.run();
    });
    expect(fake.calls.run).toHaveLength(0);
    expect(result.current.isRunning).toBe(false);
  });

  it("a run captured before a halt-clearing assemble still executes", async () => {
    // The embed's Run awaits assemble and then invokes the `run` it
    // captured at click time. When the previous program had halted, that
    // captured closure must observe the fresh post-assemble halt flag
    // (via the ref), not the stale pre-assemble one, or the run silently
    // never starts and no output ever streams.
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    act(() => {
      fake.fire({ halted: true });
    });
    expect(result.current.isHalted).toBe(true);
    const capturedRun = result.current.run;

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect(result.current.isHalted).toBe(false);

    await act(async () => {
      capturedRun();
    });
    expect(fake.calls.run).toEqual([1_000_000]);
  });

  // main, one call folded out of the view, and one more: three calls deep.
  // Two drawn rows (main and the innermost), all zero but where they sit.
  const THREE_DEEP = [0, 0, 1, 0, 1, 0, 0, 0, 2, 0, ...Array(36).fill(0)];

  it.each([
    ["over", { depth: 3 }],
    ["out", { depth: 2 }],
  ] as const)("runs %s to a call depth read from the latest snapshot", async (target, until) => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    act(() => {
      fake.fire({ frames: THREE_DEEP });
    });
    await act(async () => {
      await result.current.runUntil(target);
    });
    expect(fake.calls.until).toEqual([until]);
  });

  it("finishes a library call, not the function, on a step out inside one", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    act(() => {
      fake.fire({ frames: THREE_DEEP, externalCall: { name: "printf", callSitePc: CODE_BASE + 8, callSiteLine: 11 } });
    });
    await act(async () => {
      await result.current.runUntil("out");
    });
    expect(fake.calls.until).toEqual([{ depth: 3 }]);
  });

  it("runs to the instruction a line stands for, and says so", async () => {
    // Line 11 is the third instruction; the run stops there.
    const fake = makeBackend({
      runResult: { pc: CODE_BASE + 8, halted: false, steps_executed: 2, hit_breakpoint: false, error: null, reached: true },
      runSnapshot: { pc: toHex(CODE_BASE + 8) },
    });
    const { result } = await mountAssembled(fake);
    let said: string | null = null;
    await act(async () => {
      said = await result.current.runUntil(11);
    });
    expect(fake.calls.until).toEqual([{ pc: CODE_BASE + 8 }]);
    expect(said).toBe("reached line 11");
    expect(result.current.stopReason).toBe("reached line 11");
    expect(result.current.stepCount).toBe(2);

    // The next step moves the machine on, and the reason goes with it.
    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(3));
    expect(result.current.stopReason).toBeNull();
  });

  // An identical text would leave a status region unchanged, so unsaid.
  it("flips a no-break space on a stop that repeats the last one's words", async () => {
    const fake = makeBackend({
      runResult: { pc: CODE_BASE + 8, halted: false, steps_executed: 2, hit_breakpoint: false, error: null, reached: true },
      runSnapshot: { pc: toHex(CODE_BASE + 8) },
    });
    const { result } = await mountAssembled(fake);
    const stops: Array<string | null> = [];
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await result.current.runUntil(11);
      });
      stops.push(result.current.stopReason);
    }
    expect(stops).toEqual(["reached line 11", "reached line 11\u00a0", "reached line 11"]);
  });

  it("runs nothing for a line past the last instruction, and says why", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    await act(async () => {
      await result.current.runUntil(40);
    });
    expect(fake.calls.run).toEqual([]);
    expect(result.current.stopReason).toBe("line 40 has no instruction to stop at");
  });

  it("flips a no-break space on a second press at a line with no instruction", async () => {
    const { result } = await mountAssembled(makeBackend());
    const stops: Array<string | null> = [];
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        await result.current.runUntil(40);
      });
      stops.push(result.current.stopReason);
    }
    const words = "line 40 has no instruction to stop at";
    expect(stops).toEqual([words, `${words} `, words]);
  });

  // The status line would say it a second time once the stop's words are gone.
  it.each([
    ["a run that reached its line", "reached line 11", (hub: ReturnType<typeof useEmulator>) => hub.runUntil(11)],
    ["a line with no instruction", "line 40 has no instruction to stop at", (hub: ReturnType<typeof useEmulator>) => hub.runUntil(40)],
    ["a reset", null, async (hub: ReturnType<typeof useEmulator>) => hub.reset()],
  ])("says no more of the texts after a `;` after %s", async (_, stop, act_) => {
    const { result } = await mountAssembled(
      makeBackend({
        semicolons: [1],
        runResult: { pc: CODE_BASE + 8, halted: false, steps_executed: 2, hit_breakpoint: false, error: null, reached: true },
        runSnapshot: { pc: toHex(CODE_BASE + 8) },
      }),
    );
    expect(result.current.assembleSaid).toMatch(/^Line 1: the text after ;/);
    expect(result.current.semicolons[0].marks).toHaveLength(1);
    await act(async () => {
      await act_(result.current);
    });
    expect([result.current.stopReason, result.current.assembleSaid]).toEqual([stop, null]);
    // A stop leaves the marks, and a reset takes them too.
    expect(result.current.semicolons).toHaveLength(stop ? 1 : 0);
  });

  // Each press here lands on the count the stop was recorded at, and none of
  // them stopped on a goal, so the old words would read as this machine's.
  describe("a stop's words once the machine has moved", () => {
    const TWO_STEPS = { pc: CODE_BASE + 8, halted: false, steps_executed: 2, hit_breakpoint: false, error: null, reached: true };

    async function stopped() {
      const fake = makeBackend({ runResult: TWO_STEPS, runSnapshot: { pc: toHex(CODE_BASE + 8), canStepBack: true } });
      const { result } = await mountAssembled(fake);
      await act(async () => {
        await result.current.runUntil(11);
      });
      expect(result.current.stopReason).toBe("reached line 11");
      expect(result.current.stepCount).toBe(2);
      return { fake, result };
    }

    type Hub = Awaited<ReturnType<typeof stopped>>["result"];

    const assembled = (result: Hub) =>
      act(async () => {
        await expect(result.current.assemble(HOSTED_SOURCE)).resolves.toBe(true);
      });

    async function step(result: Hub, count: number) {
      await act(async () => {
        result.current.step();
      });
      await waitFor(() => expect(result.current.stepCount).toBe(count));
    }

    it.each(["step", "stepBack"] as const)("go when a %s is sent, before it lands", async (press) => {
      const { fake, result } = await stopped();
      let land = () => {};
      fake.backend[press] = () =>
        new Promise((resolve) => {
          land = () => resolve({ stepResult: fake.cfg.stepResult, snapshot: fake.fire({ canStepBack: true }) });
        });
      act(() => {
        result.current[press]();
      });
      expect(result.current.stopReason).toBeNull();
      await act(async () => {
        land();
      });
    });

    it("stay gone when back returns to the count", async () => {
      const { result } = await stopped();
      await step(result, 3);
      await act(async () => {
        result.current.stepBack();
      });
      await waitFor(() => expect(result.current.stepCount).toBe(2));
      expect(result.current.stopReason).toBeNull();
    });

    it("stay gone when plain steps on a new assemble reach the count", async () => {
      const { result } = await stopped();
      await assembled(result);
      await step(result, 1);
      await step(result, 2);
      expect(result.current.stopReason).toBeNull();
    });

    it("stay gone when a plain run on a new assemble reaches the count", async () => {
      const { result } = await stopped();
      await assembled(result);
      await act(async () => {
        result.current.run();
      });
      await waitFor(() => expect(result.current.stepCount).toBe(2));
      expect(result.current.stopReason).toBeNull();
    });

    it("go when a plain run starts, even one that takes no step", async () => {
      const { fake, result } = await stopped();
      fake.cfg.runResult = { ...TWO_STEPS, steps_executed: 0, reached: false };
      await act(async () => {
        result.current.run();
      });
      expect(result.current.stepCount).toBe(2);
      expect(result.current.stopReason).toBeNull();
    });

    it("go on a terminal build, which counts its own steps from none", async () => {
      const { result } = await stopped();
      await act(async () => {
        await result.current.assembleForTool(HOSTED_SOURCE);
      });
      expect(result.current.stepCount).toBe(0);
      expect(result.current.stopReason).toBeNull();
    });

    it("go on a restored save at the same count", async () => {
      const { result } = await stopped();
      act(() => {
        result.current.saveState("two");
      });
      await assembled(result);
      await act(async () => {
        await result.current.runUntil(11);
      });
      expect(result.current.stopReason).not.toBeNull();
      await act(async () => {
        result.current.loadState("two");
      });
      expect(result.current.stepCount).toBe(2);
      expect(result.current.stopReason).toBeNull();
    });

    it.each([
      ["a reset", (result: Hub) => act(async () => result.current.reset())],
      ["a new assemble", assembled],
    ])("go on %s at count zero", async (_, move) => {
      const { result } = await mountAssembled(makeBackend());
      await act(async () => {
        await result.current.runUntil(40);
      });
      expect(result.current.stopReason).toBe("line 40 has no instruction to stop at");
      await move(result);
      expect(result.current.stopReason).toBeNull();
    });
  });

  // The goal buttons are disabled here, and a key or the palette matches them.
  it.each<[string, (fake: ReturnType<typeof makeBackend>) => ReturnType<typeof mountLoaded>]>([
    ["before any assemble", mountLoaded],
    [
      "after a reset",
      async (fake) => {
        const view = await mountAssembled(fake);
        await act(async () => view.result.current.reset());
        return view;
      },
    ],
    [
      "after a failed assemble on a good one",
      async (fake) => {
        const view = await mountAssembled(fake);
        fake.cfg.assembleSuccess = false;
        await act(async () => {
          await expect(view.result.current.assemble(HOSTED_SOURCE)).resolves.toBe(false);
        });
        return view;
      },
    ],
  ])("runs nothing and says nothing for a goal with no program, %s", async (_, loaded) => {
    const fake = makeBackend();
    const { result } = await loaded(fake);
    for (const target of [11, 40, "over", "out"] as const) {
      let said: string | null = "unset";
      await act(async () => {
        said = await result.current.runUntil(target);
      });
      expect(said).toBeNull();
      expect(result.current.stopReason).toBeNull();
    }
    expect(fake.calls.until).toEqual([]);
  });

  it("resumes the same goal once the console answers a read", async () => {
    const fake = makeBackend({ runSnapshot: { blocked: true } });
    const { result } = await mountAssembled(fake);
    act(() => {
      fake.fire({ frames: THREE_DEEP });
    });
    await act(async () => {
      await result.current.runUntil("over");
    });
    expect(result.current.stopReason).toBe("waiting for input");
    fake.cfg.runSnapshot = { frames: THREE_DEEP };
    await act(async () => {
      result.current.pushStdin("7\n", true);
      result.current.resumeAfterInput();
    });
    await waitFor(() => expect(fake.calls.until).toEqual([{ depth: 3 }, { depth: 3 }]));
  });

  it("aims a step over pressed while a step is in flight from where that step lands", async () => {
    // main and one call, both drawn: two deep. The step enters the bl's
    // callee, three deep, so a step then a step over runs until three deep.
    const TWO_DEEP = [0, 0, 0, 0, 1, 0, 0, 0, 2, 0, ...Array(36).fill(0)];
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    act(() => {
      fake.fire({ frames: TWO_DEEP });
    });
    // The worker answers the step a task after both presses were sent.
    let land = () => {};
    fake.backend.step = () =>
      new Promise((resolve) => {
        land = () => resolve({ stepResult: fake.cfg.stepResult, snapshot: fake.fire({ frames: THREE_DEEP }) });
      });
    let over: Promise<string | null> = Promise.resolve(null);
    act(() => {
      result.current.step();
      over = result.current.runUntil("over");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fake.calls.until).toEqual([]);
    await act(async () => {
      land();
      await over;
    });
    expect(fake.calls.until).toEqual([{ depth: 3 }]);
  });

  it("says why a step over sent right after a step stopped", async () => {
    // Both sent in one task: the step's count has not rendered when the
    // step over stops four steps on, at line 11.
    const fake = makeBackend({
      runResult: { pc: CODE_BASE + 8, halted: false, steps_executed: 4, hit_breakpoint: false, error: null, reached: true },
      runSnapshot: { pc: toHex(CODE_BASE + 8), frames: THREE_DEEP },
    });
    const { result } = await mountAssembled(fake);
    fake.backend.step = () =>
      Promise.resolve({ stepResult: fake.cfg.stepResult, snapshot: fake.fire({ frames: THREE_DEEP }) });
    await act(async () => {
      result.current.step();
      await result.current.runUntil("over");
    });
    expect(result.current.stepCount).toBe(5);
    expect(result.current.stopReason).toBe("reached line 11");
  });

  it("run sets the running flag until the backend resolves", async () => {
    const fake = makeBackend({ runDeferred: true });
    const { result } = await mountAssembled(fake);

    act(() => {
      result.current.run();
    });
    expect(result.current.isRunning).toBe(true);

    await act(async () => {
      fake.triggerRun();
    });
    expect(result.current.isRunning).toBe(false);
    expect(result.current.stepCount).toBe(5);
  });

  it("pause clears the running flag and calls the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    act(() => {
      result.current.pause();
    });
    expect(result.current.isRunning).toBe(false);
    expect(fake.calls.pause).toBe(1);
  });
});

// A run that sleeps waits in real time. Here the only time is a fake clock
// behind both setTimeout and performance.now: the fake backend answers each
// chunk `rt` ms after the call, and every timer the hub sets fires `late(k)`
// ms late, k being the last sleep answered.
describe("useEmulator real-time sleeps", () => {
  const TICK = 1000 / 60;
  const STOP: RunResultPayload = { pc: CODE_BASE, halted: false, steps_executed: 5, hit_breakpoint: false, error: null };
  const SLEEP: RunResultPayload = { ...STOP, sleep_ms: TICK };
  const HALT: RunResultPayload = { ...STOP, halted: true };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function fakeClock(fake: ReturnType<typeof makeBackend>) {
    const view = await mountAssembled(fake);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const t = performance.now();
    vi.advanceTimersByTime(1);
    expect(performance.now()).toBe(t + 1);
    return view;
  }

  async function paced(script: (k: number) => RunResultPayload, rt: number, late: (k: number) => number) {
    const fake = makeBackend();
    const view = await fakeClock(fake);
    const timeout = globalThis.setTimeout;
    const called: number[] = [];
    const answered: number[] = [];
    const results: RunResultPayload[] = [];
    vi.stubGlobal("setTimeout", ((fn: () => void, ms = 0) => timeout(fn, ms + late(answered.length - 1))) as typeof setTimeout);
    fake.backend.runUntilBreak = () => {
      called.push(performance.now());
      const runResult = script(called.length - 1);
      return new Promise((resolve) =>
        timeout(() => {
          answered.push(performance.now());
          results.push(runResult);
          resolve({ runResult, snapshot: fake.fire() });
        }, rt),
      );
    };
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    return { ...view, fake, called, answered, results, advance };
  }

  // The worst shortfall of real time against the time slept, over every
  // stretch from a sleep's answer to a later chunk's call.
  function worstShortfall(called: number[], answered: number[], results: RunResultPayload[]): number {
    const slept = [0];
    for (const r of results) slept.push(slept[slept.length - 1] + (r.sleep_ms ?? 0));
    let worst = 0;
    for (let i = 0; i < answered.length; i++) {
      for (let j = i + 1; j < called.length; j++) {
        worst = Math.max(worst, slept[j] - slept[i] - (called[j] - answered[i]));
      }
    }
    return worst;
  }

  it("keeps 60 sleeps a second against a round trip and late timers", async () => {
    const { result, called, answered, results, advance } = await paced(
      (k) => (k < 600 ? SLEEP : HALT),
      3,
      (k) => 1 + ((k * 5) % 7),
    );
    act(() => {
      void result.current.run();
    });
    await advance(20_000);
    expect(results).toHaveLength(601);
    expect(answered[600] - called[0]).toBeLessThanOrEqual(600 * TICK + TICK);
    expect(worstShortfall(called, answered, results)).toBeLessThanOrEqual(TICK);
  });

  it("drops the time a stall lost instead of catching it up", async () => {
    // One timer 10 s late, as a hidden tab's are. Sleeps of 100 ms, so one
    // served with no wait would show as more than a tick short.
    const { result, called, answered, results, advance } = await paced(
      (k) => (k < 100 ? { ...STOP, sleep_ms: 100 } : HALT),
      3,
      (k) => (k === 20 ? 10_000 : 0),
    );
    act(() => {
      void result.current.run();
    });
    await advance(30_000);
    expect(results).toHaveLength(101);
    expect(called[21] - answered[20]).toBeGreaterThanOrEqual(10_000);
    expect(worstShortfall(called, answered, results)).toBeLessThanOrEqual(TICK);
  });

  it("drops only the part of a slow tick past the 16 ms carry", async () => {
    // Every chunk takes 20 ms, 4 ms past the carry: a tick should last its
    // sleep plus those 4 ms, not its sleep plus all 20 (and the fake timers
    // round a wait under 1 ms up to 1).
    const { result, answered, results, advance } = await paced((k) => (k < 100 ? SLEEP : HALT), 20, () => 0);
    act(() => {
      void result.current.run();
    });
    await advance(10_000);
    expect(results).toHaveLength(101);
    const period = (answered[100] - answered[1]) / 99;
    expect(period).toBeGreaterThanOrEqual(20);
    expect(period).toBeLessThanOrEqual(TICK + 20 - 16 + 1);
  });

  it("starts each run's sleeps afresh", async () => {
    const { result, called, answered, advance } = await paced(
      (k) => (k === 5 ? STOP : k === 7 ? HALT : SLEEP),
      3,
      () => 2,
    );
    act(() => {
      result.current.run();
    });
    // On to the moment the first run ends, then straight into a second, so
    // no idle time could hide a timeline carried over.
    while (result.current.isRunning) await advance(1);
    act(() => {
      result.current.run();
    });
    await advance(1000);
    expect(called).toHaveLength(8);
    // The second run's first sleep (answer 6) waits at least in full.
    expect(called[7] - answered[6]).toBeGreaterThan(TICK);
  });

  it("a pause during a sleep ends the run", async () => {
    const { result, called, answered, advance } = await paced(() => SLEEP, 3, () => 1);
    act(() => {
      result.current.run();
    });
    // A few sleeps in, then on to the next answer: the drive is inside a wait.
    await advance(90);
    while (answered.length < called.length) await advance(1);
    const asked = called.length;
    act(() => {
      result.current.pause();
    });
    await advance(1000);
    expect(called).toHaveLength(asked);
    // The run ended the usual way: its steps landed on the counter.
    expect(result.current.stepCount).toBe(5 * asked);
    expect(result.current.isRunning).toBe(false);
  });

  it("input sent inside a sleep neither cuts it short nor starts a second drive", async () => {
    const { result, called, answered, advance } = await paced(() => SLEEP, 3, () => 1);
    act(() => {
      result.current.run();
    });
    await advance(90);
    while (answered.length < called.length) await advance(1);
    const asked = called.length;
    act(() => {
      result.current.pushStdin("w");
      result.current.resumeAfterInput();
    });
    await advance(500);
    expect(called.length - asked).toBeGreaterThanOrEqual(27);
    expect(called.length - asked).toBeLessThanOrEqual(33);
    expect(called[asked] - answered[asked - 1]).toBeGreaterThan(TICK - 5);
  });

  it("a run pressed again inside the paused run's sleep drives alone", async () => {
    const { result, called, answered, advance } = await paced(() => SLEEP, 3, () => 1);
    act(() => {
      result.current.run();
    });
    await advance(90);
    while (answered.length < called.length) await advance(1);
    const asked = called.length;
    act(() => {
      result.current.pause();
      result.current.run();
    });
    // One drive asks for about 30 chunks in 500 ms; two would ask for 60.
    await advance(500);
    expect(called.length - asked).toBeGreaterThanOrEqual(27);
    expect(called.length - asked).toBeLessThanOrEqual(33);
    expect(result.current.isRunning).toBe(true);
    // The paused run ended, and only its steps are on the counter so far.
    expect(result.current.stepCount).toBe(5 * asked);
  });

  it("a reset while the run's last chunk is out lands none of its steps", async () => {
    // A 50 ms chunk that stops at a breakpoint, not cancelled: the worker
    // finished it before the reset reached it. The reset lands 10 ms in.
    const { result, advance } = await paced(() => ({ ...STOP, hit_breakpoint: true }), 50, () => 0);
    act(() => {
      result.current.run();
    });
    await advance(10);
    act(() => {
      result.current.reset();
    });
    await advance(200);
    expect(result.current.stepCount).toBe(0);
  });

  describe("a machine replaced during a sleep", () => {
    const NAP: RunResultPayload = { ...STOP, sleep_ms: 100 };

    // Two sleeps in, then on to the next answer: the drive is inside a wait.
    async function intoWait() {
      const view = await paced(() => NAP, 3, () => 0);
      act(() => {
        view.result.current.run();
      });
      await view.advance(250);
      while (view.answered.length < view.called.length) await view.advance(1);
      return view;
    }

    it("a reset lands no steps afterwards", async () => {
      const { result, called, advance } = await intoWait();
      const asked = called.length;
      act(() => {
        result.current.reset();
      });
      await advance(1000);
      expect(result.current.stepCount).toBe(0);
      expect(called).toHaveLength(asked);
    });

    it("an assemble ends the old drive", async () => {
      const { result, called, advance } = await intoWait();
      await act(async () => {
        await result.current.assemble(HOSTED_SOURCE);
      });
      const asked = called.length;
      await advance(1000);
      expect(called).toHaveLength(asked);
      expect(result.current.stepCount).toBe(0);
    });

    it("a run pressed after an assemble drives the new program alone, counting from zero", async () => {
      const { result, called, advance } = await intoWait();
      await act(async () => {
        await result.current.assemble(HOSTED_SOURCE);
      });
      const asked = called.length;
      act(() => {
        result.current.run();
      });
      expect(result.current.isRunning).toBe(true);
      // One drive asks for about 10 chunks a second.
      await advance(1000);
      act(() => {
        result.current.pause();
      });
      await advance(200);
      const ran = called.length - asked;
      expect(ran).toBeGreaterThanOrEqual(9);
      expect(ran).toBeLessThanOrEqual(11);
      expect(result.current.stepCount).toBe(5 * ran);
    });

    it("a paused run's steps never land on the program assembled and run in its wait", async () => {
      const { result, called, advance } = await intoWait();
      act(() => {
        result.current.pause();
      });
      await act(async () => {
        await result.current.assemble(HOSTED_SOURCE);
      });
      const asked = called.length;
      act(() => {
        result.current.run();
      });
      await advance(1000);
      act(() => {
        result.current.pause();
      });
      await advance(200);
      expect(result.current.stepCount).toBe(5 * (called.length - asked));
    });

    it("a save loaded in a sleep lets a Run pressed at once drive alone", async () => {
      const { result, called, advance } = await intoWait();
      act(() => {
        result.current.loadState("a");
      });
      const asked = called.length;
      act(() => {
        result.current.run();
      });
      expect(result.current.isRunning).toBe(true);
      // One drive asks for about 10 chunks a second.
      await advance(1000);
      act(() => {
        result.current.pause();
      });
      await advance(200);
      const ran = called.length - asked;
      expect(ran).toBeGreaterThanOrEqual(9);
      expect(ran).toBeLessThanOrEqual(11);
      expect(result.current.stepCount).toBe(5 * ran);
    });

    it("a step back while the run is on is refused, so the counter keeps the machine's steps", async () => {
      // Three steps by hand, then a run of two 5-step chunks that sleep and
      // one that stops at a breakpoint.
      const BREAK: RunResultPayload = { ...STOP, hit_breakpoint: true };
      const { result, fake, called, answered, advance } = await paced((k) => (k < 2 ? NAP : BREAK), 3, () => 0);
      for (let i = 0; i < 3; i++) {
        await act(async () => {
          result.current.step();
        });
      }
      act(() => {
        result.current.run();
      });
      await advance(150);
      while (answered.length < called.length) await advance(1);
      act(() => {
        fake.fire({ canStepBack: true });
      });
      act(() => {
        result.current.stepBack();
      });
      expect(fake.calls.stepBack).toBe(0);
      await advance(200);
      expect(result.current.isRunning).toBe(false);
      expect(result.current.stepCount).toBe(3 + 5 * called.length);
      act(() => {
        result.current.run();
      });
      await advance(200);
      expect(result.current.stepCount).toBe(3 + 5 * called.length);
    });
  });

  it("lets a pause land when no sleep has time left to wait", async () => {
    // Chunks that cost the 2 ms they sleep and answer in microtasks, as the
    // main-thread backend does: after the first sleep no wait is positive.
    const fake = makeBackend();
    const { result } = await fakeClock(fake);
    let calls = 0;
    fake.backend.runUntilBreak = () => {
      if (++calls > 5000) return Promise.reject(new Error("the run never gave the page a turn"));
      vi.advanceTimersByTime(2);
      return Promise.resolve({ runResult: { ...SLEEP, sleep_ms: 2 }, snapshot: fake.fire() });
    };
    const turn = () =>
      act(async () => {
        await new Promise((settle) => setImmediate(settle));
      });
    act(() => {
      result.current.run();
    });
    // The first sleep waits its 2 ms.
    await turn();
    vi.advanceTimersByTime(2);
    // The pause comes from the event loop, as a click does.
    setImmediate(() => {
      result.current.pause();
      vi.advanceTimersByTime(2);
    });
    for (let i = 0; i < 1000 && result.current.stepCount === 0; i++) await turn();
    expect(result.current.error).toBeNull();
    expect(calls).toBeLessThan(5000);
    expect(result.current.stepCount).toBe(5 * calls);
  });
});

describe("useEmulator reset", () => {
  it("clears execution state and calls the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.step();
    });
    act(() => {
      fake.fire({ stdoutDelta: "hi" });
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));
    expect(result.current.stdout).toBe("hi");

    await act(async () => {
      result.current.reset();
    });

    expect(result.current.stepCount).toBe(0);
    expect(result.current.stdout).toBe("");
    expect(result.current.stderr).toBe("");
    expect(result.current.currentLine).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.assemblyErrors).toEqual([]);
    expect(fake.calls.reset).toBe(1);
  });

  it("clears decoded instructions", async () => {
    const fake = makeBackend({ lineMapFlat: [], instructionCount: 3 });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(BARE_SOURCE);
    });
    expect(result.current.instructions).toHaveLength(3);

    await act(async () => {
      result.current.reset();
    });
    expect(result.current.instructions).toEqual([]);
  });

  it("clears assembly errors left by a failed assemble", async () => {
    const fake = makeBackend({
      assembleSuccess: false,
      assembleError: "nope",
      assembleErrorLine: 2,
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect(result.current.error).toBe("nope");

    await act(async () => {
      result.current.reset();
    });
    expect(result.current.error).toBeNull();
    expect(result.current.assemblyErrors).toEqual([]);
  });
});

describe("useEmulator loaded-program gating", () => {
  it("ignores step, stepBack, and run before any assemble", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    expect(result.current.programLoaded).toBe(false);

    act(() => {
      result.current.step();
      result.current.stepBack();
      result.current.run();
    });

    // Nothing reaches the backend: no garbage decode of zeroed memory, no
    // phantom step count.
    expect(fake.calls.step).toBe(0);
    expect(fake.calls.stepBack).toBe(0);
    expect(fake.calls.run).toEqual([]);
    expect(result.current.stepCount).toBe(0);
    expect(result.current.isRunning).toBe(false);
  });

  it("opens the gate on a successful assemble and closes it on a failed one", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect(result.current.programLoaded).toBe(true);

    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));

    // The next assemble fails. The backend wiped the machine for the
    // attempt, so the gate closes and the dead program's count goes.
    fake.cfg.assembleSuccess = false;
    fake.cfg.assembleError = "bad instruction";
    await act(async () => {
      await expect(result.current.assemble(HOSTED_SOURCE)).resolves.toBe(false);
    });
    expect(result.current.programLoaded).toBe(false);
    expect(result.current.stepCount).toBe(0);

    act(() => {
      result.current.step();
      result.current.run();
    });
    expect(fake.calls.step).toBe(1);
    expect(fake.calls.run).toEqual([]);
  });

  it("closes the gate on reset", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));

    await act(async () => {
      result.current.reset();
    });
    expect(result.current.programLoaded).toBe(false);
    expect(result.current.stepCount).toBe(0);

    act(() => {
      result.current.step();
      result.current.run();
    });
    expect(fake.calls.step).toBe(1);
    expect(fake.calls.run).toEqual([]);
  });

  it("reopens the gate when a saved machine state loads after a reset", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    await act(async () => {
      result.current.reset();
    });
    expect(result.current.programLoaded).toBe(false);

    await act(async () => {
      result.current.loadState("chk1");
    });
    await waitFor(() => expect(result.current.programLoaded).toBe(true));

    await act(async () => {
      result.current.step();
    });
    expect(fake.calls.step).toBe(1);
  });

  it("keeps the gate closed when the state load fails", async () => {
    const fake = makeBackend({ loadStateOk: false });
    const { result } = await mountLoaded(fake);
    await act(async () => {
      result.current.loadState("ghost");
    });
    expect(result.current.programLoaded).toBe(false);
  });

  it("tracks bookmark restores: open on success, closed on failure", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    await act(async () => {
      await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 1 });
    });
    expect(result.current.programLoaded).toBe(true);

    fake.cfg.assembleSuccess = false;
    fake.cfg.assembleError = "nope";
    await act(async () => {
      await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 1 });
    });
    expect(result.current.programLoaded).toBe(false);
  });
});

describe("useEmulator breakpoints", () => {
  it("toggles a breakpoint via the authoritative line map", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });

    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
    });
    expect(result.current.breakpoints.has(PROLOGUE_LINE)).toBe(true);
    expect(fake.calls.setBreakpoint).toEqual([CODE_BASE]);

    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
    });
    expect(result.current.breakpoints.has(PROLOGUE_LINE)).toBe(false);
    expect(fake.calls.clearBreakpoint).toEqual([CODE_BASE]);
  });

  it("toggles a breakpoint via index counting when the map is empty", async () => {
    const fake = makeBackend({ lineMapFlat: [], instructionCount: 3 });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(BARE_SOURCE);
    });

    act(() => {
      result.current.toggleBreakpoint(2);
    });
    expect(result.current.breakpoints.has(2)).toBe(true);
    expect(fake.calls.setBreakpoint).toEqual([CODE_BASE + 4]);
  });

  it("ignores a breakpoint on a line with no resolvable instruction", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });

    act(() => {
      // line 99 is past the end of the program; nothing maps to it.
      result.current.toggleBreakpoint(99);
    });
    expect(result.current.breakpoints.size).toBe(0);
    expect(fake.calls.setBreakpoint).toEqual([]);
  });

  it("keeps a dot on a line typed since the program was built, for the next build to judge", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });

    act(() => {
      expect(result.current.toggleBreakpoint(99, true)).toBe(true);
    });
    expect([...result.current.breakpoints]).toEqual([99]);
    expect(fake.calls.setBreakpoint).toEqual([]);
    act(() => {
      expect(result.current.toggleBreakpoint(99, true)).toBe(true);
    });
    expect(result.current.breakpoints.size).toBe(0);
  });

  it("keeps a dot set before the first assemble and arms it once the program assembles", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    // Nothing is assembled, so nothing resolves yet; the dot still shows.
    act(() => {
      result.current.toggleBreakpoint(10);
    });
    expect(result.current.breakpoints.has(10)).toBe(true);
    expect(fake.calls.setBreakpoint).toEqual([]);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect([...result.current.breakpoints]).toEqual([10]);
    expect(fake.calls.setBreakpoint).toEqual([CODE_BASE + 4]);
    expect(result.current.droppedBreakpoints).toEqual([]);
  });

  it("clears a dot set before assembling when it is clicked again", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      result.current.toggleBreakpoint(10);
    });
    act(() => {
      result.current.toggleBreakpoint(10);
    });
    expect(result.current.breakpoints.size).toBe(0);
  });

  it("names the dots an assemble dropped because nothing runs at or after them", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      // Line 8 is the `main:` label, which forward-resolves to the prologue;
      // line 20 is past the last instruction.
      result.current.toggleBreakpoint(20);
      result.current.toggleBreakpoint(8);
    });

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect([...result.current.breakpoints]).toEqual([8]);
    expect(fake.calls.setBreakpoint).toEqual([CODE_BASE]);
    expect(result.current.droppedBreakpoints).toEqual([20]);

    // The notice belongs to that assemble only.
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect(result.current.droppedBreakpoints).toEqual([]);
  });

  it("forwards address-based breakpoint set and clear to the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.setBreakpointAddress(0x401234);
    });
    expect(fake.calls.setBreakpoint).toEqual([0x401234]);

    await act(async () => {
      await result.current.clearBreakpointAddress(0x401234);
    });
    expect(fake.calls.clearBreakpoint).toEqual([0x401234]);
  });

  it("keeps a gutter dot's stop when an address clear names its instruction", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
    });
    await act(async () => {
      await result.current.clearBreakpointAddress(CODE_BASE);
    });
    expect(fake.calls.clearBreakpoint).toEqual([]);
  });

  // gdb sets a breakpoint again by name when the program restarts.
  it("hands the terminal's gdb b breakpoints the editor's assemble and every clear, not a terminal build", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    const labels = { assembled: vi.fn(async () => {}), cleared: vi.fn() };
    result.current.gdbLabels.current = labels;
    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
      await result.current.assembleForTool(HOSTED_SOURCE);
    });
    expect(labels.assembled).toHaveBeenCalledTimes(1);
    // The last gutter dot on an instruction takes its gdb b with it, as gdb's clear does.
    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
    });
    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
    });
    expect(labels.cleared.mock.calls).toEqual([[CODE_BASE]]);
    act(() => {
      result.current.clearAllBreakpoints();
    });
    expect(labels.cleared.mock.calls).toEqual([[CODE_BASE], []]);
  });
});

describe("useEmulator backend passthroughs", () => {
  it("setWindowSize forwards the pane's columns, then rows, to the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      result.current.setWindowSize(48, 43);
      result.current.setWindowSize(0, 0);
    });
    expect(fake.calls.setWindowSize).toEqual([[48, 43], [0, 0]]);
  });

  it("pushStdin forwards text to the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      result.current.pushStdin("input line");
    });
    expect(fake.calls.pushStdin).toEqual(["input line"]);
  });

  it("pushStdin carries the echo flag only when the caller asks for it", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      // A seed, then a line typed at the console's prompt.
      result.current.pushStdin("seeded\n");
      result.current.pushStdin("typed\n", true);
    });
    expect(fake.calls.pushStdin).toEqual(["seeded\n", "typed\n"]);
    expect(fake.calls.pushStdinInteractive).toEqual([undefined, true]);
  });

  it("remembers the stdin a run was given until an assemble or reset starts over", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    act(() => {
      result.current.pushStdin("3 4\n", true);
      result.current.pushStdin("q");
    });
    expect(result.current.stdinGiven()).toBe("3 4\nq");

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    expect(result.current.stdinGiven()).toBe("");

    act(() => {
      result.current.pushStdin("5\n");
    });
    act(() => {
      result.current.reset();
    });
    expect(result.current.stdinGiven()).toBe("");
  });

  it("keeps only the newest 100 KiB of a long session's stdin", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    act(() => {
      result.current.pushStdin("a".repeat(MAX_STDIN_BYTES));
      result.current.pushStdin("last\n");
    });
    const given = result.current.stdinGiven();
    expect(given).toHaveLength(MAX_STDIN_BYTES);
    expect(given.endsWith("last\n")).toBe(true);
  });

  it("readMemory asks the machine directly instead of the render cache", async () => {
    const fake = makeBackend({ memBytes: new Uint8Array([1, 2, 3, 4]) });
    const { result } = await mountLoaded(fake);
    await expect(result.current.readMemory(0x600000, 4)).resolves.toEqual(
      new Uint8Array([1, 2, 3, 4]),
    );
    expect(fake.calls.getMemory).toContainEqual([0x600000, 4]);
  });

  it("save/load/delete state forward the name and ignore an empty save name", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    act(() => {
      result.current.saveState("chk1");
    });
    act(() => {
      result.current.saveState("");
    });
    act(() => {
      result.current.loadState("chk1");
    });
    act(() => {
      result.current.deleteState("chk1");
    });

    expect(fake.calls.saveState).toEqual(["chk1"]);
    expect(fake.calls.loadState).toEqual(["chk1"]);
    expect(fake.calls.deleteState).toEqual(["chk1"]);
  });

  it("holds the console and the count of the moment the machine takes a save in a run, not those of the press", async () => {
    const fake = makeBackend({ runDeferred: true });
    const { result } = await mountAssembled(fake);
    let answer = () => {};
    fake.backend.saveState = () =>
      new Promise((resolve) => {
        answer = () => resolve(fake.fire({ frames: [70, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0] }));
      });
    act(() => void result.current.run());
    act(() => void fake.fire({ stdoutDelta: "one ", stdoutSeen: 4 }));
    act(() => void result.current.saveState("on its way"));
    act(() => void fake.fire({ stdoutDelta: "two ", stdoutSeen: 8 }));
    await act(async () => answer());
    act(() => void fake.fire({ stdoutDelta: "three ", stdoutSeen: 14 }));
    await act(async () => fake.triggerRun());
    expect(result.current.stdout).toBe("one two three ");
    await act(async () => void (await result.current.loadState("on its way")));
    expect([result.current.stdout, result.current.stepCount]).toEqual(["one two ", 70]);

    // An assemble that comes before the answer empties the console, not the save.
    act(() => void result.current.run());
    act(() => void result.current.saveState("and another program"));
    await act(async () => void (await result.current.assemble("nop")));
    await act(async () => answer());
    expect(result.current.stdout).toBe("");
    await act(async () => void (await result.current.loadState("and another program")));
    expect(result.current.stdout).toBe("one two ");
  });

  it("brings the step counter back with a loaded save", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);
    for (let i = 1; i <= 3; i++) {
      await act(async () => {
        result.current.step();
      });
      await waitFor(() => expect(result.current.stepCount).toBe(i));
    }
    act(() => {
      result.current.saveState("three");
    });
    for (let i = 4; i <= 5; i++) {
      await act(async () => {
        result.current.step();
      });
      await waitFor(() => expect(result.current.stepCount).toBe(i));
    }

    await act(async () => {
      result.current.loadState("three");
    });
    await waitFor(() => expect(result.current.stepCount).toBe(3));
  });

  it("putFilesBack hands the machine all the files in one message", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    const files: [string, Uint8Array][] = [["a", new Uint8Array([1])], ["b", new Uint8Array()]];
    act(() => result.current.putFilesBack(files));
    expect(fake.calls.putFilesBack).toEqual([files]);
    expect(result.current.vfsFiles).toEqual(["a", "b"]);
  });

  it("uploadVfsFile forwards path and data", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    const data = new Uint8Array([4, 2]);
    act(() => {
      result.current.uploadVfsFile("notes.bin", data);
    });
    expect(fake.calls.uploadVfsFile).toEqual([["notes.bin", data]]);
  });

  // One forwarding check for the three pass-through reads; the only logic
  // of the hub's own is unwrapping delete's { removed, snapshot } reply.
  it("forwards file reads, deletes and label lookups to the backend", async () => {
    const fake = makeBackend({
      readVfsBytes: new Uint8Array([7, 8, 9]),
      deleteVfsRemoved: false,
      resolveLabelValue: null,
    });
    const { result } = await mountLoaded(fake);
    let bytes: Uint8Array = new Uint8Array();
    let removed: boolean | undefined;
    let addr: number | null = 0;
    await act(async () => {
      bytes = await result.current.readVfsFile("notes.bin");
      removed = await result.current.deleteVfsFile("missing.bin");
      addr = await result.current.resolveLabel("ghost");
    });
    expect(Array.from(bytes)).toEqual([7, 8, 9]);
    expect(removed).toBe(false);
    expect(addr).toBeNull();
    expect(fake.calls.readVfsFile).toEqual(["notes.bin"]);
    expect(fake.calls.deleteVfsFile).toEqual(["missing.bin"]);
    expect(fake.calls.resolveLabel).toEqual(["ghost"]);
  });

  it("clearConsole empties the buffers and calls the backend", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    act(() => {
      fake.fire({ stdoutDelta: "x", stderrDelta: "y" });
    });
    expect(result.current.stdout).toBe("x");

    act(() => {
      result.current.clearConsole();
    });
    expect(result.current.stdout).toBe("");
    expect(result.current.stderr).toBe("");
    expect(fake.calls.clearConsole).toBe(1);
  });
});

describe("useEmulator memory cache", () => {
  it("returns a placeholder on a cache miss then the fetched bytes", async () => {
    const fake = makeBackend({ memBytes: new Uint8Array([9, 9, 9, 9]) });
    const { result } = await mountLoaded(fake);

    let first: Uint8Array = new Uint8Array();
    act(() => {
      first = result.current.getMemory(0x500000, 4);
    });
    expect(Array.from(first)).toEqual([0, 0, 0, 0]);

    await waitFor(() => {
      const cached = result.current.getMemory(0x500000, 4);
      expect(Array.from(cached)).toEqual([9, 9, 9, 9]);
    });
    // A second read of the same range must not re-fetch.
    expect(fake.calls.getMemory.filter(([a]) => a === 0x500000)).toHaveLength(1);
  });
});

describe("useEmulator replay + bookmarks", () => {
  it("restoreBookmark assembles, pushes stdin, then steps to the saved count", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.restoreBookmark({
        source: HOSTED_SOURCE,
        args: "1 2",
        stdin: "in",
        stepCount: 2,
      });
    });

    expect(fake.calls.assemble).toEqual([[HOSTED_SOURCE, ["1", "2"]]]);
    expect(fake.calls.pushStdin).toEqual(["in"]);
    expect(fake.calls.step).toBe(2);
    await waitFor(() => expect(result.current.stepCount).toBe(2));
  });

  // A machine that runs to the count a run is given, unless it stops before.
  function makeRunner(stop: Partial<RunResultPayload> = {}) {
    const fake = makeBackend();
    fake.backend.runUntilBreak = (steps, until) => {
      fake.calls.run.push(steps);
      fake.calls.until.push(until);
      const runResult = { pc: CODE_BASE, halted: false, steps_executed: steps, hit_breakpoint: false, error: null, ...stop };
      return Promise.resolve({ runResult, snapshot: fake.fire({ halted: runResult.halted }) });
    };
    return fake;
  }

  it("restoreBookmark goes to its last five steps in one run, past breakpoints and sleeps", async () => {
    const fake = makeRunner();
    const { result } = await mountLoaded(fake);
    await act(async () => {
      const verdict = await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 705 });
      expect(verdict).toEqual({ success: true, stepped: 705 });
    });
    expect(fake.calls).toMatchObject({ run: [700], until: [{ through: true }], step: 5, stepBack: 0 });
    expect(result.current.stepCount).toBe(705);
  });

  it.each([
    ["its end", { halted: true, steps_executed: 7 }, 7, 2],
    // A machine that makes no progress says so without a halt.
    ["an error", { error: "no progress", steps_executed: 1 }, 1, 1],
  ])("restoreBookmark goes no further than %s, and takes the last steps again", async (_, stop, stepped, again) => {
    const fake = makeRunner(stop);
    const { result } = await mountLoaded(fake);
    await act(async () => {
      const verdict = await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 60 });
      expect(verdict).toEqual({ success: true, stepped });
    });
    expect(fake.calls).toMatchObject({ run: [55], stepBack: again, step: again });
    expect(result.current.stepCount).toBe(stepped);
  });

  it("restoreBookmark takes no step more on a machine that was replaced while it took one back", async () => {
    for (const replace of [
      (hub: ReturnType<typeof useEmulator>) => void hub.reset(),
      (hub: ReturnType<typeof useEmulator>) => void hub.assemble(HOSTED_SOURCE),
    ]) {
      const fake = makeRunner({ halted: true, steps_executed: 7 });
      const { result, unmount } = await mountLoaded(fake);
      const settled = vi.fn();
      const { stepBack } = fake.backend;
      fake.backend.stepBack = () => {
        queueMicrotask(() => replace(result.current));
        return stepBack();
      };
      await act(async () => {
        void result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 60 }).then(settled);
      });
      expect(fake.calls).toMatchObject({ run: [55], step: 0, stepBack: 1 });
      expect(result.current).toMatchObject({ stepCount: 0, activity: "idle" });
      expect(settled).not.toHaveBeenCalled();
      unmount();
    }
  });

  it("restoreBookmark says how far it came when Pause stops it", async () => {
    const fake = makeRunner();
    const { result } = await mountLoaded(fake);
    let comeBack = () => {};
    fake.backend.runUntilBreak = () =>
      new Promise((resolve) => {
        const runResult = { pc: CODE_BASE, halted: false, steps_executed: 400, hit_breakpoint: false, error: null };
        comeBack = () => resolve({ runResult, snapshot: fake.fire() });
      });
    let verdict: unknown;
    await act(async () => {
      void result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 1_000 }).then((v) => (verdict = v));
    });
    expect(result.current).toMatchObject({ activity: "restoring", isRunning: true });
    act(() => result.current.pause());
    await act(async () => comeBack());
    expect(verdict).toEqual({ success: true, stepped: 400 });
    expect(result.current).toMatchObject({ activity: "paused", isRunning: false, stepCount: 400 });
    expect(fake.calls).toMatchObject({ step: 0, stepBack: 0, pause: 1 });
  });

  it("restoreBookmark stops early when a failed assemble blocks stepping", async () => {
    const fake = makeBackend({
      assembleSuccess: false,
      assembleError: "nope",
      assembleErrorLine: 4,
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 3 });
    });

    expect(result.current.error).toBe("nope");
    expect(result.current.assemblyErrors).toEqual([{ line: 4, message: "nope" }]);
    expect(fake.calls.pushStdin).toEqual([]);
    expect(fake.calls.step).toBe(0);
  });

  it("restoreBookmark halts the step loop when the program halts", async () => {
    const fake = makeBackend({
      stepResult: { pc: CODE_BASE, halted: true, error: null, outcome: "halted", exitCode: 0 },
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 5 });
    });

    expect(fake.calls.step).toBe(1);
    await waitFor(() => expect(result.current.stepCount).toBe(1));
  });

  it("restoreBookmark halts the step loop when the program waits on input", async () => {
    const fake = makeBackend({
      stepResult: { pc: CODE_BASE, halted: false, error: null, outcome: "waiting", exitCode: null },
    });
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.restoreBookmark({ source: HOSTED_SOURCE, stepCount: 5 });
    });

    expect(fake.calls.step).toBe(1);
  });
});

describe("useEmulator source-line helpers", () => {
  // These two exist so the disassembly decode reads the source ONCE per
  // assemble: re-splitting the buffer and re-running two regexes per
  // instruction cost ~930ms of blocked main thread on an 88 KB workspace and
  // 5.5s on a 200 KB one.
  const SOURCE = [
    "        .text",
    "main:                 // entry",
    "        mov x0, 1",
    "",
    "        ret           ; done",
  ].join("\n");

  it("strips comments and indentation once per line, indexed by editor line", () => {
    expect(stripSourceLines(SOURCE)).toEqual([
      ".text",
      "main:",
      "mov x0, 1",
      "",
      "ret",
    ]);
  });

  it("indexes instruction text past blanks and label-only lines", () => {
    // .text is index 0, `mov x0, 1` index 1, `ret` index 2: the label and
    // the blank line emit nothing.
    expect(indexedInstructionText(stripSourceLines(SOURCE))).toEqual([
      ".text",
      "mov x0, 1",
      "ret",
    ]);
  });
});

describe("useEmulator breakpoint re-anchoring", () => {
  it("re-numbers stored gutter lines and drops the ones the mapper releases", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
      result.current.toggleBreakpoint(PROLOGUE_LINE + 1);
    });
    expect(result.current.breakpoints).toEqual(new Set([9, 10]));

    // The multi-file workspace re-numbers combined lines whenever a file
    // changes length; the playground hands the shift through here.
    act(() => {
      result.current.remapBreakpoints((line) => (line === 10 ? null : line + 5));
    });
    expect(result.current.breakpoints).toEqual(new Set([14]));
  });

  it("leaves the armed CPU addresses alone (the next assemble re-keys them)", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    act(() => {
      result.current.toggleBreakpoint(PROLOGUE_LINE);
    });
    expect(fake.calls.setBreakpoint).toEqual([CODE_BASE]);

    act(() => {
      result.current.remapBreakpoints((line) => line + 5);
    });
    // The program in memory is still the one that was assembled, so its
    // breakpoint stays armed at the same address; only the gutter moved.
    expect(result.current.breakpoints).toEqual(new Set([PROLOGUE_LINE + 5]));
    expect(fake.calls.setBreakpoint).toEqual([CODE_BASE]);
    expect(fake.calls.clearBreakpoint).toEqual([]);
  });
});

describe("useEmulator terminal builds", () => {
  it("keeps the editor's console across assembleForTool, and counts that program's steps from none", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    await act(async () => {
      await result.current.assemble(HOSTED_SOURCE);
    });
    act(() => {
      fake.fire({
        stdoutDelta: "sum = 12\n",
        stderrDelta: "warn\n",
        stdoutSeen: 9,
        stderrSeen: 5,
      });
    });
    act(() => {
      result.current.step();
    });
    await waitFor(() => expect(result.current.stepCount).toBe(1));
    expect(result.current.stdout).toBe("sum = 12\n");

    // `gcc foo.s` / `./foo` share the one machine, but the editor's session
    // is not theirs to erase.
    await act(async () => {
      await result.current.assembleForTool("mov x0, 1\nret");
    });
    // The build reset the machine, so its next snapshot restarts the display
    // counters at zero, which must re-anchor over the editor's scrollback,
    // never unprint it.
    act(() => {
      fake.fire({ stdoutSeen: 0, stderrSeen: 0 });
    });
    expect(result.current.stdout).toBe("sum = 12\n");
    expect(result.current.stderr).toBe("warn\n");
    expect(result.current.stepCount).toBe(0);
  });

  it("never flashes the editor's assemble button for a terminal build", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    let editorAssemble: Promise<boolean> | null = null;
    act(() => {
      editorAssemble = result.current.assemble(HOSTED_SOURCE);
    });
    // The editor's own assemble does own the button (the first one also
    // downloads the wasm, so the disabled "loading..." state is the point).
    expect(result.current.isAssembling).toBe(true);
    await act(async () => {
      await editorAssemble;
    });
    expect(result.current.isAssembling).toBe(false);

    let toolAssemble: Promise<unknown> | null = null;
    act(() => {
      toolAssemble = result.current.assembleForTool("mov x0, 1\nret");
    });
    expect(result.current.isAssembling).toBe(false);
    await act(async () => {
      await toolAssemble;
    });
  });
});

describe("useEmulator memory map", () => {
  it("exposes the address bands the backend read at load", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);
    expect(result.current.memoryRegions).toEqual([
      { name: ".data", start: 0x00600000, end: 0x00700000 },
      { name: "stack", start: 0x7f800000, end: 0x80000000 },
    ]);
  });

  it("reports an empty map on a wasm build without the export", async () => {
    const fake = makeBackend({ memoryRegions: [] });
    const { result } = await mountLoaded(fake);
    expect(result.current.isLoaded).toBe(true);
    expect(result.current.memoryRegions).toEqual([]);
  });
});

describe("useEmulator external calls", () => {
  it("anchors the marker on the call site while paused inside a libc call", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    // pc is the first trampoline word; the call came from the third mapped
    // instruction, editor line 11.
    act(() => {
      fake.fire({
        pc: toHex(TRAMPOLINE_PC),
        externalCall: { name: "printf", callSitePc: CODE_BASE + 8, callSiteLine: 11 },
      });
    });

    expect(result.current.pc).toBe(TRAMPOLINE_PC);
    expect(result.current.currentLine).toBe(11);
    expect(result.current.externalCall).toEqual({
      name: "printf",
      callSitePc: CODE_BASE + 8,
      callSiteLine: 11,
    });
  });

  it("leaves the marker off when the call site has no line", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    act(() => {
      fake.fire({
        pc: toHex(TRAMPOLINE_PC),
        externalCall: { name: "printf", callSitePc: 0x500000, callSiteLine: null },
      });
    });

    expect(result.current.currentLine).toBeNull();
    expect(result.current.externalCall?.name).toBe("printf");
  });

  it("ignores an external call while the program is running", async () => {
    const fake = makeBackend({ runDeferred: true });
    const { result } = await mountAssembled(fake);

    act(() => {
      result.current.run();
    });
    expect(result.current.isRunning).toBe(true);

    // A run passes through a call on every printf: the marker must stay on
    // the pc the run reports rather than snapping back to the call site.
    act(() => {
      fake.fire({
        pc: toHex(CODE_BASE + 8),
        externalCall: { name: "printf", callSitePc: CODE_BASE, callSiteLine: 9 },
      });
    });
    expect(result.current.externalCall).toBeNull();
    expect(result.current.currentLine).toBe(11);

    await act(async () => {
      fake.triggerRun();
    });
  });

  it("marks the call site when a run stops inside a library call", async () => {
    // The step guard or a pause lands on a trampoline word, and the run's
    // last snapshot arrives while the run is still on.
    const printf = { name: "printf", callSitePc: CODE_BASE + 8, callSiteLine: 11 };
    const fake = makeBackend({
      runDeferred: true,
      runSnapshot: { pc: toHex(TRAMPOLINE_PC), externalCall: printf },
    });
    const { result } = await mountAssembled(fake);

    act(() => {
      result.current.run();
    });
    await act(async () => {
      fake.triggerRun();
    });
    await waitFor(() => expect(result.current.isRunning).toBe(false));
    expect(result.current.externalCall).toEqual(printf);
    expect(result.current.currentLine).toBe(11);
  });

  it("marks the scanf line while the run waits for input inside it", async () => {
    const scanf = { name: "scanf", callSitePc: CODE_BASE + 4, callSiteLine: 10 };
    const fake = makeBackend({
      runSnapshot: { pc: toHex(TRAMPOLINE_PC), blocked: true, externalCall: scanf },
    });
    const { result } = await mountAssembled(fake);

    await act(async () => {
      result.current.run();
    });
    await waitFor(() => expect(result.current.blocked).toBe(true));
    expect(result.current.externalCall).toEqual(scanf);
    expect(result.current.currentLine).toBe(10);
  });

  it("leaves ip0 and ip1 out of the writes inside a call, and only there", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    act(() => {
      fake.fire({
        pc: toHex(TRAMPOLINE_PC),
        changedRegs: [16, 17, 30],
        externalCall: { name: "printf", callSitePc: CODE_BASE + 8, callSiteLine: 11 },
      });
    });
    expect([...result.current.changedRegs]).toEqual([30]);

    // The program's own write to x16 is a write like any other.
    act(() => {
      fake.fire({ pc: toHex(CODE_BASE + 8), changedRegs: [16] });
    });
    expect([...result.current.changedRegs]).toEqual([16]);
  });

  it("reports no call when the snapshot omits the field (older wasm)", async () => {
    const fake = makeBackend();
    const { result } = await mountAssembled(fake);

    act(() => {
      fake.fire({ pc: toHex(CODE_BASE + 8) });
    });
    expect(result.current.externalCall).toBeNull();
    expect(result.current.currentLine).toBe(11);

    // An unmapped pc with no context is still just an unmapped pc.
    act(() => {
      fake.fire({ pc: toHex(TRAMPOLINE_PC) });
    });
    expect(result.current.externalCall).toBeNull();
    expect(result.current.currentLine).toBeNull();
  });
});

describe("useEmulator terminal ownership", () => {
  it("drops wantsTerminal the moment the raw-mode program halts", async () => {
    const fake = makeBackend();
    const { result } = await mountLoaded(fake);

    act(() => {
      fake.fire({ wantsTerminal: true });
    });
    expect(result.current.wantsTerminal).toBe(true);

    // The emulator only ever SETS raw mode; nothing clears it on exit, so
    // without this the pane stays claimed until the next assemble.
    act(() => {
      fake.fire({ wantsTerminal: true, halted: true, exitCode: 0 });
    });
    expect(result.current.wantsTerminal).toBe(false);
  });
});
