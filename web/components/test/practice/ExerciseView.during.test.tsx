// What a student does while a check runs. A check judges the program it was
// started with: an edit, a reset or leaving ends it, and nothing of it shows or
// counts. The embed and the view are the real ones; the machine, the editor and
// the hidden runs are stand-ins, and each test says when a run ends.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WriteExercise } from "@/lib/content/exercise-schema";
import type { HiddenRunOutcome } from "@/lib/content/exercise-checker";
import { runHeadless } from "@/lib/emulator/headless-run";
import { isSolved, markSolved } from "@/lib/playground/solved-state";

vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: ({ value, onChange }: { value: string; onChange: (value: string, typed?: boolean) => void }) => (
    <>
      <textarea aria-label="assembly source" value={value} onChange={(event) => onChange(event.target.value, true)} />
      <button type="button" onClick={() => onChange("// a dropped file")}>
        drop
      </button>
    </>
  ),
}));
vi.mock("@/components/panels/RegisterPanel", () => ({ RegisterPanel: () => null }));
vi.mock("@/components/panels/ConsolePanel", () => ({
  ConsolePanel: ({ notes }: { notes: string[] }) => <pre data-testid="console">{notes.join("\n")}</pre>,
}));
const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));
vi.mock("@/lib/emulator/emulator", () => ({ loadEmulator: vi.fn(async () => ({})) }));
vi.mock("@/lib/emulator/headless-run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/emulator/headless-run")>()),
  runHeadless: vi.fn(),
}));

import { ExerciseView } from "@/components/practice/ExerciseView";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";

const SLUG = "print-seven";
const RIGHT = "main:   mov     x0, 7\n        bl      print\n";
const exercise: WriteExercise = {
  title: "Print seven",
  slug: SLUG,
  order: 1,
  prompt: "print it",
  starter: RIGHT,
  variant: "write",
  acceptance: { results: [{ kind: "stdout", equals: "7\n" }] },
  hiddenCases: [
    { stdin: "1\n", stdout: "7\n", exitCode: 0 },
    { stdin: "2\n", stdout: "7\n", exitCode: 0 },
  ],
};
const PRINTS_SEVEN: HiddenRunOutcome = {
  assembleError: null, error: null, errorLine: null, finished: true, stdout: "7\n", exitCode: 0,
  stackBalanced: true, frameIntact: true, frameNotes: [],
};

/** The hidden runs still going, each to be ended by the test. Like the real ones, an aborted run rejects, at once or at its next turn. */
let runs: { source: string; signal: AbortSignal; end: (outcome?: HiddenRunOutcome) => void; stop: () => void }[] = [];
let stopsAtOnce = true;
beforeEach(() => {
  runs = [];
  stopsAtOnce = true;
  vi.mocked(runHeadless).mockImplementation((_machine, source, _args, _stdin, _files, _notes, _ws, signal) =>
    new Promise((resolve, reject) => {
      const stop = () => reject(signal!.reason);
      if (stopsAtOnce) signal!.addEventListener("abort", stop);
      runs.push({ source, signal: signal!, end: (outcome = PRINTS_SEVEN) => resolve(outcome), stop });
    }),
  );
  // Each run of the student's machine is over at once, and right.
  useEmulatorMock.mockReturnValue(makeHub({ ...FINISHED, assemble: vi.fn(async () => true) }));
});
afterEach(() => {
  cleanup();
  // The page has one headless machine: a run left going would keep the next test's waiting.
  for (const run of runs) run.stop();
  window.localStorage.clear();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole("button", { name });
const results = () => document.querySelector("article")!.querySelector(":scope > div:last-child > [role=status]")!.textContent;
const press = () => act(async () => void fireEvent.click(button("check")));
const type = (text: string) => fireEvent.change(screen.getByLabelText("assembly source"), { target: { value: text } });
/** Lets every promise that can settle do so. */
const settle = () => act(async () => void (await new Promise((done) => setImmediate(done))));

/** A saved answer that is not the starter, or restoring that would change nothing. */
const saveMine = () =>
  window.localStorage.setItem(
    `aarch64-playground:practice:answer:${SLUG}`,
    JSON.stringify({ version: 1, kind: "write", source: `${RIGHT}// mine\n`, updatedAt: 1 }),
  );
const FINISHED = { isHalted: true, exitCode: 0, stdout: "7\n", stepCount: 3 };
/** A machine whose assemble waits for the test to end it. */
function slowMachine() {
  let end = (_ok: boolean) => {};
  const hub = makeHub({ ...FINISHED, assemble: vi.fn(() => new Promise<boolean>((done) => (end = done))) });
  useEmulatorMock.mockReturnValue(hub);
  return { hub, built: () => end(true) };
}

function open() {
  const view = render(<ExerciseView exercise={exercise} />);
  fireEvent.mouseDown(document.querySelector(".embed-frame > div")!);
  return view;
}
/** Presses check and waits for its `n`th hidden run to start. */
async function pressAndRun(n = 1) {
  await press();
  await waitFor(() => expect(runs).toHaveLength(n));
}
/** Ends the runs as they come, until `last` have. */
async function endRuns(last: number) {
  for (let i = 0; i < last; i++) {
    await waitFor(() => expect(runs.length).toBeGreaterThan(i));
    act(() => runs[i].end());
  }
  await settle();
}

const CHANGES: [string, () => void][] = [
  ["typing", () => type("// wrong\n" + RIGHT)],
  ["a dropped file", () => fireEvent.click(button("drop"))],
  ["restore starter", () => fireEvent.click(button("restore starter"))],
  ["reset", () => fireEvent.click(button("reset"))],
  ["leaving", () => cleanup()],
];

describe("a change while the hidden inputs run", () => {
  it.each(CHANGES)("ends the check, and nothing of it shows or counts: %s", async (what, change) => {
    saveMine();
    open();
    await pressAndRun();
    expect(results()).toContain("running 2 hidden inputs");

    change();
    expect(runs[0].signal.aborted).toBe(true);
    act(() => runs[0].end());
    await settle();
    expect(runs).toHaveLength(1);
    expect(isSolved(SLUG)).toBe(false);
    if (what === "leaving") return;
    expect(results()).toBe("");
    expect(button("check").getAttribute("aria-busy")).toBe("false");
  });

  it("lets the next press check the new program at once", async () => {
    open();
    await pressAndRun();
    type(`${RIGHT}// again\n`);
    await pressAndRun(2);
    expect(runs[1].source).toBe(`${RIGHT}// again\n`);
    expect(results()).toContain("running 2 hidden inputs");

    await endRuns(3);
    expect(results()).toContain("all checks passed");
    expect(isSolved(SLUG)).toBe(true);
  });

  it("says nothing of the runs it ended while the next check goes on", async () => {
    stopsAtOnce = false;
    open();
    await pressAndRun();
    type(`${RIGHT}// again\n`);
    await press();
    await waitFor(() => expect(results()).toContain("running 2 hidden inputs"));
    act(() => runs[0].stop());
    await settle();
    expect(results()).toContain("running 2 hidden inputs");
  });

  it("counts nothing when the change comes with the end of the last run", async () => {
    open();
    await pressAndRun();
    act(() => runs[0].end());
    await waitFor(() => expect(runs).toHaveLength(2));
    act(() => {
      runs[1].end();
      type("// wrong\n");
    });
    await settle();
    expect(results()).toBe("");
    expect(isSolved(SLUG)).toBe(false);
  });

  it("lets the console speak again of a register that the check before had found shared", async () => {
    const note = "line 5 reads x19, but tick changed it";
    useEmulatorMock.mockReturnValue(makeHub({ ...FINISHED, notes: [note], assemble: vi.fn(async () => true) }));
    open();
    await press();
    const shares: HiddenRunOutcome = { ...PRINTS_SEVEN, frameNotes: [{ kind: "callee", fn: "tick", line: 2, register: 19, shared: true }] };
    for (const i of [0, 1]) {
      await waitFor(() => expect(runs.length).toBeGreaterThan(i));
      act(() => runs[i].end(shares));
    }
    await settle();
    expect(screen.getByTestId("console").textContent).toBe("");

    await pressAndRun(3);
    fireEvent.click(button("reset"));
    expect(screen.getByTestId("console").textContent).toBe(note);
  });

  it("leaves the student's machine as the finished run left it", async () => {
    const hub = makeHub({ ...FINISHED, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue(hub);
    open();
    await pressAndRun();
    type("// wrong\n");
    expect(hub.reset).not.toHaveBeenCalled();
  });

  it("leaves an exercise solved that was solved before", async () => {
    markSolved(SLUG);
    open();
    await pressAndRun();
    type("// wrong\n");
    await settle();
    expect(results()).toBe("");
    expect(isSolved(SLUG)).toBe(true);
  });

  it("does not bring back what the check before had found", async () => {
    open();
    await press();
    await endRuns(2);
    expect(results()).toContain("all checks passed");

    // Results that are there stay while the student edits.
    type(`${RIGHT}// again\n`);
    expect(results()).toContain("all checks passed");
    await pressAndRun(3);
    type("// wrong\n");
    await settle();
    expect(results()).toBe("");
  });
});

describe("a change before the hidden inputs run", () => {
  it.each(CHANGES.slice(0, 4))("ends the check while its program assembles: %s", async (_, change) => {
    saveMine();
    const { hub, built } = slowMachine();
    open();
    await press();
    expect(hub.assemble).toHaveBeenCalledTimes(1);

    change();
    expect(button("check").getAttribute("aria-busy")).toBe("false");
    built();
    await settle();
    expect(hub.run).not.toHaveBeenCalled();
    expect(results()).toBe("");
    expect(runs).toHaveLength(0);
  });

  it("ends the check while its program runs, and does not wait for the end", async () => {
    // The machine never comes to an end, so only the change can end the check.
    const hub = makeHub({ isRunning: true, stepCount: 3, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue(hub);
    open();
    await press();
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));
    type(`${RIGHT}// again\n`);
    // The run stops too, or its output would still come.
    expect(hub.reset).toHaveBeenCalledTimes(1);
    useEmulatorMock.mockReturnValue(makeHub({ ...FINISHED, assemble: vi.fn(async () => true) }));
    await pressAndRun();
    expect(runs[0].source).toBe(`${RIGHT}// again\n`);

    // Nor does the end of the first take the second one's place on the button.
    expect(button("check").getAttribute("aria-busy")).toBe("true");
    await endRuns(2);
    expect(runs).toHaveLength(2);
  });

  it("forgets a press that still waits for the emulator", async () => {
    const hub = makeHub({ ...FINISHED, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue({ ...hub, isLoaded: false });
    const view = open();
    await press();
    expect(button("check").getAttribute("aria-busy")).toBe("true");
    type("// wrong\n");
    expect(button("check").getAttribute("aria-busy")).toBe("false");

    useEmulatorMock.mockReturnValue(hub);
    view.rerender(<ExerciseView exercise={exercise} />);
    await settle();
    expect(hub.assemble).not.toHaveBeenCalled();
  });

  it("gives way to a run pressed after it while both wait for the emulator", async () => {
    const hub = makeHub({ ...FINISHED, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue({ ...hub, isLoaded: false });
    const view = open();
    await press();
    fireEvent.click(button("run"));
    expect(button("check").getAttribute("aria-busy")).toBe("false");

    useEmulatorMock.mockReturnValue(hub);
    view.rerender(<ExerciseView exercise={exercise} />);
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));
    expect(runs).toHaveLength(0);
  });
});

describe("a second press while the same program is checked", () => {
  it("starts nothing, and the button says that a check runs until it is over", async () => {
    open();
    expect(button("check").textContent).toBe("check");
    await pressAndRun();
    expect(button("check").textContent).toBe("checking…");
    expect(button("check").getAttribute("aria-busy")).toBe("true");
    await press();

    await endRuns(2);
    expect(runs).toHaveLength(2);
    expect(results()).toContain("all checks passed");
    expect(button("check").textContent).toBe("check");
    expect(button("check").getAttribute("aria-busy")).toBe("false");
  });
});

describe("where the page stands when the results come", () => {
  /** A page whose results end at 300, then at 500 with the hidden ones, and what each call to go there asked for. */
  function page() {
    let y = 0;
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => y);
    vi.spyOn(window, "scrollTo").mockImplementation(((to: ScrollToOptions) => void (y = to.top!)) as typeof window.scrollTo);
    const asked: string[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement, { behavior }: ScrollIntoViewOptions) {
        const end = this.textContent!.includes("hidden input 2") ? 500 : 300;
        asked.push(`${behavior} ${end}`);
        if (behavior === "instant") y = end;
      },
    });
    const move = (to: number) => {
      y = to;
      fireEvent.scroll(window);
    };
    return { asked, move };
  }

  it("follows them down, also when the first way there is not over yet", async () => {
    const { asked, move } = page();
    open();
    await pressAndRun();
    expect(asked).toEqual(["instant 300", "smooth 300"]);
    for (const y of [40, 180]) move(y);
    await endRuns(2);
    expect(asked.slice(2)).toEqual(["instant 500", "smooth 500"]);
  });

  it.each([
    ["on the way there", [40, 180, 120]],
    ["after it", [40, 180, 300, 260]],
    ["past it", [40, 180, 300, 700]],
  ])("stays where the student scrolled to: %s", async (_, moves) => {
    const { asked, move } = page();
    open();
    await pressAndRun();
    moves.forEach(move);
    await endRuns(2);
    expect(results()).toContain("all checks passed");
    expect(asked).toEqual(["instant 300", "smooth 300"]);
  });

  it("stays there when the wheel was turned on the way, though that moved nothing", async () => {
    const { asked, move } = page();
    open();
    await pressAndRun();
    move(40);
    fireEvent.wheel(window);
    for (const y of [180, 300]) move(y);
    await endRuns(2);
    expect(asked).toEqual(["instant 300", "smooth 300"]);
  });

  it("follows the results past a wheel turned over the code, once it is there", async () => {
    const { asked, move } = page();
    open();
    await pressAndRun();
    for (const y of [180, 300]) move(y);
    fireEvent.wheel(window);
    await endRuns(2);
    expect(asked.slice(2)).toEqual(["instant 500", "smooth 500"]);
  });

  it("stays where the student scrolled to before the first results", async () => {
    const { asked, move } = page();
    const { built } = slowMachine();
    open();
    await press();
    move(90);
    built();
    await waitFor(() => expect(runs).toHaveLength(1));
    await endRuns(2);
    expect(results()).toContain("all checks passed");
    expect(asked).toEqual([]);
  });

  it("goes there in one step where less motion is asked for, and still knows the student's own", async () => {
    const { asked, move } = page();
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: query.includes("reduce") }) as MediaQueryList);
    open();
    await pressAndRun();
    expect(asked).toEqual(["instant 300"]);
    for (const y of [300, 260]) move(y);
    await endRuns(2);
    expect(asked).toEqual(["instant 300"]);
  });

  it("goes to the results again at the next press", async () => {
    const { asked, move } = page();
    open();
    await pressAndRun();
    for (const y of [300, 0]) move(y);
    await endRuns(2);
    asked.length = 0;
    await press();
    await waitFor(() => expect(asked.length).toBeGreaterThan(0));
  });
});
