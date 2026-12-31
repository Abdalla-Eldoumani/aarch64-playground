import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { EmulatorBackend } from "@/lib/emulator/backend";
import { WorkerClient, spawnEmulatorWorker } from "@/lib/worker/client";
import type { Request, Response, StateSnapshot } from "@/lib/worker/protocol";

function makeSnapshot(): StateSnapshot {
  return {
    frame: 1,
    registers: [],
    sp: "0x0000000080000000",
    pc: "0x0000000000400000",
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
  };
}

// The real worker's WASM needs a browser, so a mock Worker stands in and the
// client's message handling is tested on its own.
function makeMockWorker() {
  const listeners: Record<string, Array<(e: unknown) => void>> = {
    message: [],
    error: [],
  };
  const posted: Request[] = [];
  const w = {
    addEventListener: (type: string, fn: (e: unknown) => void) => {
      listeners[type] ??= [];
      listeners[type].push(fn);
    },
    removeEventListener: () => {},
    postMessage: (msg: Request) => {
      posted.push(msg);
    },
    terminate: vi.fn(),
    dispatchEvent: () => true,
    onmessage: null,
    onmessageerror: null,
    onerror: null,
  } as unknown as Worker;

  function fire<R>(response: Response<R>) {
    const ev = { data: response } as MessageEvent;
    listeners.message?.forEach((fn) => fn(ev));
  }

  function fail(error: { message?: string }) {
    listeners.error?.forEach((fn) => fn(error));
  }

  return { w, posted, fire, fail };
}

describe("WorkerClient", () => {
  test("serves every member of the backend interface", () => {
    // The check is tsc's: this line stops compiling when the interface
    // gains a member the client lacks.
    const backend = new WorkerClient(makeMockWorker().w) satisfies EmulatorBackend;
    expect(backend).toBeInstanceOf(WorkerClient);
  });

  // The worker moves its own epoch on these four kinds (emulator.worker.ts);
  // the page's count has to move on the same ones, as each is sent.
  test("moves its run epoch on each request that cancels a run", () => {
    const client = new WorkerClient(makeMockWorker().w);
    const moved = (send: () => unknown) => {
      const before = client.epoch;
      void send();
      return client.epoch - before;
    };
    expect(moved(() => client.assemble("ret"))).toBe(1);
    expect(moved(() => client.stepBack())).toBe(1);
    expect(moved(() => client.reset())).toBe(1);
    expect(moved(() => client.loadState("a"))).toBe(1);
    expect(moved(() => client.step())).toBe(0);
    expect(moved(() => client.runUntilBreak(10))).toBe(0);
    expect(moved(() => client.pause())).toBe(0);
    expect(moved(() => client.dispose())).toBe(1);
  });

  test("step request resolves with the matching ok response", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const promise = client.step();
    expect(posted).toHaveLength(1);
    const id = posted[0].id;
    fire({
      id,
      kind: "ok",
      value: {
        stepResult: {
          pc: 0x400000,
          halted: false,
          error: null,
          outcome: "advance",
          exitCode: null,
        },
        snapshot: makeSnapshot(),
      },
    });
    const result = await promise;
    expect(result.stepResult.halted).toBe(false);
    expect(result.stepResult.outcome).toBe("advance");
  });

  test("error response rejects the matching pending promise", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const promise = client.step();
    const id = posted[0].id;
    fire({ id, kind: "error", message: "wasm trap" });
    await expect(promise).rejects.toThrow("wasm trap");
  });

  test("two requests resolve independently and in order", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const a = client.runUntilBreak(1000);
    const b = client.step();
    expect(posted).toHaveLength(2);
    fire({
      id: posted[1].id,
      kind: "ok",
      value: {
        stepResult: { pc: 4, halted: false, error: null, outcome: "advance", exitCode: null },
        snapshot: makeSnapshot(),
      },
    });
    fire({
      id: posted[0].id,
      kind: "ok",
      value: {
        runResult: {
          pc: 8,
          halted: true,
          steps_executed: 100,
          hit_breakpoint: false,
          error: null,
        },
        snapshot: makeSnapshot(),
      },
    });
    const stepResult = await b;
    const runResult = await a;
    expect(stepResult.stepResult.pc).toBe(4);
    expect(runResult.runResult.steps_executed).toBe(100);
  });

  test("dispose terminates the worker and drops pending requests unsettled", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const settled = vi.fn();
    client.step().then(settled, settled);
    client.dispose();
    // A reply already on its way finds no request to settle.
    fire({ id: posted[0].id, kind: "ok", value: null });
    await new Promise((later) => setTimeout(later, 0));
    expect(w.terminate).toHaveBeenCalledTimes(1);
    expect(settled).not.toHaveBeenCalled();
  });

  test("heartbeat fans out to every subscriber", async () => {
    const { w, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const a = vi.fn();
    const b = vi.fn();
    client.onSnapshot(a);
    client.onSnapshot(b);
    // a heartbeat answers no request, so its id never matches a pending one
    fire({ id: -1, kind: "heartbeat", snapshot: makeSnapshot() } as never);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
  });

  test("unsubscribing stops further snapshot delivery", async () => {
    const { w, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const cb = vi.fn();
    const off = client.onSnapshot(cb);
    fire({ id: -1, kind: "heartbeat", snapshot: makeSnapshot() } as never);
    off();
    fire({ id: -1, kind: "heartbeat", snapshot: makeSnapshot() } as never);
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test("ok response with embedded snapshot also fires subscribers", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const cb = vi.fn();
    client.onSnapshot(cb);
    const promise = client.step();
    fire({
      id: posted[0].id,
      kind: "ok",
      value: {
        stepResult: { pc: 4, halted: false, error: null, outcome: "advance", exitCode: null },
        snapshot: makeSnapshot(),
      },
    });
    await promise;
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test("ok response that IS a bare snapshot fires subscribers", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const cb = vi.fn();
    client.onSnapshot(cb);
    const promise = client.reset();
    fire({ id: posted[0].id, kind: "ok", value: makeSnapshot() });
    await promise;
    expect(cb).toHaveBeenCalledTimes(1);
  });

  test("each request gets a unique id that only goes up", async () => {
    const { w, posted } = makeMockWorker();
    const client = new WorkerClient(w);
    void client.step();
    void client.step();
    void client.step();
    const ids = posted.map((p) => p.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids[1]).toBeGreaterThan(ids[0]);
    expect(ids[2]).toBeGreaterThan(ids[1]);
  });

  test("response with an unknown id is dropped silently", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const promise = client.step();
    expect(() =>
      fire({
        id: 9999,
        kind: "ok",
        value: { stepResult: { pc: 0, halted: false, error: null, outcome: "advance", exitCode: null }, snapshot: makeSnapshot() },
      }),
    ).not.toThrow();
    fire({
      id: posted[0].id,
      kind: "ok",
      value: { stepResult: { pc: 4, halted: false, error: null, outcome: "advance", exitCode: null }, snapshot: makeSnapshot() },
    });
    await expect(promise).resolves.toBeDefined();
  });

  test("spawnEmulatorWorker returns null when Worker is unavailable", () => {
    const original = (globalThis as { Worker?: unknown }).Worker;
    delete (globalThis as { Worker?: unknown }).Worker;
    try {
      expect(spawnEmulatorWorker()).toBeNull();
    } finally {
      (globalThis as { Worker?: unknown }).Worker = original;
    }
  });

  test("spawnEmulatorWorker returns null when the Worker constructor throws", () => {
    // A strict CSP or a file:// preview refuses the worker at construction;
    // the caller then falls back to running the machine on the main thread.
    vi.stubGlobal(
      "Worker",
      vi.fn(() => {
        throw new Error("refused by the content security policy");
      }),
    );
    try {
      expect(spawnEmulatorWorker()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  test("error event rejects all pending promises with the event message", async () => {
    const { w } = makeMockWorker();
    const listeners: Record<string, Array<(e: unknown) => void>> = {};
    const monkey = w as unknown as {
      addEventListener: (t: string, fn: (e: unknown) => void) => void;
    };
    const orig = monkey.addEventListener;
    monkey.addEventListener = (t: string, fn: (e: unknown) => void) => {
      listeners[t] ??= [];
      listeners[t].push(fn);
      orig.call(w, t, fn);
    };
    const client = new WorkerClient(w);
    const a = client.step();
    const b = client.runUntilBreak(1);
    listeners.error?.forEach((fn) => fn({ message: "wasm crash" }));
    await expect(a).rejects.toThrow("wasm crash");
    await expect(b).rejects.toThrow("wasm crash");
  });
});

// The page is left, or the connection drops: the worker's script does not come.
describe("WorkerClient whose worker does not come", () => {
  const serverSays = vi.fn<() => Promise<{ status: number }>>();

  /** A worker that can be lost, and the ones made after it. */
  function makeClient() {
    const workers: ReturnType<typeof makeMockWorker>[] = [];
    const again = () => {
      const made = makeMockWorker();
      workers.push(made);
      return made.w;
    };
    return { client: new WorkerClient(again(), again), workers };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", serverSays.mockReset().mockResolvedValue({ status: 404 }));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("asks for another after a second and gives it what waits for an answer", async () => {
    const { client, workers } = makeClient();
    const started = client.init();
    workers[0].fail({});
    await vi.advanceTimersByTimeAsync(999);
    expect(workers).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(workers).toHaveLength(2);
    expect(workers[1].posted).toEqual(workers[0].posted);
    workers[1].fire({ id: workers[1].posted[0].id, kind: "ok", value: makeSnapshot() });
    await expect(started).resolves.toMatchObject({ frame: 1 });
    void client.step();
    expect(workers[1].posted).toHaveLength(2);
  });

  test("fails with the same words after ten seconds and four workers, though the script is gone from the server", async () => {
    const { client, workers } = makeClient();
    const heard = vi.fn();
    client.init().catch(heard);
    workers[0].fail({});
    for (const [n, pause] of [1_000, 3_000, 6_000].entries()) {
      await vi.advanceTimersByTimeAsync(pause);
      expect(heard).not.toHaveBeenCalled();
      workers[n + 1].fail({});
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(heard.mock.calls.map(([error]) => (error as Error).message)).toEqual(["worker error"]);
    expect(workers).toHaveLength(4);
    // A browser tells nobody where the script comes from, so nobody asks for it.
    expect(serverSays).not.toHaveBeenCalled();
  });

  test("does not start a worker again that throws, before its first answer or after it", async () => {
    for (const answers of [false, true]) {
      const { client, workers } = makeClient();
      if (answers) {
        const started = client.init();
        workers[0].fire({ id: workers[0].posted[0].id, kind: "ok", value: makeSnapshot() });
        await started;
      }
      const stepped = expect(client.step()).rejects.toThrow("wasm trap");
      workers[0].fail({ message: "wasm trap" });
      await vi.advanceTimersByTimeAsync(20_000);
      await stepped;
      expect(workers).toHaveLength(1);
      expect(serverSays).not.toHaveBeenCalled();
    }
  });

  test("starts no other once its owner is gone", async () => {
    const { client, workers } = makeClient();
    void client.init();
    workers[0].fail({});
    client.dispose();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(workers).toHaveLength(1);
  });
});

// A fresh client per call, so posted[0] is always this call's request.
function call(invoke: (c: WorkerClient) => Promise<unknown>) {
  const { w, posted, fire } = makeMockWorker();
  const client = new WorkerClient(w);
  const promise = invoke(client);
  return { posted, fire, promise };
}

describe("WorkerClient init", () => {
  test("posts an init request the first time and again after initialization", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const first = client.init();
    expect(posted[0].kind).toBe("init");
    fire({ id: posted[0].id, kind: "ok", value: makeSnapshot() });
    await first;

    const second = client.init();
    expect(posted).toHaveLength(2);
    expect(posted[1].kind).toBe("init");
    fire({ id: posted[1].id, kind: "ok", value: makeSnapshot() });
    await expect(second).resolves.toMatchObject({ frame: 1 });
  });
});

describe("WorkerClient protocol round-trips", () => {
  // Each method must post its own kind with its arguments on the wire; the
  // reply is only relayed. The methods that answer nothing resolve
  // undefined whatever the worker's ok carries.
  const data = new Uint8Array([4, 2]);
  const ROWS: Array<{
    name: string;
    invoke: (c: WorkerClient) => Promise<unknown>;
    wire: Record<string, unknown>;
    voidReply?: true;
  }> = [
    { name: "init", invoke: (c) => c.init(), wire: { kind: "init" } },
    { name: "assemble", invoke: (c) => c.assemble("mov x0, 1", ["alpha"]), wire: { kind: "assemble", source: "mov x0, 1", args: ["alpha"] } },
    { name: "step", invoke: (c) => c.step(), wire: { kind: "step" } },
    { name: "stepBack", invoke: (c) => c.stepBack(), wire: { kind: "stepBack" } },
    { name: "runUntilBreak", invoke: (c) => c.runUntilBreak(1234), wire: { kind: "runUntilBreak", maxSteps: 1234 } },
    { name: "runUntilBreak with a goal", invoke: (c) => c.runUntilBreak(500, { depth: 1, pc: 0x400020 }), wire: { kind: "runUntilBreak", maxSteps: 500, until: { depth: 1, pc: 0x400020 } } },
    { name: "record", invoke: (c) => c.record(), wire: { kind: "record" } },
    { name: "record around a step", invoke: (c) => c.record(90_000), wire: { kind: "record", around: 90_000 } },
    { name: "seek", invoke: (c) => c.seek(41), wire: { kind: "seek", step: 41 } },
    { name: "pause", invoke: (c) => c.pause(), wire: { kind: "pause" }, voidReply: true },
    { name: "reset", invoke: (c) => c.reset(), wire: { kind: "reset" } },
    { name: "closeStdin", invoke: (c) => c.closeStdin(), wire: { kind: "closeStdin" } },
    // These three relay the worker's ok value (null in practice) rather than
    // turning it into undefined.
    { name: "setSnapshotsPaused", invoke: (c) => c.setSnapshotsPaused(true), wire: { kind: "setSnapshotsPaused", paused: true } },
    { name: "setRealTime", invoke: (c) => c.setRealTime(true), wire: { kind: "setRealTime", on: true } },
    { name: "setWindowSize", invoke: (c) => c.setWindowSize(48, 43), wire: { kind: "setWindowSize", cols: 48, rows: 43 } },
    { name: "clearAllBreakpoints", invoke: (c) => c.clearAllBreakpoints(), wire: { kind: "clearAllBreakpoints" } },
    { name: "isRangeMapped", invoke: (c) => c.isRangeMapped(0x600000, 16), wire: { kind: "isRangeMapped", addr: 0x600000, len: 16 } },
    { name: "lint", invoke: (c) => c.lint("main:\n  ret"), wire: { kind: "lint", source: "main:\n  ret" } },
    { name: "m4Expand", invoke: (c) => c.m4Expand("define(a, x19)"), wire: { kind: "m4Expand", source: "define(a, x19)" } },
    { name: "tryBuild", invoke: (c) => c.tryBuild("bl far", true), wire: { kind: "tryBuild", source: "bl far", object: true } },
    { name: "memoryMap", invoke: (c) => c.memoryMap(), wire: { kind: "memoryMap" } },
    { name: "frameLayout", invoke: (c) => c.frameLayout(), wire: { kind: "frameLayout" } },
    // A redirect: no echo, so the worker takes the silent queue.
    { name: "pushStdin", invoke: (c) => c.pushStdin("hi"), wire: { kind: "pushStdin", text: "hi", interactive: false } },
    { name: "pushStdin at a prompt", invoke: (c) => c.pushStdin("42\n", true), wire: { kind: "pushStdin", text: "42\n", interactive: true } },
    { name: "takeStdout", invoke: (c) => c.takeStdout(), wire: { kind: "takeStdout" } },
    { name: "takeStderr", invoke: (c) => c.takeStderr(), wire: { kind: "takeStderr" } },
    { name: "getMemory", invoke: (c) => c.getMemory(0x1000, 8), wire: { kind: "getMemory", addr: 0x1000, len: 8 } },
    { name: "getSnapshot", invoke: (c) => c.getSnapshot(), wire: { kind: "getSnapshot" } },
    { name: "setBreakpoint", invoke: (c) => c.setBreakpoint(0x400010), wire: { kind: "setBreakpoint", addr: 0x400010 }, voidReply: true },
    { name: "clearBreakpoint", invoke: (c) => c.clearBreakpoint(0x400010), wire: { kind: "clearBreakpoint", addr: 0x400010 }, voidReply: true },
    { name: "saveState", invoke: (c) => c.saveState("chk1"), wire: { kind: "saveState", name: "chk1" } },
    { name: "loadState", invoke: (c) => c.loadState("chk1"), wire: { kind: "loadState", name: "chk1" } },
    { name: "deleteState", invoke: (c) => c.deleteState("chk1"), wire: { kind: "deleteState", name: "chk1" } },
    { name: "listStates", invoke: (c) => c.listStates(), wire: { kind: "listStates" } },
    { name: "uploadVfsFile", invoke: (c) => c.uploadVfsFile("notes.bin", data), wire: { kind: "uploadVfsFile", path: "notes.bin", data } },
    { name: "putFilesBack", invoke: (c) => c.putFilesBack([["a", data]]), wire: { kind: "putFilesBack", files: [["a", data]] } },
    { name: "listVfsFiles", invoke: (c) => c.listVfsFiles(), wire: { kind: "listVfsFiles" } },
    { name: "readVfsFile", invoke: (c) => c.readVfsFile("notes.bin"), wire: { kind: "readVfsFile", path: "notes.bin" } },
    { name: "deleteVfsFile", invoke: (c) => c.deleteVfsFile("notes.bin"), wire: { kind: "deleteVfsFile", path: "notes.bin" } },
    { name: "resolveLabel", invoke: (c) => c.resolveLabel("main"), wire: { kind: "resolveLabel", name: "main" } },
    { name: "clearConsole", invoke: (c) => c.clearConsole(), wire: { kind: "clearConsole" } },
    { name: "codeBase", invoke: (c) => c.codeBase(), wire: { kind: "codeBase" } },
    { name: "lineMap", invoke: (c) => c.lineMap(), wire: { kind: "lineMap" } },
  ];

  test.each(ROWS)("$name posts its request and settles on the matching reply", async (row) => {
    const { posted, fire, promise } = call(row.invoke);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject(row.wire);
    const reply = { relayed: row.name };
    fire({ id: posted[0].id, kind: "ok", value: row.voidReply ? null : reply });
    if (row.voidReply) await expect(promise).resolves.toBeUndefined();
    else await expect(promise).resolves.toBe(reply);
  });

  test("resolveLabel resolves null for an unknown label", async () => {
    const { posted, fire, promise } = call((c) => c.resolveLabel("ghost"));
    fire({ id: posted[0].id, kind: "ok", value: null });
    await expect(promise).resolves.toBeNull();
  });

  test("an ok response whose value is not a snapshot does not notify subscribers", async () => {
    const { w, posted, fire } = makeMockWorker();
    const client = new WorkerClient(w);
    const cb = vi.fn();
    client.onSnapshot(cb);
    const promise = client.codeBase();
    fire({ id: posted[0].id, kind: "ok", value: 0x400000 });
    await expect(promise).resolves.toBe(0x400000);
    expect(cb).not.toHaveBeenCalled();
  });
});
