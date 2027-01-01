// The sheet on the shipped hub and the node build, with the editor stubbed: how
// the page counts a run's steps, and what becomes of them while the student types.
import "@/components/test/playground/helpers/no-motion";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMemoryMap } from "@/lib/emulator/memory-map";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import { mainRow } from "@/lib/playground/file-map";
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
const seen = vi.hoisted(() => ({ hub: null as unknown, editor: null as unknown, lines: [] as (number | null)[], loading: Promise.resolve(), tries: null as Promise<void> | null }));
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
vi.mock("@/components/panels/RegisterPanel", () => ({ RegisterPanel: () => <div /> }));
vi.mock("@/components/panels/ConsolePanel", () => ({ ConsolePanel: () => <div /> }));
vi.mock("@/components/panels/TerminalPane", () => ({ TerminalPane: () => <div /> }));
vi.mock("@/components/playground/ResizableLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/ResizableLayout")>()),
  ResizableLayout: ({ editor }: { editor: ReactNode }) => <div>{editor}</div>,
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
    expect(container.querySelector<HTMLElement>(".listing-page")!.style.getPropertyValue("--foot")).toBe(`${(MAIN + 3) * 20}px`);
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
