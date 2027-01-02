// Going back to a save brings the whole page back to that moment: the text its
// program was built from with its files, tab and args, the line marker, the
// listing, the breakpoints, the console and the step count. What was on screen
// is kept first, and where the editor holds that text already nothing in it
// moves. On the shipped hub and the node build, with the editor stubbed.
import "@/components/test/playground/helpers/no-motion";
import { createRequire } from "node:module";
import path from "node:path";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMemoryMap } from "@/lib/emulator/memory-map";
import type { EmulatorState } from "@/lib/emulator/emulator-state";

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
      const emu = new wasm.Emulator();
      machines.push(emu);
      return new real.EmulatorInstance(emu);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
    loadMemoryMap: async () => normalizeMemoryMap(wasm.memoryMap()),
  };
});
// The hub as the page has it, to read what every view is drawn from.
const seen = vi.hoisted(() => ({ hub: null as unknown }));
vi.mock("@/lib/emulator/use-emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/use-emulator")>();
  return { ...real, useEmulator: (start?: boolean) => (seen.hub = real.useEmulator(start)) };
});
const hub = () => seen.hub as EmulatorState;

interface EditorProps {
  value: string;
  currentLine: number | null;
  breakpoints: Set<number>;
  assemblyErrors: { line: number }[];
  focusRequest: { line: number } | null;
  onChange: (value: string, typed?: boolean, undone?: boolean) => void;
  onToggleBreakpoint: (line: number) => void;
}
const drawn = vi.hoisted(() => ({ editor: null as unknown }));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: EditorProps) => {
    drawn.editor = props;
    return <div data-testid="editor" />;
  },
}));
const editor = () => drawn.editor as EditorProps;

interface TerminalPaneProps {
  buildContext: () => {
    runProgram: (args: string[], stdin: undefined, io: unknown) => Promise<unknown>;
    assembleSource: (text: string, files: Workspace) => Promise<unknown>;
  };
  onRegisterIO: (io: unknown) => void;
}
const panel = vi.hoisted(() => ({
  onChecks: (_: unknown[]) => {},
  terminal: null as null | TerminalPaneProps,
  ownedFrom: undefined as number | null | undefined,
}));

// The surface and the panels themselves, not their dynamic() wrappers, which
// load only on their first render.
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
vi.mock("@/components/playground/lazy-panels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/lazy-panels")>()),
  SavesPanel: (await import("@/components/panels/SavesPanel")).SavesPanel,
  ChecksPanel: ({ onChange }: { onChange: (checks: unknown[]) => void }) => {
    panel.onChecks = onChange;
    return <div />;
  },
}));
vi.mock("@/components/panels/RegisterPanel", () => ({ RegisterPanel: () => <div /> }));
vi.mock("@/components/panels/ConsolePanel", () => ({
  ConsolePanel: ({ terminalOwnedFrom }: { terminalOwnedFrom: number | null }) => {
    panel.ownedFrom = terminalOwnedFrom;
    return <div />;
  },
}));
vi.mock("@/components/panels/TerminalPane", () => ({
  TerminalPane: (props: TerminalPaneProps) => {
    panel.terminal = props;
    return <div />;
  },
}));
vi.mock("@/components/playground/ResizableLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/ResizableLayout")>()),
  ResizableLayout: ({ rows, report }: { rows: ReactNode; report: ReactNode }) => (
    <div data-testid="layout">
      {rows}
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
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), show: vi.fn(), info: vi.fn() }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));

import {
  EmbeddablePlayground,
  type EmbeddablePlaygroundHandle,
  type EmbeddablePlaygroundProps,
} from "@/components/playground/EmbeddablePlayground";
import { saveArgs, savedArgs } from "@/components/playground/ArgsInput";
import { combineSources, type SourceFile, type Workspace } from "@/lib/playground/file-map";
import { readRecents } from "@/lib/playground/recent-programs";
import { leaveRoomFor } from "@/lib/test/playground/helpers/limit-storage";

/** Prints "A", then 6, 4 and 2 through a function in a file of its own. */
const A = `// program a
        .data
hi:     .string "A "
fmt:    .string "%d "
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [sp, 16]
        ldr     x0, =hi
        bl      printf
        mov     w19, 3
next:   mov     w0, w19
        bl      twice
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        sub     w19, w19, 1
        cbnz    w19, next
        ldr     x19, [sp, 16]
        ldp     x29, x30, [sp], 32
        ret
`;
const TWICE = `// twice.s
        .global twice
twice:  add     w0, w0, w0
        ret
`;
const HELPER = [{ name: "twice.s", body: TWICE }];
/** A in one file. */
const ALONE = `${A}
twice:  add     w0, w0, w0
        ret
`;
const AFTER = lineOf(A, "mov     w1, w0");
/** Waits for a number. */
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
        ldp     x29, x30, [sp], 16
        ret
`;
/** Shorter than A, prints more at once, and loses x9 to a library call. */
const B = `// program b
        .data
b:      .string "B prints a longer line than A"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =b
        bl      printf
        ldp     x29, x30, [sp], 16
        ret
`;
function lineOf(source: string, text: string): number {
  return source.split("\n").findIndex((line) => line.includes(text)) + 1;
}

/** The sheet's one line: what the page has to say, or nothing. */
const noted = () => screen.queryByRole("button", { name: "Dismiss" })?.previousElementSibling?.textContent ?? null;

let page: EmbeddablePlaygroundHandle;
async function open(props: Partial<EmbeddablePlaygroundProps> = {}) {
  render(<EmbeddablePlayground ref={(handle) => void (page = handle!)} chrome="full" startSource={A} startFiles={HELPER} {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "Saves" }, { timeout: 5000 }));
  await screen.findByLabelText("save state name");
}
/** Until nothing the hub was asked for is still on its way. */
const rest = () => act(() => new Promise<void>((done) => setTimeout(done, 40)));
const type = (text: string) => act(() => editor().onChange(text, true));
const files = () => page.getFiles();
const assemble = async () => {
  await act(async () => void (await page.assemble()));
  await rest();
};
const run = async () => {
  act(() => page.run());
  await rest();
  await waitFor(() => expect(hub().isRunning).toBe(false));
};
const save = async (name: string) => {
  fireEvent.change(screen.getByLabelText("save state name"), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await rest();
};
const load = async (name: string) => {
  const row = screen.getByText(name).closest("li")!;
  fireEvent.click([...row.querySelectorAll("button")].find((b) => b.textContent === "Load")!);
  await rest();
};
/** All that the page shows of the machine and the program. */
const shown = () => {
  const { stdout, stderr, notes, stepCount, currentLine, pc, isHalted, exitCode, instructions, frameLayout, vfsFiles } = hub();
  const { value, currentLine: marked, breakpoints, assemblyErrors } = editor();
  return {
    source: page.getSource(), files: files(), args: page.getArgs(), value, marked, breakpoints: [...breakpoints], assemblyErrors,
    card: hub().errorCard?.event, stdout, stderr, notes, stepCount, currentLine, pc, isHalted, exitCode, instructions, names: frameLayout?.names, vfsFiles, error: hub().error,
  };
};
const toBreakpoint = async (line: number) => {
  act(() => editor().onToggleBreakpoint(line));
  await run();
  expect(editor().currentLine).toBe(line);
};

let confirm: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  panel.terminal = null;
  window.localStorage.setItem("aarch64-playground:backend", "main");
  Object.defineProperty(window, "innerWidth", { value: 800, configurable: true, writable: true });
  confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
  Object.defineProperty(window, "innerWidth", { value: 1024, configurable: true, writable: true });
  for (const emu of machines.splice(0)) emu.free();
});

describe("a save of another program", () => {
  it.each([
    ["another program", B],
    ["the same one with two lines more", A.replace("        str     x19", "        mov     w20, 1\n        mov     w21, 2\n        str     x19")],
    ["one that does not assemble", A.replace("mov     w19, 3", "mvo     w19, 3")],
  ])("brings the page back to its moment after %s", async (_, other) => {
    await open();
    await assemble();
    await toBreakpoint(AFTER);
    const then = shown();
    expect(then.stdout).toBe("A ");
    await save("doubled");

    act(() => editor().onToggleBreakpoint(AFTER));
    type(other);
    await assemble();
    await run();
    await load("doubled");
    expect(shown()).toEqual(then);

    // It goes on as itself: a run press carries on, and the names of its
    // lines, functions and labels are its own.
    expect(hub().lineLabel(hub().pc)).toBe(`line ${AFTER}`);
    await run();
    expect([hub().stdout, editor().currentLine]).toEqual(["A 6 ", AFTER]);
    const count = hub().stepCount;
    act(() => editor().onToggleBreakpoint(AFTER));
    act(() => page.stepBack());
    await rest();
    expect(hub().stepCount).toBe(count - 1);
    await run();
    expect([hub().stdout, hub().isHalted]).toEqual(["A 6 4 2 ", true]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("keeps what was on screen under recent and says so", async () => {
    await open();
    await assemble();
    await save("start");
    type(B);
    await assemble();
    await load("start");
    expect([page.getSource(), files()]).toEqual([A, HELPER]);
    expect(readRecents().filter((e) => e.kept).map(({ body, files: its }) => [body, its])).toEqual([[B, HELPER]]);
    expect(noted()).toBe('went back to start. the code that was here is under "recent"');
  });

  it("brings the text its program was built from, not what was typed since", async () => {
    await open();
    await assemble();
    type(`// typed\n${A}`);
    await save("built");
    await load("built");
    expect(page.getSource()).toBe(A);
    expect(readRecents().some((e) => e.kept && e.body === `// typed\n${A}`)).toBe(true);
  });

  it("opens the tab the save was made on, and follows the program from the next step", async () => {
    await open();
    await assemble();
    await toBreakpoint(AFTER);
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    await save("in the helper");
    type(TWICE.replace("w0\n", "w0          // doubled\n"));
    await assemble();
    fireEvent.click(screen.getByRole("button", { name: "main.asm" }));
    await load("in the helper");
    expect(files()).toEqual(HELPER);
    expect(editor().value).toBe(TWICE);
    act(() => page.step());
    await rest();
    expect(editor().value).toBe(A);
  });

  it("finds that tab also when a file before it is gone, and follows the first step from the program's start", async () => {
    const other = { name: "other.s", body: "// other.s\n        .global other\nother:  ret\n" };
    await open({ startFiles: [other, ...HELPER] });
    await assemble();
    fireEvent.click(screen.getByRole("button", { name: "remove other.s" }));
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    await save("in the helper");
    type(TWICE.replace("add ", "sub "));
    await load("in the helper");
    expect([files(), editor().value]).toEqual([[other, ...HELPER], TWICE]);
    act(() => page.step());
    await rest();
    expect(editor().value).toBe(A);
  });

  it("brings its args and its checks back", async () => {
    const checks = [{ kind: "register", register: "x0", value: "0" }] as unknown as EmbeddablePlaygroundProps["startChecks"];
    await open({ startArgs: '"two words" 3', startChecks: checks });
    await assemble();
    await save("with args");
    act(() => page.loadProgram({ source: B }));
    await rest();
    expect([page.getArgs(), page.getChecks()]).toEqual(["", []]);
    await load("with args");
    expect([page.getArgs(), page.getChecks()]).toEqual(['"two words" 3', checks]);
    expect(confirm).not.toHaveBeenCalled();
    // A run press carries on, so the program is not assembled again.
    act(() => page.step());
    await rest();
    await run();
    expect(hub().stdout).toBe("A 6 4 2 ");
  });

  it("asks before the only copy of a program goes, and a no leaves the page alone", async () => {
    await open();
    await assemble();
    await save("start");
    type(`// ${"typed ".repeat(400)}\n${B}`);
    leaveRoomFor(20);
    const before = shown();
    confirm.mockReturnValue(false);
    await load("start");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0][0]).toMatch(/^Load start\? It replaces the current code\. The browser's storage for this site is full/);
    expect(shown()).toEqual(before);
    confirm.mockReturnValue(true);
    await load("start");
    expect(page.getSource()).toBe(A);
  });

  it("asks before checks go that the student wrote since, and not before its own do", async () => {
    await open();
    await assemble();
    const mine = async (checks: unknown[]) => {
      fireEvent.click(screen.getByRole("tab", { name: "Checks" }));
      act(() => panel.onChecks(checks));
      fireEvent.click(screen.getByRole("tab", { name: "Saves" }));
    };
    await mine([{ id: "one" }]);
    await save("one check");
    type(B);
    await load("one check");
    expect([page.getChecks(), confirm.mock.calls]).toEqual([[{ id: "one" }], []]);
    type(B);
    await mine([{ id: "one" }, { id: "two" }]);
    confirm.mockReturnValue(false);
    await load("one check");
    expect(confirm.mock.calls[0][0]).toMatch(/^Load one check\? It removes your 2 checks\./);
    expect([page.getSource(), page.getChecks()]).toEqual([B, [{ id: "one" }, { id: "two" }]]);
    // Two saves that hold them both: going back and forth loses none.
    confirm.mockClear();
    await assemble();
    await save("two checks");
    for (const [name, count] of [["one check", 1], ["two checks", 2], ["one check", 1]] as const) {
      await load(name);
      expect(page.getChecks()).toHaveLength(count);
    }
    expect(confirm).not.toHaveBeenCalled();
  });

  it("puts the breakpoints on the lines of its program, not of what was typed over it", async () => {
    await open();
    await assemble();
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    act(() => editor().onToggleBreakpoint(3));
    const [line] = hub().breakpoints;
    fireEvent.click(screen.getByRole("button", { name: "main.asm" }));
    type(`// one\n// two\n${A}`);
    expect([...hub().breakpoints]).toEqual([line + 2]);
    await save("typed over");
    type(B);
    await load("typed over");
    expect([page.getSource(), [...hub().breakpoints]]).toEqual([A, [line]]);
    // From here on they are the student's: over its own text it brings none.
    act(() => hub().toggleBreakpoint(line));
    await load("typed over");
    expect([...hub().breakpoints]).toEqual([]);
  });

  it("brings the files in its machine back, byte for byte", async () => {
    await open();
    await assemble();
    const photo = Uint8Array.from([0xff, 0xd8, 0, 0x80, 0xc3]);
    await act(async () => hub().uploadVfsFile("photo.jpg", photo));
    await save("with a photo");
    type(B);
    await assemble();
    expect([...(await hub().readVfsFile("photo.jpg"))]).toEqual([]);
    await load("with a photo");
    expect([...(await hub().readVfsFile("photo.jpg"))]).toEqual([...photo]);
  });

  it("stores its args with its text, where a phone's menu and the next visit look for them", async () => {
    await open({ startArgs: "one" });
    await assemble();
    await save("one");
    for (const other of [A, B]) {
      act(() => page.loadProgram({ source: other, files: HELPER, args: "two" }));
      saveArgs(A, "two");
      await load("one");
      expect([page.getArgs(), savedArgs(A)]).toEqual(["one", "one"]);
    }
  });

  it("brings the input it had read", async () => {
    await open({ startSource: ASKS, startFiles: [] });
    await assemble();
    await run();
    await act(() => hub().pushStdin("5\n"));
    fireEvent.click(screen.getByRole("tab", { name: "Saves" }));
    await save("answered");
    type(B);
    await assemble();
    expect(hub().stdinGiven()).toBe("");
    await load("answered");
    expect(hub().stdinGiven()).toBe("5\n");
  });

  it("ends in the same page after two quick presses on load as after one", async () => {
    await open();
    await assemble();
    await toBreakpoint(AFTER);
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    await save("in the helper");
    const before = shown();
    act(() => page.loadProgram({ source: B }));
    await rest();
    const button = [...screen.getByText("in the helper").closest("li")!.querySelectorAll("button")][0];
    fireEvent.click(button);
    fireEvent.click(button);
    await rest();
    expect(shown()).toEqual(before);
    expect([before.value, [...hub().breakpoints]]).toEqual([TWICE, [AFTER]]);
  });

  it("ends in the page of the save pressed last, with that one's breakpoints alone", async () => {
    await open();
    const breaksAt = (...lines: number[]) => {
      act(() => hub().remapBreakpoints(() => null));
      for (const line of lines) act(() => editor().onToggleBreakpoint(line));
    };
    await assemble();
    breaksAt(10);
    await save("a");
    breaksAt(10, AFTER);
    await save("a, twice stopped");
    type(B);
    await assemble();
    breaksAt(9);
    await save("b");
    const press = (name: string) => fireEvent.click(screen.getByText(name).closest("li")!.querySelector("button")!);
    for (const [names, source, lines] of [
      [["a", "b"], B, [9]],
      [["b", "a"], A, [10]],
      [["a", "b", "a"], A, [10]],
      [["b", "a, twice stopped", "b", "a"], A, [10]],
      [["b", "a", "b", "a, twice stopped"], A, [10, AFTER]],
    ] as const) {
      act(() => page.loadProgram({ source: ASKS }));
      await rest();
      names.forEach(press);
      await rest();
      expect([page.getSource(), [...hub().breakpoints], hub().programLoaded]).toEqual([source, lines, true]);
    }
  });

  it("keeps a breakpoint set while it is on its way, and gives way to another program and an assemble", async () => {
    await open();
    await assemble();
    await toBreakpoint(AFTER);
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    await save("in the helper");
    const press = async () => {
      act(() => page.loadProgram({ source: B }));
      await rest();
      fireEvent.click(screen.getByText("in the helper").closest("li")!.querySelector("button")!);
    };
    await press();
    fireEvent.click(screen.getByRole("button", { name: "main.asm" }));
    act(() => editor().onToggleBreakpoint(AFTER));
    await rest();
    expect([page.getSource(), [...hub().breakpoints]]).toEqual([A, [AFTER]]);
    await press();
    act(() => page.loadProgram({ source: B }));
    await rest();
    expect([page.getSource(), [...hub().breakpoints]]).toEqual([B, []]);
    await press();
    act(() => void page.assemble());
    await rest();
    expect([page.getSource(), [...hub().breakpoints]]).toEqual([A, [AFTER]]);
    // The assemble has the page, so the tab follows the program again.
    expect(hub().stepCount).toBe(0);
    act(() => page.step());
    await rest();
    expect(editor().value).toBe(A);
  });

  it("does not say that the code is under recent when there was no room to keep it", async () => {
    await open();
    await assemble();
    await save("start");
    type(`// ${"typed ".repeat(400)}\n${B}`);
    leaveRoomFor(20);
    await load("start");
    expect([page.getSource(), confirm.mock.calls.length]).toEqual([A, 1]);
    expect(noted()).toBeNull();
  });

  it("leaves gdb's breakpoints to be set again by their labels", async () => {
    await open();
    await assemble();
    await save("start");
    const cleared = vi.fn();
    const found: (number | null)[] = [];
    hub().gdbLabels.current = { assembled: async () => void found.push(await hub().resolveLabel("next")), cleared };
    type(B);
    await assemble();
    await load("start");
    expect(cleared).not.toHaveBeenCalled();
    expect(found).toEqual([null, 0x400018]);
  });
});

describe("a save of the program on screen", () => {
  it("moves nothing in the editor and lists nothing", async () => {
    await open();
    await assemble();
    await toBreakpoint(AFTER);
    const then = shown();
    await save("doubled");
    await run();
    // A dot set since the save stays.
    act(() => editor().onToggleBreakpoint(AFTER + 1));
    const recents = readRecents();
    await load("doubled");
    expect(shown()).toEqual({ ...then, breakpoints: [AFTER, AFTER + 1] });
    // Nor is the tab taken from the student who looks at another file there.
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    await load("doubled");
    expect(editor().value).toBe(TWICE);
    expect(readRecents()).toEqual(recents);
    expect([confirm.mock.calls, noted()]).toEqual([[], null]);
  });

  it("brings its console back once the same program was assembled again", async () => {
    await open();
    await assemble();
    await run();
    const then = shown();
    expect(then.stdout).toBe("A 6 4 2 ");
    await save("over");
    await assemble();
    expect(hub().stdout).toBe("");
    await load("over");
    expect(shown()).toEqual(then);
  });

  it.each([
    ["ldr     x19, [x19]", undefined],
    ["ldr     x19, [x9]", expect.any(String)],
  ])("brings back what had stopped it, without taking the caret there again: %s", async (fault, card) => {
    const crash = ALONE.replace("mov     w19, 3", fault);
    await open({ startSource: crash, startFiles: [] });
    await assemble();
    await run();
    const then = shown();
    expect(then.error).toMatch(new RegExp(`^line ${lineOf(crash, fault)}: `));
    expect(then.card).toEqual(card);
    const jump = editor().focusRequest;
    await save("crash");
    await assemble();
    expect([hub().error, editor().assemblyErrors]).toEqual([null, []]);
    await load("crash");
    expect(shown()).toEqual(then);
    expect(editor().focusRequest).toBe(jump);
    // Over other code there is no caret to leave alone, so the line is shown.
    type(B);
    await load("crash");
    expect(shown()).toEqual(then);
    expect(editor().focusRequest).toMatchObject({ line: jump!.line });
    expect(editor().focusRequest).not.toBe(jump);
  });

  it("holds the console and the count of the moment the machine took it in a run", async () => {
    const spin = "        .text\n        .balign 4\n        .global main\nmain:   mov     x19, 0\nagain:  add     x19, x19, 1\n        b       again\n";
    await open({ startSource: spin, startFiles: [] });
    await assemble();
    act(() => page.run());
    expect(hub().isRunning).toBe(true);
    await save("on its way");
    await waitFor(() => expect(hub().isRunning).toBe(false));
    await load("on its way");
    // One step to the loop, then two for each count, so the machine says it.
    const count = Number(BigInt(hub().registers[19]));
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThan(500_000);
    expect([2 * count, 2 * count + 1]).toContain(hub().stepCount);
    // What only paused it is not said again: a run press goes on.
    await run();
    expect(hub().error).toMatch(/^paused after/);
    await save("paused");
    await load("paused");
    expect(hub().error).toBeNull();
    // Each of the two runs is a million steps, and the sheet takes them once more.
  }, 20_000);

  it("holds nothing before the program is assembled, and says why", async () => {
    await open();
    await save("too soon");
    expect(hub().savedStates).toEqual([]);
    expect(toast.show).toHaveBeenCalledWith("assemble the program first. a save holds where it stands");
  });
});

describe("a save of a program the terminal built", () => {
  /** m4's input and, in the terminal's file, what it made of it. */
  const MACROS = ALONE.replace("// program a\n", "define(count_r, w19) // program a, with macros\n").replace("w19, 3", "count_r, 3");
  /** What gcc does with a file of the terminal's, or with several, and then so many steps. */
  const build = async (steps: number, source = ALONE, files: SourceFile[] = []) => {
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    await waitFor(() => expect(panel.terminal).not.toBeNull());
    const program = files.length > 0 ? { main: "", extras: files } : { main: source, extras: [] };
    await act(async () => void (await panel.terminal!.buildContext().assembleSource(combineSources(program.main, program.extras), program)));
    for (let n = 0; n < steps; n++) act(() => hub().step());
    fireEvent.click(screen.getByRole("tab", { name: "Saves" }));
    await rest();
  };
  /** A as two files of the terminal's. */
  const TWO = [{ name: "a.s", body: A }, ...HELPER];

  it("brings back what the editor held, and the terminal's program beside it", async () => {
    await open({ startSource: MACROS, startArgs: "one" });
    act(() => editor().onToggleBreakpoint(AFTER));
    await build(2);
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    const assembled = vi.fn(async () => {});
    hub().gdbLabels.current = { assembled, cleared: vi.fn() };
    const then = shown();
    expect(then).toMatchObject({ source: MACROS, value: TWICE, args: "one", stepCount: 2, currentLine: lineOf(ALONE, "str     x19") });
    await save("in gdb");
    type(TWICE.replace("add ", "sub "));
    fireEvent.click(screen.getByRole("button", { name: "main.asm" }));
    type(B);
    await assemble();
    await run();
    assembled.mockClear();
    await load("in gdb");
    expect(shown()).toEqual(then);
    // The breakpoints that gdb has by name are set again, in this program.
    expect([assembled.mock.calls.length, await hub().resolveLabel("next")]).toEqual([1, 0x400018]);
    expect(readRecents().some((e) => e.kept && e.body === B)).toBe(true);
    // Run carries it on, as it does any program that stands stopped.
    act(() => hub().toggleBreakpoint(AFTER));
    await run();
    expect([hub().stdout, hub().isHalted]).toEqual(["A 6 4 2 ", true]);
  });

  it("gives way to another save, also while gdb's breakpoints are being set again", async () => {
    await open({ startSource: MACROS, startFiles: [] });
    await build(2);
    await save("in gdb");
    type(B);
    await assemble();
    act(() => page.step());
    await rest();
    const then = shown();
    await save("b");
    type(ASKS);
    await assemble();
    let set = () => {};
    const assembled = vi.fn(() => new Promise<void>((done) => (set = done)));
    hub().gdbLabels.current = { assembled, cleared: vi.fn() };
    await load("in gdb");
    expect(assembled).toHaveBeenCalledTimes(1);
    hub().gdbLabels.current = null;
    await load("b");
    set();
    await rest();
    expect(shown()).toEqual(then);
    await run();
    expect(hub().stdout).toBe("B prints a longer line than A");
  });

  it("brings the args the page had, not those its last assemble took", async () => {
    await open({ startArgs: "one" });
    await assemble();
    const args = () => screen.getAllByLabelText("args (command-line arguments)")[0];
    fireEvent.change(args(), { target: { value: "two" } });
    await save("the page's");
    await build(2);
    await save("in gdb");
    for (const [name, value] of [["in gdb", "two"], ["the page's", "one"]]) {
      act(() => page.loadProgram({ source: B }));
      await rest();
      await load(name);
      expect([name, page.getArgs()]).toEqual([name, value]);
    }
  });

  it("leaves a run press to the code that was not assembled yet, as before the save", async () => {
    await open({ startSource: ALONE, startFiles: [] });
    await assemble();
    type(B);
    await build(2);
    await save("in gdb");
    act(() => page.loadProgram({ source: A, files: HELPER }));
    await rest();
    await load("in gdb");
    expect([page.getSource(), hub().stepCount]).toEqual([B, 2]);
    await run();
    expect(hub().stdout).toBe("B prints a longer line than A");
  });

  it("moves nothing in the editor that still holds that, also when the page's own program was assembled since", async () => {
    await open({ startSource: MACROS.replace("define(count_r, w19)\n", ""), startFiles: [] });
    // Its steps count on from those of the page's own run.
    await assemble();
    await run();
    await build(2);
    const then = shown();
    await save("in gdb");
    await assemble();
    const recents = readRecents();
    await load("in gdb");
    expect(shown()).toEqual(then);
    expect([readRecents(), confirm.mock.calls, noted()]).toEqual([recents, [], null]);
  });

  it("marks the line where the page had it, which counts in the page's own files", async () => {
    await open();
    await build(11, "", TWO);
    const then = shown();
    expect([then.value, then.marked]).toEqual([TWICE, 3]);
    await save("in gdb");
    act(() => page.loadProgram({ source: A, files: HELPER }));
    await rest();
    await assemble();
    await load("in gdb");
    expect(shown()).toEqual(then);
  });

  it("marks it so also when lines were typed since the page's own assemble", async () => {
    await open();
    await assemble();
    const typed = `// one\n// two\n${A}`;
    type(typed);
    await build(11, "", [{ name: "a.s", body: typed }, ...HELPER]);
    const then = shown();
    expect([then.value, then.marked]).toEqual([TWICE, 3]);
    await save("in gdb");
    act(() => page.loadProgram({ source: A, files: HELPER }));
    await rest();
    await assemble();
    await load("in gdb");
    expect(shown()).toEqual(then);
  });

  it("marks its fault in the tab that has the file, and again after a load", async () => {
    const crash = TWICE.replace("add     w0, w0, w0", "ldr     x0, [x19]");
    await open({ startFiles: [{ name: "twice.s", body: crash }] });
    await build(12, "", [{ name: "a.s", body: A }, { name: "t.s", body: crash }]);
    const then = shown();
    expect(then.error).toMatch(/^t\.s line 3: /);
    expect([then.value, then.marked, then.assemblyErrors.map((e) => e.line)]).toEqual([crash, 3, [3]]);
    await save("at the fault");
    type(B);
    await assemble();
    await load("at the fault");
    expect(shown()).toEqual(then);
  });

  it("leaves a run press to the page's program when gcc had only just built the other", async () => {
    await open({ startSource: B, startFiles: [] });
    await build(0);
    await save("built");
    await assemble();
    await load("built");
    expect(hub().lineLabel(hub().pc)).toBe(`line ${lineOf(ALONE, "main:")}`);
    await run();
    expect(hub().stdout).toBe("B prints a longer line than A");
  });

  it("is told from one that the page built of the same text", async () => {
    await open({ startSource: ALONE, startFiles: [] });
    await assemble();
    await save("the page's");
    await build(1);
    await load("the page's");
    // The machine holds the page's again, so this save is of the text that was built.
    type(`// typed\n${ALONE}`);
    await save("typed over");
    type(B);
    await load("typed over");
    expect(page.getSource()).toBe(ALONE);
  });

  it("takes the machine back when the terminal has put another program there", async () => {
    await open();
    await assemble();
    await toBreakpoint(AFTER);
    const then = shown();
    await save("doubled");
    await build(1, ALONE.replace("w19, 3", "w19, 2"));
    expect(hub().instructions).not.toEqual(then.instructions);
    await load("doubled");
    expect(shown()).toEqual(then);
  });

  it("keeps the line where the console stops and the terminal goes on", async () => {
    await open({ startSource: ALONE, startFiles: [] });
    act(() => editor().onToggleBreakpoint(lineOf(ALONE, "mov     w1, w0")));
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    await waitFor(() => expect(panel.terminal).not.toBeNull());
    const io = { write: vi.fn(), setForeground: vi.fn() };
    act(() => panel.terminal!.onRegisterIO(io));
    let isOver = false;
    act(() => void panel.terminal!.buildContext().runProgram(["./program"], undefined, io).then(() => (isOver = true)));
    while (!isOver) await rest();
    const mark = () => (fireEvent.click(screen.getByRole("tab", { name: "Console" })), panel.ownedFrom);
    expect([mark(), io.write.mock.calls[0]]).toEqual([0, ["A "]]);
    fireEvent.click(screen.getByRole("tab", { name: "Saves" }));
    await save("in the terminal");
    await assemble();
    expect(mark()).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Saves" }));
    await load("in the terminal");
    expect(mark()).toBe(0);
  });
});

describe("a bookmark", () => {
  it("marks its own lines after a shorter program was assembled", async () => {
    await open({ startSource: ALONE, startFiles: [] });
    await assemble();
    await toBreakpoint(lineOf(ALONE, "mov     w1, w0"));
    fireEvent.change(screen.getByLabelText("bookmark name"), { target: { value: "mark" } });
    fireEvent.click(screen.getByRole("button", { name: "Bookmark" }));
    act(() => page.loadProgram({ source: B }));
    await rest();
    await assemble();
    await load("mark");
    expect(editor().currentLine).toBe(lineOf(ALONE, "mov     w1, w0"));
  });
});
