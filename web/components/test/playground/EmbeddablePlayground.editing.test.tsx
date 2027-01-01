// The edit, assemble, run loop as a student meets it, tested through the
// component with the emulator and the heavy panels mocked.
import "@/components/test/playground/helpers/no-motion";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef } from "react";
import type { ReactNode } from "react";

const editorProps = vi.hoisted(() => ({
  current: null as null | {
    followCurrentLine?: boolean;
    onToggleBreakpoint: (line: number) => void;
    onRunShortcut?: () => void;
    onChange?: (value: string, typed?: boolean) => void;
    onFormat?: () => void;
    semicolons?: { file: string | null };
  },
}));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: NonNullable<typeof editorProps.current>) => {
    editorProps.current = props;
    return <div data-testid="editor" />;
  },
}));
vi.mock("@/components/panels/RegisterPanel", () => ({
  RegisterPanel: () => <div data-testid="registers" />,
}));
vi.mock("@/components/playground/ResizableLayout", () => ({
  ResizableLayout: ({ rows, report }: { rows: ReactNode; report: ReactNode }) => (
    <div data-testid="layout">
      {rows}
      {report}
    </div>
  ),
  PaneSplit: ({ first, second }: { first: ReactNode; second: ReactNode }) => (
    <div data-testid="pane-split">
      {first}
      {second}
    </div>
  ),
  EDITOR_SPLIT: { label: "resize editor and disassembly" },
  DEBUG_SPLIT: { label: "resize registers and tabs" },
}));

const consoleProps = vi.hoisted(() => ({
  current: null as null | { onInputSent?: () => void },
}));
vi.mock("@/components/panels/ConsolePanel", () => ({
  ConsolePanel: (props: NonNullable<typeof consoleProps.current>) => {
    consoleProps.current = props;
    return <div data-testid="console" />;
  },
}));
vi.mock("@/components/panels/TerminalPane", () => ({
  TerminalPane: () => <div data-testid="terminal-pane" />,
}));

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  success: vi.fn(),
  show: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => toast }));

vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));

const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));

import {
  EmbeddablePlayground,
  type EmbeddablePlaygroundHandle,
} from "@/components/playground/EmbeddablePlayground";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import type { EmulatorState } from "@/lib/emulator/use-emulator";

const SOURCE = "        mov x0, 1\n        ret\n";

function setWidth(px: number): void {
  Object.defineProperty(window, "innerWidth", { value: px, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
}

async function mountFull(hub: EmulatorState, startSource = SOURCE) {
  useEmulatorMock.mockReturnValue(hub);
  const ref = createRef<EmbeddablePlaygroundHandle>();
  const view = (s = startSource) => (
    <EmbeddablePlayground ref={ref} chrome="full" startSource={s} />
  );
  const rendered = render(view());
  await act(async () => {
    await import("@/components/playground/FullChromeSurface");
  });
  await waitFor(() => expect(ref.current).not.toBeNull());
  return { ref, rerender: () => rendered.rerender(view()) };
}

beforeEach(() => {
  // The tablet band renders the editor, the tab strip, and the right tabs
  // directly; the lg layout is a mocked ResizableLayout that renders nothing.
  setWidth(800);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  window.localStorage.clear();
  editorProps.current = null;
  consoleProps.current = null;
});

describe("Ctrl+Enter", () => {
  it("assembles, then runs the program once the assemble succeeded", async () => {
    const hub = makeHub({ programLoaded: true });
    const { ref } = await mountFull(hub);
    await act(async () => {
      ref.current!.assembleAndRun();
    });
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));
    expect(hub.assemble).toHaveBeenCalledTimes(1);
  });

  it("does not run a program that failed to assemble", async () => {
    const hub = makeHub({ assemble: vi.fn(async () => false) });
    const { ref } = await mountFull(hub);
    await act(async () => {
      ref.current!.assembleAndRun();
    });
    expect(hub.assemble).toHaveBeenCalledTimes(1);
    expect(hub.run).not.toHaveBeenCalled();
  });

  it("is the editor's own shortcut too, so it works with the cursor in the code", async () => {
    const hub = makeHub({ programLoaded: true });
    await mountFull(hub);
    await act(async () => {
      editorProps.current!.onRunShortcut!();
    });
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));
    expect(hub.assemble).toHaveBeenCalledTimes(1);
  });

  function mountEmbed(hub: EmulatorState, readOnly = false) {
    useEmulatorMock.mockReturnValue(hub);
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SOURCE} readOnly={readOnly} />,
    );
    // Embed chrome waits for the first press before it starts the machine.
    act(() => {
      fireEvent.mouseDown(container.firstChild as Element);
    });
  }

  it("assembles and then runs from the embed editor, which lessons and exercises use", async () => {
    const hub = makeHub();
    mountEmbed(hub);
    await act(async () => {
      editorProps.current!.onRunShortcut!();
    });
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));
    expect(hub.assemble).toHaveBeenCalledTimes(1);
    expect(vi.mocked(hub.assemble).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(hub.run).mock.invocationCallOrder[0],
    );
  });

  it("lets the embed's run press continue that run instead of starting it over", async () => {
    // Stopped at a breakpoint after the shortcut: the program is loaded.
    const hub = makeHub({
      instructions: [{ address: 0x400000, hex: "0xd2800020", text: "mov x0, #1" }],
    });
    mountEmbed(hub);
    await act(async () => {
      editorProps.current!.onRunShortcut!();
    });
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));

    await act(async () => {
      fireEvent.click(screen.getByLabelText("run"));
    });
    expect(hub.run).toHaveBeenCalledTimes(2);
    expect(hub.assemble).toHaveBeenCalledTimes(1);
  });

  it("assembles only the frame's own program, never the playground's stored helper files", async () => {
    // A student's playground workspace has a helper that also defines main.
    window.localStorage.setItem(
      "aarch64-playground:multi-files",
      JSON.stringify([{ name: "helper.s", body: "main:   mov x0, 7\n        ret\n" }]),
    );
    const hub = makeHub();
    mountEmbed(hub);
    await act(async () => {
      editorProps.current!.onRunShortcut!();
    });
    await waitFor(() => expect(hub.run).toHaveBeenCalledTimes(1));
    expect(hub.assemble).toHaveBeenCalledWith(SOURCE, []);
    // A lesson's program is not filed among the playground's recent programs.
    expect(window.localStorage.getItem("aarch64-playground:auto-save:recent")).toBeNull();
  });

  it("does not run from the embed editor after a failed assemble", async () => {
    const hub = makeHub({ assemble: vi.fn(async () => false) });
    mountEmbed(hub);
    await act(async () => {
      editorProps.current!.onRunShortcut!();
    });
    expect(hub.assemble).toHaveBeenCalledTimes(1);
    expect(hub.run).not.toHaveBeenCalled();
  });

  it("leaves a read-only embed's shortcut to the editor", () => {
    mountEmbed(makeHub(), true);
    expect(editorProps.current!.onRunShortcut).toBeUndefined();
  });
});

describe("reset", () => {
  const PROGRAM = { source: SOURCE, args: [], workspace: { main: SOURCE, extras: [] }, forTool: false };
  /** With the program in the machine, and without it once that was reset. */
  async function mountBuilt() {
    const hub = makeHub({ programLoaded: true, program: PROGRAM });
    const mounted = await mountFull(hub);
    vi.mocked(hub.reset).mockImplementation(() => {
      useEmulatorMock.mockReturnValue({ ...hub, programLoaded: false, program: null });
      mounted.rerender();
    });
    await act(async () => {
      mounted.ref.current!.assemble();
    });
    expect(hub.assembleTyped).not.toHaveBeenCalled();
    return { hub, ref: mounted.ref };
  }

  it("starts an unchanged program over instead of demanding an assemble", async () => {
    const { hub } = await mountBuilt();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "reset" }));
    });
    expect(hub.reset).toHaveBeenCalledTimes(1);
    // The same workspace went back in, which re-arms every breakpoint.
    await waitFor(() => expect(hub.assembleTyped).toHaveBeenCalledWith(SOURCE, [], PROGRAM.workspace));
    expect(hub.clearAllBreakpoints).not.toHaveBeenCalled();
  });

  it("only clears the machine when the code changed since the assemble", async () => {
    const hub = makeHub({ programLoaded: true });
    const { ref } = await mountFull(hub);
    await act(async () => {
      ref.current!.assemble();
    });
    act(() => {
      ref.current!.loadSource(`${SOURCE}        mov x1, 2\n`);
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "reset" }));
    });
    expect(hub.reset).toHaveBeenCalledTimes(1);
    expect(hub.assemble).toHaveBeenCalledTimes(1);
  });

  it("does the same from the keyboard and the command palette, which reach it through the handle", async () => {
    const { hub, ref } = await mountBuilt();
    await act(async () => {
      ref.current!.reset();
    });
    expect(hub.reset).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(hub.assembleTyped).toHaveBeenCalledWith(SOURCE, [], PROGRAM.workspace));
  });
});

describe("following the pc", () => {
  it("asks the editor to follow the line once the program steps, and not while it runs", async () => {
    // Just assembled: the entry marker must not scroll the student away from
    // the line they were editing.
    const hub = makeHub({ programLoaded: true, currentLine: 1 });
    const { rerender } = await mountFull(hub);
    expect(editorProps.current!.followCurrentLine).toBe(false);

    useEmulatorMock.mockReturnValue(makeHub({ programLoaded: true, currentLine: 2, stepCount: 1 }));
    act(() => rerender());
    expect(editorProps.current!.followCurrentLine).toBe(true);

    useEmulatorMock.mockReturnValue(
      makeHub({ programLoaded: true, currentLine: 2, stepCount: 1, isRunning: true }),
    );
    act(() => rerender());
    expect(editorProps.current!.followCurrentLine).toBe(false);
  });
});

describe("the texts after a `;`", () => {
  const semicolons = [null, "util.s"].map((file) => ({ file, text: "", marks: [] }));

  it("go to the editor for the file it shows, and to a frame's for its program", async () => {
    await mountFull(makeHub({ semicolons }));
    expect(editorProps.current!.semicolons).toBe(semicolons[0]);
    cleanup();

    editorProps.current = null;
    const { container } = render(<EmbeddablePlayground chrome="embed" startSource={SOURCE} />);
    act(() => {
      fireEvent.mouseDown(container.firstChild as Element);
    });
    expect(editorProps.current!.semicolons).toBe(semicolons[0]);
  });

  it("are said for a screen reader, on the playground and in a frame", async () => {
    const hub = makeHub({ assembleSaid: "Line 2: the text after ;" });
    const said = () => screen.getAllByRole("status").map((status) => status.textContent);
    await mountFull(hub);
    expect(said()).toContain("Line 2: the text after ;");
    cleanup();

    render(<EmbeddablePlayground chrome="embed" startSource={SOURCE} />);
    expect(said()).toContain("Line 2: the text after ;");
  });
});

describe("a breakpoint the assemble dropped", () => {
  it("says which line lost its dot and why", async () => {
    const hub = makeHub();
    const { rerender } = await mountFull(hub);
    useEmulatorMock.mockReturnValue(makeHub({ droppedBreakpoints: [2] }));
    act(() => rerender());
    expect(toast.info).toHaveBeenCalledTimes(1);
    expect(toast.info).toHaveBeenCalledWith(
      "removed the breakpoint on main.asm line 2: no instruction runs at or after that line",
    );
  });
});

describe("a breakpoint nothing can stop at", () => {
  it("is refused with the line and the reason, in the gutter and in a frame", async () => {
    const why = "no breakpoint on main.asm line 2: no instruction runs at or after that line";
    const hub = makeHub({ toggleBreakpoint: vi.fn(() => false) });
    await mountFull(hub);
    act(() => editorProps.current!.onToggleBreakpoint(2));
    expect(toast.info).toHaveBeenLastCalledWith(why);
    cleanup();

    toast.info.mockClear();
    const { container } = render(<EmbeddablePlayground chrome="embed" startSource={SOURCE} />);
    act(() => {
      fireEvent.mouseDown(container.firstChild as Element);
    });
    act(() => editorProps.current!.onToggleBreakpoint(2));
    expect(toast.info).toHaveBeenLastCalledWith(why);
  });
});

describe("the console", () => {
  it("passes its answer to resumeAfterInput, so a run waiting at a read continues", async () => {
    const hub = makeHub({ programLoaded: true });
    await mountFull(hub);
    fireEvent.click(screen.getByRole("tab", { name: /^Console\b/ }));
    consoleProps.current!.onInputSent!();
    expect(hub.resumeAfterInput).toHaveBeenCalledTimes(1);
  });

  it("marks its tab when output lands behind another tab, until it is opened", async () => {
    const hub = makeHub({ programLoaded: true });
    const { rerender } = await mountFull(hub);
    // The memory tab is up; a run prints.
    useEmulatorMock.mockReturnValue(makeHub({ programLoaded: true, stdout: "Sum = 7\n" }));
    act(() => rerender());
    const tab = screen.getByRole("tab", { name: "Console, new output" });

    fireEvent.click(tab);
    expect(screen.getByRole("tab", { name: "Console" })).toBeTruthy();

    // Back on memory, the same text does not raise the mark again.
    fireEvent.click(screen.getByRole("tab", { name: "Memory" }));
    act(() => rerender());
    expect(screen.getByRole("tab", { name: "Console" })).toBeTruthy();
  });

  it("marks its tab when an assemble notes something behind another tab", async () => {
    const { rerender } = await mountFull(makeHub());
    useEmulatorMock.mockReturnValue(makeHub({ programLoaded: true, notes: ["Line 3: the text after ;"] }));
    act(() => rerender());
    expect(screen.getByRole("tab", { name: "Console, new output" })).toBeTruthy();
  });

  it("says 'waiting for input' on the tab while a read waits", async () => {
    const hub = makeHub({ programLoaded: true, blocked: true });
    await mountFull(hub);
    fireEvent.click(screen.getByRole("tab", { name: "Memory" }));
    expect(screen.getByRole("tab", { name: "Console, waiting for input" })).toBeTruthy();
  });
});

describe("replacing the code in main.asm", () => {
  function pickFirstRecent(): void {
    fireEvent.click(screen.getByRole("combobox", { name: "load recent program" }));
    const entry = screen
      .getAllByRole("option")
      .find((option) => option.textContent !== "clear history");
    fireEvent.pointerDown(entry!);
  }

  it("asks before a load replaces edits, and keeps them when the student says no", async () => {
    const hub = makeHub();
    const { ref } = await mountFull(hub, "// older program\nret\n");
    // Assembling puts the older program in recents; then the student edits.
    await act(async () => {
      ref.current!.assemble();
    });
    act(() => {
      ref.current!.loadSource("// my edits\nret\n");
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    pickFirstRecent();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(ref.current!.getSource()).toBe("// my edits\nret\n");

    confirm.mockReturnValue(true);
    pickFirstRecent();
    expect(ref.current!.getSource()).toBe("// older program\nret\n");
  });

  it("swaps an untouched program without asking", async () => {
    const hub = makeHub();
    const { ref } = await mountFull(hub, "// first\nret\n");
    act(() => {
      ref.current!.loadProgram({ source: "// second\nret\n" });
    });
    const confirm = vi.spyOn(window, "confirm");
    pickFirstRecent();
    expect(confirm).not.toHaveBeenCalled();
    expect(ref.current!.getSource()).toBe("// first\nret\n");
  });

  it("asks before an import writes over different code in main.asm", async () => {
    const hub = makeHub();
    const { ref } = await mountFull(hub, "// my work\nret\n");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const input = document.querySelector<HTMLInputElement>(
      'input[type="file"][data-import-input]',
    )!;
    const file = new File(["// imported\nret\n"], "main.s", { type: "text/plain" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(ref.current!.getSource()).toBe("// my work\nret\n");
  });
});

describe("leaving the page", () => {
  const SAVED = "aarch64-playground:auto-save:current";

  it("saves an edit and a format of a moment ago, and no change that nobody says was typed", async () => {
    window.localStorage.setItem(SAVED, "// my work\nret\n");
    const { ref } = await mountFull(makeHub(), "// my work\nret\n");
    act(() => editorProps.current!.onChange!("// my work, and more\nret\n", true));
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SAVED)).toBe("// my work, and more\nret\n");
    act(() => editorProps.current!.onFormat!());
    const formatted = ref.current!.getSource();
    expect(formatted).not.toBe("// my work, and more\nret\n");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SAVED)).toBe(formatted);
    act(() => editorProps.current!.onChange!("// from a way in nobody has thought of\nret\n"));
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SAVED)).toBe(formatted);
    act(() => void ref.current!.getCommands().find((c) => c.id === "format-source")!.run());
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SAVED)).toBe("// from a way in nobody has thought of\n        ret\n");
  });

  it("keeps the saved program under one that was loaded a moment ago and not touched", async () => {
    window.localStorage.setItem(SAVED, "// my work\nret\n");
    const { ref } = await mountFull(makeHub(), "// my work\nret\n");
    act(() => ref.current!.loadProgram({ source: "// an example\nret\n" }));
    expect(ref.current!.getSource()).toBe("// an example\nret\n");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SAVED)).toBe("// my work\nret\n");
  });

  it("keeps the saved program under a file imported a moment ago", async () => {
    window.localStorage.setItem(SAVED, "// my work\nret\n");
    const { ref } = await mountFull(makeHub(), "// my work\nret\n");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const input = document.querySelector<HTMLInputElement>('input[type="file"][data-import-input]')!;
    const file = new File([], "main.s", { type: "text/plain" });
    vi.spyOn(file, "text").mockResolvedValue("// imported\nret\n");
    // No clock runs, so the half second a save waits cannot pass before the page is left.
    vi.useFakeTimers();
    await act(async () => void fireEvent.change(input, { target: { files: [file] } }));
    vi.useRealTimers();
    expect(ref.current!.getSource()).toBe("// imported\nret\n");
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(SAVED)).toBe("// my work\nret\n");
  });
});

describe("replacing the code in a helper tab", () => {
  const HELPER = "// my helper\nret\n";

  function pick(...files: File[]): void {
    const input = document.querySelector<HTMLInputElement>('input[type="file"][data-import-input]')!;
    fireEvent.change(input, { target: { files } });
  }

  async function mountWithHelper(helperBody = HELPER) {
    const mounted = await mountFull(makeHub(), "// main\nret\n");
    act(() => {
      mounted.ref.current!.loadProgram({
        source: "// main\nret\n",
        files: [{ name: "helper.s", body: helperBody }],
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "helper.s" }));
    return mounted;
  }

  it("asks before one imported file writes over different code in its own helper tab", async () => {
    const { ref } = await mountWithHelper();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pick(new File(["// imported\nret\n"], "helper.s", { type: "text/plain" }));

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("helper.s"));
    expect(ref.current!.getFiles()).toEqual([{ name: "helper.s", body: HELPER }]);

    confirm.mockReturnValue(true);
    pick(new File(["// imported\nret\n"], "helper.s", { type: "text/plain" }));
    await waitFor(() =>
      expect(ref.current!.getFiles()).toEqual([{ name: "helper.s", body: "// imported\nret\n" }]),
    );
  });

  it("fills a blank helper tab of the same name without asking", async () => {
    const { ref } = await mountWithHelper("   \n");
    const confirm = vi.spyOn(window, "confirm");
    pick(new File(["// imported\nret\n"], "helper.s", { type: "text/plain" }));

    await waitFor(() =>
      expect(ref.current!.getFiles()).toEqual([{ name: "helper.s", body: "// imported\nret\n" }]),
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks before a multi-file import refreshes a helper tab that holds other code", async () => {
    const { ref } = await mountWithHelper();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    // main.s matches main.asm exactly, so only helper.s is named.
    pick(
      new File(["// main\nret\n"], "main.s", { type: "text/plain" }),
      new File(["// newer helper\nret\n"], "helper.s", { type: "text/plain" }),
    );

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    // helper.s still holds what the load put there, so nothing of the
    // student's is lost and the question does not claim otherwise.
    expect(confirm).toHaveBeenCalledWith("Import 2 files? It replaces the code in helper.s.");
    expect(ref.current!.getFiles()).toEqual([{ name: "helper.s", body: HELPER }]);
  });

  it("names the student's edits only when a replaced buffer holds some", async () => {
    const { ref } = await mountWithHelper();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pick(new File(["// imported\nret\n"], "main.s", { type: "text/plain" }));
    await waitFor(() =>
      expect(confirm).toHaveBeenCalledWith("Import main.s? It replaces the code in main.asm."),
    );

    act(() => {
      ref.current!.loadSource("// my edits\nret\n");
    });
    pick(new File(["// imported\nret\n"], "main.s", { type: "text/plain" }));
    await waitFor(() =>
      expect(confirm).toHaveBeenLastCalledWith(
        "Import main.s? It replaces the code in main.asm, including your edits.",
      ),
    );
  });

  it("adds new tabs and keeps an identical helper without asking", async () => {
    const { ref } = await mountWithHelper();
    const confirm = vi.spyOn(window, "confirm");
    pick(
      new File([HELPER], "helper.s", { type: "text/plain" }),
      new File(["// util\nret\n"], "util.s", { type: "text/plain" }),
    );

    await waitFor(() =>
      expect(ref.current!.getFiles()).toEqual([
        { name: "helper.s", body: HELPER },
        { name: "util.s", body: "// util\nret\n" },
      ]),
    );
    expect(confirm).not.toHaveBeenCalled();
  });
});
