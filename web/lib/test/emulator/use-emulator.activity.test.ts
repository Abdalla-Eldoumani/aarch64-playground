// What the hub says the machine is doing, walked through: every act of the
// student in every state, with messages from before the act still on their way.
// The machine here takes its requests and gives its answers in order, one at a
// time and only when the test says so, as a worker on a slow computer does. No
// clock decides anything.
import { useLayoutEffect, useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { Activity } from "@/lib/emulator/activity";
import type { EmulatorBackend } from "@/lib/emulator/backend";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
// The hub loads it with the first goal that ends, which no message here stands for.
import "@/lib/emulator/stop-reason";
import { useEmulator } from "@/lib/emulator/use-emulator";
import { useTerminalDrive } from "@/lib/playground/use-terminal-drive";
import type { TerminalProgramIO } from "@/lib/terminal/dispatch";
import { emptyStateSnapshot, type RunResultPayload, type StateSnapshot } from "@/lib/worker/protocol";

const h = vi.hoisted(() => ({ backend: undefined as unknown }));
vi.mock("@/lib/emulator/backend", () => ({ pickBackend: () => h.backend }));
vi.mock("@/lib/emulator/emulator", () => ({ detectHostedMode: () => Promise.resolve(true) }));

const SOURCE = "mov x0, 1\nret";
const BROKEN = "mvo x0, 1";
const BASE = 0x400000;

/** What the program does next: counts for ever, reads lines for ever, or stops. */
type Doing = "counts" | "reads" | "breaks" | "ends";

class SlowMachine {
  doing: Doing = "counts";
  /** The kinds of the requests, as they were sent. */
  sent: string[] = [];
  /** What each run was asked to stop at. */
  goals: unknown[] = [];
  /** The lines the program has read. */
  read: string[] = [];
  /** It has put the terminal in raw mode, as a game does. */
  isRaw = false;
  /** The save it loads was made at a read. */
  savedAtRead = false;
  private lines: string[] = [];
  private closed = false;
  private blocked = false;
  private halted = false;
  /** How each step taken back had left it, for the steps made again. */
  private undone: Array<{ blocked: boolean; halted: boolean }> = [];
  private frame = 0;
  private epoch = 0;
  private requests: Array<() => void> = [];
  private answers: Array<() => void> = [];
  private hear: (snapshot: StateSnapshot) => void = () => {};
  /** The run that is on; called with how it came back. */
  private back: ((result: Partial<RunResultPayload>) => void) | null = null;

  readonly backend = new Proxy({} as EmulatorBackend, {
    get: (_, kind: string) => {
      if (kind === "epoch") return this.epoch;
      if (kind === "onSnapshot") return (hear: typeof this.hear) => ((this.hear = hear), () => {});
      if (kind === "dispose") return () => void (this.epoch++, (this.requests = []), (this.answers = []));
      return (...args: unknown[]) => {
        if (["assemble", "stepBack", "reset", "loadState"].includes(kind)) this.epoch++;
        this.sent.push(kind);
        if (kind === "runUntilBreak") this.goals.push(args[1]);
        return new Promise((resolve) => {
          this.requests.push(() => this.take(kind, args[0], resolve));
        });
      };
    },
  });

  /** One message comes to where it goes: an answer to the page, else a request to the machine. */
  passOn(): boolean {
    const message = this.answers.shift() ?? this.requests.shift();
    message?.();
    return message !== undefined;
  }
  /** The machine takes all it was sent, and its answers stay on their way. */
  takeAll(): void {
    while (this.requests.length > 0) this.requests.shift()!();
  }
  /** The run that is on comes to what the program does now. */
  runTo(doing: Doing): void {
    this.doing = doing;
    this.go();
  }

  private take(kind: string, arg: unknown, resolve: (value: unknown) => void): void {
    const say = (value: unknown) => this.answers.push(() => resolve(value));
    const show = (value?: object) => {
      const snapshot = {
        ...emptyStateSnapshot(++this.frame),
        blocked: this.blocked,
        halted: this.halted,
        wantsTerminal: this.isRaw,
        canStepBack: true,
        // In main, one call deep.
        frames: [0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      };
      this.answers.push(() => {
        this.hear(snapshot);
        resolve(value ? { ...value, snapshot } : snapshot);
      });
    };
    const stepResult = { pc: BASE, halted: false, error: null, exitCode: null };
    if (["assemble", "reset", "loadState", "stepBack"].includes(kind)) {
      this.stop({ cancelled: true });
      if (kind === "stepBack") this.undone.push({ blocked: this.blocked, halted: this.halted });
      else [this.lines, this.undone] = [[], []];
      this.blocked = this.halted = false;
      if (kind !== "stepBack") this.closed = false;
      if (kind === "loadState") this.blocked = this.savedAtRead;
    }
    if (kind === "assemble") show({ result: { success: arg !== BROKEN, error: "no such instruction", instruction_count: 2 } });
    else if (kind === "loadState") show({ ok: true });
    else if (kind === "stepBack") show({ stepResult: { ...stepResult, outcome: "advance" } });
    else if (kind === "step") {
      Object.assign(this, this.undone.pop());
      this.readLine();
      show({ stepResult: { ...stepResult, outcome: this.blocked ? "waiting" : "advance" } });
    } else if (kind === "runUntilBreak") {
      this.back = (result) =>
        show({ runResult: { pc: BASE, halted: this.halted, steps_executed: 5, hit_breakpoint: false, error: null, ...result } });
      this.go();
    } else if (kind === "pause") {
      say(null);
      this.stop({});
    } else if (kind === "pushStdin") {
      this.lines.push(arg as string);
      this.blocked = false;
      show();
    } else if (kind === "closeStdin") {
      this.closed = true;
      this.blocked = false;
      show();
    } else if (["init", "reset", "uploadVfsFile"].includes(kind)) show();
    else say(kind === "codeBase" ? BASE : kind === "getMemory" ? new Uint8Array(8) : kind === "frameLayout" ? null : []);
  }
  private stop(result: Partial<RunResultPayload>): void {
    const back = this.back;
    this.back = null;
    back?.(result);
  }
  /** Reads a line where the program stands at a read, and waits when there is none to come. */
  private readLine(): void {
    if (!this.blocked && this.doing !== "reads") return;
    const line = this.lines.shift();
    if (line !== undefined) this.read.push(line);
    this.blocked = line === undefined && !this.closed;
  }
  private go(): void {
    if (!this.back) return;
    this.readLine();
    if (this.blocked) this.stop({});
    // What it does with a line takes a while, and other requests come between.
    else if (this.doing === "reads") this.requests.push(() => this.go());
    else if (this.doing === "breaks") this.stop({ hit_breakpoint: true });
    else if (this.doing === "ends") {
      this.halted = true;
      this.stop({});
    }
  }
}

/** The hub on such a machine, with a program in it, and the terminal's drive beside it. */
async function assembled(terminalTabActive = true) {
  const machine = new SlowMachine();
  h.backend = machine.backend;
  const launchModeRef = { current: "console" as const };
  const requestPane = vi.fn();
  const view = renderHook(() => {
    const hub = useEmulator();
    const hubRef = useRef(hub);
    useLayoutEffect(() => {
      hubRef.current = hub;
    });
    const drive = useTerminalDrive({
      machine: hubRef,
      wantsTerminal: hub.wantsTerminal,
      activity: hub.activity,
      stdout: hub.stdout,
      onMove: hub.onMove,
      launchModeRef,
      terminalTabActive,
      requestPane,
    });
    return { hub, drive };
  });
  const hub = () => view.result.current.hub;
  /** What the hub said after each message, until none is on its way. */
  const passAll = async () => {
    const said: Activity[] = [];
    for (let isLeft = true; isLeft; ) {
      await act(async () => void (isLeft = machine.passOn()));
      said.push(hub().activity);
    }
    return said;
  };
  await passAll();
  act(() => void hub().assemble(SOURCE));
  await passAll();
  expect(hub().programLoaded).toBe(true);
  /** The tabs the page has asked for since the last look. */
  const tabs = () => requestPane.mock.calls.splice(0).map(([tab]) => tab as string);
  return { machine, hub, passAll, tabs, drive: () => view.result.current.drive, unmount: view.unmount };
}
type Setup = Awaited<ReturnType<typeof assembled>>;

const answer = (hub: EmulatorState) => {
  hub.pushStdin("5\n", true);
  hub.resumeAfterInput();
};
const ACTS: Record<string, (hub: EmulatorState) => unknown> = {
  run: (hub) => hub.run(),
  input: answer,
  end: (hub) => {
    hub.closeStdin();
    hub.resumeAfterInput();
  },
  pause: (hub) => hub.pause(),
  step: (hub) => hub.step(),
  back: (hub) => hub.stepBack(),
  reset: (hub) => hub.reset(),
  assemble: (hub) => hub.assemble(SOURCE),
  load: (hub) => hub.loadState("a"),
  bookmark: (hub) => hub.restoreBookmark({ source: SOURCE, stepCount: 1_000 }),
};

/** Brings the hub to a state, by what a student does. */
const REACH: Record<Activity, (setup: Setup) => Promise<unknown>> = {
  idle: async () => {},
  built: async ({ hub, passAll }) => {
    act(() => void hub().assembleForTool(SOURCE));
    await passAll();
  },
  running: async ({ hub, passAll }) => {
    act(() => void hub().run());
    await passAll();
  },
  restoring: async ({ hub, passAll }) => {
    act(() => void hub().restoreBookmark({ source: SOURCE, stepCount: 1_000 }));
    await passAll();
  },
  waiting: async (setup) => {
    setup.machine.doing = "reads";
    await REACH.running(setup);
  },
  answered: async (setup) => {
    await REACH.waiting(setup);
    act(() => setup.hub().pushStdin("4\n"));
    await setup.passAll();
  },
  asking: async ({ machine, hub, passAll }) => {
    machine.doing = "reads";
    act(() => hub().step());
    await passAll();
  },
  paused: async (setup) => {
    await REACH.running(setup);
    act(() => setup.hub().pause());
    await setup.passAll();
  },
  stopped: async (setup) => {
    setup.machine.doing = "breaks";
    await REACH.running(setup);
  },
  ended: async (setup) => {
    setup.machine.doing = "ends";
    await REACH.running(setup);
  },
};

// Where the hub stands as each act is made, and once every message has come;
// a dot stands for the state it was in. A plus is one more run sent. "reads",
// "breaks" and "ends" are a run that has come to that when the act is made, and
// the page has not heard of it yet.
const WALK: Record<string, Record<keyof typeof ACTS, string>> = {
  idle: { run: "running running +", input: ". .", pause: ". .", step: ". .", back: ". ." },
  built: { run: "running running +", input: ". .", pause: ". .", step: "idle idle", back: "idle idle" },
  running: { run: ". .", input: ". .", pause: "paused paused", step: ". .", back: ". ." },
  "running, reads": { run: ". waiting", input: ". running +", pause: "paused asking", step: ". waiting", back: ". waiting" },
  "running, breaks": { run: ". stopped", input: ". stopped", pause: "paused paused", step: ". stopped", back: ". stopped" },
  "running, ends": { run: ". ended", input: ". ended", pause: "paused ended", step: ". ended", back: ". ended" },
  restoring: { run: ". .", input: ". .", pause: "paused paused", step: ". .", back: ". ." },
  "restoring, reads": { run: ". asking", input: ". idle", pause: "paused asking", step: ". asking", back: ". asking" },
  "restoring, ends": { run: ". ended", input: ". ended", pause: "paused ended", step: ". ended", back: ". ended" },
  waiting: { run: "running waiting +", input: "running running +", pause: "asking asking", step: "asking asking", back: "asking paused" },
  answered: { run: "running running +", input: "running running +", pause: "paused paused", step: ". .", back: ". ." },
  asking: { run: "running waiting +", input: ". paused", pause: ". .", step: ". .", back: ". paused" },
  paused: { run: "running running +", input: ". .", pause: ". .", step: "idle idle", back: "idle idle" },
  stopped: { run: "running running +", input: ". .", pause: ". .", step: "idle idle", back: "idle idle" },
  ended: { run: ". .", input: ". .", pause: ". .", step: ". .", back: "idle idle" },
};
// The end of the input answers a read as a line does. And whatever was on its
// way, another machine is another machine.
for (const row of Object.values(WALK)) {
  Object.assign(row, { end: row.input, reset: "idle idle", assemble: "idle idle", load: "idle idle", bookmark: "idle restoring +" });
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const isRun = (kind: string) => kind === "runUntilBreak";

describe.each(Object.keys(WALK))("the hub, %s", (where) => {
  const [state, on] = where.split(", ") as [Activity, Doing | undefined];

  /** In that state, with a look at the machine from before the act on its way. */
  async function reached() {
    const setup = await assembled();
    const { machine, hub } = setup;
    await REACH[state](setup);
    expect(hub().activity).toBe(state);
    act(() => hub().uploadVfsFile("a", new Uint8Array()));
    machine.takeAll();
    if (on) machine.runTo(on);
    // After the read, the breakpoint or the end it stands at, it counts for ever.
    machine.doing = "counts";
    const sent = machine.sent.length;
    return { ...setup, runs: () => machine.sent.slice(sent).filter(isRun).length };
  }

  it.each(Object.keys(ACTS))("%s", async (name) => {
    const { hub, passAll, runs } = await reached();
    const [now, then, more = ""] = WALK[where][name].split(" ").map((to) => (to === "." ? state : to));

    act(() => void ACTS[name](hub()));
    expect(hub().activity).toBe(now);
    const said = await passAll();
    expect(said.at(-1)).toBe(then);
    // It says nothing else on the way either.
    expect(said.filter((one) => one !== now && one !== then)).toEqual([]);
    expect(runs()).toBe(more.length);
    expect(hub()).toMatchObject({
      isRunning: ["running", "restoring", "answered"].includes(then),
      blocked: ["waiting", "asking"].includes(then),
    });
    if (["reset", "assemble"].includes(name)) {
      expect(hub()).toMatchObject({ stepCount: 0, programLoaded: name === "assemble", replayFrames: [] });
    }
  });

  it("nothing more once the student left the page", async () => {
    const { machine, hub, passAll, unmount } = await reached();
    const sent = machine.sent.length;
    unmount();
    act(() => hub().resumeAfterInput());
    await passAll();
    expect(machine.sent.slice(sent)).toEqual([]);
  });
});

/** Every way to choose `count` moments out of the first `of`, in order, one more than once too. */
const moments = (count: number, of: number, from = 0): number[][] =>
  count === 0 ? [[]] : Array.from({ length: of - from }, (_, i) => from + i).flatMap((at) => moments(count - 1, of, at).map((rest) => [at, ...rest]));

describe("an answer to something the student has moved on from", () => {
  const isStep = (kind: string) => kind === "step" || kind === "stepBack";

  it.each(["running", "restoring", "answered"] as const)("no step reaches a machine that is %s", async (state) => {
    const setup = await assembled();
    await REACH[state](setup);
    const sent = setup.machine.sent.length;
    act(() => {
      setup.hub().step();
      setup.hub().stepBack();
    });
    expect(setup.machine.sent.slice(sent).filter(isStep)).toEqual([]);
  });

  it.each(["step", "back"])("a %s counts on no machine that came after it", async (name) => {
    for (const next of ["reset", "assemble", "load"]) {
      const { hub, passAll, unmount } = await assembled();
      act(() => hub().step());
      await passAll();
      expect(hub().stepCount).toBe(1);
      act(() => {
        ACTS[name](hub());
        void ACTS[next](hub());
      });
      await passAll();
      // A loaded save that was never made here keeps the count there was.
      expect(hub(), next).toMatchObject({ stepCount: next === "load" ? 1 : 0, activity: "idle" });
      if (next !== "load") expect(hub().replayFrames).toEqual([]);
      unmount();
    }
  });

  it.each([
    ["a reset", (hub: EmulatorState) => hub.reset(), false],
    ["another assemble", (hub: EmulatorState) => hub.assemble(SOURCE), true],
  ] as const)("an assemble leaves the machine to %s, at any moment", async (_, next, isLoaded) => {
    for (const source of [SOURCE, BROKEN]) {
      for (let at = 0; at < 12; at++) {
        const { machine, hub, passAll, unmount } = await assembled();
        let didWork: boolean | undefined;
        act(() => void hub().assemble(source).then((worked) => (didWork = worked)));
        for (let i = 0; i < at; i++) await act(async () => void machine.passOn());
        const isUnderWay = didWork === undefined;
        const sent = machine.sent.length;
        act(() => void next(hub()));
        await passAll();
        if (isUnderWay) expect(didWork, `${source}, ${at}`).toBe(false);
        expect(hub(), `${source}, ${at}`).toMatchObject({ programLoaded: isLoaded, activity: "idle", error: null });
        expect(hub().instructions.length > 0).toBe(isLoaded);
        // The first one puts nothing in the place of the second's machine.
        expect(machine.sent.slice(sent).filter((kind) => kind === "reset" || kind === "assemble")).toHaveLength(1);
        unmount();
      }
    }
  });

  it.each(["reset", "assemble", "load"])("a step over runs nothing on the machine a %s put in place behind it", async (name) => {
    const { machine, hub, passAll } = await assembled();
    act(() => {
      hub().step();
      void hub().runUntil(1);
      void ACTS[name](hub());
    });
    await passAll();
    expect(machine.sent.filter(isRun)).toEqual([]);
    expect(hub().activity).toBe("idle");
  });

  it("a loaded save brings no program back to a machine that was reset", async () => {
    const { hub, passAll } = await assembled();
    act(() => {
      hub().loadState("a");
      hub().reset();
    });
    await passAll();
    expect(hub()).toMatchObject({ programLoaded: false, activity: "idle" });
  });

  it("a bookmark says nothing more once a reset took its place, at any moment", async () => {
    for (let at = 0; at < 24; at++) {
      const { machine, hub, passAll, unmount } = await assembled();
      const said = vi.fn();
      act(() => void hub().restoreBookmark({ source: SOURCE, stepCount: 1_000 }).then(said));
      for (let i = 0; i < at; i++) await act(async () => void machine.passOn());
      act(() => hub().reset());
      await passAll();
      expect(said, `${at}`).not.toHaveBeenCalled();
      expect(hub()).toMatchObject({ programLoaded: false, activity: "idle", stepCount: 0 });
      unmount();
    }
  });
});

describe("lines sent to a program that reads", () => {
  it("are read once each and in order, whatever messages are on their way", async () => {
    for (const at of moments(3, 8)) {
      const { machine, hub, passAll, unmount } = await assembled();
      machine.doing = "reads";
      act(() => void hub().run());
      for (let now = 0; now < 8; now++) {
        for (const line of at.keys()) {
          if (at[line] !== now) continue;
          act(() => {
            hub().pushStdin(`${line}`);
            hub().resumeAfterInput();
          });
        }
        await act(async () => void machine.passOn());
      }
      await passAll();
      expect({ at, read: machine.read, activity: hub().activity }).toEqual({ at, read: ["0", "1", "2"], activity: "waiting" });
      unmount();
    }
  }, 30_000);

  it("are read when one comes in the same task as the run's answer, any number of turns behind it", async () => {
    for (let turns = 0; turns < 24; turns++) {
      const { machine, hub, passAll, unmount } = await assembled();
      act(() => void hub().run());
      await passAll();
      const send = (line: string) => {
        hub().pushStdin(line);
        hub().resumeAfterInput();
      };
      // The run reads this one on its way, and comes back at the next read.
      act(() => send("1"));
      await passAll();
      machine.runTo("reads");
      machine.takeAll();
      await act(async () => {
        machine.passOn();
        for (let i = 0; i < turns; i++) await Promise.resolve();
        send("2");
      });
      await passAll();
      expect({ turns, read: machine.read, activity: hub().activity }).toEqual({ turns, read: ["1", "2"], activity: "waiting" });
      unmount();
    }
  });

  it("start no run of their own when the run that is on reads them", async () => {
    const { machine, hub, passAll } = await assembled();
    act(() => void hub().run());
    await passAll();
    act(() => answer(hub()));
    await passAll();
    machine.runTo("reads");
    await passAll();
    expect([machine.read.length, hub().activity]).toEqual([1, "waiting"]);
    expect(machine.sent.filter(isRun)).toHaveLength(1);
  });

  it("start nothing more once the student pressed pause, at any moment", async () => {
    for (const [first, second, pause] of moments(3, 9)) {
      const { machine, hub, passAll, unmount } = await assembled();
      machine.doing = "reads";
      act(() => void hub().run());
      let sent = 0;
      for (let now = 0; now < 9; now++) {
        for (const at of [first, second]) if (at === now) act(() => answer(hub()));
        if (now === pause) {
          act(() => hub().pause());
          sent = machine.sent.length;
        }
        await act(async () => void machine.passOn());
      }
      await passAll();
      const where = { first, second, pause };
      expect({ ...where, runs: machine.sent.slice(sent).filter(isRun) }).toEqual({ ...where, runs: [] });
      expect(["paused", "asking"]).toContain(hub().activity);
      unmount();
    }
  }, 30_000);

  it("a run that comes back after a newer one started does not end it", async () => {
    const { machine, hub, passAll } = await assembled();
    act(() => void hub().run());
    await passAll();
    act(() => hub().pause());
    machine.takeAll();
    act(() => void hub().run());
    const said = await passAll();
    expect(new Set(said)).toEqual(new Set(["running"]));
    // The paused run's steps are on the counter all the same.
    expect(hub().stepCount).toBe(5);
  });
});

// The drive looks at the hub every 32 ms. How many messages come between two
// looks is the computer's speed: from three looks a message to three messages
// a look.
describe.each([
  ["three looks for each message", ["look", "look", "look", "message"]],
  ["a look for each message", ["look", "message"]],
  ["three messages for each look", ["message", "message", "message", "look"]],
])("a program in the terminal, %s", (_, pace) => {
  /** A session whose program waits for a line, and the moments that follow, one at a time. */
  async function waiting() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const setup = await assembled();
    const { machine, hub, drive } = setup;
    let now = 0;
    const next = () =>
      act(async () => {
        if (pace[now++ % pace.length] === "message") machine.passOn();
        else await vi.advanceTimersByTimeAsync(32);
      });
    const pass = async (count: number) => {
      for (let i = 0; i < count; i++) await next();
    };
    const setForeground = vi.fn<TerminalProgramIO["setForeground"]>();
    const io = { write: () => {}, setForeground } as unknown as TerminalProgramIO;
    machine.doing = "reads";
    act(() => {
      drive().registerTermIO(io);
      void drive().driveForeground(io);
    });
    await pass(60);
    expect(hub().activity).toBe("waiting");
    const type = (text: string) => setForeground.mock.calls[0][0]!.pushInput(text);
    return { ...setup, pass, type };
  }

  it("reads three lines, each typed after the last answer, and keeps the terminal", async () => {
    const { machine, hub, drive, pass, type } = await waiting();
    for (const line of ["1", "2", "3"]) {
      act(() => type(`${line}\n`));
      await pass(60);
      expect(machine.read.at(-1)).toBe(`${line}\n`);
      expect(hub().activity).toBe("waiting");
    }
    expect(machine.read).toHaveLength(3);
    expect(drive().foregroundLive).toBe(true);
  });

  it("reads two lines typed at any two moments, and keeps the terminal", async () => {
    for (const [first, second] of moments(2, 9)) {
      const { machine, hub, drive, pass, type, unmount } = await waiting();
      await pass(first);
      act(() => type("1\n"));
      await pass(second - first);
      act(() => type("2\n"));
      await pass(100);
      expect(machine.read, `at ${first} and ${second}`).toEqual(["1\n", "2\n"]);
      expect(hub().activity).toBe("waiting");
      expect(drive().foregroundLive).toBe(true);
      unmount();
    }
  }, 30_000);

  it.each(["pause", "reset", "assemble", "load"])("runs nothing after a line and then %s, at any moment", async (name) => {
    for (let at = 0; at < 24; at++) {
      const { machine, hub, drive, pass, type, unmount } = await waiting();
      machine.doing = "counts";
      act(() => type("1\n"));
      await pass(at);
      act(() => void ACTS[name](hub()));
      const sent = machine.sent.length;
      await pass(60);
      expect(machine.sent.slice(sent).filter(isRun), `${at} moments after the line`).toEqual([]);
      expect(hub().activity).toBe(name === "pause" ? "paused" : "idle");
      expect(drive().foregroundLive).toBe(false);
      unmount();
    }
  }, 30_000);

  it("leaves a breakpoint right after an answer a stop", async () => {
    const { machine, hub, drive, pass, type } = await waiting();
    machine.doing = "breaks";
    act(() => type("1\n"));
    await pass(100);
    expect(hub().activity).toBe("stopped");
    expect(machine.sent.filter(isRun)).toHaveLength(2);
    expect(drive().foregroundLive).toBe(false);
  });

  it("goes on with a line though its pane went away right after", async () => {
    const { machine, hub, drive, pass, type } = await waiting();
    act(() => {
      type("1\n");
      drive().registerTermIO(null);
    });
    await pass(60);
    expect(machine.read).toEqual(["1\n"]);
    expect(hub().activity).toBe("waiting");
    expect(drive().foregroundLive).toBe(false);
  });
});

// A full-screen program puts the terminal in raw mode, which is how the page
// hears of one. Whether the terminal has it then goes by what it does, and by
// nothing else: it has a program that runs or stands at a read, and none that
// stands anywhere else.
const HAS_IT: Record<Activity, boolean> = {
  idle: false,
  built: false,
  running: true,
  restoring: false,
  waiting: true,
  answered: true,
  asking: true,
  paused: false,
  stopped: false,
  // Raw mode ends with the program.
  ended: false,
};

describe("the terminal and a full-screen program", () => {
  const look = (hub: EmulatorState) => hub.uploadVfsFile("a", new Uint8Array());
  /** The hub, with a terminal in front, behind another tab or not on the page, and a clock the test moves. */
  async function besideIt(isOpen = true, isInFront = isOpen) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const setup = await assembled(isInFront);
    const setForeground = vi.fn<TerminalProgramIO["setForeground"]>();
    const io = { write: vi.fn(), clear: vi.fn(), setForeground, sessionEnded: vi.fn() };
    const open = () => act(() => setup.drive().registerTermIO(io as unknown as TerminalProgramIO));
    if (isOpen) open();
    /** Every message comes, and the terminal looks a few times. */
    const time = async () => {
      for (let i = 0; i < 10; i++) {
        await setup.passAll();
        await act(() => vi.advanceTimersByTimeAsync(32));
      }
    };
    const pane = () => setForeground.mock.calls.findLast(([to]) => to)![0]!;
    return { ...setup, io, open, time, key: (text: string) => act(() => pane().pushInput(text)), cancel: () => act(() => pane().cancel()) };
  }
  type Beside = Awaited<ReturnType<typeof besideIt>>;

  describe.each([
    ["in front", true, true],
    ["behind another tab", true, false],
    ["not on the page", false, false],
  ])("the terminal %s", (_, isOpen, isInFront) => {
    it.each(Object.keys(HAS_IT) as Activity[])("%s", async (state) => {
      for (const isRaw of [true, false]) {
        const setup = await besideIt(isOpen, isInFront);
        const { machine, hub, drive, tabs, time, open } = setup;
        machine.isRaw = isRaw;
        await REACH[state](setup);
        act(() => void look(hub()));
        await time();
        const has = isRaw && HAS_IT[state];
        expect(drive().foregroundLive).toBe(has && isOpen);
        // Raw mode brings the terminal's tab forward, once, and a read in the
        // console's program the console's.
        const isAtRead = ["waiting", "answered", "asking"].includes(state);
        expect(tabs()).toEqual(isRaw && state !== "ended" ? ["term"] : isAtRead && !isRaw ? ["console"] : []);
        // One that comes later finds the program as it stands.
        open();
        await time();
        expect(drive().foregroundLive).toBe(has);
        expect(tabs()).toEqual([]);
        setup.unmount();
        vi.useRealTimers();
      }
    });
  });

  /** Every way to stand in raw mode, and what the hub says then. */
  const STANDS: Record<string, [Activity, (setup: Beside) => unknown]> = {
    "after a step": ["idle", ({ hub }) => hub().step()],
    "at a breakpoint": ["stopped", ({ machine, hub }) => ((machine.doing = "breaks"), void hub().run())],
    "where a save left it": ["idle", ({ hub }) => hub().loadState("a")],
    "at its bookmark": ["idle", ({ hub }) => void hub().restoreBookmark({ source: SOURCE, stepCount: 1_000 })],
    "paused": ["paused", ({ hub }) => void hub().run()],
    "paused on the way to its bookmark": ["paused", ({ hub }) => void hub().restoreBookmark({ source: SOURCE, stepCount: 1_000 })],
  };
  /** Every act that has it go on. */
  const GOES_ON: Record<string, (hub: EmulatorState) => unknown> = {
    "run": (hub) => hub.run(),
    "step over": (hub) => hub.runUntil("over"),
    "step out": (hub) => hub.runUntil("out"),
    "run to cursor": (hub) => hub.runUntil(1),
    "gdb n 2": (hub) => hub.runUntil("next", 2),
    "gdb s": (hub) => hub.runUntil("step"),
  };
  describe.each(Object.keys(STANDS))("one that stands %s", (name) => {
    it.each(Object.keys(GOES_ON))("goes on by %s", async (by) => {
      const setup = await besideIt();
      const { machine, hub, drive, tabs, passAll, time, key, io } = setup;
      const [stands, bring] = STANDS[name];
      machine.isRaw = true;
      act(() => void bring(setup));
      await passAll();
      if (hub().activity === "restoring" && stands === "idle") machine.runTo("breaks");
      if (stands === "paused") act(() => hub().pause());
      machine.doing = "counts";
      await time();
      expect([hub().activity, drive().foregroundLive]).toEqual([stands, false]);
      const [sent, runs] = [machine.sent.length, machine.goals.length];
      await time();
      // Nothing starts by itself.
      expect(machine.sent.slice(sent)).toEqual([]);
      tabs();
      const shown = [io.write, io.clear, io.sessionEnded].map((one) => one.mock.calls.length);

      act(() => void GOES_ON[by](hub()));
      await passAll();
      expect([hub().activity, drive().foregroundLive]).toEqual(["running", true]);
      // The terminal has it before the machine hears of the run, so it misses nothing.
      const since = machine.sent.slice(sent);
      expect(since.indexOf("setRealTime")).toBeLessThan(since.indexOf("runUntilBreak"));
      expect(since.filter(isRun)).toHaveLength(1);
      expect(shown).toEqual([io.write, io.clear, io.sessionEnded].map((one) => one.mock.calls.length));

      // It keeps what it was asked to stop at across a key.
      machine.runTo("reads");
      await time();
      expect([hub().activity, drive().foregroundLive]).toEqual(["waiting", true]);
      key("k");
      await time();
      expect([hub().activity, ...machine.read]).toEqual(["waiting", "k"]);
      expect(machine.goals).toHaveLength(runs + 2);
      expect(machine.goals.at(-1)).toEqual(machine.goals.at(-2));
      expect(machine.goals.at(-1) === undefined).toBe(by === "run");

      machine.doing = "breaks";
      key("q");
      await time();
      expect([hub().activity, drive().foregroundLive]).toEqual(["stopped", false]);
      expect(tabs()).toEqual([]);
    });
  });

  it("keeps the goal of a step over that turns raw mode on and comes to a read", async () => {
    // The terminal is fetched for it, so it comes when the program waits already.
    const { machine, hub, time, key, tabs, open } = await besideIt(false);
    act(() => void hub().runUntil("over"));
    await time();
    machine.isRaw = true;
    machine.runTo("reads");
    await time();
    expect([hub().activity, tabs()]).toEqual(["waiting", ["term"]]);
    open();
    await time();
    key("k");
    await time();
    expect([...machine.read, machine.goals.length]).toEqual(["k", 2]);
    expect(machine.goals[1]).toEqual(machine.goals[0]);
  });

  it("gives the prompt back when Ctrl+C comes right after it goes on", async () => {
    const { machine, hub, drive, time, cancel, io } = await besideIt();
    machine.isRaw = true;
    act(() => hub().step());
    await time();
    act(() => void hub().run());
    cancel();
    await time();
    expect([hub().activity, drive().foregroundLive]).toEqual(["paused", false]);
    expect(io.sessionEnded).toHaveBeenCalledTimes(1);
  });

  it.each<[string, (hub: EmulatorState) => unknown]>([
    ["a step", (hub) => hub.step()],
    ["its bookmark", (hub) => hub.restoreBookmark({ source: SOURCE, stepCount: 1_000 })],
    ["a save", (hub) => hub.loadState("a")],
  ])("gives it its key at a read that %s came to, and not before", async (_, bring) => {
    const { machine, hub, drive, time, key, cancel } = await besideIt();
    machine.isRaw = true;
    machine.doing = "reads";
    machine.savedAtRead = true;
    act(() => void bring(hub()));
    await time();
    expect([hub().activity, ...machine.read]).toEqual(["waiting"]);
    key("k");
    await time();
    expect(machine.read).toEqual(["k"]);

    // A save made at a read takes its place while it waits for the next one.
    act(() => void hub().loadState("a"));
    await time();
    expect([hub().activity, drive().foregroundLive]).toEqual(["waiting", true]);
    key("s");
    await time();
    expect(machine.read).toEqual(["k", "s"]);

    // Ctrl+C at a read is the student's, so it holds, until the next save.
    cancel();
    await time();
    expect([hub().activity, drive().foregroundLive]).toEqual(["asking", false]);
    act(() => void hub().loadState("a"));
    await time();
    expect([hub().activity, drive().foregroundLive]).toEqual(["waiting", true]);
  });
});
