// The landing page uses staticEditor so it never loads the code editor; its
// frame must look the same before and after the first press, or the page jumps.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// Monaco stays stubbed (jsdom must never instantiate the editor); the static
// view and the two panes are the real components, because whether they render
// against an unloaded hub is exactly what these cases pin.
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: () => <div data-testid="editor" />,
}));
vi.mock("@/components/playground/ResizableLayout", () => ({
  ResizableLayout: () => <div data-testid="layout" />,
  // The tablet arrangement reaches the panel library through PaneSplit;
  // these suites want the panes it wraps, not the split itself.
  PaneSplit: ({ first, second }: { first: ReactNode; second: ReactNode }) => (
    <div data-testid="pane-split">
      {first}
      {second}
    </div>
  ),
  EDITOR_SPLIT: { label: "resize editor and disassembly" },
  DEBUG_SPLIT: { label: "resize registers and tabs" },
}));

const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));

import { EmbeddablePlayground } from "@/components/playground/EmbeddablePlayground";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";

const SRC = "main:\n        mov     x0, 7\n        ret\n";

function engage(container: HTMLElement) {
  act(() => {
    fireEvent.mouseDown(container.firstChild as Element);
  });
}

beforeEach(() => {
  useEmulatorMock.mockReturnValue(makeHub());
  // jsdom implements no scrollIntoView, and the static view reveals its
  // current line on every change.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("EmbeddablePlayground staticEditor", () => {
  it("shows the program before the first press, without mounting the editor", () => {
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />,
    );
    expect(useEmulatorMock).not.toHaveBeenCalledWith(true);
    expect(container.textContent).toContain("mov");
    expect(container.textContent).toContain("ret");
    expect(screen.queryByTestId("editor")).toBeNull();
    expect(screen.queryByText("loading editor...")).toBeNull();
  });

  // Another frame on the page can switch this one to the stack before it
  // engages; it shows what an engaged frame shows before its first step.
  it("shows the frames' first words on a stack side chosen before the first press", async () => {
    window.localStorage.setItem("aarch64-playground:embed-stack", "1");
    try {
      render(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />);
      expect(
        await screen.findByText("Step through the program to watch each call's frame being built.", {}, { timeout: 3000 }),
      ).toBeTruthy();
      expect(useEmulatorMock).not.toHaveBeenCalledWith(true);
    } finally {
      window.localStorage.removeItem("aarch64-playground:embed-stack");
    }
  });

  it("paints the same grid areas before and after the first press", () => {
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />,
    );
    const areas = () =>
      Array.from(container.querySelectorAll(".embed-grid > *")).map(
        (el) => (el.className.match(/embed-area-[a-z]+/) ?? [""])[0],
      );
    const before = areas();
    expect(before).toEqual([
      "embed-area-editor",
      "embed-area-registers",
      "embed-area-console",
    ]);
    // The panes are the real components, so this also checks that both render
    // with no emulator at all.
    expect(screen.getByRole("heading", { name: "Registers" })).toBeTruthy();
    expect(container.querySelector(".embed-area-editor")?.textContent).toContain(
      "mov",
    );

    engage(container);

    expect(areas()).toEqual(before);
    expect(container.querySelector(".embed-area-editor")?.textContent).toContain(
      "mov",
    );
  });

  it("passes the host's heading level to the registers label before and after engaging", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor registerHeadingLevel={3} />,
    );
    expect(screen.getByRole("heading", { name: "Registers", level: 3 })).toBeTruthy();
    engage(container);
    expect(screen.getByRole("heading", { name: "Registers", level: 3 })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Registers", level: 2 })).toBeNull();
  });

  // The press engages the frame and its click is the run, done once the hub
  // has loaded.
  it("runs on the press that engages the frame, once the hub loads", async () => {
    const hub = makeHub({ isLoaded: false, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue(hub);
    const { rerender } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />,
    );
    act(() => {
      fireEvent.mouseDown(screen.getByRole("button", { name: "run" }));
      fireEvent.click(screen.getByRole("button", { name: "run" }));
    });
    expect(hub.run).not.toHaveBeenCalled();
    const loaded = { ...hub, isLoaded: true };
    useEmulatorMock.mockReturnValue(loaded);
    await act(async () => {
      rerender(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />);
    });
    expect(loaded.assemble).toHaveBeenCalledTimes(1);
    expect(loaded.run).toHaveBeenCalledTimes(1);
  });

  // The run assembles and queues the input itself. A second copy queued as the
  // hub came up could land after that assemble's reset: 56 bytes for 28.
  it("queues a reading program's input once when the engaging press runs it", async () => {
    const hub = makeHub({ isLoaded: false, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue(hub);
    const frame = () => (
      <EmbeddablePlayground chrome="embed" startSource={SRC} startStdin={"5\n"} readOnly staticEditor />
    );
    const { rerender } = render(frame());
    act(() => {
      fireEvent.mouseDown(screen.getByRole("button", { name: "run" }));
      fireEvent.click(screen.getByRole("button", { name: "run" }));
    });
    const loaded = { ...hub, isLoaded: true };
    useEmulatorMock.mockReturnValue(loaded);
    await act(async () => {
      rerender(frame());
    });
    expect(loaded.run).toHaveBeenCalledTimes(1);
    expect(loaded.pushStdin).toHaveBeenCalledTimes(1);
    expect((loaded.assemble as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]).toBeLessThan(
      (loaded.pushStdin as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0],
    );
  });

  // A screen reader's or voice control's press is a click with no mousedown
  // or focus before it.
  it("runs on a click that comes alone, once the hub loads", async () => {
    const hub = makeHub({ isLoaded: false, assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue(hub);
    const { rerender } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />,
    );
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "run" }));
    });
    expect(useEmulatorMock).toHaveBeenLastCalledWith(true);
    const loaded = { ...hub, isLoaded: true };
    useEmulatorMock.mockReturnValue(loaded);
    await act(async () => {
      rerender(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />);
    });
    expect(loaded.run).toHaveBeenCalledTimes(1);
  });

  it("only wakes the frame for a press that is not run, step or check", async () => {
    const hub = makeHub({ assemble: vi.fn(async () => true) });
    useEmulatorMock.mockReturnValue(hub);
    render(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />);
    await act(async () => {
      fireEvent.mouseDown(screen.getByRole("button", { name: "reset" }));
    });
    expect(hub.assemble).not.toHaveBeenCalled();
    expect(hub.run).not.toHaveBeenCalled();
  });

  // The frame keeps its controls through the engage, and the focus with them.
  it("keeps the focus on the register values when their focus engages the frame", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    render(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />);
    const before = screen.getByRole("group", { name: "register values" });
    act(() => before.focus());
    const after = screen.getByRole("group", { name: "register values" });
    expect(after).toBe(before);
    expect(document.activeElement).toBe(after);
  });

  it("keeps the focus in the args box when its focus engages the frame", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    render(
      <EmbeddablePlayground chrome="checker" startSource={SRC} startArgs="1 2" showArgs readOnly staticEditor />,
    );
    const before = screen.getByLabelText("args");
    act(() => before.focus());
    const after = screen.getByLabelText("args");
    expect(after).toBe(before);
    expect(document.activeElement).toBe(after);
  });

  it("keeps the focus on the view switch's console when its focus engages the frame", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    render(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />);
    const tab = () => within(screen.getByRole("group", { name: "view" })).getByRole("button", { name: "console" });
    const before = tab();
    act(() => before.focus());
    const after = tab();
    expect(after).toBe(before);
    expect(document.activeElement).toBe(after);
  });

  it("still shows 'loading editor...' for an embed without staticEditor", () => {
    render(<EmbeddablePlayground chrome="embed" startSource={SRC} readOnly />);
    expect(screen.getByText("loading editor...")).toBeTruthy();
  });

  it("renders the embed's editor, registers, and console before the emulator loads", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />,
    );
    engage(container);
    expect(screen.queryByText("loading emulator...")).toBeNull();
    expect(container.querySelector(".embed-layout")).not.toBeNull();
    // The panes render their initial state rather than being withheld, so the
    // frame's layout is the same before and after the emulator loads.
    expect(screen.getByRole("heading", { name: "Registers" })).toBeTruthy();
    expect(container.querySelector(".embed-area-console")?.textContent).toContain(
      "console",
    );
  });

  it("still shows 'loading emulator...' in full chrome while the emulator loads", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    render(<EmbeddablePlayground chrome="full" startSource={SRC} />);
    expect(screen.getByText("loading emulator...")).toBeTruthy();
  });

  it("warns in development when staticEditor arrives without readOnly", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} staticEditor />,
    );
    engage(container);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("readOnly");
    warn.mockRestore();
  });

  it("does not warn when staticEditor comes with readOnly", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { container } = render(
      <EmbeddablePlayground chrome="embed" startSource={SRC} readOnly staticEditor />,
    );
    engage(container);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
