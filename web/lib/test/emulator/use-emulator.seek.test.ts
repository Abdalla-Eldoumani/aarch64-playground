// The hub's two functions for a run drawn whole: `seek`, which puts the
// machine at a step, and `record`. Over the main-thread backend and the real
// node build, with the answer to either held back where a test says so: what
// the page shows after each, and what an act that crosses one comes to.
import { createRequire } from "node:module";
import path from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readRecording } from "@/lib/emulator/recording";
import { useEmulator } from "@/lib/emulator/use-emulator";

const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
type Machine = InstanceType<typeof wasm.Emulator>;
const machines: Machine[] = [];

vi.mock("@/lib/emulator/emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/emulator")>();
  return {
    ...real,
    loadEmulator: async () => {
      const machine = new wasm.Emulator();
      machines.push(machine);
      return new real.EmulatorInstance(machine);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
    loadMemoryMap: async () => [],
  };
});

// While `held` is a list, a seek and a recording are sent once a test lets them
// go; while `answers` is one, a step's answer comes once a test lets it.
const sent = vi.hoisted(() => ({
  held: null as Array<() => void> | null,
  answers: null as Array<() => void> | null,
  kinds: [] as string[],
}));
vi.mock("@/lib/emulator/backend", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/backend")>();
  return {
    ...real,
    pickBackend: () => {
      const backend = real.pickBackend();
      for (const kind of ["step", "runUntilBreak", "pushStdin", "seek", "record"] as const) {
        const send = backend[kind].bind(backend) as (...args: unknown[]) => Promise<unknown>;
        const late = async (...args: unknown[]) => {
          if (sent.held && (kind === "seek" || kind === "record")) await new Promise<void>((go) => sent.held!.push(go));
          sent.kinds.push(kind);
          const answer = await send(...args);
          if (sent.answers && kind === "step") await new Promise<void>((go) => sent.answers!.push(go));
          return answer;
        };
        Object.assign(backend, { [kind]: late });
      }
      return backend;
    },
  };
});

beforeEach(() => {
  Object.assign(sent, { held: null, answers: null, kinds: [] });
  window.localStorage.setItem("aarch64-playground:backend", "main");
});
afterEach(() => {
  cleanup();
  for (const machine of machines.splice(0)) machine.free();
});

// Prints 1, 2 and 3, asks for a number, then stores through address 0.
const SOURCE = `.data
out:    .string "%d\\n"
in:     .string "%d"
.balign 4
n:      .word 0
.text
.global main
main:
        stp     x29, x30, [sp, -16]!
        mov     w19, 1
top:
        mov     w1, w19
        ldr     x0, =out
        bl      printf
        add     w19, w19, 1
        cmp     w19, 3
        b.le    top
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        mov     x9, 0
        str     x9, [x9]
        ldp     x29, x30, [sp], 16
        ret
`;
// 2 steps, then three passes of 9: mov, ldr, the bl's four, add, cmp and b.le.
const PASS = 9;
const PASSES_END = 2 + 3 * PASS;
/** Where the scanf has found nothing: two ldr, and the bl's four. */
const READ = PASSES_END + 2 + 4;
/** Its second go, the mov, and the store that faults. */
const END = READ + 3;

async function mount(source = SOURCE) {
  const view = renderHook(() => useEmulator());
  await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
  await act(async () => void (await view.result.current.assemble(source)));
  expect(view.result.current.programLoaded).toBe(true);
  const hub = () => view.result.current;
  return {
    hub,
    seek: (step: number) => act(() => hub().seek(step)),
    run: () => act(async () => void (await hub().run())),
    x: (register: number) => Number(BigInt(hub().registers[register])),
  };
}

/** Lets what is held go, one after the other. */
const letGo = () =>
  act(async () => {
    const held = sent.held!;
    sent.held = null;
    for (const go of held) go();
    await new Promise((done) => setTimeout(done, 20));
  });

describe("the hub's seek", () => {
  it("shows the step it went to: counter, registers, line, console and what the machine does", async () => {
    const { hub, seek, run, x } = await mount();
    await run();
    expect(hub()).toMatchObject({ stepCount: READ, stdout: "1\n2\n3\n", activity: "waiting" });

    expect(await seek(2 + PASS)).toBe(2 + PASS);
    expect(hub()).toMatchObject({ stepCount: 2 + PASS, stdout: "1\n", activity: "idle", blocked: false, currentLine: 12 });
    expect(x(19)).toBe(2);
    expect(hub().replayFrames.map(({ stepCount }) => stepCount)).toEqual([2 + PASS]);

    // Forward again: the console gets what comes, once.
    await seek(2 + 2 * PASS);
    expect(hub()).toMatchObject({ stdout: "1\n2\n", currentLine: 12 });
    // At a read it asks, and past its end it stands there.
    expect(await seek(READ + 1_000)).toBe(READ);
    expect(hub()).toMatchObject({ stepCount: READ, stdout: "1\n2\n3\n", activity: "asking", currentLine: 20 });
    await seek(0);
    expect(hub()).toMatchObject({ stepCount: 0, stdout: "", canStepBack: false, currentLine: 9, activity: "idle" });
  });

  it("shows a fault at the step that makes it, and nowhere else", async () => {
    const { hub, seek, run } = await mount();
    await run();
    act(() => hub().pushStdin("8\n", true));
    await run();
    expect(hub()).toMatchObject({ stepCount: END, activity: "stopped" });
    const { error, assemblyErrors } = hub();
    expect(error).toMatch(/^line 22: /);

    await seek(END - 1);
    expect(hub()).toMatchObject({ error: null, assemblyErrors: [], activity: "idle", stdout: "1\n2\n3\n8\n" });
    await seek(END);
    expect(hub()).toMatchObject({ error, assemblyErrors, activity: "ended", stepCount: END });
    // Back, a step and a run go on from where the seek left it.
    await seek(4);
    await act(async () => hub().stepBack());
    expect(hub().stepCount).toBe(3);
    await act(async () => hub().step());
    expect(hub().stepCount).toBe(4);
    await run();
    expect(hub()).toMatchObject({ stepCount: END, error, stdout: "1\n2\n3\n8\n" });
  });

  it("holds what the student does meanwhile until it is there", async () => {
    const { hub, x } = await mount();
    sent.held = [];
    let landed: Promise<number | null>;
    act(() => {
      landed = hub().seek(2 + PASS);
      hub().step();
      hub().pushStdin("8\n", true);
      void hub().run();
    });
    await act(async () => {});
    expect(sent.kinds).toEqual([]);
    expect(hub().stepCount).toBe(0);
    await letGo();
    expect(await landed!).toBe(2 + PASS);
    expect(sent.kinds.slice(0, 4)).toEqual(["seek", "step", "pushStdin", "runUntilBreak"]);
    await waitFor(() => expect(hub().error).toMatch(/^line 22: /));
    // The input came before the read, so nothing waited: a step less.
    expect(hub()).toMatchObject({ stepCount: END - 1, stdout: "1\n2\n3\n8\n" });
    expect(x(19)).toBe(4);
  });

  it("ends a run that is on, whose answer changes nothing", async () => {
    const { hub } = await mount(".text\n.global main\nmain:\n nop\n b main\n");
    let run: Promise<string | null> | null = null;
    let landed: number | null = null;
    await act(async () => {
      run = hub().run();
      landed = await hub().seek(5);
    });
    await act(async () => void (await run));
    expect(landed).toBe(5);
    expect(hub()).toMatchObject({ stepCount: 5, activity: "idle", isRunning: false, error: null, currentLine: 5 });
  });

  it("is not overtaken by the answer of a step from before it", async () => {
    const { hub, seek } = await mount();
    sent.answers = [];
    act(() => hub().step());
    await seek(2 + PASS);
    await act(async () => sent.answers!.forEach((go) => go()));
    expect(hub()).toMatchObject({ stepCount: 2 + PASS, currentLine: 12 });
  });

  it("makes the newest of several, and none once another program is there", async () => {
    const { hub } = await mount();
    sent.held = [];
    let answers: Array<number | null> = [];
    const asked = [30, 20, 3].map((step) => hub().seek(step));
    await letGo();
    await act(async () => void (answers = await Promise.all(asked)));
    expect(answers).toEqual([null, null, 3]);
    expect(hub().stepCount).toBe(3);

    let late: Promise<number | null>;
    await act(async () => {
      late = hub().seek(20);
      await hub().assemble(SOURCE);
    });
    expect(await late!).toBeNull();
    expect(hub()).toMatchObject({ stepCount: 0, currentLine: 9, programLoaded: true });
  });

  it("has nowhere to go without a program", async () => {
    const { hub, seek } = await mount();
    act(() => hub().reset());
    expect(await seek(3)).toBeNull();
    expect(await hub().record()).toBeNull();
    expect(sent.kinds).toEqual([]);
  });
});

describe("the hub's record", () => {
  it("gives the run as it stands, on the input so far, and moves nothing", async () => {
    const { hub, run, seek } = await mount();
    const read = async (around?: number) => readRecording((await hub().record(around))!);
    expect(await read()).toMatchObject({ end: "input", ran: READ, count: 2 + 3 * 6 + 3 });
    expect(hub().stepCount).toBe(0);
    await run();
    act(() => hub().pushStdin("8\n", true));
    expect(await read()).toMatchObject({ end: "fault", ran: END, line: 22 });
    // Wherever the machine stands, it is the recording of the same run.
    await seek(4);
    expect(await read(4)).toMatchObject({ end: "fault", ran: END, first: 0 });
    expect(hub().stepCount).toBe(4);
  });

  it("comes to nothing after another program, and is not lost to a seek", async () => {
    const { hub, seek } = await mount();
    sent.held = [];
    const kept = hub().record();
    const held = sent.held;
    sent.held = null;
    await seek(6);
    held[0]();
    expect(readRecording((await kept)!).ran).toBe(READ);

    sent.held = [];
    const lost = hub().record();
    await act(async () => void (await hub().assemble(SOURCE)));
    await letGo();
    expect(await lost).toBeNull();
  });
});
