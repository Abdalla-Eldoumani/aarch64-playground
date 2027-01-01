// Which program the page's Run runs once the terminal has built or run one, and
// where its output shows: Run carries on whatever stands stopped, whoever
// started it, and only right after a gcc, with nothing stopped, does it start
// the editor's program. On the shipped hub, terminal pane and node build; the
// editor and xterm are stubbed.
import "@/components/test/playground/helpers/no-motion";
import { createRequire } from "node:module";
import path from "node:path";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMemoryMap } from "@/lib/emulator/memory-map";

const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
const machines: InstanceType<typeof wasm.Emulator>[] = [];

vi.mock("@/lib/emulator/emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/emulator")>();
  return {
    ...real,
    loadEmulator: async () => {
      const emu = new wasm.Emulator();
      machines.push(emu);
      return new real.EmulatorInstance(emu);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
    loadMemoryMap: async () => normalizeMemoryMap(wasm.memoryMap()),
  };
});
/** What the editor marks, and where its breakpoints are. */
const marks = vi.hoisted(() => ({ line: null as number | null, errors: [] as number[], dots: [] as number[] }));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (p: {
    value: string;
    onChange: (text: string) => void;
    onToggleBreakpoint: (line: number) => void;
    currentLine: number | null;
    assemblyErrors: { line: number }[];
    breakpoints: Set<number>;
  }) => (
    Object.assign(marks, { line: p.currentLine, errors: p.assemblyErrors.map((e) => e.line), dots: [...p.breakpoints] }),
    <>
      <button onClick={() => p.onToggleBreakpoint(14)}>dot</button>
      <button onClick={() => p.onToggleBreakpoint(11)}>dot in the loop</button>
      <button onClick={() => p.onChange(`${p.value}\n`)}>edit</button>
    </>
  ),
}));
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
vi.mock("@/components/playground/lazy-panels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/lazy-panels")>()),
  TerminalPane: (await import("@/components/panels/TerminalPane")).TerminalPane,
}));
vi.mock("@/components/playground/ResizableLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/ResizableLayout")>()),
  PaneSplit: ({ first, second }: { first: ReactNode; second: ReactNode }) => (
    <>
      {first}
      {second}
    </>
  ),
}));

/** The rows of the pane as a terminal draws them, and the way to type at it. */
const xterm = vi.hoisted(() => ({
  written: "",
  type: (() => {}) as (data: string, key: string) => void,
}));
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    textarea = document.createElement("textarea");
    options = {};
    cols = 80;
    rows = 24;
    buffer = { active: { type: "normal" } };
    _core = { registerCsiHandler: () => {} };
    onKey(hear: (e: { key: string; domEvent: { key: string } }) => void) {
      const before = xterm.type;
      xterm.type = (data, key) => (hear({ key: data, domEvent: { key } }), before(data, key));
      return { dispose: () => {} };
    }
    onData(hear: (data: string) => void) {
      const before = xterm.type;
      xterm.type = (data, key) => (before(data, key), hear(data));
      return { dispose: () => {} };
    }
    open = (box: HTMLElement) => void box.appendChild(this.textarea);
    focus = () => this.textarea.focus();
    write = (text: string) => void (xterm.written += text);
    writeln = (text: string) => this.write(`${text}\n`);
    loadAddon() {}
    attachCustomKeyEventHandler() {}
    onResize = () => ({ dispose: () => {} });
    dispose() {}
  },
}));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: class { proposeDimensions() {} fit() {} } }));

const files = vi.hoisted(() => ({ kept: {} as Record<string, Uint8Array> }));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: async () => files.kept,
  savePersistedVfs: async () => {},
}));

import { EmbeddablePlayground } from "@/components/playground/EmbeddablePlayground";
import "@/lib/emulator/stop-reason";

/** Counts to `turns` and prints the word and the count. The loop starts on line
 *  10, and line 14 is `print`, or the `extra` before it. */
const program = (word: string, extra = "", turns = 3) => `        .data
fmt:    .string "${word} %d\\n"
in:     .string "%d"
        .text
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        ldr     w20, =${turns}
        mov     w19, 0
loop:   add     w19, w19, 1
        cmp     w19, w20
        b.lt    loop
        nop
${extra}print:  mov     w1, w19
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 32
        ret
`;
const ASK = "        ldr     x0, =in\n        add     x1, x29, 24\n        bl      scanf\n        ldr     w19, [x29, 24]\n";
const kept = {
  "t.s": program("terminal", "        mov     w19, 77\n"),
  "ask.s": program("asked", ASK),
  // The editor's own, one beside it, and two that stop at a fault on line 10.
  "editor.s": program("editor"),
  "help.s": "        .global help\nhelp:   ret\n",
  "crash.s": program("editor").replace("loop:   add     w19, w19, 1", "loop:   ldr     x19, [x19]"),
  "other.s": program("editor").replace("loop:   add     w19, w19, 1", "loop:   ldr     x19, [x19]\n        nop"),
  "long.s": program("long", "", 400_000),
  // Sleeps 50 ms each time round.
  "slow.s": program("slow", "", 9).replace("w19, 1\n", "w19, 1\n        ldr     w0, =50000\n        bl      usleep\n        ldr     w20, =9\n"),
};
files.kept = Object.fromEntries(Object.entries(kept).map(([name, text]) => [name, new TextEncoder().encode(text)]));

const page = () => document.body;
const button = (name: string) => screen.getAllByRole("button", { name })[0] as HTMLButtonElement;
const steps = () => page().querySelector('[role="status"][aria-label$="executed"]')?.getAttribute("aria-label") ?? "";
const turn = (ms = 60) => act(() => new Promise((done) => setTimeout(done, ms)));
/** The pane's rows, each as it reads once a prompt was wiped from it. */
const rows = () =>
  xterm.written
    .replace(/\x1b\[!p|\x1b\[\?\w+|\x1b\]104\x07/g, "")
    .split(/\r?\n/)
    .map((row) => row.slice(row.lastIndexOf("\x1b[2K") + 1).replace(/^\[2K/, ""))
    .filter(Boolean);
const atPrompt = () => rows().at(-1) === "$ ";

const isDone = () => atPrompt() && !button("run").disabled;
const isAsking = () => screen.queryAllByText(/waiting for input/).length > 0;

/** What the student does: a line typed at the prompt, or a button or a tab of the
 *  page. A line that ends in `...` is left at its work. */
async function does(...acts: string[]) {
  for (const what of acts) {
    const line = what.replace(/\.\.\.$/, "");
    if (/^(gcc|gdb|\d|\.\/)/.test(line)) {
      for (const key of [...line]) xterm.type(key, key);
      xterm.type("\r", "Enter");
    } else if (/^(stack|console)$/.test(line)) fireEvent.click(screen.getByRole("tab", { name: new RegExp(`^${line}`, "i") }));
    else await act(async () => void fireEvent.click(button(line)));
    await turn();
    if (line === what) await waitFor(() => expect(isDone() || isAsking()).toBe(true), { timeout: 10_000 });
  }
}

beforeEach(async () => {
  window.localStorage.setItem("aarch64-playground:backend", "main");
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.defineProperty(window, "innerWidth", { value: 800, configurable: true, writable: true });
  xterm.written = "";
  xterm.type = () => {};
  render(<EmbeddablePlayground chrome="full" startSource={program("editor")} />);
  fireEvent.click(await screen.findByRole("tab", { name: "Terminal" }, { timeout: 5000 }));
  await waitFor(() => expect(atPrompt()).toBe(true));
  await turn(200);
});

afterEach(async () => {
  cleanup();
  await turn();
  window.localStorage.clear();
  vi.unstubAllGlobals();
  for (const emu of machines.splice(0)) emu.free();
});

/** The console's text, without the site's own words. */
const inConsole = () => {
  fireEvent.click(screen.getByRole("tab", { name: /^Console/ }));
  const first = page().querySelector(".inner-scroll.font-mono.whitespace-pre-wrap")?.firstElementChild;
  return first?.tagName === "SPAN" ? first.textContent : "";
};
/** What stands in the terminal beside the prompts and what was typed at them. */
const inTerminal = () => rows().slice(1).filter((row) => !row.startsWith("$ "));

const GCC = "gcc t.s -o t";
const STOPPED = "[no exit: the program did not finish]";
/** A dot of the editor's stops any program of the terminal's, and the terminal says which. */
const AT_DOT = ["stopped at the editor's breakpoint on line 14. go on with gdb c, or remove it", STOPPED];
const T_RAN = ["terminal 77", "[exit 0]"];

describe("run, after the terminal", () => {
  // The editor's program takes 20 steps and t.s 21, each `bl printf` one of them, and
  // a dot or `print` on line 14 stops them after 14. Each counts from its own start.
  it.each<[name: string, acts: string[], steps: string, console: string, terminal: string[]]>([
    // Nothing stands stopped: the editor's program, from the top.
    ["gcc", [GCC, "run"], "20", "editor 3\n", []],
    ["gcc and gdb b", [GCC, "gdb b print", "run"], "14", "", [expect.stringMatching(/^breakpoint 1 at/)]],
    ["gcc and a dot, to the dot", [GCC, "dot", "run"], "14", "", []],
    ["gcc and a dot, twice", [GCC, "dot", "run", "run"], "20", "editor 3\n", []],
    ["gcc of a program that asks", ["gcc ask.s -o ask", "run"], "20", "editor 3\n", []],
    ["the page's program at a dot, and gcc", ["dot", "run", GCC, "run"], "14", "", []],
    ["./t to its end", [GCC, "./t", "run"], "20", "editor 3\n", T_RAN],
    ["./t to its end, and gcc", [GCC, "./t", GCC, "run"], "20", "editor 3\n", T_RAN],
    ["gcc, a step over and reset", [GCC, "step over", "reset", "run"], "20", "editor 3\n", []],
    ["an edit since the page's own run, gcc and a step", ["run", "edit", GCC, "step", "run"], "20", "editor 3\n", []],
    // One stands stopped: that one goes on.
    ["gcc and three steps", [GCC, "step", "step", "step", "run"], "21", "terminal 77\n", []],
    ["gcc, two steps and one back", [GCC, "step", "step", "back", "run"], "21", "terminal 77\n", []],
    ["the page's own run, gcc and a step", ["run", GCC, "step", "run"], "21", "editor 3\nterminal 77\n", []],
    ["gcc and gdb c to a breakpoint", [GCC, "gdb b print", "gdb c", "run"], "21", "terminal 77\n", [expect.stringMatching(/^breakpoint 1 at/)]],
    ["gcc and gdb c in a loop, twice", ["gcc -g t.s -o t", "gdb b loop", "gdb c", "run", "run"], "10", "", [expect.stringMatching(/^breakpoint 1 at/)]],
    ["the page's program at a dot, and gcc -c", ["dot", "run", "gcc -c t.s", "run"], "20", "editor 3\n", []],
    ["./t at a dot", ["dot", GCC, "./t", "run"], "21", "", [...AT_DOT, ...T_RAN]],
    ["./t at a dot and two steps", ["dot", GCC, "./t", "step", "step", "run"], "21", "", [...AT_DOT, ...T_RAN]],
    ["./program at a dot", ["dot", "./program a b", "run"], "20", "", [...AT_DOT, "editor 3", "[exit 0]"]],
    ["./program at a dot, twice", ["dot", "./program a b", "run", "run"], "14", "", [...AT_DOT, "editor 3", "[exit 0]"]],
    ["./long at the step limit", ["gcc long.s -o long", "./long", "run"], "1200011", "", [STOPPED, "long 400000", "[exit 0]"]],
    ["./slow paused", ["gcc slow.s -o slow", "./slow...", "pause", "run"], "65", "", [STOPPED, "slow 9", "[exit 0]"]],
    ["gdb c of long, at the step limit", ["gcc long.s -o long", "gdb c", "run"], "1200011", "long 400000\n", []],
  ])("%s", async (_, acts, count, console, terminal) => {
    await does(...acts);
    expect(steps()).toBe(`${count} instructions executed`);
    expect([inConsole(), ...inTerminal()]).toEqual([console, ...terminal]);
  }, 40_000);
});

// main starts on line 6 of each file, and in the text gcc joins of two on line 8.
describe("where a program of the terminal's stands", () => {
  it.each<[name: string, acts: string[], line: number | null]>([
    ["one file that the editor holds", ["gcc editor.s -o e", "step"], 7],
    ["two files, one of them the editor's", ["gcc editor.s help.s -o e", "step"], 7],
    ["two files the other way round", ["gcc help.s editor.s -o e", "step"], 7],
    ["one file that it does not hold", [GCC, "step"], null],
    ["two files that it does not hold", ["gcc t.s help.s -o t", "step"], null],
    ["the page's own again", [GCC, "step", "assemble", "step"], 7],
  ])("is marked in the editor where that holds it: %s", async (_, acts, line) => {
    await does(...acts);
    expect(marks.line).toBe(line);
  }, 40_000);

  it.each<[name: string, build: string, words: string, errors: number[]]>([
    // Each line has the instruction it has in the editor but for the one that is wrong.
    ["the editor's", "gcc crash.s -o c", "line 10: ", []],
    ["another", "gcc other.s help.s -o c", "other.s line 10: ", []],
  ])("tells a fault under its own file's name and marks no line of other code: %s", async (_, build, words, errors) => {
    await does(build, "step", "step", "step", "step", "step");
    await waitFor(() => expect(page().textContent).toContain(words));
    expect([marks.errors, marks.line]).toEqual([errors, null]);
  }, 40_000);

  it("is at the editor's breakpoint in a program of two files, and leaves one of no file of its own where it is", async () => {
    await does("dot", "gcc editor.s help.s -o e", "gdb c");
    expect([steps(), marks.line]).toEqual(["14 instructions executed", 14]);
    // One set since, on line 11: a step to the loop's first line, and to the one after it.
    await does("gcc editor.s help.s -o e", "dot in the loop", "gdb c");
    expect([steps(), marks.line]).toEqual(["5 instructions executed", 11]);
    await does("dot in the loop");
    await does("gcc t.s help.s -o t", "gdb c");
    expect([steps(), marks.dots]).toEqual(["21 instructions executed", [14]]);
    // It can be taken away and set there, and stops the editor's program again.
    await does("dot");
    expect(marks.dots).toEqual([]);
    await does("dot", "run");
    expect([steps(), marks.line]).toEqual(["14 instructions executed", 14]);
  }, 40_000);
});

describe("a program of the terminal's that goes on", () => {
  it("asks where its output is, whichever tab is in front", async () => {
    await does("dot", "gcc ask.s -o ask", "./ask", "stack", "run");
    expect(screen.getAllByRole("tab", { selected: true }).at(-1)?.textContent).toBe("Terminal");
    await does("42");
    expect([inConsole(), ...inTerminal()]).toEqual(["", ...AT_DOT, "42", "asked 42", "[exit 0]"]);
  }, 40_000);

  it("stays at a read that a step came to, and asks in the console", async () => {
    await does("dot", "gcc ask.s -o ask", "./ask", ...Array(6).fill("step"));
    await turn(200);
    expect(steps()).toBe("17 instructions executed");
    expect(screen.getAllByRole("tab", { selected: true }).at(-1)?.textContent).toMatch(/^Console/);
    expect(inTerminal()).toEqual(AT_DOT);
  }, 40_000);

  it("shows it there for gdb c too, and in the console what single steps print", async () => {
    await does("dot", GCC, "./t", "gdb c", "./t", ...Array(7).fill("step"));
    expect([inConsole(), ...inTerminal()]).toEqual(["terminal 77\n", ...AT_DOT, ...T_RAN, ...AT_DOT]);
  }, 40_000);

  it.each([["step", "run"], ["gdb c"]])("shows the next one's in the console once gcc has put it there: %s", async (...acts) => {
    await does(GCC, "./t", GCC, ...acts);
    expect([inConsole(), ...inTerminal()]).toEqual(["terminal 77\n", ...T_RAN]);
  }, 40_000);

  it("leaves the page's own way back, and the focus on the button pressed", async () => {
    await does("dot in the loop", GCC, "./t");
    expect(button("back").disabled).toBe(false);
    act(() => button("run").focus());
    await does("run");
    expect(steps()).toBe("8 instructions executed");
    await does("back", "back", "run", "run");
    expect(steps()).toBe("11 instructions executed");
    expect(document.activeElement).toBe(button("run"));
    // Its end is the terminal's to tell, and the button is still in hand.
    await does("run");
    expect(inTerminal().at(-1)).toBe("[exit 0]");
    expect(document.activeElement).toBe(button("run"));
  }, 40_000);
});
