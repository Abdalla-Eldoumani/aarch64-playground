import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Select } from "@/components/ui/Select";

afterEach(() => cleanup());

const GROUPS = [
  {
    label: "First",
    options: [
      { value: "alpha", label: "alpha row" },
      { value: "bravo", label: "bravo row" },
    ],
  },
  {
    label: "Second",
    options: [{ value: "charlie", label: "charlie row" }],
  },
];

function renderSelect(onSelect = vi.fn(), extra: Partial<Parameters<typeof Select>[0]> = {}) {
  render(
    <Select
      placeholder="pick..."
      ariaLabel="test select"
      groups={GROUPS}
      onSelect={onSelect}
      {...extra}
    />,
  );
  return onSelect;
}

function trigger(): HTMLButtonElement {
  return screen.getByRole("combobox", { name: "test select" }) as HTMLButtonElement;
}

describe("Select", () => {
  it("renders the placeholder closed, with no listbox in the tree", () => {
    renderSelect();
    expect(trigger().textContent).toContain("pick...");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens on click, shows group headers and options, closes on outside pointer-down", () => {
    renderSelect();
    fireEvent.click(trigger());
    const listbox = screen.getByRole("listbox");
    expect(listbox).toBeTruthy();
    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("First")).toBeTruthy();
    expect(screen.getByText("Second")).toBeTruthy();
    expect(screen.getAllByRole("option").length).toBe(3);

    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("selects an option on pointer-down and closes", () => {
    const onSelect = renderSelect();
    fireEvent.click(trigger());
    fireEvent.pointerDown(screen.getByText("bravo row"));
    expect(onSelect).toHaveBeenCalledWith("bravo");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("waits for a finger's tap to select, since a touch may start a scroll", () => {
    const onSelect = renderSelect();
    fireEvent.click(trigger());
    fireEvent.pointerDown(screen.getByText("bravo row"), { pointerType: "touch" });
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.click(screen.getByText("bravo row"));
    expect(onSelect).toHaveBeenCalledWith("bravo");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("closes from its backdrop on the click, so the tap cannot land on what it covered", () => {
    const onSelect = renderSelect();
    fireEvent.click(trigger());
    const backdrop = document.querySelector('[role="listbox"]')!.previousElementSibling as HTMLElement;
    fireEvent.pointerDown(backdrop, { pointerType: "touch" });
    // Still open at pointer-down: the click that follows must hit the
    // backdrop, not the page underneath it.
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.click(backdrop);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("keeps the open list outside any clipping ancestor of the trigger", () => {
    render(
      <div data-testid="band" style={{ overflow: "hidden" }}>
        <Select placeholder="pick..." ariaLabel="test select" groups={GROUPS} onSelect={vi.fn()} />
      </div>,
    );
    fireEvent.click(trigger());
    expect(screen.getByTestId("band").contains(screen.getByRole("listbox"))).toBe(false);
  });

  it("navigates with arrows and selects with Enter, all focus staying on the trigger", () => {
    const onSelect = renderSelect();
    const combo = trigger();
    fireEvent.keyDown(combo, { key: "ArrowDown" }); // opens at first option
    expect(screen.getByRole("listbox")).toBeTruthy();
    fireEvent.keyDown(combo, { key: "ArrowDown" });
    fireEvent.keyDown(combo, { key: "ArrowDown" });
    // activedescendant tracks the active option across group boundaries.
    const activeId = combo.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(activeId)?.textContent).toBe("charlie row");
    fireEvent.keyDown(combo, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("charlie");
  });

  it("takes the focus when a press opens it, which Safari leaves elsewhere, so its keys work", () => {
    renderSelect();
    const focus = vi.spyOn(trigger(), "focus");
    fireEvent.click(trigger());
    expect(document.activeElement).toBe(trigger());
    // A button half out of its pane would pull the pane along.
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("closes on Escape without selecting", () => {
    const onSelect = renderSelect();
    fireEvent.click(trigger());
    fireEvent.keyDown(trigger(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("type-ahead jumps to the next label with the typed prefix", () => {
    const onSelect = renderSelect();
    const combo = trigger();
    fireEvent.keyDown(combo, { key: "ArrowDown" }); // open
    fireEvent.keyDown(combo, { key: "c" });
    const activeId = combo.getAttribute("aria-activedescendant")!;
    expect(document.getElementById(activeId)?.textContent).toBe("charlie row");
    fireEvent.keyDown(combo, { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("charlie");
  });

  it("marks the controlled value selected and shows its label on the trigger", () => {
    renderSelect(vi.fn(), { value: "bravo" });
    expect(trigger().textContent).toContain("bravo row");
    fireEvent.click(trigger());
    const selected = screen
      .getAllByRole("option")
      .find((option) => option.getAttribute("aria-selected") === "true");
    expect(selected?.textContent).toBe("bravo row");
  });

  // A blur as wide as the screen takes WebKit seconds to draw the first time
  // on a computer without a graphics card, and jsdom draws nothing.
  it("has no shadow as a sheet on a touch screen", () => {
    renderSelect();
    fireEvent.click(trigger());
    const onTouch = [...screen.getByRole("listbox").classList].filter((name) => name.includes("pointer:coarse") && name.includes("shadow"));
    expect(onTouch).toEqual(["[@media(pointer:coarse)]:[box-shadow:none]"]);
  });

  it("lets triggerLabel override the collapsed text without touching the listbox", () => {
    const onSelect = renderSelect(vi.fn(), { value: "bravo", triggerLabel: "in .data" });
    // The trigger reports live state instead of the past choice...
    expect(trigger().textContent).toContain("in .data");
    expect(trigger().textContent).not.toContain("bravo row");
    // ...and the accessible name and the open list are exactly as before.
    expect(trigger().getAttribute("aria-label")).toBe("test select");
    fireEvent.click(trigger());
    expect(screen.getAllByRole("option").length).toBe(3);
    const selected = screen
      .getAllByRole("option")
      .find((option) => option.getAttribute("aria-selected") === "true");
    expect(selected?.textContent).toBe("bravo row");
    fireEvent.pointerDown(screen.getByText("charlie row"));
    expect(onSelect).toHaveBeenCalledWith("charlie");
  });

  it("does nothing when disabled", () => {
    renderSelect(vi.fn(), { disabled: true });
    expect(trigger().disabled).toBe(true);
    fireEvent.click(trigger());
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});
