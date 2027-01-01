// @vitest-environment node
// The worker entry itself, loaded against a fake wasm module and a fake
// worker scope: how it recovers from a dead instance and a failed download,
// how a machine-replacing request stands a running loop down, and what it
// answers to a request it does not know.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Request, StateSnapshot } from "@/lib/worker/protocol";

const wasm = vi.hoisted(() => {
  const state = {
    initCalls: 0,
    initFailures: 0,
    built: 0,
    /** What the next step() throws, once. */
    stepThrows: null as unknown,
    /** The files the program changed since the worker last asked. */
    written: [] as string[],
    /** The files it had no room for. */
    refused: [] as string[],
    /** The files put on the machine, and by which export. */
    put: [] as string[],
  };
  class FakeEmulator {
    constructor() {
      state.built++;
    }
    assemble_and_load() {
      state.written = [];
      return { success: true, instruction_count: 1 };
    }
    assemble_and_load_with_args() {
      return { success: true, instruction_count: 1 };
    }
    step() {
      if (state.stepThrows) {
        const e = state.stepThrows;
        state.stepThrows = null;
        throw e;
      }
      return { pc: 0x400004n, halted: false };
    }
    step_back() {
      state.written = [];
      return { pc: 0x400000n, halted: false };
    }
    // Never halts, so only a pause or a new epoch ends a run.
    run_until_break(steps: number) {
      return { pc: 0x400000n, halted: false, steps_executed: steps, hit_breakpoint: false };
    }
    reset() {
      state.written = [];
    }
    take_changed_files() {
      return state.written.splice(0);
    }
    take_refused_files() {
      return state.refused.splice(0);
    }
    read_vfs_file(name: string) {
      return new TextEncoder().encode(`what ${name} holds`);
    }
    upload_vfs_file(name: string) {
      state.put.push(`upload ${name}`);
    }
    put_back_vfs_file(name: string) {
      state.put.push(`put back ${name}`);
    }
    load_state() {
      state.written = [];
      return true;
    }
    is_blocked() {
      return false;
    }
    steps_taken() {
      return 0;
    }
    get_all_registers() {
      return { gpr: [], sp: "0x0", pc: "0x0", nzcv: 0 };
    }
    get_changed_registers() {
      return new Uint8Array(0);
    }
    take_stdout() {
      return "";
    }
    take_stderr() {
      return "";
    }
    get_exit_code() {
      return undefined;
    }
    is_halted() {
      return false;
    }
    can_step_back() {
      return false;
    }
    list_vfs_files() {
      return [];
    }
    list_states() {
      return [];
    }
    take_dirty_addrs() {
      return new Uint32Array(0);
    }
  }
  const init = async () => {
    state.initCalls++;
    if (state.initFailures > 0) {
      state.initFailures--;
      throw new Error("failed to fetch the wasm");
    }
  };
  return { state, FakeEmulator, init };
});

vi.mock("@/lib/wasm/aarch64_emulator", () => ({
  default: wasm.init,
  Emulator: wasm.FakeEmulator,
  memoryMap: undefined,
}));

type Reply = { id: number; kind: string; value?: unknown; message?: string };
let posted: Reply[] = [];
let onMessage: ((event: { data: Request }) => Promise<void>) | null = null;

/** Send one request and wait for the worker's reply to it. */
async function send(request: Request): Promise<Reply> {
  const pending = onMessage!({ data: request });
  await vi.waitFor(() => expect(posted.some((r) => r.id === request.id)).toBe(true));
  await pending;
  return posted.find((r) => r.id === request.id)!;
}

beforeEach(async () => {
  Object.assign(wasm.state, { initCalls: 0, initFailures: 0, built: 0, stepThrows: null, written: [], refused: [], put: [] });
  posted = [];
  onMessage = null;
  vi.stubGlobal("self", {
    addEventListener: (type: string, fn: typeof onMessage) => {
      if (type === "message") onMessage = fn;
    },
    postMessage: (message: Reply) => {
      posted.push(message);
    },
  });
  // A fresh module per test: the worker keeps its machine in module scope.
  vi.resetModules();
  await import("@/lib/worker/emulator.worker");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the emulator worker", () => {
  it("sends what a program wrote once, also with whatever ends its run", async () => {
    const files = (reply: Reply) => {
      const value = reply.value as { snapshot?: StateSnapshot } & StateSnapshot;
      return (value.snapshot ?? value).writtenFiles?.map(([name, data]) => [name, new TextDecoder().decode(data)]);
    };
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    wasm.state.written = ["best.sav"];
    expect(files(await send({ id: 2, kind: "step" }))).toEqual([["best.sav", "what best.sav holds"]]);
    expect(files(await send({ id: 3, kind: "step" }))).toBeUndefined();
    wasm.state.written = ["best.sav"];
    expect(files(await send({ id: 4, kind: "assemble", source: "ret", args: [] }))).toHaveLength(1);
    wasm.state.written = ["best.sav"];
    expect(files(await send({ id: 5, kind: "reset" }))).toHaveLength(1);
    expect(files(await send({ id: 6, kind: "step" }))).toBeUndefined();
    // Neither may send the file as the older moment has it.
    wasm.state.written = ["best.sav"];
    expect(files(await send({ id: 7, kind: "loadState", name: "early" }))).toHaveLength(1);
    wasm.state.written = ["best.sav"];
    expect(files(await send({ id: 8, kind: "stepBack" }))).toHaveLength(1);
  });

  it("leaves it to the machine whether a copy the page held may still go on it, and says what it refused", async () => {
    const data = new Uint8Array([1]);
    wasm.state.refused = ["other.txt"];
    const { value } = await send({ id: 1, kind: "putFilesBack", files: [["copy.txt", data], ["other.txt", data]] });
    expect((value as StateSnapshot).refusedFiles).toEqual(["other.txt"]);
    await send({ id: 2, kind: "uploadVfsFile", path: "mine.txt", data });
    expect(wasm.state.put).toEqual(["put back copy.txt", "put back other.txt", "upload mine.txt"]);
  });

  it("answers init without downloading the wasm", async () => {
    const reply = await send({ id: 1, kind: "init" });
    expect(reply.kind).toBe("ok");
    expect(wasm.state.initCalls).toBe(0);
  });

  it("retries the download on the next request after a failed one", async () => {
    wasm.state.initFailures = 1;
    const failed = await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    expect(failed).toMatchObject({ kind: "error", message: "failed to fetch the wasm" });
    const retried = await send({ id: 2, kind: "assemble", source: "ret", args: [] });
    expect(retried.kind).toBe("ok");
    expect(wasm.state.initCalls).toBe(2);
    expect(wasm.state.built).toBe(1);
  });

  it("builds a fresh machine after a trap leaves the instance unusable", async () => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    wasm.state.stepThrows = new Error("unreachable executed");
    expect(await send({ id: 2, kind: "step" })).toMatchObject({ kind: "error" });
    // The run of the dead one is over with it.
    expect(await send({ id: 3, kind: "record" })).toMatchObject({ kind: "ok", value: "none" });
    expect(await send({ id: 4, kind: "seek", step: 1 })).toMatchObject({ kind: "ok", value: { seekResult: "none" } });
    expect((await send({ id: 5, kind: "assemble", source: "ret", args: [] })).kind).toBe("ok");
    expect(wasm.state.built).toBe(2);
  });

  it("keeps the machine after an ordinary error", async () => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    wasm.state.stepThrows = new Error("memory fault: the program tried to read 0x10");
    expect(await send({ id: 2, kind: "step" })).toMatchObject({ kind: "error" });
    await send({ id: 3, kind: "step" });
    expect(wasm.state.built).toBe(1);
  });

  it.each([
    ["assemble", { kind: "assemble", source: "ret", args: [] }],
    ["reset", { kind: "reset" }],
    ["loadState", { kind: "loadState", name: "a" }],
    ["stepBack", { kind: "stepBack" }],
  ] as const)("stands a running loop down when %s replaces the machine", async (_name, replace) => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    const run = onMessage!({ data: { id: 2, kind: "runUntilBreak", maxSteps: 50_000_000 } });
    // Let the run take a chunk or two before the machine is replaced.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await send({ id: 3, ...replace } as Request);
    await run;
    const reply = posted.find((r) => r.id === 2) as { value: { runResult: { cancelled?: boolean } } };
    expect(reply.value.runResult.cancelled).toBe(true);
  });

  it("does not stand a run down for a request that leaves the machine in place", async () => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    const run = onMessage!({ data: { id: 2, kind: "runUntilBreak", maxSteps: 50_000_000 } });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await send({ id: 3, kind: "getSnapshot" });
    await send({ id: 4, kind: "pause" });
    await run;
    const reply = posted.find((r) => r.id === 2) as { value: { runResult: { cancelled?: boolean } } };
    expect(reply.value.runResult.cancelled).toBeUndefined();
  });

  it("serves no frames to a wasm build that predates them", async () => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    const snapshot = (await send({ id: 2, kind: "getSnapshot" })).value as object;
    expect(snapshot).not.toHaveProperty("frames");
    expect(await send({ id: 3, kind: "frameLayout" })).toMatchObject({ kind: "ok", value: null });
  });

  it("passes the frames numbers and the layout on as plain arrays", async () => {
    const proto = wasm.FakeEmulator.prototype as unknown as Record<string, unknown>;
    proto.frames = () => new Float64Array([7, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
    proto.frame_layout = () => new Float64Array([0]);
    proto.frame_names = () => ["main"];
    try {
      await send({ id: 1, kind: "assemble", source: "ret", args: [] });
      const snapshot = (await send({ id: 2, kind: "getSnapshot" })).value as { frames?: number[] };
      expect(snapshot.frames).toEqual([7, 0, 0, 0, 1, 0, 0, 0, 0, 0]);
      expect((await send({ id: 3, kind: "frameLayout" })).value).toEqual({ numbers: [0], names: ["main"] });
    } finally {
      delete proto.frames;
      delete proto.frame_layout;
      delete proto.frame_names;
    }
  });

  it.each([
    ["step over or out", { depth: 2 }, [2, -1]],
    ["run to cursor", { pc: 0x400010 }, [-1, 0x400010]],
  ] as const)("runs a %s goal through run_to and stops when it is met", async (_name, until, args) => {
    const proto = wasm.FakeEmulator.prototype as unknown as Record<string, unknown>;
    const calls: number[][] = [];
    // Met on the third chunk: the loop must keep going until then, no further.
    proto.run_to = (steps: number, depth: number, pc: number) => {
      calls.push([depth, pc]);
      return { pc: 0x400010n, halted: false, steps_executed: steps, hit_breakpoint: false, reached: calls.length === 3 };
    };
    try {
      await send({ id: 1, kind: "assemble", source: "ret", args: [] });
      const reply = await send({ id: 2, kind: "runUntilBreak", maxSteps: 1_000_000, until });
      const { runResult } = reply.value as { runResult: { reached: boolean; bad_return: boolean; steps_executed: number } };
      expect(calls).toEqual([args, args, args]);
      expect(runResult).toMatchObject({ reached: true, bad_return: false, steps_executed: 30_000 });
    } finally {
      delete proto.run_to;
    }
  });

  it.each([
    ["stops at the first breakpoint or sleep", { depth: 0 }, 1],
    ["goes through both to its count for a bookmark", { through: true }, 6],
  ])("a run %s", async (_name, until, chunks) => {
    const proto = wasm.FakeEmulator.prototype as unknown as Record<string, unknown>;
    let calls = 0;
    proto.run_to = () => ({
      pc: 0x400010n,
      halted: false,
      steps_executed: 7,
      ...(++calls % 2 ? { hit_breakpoint: true } : { sleep_ms: 40 }),
    });
    try {
      await send({ id: 1, kind: "assemble", source: "ret", args: [] });
      const reply = await send({ id: 2, kind: "runUntilBreak", maxSteps: 42, until });
      const { runResult } = reply.value as { runResult: { steps_executed: number } };
      expect([calls, runResult.steps_executed]).toEqual([chunks, 7 * chunks]);
    } finally {
      delete proto.run_to;
    }
  });

  it("sets real time on a wasm build that has it, and answers ok on one that predates it", async () => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    expect(await send({ id: 2, kind: "setRealTime", on: true })).toMatchObject({ kind: "ok", value: null });
    const proto = wasm.FakeEmulator.prototype as unknown as Record<string, unknown>;
    const seen: Array<[unknown, boolean]> = [];
    proto.set_real_time = function (this: unknown, on: boolean) {
      seen.push([this, on]);
    };
    try {
      expect(await send({ id: 3, kind: "setRealTime", on: true })).toMatchObject({ kind: "ok", value: null });
      await send({ id: 4, kind: "setRealTime", on: false });
      expect(seen.map(([, on]) => on)).toEqual([true, false]);
      expect(seen[0][0]).toBeInstanceOf(wasm.FakeEmulator);
    } finally {
      delete proto.set_real_time;
    }
  });

  it("sets the window size, columns first, on a wasm build that has it, and answers ok on one that predates it", async () => {
    await send({ id: 1, kind: "assemble", source: "ret", args: [] });
    expect(await send({ id: 2, kind: "setWindowSize", cols: 48, rows: 43 })).toMatchObject({ kind: "ok", value: null });
    const proto = wasm.FakeEmulator.prototype as unknown as Record<string, unknown>;
    const seen: Array<[unknown, number, number]> = [];
    proto.set_window_size = function (this: unknown, cols: number, rows: number) {
      seen.push([this, cols, rows]);
    };
    try {
      expect(await send({ id: 3, kind: "setWindowSize", cols: 48, rows: 43 })).toMatchObject({ kind: "ok", value: null });
      await send({ id: 4, kind: "setWindowSize", cols: 0, rows: 0 });
      expect(seen.map(([, cols, rows]) => [cols, rows])).toEqual([[48, 43], [0, 0]]);
      expect(seen[0][0]).toBeInstanceOf(wasm.FakeEmulator);
    } finally {
      delete proto.set_window_size;
    }
  });

  it("answers an unknown request kind with an error naming it", async () => {
    const reply = await send({ id: 9, kind: "defragment" } as unknown as Request);
    expect(reply.kind).toBe("error");
    expect(reply.message).toContain("unknown request kind");
    expect(reply.message).toContain("defragment");
  });
});
