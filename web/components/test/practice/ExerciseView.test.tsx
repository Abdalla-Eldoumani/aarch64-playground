import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { act, forwardRef, useEffect, useImperativeHandle, type Ref } from "react";
import type { FrameNote } from "@/lib/content/exercise-checker";
import type { Exercise } from "@/lib/content/exercise-schema";
import { runHeadless } from "@/lib/emulator/headless-run";
import { isSolved, markSolved } from "@/lib/playground/solved-state";
import { readShareHash } from "@/lib/playground/share";

// readShareHash returns either a state or the reason it failed; these tests
// only need the state.
function okShareState(hash: string) {
  const r = readShareHash(hash);
  if (r.kind !== "ok") throw new Error(`expected ok, got ${r.kind}`);
  return r.state;
}
import { MAX_STDIN_BYTES } from "@/lib/playground/upload-guard";

// Shared between the embed mock and the assertions: the machine state the
// embed hands the real checker, and the live source its getSource() returns.
// A test swaps both through ANSWER; the default is the failing answer below.
// vi.hoisted so they exist when the (hoisted) mock factory runs.
const { ANSWER, FAILING, PASSING, TYPED_SOURCE, LOADED } = vi.hoisted(() => {
  const snapshot = (x0: string, stdout: string) => ({
    registers: [x0, ...Array.from({ length: 30 }, () => "0x0000000000000000")],
    sp: "0x0000000000000000",
    pc: 0,
    nzcv: 0,
    stdout,
    stderr: "",
    exitCode: 0,
    isRunning: false,
    isHalted: true,
    error: null,
  });
  // Hardcodes 55 and never loops: x0 is 42, stdout is wrong, no b.lt.
  const FAILING = {
    snapshot: snapshot("0x000000000000002a", "sum = 42\n"),
    source: "// the live student source\n        mov     x0, 55\n        ret",
  };
  // Loops with b.lt and leaves 55 in x0 without writing 55 anywhere.
  const PASSING = {
    snapshot: snapshot("0x0000000000000037", "sum = 55\n"),
    source: [
      "main:   mov     x0, 0",
      "        mov     x1, 1",
      "top:   add     x0, x0, x1",
      "        add     x1, x1, 1",
      "        cmp     x1, 11",
      "        b.lt    top",
      "        ret",
    ].join("\n"),
  };
  return {
    ANSWER: { ...FAILING },
    FAILING,
    PASSING,
    TYPED_SOURCE: "// what the student typed\n        mov     x0, 7",
    LOADED: [] as string[],
  };
});

function answerWith(answer: typeof FAILING) {
  Object.assign(ANSWER, answer);
}

// Stub the shared embed with a light marker that echoes the props the view
// feeds it (so a dropped stdin shows as a missing data-startstdin), exposes
// getSource() through the ref, and renders a check button that fires onCheck
// with the mock snapshot. Never instantiates Monaco or the WASM worker.
vi.mock("@/components/playground/EmbeddablePlayground", () => ({
  EmbeddablePlayground: forwardRef(function MockEmbed(
    props: {
      chrome?: string;
      startSource?: string;
      startArgs?: string;
      startStdin?: string;
      showArgs?: boolean;
      onCheck?: (snapshot: unknown) => void;
      onSourceChange?: (source: string, typed: boolean) => void;
      sharedRegisters?: readonly number[];
    },
    ref: Ref<{ getSource: () => string; loadSource: (source: string) => void }>,
  ) {
    // The real embed echoes its buffer once on mount, before any edit, and each text loaded into it.
    const echo = props.onSourceChange;
    useImperativeHandle(
      ref,
      () => ({
        getSource: () => ANSWER.source,
        loadSource: (source: string) => {
          LOADED.push(source);
          echo?.(source, false);
        },
      }),
      [echo],
    );
    const start = props.startSource ?? "";
    useEffect(() => {
      echo?.(start, false);
    }, [echo, start]);
    return (
      <div
        data-testid="embed"
        data-chrome={props.chrome}
        data-startsource={props.startSource}
        data-startargs={props.startArgs}
        data-startstdin={props.startStdin}
        data-showargs={props.showArgs ? "1" : undefined}
        data-shared={props.sharedRegisters?.join(" ")}
      >
        <button type="button" onClick={() => props.onCheck?.(ANSWER.snapshot)}>
          check
        </button>
        <button type="button" onClick={() => props.onSourceChange?.(TYPED_SOURCE, true)}>
          type
        </button>
        <button type="button" onClick={() => props.onSourceChange?.("// a dropped file", false)}>
          drop
        </button>
      </div>
    );
  }),
}));

// The hidden inputs run on the page's headless machine. The wasm never loads
// and runHeadless is stubbed, so each test decides what a hidden run prints.
// The checker, the machine's queue and the solved record are the real modules.
vi.mock("@/lib/emulator/emulator", () => ({ loadEmulator: vi.fn(async () => ({})) }));
vi.mock("@/lib/emulator/headless-run", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/emulator/headless-run")>()),
  runHeadless: vi.fn(),
}));

import { ExerciseView } from "@/components/practice/ExerciseView";

const runHeadlessMock = vi.mocked(runHeadless);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.localStorage.clear();
  LOADED.length = 0;
  answerWith(FAILING);
});

const ANSWER_KEY = (slug: string) => `aarch64-playground:practice:answer:${slug}`;

/** The raw stored record, so a test can assert the stamp as well as the work. */
function storedAnswer(slug: string): { kind: string; source?: string; updatedAt: number } | null {
  const raw = window.localStorage.getItem(ANSWER_KEY(slug));
  return raw === null ? null : JSON.parse(raw);
}

function saveSource(slug: string, source: string, updatedAt: number): void {
  window.localStorage.setItem(
    ANSWER_KEY(slug),
    JSON.stringify({ version: 1, kind: "write", source, updatedAt }),
  );
}

const writeExercise: Exercise = {
  title: "Write Exercise",
  slug: "write-exercise",
  order: 1,
  prompt: "## the task\n\nthe prompt body text here",
  starter: "// starter program\nret",
  variant: "write",
  acceptance: {
    results: [
      { kind: "register", reg: "x0", equals: 55 },
      { kind: "exit", equals: 0 },
      { kind: "stdout", equals: "sum = 55\n" },
    ],
    structural: [
      { kind: "uses-instruction", mnemonic: "b.lt" },
      { kind: "forbids-literal", value: 55 },
    ],
  },
};

const bugExercise: Exercise = {
  ...writeExercise,
  slug: "bug-exercise",
  variant: "identify-bug",
};

describe("ExerciseView", () => {
  it("renders the prompt through the real LessonMarkdown", () => {
    render(<ExerciseView exercise={writeExercise} />);
    // A real h2 from the prompt markdown proves it rendered through LessonMarkdown.
    expect(screen.getByRole("heading", { name: /the task/i, level: 2 })).toBeTruthy();
    expect(screen.getByText(/the prompt body text here/i)).toBeTruthy();
  });

  it("lists what the program must do in the specification, never the expected values", () => {
    render(<ExerciseView exercise={writeExercise} />);
    const criteria = screen.getByRole("region", { name: /specification/i });
    const text = criteria.textContent ?? "";
    expect(text).toContain("leaves the right value in x0");
    expect(text).toContain("exits with the right code");
    expect(text).toContain("prints the right output");
    expect(text).toContain("uses b.lt");
    expect(text).toContain("does not hardcode the answer");
    // The expected register value and the expected stdout must never appear.
    expect(text).not.toContain("55");
    expect(text).not.toContain("sum = 55");
  });

  it("links to the playground with the starter, args, and stdin payload", () => {
    const exercise: Exercise = {
      ...writeExercise,
      args: "3 4",
      stdin: "7\n",
    };
    render(<ExerciseView exercise={exercise} />);
    const link = screen.getByRole("link", { name: /open in playground/i });
    const href = link.getAttribute("href") ?? "";
    expect(href.startsWith("/playground#p2=")).toBe(true);
    const decoded = okShareState(href.slice("/playground".length));
    expect(decoded).toEqual({
      source: "// starter program\nret",
      args: "3 4",
      stdin: "7\n",
    });
  });

  it("drops an oversize stdin from the playground link", () => {
    const exercise: Exercise = {
      ...writeExercise,
      stdin: "x".repeat(MAX_STDIN_BYTES + 1),
    };
    render(<ExerciseView exercise={exercise} />);
    const link = screen.getByRole("link", { name: /open in playground/i });
    const decoded = okShareState(
      (link.getAttribute("href") ?? "").slice("/playground".length),
    );
    expect(decoded).toEqual({ source: "// starter program\nret" });
  });

  it("renders the identify-bug framing banner only for that variant", () => {
    const { unmount } = render(<ExerciseView exercise={bugExercise} />);
    expect(screen.getByText(/this program is broken/i)).toBeTruthy();
    unmount();

    render(<ExerciseView exercise={writeExercise} />);
    expect(screen.queryByText(/this program is broken/i)).toBeNull();
  });

  it("on a passing check shows the pass state and marks solved", () => {
    // The starter has no b.lt, so this passes only if the live source is checked.
    answerWith(PASSING);
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("all checks passed");
    expect(isSolved("write-exercise")).toBe(true);
  });

  it("on a failing check shows expected and actual values and the failed rule, and does not mark solved", () => {
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    const status = screen.getByRole("status");
    expect(status.textContent).toContain("leaves the right value in x0");
    expect(status.textContent).toContain("expected 55, got 42");
    expect(status.textContent).toContain(
      "does not hardcode the answer: the value 55 appears literally in your program",
    );
    expect(status.textContent).not.toContain("all checks passed");
    expect(isSolved("write-exercise")).toBe(false);
  });

  it("forwards stdin within the size limit to the embed and drops an oversize one", () => {
    const withStdin: Exercise = { ...writeExercise, slug: "stdin-ok", stdin: "queued input" };
    const { unmount } = render(<ExerciseView exercise={withStdin} />);
    expect(screen.getByTestId("embed").getAttribute("data-startstdin")).toBe("queued input");
    unmount();

    const oversize = "x".repeat(MAX_STDIN_BYTES + 1);
    const tooBig: Exercise = { ...writeExercise, slug: "stdin-oversize", stdin: oversize };
    render(<ExerciseView exercise={tooBig} />);
    const embed = screen.getByTestId("embed");
    // Dropped: no stdin forwarded, but the starter source still is.
    expect(embed.getAttribute("data-startstdin")).toBeNull();
    expect(embed.getAttribute("data-startsource")).toBe("// starter program\nret");
  });
});

describe("ExerciseView saved answers", () => {
  const MY_WORK = "// my work\n        ret";

  it("opens with the answer saved for this slug", () => {
    saveSource("write-exercise", MY_WORK, 5);
    render(<ExerciseView exercise={writeExercise} />);
    expect(screen.getByTestId("embed").getAttribute("data-startsource")).toBe(MY_WORK);
  });

  it("opens with the starter when nothing is saved", () => {
    render(<ExerciseView exercise={writeExercise} />);
    expect(screen.getByTestId("embed").getAttribute("data-startsource")).toBe(
      writeExercise.starter,
    );
  });

  it("opens with the starter when the stored answer is malformed", () => {
    window.localStorage.setItem(ANSWER_KEY("write-exercise"), "{not json");
    render(<ExerciseView exercise={writeExercise} />);
    expect(screen.getByTestId("embed").getAttribute("data-startsource")).toBe(
      writeExercise.starter,
    );
  });

  it("saves an edited buffer once the debounce elapses", () => {
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: "type" }));
    expect(storedAnswer("write-exercise")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(storedAnswer("write-exercise")).toMatchObject({
      kind: "write",
      source: TYPED_SOURCE,
    });
  });

  it("flushes a pending edit when the sheet unmounts", () => {
    vi.useFakeTimers();
    const { unmount } = render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: "type" }));
    unmount();

    expect(storedAnswer("write-exercise")).toMatchObject({ source: TYPED_SOURCE });
  });

  it("flushes a pending edit when the tab is closed or reloaded", () => {
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: "type" }));
    window.dispatchEvent(new Event("pagehide"));

    expect(storedAnswer("write-exercise")).toMatchObject({ source: TYPED_SOURCE });
  });

  it.each([
    ["the first", () => window.dispatchEvent(new Event("pagehide"))],
    ["the save after half a second", () => vi.advanceTimersByTime(500)],
  ])("saves a pending edit on the next leave event when %s is cut off at the write", (_name, save) => {
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: "type" }));
    // Firefox can end a closing tab's listener at the write: nothing lands, and the next leave event comes.
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    save();

    expect(storedAnswer("write-exercise")).toMatchObject({ source: TYPED_SOURCE });
  });

  it("keeps the saved answer on leaving when nobody typed what replaced it, and saves that once it stays", () => {
    saveSource("write-exercise", MY_WORK, 5);
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: "drop" }));
    window.dispatchEvent(new Event("pagehide"));
    document.dispatchEvent(new Event("visibilitychange"));
    expect(storedAnswer("write-exercise")).toMatchObject({ source: MY_WORK });

    // The page was only in the background: the save it had waiting still comes.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(storedAnswer("write-exercise")).toMatchObject({ source: "// a dropped file" });

    fireEvent.click(screen.getByRole("button", { name: "type" }));
    fireEvent.click(screen.getByRole("button", { name: "drop" }));
    cleanup();
    expect(storedAnswer("write-exercise")).toMatchObject({ source: TYPED_SOURCE });
    vi.advanceTimersByTime(500);
    expect(storedAnswer("write-exercise")).toMatchObject({ source: TYPED_SOURCE });
  });

  it("leaves the saved answer alone when the embed echoes it back on mount", () => {
    saveSource("write-exercise", MY_WORK, 5);
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    // Same stamp: opening an exercise must not make the local copy look
    // newer than an import that really is.
    expect(storedAnswer("write-exercise")?.updatedAt).toBe(5);
  });

  it("stores nothing for a buffer that is still the starter", () => {
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(storedAnswer("write-exercise")).toBeNull();
  });

  it("restore starter loads the starter and forgets the saved answer", () => {
    saveSource("write-exercise", MY_WORK, 5);
    vi.useFakeTimers();
    render(<ExerciseView exercise={writeExercise} />);

    fireEvent.click(screen.getByRole("button", { name: "type" }));
    fireEvent.click(screen.getByRole("button", { name: "restore starter" }));

    expect(LOADED).toEqual([writeExercise.starter]);
    expect(storedAnswer("write-exercise")).toBeNull();

    // The edit pending when restore was pressed must not write itself back.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(storedAnswer("write-exercise")).toBeNull();
  });

  it("keeps each slug's answer separate", () => {
    vi.useFakeTimers();
    const { unmount } = render(<ExerciseView exercise={writeExercise} />);
    fireEvent.click(screen.getByRole("button", { name: "type" }));
    unmount();

    render(<ExerciseView exercise={bugExercise} />);
    expect(screen.getByTestId("embed").getAttribute("data-startsource")).toBe(
      bugExercise.starter,
    );
    expect(storedAnswer("bug-exercise")).toBeNull();
  });
});

describe("ExerciseView hidden inputs", () => {
  const hiddenExercise: Exercise = {
    ...writeExercise,
    slug: "hidden-exercise",
    stdin: "10\n",
    hiddenCases: [
      { stdin: "3\n", stdout: "sum = 6\n", exitCode: 0 },
      { stdin: "0\n", stdout: "sum = 0\n", exitCode: 0, edge: true },
      { args: "7", stdout: "sum = 28\n", exitCode: 0 },
    ],
  };
  const outcome = {
    assembleError: null,
    error: null,
    errorLine: null,
    finished: true,
    stdout: "",
    exitCode: 0,
    stackBalanced: true,
    frameIntact: true,
    frameNotes: [],
  };

  it("names how many hidden inputs there are and never what they are", () => {
    render(<ExerciseView exercise={hiddenExercise} />);
    const text = screen.getByRole("region", { name: /specification/i }).textContent ?? "";
    expect(text).toContain("3 more inputs you do not see");
    expect(text).not.toContain("sum = 6");
    expect(text).not.toContain("28");
  });

  // A hidden run prints what the program would for that case's input; the
  // real checkHiddenCase grades it.
  function printsFor(outputs: Record<string, string>) {
    runHeadlessMock.mockImplementation(async (_emu, _source, argv, stdin) => ({
      ...outcome,
      stdout: outputs[stdin ?? argv.join(" ")],
    }));
  }

  it("runs them after the visible checks pass, shows a failing one's input, and does not mark solved", async () => {
    answerWith(PASSING);
    printsFor({ "3\n": "sum = 6\n", "0\n": "sum = 1\n", "7": "sum = 28\n" });
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText(/hidden input 3/);
    expect(runHeadlessMock).toHaveBeenCalledTimes(3);
    // The live source and each case's own input reach the runner, which is asked for the frame notes.
    expect(runHeadlessMock.mock.calls[0].slice(1)).toEqual([PASSING.source, [], "3\n", {}, true]);
    expect(runHeadlessMock.mock.calls[2].slice(1)).toEqual([PASSING.source, ["7"], undefined, {}, true]);
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain('input "0\\n"');
    expect(status).toContain('it prints something else: got "sum = 1\\n"');
    expect(status).not.toContain("sum = 0");
    expect(status).not.toContain("all checks passed");
    expect(isSolved("hidden-exercise")).toBe(false);
  });

  it("marks solved once every hidden input passes too", async () => {
    answerWith(PASSING);
    printsFor({ "3\n": "sum = 6\n", "0\n": "sum = 0\n", "7": "sum = 28\n" });
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText("all checks passed");
    expect(isSolved("hidden-exercise")).toBe(true);
  });

  const RIGHT: Record<string, string> = { "3\n": "sum = 6\n", "0\n": "sum = 0\n", "7": "sum = 28\n" };
  // Every run prints the right output and makes these notes on its calls.
  const notesOnCalls = (frameNotes: FrameNote[]) =>
    runHeadlessMock.mockImplementation(async (_emu, _source, argv, stdin) => ({
      ...outcome,
      stdout: RIGHT[stdin ?? argv.join(" ")],
      frameNotes,
    }));
  const X20: FrameNote = { kind: "callee", fn: "double_it", line: 42, register: 20 };
  const SHARED: FrameNote = { kind: "callee", fn: "tick", line: 49, register: 19, shared: true };

  it("does not mark solved when a call broke a stack rule, and says which function and on which line", async () => {
    answerWith(PASSING);
    notesOnCalls([SHARED, X20]);
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText(/hidden input 3/);
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toContain("a call in it breaks a stack rule: double_it, called on line 42, changed x20 and did not put it back.");
    expect(status).not.toContain("all checks passed");
    expect(isSolved("hidden-exercise")).toBe(false);
    // A register is called shared only beside results that are all right.
    expect(status).not.toContain("x19 and did not");
    expect(screen.getByTestId("embed").getAttribute("data-shared")).toBe("");
  });

  it("says a rule broken for several hidden inputs once, and sends the others to it", async () => {
    answerWith(PASSING);
    const outputs: Record<string, string> = { ...RIGHT, "0\n": "sum = 1\n" };
    runHeadlessMock.mockImplementation(async (_emu, _source, argv, stdin) => ({
      ...outcome,
      stdout: outputs[stdin ?? argv.join(" ")],
      frameNotes: [X20],
    }));
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText(/hidden input 3/);
    const status = screen.getByRole("status").textContent ?? "";
    expect(status.split("changed x20 and did not put it back")).toHaveLength(2);
    expect(status).toContain('(input "3\\n"): a call in it breaks a stack rule: double_it');
    expect(status).toContain('(input "0\\n"): it prints something else: got "sum = 1\\n"');
    expect(status).toContain('(args "7"): it breaks the same rule as hidden input 1');
  });

  it("says each wrong output, though two are the same", async () => {
    answerWith(PASSING);
    printsFor({ ...RIGHT, "0\n": "sum = 1\n", "7": "sum = 1\n" });
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText(/hidden input 3/);
    expect((screen.getByRole("status").textContent ?? "").split('got "sum = 1\\n"')).toHaveLength(3);
  });

  it("marks solved past a register the whole program shares, and says it once as a note", async () => {
    answerWith(PASSING);
    notesOnCalls([SHARED]);
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText("all checks passed");
    expect(isSolved("hidden-exercise")).toBe(true);
    const status = screen.getByRole("status").textContent ?? "";
    expect(status.split("tick, called on line 49, changed x19")).toHaveLength(2);
    expect(status).toContain("note: tick, called on line 49");
    expect(status).toContain("That is not counted: the whole program uses x19 as one shared variable.");
    // The console, which knows no more than that x19 changed, keeps quiet on it.
    expect(screen.getByTestId("embed").getAttribute("data-shared")).toBe("19");
  });

  it.each([["type"], ["drop"], ["restore starter"]])(
    "lets the console speak of a shared register again once the source changes: %s",
    async (change) => {
      answerWith(PASSING);
      notesOnCalls([SHARED]);
      render(<ExerciseView exercise={hiddenExercise} />);
      fireEvent.click(screen.getByRole("button", { name: /check/i }));
      await screen.findByText("all checks passed");
      expect(screen.getByTestId("embed").getAttribute("data-shared")).toBe("19");

      fireEvent.click(screen.getByRole("button", { name: change }));
      expect(screen.getByTestId("embed").getAttribute("data-shared")).toBe("");
      // The results still say what the last check found.
      expect(screen.getByRole("status").textContent).toContain("note: tick, called on line 49");
    },
  );

  it("shares nothing for a source that changed while the hidden inputs ran", async () => {
    answerWith(PASSING);
    notesOnCalls([SHARED]);
    render(<ExerciseView exercise={hiddenExercise} />);
    fireEvent.click(screen.getByRole("button", { name: /check/i }));
    answerWith({ ...PASSING, source: "// another program" });

    await screen.findByText("all checks passed");
    expect(screen.getByTestId("embed").getAttribute("data-shared")).toBe("");
  });

  it("keeps an exercise solved when its old answer fails a check today", async () => {
    markSolved("another");
    markSolved("hidden-exercise");
    answerWith(PASSING);
    notesOnCalls([X20]);
    render(<ExerciseView exercise={hiddenExercise} />);
    expect(isSolved("hidden-exercise")).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    await screen.findByText(/hidden input 3/);
    expect(screen.getByRole("status").textContent).toContain("a call in it breaks a stack rule");
    expect(window.localStorage.getItem("aarch64-playground:practice:solved")).toBe('["another","hidden-exercise"]');
  });

  it("holds the hidden inputs back while the visible checks fail", () => {
    render(<ExerciseView exercise={hiddenExercise} />);

    fireEvent.click(screen.getByRole("button", { name: /check/i }));

    expect(screen.getByRole("status").textContent).toContain(
      "3 hidden inputs run once the checks above pass",
    );
    expect(runHeadlessMock).not.toHaveBeenCalled();
  });

  it("brings the results into view in answer to a check, and only then", () => {
    const scroll = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scroll, configurable: true });
    try {
      render(<ExerciseView exercise={writeExercise} />);
      expect(scroll).not.toHaveBeenCalled();

      fireEvent.click(screen.getByRole("button", { name: /check/i }));

      expect(scroll).toHaveBeenCalledTimes(1);
      expect(scroll.mock.contexts[0]).toBe(screen.getByRole("status"));
      expect(scroll.mock.calls[0][0]).toMatchObject({ block: "nearest" });
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe("ExerciseView arguments and instruction rules", () => {
  it("gives the embed an args box only when the exercise takes arguments", () => {
    const { unmount } = render(<ExerciseView exercise={{ ...writeExercise, args: "12 7" }} />);
    expect(screen.getByTestId("embed").getAttribute("data-showargs")).toBe("1");
    unmount();

    render(<ExerciseView exercise={{ ...writeExercise, args: "" }} />);
    expect(screen.getByTestId("embed").getAttribute("data-showargs")).toBeNull();
    // An empty args row would only say there is nothing to say.
    expect(screen.getByRole("region", { name: /specification/i }).textContent).not.toContain("args");
  });

  it("names forbidden instructions and scoped checks in plain words", () => {
    const exercise: Exercise = {
      ...writeExercise,
      acceptance: {
        results: [{ kind: "exit", equals: 0 }],
        structural: [
          { kind: "forbids-instruction", mnemonics: ["mul", "madd", "msub"] },
          { kind: "uses-instruction", mnemonic: "bl fact", in: "fact" },
          { kind: "forbids-literal", value: "%lo" },
        ],
      },
    };
    render(<ExerciseView exercise={exercise} />);
    const text = screen.getByRole("region", { name: /specification/i }).textContent ?? "";
    expect(text).toContain("does not use mul, madd or msub");
    expect(text).toContain("uses bl fact in fact");
    expect(text).toContain("does not contain %lo");
  });

  it("says which forbidden instruction a failing program used", () => {
    answerWith({ ...PASSING, source: "main:   madd    x0, x1, x2, x3\n        ret" });
    const exercise: Exercise = {
      ...writeExercise,
      acceptance: {
        results: [{ kind: "exit", equals: 0 }],
        structural: [{ kind: "forbids-instruction", mnemonics: ["mul", "madd"] }],
      },
    };
    render(<ExerciseView exercise={exercise} />);
    fireEvent.click(screen.getByRole("button", { name: /check/i }));
    expect(screen.getByRole("status").textContent).toContain("madd appears in your program");
  });
});
