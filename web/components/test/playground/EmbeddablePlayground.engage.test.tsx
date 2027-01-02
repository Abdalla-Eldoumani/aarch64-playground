// The press or the focus that engages a frame lands on the control it was
// aimed at. A frame that swaps its pre-engage controls for live copies at the
// press loses the click (the pressed button is gone before it lands) and sends
// the focus to whichever live control shares the pressed one's name.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: () => <div data-testid="editor" />,
}));

const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));

import { EARLY_PRESS_SCRIPT } from "@/lib/playground/early-press";
import { EmbeddablePlayground } from "@/components/playground/EmbeddablePlayground";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";

const SRC = "main:\n        mov     x0, 7\n        ret\n";

const side = () => screen.getByRole("group", { name: "registers or stack" });

beforeEach(() => {
  useEmulatorMock.mockReturnValue(makeHub());
  // jsdom implements no scrollIntoView, and the static view reveals its
  // current line on every change.
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("a press on the server's HTML, before React answers", () => {
  it("is made again once the program is awake, each once and in order, and one React answers is not", async () => {
    new Function(EARLY_PRESS_SCRIPT)();
    const program = <EmbeddablePlayground chrome="embed" startSource={SRC} staticEditor readOnly />;
    const page = document.body.appendChild(document.createElement("div"));
    page.innerHTML = renderToString(program);
    const press = (name: string) => within(side()).getByRole("button", { name }).click();
    press("registers");
    press("stack");
    press("stack");
    expect(window.earlyPresses).toHaveLength(2);
    const root = await act(async () => hydrateRoot(page, program));
    await waitFor(() =>
      expect(within(side()).getByRole("button", { name: "stack" }).getAttribute("aria-pressed")).toBe("true"),
    );
    act(() => press("registers"));
    expect(window.earlyPresses).toEqual([]);
    act(() => root.unmount());
    page.remove();
  });

  it("holds what the stylesheet plays at once when it is pause, and nothing else", () => {
    new Function(EARLY_PRESS_SCRIPT)();
    const [uncovering, changing] = [{ animationName: "uncover", pause: vi.fn() }, { pause: vi.fn() }];
    Object.defineProperty(document, "getAnimations", { configurable: true, value: () => [uncovering, changing] });
    const page = document.body.appendChild(document.createElement("div"));
    page.innerHTML = '<div data-asleep><button aria-label="run">Run</button><button aria-label="pause">Pause</button></div>';
    within(page).getByRole("button", { name: "run" }).click();
    expect(uncovering.pause).not.toHaveBeenCalled();
    within(page).getByRole("button", { name: "pause" }).click();
    expect(uncovering.pause).toHaveBeenCalled();
    expect(changing.pause).not.toHaveBeenCalled();
    delete (document as Partial<Document>).getAnimations;
    page.remove();
  });

  it("is made again in every program it was made in, whichever wakes first", async () => {
    new Function(EARLY_PRESS_SCRIPT)();
    const program = <EmbeddablePlayground chrome="embed" startSource={SRC} staticEditor readOnly />;
    const lesson = [<div key="a">{program}</div>, <div key="b">{program}</div>];
    const page = document.body.appendChild(document.createElement("div"));
    page.innerHTML = renderToString(lesson);
    const runs = within(page).getAllByRole("button", { name: "run" });
    const heard = runs.map((run) => {
      const listener = vi.fn();
      run.addEventListener("click", listener);
      run.click();
      return listener;
    });
    const root = await act(async () => hydrateRoot(page, lesson));
    await waitFor(() => expect(heard.map((listener) => listener.mock.calls.length)).toEqual([2, 2]));
    act(() => root.unmount());
    page.remove();
  });
});

describe("the press and the focus that engage a frame", () => {
  it("shows the stack on the first press of the stack switch", () => {
    render(<EmbeddablePlayground chrome="embed" startSource={SRC} staticEditor readOnly />);
    const stack = within(side()).getByRole("button", { name: "stack" });
    act(() => {
      fireEvent.mouseDown(stack);
    });
    act(() => {
      fireEvent.mouseUp(stack);
      fireEvent.click(stack);
    });
    expect(within(side()).getByRole("button", { name: "stack" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps the focus in the registers or stack switch when it engages the frame", () => {
    useEmulatorMock.mockReturnValue(makeHub({ isLoaded: false }));
    render(<EmbeddablePlayground chrome="embed" startSource={SRC} staticEditor readOnly />);
    act(() => within(side()).getByRole("button", { name: "registers" }).focus());
    // The group's name, so a miss says where the focus went instead.
    expect(document.activeElement?.closest('[role="group"]')?.getAttribute("aria-label")).toBe("registers or stack");
  });
});
