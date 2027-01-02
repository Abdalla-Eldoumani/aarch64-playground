// The sheet on the shipped hub and the node build, with the editor stubbed: how
// the page counts a run's steps, and what becomes of them while the student types.
import "@/components/test/playground/helpers/no-motion";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ComponentProps, ReactElement, ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMemoryMap } from "@/lib/emulator/memory-map";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import type { RunPicture } from "@/lib/content/run-pictures";
import { mainRow } from "@/lib/playground/file-map";
import { doneAt, placeOf, type DrawnRun } from "@/lib/run-drawing/positions";
import { dispatchCommand, type DispatchContext } from "@/lib/terminal/dispatch";
import type { SavesPanel } from "@/components/panels/SavesPanel";
import type { SheetFrame } from "@/components/playground/Sheet";

const nodeRequire = createRequire(import.meta.url);
const wasm = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
const machines: InstanceType<typeof wasm.Emulator>[] = [];

// The web build of the wasm cannot load under node, so the hub's machine is
// a node one.
vi.mock("@/lib/emulator/emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/emulator")>();
  return {
    ...real,
    loadEmulator: async () => {
      await seen.loading;
      const emu = new wasm.Emulator();
      machines.push(emu);
      return new real.EmulatorInstance(emu);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
    loadMemoryMap: async () => normalizeMemoryMap(wasm.memoryMap()),
  };
});
// What the machine says while `late` is a list waits there, in the order it was said.
const answers = vi.hoisted(() => ({ late: null as { name: string; say: () => void }[] | null }));
vi.mock("@/lib/emulator/backend", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/backend")>();
  const tell = (name: string, say: () => void) => void (answers.late ? answers.late.push({ name, say }) : say());
  const pickBackend = () =>
    new Proxy(real.pickBackend(), {
      get(backend, name: string) {
        const its: unknown = Reflect.get(backend, name, backend);
        if (typeof its !== "function") return its;
        if (name === "onSnapshot") return (hear: (snap: unknown) => void) => backend.onSnapshot((snap) => tell(name, () => hear(snap)));
        return (...args: unknown[]) => {
          const answer: unknown = its.apply(backend, args);
          if (!(answer instanceof Promise)) return answer;
          return new Promise((done, fail) => void answer.then((value) => tell(name, () => done(value)), fail));
        };
      },
    });
  return { ...real, pickBackend };
});
const seen = vi.hoisted(() => ({ hub: null as unknown, editor: null as unknown, lines: [] as (number | null)[], loading: Promise.resolve(), tries: null as Promise<void> | null, terminal: null as unknown, saves: null as unknown }));
vi.mock("@/lib/emulator/use-emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/use-emulator")>();
  const useEmulator = (start?: boolean) => {
    const emu = real.useEmulator(start);
    const { tries } = seen;
    const tryBuild: EmulatorState["tryBuild"] = (...text) => tries!.then(() => emu.tryBuild(...text));
    return (seen.hub = tries ? { ...emu, tryBuild } : emu);
  };
  return { ...real, useEmulator };
});
/** Holds the tries of a text until the returned function is called. They answer in order, as a worker's do. */
const holdTries = () => {
  let answer = () => {};
  seen.tries = new Promise<void>((done) => (answer = done));
  // The hub is wrapped as the page renders.
  act(() => editor().onCursorChange({ line: 1, col: 2 }));
  return () => act(async () => answer());
};
const hub = () => seen.hub as EmulatorState;

interface EditorProps {
  currentLine: number | null;
  followCurrentLine: boolean;
  assemblyErrors: { line: number }[];
  onChange: (value: string, typed?: boolean) => void;
  onCursorChange: (at: { line: number; col: number }) => void;
  sheet: SheetFrame;
}
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: EditorProps) => {
    seen.editor = props;
    if (seen.lines.at(-1) !== props.currentLine) seen.lines.push(props.currentLine);
    return <div />;
  },
}));
const editor = () => seen.editor as EditorProps;

vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
vi.mock("@/components/playground/use-debug-panes", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/components/playground/use-debug-panes")>();
  const useDebugPanes: typeof real.useDebugPanes = (params) => {
    seen.terminal = params.buildTerminalContext;
    const panes = real.useDebugPanes(params);
    seen.saves = (panes.saves as ReactElement<{ children: ReactElement }>).props.children.props;
    return panes;
  };
  return { ...real, useDebugPanes };
});
vi.mock("@/components/panels/RegisterPanel", () => ({ RegisterPanel: () => <div /> }));
vi.mock("@/components/panels/ConsolePanel", () => ({ ConsolePanel: () => <div /> }));
vi.mock("@/components/panels/TerminalPane", () => ({ TerminalPane: () => <div /> }));
vi.mock("@/components/playground/ResizableLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/ResizableLayout")>()),
  ResizableLayout: ({ rows, program, report }: { rows: ReactNode; program: ReactNode; report: ReactNode }) => (
    <div>
      {rows}
      {program}
      {report}
    </div>
  ),
  PaneSplit: ({ first, second }: { first: ReactNode; second: ReactNode }) => (
    <div>
      {first}
      {second}
    </div>
  ),
}));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));

import { EmbeddablePlayground, type EmbeddablePlaygroundHandle } from "@/components/playground/EmbeddablePlayground";

/** Prints 7, then 8. */
const TWO = `        .data
fmt:    .string "%d "
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w19, 7
next:   ldr     x0, =fmt
        mov     w1, w19
        bl      printf
        add     w19, w19, 1
        cmp     w19, 9
        b.lt    next
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
/** As many steps as the page counts: three, six for each number, and three. */
const STEPS = 18;
/** Prints the number it reads. */
const ASKS = `        .data
in:     .string "%d"
        .bss
n:      .skip   4
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        ldr     x0, =in
        ldr     x1, =n
        ldr     w1, [x1]
        bl      printf
        ldp     x29, x30, [sp], 16
        ret
`;
/** TWO's run, as far as it says where its steps lie. */
const drawnRunOf = () => ({ first: 0, count: STEPS, total: STEPS }) as DrawnRun;
const lineOf = (text: string) => TWO.split("\n").findIndex((line) => line.includes(text)) + 1;

let page: EmbeddablePlaygroundHandle;
const slider = () => screen.getByRole<HTMLInputElement>("slider", { name: "replay step slider" });
const stands = (step: number, of: number) =>
  waitFor(() => expect([slider().value, slider().max]).toEqual([String(step), String(of)]), { timeout: 3000 });
const isFaded = () => document.querySelector(".listing-body")!.hasAttribute("data-ahead");
const type = (text: string) => act(() => editor().onChange(text, true));
const press = async (name: string) => {
  fireEvent.click(screen.getAllByRole("button", { name })[0]);
  await act(() => new Promise<void>((done) => setTimeout(done, 20)));
};
const open = async (source: string, of: number) => {
  render(<EmbeddablePlayground ref={(handle) => void (page = handle!)} chrome="full" startSource={source} startFiles={[]} />);
  await stands(0, of);
};

beforeEach(() => {
  window.localStorage.setItem("aarch64-playground:backend", "main");
  // A sheet as wide as a screen has: jsdom gives every box the width 0.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 400, 24));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  // jsdom has no pointer capture.
  const held = new Set<Element>();
  Object.assign(HTMLElement.prototype, {
    setPointerCapture(this: Element) {
      held.add(this);
    },
    hasPointerCapture(this: Element) {
      return held.has(this);
    },
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  cleanup();
  for (const emu of machines.splice(0)) emu.free();
  seen.tries = null;
  seen.loading = Promise.resolve();
  answers.late = null;
  window.localStorage.clear();
});

describe("the steps of a run", () => {
  it("are there with no press, and a library call is one of them", async () => {
    await open(TWO, STEPS);
    expect(hub().stepCount).toBe(0);
    act(() => void fireEvent.change(slider(), { target: { value: "6" } }));
    await waitFor(() => expect(hub().stdout).toBe("7 "));
    await stands(6, STEPS);
    // The machine takes printf's own steps too, and the page shows none of them.
    expect(hub().stepCount).toBeGreaterThan(6);
    expect(screen.getByLabelText("6 instructions executed")).toBeTruthy();
    expect(slider().getAttribute("aria-valuetext")).toMatch(/^step 6 of 18, line 11: /);
    // The band is on the row of the line that runs next, which is the twelfth.
    expect(document.querySelector<HTMLElement>(".listing-band")!.style.transform).toBe("translateY(calc(11 * var(--row)))");

    await press("back");
    await stands(5, STEPS);
    expect(hub().stdout).toBe("");
    expect(hub().stepCount).toBe(5);
  });

  it("go back as far as the start, and the line that runs next is followed there", async () => {
    await open(TWO, STEPS);
    // Nobody asked to be taken to main when the page opened.
    expect(editor().followCurrentLine).toBe(false);
    await press("run");
    await stands(STEPS, STEPS);
    expect(editor().currentLine).toBeNull();
    await press("reset");
    await stands(0, STEPS);
    await waitFor(() => expect([editor().currentLine, editor().followCurrentLine]).toEqual([lineOf("main:"), true]));
    expect(hub().stdout).toBe("");
  });

  it("are walked by the marker to where the run came to, and it does not go there and come back", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }) as never);
    await open(TWO, STEPS);
    seen.lines = [lineOf("main:")];
    await press("run");
    await waitFor(() => expect(seen.lines.at(-1)).toBeNull(), { timeout: 3000 });
    await act(() => new Promise<void>((done) => setTimeout(done, 700)));
    // Over the program's lines, and off it once: at its end no line runs next.
    expect(seen.lines.length).toBeGreaterThan(4);
    expect(seen.lines.indexOf(null)).toBe(seen.lines.length - 1);
  });
});

describe("a drag over the timeline", () => {
  it("moves the run, and one that only comes past it does not", async () => {
    await open(TWO, STEPS);
    const grip = document.querySelector(".listing-grip")!;
    const drag = { buttons: 1, clientX: 200 };
    fireEvent.pointerMove(grip, drag);
    await act(() => new Promise<void>((done) => setTimeout(done, 50)));
    await stands(0, STEPS);
    fireEvent.pointerDown(grip, { button: 0, buttons: 1, clientX: 2 });
    fireEvent.pointerMove(grip, drag);
    await waitFor(() => expect(Number(slider().value)).toBeGreaterThan(4));
  });
});

describe("a program that takes the terminal over", () => {
  it("is code only, with no step that nobody knows", async () => {
    await open(TWO, STEPS);
    const snake = readFileSync(path.join(process.cwd(), "public/examples/cpsc355/snake.s"), "utf8");
    type(snake);
    await waitFor(() => expect(screen.queryByRole("slider", { name: "replay step slider" })).toBeNull(), { timeout: 3000 });
    expect(document.querySelector(".listing-tag")).toBeNull();
    // Its first instruction, two rows under the label.
    expect(editor().currentLine).toBe(mainRow(snake)! + 2);
  });
});

describe("the row that is brought into view", () => {
  const MAIN = lineOf("main:");

  it("is the program's first line as the page opens, with what follows it, and typing asks for none", async () => {
    await open(TWO, STEPS);
    const { goal } = editor().sheet;
    expect(goal).toEqual({ row: MAIN, foot: MAIN + 3 });
    type(`\n${TWO}`);
    await act(() => new Promise<void>((done) => setTimeout(done, 400)));
    expect(hub().program?.source).toBe(`\n${TWO}`);
    expect(editor().sheet.goal?.row ?? MAIN).toBe(MAIN);
  });

  it("is that line again after an Assemble", async () => {
    await open(TWO, STEPS);
    type(`\n${TWO}`);
    await press("assemble");
    await waitFor(() => expect(editor().sheet.goal).toEqual({ row: MAIN + 1, foot: MAIN + 4 }));
    await press("step");
    await stands(1, STEPS);
    expect(editor().sheet.goal).toEqual({ row: MAIN + 2, foot: MAIN + 2 });
  });

  it("is the line that stops the build of a program that opens with a mistake", async () => {
    const wrong = TWO.replace("mov     w1, w19", "mov     w1,");
    render(<EmbeddablePlayground chrome="full" startSource={wrong} startFiles={[]} />);
    await waitFor(() => expect(editor().assemblyErrors).toMatchObject([{ line: lineOf("mov     w1, w19") }]));
    expect(editor().sheet.goal?.row).toBe(lineOf("mov     w1, w19"));
  });

  it("is the line with main before there is a build, in a frame too", async () => {
    let load = () => {};
    seen.loading = new Promise<void>((done) => (load = done));
    const { container } = render(<EmbeddablePlayground chrome="embed" startSource={TWO} />);
    expect(container.querySelector<HTMLElement>(".listing-scroll")!.style.getPropertyValue("--foot")).toBe(`${(MAIN + 3) * 20}px`);
    load();
    await act(() => new Promise<void>((done) => setTimeout(done, 50)));
  });
});

describe("a change of the text", () => {
  it("is built by itself, and the run stands at the same step of it", async () => {
    await open(TWO, STEPS);
    act(() => void fireEvent.change(slider(), { target: { value: "6" } }));
    await waitFor(() => expect(hub().stdout).toBe("7 "));
    const next = editor().currentLine;
    expect(next).not.toBeNull();
    type(TWO.replace("w19, 7", "w19, 5"));
    // Nobody knows yet that it does not build, so nothing of the run goes.
    expect([isFaded(), editor().currentLine]).toEqual([false, next]);
    await stands(6, STEPS + 12);
    expect(hub().stdout).toBe("5 ");
    expect(isFaded()).toBe(false);
    // A build that came with the typing scrolls nothing.
    expect(editor().followCurrentLine).toBe(false);
  });

  it("takes the run along with the lines it moves, before it is built", async () => {
    await open(TWO, STEPS);
    act(() => void fireEvent.change(slider(), { target: { value: "6" } }));
    await waitFor(() => expect(hub().stdout).toBe("7 "));
    const next = editor().currentLine!;
    const answer = holdTries();
    type(`\n\n${TWO}`);
    expect(editor().currentLine).toBe(next + 2);
    type(`\n${TWO}`);
    expect(editor().currentLine).toBe(next + 1);
    await answer();
    await stands(6, STEPS);
    expect(editor().currentLine).toBe(next + 1);
  });

  it("leaves a finished run at its end", async () => {
    await open(TWO, STEPS);
    await press("run");
    await stands(STEPS, STEPS);
    type(TWO.replace("w19, 9", "w19, 8"));
    await stands(STEPS - 6, STEPS - 6);
    expect(hub().stdout).toBe("7 ");
  });

  it("has the input that was given to the run before", async () => {
    await open(ASKS, 4);
    act(() => hub().pushStdin("42\n"));
    await press("run");
    await waitFor(() => expect(hub().stdout).toBe("42"));
    const all = Number(slider().max);
    type(ASKS.replace("        ldp ", "        mov     w0, 0\n        ldp "));
    await stands(all + 1, all + 1);
    expect(hub().stdout).toBe("42");
  });
});

describe("a press on Assemble", () => {
  it("empties the console at once where the text is the one that is built", async () => {
    await open(TWO, STEPS);
    await press("run");
    await stands(STEPS, STEPS);
    const answer = holdTries();
    await press("assemble");
    expect(hub().stdout).toBe("");
    await answer();
    await stands(0, STEPS);
  });

  it("whose text took long to try does not undo the run that was pressed after it", async () => {
    await open(TWO, STEPS);
    await press("step");
    await stands(1, STEPS);
    type(TWO.replace("w19, 7", "w19, 6"));
    const answer = holdTries();
    await press("assemble");
    await press("run");
    await act(() => new Promise<void>((done) => setTimeout(done, 400)));
    await answer();
    await act(() => new Promise<void>((done) => setTimeout(done, 400)));
    await stands(STEPS + 6, STEPS + 6);
    expect(hub().stdout).toBe("6 7 8 ");
  });
});

describe("a press before the answer to the one before it", () => {
  // The program stands before its fifth line, with a breakpoint after each call.
  const START = 3;
  const SAVED = 5;
  const next = (from: number, ...stops: number[]) => Math.min(...[6, 12, STEPS, ...stops].filter((step) => step > from));
  let text = TWO;
  let typed = 0;
  const saves = () => seen.saves as ComponentProps<typeof SavesPanel>;
  /** What each press does, and the step it comes to from another. */
  const PRESSES: Record<string, { press: () => unknown; to: (from: number) => number; goesOn?: true; isRun?: true }> = {
    assemble: { press: () => page.assemble(), to: () => 0 },
    "assemble and run": { press: () => page.assembleAndRun(), to: () => 6, isRun: true },
    reset: { press: () => page.reset(), to: () => 0 },
    jump: { press: () => fireEvent.change(slider(), { target: { value: "9" } }), to: () => 9 },
    step: { press: () => page.step(), to: (from) => from + 1, goesOn: true },
    back: { press: () => page.stepBack(), to: (from) => Math.max(0, from - 1), goesOn: true },
    run: { press: () => page.run(), to: (from) => next(from), goesOn: true, isRun: true },
    "step over": { press: () => page.runUntil("over"), to: (from) => from + 1, goesOn: true, isRun: true },
    "step out": { press: () => page.runUntil("out"), to: (from) => next(from), goesOn: true, isRun: true },
    "run to cursor": { press: () => page.runUntil("cursor"), to: (from) => next(from, 5, 11), goesOn: true, isRun: true },
    "load a save": { press: () => saves().onLoadState((text = TWO)), to: () => SAVED },
    "restore a bookmark": {
      press: () => {
        editor().onChange((text = TWO));
        return saves().onRestoreBookmark({ source: TWO, args: "", stdin: "", stepCount: SAVED });
      },
      to: () => SAVED,
      isRun: true,
    },
    typing: { press: () => editor().onChange((text = `${TWO}// ${typed++}\n`), true), to: (from) => from },
  };
  const TOLD = ["tryBuild", "assemble", "loadState", "record", "seek", "runUntilBreak", "reset"];

  const pause = (ms: number) => act(() => new Promise<void>((done) => setTimeout(done, ms)));
  const now = () => `${screen.queryByRole<HTMLInputElement>("slider", { name: "replay step slider" })?.value} "${hub().stdout}"`;
  const at = (step: number) => `${step} "${step > 5 ? "7 " : ""}${step > 11 ? "8 " : ""}"`;
  /** Lets the machine's answers come, and waits until nothing changes any more. */
  const settled = async () => {
    const late = answers.late ?? [];
    answers.late = null;
    // One after the other, as a worker's come.
    for (const { say } of late) await act(async () => say());
    let was = "";
    for (let same = 0, looks = 0; same < 3 && looks < 400; looks++) {
      await pause(5);
      const is = now();
      const isBuilt = hub().program?.forTool || hub().program?.workspace.main === text;
      same = is === was && isBuilt && !hub().isRunning ? same + 1 : 0;
      was = is;
    }
  };
  /** Lets the next answer come that says something of the program. False where none is on its way. */
  const hear = async () => {
    for (let looks = 0; looks < 30; looks++) {
      const late = answers.late!;
      const upTo = late.findIndex(({ name }) => TOLD.includes(name));
      if (upTo >= 0) {
        await act(async () => late.splice(0, upTo + 1).forEach(({ say }) => say()));
        return true;
      }
      await pause(10);
    }
    return false;
  };
  const press = (name: string) => act(async () => void PRESSES[name].press());
  const begin = async () => {
    act(() => void fireEvent.change(slider(), { target: { value: String(START) } }));
    await settled();
    answers.late = [];
  };
  const openStopped = async () => {
    text = TWO;
    await open(TWO, STEPS);
    act(() => hub().toggleBreakpoint(lineOf("add ")));
    act(() => editor().onCursorChange({ line: lineOf("bl "), col: 1 }));
    act(() => void fireEvent.change(slider(), { target: { value: String(SAVED) } }));
    await settled();
    // Under the name that is its text.
    act(() => saves().onSaveState(TWO));
    act(() => void fireEvent.change(slider(), { target: { value: "0" } }));
    await settled();
  };

  it("counts a step from where the run before it came to, where both waited in the line", async () => {
    await openStopped();
    await begin();
    for (const name of ["step", "run", "step"]) await press(name);
    await settled();
    // The run may still be on when the step's turn comes, which refuses it.
    expect([at(6), at(7)]).toContain(now());
  });

  it.each(Object.keys(PRESSES))("%s: the newest press wins, or goes on from where that one goes", async (first) => {
    await openStopped();
    await begin();
    await press(first);
    let most = 0;
    while (await hear()) most++;
    expect(most).toBeGreaterThan(0);
    await settled();
    const wrong: string[] = [];
    for (const [second, { to, goesOn }] of Object.entries(PRESSES)) {
      // Before any answer, and while the last one is on its way.
      for (const heard of new Set([0, most - 1])) {
        await begin();
        await press(first);
        for (let n = 0; n < heard; n++) await hear();
        await press(second);
        await settled();
        const there = PRESSES[first].to(START);
        // A run that is on refuses what would go on from it.
        const right = PRESSES[first].isRun && goesOn ? [at(there), at(to(there))] : [at(to(there))];
        if (!right.includes(now())) wrong.push(`${second} after ${heard} answers: ${now()}, not ${right.join(" or ")}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it.each(["step", "back"])("refuses %s while a run is on", async (name) => {
    await openStopped();
    await begin();
    await press("run");
    await waitFor(() => expect(hub().isRunning).toBe(true));
    await press(name);
    await pause(100);
    expect(hub().isRunning).toBe(true);
    await settled();
    expect(now()).toBe(at(6));
  });

  /** Each line of the terminal gets one of its own. */
  const context = () => (seen.terminal as () => DispatchContext)();

  it("leaves the machine to the page where the terminal's gcc ends after it", async () => {
    await openStopped();
    act(() => context().writeVfs("prog.s", TWO));
    const wrong: string[] = [];
    for (const [name, { to }] of Object.entries(PRESSES)) {
      if (hub().program?.forTool) await press("assemble");
      await settled();
      await begin();
      context().built.clear();
      let gcc: ReturnType<typeof dispatchCommand> | null = null;
      await act(async () => void (gcc = dispatchCommand("gcc prog.s -o prog", context())));
      await press(name);
      await settled();
      await act(async () => void (await gcc));
      expect(await gcc!).toMatchObject({ status: "ok" });
      await settled();
      // What is typed runs nothing, so the terminal's program stays.
      const isRight = name === "typing" ? hub().program?.forTool : now() === at(to(START)) && !hub().program?.forTool;
      if (!isRight) wrong.push(`${name}: ${now()}, not ${at(to(START))}`);
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  it("leaves the machine to the program that the terminal starts as its gcc ends", async () => {
    await open((text = TWO), STEPS);
    act(() => context().writeVfs("prog.s", TWO));
    /** One after the other, the ones named `but` not yet. */
    const answer = async (isDone: () => boolean, but = "") => {
      for (let n = 0; n < 400 && !isDone(); n++) {
        const next = answers.late!.findIndex(({ name }) => name !== but);
        if (next >= 0) await act(async () => answers.late!.splice(next, 1)[0].say());
        await pause(5);
      }
    };
    await begin();
    let isBuilt = false;
    await act(async () => void dispatchCommand("gcc prog.s -o prog", context()).then(({ status }) => (isBuilt = status === "ok")));
    // The page has the program by then, and not what it does.
    await answer(() => isBuilt, "record");
    expect(isBuilt).toBe(true);
    let said: string[] | null = null;
    await act(async () => void dispatchCommand("./prog", context()).then(({ lines }) => (said = lines)));
    await answer(() => said !== null);
    expect(said).toEqual(["7 8 ", expect.stringMatching(/^\[exit \d+\]$/)]);
    expect(hub().program?.forTool).toBe(true);
  }, 30_000);
});

describe("a program that is not ready yet", () => {
  const PICTURE = { drawing: "<svg/>", timeline: "<svg/>", values: [], steps: STEPS, end: { registers: [] }, lastCall: null } as unknown as RunPicture;
  const copy = () => document.querySelector(".listing-code")!;
  const tick = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
  /** A frame as the server sent it, with the machine on its way for as long as the returned function is not called. */
  const openAtRest = () => {
    let load = () => {};
    seen.loading = new Promise<void>((done) => (load = done));
    render(<EmbeddablePlayground chrome="embed" startSource={TWO} picture={PICTURE} />);
    return load;
  };

  // The timeline is 400 wide in here, and its steps lie where the drawing has them.
  it.each([
    ["timeline", ".listing-grip"],
    ["drawing", ".listing-glass"],
  ])("goes to the step that was pressed on its %s", async (_, where) => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
    const load = openAtRest();
    const on = document.querySelector(where)!;
    fireEvent.pointerDown(on, { button: 0, buttons: 1, clientX: 20 });
    await tick();
    expect(document.querySelector(where)).toBe(on);
    fireEvent.pointerMove(on, { buttons: 1, clientX: 200 });
    fireEvent.pointerUp(on, { button: 0, clientX: 200 });
    load();
    await waitFor(() => expect(slider().max).toBe(String(STEPS)), { timeout: 3000 });
    const asked = doneAt(drawnRunOf(), placeOf(drawnRunOf(), 400, STEPS - 1), 200);
    expect(asked).toBeGreaterThan(4);
    expect(asked).toBeLessThan(STEPS - 2);
    await stands(asked, STEPS);
  });

  it("has the breakpoint that was set first, and stops at it", async () => {
    const load = openAtRest();
    const add = lineOf("add ");
    fireEvent.click(screen.getByRole("button", { name: /^breakpoints, none set/ }), { detail: 1, clientY: add * 20 - 10 });
    await tick();
    expect(screen.getByRole("button", { name: new RegExp(`^breakpoints on line ${add}:`) })).toBeTruthy();
    load();
    await stands(STEPS, STEPS);
    await press("run");
    await stands(6, STEPS);
  });

  it("has Monaco take the copy's place after the press that is under way, with what was typed on it", async () => {
    await open(TWO, STEPS);
    const keys = [{ key: "a" }, { key: "B", shiftKey: true }, { key: "Enter" }, { key: "ArrowLeft", shiftKey: true }, { key: "Backspace" }, { key: "a", ctrlKey: true }];
    // An arrow alone scrolls, before there is a caret that it could move.
    expect(fireEvent.keyDown(copy(), { key: "ArrowDown" })).toBe(true);
    fireEvent.pointerDown(copy(), { button: 0, clientX: 90, clientY: 30 });
    // A place pressed on the sheet is one of Monaco's only once nothing lies over it.
    let left: unknown = null;
    const goOn = vi.fn((handed: unknown) => {
      expect(document.querySelector("[data-gutter-line]")).toBeNull();
      left = handed;
    });
    act(() => editor().sheet.takeOver(goOn));
    await tick();
    expect(goOn).not.toHaveBeenCalled();
    for (const key of keys) expect(fireEvent.keyDown(copy(), key)).toBe(false);
    expect(fireEvent.keyDown(copy(), { key: "F5" })).toBe(true);
    fireEvent.paste(copy(), { clipboardData: { getData: () => "nop" } });
    fireEvent.pointerUp(window);
    await waitFor(() => expect(goOn).toHaveBeenCalledTimes(1));
    expect(left).toMatchObject({
      press: { x: 90, y: 30 },
      typed: [
        { id: "type", payload: { text: "a" } },
        { id: "type", payload: { text: "B" } },
        { id: "type", payload: { text: "\n" } },
        { id: "cursorLeftSelect" },
        { id: "deleteLeft" },
        { id: "editor.action.selectAll" },
        { id: "paste", payload: { text: "nop" } },
      ],
    });
  });
});

describe("a press on Reset", () => {
  const settled = () => act(() => new Promise<void>((done) => setTimeout(done, 400)));

  it("drops the run that waits for the typed text", async () => {
    await open(TWO, STEPS);
    type(TWO.replace("w19, 7", "w19, 6"));
    const answer = holdTries();
    await press("run");
    await press("reset");
    await answer();
    await settled();
    await stands(0, STEPS + 6);
    expect(hub().stdout).toBe("");
  });

  it("draws the run that is pressed while the program is built again", async () => {
    await open(TWO, STEPS);
    await press("step");
    await stands(1, STEPS);
    const answer = holdTries();
    await press("reset");
    await press("run");
    await answer();
    await stands(STEPS, STEPS);
    expect(hub().stdout).toBe("7 8 ");
  });

  it("drops the assemble and run whose text is being tried", async () => {
    await open(TWO, STEPS);
    type(TWO.replace("w19, 7", "w19, 6"));
    const answer = holdTries();
    act(() => page.assembleAndRun());
    await press("reset");
    await answer();
    await settled();
    await stands(0, STEPS + 6);
    expect(hub().stdout).toBe("");
  });

  it("drops the run that waits for the emulator in a lesson's frame", async () => {
    let load = () => {};
    seen.loading = new Promise<void>((done) => (load = done));
    render(<EmbeddablePlayground chrome="embed" startSource={TWO} />);
    await press("run");
    await press("reset");
    load();
    await settled();
    await stands(0, STEPS);
    expect(hub().stdout).toBe("");
  });
});

describe("a text that does not build", () => {
  const WRONG = TWO.replace("mov     w1, w19", "mov     w1,");
  const AT = lineOf("mov     w1, w19");

  it("keeps the last drawing, and a step goes on in the program it is of", async () => {
    await open(TWO, STEPS);
    const { program } = hub();
    act(() => editor().onCursorChange({ line: AT, col: 20 }));
    type(WRONG);
    await act(() => new Promise<void>((done) => setTimeout(done, 400)));
    expect(isFaded()).toBe(true);
    expect(hub().program).toBe(program);
    // The caret is still on the line, so it may only be half typed.
    expect(editor().assemblyErrors).toEqual([]);

    await press("step");
    await stands(1, STEPS);
    expect(hub().program).toBe(program);
    expect(editor().assemblyErrors).toMatchObject([{ line: AT }]);

    type(TWO);
    await waitFor(() => expect(isFaded()).toBe(false));
    expect(editor().assemblyErrors).toEqual([]);
    await stands(1, STEPS);
  });

  it("says so once the caret leaves the line", async () => {
    await open(TWO, STEPS);
    act(() => editor().onCursorChange({ line: AT, col: 20 }));
    type(WRONG);
    await act(() => new Promise<void>((done) => setTimeout(done, 400)));
    expect(editor().assemblyErrors).toEqual([]);
    act(() => editor().onCursorChange({ line: 1, col: 1 }));
    expect(editor().assemblyErrors).toMatchObject([{ line: AT }]);
  });

  it("says so two seconds after the last key, and no sooner, with the caret still there", async () => {
    await open(TWO, STEPS);
    act(() => editor().onCursorChange({ line: AT, col: 20 }));
    type(WRONG);
    await waitFor(() => expect(isFaded()).toBe(true));
    await act(() => new Promise<void>((done) => setTimeout(done, 1000)));
    expect(editor().assemblyErrors).toEqual([]);
    await waitFor(() => expect(editor().assemblyErrors).toMatchObject([{ line: AT }]), { timeout: 2000 });
  });

  it("names no line that has other words by now as the one that runs next", async () => {
    await open(TWO, STEPS);
    expect(editor().currentLine).toBe(lineOf("main:"));
    type(`\n${TWO}`);
    type(`\n${TWO.replace("main:   stp ", "main:   stpp ")}`);
    await waitFor(() => expect(editor().currentLine).toBeNull());
    // The other lines do, and the run stands beside them.
    type(`\n${TWO.replace("mov     w1, w19", "mov     w1,")}`);
    await waitFor(() => expect(editor().currentLine).toBe(lineOf("main:") + 1));
    expect(isFaded()).toBe(true);
    expect(page.getFiles()).toEqual([]);
  });
});
