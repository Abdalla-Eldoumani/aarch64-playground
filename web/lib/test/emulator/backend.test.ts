import { afterEach, describe, expect, test, vi } from "vitest";

// Holder for the value `spawnEmulatorWorker` returns. The hoisted mock reads
// it lazily so each test decides whether a worker is "available".
const h = vi.hoisted(() => ({
  worker: null as unknown,
  // What the fake wrapper reports for the display counters. Null is the
  // older-wasm answer the wrapper gives when the export is missing.
  seen: { stdout: 12 as number | null, stderr: 3 as number | null },
  // The clobber note rows the fake wrapper drains; [] is also what an
  // older wasm build answers.
  notes: [] as number[],
  // The call stack numbers the fake wrapper reports; null is the older-wasm
  // answer.
  frames: null as number[] | null,
  // The last call's card numbers; null when the step ran no printf or
  // scanf, and from an older wasm build.
  callCard: null as number[] | null,
  // The files the fake program wrote since the wrapper was last asked.
  written: [] as [string, Uint8Array][],
  refused: [] as string[],
  putBack: [] as unknown[],
}));

vi.mock("@/lib/worker/client", () => ({
  spawnEmulatorWorker: () => h.worker,
}));
// Every seek here is one that a newer one overtook.
vi.mock("@/lib/emulator/run-recorder", () => ({ keepRun: () => ({ seek: async () => "newer" }) }));

// A minimal fake wasm wrapper: runs never halt, so runUntilBreak only
// stops when a flag (pause, cap) says so. Only the members the backend
// touches during runUntilBreak/snapshot exist.
function fakeEmu() {
  return {
    runUntilBreak: (max: number) => ({
      pc: 0x400000,
      halted: false,
      steps_executed: max,
      hit_breakpoint: false,
      error: null,
    }),
    isBlocked: () => false,
    isHalted: () => false,
    getAllRegisters: () => ({ gpr: [], sp: "0", pc: "0", nzcv: 0 }),
    getFpRegisters: () => [],
    getVectorRegisters: () => [],
    getChangedRegisters: () => [],
    getChangedFpRegisters: () => [],
    getExitCode: () => null,
    canStepBack: () => false,
    takeStdout: () => "",
    takeStderr: () => "",
    stdoutSeen: () => h.seen.stdout,
    stderrSeen: () => h.seen.stderr,
    takeClobberNotes: () => h.notes,
    frames: () => h.frames,
    callCard: () => h.callCard,
    listVfsFiles: () => [],
    takeWrittenFiles: () => h.written.splice(0),
    takeRefusedFiles: () => h.refused.splice(0),
    putFilesBack: (files: unknown[]) => h.putBack.push(...files),
    assembleAndLoad: () => {
      h.written = [];
      return { success: true, instruction_count: 1 };
    },
    reset: () => {
      h.written = [];
    },
    loadState: () => {
      h.written = [];
      return true;
    },
    stepBack: () => {
      h.written = [];
      return { pc: 0, halted: false };
    },
    listStates: () => [],
    takeDirtyAddrs: () => [],
    wantsTerminal: () => false,
    hostCallContext: () => null,
  };
}

vi.mock("@/lib/emulator/emulator", () => ({
  loadEmulator: async () => fakeEmu(),
}));

import { pickBackend } from "@/lib/emulator/backend";

const BACKEND_KEY = "aarch64-playground:backend";

function setPref(value: string | null) {
  if (value === null) window.localStorage.removeItem(BACKEND_KEY);
  else window.localStorage.setItem(BACKEND_KEY, value);
}

// A sentinel standing in for a real WorkerClient; pickBackend returns it by
// reference when it chooses the worker path.
function workerSentinel() {
  return { onSnapshot: () => () => {}, assemble: () => {}, step: () => {} };
}

afterEach(() => {
  window.localStorage.clear();
  vi.restoreAllMocks();
  h.worker = null;
  h.seen = { stdout: 12, stderr: 3 };
});

describe("pickBackend", () => {
  test("returns the worker backend when one is available and no override is set", () => {
    const sentinel = workerSentinel();
    h.worker = sentinel;
    setPref(null);
    expect(pickBackend()).toBe(sentinel);
  });

  // The fake wrapper's counters (12 and 3) reach a snapshot only through
  // loadEmulator, so they prove the main-thread path drove the machine.
  test("force 'main' selects the main-thread backend and never spawns a worker", async () => {
    const sentinel = workerSentinel();
    h.worker = sentinel;
    setPref("main");
    const backend = pickBackend();
    expect(backend).not.toBe(sentinel);
    const snap = await backend.init();
    expect(snap.stdoutSeen).toBe(12);
  });

  test("falls back to the main-thread backend when no worker is available", async () => {
    h.worker = null;
    setPref(null);
    const snap = await pickBackend().init();
    expect(snap.stdoutSeen).toBe(12);
    expect(snap.stderrSeen).toBe(3);
  });

  test("the main-thread backend sends what a program wrote with whatever ends its run", async () => {
    setPref(null);
    const backend = pickBackend();
    const file: [string, Uint8Array] = ["best.sav", new Uint8Array([7])];
    expect(await backend.init()).not.toHaveProperty("writtenFiles");
    h.written = [file];
    expect((await backend.assemble("ret", [])).snapshot.writtenFiles).toEqual([file]);
    h.written = [file];
    expect((await backend.reset()).writtenFiles).toEqual([file]);
    expect(await backend.reset()).not.toHaveProperty("writtenFiles");
    // Neither may send the file as the older moment has it.
    h.written = [file];
    expect((await backend.loadState("early")).snapshot.writtenFiles).toEqual([file]);
    h.written = [file];
    expect((await backend.stepBack()).snapshot.writtenFiles).toEqual([file]);
    h.written = [file];
    expect((await backend.seek(3)).snapshot?.writtenFiles).toEqual([file]);
    expect(await backend.seek(3)).toEqual({ seekResult: "newer" });
    expect(await backend.init()).not.toHaveProperty("refusedFiles");
    h.refused = ["large.bin"];
    expect((await backend.init()).refusedFiles).toEqual(["large.bin"]);
  });

  test("force 'worker' uses the worker when one is available", () => {
    const sentinel = workerSentinel();
    h.worker = sentinel;
    setPref("worker");
    expect(pickBackend()).toBe(sentinel);
  });

  test("a throwing localStorage does not break selection", () => {
    const sentinel = workerSentinel();
    h.worker = sentinel;
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage denied");
    });
    expect(pickBackend()).toBe(sentinel);
  });
});

describe("MainThreadBackend pause parity", () => {
  test("a pause between chunks stops the loop like the worker's flag", async () => {
    setPref("main");
    const backend = pickBackend()!;
    await backend.init();
    // 100 chunks of 10k; pause lands during the first between-chunk yield.
    const run = backend.runUntilBreak(1_000_000);
    await backend.pause();
    const { runResult } = await run;
    expect(runResult.steps_executed).toBeLessThan(1_000_000);
  });

  test("dispose stops a run in progress at its next chunk", async () => {
    setPref("main");
    const backend = pickBackend()!;
    await backend.init();
    const run = backend.runUntilBreak(1_000_000);
    backend.dispose();
    const { runResult } = await run;
    // One 10k chunk ran before the loop's first yield saw the dispose.
    expect(runResult.steps_executed).toBe(10_000);
    expect(runResult.cancelled).toBe(true);
  });

  test("a fresh run clears the previous pause", async () => {
    setPref("main");
    const backend = pickBackend()!;
    await backend.init();
    const first = backend.runUntilBreak(1_000_000);
    await backend.pause();
    await first;
    // The next run must not inherit the stale flag: with the fake's
    // never-halting machine it runs its full budget.
    const { runResult } = await backend.runUntilBreak(30_000);
    expect(runResult.steps_executed).toBe(30_000);
  });
});

describe("MainThreadBackend display counters", () => {
  test("the snapshot carries the machine's counters when the wrapper reports them", async () => {
    setPref("main");
    const backend = pickBackend()!;
    const snap = await backend.init();
    expect(snap.stdoutSeen).toBe(12);
    expect(snap.stderrSeen).toBe(3);
  });

  test("an older wasm build leaves both keys off the snapshot entirely", async () => {
    h.seen = { stdout: null, stderr: null };
    setPref("main");
    const backend = pickBackend()!;
    const snap = await backend.init();
    // Absent, not zero: a zero would read as "the machine has printed
    // nothing" and unprint the whole transcript on the next snapshot.
    expect("stdoutSeen" in snap).toBe(false);
    expect("stderrSeen" in snap).toBe(false);
  });
});

describe("MainThreadBackend while it loads", () => {
  test("gives the emulator the files the page kept once it is there, as the worker does", async () => {
    setPref("main");
    const backend = pickBackend()!;
    const loaded = backend.init();
    await backend.putFilesBack([["kept.txt", new Uint8Array([1])]]);
    expect(h.putBack).toEqual([["kept.txt", new Uint8Array([1])]]);
    await loaded;
  });
});

describe("MainThreadBackend clobber notes", () => {
  test("the snapshot carries drained rows, and no key when there are none", async () => {
    setPref("main");
    h.notes = [9, 0, 16, 18];
    const withRows = await pickBackend()!.init();
    expect(withRows.clobberNotes).toEqual([9, 0, 16, 18]);
    h.notes = [];
    const without = await pickBackend()!.init();
    expect("clobberNotes" in without).toBe(false);
  });
});

describe("MainThreadBackend frames", () => {
  test("the snapshot carries the call stack numbers, and no key from an older wasm", async () => {
    setPref("main");
    h.frames = [7, 0, 0, 0, 1, 0, 0, 0, 0, 0];
    const withFrames = await pickBackend()!.init();
    expect(withFrames.frames).toEqual([7, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
    h.frames = null;
    const without = await pickBackend()!.init();
    expect("frames" in without).toBe(false);
  });
});

describe("MainThreadBackend call card", () => {
  test("the snapshot carries the last call's numbers, and no key when there are none", async () => {
    setPref("main");
    h.callCard = [1, 3, 0x400010, 2, 0, 0, 0, 0, 0, 0, 0];
    const withCard = await pickBackend()!.init();
    expect(withCard.callCard).toEqual([1, 3, 0x400010, 2, 0, 0, 0, 0, 0, 0, 0]);
    h.callCard = null;
    const without = await pickBackend()!.init();
    expect("callCard" in without).toBe(false);
  });
});
