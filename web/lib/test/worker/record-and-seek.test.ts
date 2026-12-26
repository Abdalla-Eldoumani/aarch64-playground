// The two requests of the drawn run, `record` and `seek`, over both backends
// and the real node build: the worker entry behind the client the page has, and
// the main thread where there is no worker. Every message is copied on its way,
// as between two threads. Run through the same acts, they give the same answers.
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickBackend, type EmulatorBackend } from "@/lib/emulator/backend";
import { readRecording } from "@/lib/emulator/recording";
import { WorkerClient } from "@/lib/worker/client";
import type { Request, StateSnapshot } from "@/lib/worker/protocol";

const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
vi.mock("@/lib/wasm/aarch64_emulator", () => ({
  default: async () => {},
  Emulator: wasm.Emulator,
  memoryMap: wasm.memoryMap,
}));

/** The worker entry as a Worker the client can talk to. */
async function startWorker(): Promise<Worker> {
  type Listener = (event: { data: unknown }) => void;
  let hearRequest: Listener = () => {};
  let hearReply: Listener = () => {};
  vi.stubGlobal("self", {
    addEventListener: (_: string, listener: Listener) => (hearRequest = listener),
    postMessage: (reply: unknown, transfer: Transferable[] = []) => {
      const data = structuredClone(reply, { transfer });
      setTimeout(() => hearReply({ data }), 0);
    },
  });
  vi.resetModules();
  await import("@/lib/worker/emulator.worker");
  return {
    addEventListener: (type: string, listener: Listener) => {
      if (type === "message") hearReply = listener;
    },
    postMessage: (request: Request) => {
      const data = structuredClone(request);
      setTimeout(() => hearRequest({ data }), 0);
    },
    terminate: () => {},
  } as unknown as Worker;
}

// Adds what it reads until it reads a 0.
const SOURCE = `.data
in:     .string "%d"
out:    .string "%d\\n"
.balign 4
n:      .word 0
.text
.global main
main:   stp     x29, x30, [sp, -16]!
        mov     w19, 0
top:    ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        ldr     x9, =n
        ldr     w9, [x9]
        cbz     w9, done
        add     w19, w19, w9
        ldr     x0, =out
        mov     w1, w19
        bl      printf
        b       top
done:   mov     w0, w19
        ldp     x29, x30, [sp], 16
        ret
`;
const LONG = ".text\n.global main\nmain:\n mov x9, 1\n lsl x9, x9, 18\ntop: subs x9, x9, 1\n b.ne top\n ret\n";

describe.each([
  ["the worker", async (): Promise<EmulatorBackend> => new WorkerClient(await startWorker())],
  ["the main thread", async () => pickBackend()],
])("record and seek on %s", (_, start) => {
  let backend: EmulatorBackend;
  let heard: StateSnapshot[] = [];
  beforeEach(async () => {
    backend = await start();
    heard = [];
    backend.onSnapshot((snapshot) => heard.push(snapshot));
    await backend.init();
  });
  afterEach(() => {
    backend.dispose();
    vi.unstubAllGlobals();
  });

  const recorded = async (around?: number) => readRecording((await backend.record(around))!);
  const latest = () => heard[heard.length - 1];

  it("answers nothing before there is a program, after one that does not build, and after a reset", async () => {
    expect([await backend.record(), await backend.seek(3)]).toEqual([null, null]);
    await backend.assemble("mvo x0, 1", []);
    expect([await backend.record(), await backend.seek(3)]).toEqual([null, null]);
    await backend.assemble(SOURCE, []);
    expect((await recorded()).end).toBe("input");
    await backend.reset();
    expect([await backend.record(), await backend.seek(3)]).toEqual([null, null]);
  });

  it("records with what the program was given so far, and goes to a step of that run", async () => {
    await backend.assemble(SOURCE, []);
    await backend.runUntilBreak(1_000_000);
    expect(latest().blocked).toBe(true);
    expect(await recorded()).toMatchObject({ end: "input", count: 5 });
    for (const text of ["5\n", "6\n", "0\n"]) {
      await backend.pushStdin(text, true);
      await backend.runUntilBreak(1_000_000);
    }
    expect(latest()).toMatchObject({ halted: true, exitCode: 11, stdoutSeen: 11 });
    const recording = await recorded();
    expect(recording).toMatchObject({ end: "exited", exitCode: 11 });

    // The second add: the step after it stands on the ldr of `out`.
    const adds = [...recording.lines.keys()].filter((i) => recording.lines[i] === 16);
    const step = recording.rans[adds[1] + 1];
    const landed = await backend.seek(step);
    expect(landed?.seekResult).toEqual({ step, error: null, error_line: null });
    expect(landed?.snapshot).toBe(latest());
    expect(BigInt(latest().registers[19])).toBe(11n);
    // 5, its sum and 6 are on the console; the page has them, so nothing comes.
    expect(latest()).toMatchObject({ halted: false, stdoutDelta: "", stdoutSeen: 6, canStepBack: true });

    // It goes on with the 0 it was given there the first time, and to the same end.
    const { runResult } = await backend.runUntilBreak(1_000_000);
    expect(runResult.halted || latest().blocked).toBe(true);
    if (!latest().halted) await backend.runUntilBreak(1_000_000);
    expect(latest()).toMatchObject({ halted: true, exitCode: 11, stdoutSeen: 11 });
  });

  it("moves the epoch for a seek and not for a recording, which leaves the machine where it stands", async () => {
    await backend.assemble(SOURCE, []);
    await backend.step();
    const { epoch } = backend;
    const before = heard.length;
    await backend.record();
    expect([backend.epoch, heard.length]).toEqual([epoch, before]);
    expect((await backend.step()).snapshot.registers[19]).toBe("0x0000000000000000");
    await backend.seek(1);
    expect(backend.epoch).toBe(epoch + 1);
  });

  it("ends a run that is on, and of two seeks makes the newer", async () => {
    await backend.assemble(LONG, []);
    const run = backend.runUntilBreak(1_000_000);
    const seeks = [backend.seek(300_000), backend.seek(40)];
    expect((await run).runResult.cancelled).toBe(true);
    expect((await Promise.all(seeks)).map((answer) => answer?.seekResult.step)).toEqual([undefined, 40]);
    expect(latest().pc).toBe(`0x${(0x400000 + 4 * 2).toString(16).padStart(16, "0")}`);
  });

  it("drops a recording and a seek of a program that another replaces", async () => {
    await backend.assemble(LONG, []);
    const asked = [backend.record(), backend.seek(500_000)];
    await backend.assemble(SOURCE, []);
    expect(await Promise.all(asked)).toEqual([null, null]);
    expect(await recorded()).toMatchObject({ end: "input", count: 5 });
    expect(latest().pc).toBe("0x0000000000400000");
  });

  it("knows the run again after a file, a step back and a named save", async () => {
    await backend.assemble(SOURCE, []);
    await backend.uploadVfsFile("a.txt", new Uint8Array([1]));
    await backend.pushStdin("5\n");
    await backend.runUntilBreak(1_000_000);
    const { ran } = await recorded();
    await backend.saveState("mine");
    await backend.pushStdin("0\n");
    await backend.runUntilBreak(1_000_000);
    expect((await recorded()).end).toBe("exited");
    await backend.loadState("mine");
    expect(await recorded()).toMatchObject({ end: "input", ran });
    expect((await backend.seek(4))?.snapshot).toMatchObject({ vfsFiles: ["a.txt"], savedStates: ["mine"] });
    await backend.deleteState("mine");
    await backend.deleteVfsFile("a.txt");
    expect((await backend.seek(4))?.snapshot.vfsFiles).toEqual([]);
    // Closed before the read it waited at: the run ends there.
    await backend.seek(ran);
    await backend.closeStdin();
    expect((await recorded()).end).not.toBe("input");
    await backend.stepBack();
    expect((await recorded()).end).toBe("input");
  });
});
