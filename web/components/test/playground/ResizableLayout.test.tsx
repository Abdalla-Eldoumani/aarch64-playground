// Covers what the laptop layout owns, with the panel library mocked away.
// Keyboard resizing belongs to the library, so it is tested against the real
// one in ResizableLayout.keyboard.test.tsx.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";

type Layout = Record<string, number>;
type GroupHandle = { getLayout: () => Layout; setLayout: (l: Layout) => Layout };

// The real Group hands onLayoutChange to a drag gesture behind a
// ResizeObserver jsdom does not have. The mock parks the callback on the
// group's own DOM node, so a test can fire it exactly as a finished drag
// would without a synthetic pointer.
const dragHandlers = vi.hoisted(() => new WeakMap<Element, (l: Layout) => void>());
// Every layout pushed through a group's imperative handle: the only way a
// stored or reset split can move a group that is already mounted.
const setLayoutCalls = vi.hoisted(() => [] as Layout[]);
// What each mocked group currently believes its layout to be. The real
// library moves first and reports afterwards, so the tests have to model that
// or the component's own reconcile effect reads a stale layout.
const groupLayouts = vi.hoisted(() => new WeakMap<Element, { layout: Layout }>());

vi.mock("react-resizable-panels", async () => {
  const { useLayoutEffect, useRef } = await import("react");
  return {
    useGroupRef: () => useRef<GroupHandle | null>(null),
    Group: ({
      orientation,
      defaultLayout,
      onLayoutChange,
      groupRef,
      children,
    }: {
      orientation: string;
      defaultLayout: Layout;
      onLayoutChange: (l: Layout) => void;
      groupRef?: { current: GroupHandle | null };
      children: ReactNode;
    }) => {
      // The real group reports its layout the moment it can measure itself,
      // and on a column that gets its height a beat after first render that
      // lands BEFORE the parent's storage read. A layout effect keeps that
      // order: it runs ahead of every passive effect above it.
      const reported = useRef(false);
      useLayoutEffect(() => {
        if (reported.current) return;
        reported.current = true;
        onLayoutChange(defaultLayout);
      });
      return (
        <div
          data-group={orientation}
          data-layout={JSON.stringify(defaultLayout)}
          ref={(el) => {
            if (!el) return;
            dragHandlers.set(el, onLayoutChange);
            let state = groupLayouts.get(el);
            if (!state) {
              state = { layout: { ...defaultLayout } };
              groupLayouts.set(el, state);
            }
            const held = state;
            if (groupRef) {
              groupRef.current = {
                getLayout: () => held.layout,
                setLayout: (l: Layout) => {
                  setLayoutCalls.push(l);
                  held.layout = { ...l };
                  return l;
                },
              };
            }
          }}
        >
          {children}
        </div>
      );
    },
    Panel: ({
      id,
      minSize,
      defaultSize,
      elementRef,
      children,
    }: {
      id: string;
      minSize: number | string;
      defaultSize: string;
      elementRef?: { current: HTMLDivElement | null };
      children?: ReactNode;
    }) => (
      <div ref={elementRef} data-panel={id} data-min={minSize} data-size={defaultSize}>
        {children}
      </div>
    ),
    Separator: ({
      children,
      className,
      disableDoubleClick,
      ...rest
    }: {
      children?: ReactNode;
      className?: string;
      disableDoubleClick?: boolean;
    } & Record<string, unknown>) => (
      <div
        {...rest}
        role="separator"
        tabIndex={0}
        data-separator=""
        data-library-doubleclick={disableDoubleClick ? "off" : "on"}
        className={className}
      >
        {children}
      </div>
    ),
  };
});

import { ResizableLayout } from "@/components/playground/ResizableLayout";
import type { Breakpoint } from "@/lib/hooks/use-breakpoint";

const KEY = "aarch64-playground:layout:";

function renderLayout(breakpoint: Breakpoint = "lg") {
  return render(
    <ResizableLayout
      breakpoint={breakpoint}
      editor={<span>EDITOR</span>}
      disassembly={<span>DISASM</span>}
      registers={<span>REGS</span>}
      rightTabs={<span>TABS</span>}
    />,
  );
}

function panel(id: string): HTMLElement {
  const el = document.querySelector(`[data-panel="${id}"]`);
  if (!el) throw new Error(`no pane ${id}`);
  return el as HTMLElement;
}

/** The group that owns a given pane id, found by the layout it declares. */
function group(paneId: string): HTMLElement {
  const el = document.querySelector(`[data-layout*="${paneId}"]`);
  if (!el) throw new Error(`no group holding ${paneId}`);
  return el as HTMLElement;
}

/** The grip between a named pair of panes. */
function grip(label: string): HTMLElement {
  const el = document.querySelector(`[aria-label="${label}"]`);
  if (!el) throw new Error(`no grip labelled ${label}`);
  return el as HTMLElement;
}

function drag(paneId: string, layout: Layout): void {
  const el = group(paneId);
  const handler = dragHandlers.get(el);
  if (!handler) throw new Error(`no drag handler for ${paneId}`);
  // The library resizes the group and only then reports the new layout.
  const state = groupLayouts.get(el);
  if (state) state.layout = { ...state.layout, ...layout };
  act(() => handler(layout));
}

afterEach(() => {
  cleanup();
  setLayoutCalls.length = 0;
  window.localStorage.clear();
});

describe("ResizableLayout", () => {
  it("splits the screen into two columns, each a vertical pair", () => {
    renderLayout();
    const outer = group("panel-left");
    expect(outer.getAttribute("data-group")).toBe("horizontal");

    const columns = Array.from(outer.children).filter((c) =>
      c.hasAttribute("data-panel"),
    );
    expect(columns.map((c) => c.getAttribute("data-panel"))).toEqual([
      "panel-left",
      "panel-right",
    ]);

    const left = panel("panel-left").querySelector("[data-group]") as HTMLElement;
    const right = panel("panel-right").querySelector("[data-group]") as HTMLElement;
    expect(left.getAttribute("data-group")).toBe("vertical");
    expect(right.getAttribute("data-group")).toBe("vertical");
    expect(
      Array.from(left.children)
        .filter((c) => c.hasAttribute("data-panel"))
        .map((c) => c.getAttribute("data-panel")),
    ).toEqual(["panel-editor", "panel-disasm"]);
    expect(
      Array.from(right.children)
        .filter((c) => c.hasAttribute("data-panel"))
        .map((c) => c.getAttribute("data-panel")),
    ).toEqual(["panel-regs", "panel-tabs"]);
  });

  it("gives every group a handle to drag", () => {
    renderLayout();
    expect(document.querySelectorAll("[data-separator]").length).toBe(3);
  });

  it("puts each child in its own pane", () => {
    renderLayout();
    expect(panel("panel-editor").textContent).toBe("EDITOR");
    expect(panel("panel-disasm").textContent).toBe("DISASM");
    expect(panel("panel-regs").textContent).toBe("REGS");
    expect(panel("panel-tabs").textContent).toBe("TABS");
  });

  it("opens on the authored defaults when nothing is stored", () => {
    renderLayout();
    expect(panel("panel-left").getAttribute("data-size")).toBe("55%");
    expect(panel("panel-right").getAttribute("data-size")).toBe("45%");
    expect(panel("panel-editor").getAttribute("data-size")).toBe("70%");
    expect(panel("panel-disasm").getAttribute("data-size")).toBe("30%");
    expect(panel("panel-regs").getAttribute("data-size")).toBe("60%");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("40%");
  });

  // Plain numbers are pixels to the panel library, so each floor holds on
  // any screen height.
  it("keeps a pane from being dragged shut, in pixels", () => {
    renderLayout();
    expect(panel("panel-left").getAttribute("data-min")).toBe("360");
    expect(panel("panel-right").getAttribute("data-min")).toBe("320");
    expect(panel("panel-editor").getAttribute("data-min")).toBe("160");
    expect(panel("panel-disasm").getAttribute("data-min")).toBe("80");
    expect(panel("panel-regs").getAttribute("data-min")).toBe("160");
    expect(panel("panel-tabs").getAttribute("data-min")).toBe("140");
  });

  // A finger's tabs and console rows are 44px tall, so the tabs pane needs
  // more height before the console shows any lines; the other floors stay.
  it("raises the tabs pane's floor under a coarse pointer", () => {
    const fine = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...fine(query),
      matches: query === "(pointer: coarse)",
    })) as typeof window.matchMedia;
    try {
      renderLayout();
      expect(panel("panel-tabs").getAttribute("data-min")).toBe("300");
      expect(panel("panel-regs").getAttribute("data-min")).toBe("160");
      expect(panel("panel-editor").getAttribute("data-min")).toBe("160");
      expect(panel("panel-left").getAttribute("data-min")).toBe("360");
    } finally {
      window.matchMedia = fine;
    }
  });

  it("opens a short window on its own splits, saved under their own keys", () => {
    window.localStorage.setItem(`${KEY}lg-left`, "[60,40]");
    render(
      <ResizableLayout
        breakpoint="lg"
        height="short"
        editor={<span>EDITOR</span>}
        disassembly={<span>DISASM</span>}
        registers={<span>REGS</span>}
        rightTabs={<span>TABS</span>}
      />,
    );
    expect(panel("panel-left").getAttribute("data-size")).toBe("55%");
    expect(panel("panel-editor").getAttribute("data-size")).toBe("76%");
    expect(panel("panel-disasm").getAttribute("data-size")).toBe("24%");
    // Mid-run the decode strip and replay bar sit above the list, so the
    // registers take nearly three quarters of a short column.
    expect(panel("panel-regs").getAttribute("data-size")).toBe("73%");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("27%");
    // The tall window's saved split is not the short window's.
    expect(setLayoutCalls).toHaveLength(0);
    drag("panel-editor", { "panel-editor": 80, "panel-disasm": 20 });
    expect(window.localStorage.getItem(`${KEY}lg-left-short`)).toBe("[80,20]");
    expect(window.localStorage.getItem(`${KEY}lg-left`)).toBe("[60,40]");
  });

  it("gives a tall window's tabs the larger share", () => {
    render(
      <ResizableLayout
        breakpoint="2xl"
        height="tall"
        editor={<span>EDITOR</span>}
        disassembly={<span>DISASM</span>}
        registers={<span>REGS</span>}
        rightTabs={<span>TABS</span>}
      />,
    );
    expect(panel("panel-editor").getAttribute("data-size")).toBe("70%");
    expect(panel("panel-regs").getAttribute("data-size")).toBe("44%");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("56%");
  });

  it("restores the three stored splits, one key per group", () => {
    window.localStorage.setItem(`${KEY}lg`, "[30,70]");
    window.localStorage.setItem(`${KEY}lg-left`, "[80,20]");
    window.localStorage.setItem(`${KEY}lg-right`, "[25,75]");
    renderLayout();
    // The stored split reaches a mounted group through its handle, never
    // through the Panels' `defaultSize`: that prop stays on the opening
    // split, because a Panel re-registers when it changes and a
    // re-registration mid-drag restarts the drag under the pointer.
    expect(panel("panel-left").getAttribute("data-size")).toBe("55%");
    expect(panel("panel-editor").getAttribute("data-size")).toBe("70%");
    expect(panel("panel-regs").getAttribute("data-size")).toBe("60%");
    expect(setLayoutCalls).toHaveLength(3);
    expect(setLayoutCalls).toEqual(
      expect.arrayContaining([
        { "panel-left": 30, "panel-right": 70 },
        { "panel-editor": 80, "panel-disasm": 20 },
        { "panel-regs": 25, "panel-tabs": 75 },
      ]),
    );
  });

  it("names each group's layout by panel id", () => {
    renderLayout();
    expect(JSON.parse(group("panel-left").getAttribute("data-layout") ?? "{}")).toEqual({
      "panel-left": 55,
      "panel-right": 45,
    });
    expect(JSON.parse(group("panel-editor").getAttribute("data-layout") ?? "{}")).toEqual({
      "panel-editor": 70,
      "panel-disasm": 30,
    });
    expect(JSON.parse(group("panel-regs").getAttribute("data-layout") ?? "{}")).toEqual({
      "panel-regs": 60,
      "panel-tabs": 40,
    });
  });

  it("writes a finished drag back under the group's own key", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 40, "panel-right": 60 });
    drag("panel-editor", { "panel-editor": 65, "panel-disasm": 35 });
    drag("panel-regs", { "panel-regs": 50, "panel-tabs": 50 });
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[40,60]");
    expect(window.localStorage.getItem(`${KEY}lg-left`)).toBe("[65,35]");
    expect(window.localStorage.getItem(`${KEY}lg-right`)).toBe("[50,50]");
  });

  it("keeps a pane's current size when the reported layout omits it", () => {
    renderLayout();
    // A layout the library reports without one of the ids must not read as
    // "that pane is now zero".
    drag("panel-left", { "panel-left": 33 });
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[33,45]");
  });

  it("stores a different breakpoint's splits under its own three keys", () => {
    renderLayout("xl");
    drag("panel-left", { "panel-left": 60, "panel-right": 40 });
    drag("panel-regs", { "panel-regs": 35, "panel-tabs": 65 });
    expect(window.localStorage.getItem(`${KEY}xl`)).toBe("[60,40]");
    expect(window.localStorage.getItem(`${KEY}xl-right`)).toBe("[35,65]");
    expect(window.localStorage.getItem(`${KEY}lg`)).toBeNull();
  });

  it("names each seam after the two panes it sits between", () => {
    renderLayout();
    const labels = Array.from(document.querySelectorAll('[role="separator"]')).map(
      (el) => el.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "resize editor and disassembly",
      "resize editor and debug column",
      "resize registers and tabs",
    ]);
  });

  it("draws every seam as a band with a grip mark and a focus ring", () => {
    renderLayout();
    const seams = Array.from(document.querySelectorAll('[role="separator"]'));
    expect(seams.length).toBe(3);
    for (const seam of seams) {
      const cls = seam.getAttribute("class") ?? "";
      expect(cls).toContain("bg-[var(--border)]");
      expect(cls).toContain("hover:bg-[var(--cyan)]");
      expect(cls).toContain("data-[separator=active]:bg-[var(--cyan)]");
      // The ring is the stylesheet's outline, which the seam leaves alone.
      expect(cls).not.toMatch(/outline-none|ring|shadow/);
      // The mark's rest ink is --bg-base, not --border-strong: high-contrast
      // gives both border tokens the same #FFFFFF, so a --border-strong mark
      // is white on a white band.
      const mark = seam.querySelector('[aria-hidden="true"]');
      expect(mark).toBeTruthy();
      const markCls = mark?.getAttribute("class") ?? "";
      expect(markCls).toContain("bg-[var(--bg-base)]");
      expect(markCls).toContain("group-data-[separator=active]/grip:bg-[var(--cyan-dim)]");
    }
  });

  it("sizes and points each seam along its own axis", () => {
    renderLayout();
    const outer = grip("resize editor and debug column").getAttribute("class") ?? "";
    expect(outer).toContain("w-1.5");
    expect(outer).toContain("cursor-col-resize");
    const inner = grip("resize registers and tabs").getAttribute("class") ?? "";
    expect(inner).toContain("h-1.5");
    expect(inner).toContain("cursor-row-resize");
  });

  it("puts a group back to its authored split on a double-click", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 30, "panel-right": 70 });
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[30,70]");

    fireEvent.doubleClick(grip("resize editor and debug column"));
    expect(setLayoutCalls).toEqual([{ "panel-left": 55, "panel-right": 45 }]);
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[55,45]");
  });

  it("resets only the group whose seam was double-clicked", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 30, "panel-right": 70 });
    drag("panel-regs", { "panel-regs": 80, "panel-tabs": 20 });

    fireEvent.doubleClick(grip("resize registers and tabs"));
    expect(setLayoutCalls).toEqual([{ "panel-regs": 60, "panel-tabs": 40 }]);
    expect(window.localStorage.getItem(`${KEY}lg-right`)).toBe("[60,40]");
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[30,70]");
  });

  it("turns off the library's own double-click so the two resets cannot conflict", () => {
    // The library's reset takes a panel back to its `defaultSize`, which here
    // is the PERSISTED size; the authored split is ours to restore.
    renderLayout();
    const flags = Array.from(document.querySelectorAll('[role="separator"]')).map(
      (el) => el.getAttribute("data-library-doubleclick"),
    );
    expect(flags).toEqual(["off", "off", "off"]);
  });
  it("applies a stored split to the group after it mounts", () => {
    // useLayoutPersistence reads localStorage in an effect, and the library
    // reads defaultLayout only at mount, so the stored sizes have to be put
    // on the mounted group by hand or a reload loses them.
    window.localStorage.setItem(`${KEY}lg`, "[30,70]");
    renderLayout();
    expect(setLayoutCalls).toEqual([{ "panel-left": 30, "panel-right": 70 }]);
  });

  it("leaves a group alone when the stored split is the one it mounted with", () => {
    window.localStorage.setItem(`${KEY}lg`, "[55,45]");
    window.localStorage.setItem(`${KEY}lg-left`, "[70,30]");
    window.localStorage.setItem(`${KEY}lg-right`, "[60,40]");
    renderLayout();
    expect(setLayoutCalls).toEqual([]);
  });

  it("does not push a finished drag back at the group that reported it", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 40, "panel-right": 60 });
    expect(setLayoutCalls).toEqual([]);
  });
  it("does not let the mount's own report overwrite a stored split", () => {
    // The group reports its layout as soon as it can measure itself, which
    // beats the storage read. That report is not the reader resizing
    // anything, so it must not be written.
    window.localStorage.setItem(`${KEY}md`, "[30,70]");
    window.localStorage.setItem(`${KEY}md-left`, "[60,40]");
    window.localStorage.setItem(`${KEY}md-right`, "[35,65]");
    renderLayout("md");
    expect(window.localStorage.getItem(`${KEY}md`)).toBe("[30,70]");
    expect(window.localStorage.getItem(`${KEY}md-left`)).toBe("[60,40]");
    expect(window.localStorage.getItem(`${KEY}md-right`)).toBe("[35,65]");
    // And the stored splits still reach the mounted groups, innermost first:
    // a child's effects flush before its parent's.
    expect(setLayoutCalls).toEqual([
      { "panel-editor": 60, "panel-disasm": 40 },
      { "panel-regs": 35, "panel-tabs": 65 },
      { "panel-left": 30, "panel-right": 70 },
    ]);
  });

  it("writes nothing at all for a group nobody has resized", () => {
    renderLayout();
    expect(window.localStorage.getItem(`${KEY}lg`)).toBeNull();
    expect(window.localStorage.getItem(`${KEY}lg-left`)).toBeNull();
    expect(window.localStorage.getItem(`${KEY}lg-right`)).toBeNull();
  });
});

describe("the debug column while the stack tab shows the frames", () => {
  const layout = (framesOpen: boolean, height: "short" | "regular" = "regular") => (
    <ResizableLayout
      breakpoint="lg"
      height={height}
      editor={<span>EDITOR</span>}
      disassembly={<span>DISASM</span>}
      registers={<span>REGS</span>}
      rightTabs={<span>TABS</span>}
      framesOpen={framesOpen}
    />
  );

  // A split saved before the frames existed (2.8.0 saved only these keys)
  // gave the tabs a quarter of the column; the frames open on their own.
  it("opens on its own taller split, and keeps the earlier split for the other tabs", () => {
    window.localStorage.setItem(`${KEY}lg`, "[52,48]");
    window.localStorage.setItem(`${KEY}lg-left`, "[66,34]");
    window.localStorage.setItem(`${KEY}lg-right`, "[75,25]");
    const { rerender } = render(layout(true));
    expect(panel("panel-regs").getAttribute("data-size")).toBe("41%");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("59%");
    expect(setLayoutCalls).not.toContainEqual({ "panel-regs": 75, "panel-tabs": 25 });
    expect(setLayoutCalls).toContainEqual({ "panel-left": 52, "panel-right": 48 });
    expect(setLayoutCalls).toContainEqual({ "panel-editor": 66, "panel-disasm": 34 });
    setLayoutCalls.length = 0;
    rerender(layout(false));
    expect(setLayoutCalls).toEqual([{ "panel-regs": 75, "panel-tabs": 25 }]);
    expect(window.localStorage.getItem(`${KEY}lg-right`)).toBe("[75,25]");
  });

  it("keeps a dragged height under its own key, through a reload", () => {
    window.localStorage.setItem(`${KEY}lg-right`, "[75,25]");
    render(layout(true));
    drag("panel-regs", { "panel-regs": 30, "panel-tabs": 70 });
    expect(window.localStorage.getItem(`${KEY}lg-frames`)).toBe("[30,70]");
    expect(window.localStorage.getItem(`${KEY}lg-right`)).toBe("[75,25]");
    cleanup();
    setLayoutCalls.length = 0;
    render(layout(true));
    expect(setLayoutCalls).toEqual([{ "panel-regs": 30, "panel-tabs": 70 }]);
  });

  // Three register rows mid-step: a 209px header and three 19px rows in a
  // short window, 270px. A 203px pane at 41% puts the column at 495px, so
  // the registers open on 270 / 495 of it.
  it("opens the registers tall enough for three rows, but leaves a dragged split alone", () => {
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.panel === "panel-regs" ? 203 : 0;
      },
    });
    try {
      render(layout(true, "short"));
      const opened = setLayoutCalls.find((l) => "panel-regs" in l);
      expect(opened?.["panel-regs"]).toBeCloseTo((270 / (203 / 0.41)) * 100, 1);
      // The library reports that push back; it is not the reader's drag.
      drag("panel-regs", opened!);
      expect(window.localStorage.getItem(`${KEY}lg-frames-short`)).toBeNull();
      drag("panel-regs", { "panel-regs": 30, "panel-tabs": 70 });
      expect(window.localStorage.getItem(`${KEY}lg-frames-short`)).toBe("[30,70]");
      cleanup();
      setLayoutCalls.length = 0;
      render(layout(true, "short"));
      expect(setLayoutCalls).toContainEqual({ "panel-regs": 30, "panel-tabs": 70 });
      // A double-click writes the default split back, which opens on the floor.
      cleanup();
      setLayoutCalls.length = 0;
      window.localStorage.setItem(`${KEY}lg-frames-short`, "[41,59]");
      render(layout(true, "short"));
      expect(setLayoutCalls.find((l) => "panel-regs" in l)?.["panel-regs"]).toBeCloseTo(54.5, 1);
    } finally {
      if (tall) Object.defineProperty(HTMLElement.prototype, "clientHeight", tall);
    }
  });

  // Under a finger an iPad Mini column needs 400px for three register rows,
  // 400 / 495 of the same column.
  it("opens the registers taller under a coarse pointer", () => {
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    const fine = window.matchMedia;
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.panel === "panel-regs" ? 203 : 0;
      },
    });
    window.matchMedia = ((query: string) => ({
      ...fine(query),
      matches: query === "(pointer: coarse)",
    })) as typeof window.matchMedia;
    try {
      render(layout(true));
      const opened = setLayoutCalls.find((l) => "panel-regs" in l);
      expect(opened?.["panel-regs"]).toBeCloseTo((400 / (203 / 0.41)) * 100, 1);
    } finally {
      window.matchMedia = fine;
      if (tall) Object.defineProperty(HTMLElement.prototype, "clientHeight", tall);
    }
  });

  // Leaving the frames (the bytes, or another tab) puts back the short
  // window's own 73/27 and nothing else: never the frames' split, which
  // the library would then report and the short key would keep.
  it("goes straight back to the other tabs' split when the frames close", () => {
    const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
    Object.defineProperty(HTMLElement.prototype, "clientHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.dataset.panel === "panel-regs" ? 203 : 0;
      },
    });
    try {
      const { rerender } = render(layout(true, "short"));
      setLayoutCalls.length = 0;
      rerender(layout(false, "short"));
      expect(setLayoutCalls).toEqual([{ "panel-regs": 73, "panel-tabs": 27 }]);
    } finally {
      if (tall) Object.defineProperty(HTMLElement.prototype, "clientHeight", tall);
    }
  });
});
