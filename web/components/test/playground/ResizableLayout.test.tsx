// Covers what the laptop layout owns, with the panel library mocked away.
// Keyboard resizing belongs to the library, so it is tested against the real
// one in ResizableLayout.keyboard.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { CSSProperties, ReactNode } from "react";

type Layout = Record<string, number>;
type Report = (layout: Layout, how: { isUserInteraction: boolean }) => void;
type GroupHandle = { getLayout: () => Layout; setLayout: (l: Layout) => Layout };

type PanelHandle = { resize: (to: number | string) => void };

// The real Group hands onLayoutChanged to a drag gesture behind a
// ResizeObserver jsdom does not have. The mock parks the callback on the
// group's own DOM node, so a test can fire it exactly as a finished drag
// would without a synthetic pointer.
const dragHandlers = vi.hoisted(() => new WeakMap<Element, Report>());
// Every layout pushed through a group's imperative handle: the only way a
// stored or reset split can move a group that is already mounted.
const setLayoutCalls = vi.hoisted(() => [] as Layout[]);
// And every size a second pane was asked to open on.
const opened = vi.hoisted(() => [] as [string, number | string][]);
// What each mocked group currently believes its layout to be. The real
// library moves first and reports afterwards, so the tests have to model that
// or the component's own reconcile effect reads a stale layout.
const groupLayouts = vi.hoisted(() => new WeakMap<Element, { layout: Layout }>());

vi.mock("react-resizable-panels", async () => {
  const { useImperativeHandle, useLayoutEffect, useRef } = await import("react");
  return {
    useGroupRef: () => useRef<GroupHandle | null>(null),
    usePanelRef: () => useRef<PanelHandle | null>(null),
    Group: ({
      orientation,
      defaultLayout = {},
      onLayoutChanged,
      groupRef,
      children,
    }: {
      orientation: string;
      defaultLayout?: Layout;
      onLayoutChanged: Report;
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
        onLayoutChanged(defaultLayout, { isUserInteraction: false });
      });
      return (
        <div
          data-group={orientation}
          data-layout={JSON.stringify(defaultLayout)}
          ref={(el) => {
            if (!el) return;
            dragHandlers.set(el, onLayoutChanged);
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
      panelRef,
      style,
      children,
    }: {
      id: string;
      minSize: number | string;
      defaultSize?: number | string;
      elementRef?: { current: HTMLDivElement | null };
      panelRef?: { current: PanelHandle | null };
      style?: CSSProperties;
      children?: ReactNode;
    }) => {
      useImperativeHandle(panelRef, () => ({ resize: (to) => void opened.push([id, to]) }), [id]);
      return (
        <div ref={elementRef} data-panel={id} data-min={minSize} data-max={style?.maxHeight} data-size={defaultSize}>
          {children}
        </div>
      );
    },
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

import {
  DEBUG_SPLIT,
  FRAMES_SPLIT,
  PaneSplit,
  ResizableLayout,
  type ResizableLayoutProps,
} from "@/components/playground/ResizableLayout";
import type { Breakpoint, ScreenHeight } from "@/lib/hooks/use-breakpoint";

const KEY = "aarch64-playground:layout:";

const desk = (breakpoint: Breakpoint, more?: Partial<ResizableLayoutProps>) => (
  <ResizableLayout
    breakpoint={breakpoint}
    isWide
    rows={<span>ROWS</span>}
    program={<span>PROGRAM</span>}
    tabs={<span>TABS</span>}
    report={<span>REPORT</span>}
    registers={<span>REGS</span>}
    stack={<span>STACK</span>}
    {...more}
  />
);

const renderLayout = (breakpoint: Breakpoint = "lg", more?: Partial<ResizableLayoutProps>) => render(desk(breakpoint, more));

function panel(id: string): HTMLElement {
  const el = document.querySelector(`[data-panel="${id}"]`);
  if (!el) throw new Error(`no pane ${id}`);
  return el as HTMLElement;
}

/** The group that owns a given pane id, found by the pane. */
function group(paneId: string): HTMLElement {
  const el = panel(paneId).closest("[data-group]");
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
  act(() => handler(layout, { isUserInteraction: true }));
}

afterEach(() => {
  cleanup();
  setLayoutCalls.length = 0;
  opened.length = 0;
  window.localStorage.clear();
});

/** A tablet's debug column, as FullLayout splits it. */
const tablet = (framesOpen: boolean, height: ScreenHeight = "regular") => (
  <PaneSplit
    orientation="vertical"
    spec={framesOpen ? FRAMES_SPLIT : DEBUG_SPLIT}
    storageKey={`lg-${framesOpen ? "frames" : "right"}`}
    height={height}
    first={<span>REGS</span>}
    second={<span>TABS</span>}
  />
);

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
    ).toEqual(["panel-editor", "panel-tabs"]);
    expect(
      Array.from(right.children)
        .filter((c) => c.hasAttribute("data-panel"))
        .map((c) => c.getAttribute("data-panel")),
    ).toEqual(["panel-regs", "panel-stack"]);
  });

  it("gives every group a handle to drag", () => {
    renderLayout();
    expect(document.querySelectorAll("[data-separator]").length).toBe(3);
  });

  it("puts each child in its own pane", () => {
    renderLayout();
    expect(panel("panel-editor").textContent).toBe("PROGRAM");
    expect(panel("panel-tabs").textContent).toBe("TABS");
    expect(panel("panel-regs").textContent).toBe("REGS");
    expect(panel("panel-stack").textContent).toBe("STACK");
    // The two rows of tools stand over the sheet, and the report over the registers.
    expect(panel("panel-left").textContent).toBe("ROWSPROGRAMTABS");
    expect(panel("panel-right").textContent).toBe("REPORTREGSSTACK");
  });

  it("puts the rows of tools over both columns where there is no room beside the machine's", () => {
    const { container } = renderLayout("lg", { isWide: false });
    expect(container.textContent).toBe("ROWSPROGRAMTABSREPORTREGSSTACK");
    expect(panel("panel-left").textContent).toBe("PROGRAMTABS");
    expect(opened).toContainEqual(["panel-right", 308]);
  });

  it("opens on the authored defaults when nothing is stored", () => {
    renderLayout();
    // The sheet and the registers take what the other pane leaves.
    for (const id of ["panel-left", "panel-editor", "panel-regs"]) expect(panel(id).getAttribute("data-size")).toBeNull();
    expect(panel("panel-right").getAttribute("data-size")).toBe("342");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("206");
    expect(panel("panel-stack").getAttribute("data-size")).toBe("40%");
    expect(setLayoutCalls).toEqual([]);
  });

  it("lets the tabs get no higher than they open on, until someone drags them", () => {
    renderLayout();
    expect(panel("panel-tabs").getAttribute("data-max")).toBe("206");
    drag("panel-tabs", { "panel-editor": 60, "panel-tabs": 40 });
    expect(panel("panel-tabs").getAttribute("data-max")).toBeNull();
  });

  it("gives the terminal more of the height than the other tabs", () => {
    const { rerender } = renderLayout();
    opened.length = 0;
    rerender(desk("lg", { terminal: "open" }));
    expect(opened).toContainEqual(["panel-tabs", "40%"]);
    rerender(desk("lg"));
    expect(opened).toContainEqual(["panel-tabs", 206]);
  });

  it("gives the tabs most of the height while a program has the terminal's screen", () => {
    const { rerender } = renderLayout();
    drag("panel-tabs", { "panel-editor": 75, "panel-tabs": 25 });
    opened.length = 0;
    rerender(desk("lg", { terminal: "taken" }));
    expect(opened).toContainEqual(["panel-tabs", "60%"]);
    drag("panel-tabs", { "panel-editor": 30, "panel-tabs": 70 });
    setLayoutCalls.length = 0;
    rerender(desk("lg"));
    expect(setLayoutCalls).toEqual([{ "panel-editor": 75, "panel-tabs": 25 }]);
    expect(window.localStorage.getItem(`${KEY}lg-screen`)).toBe("[30,70]");
  });

  describe("with a column 600 px high", () => {
    const tall = Object.getOwnPropertyDescriptor(Element.prototype, "clientHeight")!;
    beforeEach(() => Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 600 }));
    afterEach(() => Object.defineProperty(Element.prototype, "clientHeight", tall));

    /** The stack's height as it was last asked for, of the 598 px that the tear line leaves. */
    const stackHeight = () => Math.round(((setLayoutCalls.findLast((to) => "panel-stack" in to)?.["panel-stack"] ?? 0) / 100) * 598);
    const nextFrame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));

    it("opens the stack on what the registers leave, less the tear line, and follows them", async () => {
      const { rerender } = renderLayout("lg", { registersHeight: 338 });
      // Not in React's own call: inside an observer's, the panes would move there.
      expect(setLayoutCalls).toHaveLength(0);
      await nextFrame();
      expect(stackHeight()).toBe(260);
      rerender(desk("lg", { registersHeight: 298 }));
      await nextFrame();
      expect(stackHeight()).toBe(300);
      rerender(desk("lg", { registersHeight: 298 }));
      await nextFrame();
      expect(setLayoutCalls).toHaveLength(2);
    });

    it("leaves the stack enough for one frame under the longest list of registers", async () => {
      const { rerender } = renderLayout("lg", { registersHeight: 900 });
      await nextFrame();
      expect(stackHeight()).toBe(176);
      rerender(desk("lg", { registersHeight: 900, height: "short" }));
      await nextFrame();
      expect(stackHeight()).toBe(150);
    });

    it("leaves a split that someone dragged where it is", async () => {
      const { rerender } = renderLayout("lg", { registersHeight: 338 });
      await nextFrame();
      drag("panel-stack", { "panel-regs": 30, "panel-stack": 70 });
      setLayoutCalls.length = 0;
      rerender(desk("lg", { registersHeight: 298 }));
      await nextFrame();
      expect(setLayoutCalls).toHaveLength(0);
    });
  });

  // Plain numbers are pixels to the panel library, so each floor holds on
  // any screen height.
  it("keeps a pane from being dragged shut, in pixels", () => {
    renderLayout();
    expect(panel("panel-left").getAttribute("data-min")).toBe("400");
    expect(panel("panel-right").getAttribute("data-min")).toBe("280");
    expect(panel("panel-editor").getAttribute("data-min")).toBe("160");
    expect(panel("panel-tabs").getAttribute("data-min")).toBe("120");
    expect(panel("panel-regs").getAttribute("data-min")).toBe("160");
    expect(panel("panel-stack").getAttribute("data-min")).toBe("140");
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
      expect(panel("panel-tabs").getAttribute("data-min")).toBe("240");
      expect(panel("panel-regs").getAttribute("data-min")).toBe("160");
      expect(panel("panel-editor").getAttribute("data-min")).toBe("160");
      expect(panel("panel-left").getAttribute("data-min")).toBe("400");
    } finally {
      window.matchMedia = fine;
    }
  });

  it("opens a short window on its own splits, saved under their own keys", () => {
    window.localStorage.setItem(`${KEY}lg-left`, "[60,40]");
    renderLayout("lg", { height: "short" });
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("172");
    // The tall window's saved split is not the short window's.
    expect(setLayoutCalls).toHaveLength(0);
    drag("panel-editor", { "panel-editor": 80, "panel-tabs": 20 });
    expect(window.localStorage.getItem(`${KEY}lg-left-short`)).toBe("[80,20]");
    expect(window.localStorage.getItem(`${KEY}lg-left`)).toBe("[60,40]");
  });

  it("gives a tall window's tabs the larger share", () => {
    render(tablet(false, "tall"));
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
    // size, because a Panel re-registers when it changes and a
    // re-registration mid-drag restarts the drag under the pointer.
    expect(panel("panel-right").getAttribute("data-size")).toBe("342");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("206");
    expect(panel("panel-stack").getAttribute("data-size")).toBe("40%");
    expect(opened).toEqual([]);
    expect(setLayoutCalls).toHaveLength(3);
    expect(setLayoutCalls).toEqual(
      expect.arrayContaining([
        { "panel-left": 30, "panel-right": 70 },
        { "panel-editor": 80, "panel-tabs": 20 },
        { "panel-regs": 25, "panel-stack": 75 },
      ]),
    );
  });

  it("names each group's layout by panel id", () => {
    render(tablet(false));
    expect(JSON.parse(group("panel-regs").getAttribute("data-layout") ?? "{}")).toEqual({
      "panel-regs": 60,
      "panel-tabs": 40,
    });
  });

  it("writes a finished drag back under the group's own key", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 40, "panel-right": 60 });
    drag("panel-editor", { "panel-editor": 65, "panel-tabs": 35 });
    drag("panel-regs", { "panel-regs": 50, "panel-stack": 50 });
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
    drag("panel-regs", { "panel-regs": 35, "panel-stack": 65 });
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
      "resize program and tabs",
      "resize editor and debug column",
      "resize registers and stack",
    ]);
  });

  it("inks every seam under the pointer and in a drag", () => {
    renderLayout();
    const seams = Array.from(document.querySelectorAll('[role="separator"]'));
    expect(seams.length).toBe(3);
    for (const seam of seams) {
      const cls = seam.getAttribute("class") ?? "";
      for (const state of [/hover:(?:bg|border)-/, /data-\[separator=active\]:(?:bg|border)-ink/]) {
        expect(cls).toMatch(state);
      }
      // The focus mark is the stylesheet's outline, drawn inside, since a sheet
      // and the window's edge cut what lies outside.
      expect(cls).toContain("focus-visible:-outline-offset-2");
      expect(cls).not.toMatch(/outline-none|ring|shadow/);
    }
  });

  it("sizes and points each seam along its own axis", () => {
    renderLayout();
    const outer = grip("resize editor and debug column").getAttribute("class") ?? "";
    expect(outer).toContain("w-2.5");
    expect(outer).toContain("cursor-col-resize");
    const inner = grip("resize registers and stack").getAttribute("class") ?? "";
    expect(inner).toContain("h-0.5");
    expect(inner).toContain("cursor-row-resize");
  });

  it("puts a group back to its authored split on a double-click", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 30, "panel-right": 70 });
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[30,70]");

    opened.length = 0;
    fireEvent.doubleClick(grip("resize editor and debug column"));
    expect(opened).toEqual([["panel-right", 342]]);
    expect(window.localStorage.getItem(`${KEY}lg`)).toBe("[55,45]");
  });

  it("resets only the group whose seam was double-clicked", () => {
    renderLayout();
    drag("panel-left", { "panel-left": 30, "panel-right": 70 });
    drag("panel-regs", { "panel-regs": 80, "panel-stack": 20 });

    opened.length = 0;
    fireEvent.doubleClick(grip("resize registers and stack"));
    expect(opened).toEqual([["panel-stack", "40%"]]);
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
    // Those are what 2.11.0 opened on, and 2.10.0 stored them unasked.
    expect(opened).toContainEqual(["panel-right", 342]);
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
      { "panel-editor": 60, "panel-tabs": 40 },
      { "panel-regs": 35, "panel-stack": 65 },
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
  const layout = tablet;

  // A split saved before the frames existed (2.8.0 saved only these keys)
  // gave the tabs a quarter of the column; the frames open on their own.
  it("opens on its own taller split, and keeps the earlier split for the other tabs", () => {
    window.localStorage.setItem(`${KEY}lg-right`, "[75,25]");
    const { rerender } = render(layout(true));
    expect(panel("panel-regs").getAttribute("data-size")).toBe("41%");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("59%");
    expect(setLayoutCalls).not.toContainEqual({ "panel-regs": 75, "panel-tabs": 25 });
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
      const pushed = setLayoutCalls.find((l) => "panel-regs" in l);
      expect(pushed?.["panel-regs"]).toBeCloseTo((270 / (203 / 0.41)) * 100, 1);
      // The library reports that push back; it is not the reader's drag.
      act(() => dragHandlers.get(group("panel-regs"))!(pushed!, { isUserInteraction: false }));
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
      const pushed = setLayoutCalls.find((l) => "panel-regs" in l);
      expect(pushed?.["panel-regs"]).toBeCloseTo((400 / (203 / 0.41)) * 100, 1);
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
