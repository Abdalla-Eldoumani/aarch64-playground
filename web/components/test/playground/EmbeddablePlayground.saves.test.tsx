// Going back to a save brings the whole page back to that moment: the text its
// program was built from with its files, tab and args, the line marker, the
// listing, the breakpoints, the console and the step count. What was on screen
// is kept first, and where the editor holds that text already nothing in it
// moves. On the shipped hub and the node build, with the editor stubbed.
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

const panel = vi.hoisted(() => ({ onChecks: (_: unknown[]) => {} }));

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
vi.mock("@/components/panels/ConsolePanel", () => ({ ConsolePanel: () => <div /> }));
vi.mock("@/components/panels/TerminalPane", () => ({ TerminalPane: () => <div /> }));
vi.mock("@/components/playground/ResizableLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/ResizableLayout")>()),
  ResizableLayout: () => <div />,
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
import { parseArgs } from "@/lib/playground/args";
import { combineSources } from "@/lib/playground/file-map";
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

let page: EmbeddablePlaygroundHandle;
async function open(props: Partial<EmbeddablePlaygroundProps> = {}) {
  render(<EmbeddablePlayground ref={(handle) => void (page = handle!)} chrome="full" startSource={A} startFiles={HELPER} {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "saves" }, { timeout: 5000 }));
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
  fireEvent.click(screen.getByRole("button", { name: "save" }));
  await rest();
};
const load = async (name: string) => {
  const row = screen.getByText(name).closest("li")!;
  fireEvent.click([...row.querySelectorAll("button")].find((b) => b.textContent === "load")!);
  await rest();
};
/** All that the page shows of the machine and the program. */
const shown = () => {
  const { stdout, stderr, notes, stepCount, currentLine, pc, isHalted, exitCode, instructions, frameLayout, vfsFiles } = hub();
  const { value, currentLine: marked, breakpoints, assemblyErrors } = editor();
  return {
    source: page.getSource(), files: files(), args: page.getArgs(), value, marked, breakpoints: [...breakpoints], assemblyErrors,
    stdout, stderr, notes, stepCount, currentLine, pc, isHalted, exitCode, instructions, names: frameLayout?.names, vfsFiles, error: hub().error,
  };
};
const toBreakpoint = async (line: number) => {
  act(() => editor().onToggleBreakpoint(line));
  await run();
  expect(editor().currentLine).toBe(line);
};

let confirm: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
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
    expect(toast.show).toHaveBeenCalledWith('went back to start. the code that was here is under "recent"', false);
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
      fireEvent.click(screen.getByRole("tab", { name: "checks" }));
      act(() => panel.onChecks(checks));
      fireEvent.click(screen.getByRole("tab", { name: "saves" }));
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
  });

  it("is of the program the terminal built, when that made it", async () => {
    await open();
    await assemble();
    const args = ["7", "two words", "", 'say "hi"', "it's", "C:\\dir\\"];
    await act(async () => void (await hub().assembleForTool(ALONE, args)));
    act(() => hub().step());
    await rest();
    // A tab that the terminal's program does not have.
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    await save("in gdb");
    await assemble();
    await load("in gdb");
    expect([page.getSource(), files()]).toEqual([ALONE, []]);
    expect(page.getArgs()).toBe('7 "two words" "" "say \\"hi\\"" "it\'s" "C:\\\\dir\\\\"');
    expect(parseArgs(page.getArgs())).toEqual(args);
    expect(editor().value).toBe(ALONE);
    expect([editor().currentLine, hub().lineLabel(hub().pc)]).toEqual([lineOf(ALONE, "mov     x29"), `line ${lineOf(ALONE, "mov     x29")}`]);
    await run();
    expect(hub().stdout).toBe("A 6 4 2 ");
  });

  it("of files the terminal built together opens the one it stands in", async () => {
    await open();
    await assemble();
    const built = [{ name: "a.s", body: A }, ...HELPER];
    await act(async () => void (await hub().assembleForTool(combineSources("", built), [], { main: "", extras: built })));
    await save("built");
    act(() => editor().onToggleBreakpoint(1));
    for (let n = 0; n < 2; n++) act(() => hub().step());
    await rest();
    await save("two steps on");
    await assemble();
    for (const [name, line] of [["built", "main:"], ["two steps on", "str     x19"]]) {
      await load(name);
      expect([page.getSource(), files()]).toEqual(["", built]);
      expect([editor().value, editor().currentLine]).toEqual([A, lineOf(A, line)]);
    }
    await run();
    expect([hub().stdout, hub().isHalted]).toEqual(["A 6 4 2 ", true]);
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
    expect(readRecents()).toEqual(recents);
    expect([confirm.mock.calls, toast.show.mock.calls]).toEqual([[], []]);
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

  it("brings back what had stopped it, without taking the caret there again", async () => {
    const crash = ALONE.replace("mov     w19, 3", "ldr     x19, [x19]");
    await open({ startSource: crash, startFiles: [] });
    await assemble();
    await run();
    const then = shown();
    expect(then.error).toMatch(new RegExp(`^line ${lineOf(crash, "ldr     x19, [x19]")}: `));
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
  });

  it("holds nothing before the program is assembled, and says why", async () => {
    await open();
    await save("too soon");
    expect(hub().savedStates).toEqual([]);
    expect(toast.show).toHaveBeenCalledWith("assemble the program first. a save holds where it stands");
  });
});

describe("a bookmark", () => {
  it("marks its own lines after a shorter program was assembled", async () => {
    await open({ startSource: ALONE, startFiles: [] });
    await assemble();
    await toBreakpoint(lineOf(ALONE, "mov     w1, w0"));
    fireEvent.change(screen.getByLabelText("bookmark name"), { target: { value: "mark" } });
    fireEvent.click(screen.getByRole("button", { name: "bookmark" }));
    act(() => page.loadProgram({ source: B }));
    await rest();
    await assemble();
    await load("mark");
    expect(editor().currentLine).toBe(lineOf(ALONE, "mov     w1, w0"));
  });
});
