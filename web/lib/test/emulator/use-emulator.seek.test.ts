// The hub's two functions for a run drawn whole: `seek`, which puts the
// machine at a step, and `record`. Over the main-thread backend and the real
// node build, with the answer to either held back where a test says so: what
// the page shows after each, and what an act that crosses one comes to.
import { createRequire } from "node:module";
import path from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ranAt, readRecording, stepAt } from "@/lib/emulator/recording";
import type { Missed } from "@/lib/emulator/run-recorder";
import { useEmulator } from "@/lib/emulator/use-emulator";
import { made } from "@/lib/test/emulator/made";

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

const LOOP = ".text\n.global main\nmain:\n nop\n b main\n";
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
    /** The machine's own count, which the counter has to be. */
    taken: () => machines[0].steps_taken(),
    x: (register: number) => Number(BigInt(hub().registers[register])),
  };
}

/** Lets what is held go, one after the other. */
const letGo = () =>
  act(async () => {
    const held = sent.held!;
    sent.held = null;
    for (const go of held) go();
    await new Promise((done) => setTimeout(done, 40));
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
    expect(hub()).toMatchObject({ stepCount: READ, stdout: "1\n2\n3\n", activity: "waiting", currentLine: 20 });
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

    // A save that waits for the landing has the fault with it.
    await seek(4);
    sent.held = [];
    act(() => {
      void hub().seek(END);
      hub().saveState("there");
    });
    await letGo();
    await seek(4);
    expect(hub().error).toBeNull();
    await act(async () => void (await hub().loadState("there")));
    expect(hub()).toMatchObject({ error, assemblyErrors, stepCount: END });
  });

  it("saves the fault the machine has: a loaded save's, and none of a program before", async () => {
    const { hub, seek } = await mount();
    act(() => hub().pushStdin("8\n"));
    await seek(END);
    const { error, assemblyErrors } = hub();
    expect(error).toMatch(/^line 22: /);
    act(() => void hub().saveState("first"));
    await seek(4);
    await act(async () => void (await hub().loadState("first")));
    act(() => void hub().saveState("again"));
    await seek(4);
    await act(async () => void (await hub().loadState("again")));
    expect(hub()).toMatchObject({ error, assemblyErrors, isHalted: true });

    await act(async () => void (await hub().assemble(".text\n.global main\nmain:\n mov w0, 0\n ret\n")));
    await act(async () => void (await hub().run()));
    act(() => void hub().saveState("clean"));
    await act(async () => void (await hub().loadState("clean")));
    expect(hub()).toMatchObject({ error: null, assemblyErrors: [], isHalted: true });
  });

  it("shows a stray return's card without a run before it, and says its note once", async () => {
    // The function it calls writes over the return address it saved.
    const stray = ".text\n.global main\nmain:\n stp x29, x30, [sp, -16]!\n mov x29, sp\n bl sub\n ldp x29, x30, [sp], 16\n ret\nsub:\n mov x9, 4\n str x9, [sp, 8]\n ret\n";
    const { hub, seek } = await mount(stray);
    const end = made(await seek(1_000));
    const { error, errorCard, notes } = hub();
    expect([errorCard?.cause, notes]).toEqual(["overwritten", []]);
    await seek(end - 1);
    await act(async () => hub().step());
    expect(hub()).toMatchObject({ error, errorCard, stepCount: end });
    const said = hub().notes;
    expect(said).toHaveLength(1);
    await seek(0);
    await seek(end);
    expect(hub()).toMatchObject({ error, errorCard, notes: said });
  });

  it("goes on from a read it came to once there is input, on that or on the run's own", async () => {
    const { hub, seek, run, taken } = await mount();
    await run();
    act(() => hub().pushStdin("8\n", true));
    await run();
    await seek(READ);
    expect(hub()).toMatchObject({ activity: "waiting", blocked: true });
    act(() => hub().pushStdin("5\n", true));
    expect(hub().activity).toBe("answered");
    act(() => hub().resumeAfterInput());
    await waitFor(() => expect(hub().activity).toBe("stopped"));
    expect(hub()).toMatchObject({ stepCount: END, stdout: "1\n2\n3\n5\n" });
    // The 8 is gone, from what a report says was typed too.
    expect(hub().stdinGiven()).toBe("5\n");
    // A run, and a step, take what it had there.
    await seek(READ);
    await run();
    expect(hub()).toMatchObject({ stepCount: END, stdout: "1\n2\n3\n5\n" });
    await seek(READ);
    await act(async () => hub().step());
    expect(hub()).toMatchObject({ stepCount: READ + 1, stdout: "1\n2\n3\n5\n" });
    expect(taken()).toBe(READ + 1);
  });

  it("waits at a read it came to from the question that a step was left with", async () => {
    const { hub, seek, run } = await mount();
    await run();
    await act(async () => hub().step());
    expect(hub().activity).toBe("asking");
    await seek(READ);
    expect(hub()).toMatchObject({ activity: "waiting", stepCount: READ });
  });

  it("drops the later input from what was typed once a file comes or goes", async () => {
    const { hub, seek, run } = await mount();
    for (const change of [() => hub().uploadVfsFile("a.txt", new Uint8Array([1])), () => hub().deleteVfsFile("a.txt")]) {
      await run();
      act(() => hub().pushStdin("8\n", true));
      await run();
      await seek(READ);
      expect(hub().stdinGiven()).toBe("8\n");
      await act(async () => void (await change()));
      expect(hub().stdinGiven()).toBe("");
    }
  });

  it("leaves the goal and the words of the stop before it behind", async () => {
    const { hub, seek } = await mount();
    await act(async () => void (await hub().runUntil(17)));
    const { stepCount, stopReason } = hub();
    expect(stopReason).toBe("reached line 17");
    await seek(3);
    await seek(stepCount);
    expect(hub()).toMatchObject({ stepCount, stopReason: null });

    // The goal asks for input on its way; what is typed after a seek is for a plain run.
    await act(async () => void hub().runUntil(21));
    expect(hub().activity).toBe("waiting");
    await seek(READ);
    act(() => hub().pushStdin("8\n", true));
    act(() => hub().resumeAfterInput());
    await waitFor(() => expect(hub().activity).toBe("stopped"));
    expect(hub()).toMatchObject({ stepCount: END, currentLine: 22 });
  });

  it("leaves the counter where the machine is, at a read that has nothing and after a miss", async () => {
    const { hub, seek, run, taken } = await mount();
    await run();
    for (let i = 0; i < 3; i++) await act(async () => hub().step());
    expect([hub().stepCount, taken()]).toEqual([READ, READ]);
    // The page's own step and the machine's count name the same moment.
    const recording = readRecording(made(await hub().record()));
    expect(stepAt(recording, READ)).toBe(recording.total);
    expect(ranAt(recording, recording.total!)).toBe(READ);
    // Its run was given more than is kept, and is on.
    act(() => hub().pushStdin("1".repeat(16 * 1024 * 1024)));
    expect(await seek(4)).toBe("unkept");
    expect(hub()).toMatchObject({ stepCount: READ, activity: "idle" });
    expect(await act(() => hub().record())).toBe("unkept");
  });

  it("ends a run it cannot follow with the counter where that had come to", async () => {
    const { hub, taken } = await mount(LOOP);
    act(() => hub().pushStdin("1".repeat(16 * 1024 * 1024)));
    let run: Promise<string | null> | null = null;
    await act(async () => {
      run = hub().run();
      await new Promise((done) => setTimeout(done, 30));
      expect(await hub().seek(4)).toBe("unkept");
      await run;
    });
    expect(taken()).toBeGreaterThan(0);
    expect(hub()).toMatchObject({ stepCount: taken(), isRunning: false });
  });

  it("holds what the student does meanwhile until it is there", async () => {
    const { hub, x } = await mount();
    sent.held = [];
    let landed: Promise<number | Missed>;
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
    const { hub } = await mount(LOOP);
    let run: Promise<string | null> | null = null;
    let landed: number | Missed | null = null;
    await act(async () => {
      run = hub().run();
      landed = await hub().seek(5);
    });
    await act(async () => void (await run));
    expect(landed).toBe(5);
    expect(hub()).toMatchObject({ stepCount: 5, activity: "idle", isRunning: false, error: null, currentLine: 5 });
  });

  it("takes Back, a save and a goal from where it lands", async () => {
    const { hub } = await mount();
    const late = async (act_: () => unknown) => {
      sent.held = [];
      act(() => {
        void hub().seek(2 + PASS);
        act_();
      });
      await letGo();
    };
    await late(() => hub().stepBack());
    expect(hub().stepCount).toBe(1 + PASS);
    // The page keeps the save's program at once, and the machine saves later.
    await late(() => expect(hub().saveState("there")).toMatchObject({ source: SOURCE }));
    expect(hub().savedStates).toEqual(["there"]);
    // Over the two lines before the call, and over it.
    let said: Promise<string | null>;
    await late(() => (said = hub().runUntil(17)));
    expect(await said!).toBe("reached line 17");
    expect(hub()).toMatchObject({ stepCount: 2 + PASS + 8, currentLine: 17 });
    await act(async () => void (await hub().loadState("there")));
    expect(hub()).toMatchObject({ stepCount: 2 + PASS, stdout: "1\n", currentLine: 12 });
  });

  it("drops the runs and steps that waited for the one before it, and keeps what was given", async () => {
    const { hub, seek, taken } = await mount(LOOP);
    sent.held = [];
    let run: Promise<string | null> | null = null;
    let goal: Promise<string | null> | null = null;
    let first: Promise<number | Missed>;
    act(() => {
      first = hub().seek(30_000);
      run = hub().run();
      goal = hub().runUntil("over");
      hub().step();
      void hub().seek(50);
    });
    await letGo();
    expect(await Promise.all([first!, run, goal])).toEqual(["newer", null, null]);
    expect(hub()).toMatchObject({ stepCount: 50, activity: "idle" });
    expect(taken()).toBe(50);

    // A gift goes to the step it was meant for, and the newer one goes from there.
    sent.held = [];
    let landings: Promise<Array<number | Missed>>;
    act(() => {
      const asked = [hub().seek(40)];
      hub().pushStdin("1\n");
      hub().uploadVfsFile("a.txt", new Uint8Array([1]));
      asked.push(hub().seek(70));
      void hub().run();
      asked.push(hub().seek(60));
      landings = Promise.all(asked);
    });
    await letGo();
    expect(await landings!).toEqual([40, "newer", 60]);
    expect([hub().stepCount, taken(), hub().activity]).toEqual([60, 60, "idle"]);
    // Given at 40, they are part of the run from there on.
    expect(sent.kinds.filter((kind) => kind === "pushStdin")).toHaveLength(1);
    expect([hub().stdinGiven(), hub().vfsFiles]).toEqual(["1\n", ["a.txt"]]);
    await seek(39);
    expect(hub().vfsFiles).toEqual([]);
  });

  it("stays where it lands when the student pauses the run that waits for it", async () => {
    const { hub, taken } = await mount(LOOP);
    sent.held = [];
    let run: Promise<string | null> | null = null;
    act(() => {
      void hub().seek(20);
      run = hub().run();
      hub().pushStdin("1\n");
      hub().pause();
    });
    await letGo();
    expect(await run).toBeNull();
    expect([hub().stepCount, taken(), hub().activity]).toEqual([20, 20, "idle"]);
    expect(sent.kinds).toEqual(["seek", "pushStdin"]);
  });

  it("drops all that waits for it once another program or a save is there", async () => {
    const { hub, taken } = await mount(LOOP);
    act(() => void hub().saveState("start"));
    for (const replace of [() => hub().assemble(LOOP), () => hub().loadState("start")]) {
      sent.kinds = [];
      let landed: Promise<number | Missed>;
      let run: Promise<string | null> | null = null;
      await act(async () => {
        landed = hub().seek(20_000);
        run = hub().run();
        hub().step();
        hub().pushStdin("1\n");
        await replace();
        await new Promise((done) => setTimeout(done, 40));
      });
      expect(await Promise.all([landed!, run])).toEqual(["changed", null]);
      expect([hub().stepCount, taken(), hub().activity]).toEqual([0, 0, "idle"]);
      expect(sent.kinds).toEqual(["seek"]);
    }
    // And what comes after goes at once.
    await act(async () => hub().step());
    expect(hub().stepCount).toBe(1);
  });

  it("goes on from a save, and from a bookmark, that is still on its way", async () => {
    const { hub, seek, taken } = await mount();
    await seek(9);
    act(() => void hub().saveState("nine"));
    await seek(3);
    await act(async () => {
      const [loaded, landed] = await Promise.all([hub().loadState("nine"), hub().seek(12)]);
      expect([loaded, landed]).toEqual([true, 12]);
    });
    expect([hub().stepCount, taken()]).toEqual([12, 12]);

    await act(async () => {
      const begun = new Promise<void>((go) => hub().onMove((by) => by === "restore" && go()));
      const restored = hub().restoreBookmark({ source: LOOP, stepCount: 900_000 });
      await begun;
      expect(await hub().seek(5)).toBe(5);
      expect(await restored).toMatchObject({ success: true });
    });
    expect([hub().stepCount, taken()]).toEqual([5, 5]);
  });

  it("keeps the counter from a bookmark whose last step answers later", async () => {
    const { hub, seek, taken } = await mount();
    const answers: Array<() => void> = (sent.answers = []);
    let restored: Promise<unknown>;
    act(() => void (restored = hub().restoreBookmark({ source: LOOP, stepCount: 20 })));
    await waitFor(() => expect(answers).toHaveLength(1));
    await seek(5);
    sent.answers = null;
    answers[0]();
    await act(async () => expect(await restored!).toMatchObject({ success: true }));
    expect([hub().stepCount, taken()]).toEqual([5, 5]);
  });

  it("leaves a save made during a run the count that the machine saved", async () => {
    const { hub, taken } = await mount(LOOP);
    await act(async () => {
      const run = hub().run();
      hub().saveState("on the way");
      expect(await hub().seek(5)).toBe(5);
      await run;
    });
    await act(async () => void (await hub().loadState("on the way")));
    expect(taken()).toBeGreaterThan(5);
    expect(hub().stepCount).toBe(taken());
  });

  it("does not stop a save of a terminal's build from being brought back", async () => {
    const { hub, taken } = await mount();
    await act(async () => void (await hub().assembleForTool(LOOP)));
    act(() => void hub().saveState("built"));
    await act(async () => void (await hub().assemble(SOURCE)));
    let label: () => void;
    const assembled = () => new Promise<void>((go) => (label = go));
    Object.assign(hub().gdbLabels, { current: { assembled } });
    await act(async () => {
      const loaded = hub().loadState("built");
      await waitFor(() => expect(label).toBeDefined());
      const landed = hub().seek(3);
      label();
      expect(await Promise.all([loaded, landed])).toEqual([true, "changed"]);
    });
    expect([hub().stepCount, taken()]).toEqual([0, 0]);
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
    let answers: Array<number | Missed> = [];
    const asked = [30, 20, 3].map((step) => hub().seek(step));
    await letGo();
    await act(async () => void (answers = await Promise.all(asked)));
    expect(answers).toEqual(["newer", "newer", 3]);
    expect(hub().stepCount).toBe(3);

    let late: Promise<number | Missed>;
    await act(async () => {
      late = hub().seek(20);
      await hub().assemble(SOURCE);
    });
    expect(await late!).toBe("changed");
    expect(hub()).toMatchObject({ stepCount: 0, currentLine: 9, programLoaded: true });
  });

  it("has nowhere to go without a program", async () => {
    const { hub, seek } = await mount();
    act(() => hub().reset());
    expect([await seek(3), await hub().record()]).toEqual(["none", "none"]);
    expect(sent.kinds).toEqual([]);
  });
});

describe("the hub's record", () => {
  it("gives the run as it stands, on the input so far, and moves nothing", async () => {
    const { hub, run, seek } = await mount();
    const read = async (around?: number) => readRecording(made(await hub().record(around)));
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
    expect(readRecording(made(await kept)).ran).toBe(READ);

    sent.held = [];
    const lost = hub().record();
    await act(async () => void (await hub().assemble(SOURCE)));
    await letGo();
    expect(await lost).toBe("changed");
  });
});
