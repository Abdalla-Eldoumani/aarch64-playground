// Pins the view of a program that is only read: the gutter, the ONE-based
// current line (the hub's numbering, not CodeBlock's zero-based one), scrolling
// to that line, and the shared highlighter's colors.

import type { ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { SheetFrame } from "@/components/playground/Sheet";
import { StaticCodeView } from "@/components/playground/StaticCodeView";

const view = (value: string, currentLine: number | null, more: Partial<ComponentProps<typeof StaticCodeView>> = {}) => (
  <StaticCodeView value={value} currentLine={currentLine} breakpoints={new Set()} onToggleBreakpoint={() => {}} {...more} />
);

// jsdom implements no scrollIntoView, so every render that marks a line needs
// the stub, not just the case that asserts on it.
const scrollIntoView = vi.fn();

beforeEach(() => {
  scrollIntoView.mockClear();
  Element.prototype.scrollIntoView = scrollIntoView;
});

afterEach(() => {
  cleanup();
});

const rows = (container: HTMLElement): HTMLElement[] =>
  Array.from(container.querySelectorAll<HTMLElement>("[data-line]"));

describe("StaticCodeView", () => {
  it("renders one gutter number per line, starting at 1", () => {
    const { container } = render(view("a\nb\nc", null));
    expect([...container.querySelectorAll("[data-gutter-line]")].map((number) => number.textContent)).toEqual(["1", "2", "3"]);
    expect(rows(container).map((row) => row.textContent)).toEqual(["a", "b", "c"]);
  });

  it("lets a keyboard reach the scroll box, which holds no control of its own", () => {
    render(view("a\nb\nc", null));
    const box = screen.getByRole("group", { name: "program source" });
    expect(box.getAttribute("tabindex")).toBe("0");
    box.focus();
    expect(document.activeElement).toBe(box);
  });

  it("marks the one-based currentLine, not the line at that index", () => {
    const { container } = render(view("a\nb\nc", 2));
    const marked = container.querySelectorAll("[data-current]");
    expect(marked).toHaveLength(1);
    expect(marked[0].getAttribute("data-line")).toBe("2");
    expect(marked[0].textContent).toBe("b");
    expect(container.querySelector("[data-lit]")?.textContent).toBe("2");
  });

  it("marks nothing when currentLine is null", () => {
    const { container } = render(view("a\nb", null));
    expect(container.querySelectorAll("[data-current], [data-lit]")).toHaveLength(0);
  });

  it("scrolls only its own box to the current line, never the page", () => {
    // scrollIntoView moved the whole page on a phone: it pulled a reader who
    // had scrolled on back up to the frame.
    const program = "a\nb\nc\nd";
    const { container, rerender } = render(view(program, 1));
    const box = container.firstElementChild as HTMLElement;
    let top = 0;
    Object.defineProperty(box, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (next: number) => {
        top = next;
      },
    });
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 40 });
    // Line 4 spans 60 to 80; the nearest scroll that shows it in a 40px box
    // is 40.
    rerender(view(program, 4));
    expect(box.scrollTop).toBe(40);
    // Line 3 (40 to 60) is already in view, so the box holds still.
    rerender(view(program, 3));
    expect(box.scrollTop).toBe(40);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("is drawn by the server at the row its sheet opens at, also in a long program", () => {
    const program = Array.from({ length: 900 }, (_, i) => `row ${i + 1}`).join("\n");
    const sheet = { opensAt: 700, goal: null } as SheetFrame;
    const html = renderToStaticMarkup(view(program, null, { sheet }));
    expect(html).toContain("--foot:14000px");
    for (const row of [600, 700, 710]) expect(html).toContain(`data-line="${row}"`);
  });

  it("colors a mnemonic through the shared highlighter", () => {
    const { container } = render(view("        mov x0, 1", null));
    const keyword = container.querySelector("pre .font-semibold");
    expect(keyword?.textContent).toBe("mov");
  });
});
