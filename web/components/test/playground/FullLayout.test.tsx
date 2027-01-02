// pins which arrangement each viewport gets and, at tablet, that the two
// half-width columns are real vertical splits: same handles, same labels, and
// their own persistence keys, so a tablet reader's sizes never land on the
// laptop layout's entries. Also pins that the editor survives a change of
// arrangement: it is the same node before and after.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";

type Layout = Record<string, number>;
type Report = (layout: Layout, how: { isUserInteraction: boolean }) => void;

// Same shape as the ResizableLayout suite's mock: the real Group needs a
// ResizeObserver jsdom does not have, so the layout callback is parked on the
// group's node instead of being reached through a synthetic drag.
const dragHandlers = vi.hoisted(() => new WeakMap<Element, Report>());

// Every layout pushed through a group's imperative handle: the way a stored
// split reaches a group that is already mounted.
const setLayoutCalls = vi.hoisted(() => [] as Layout[]);

vi.mock("react-resizable-panels", async () => {
  const { useRef } = await import("react");
  return {
    useGroupRef: () =>
      useRef<{ getLayout: () => Layout; setLayout: (l: Layout) => Layout } | null>(null),
    usePanelRef: () => useRef(null),
    Group: ({
      orientation,
      defaultLayout,
      onLayoutChanged,
      groupRef,
      children,
    }: {
      orientation: string;
      defaultLayout: Layout;
      onLayoutChanged: Report;
      groupRef?: { current: { getLayout: () => Layout; setLayout: (l: Layout) => Layout } | null };
      children: ReactNode;
    }) => (
      <div
        data-group={orientation}
        data-layout={JSON.stringify(defaultLayout)}
        ref={(el) => {
          if (!el) return;
          dragHandlers.set(el, onLayoutChanged);
          if (groupRef) {
            groupRef.current = {
              getLayout: () => defaultLayout,
              setLayout: (l: Layout) => {
                setLayoutCalls.push(l);
                return l;
              },
            };
          }
        }}
      >
        {children}
      </div>
    ),
    Panel: ({
      id,
      minSize,
      defaultSize,
      children,
    }: {
      id: string;
      minSize: string;
      defaultSize: string;
      children?: ReactNode;
    }) => (
      <div data-panel={id} data-min={minSize} data-size={defaultSize}>
        {children}
      </div>
    ),
    Separator: ({
      children,
      className,
      ...rest
    }: { children?: ReactNode; className?: string } & Record<string, unknown>) => (
      <div {...rest} role="separator" tabIndex={0} className={className}>
        {children}
      </div>
    ),
  };
});

import { FullLayout } from "@/components/playground/FullLayout";
import type { Breakpoint, PhoneShape } from "@/lib/hooks/use-breakpoint";

const KEY = "aarch64-playground:layout:";

const PANES = {
  memory: <span>MEMORY</span>,
  stack: <span>STACK</span>,
  console: <span>CONSOLE</span>,
  terminal: <span>TERMINAL</span>,
  watches: <span>WATCHES</span>,
  converter: <span>CONVERTER</span>,
  memwatch: <span>MEMWATCH</span>,
  saves: <span>SAVES</span>,
  checks: <span>CHECKS</span>,
};

const RUN_STATUS = {
  programLoaded: false,
  isRunning: false,
  isHalted: false,
  blocked: false,
  exitCode: null,
  stepCount: 0,
  failed: false,
  paused: false,
  registers: [],
  sp: "0x0",
  changedRegs: new Set<number>(),
};

function layout(breakpoint: Breakpoint, phone: PhoneShape = null) {
  return (
    <FullLayout
      breakpoint={breakpoint}
      phone={phone}
      isDesk={breakpoint === "lg" || breakpoint === "xl" || breakpoint === "2xl"}
      tools={<span>TOOLS</span>}
      report={<span>REPORT</span>}
      editor={<textarea aria-label="EDITOR" defaultValue="EDITOR" />}
      disassembly={<span>DISASM</span>}
      registers={<span>REGS</span>}
      rightTabs={<span>TABS</span>}
      panes={PANES}
      controls={<span>CONTROLS</span>}
      runStatus={RUN_STATUS}
      consoleBlocked={false}
    />
  );
}

function renderLayout(breakpoint: Breakpoint, phone: PhoneShape = null) {
  return render(layout(breakpoint, phone));
}

function panel(id: string): HTMLElement {
  const el = document.querySelector(`[data-panel="${id}"]`);
  if (!el) throw new Error(`no pane ${id}`);
  return el as HTMLElement;
}

function group(paneId: string): HTMLElement {
  const el = document.querySelector(`[data-layout*="${paneId}"]`);
  if (!el) throw new Error(`no group holding ${paneId}`);
  return el as HTMLElement;
}

function drag(paneId: string, layout: Layout): void {
  const handler = dragHandlers.get(group(paneId));
  if (!handler) throw new Error(`no drag handler for ${paneId}`);
  act(() => handler(layout, { isUserInteraction: true }));
}

afterEach(() => {
  setLayoutCalls.length = 0;
  cleanup();
  window.localStorage.clear();
});

describe("FullLayout", () => {
  it("gives the tablet two vertical splits instead of two fixed halves", () => {
    renderLayout("md");
    const groups = Array.from(document.querySelectorAll("[data-group]"));
    expect(groups.map((g) => g.getAttribute("data-group"))).toEqual([
      "vertical",
      "vertical",
    ]);
    expect(
      Array.from(groups[0].children)
        .filter((c) => c.hasAttribute("data-panel"))
        .map((c) => c.getAttribute("data-panel")),
    ).toEqual(["panel-editor", "panel-disasm"]);
    expect(
      Array.from(groups[1].children)
        .filter((c) => c.hasAttribute("data-panel"))
        .map((c) => c.getAttribute("data-panel")),
    ).toEqual(["panel-regs", "panel-tabs"]);
    expect(panel("panel-editor").querySelector("textarea")?.value).toBe("EDITOR");
    expect(panel("panel-disasm").textContent).toBe("DISASM");
    expect(panel("panel-regs").textContent).toBe("REGS");
    expect(panel("panel-tabs").textContent).toBe("TABS");
  });

  it("has a handle to drag on each of the two tear lines", () => {
    renderLayout("md");
    const labels = Array.from(document.querySelectorAll('[role="separator"]')).map(
      (el) => el.getAttribute("aria-label"),
    );
    expect(labels).toEqual([
      "resize editor and disassembly",
      "resize registers and tabs",
    ]);
    for (const seam of document.querySelectorAll('[role="separator"]')) {
      const cls = seam.getAttribute("class") ?? "";
      expect(cls).toContain("h-0.5");
      expect(cls).toContain("cursor-row-resize");
      expect(cls).not.toMatch(/outline-none|ring|shadow/);
    }
  });

  it("opens the tablet columns at their default sizes", () => {
    renderLayout("md");
    expect(panel("panel-editor").getAttribute("data-size")).toBe("70%");
    expect(panel("panel-disasm").getAttribute("data-size")).toBe("30%");
    expect(panel("panel-regs").getAttribute("data-size")).toBe("60%");
    expect(panel("panel-tabs").getAttribute("data-size")).toBe("40%");
  });

  it("keeps the tablet sizes under their own two keys", () => {
    renderLayout("md");
    drag("panel-editor", { "panel-editor": 60, "panel-disasm": 40 });
    drag("panel-regs", { "panel-regs": 30, "panel-tabs": 70 });
    expect(window.localStorage.getItem(`${KEY}md-left`)).toBe("[60,40]");
    expect(window.localStorage.getItem(`${KEY}md-right`)).toBe("[30,70]");
    expect(window.localStorage.getItem(`${KEY}lg-left`)).toBeNull();
    expect(window.localStorage.getItem(`${KEY}lg-right`)).toBeNull();
  });

  it("opens the tablet's debug column on the frames' own split while they show", () => {
    window.localStorage.setItem(`${KEY}md-right`, "[75,25]");
    render(<FullLayout {...layout("md").props} framesOpen />);
    expect(panel("panel-regs").getAttribute("data-size")).toBe("41%");
    expect(setLayoutCalls).not.toContainEqual({ "panel-regs": 75, "panel-tabs": 25 });
    drag("panel-regs", { "panel-regs": 35, "panel-tabs": 65 });
    expect(window.localStorage.getItem(`${KEY}md-frames`)).toBe("[35,65]");
    expect(window.localStorage.getItem(`${KEY}md-right`)).toBe("[75,25]");
  });

  it("reopens the tablet on the sizes a previous visit stored", () => {
    window.localStorage.setItem(`${KEY}md-left`, "[85,15]");
    window.localStorage.setItem(`${KEY}md-right`, "[20,80]");
    renderLayout("md");
    // The Panels open on the default split; the stored one is pushed
    // through each group's handle once the storage read has run.
    expect(panel("panel-editor").getAttribute("data-size")).toBe("70%");
    expect(panel("panel-regs").getAttribute("data-size")).toBe("60%");
    // Exactly one push per group: a second would be the reconcile loop.
    expect(setLayoutCalls).toHaveLength(2);
    expect(setLayoutCalls).toEqual(
      expect.arrayContaining([
        { "panel-editor": 85, "panel-disasm": 15 },
        { "panel-regs": 20, "panel-tabs": 80 },
      ]),
    );
  });

  it("hands laptop widths the four-pane resizable layout instead", () => {
    renderLayout("lg");
    expect(document.querySelector('[data-panel="panel-left"]')).toBeTruthy();
    expect(document.querySelectorAll('[role="separator"]').length).toBe(3);
  });

  it("hands a phone the phone layout, with no split at all", () => {
    renderLayout("sm", "portrait");
    expect(document.querySelectorAll("[data-group]").length).toBe(0);
    expect(document.querySelectorAll('[role="separator"]').length).toBe(0);
  });

  it("gives a phone on its side the phone layout even at tablet width", () => {
    // 844x390 used to get the tablet split: an editor five lines tall and no
    // register rows at all.
    renderLayout("md", "landscape");
    expect(document.querySelectorAll("[data-group]").length).toBe(0);
    expect(document.querySelector('[role="tablist"][aria-label="playground view"]')).toBeTruthy();
  });

  it("keeps the same editor node through a change of arrangement", () => {
    const { rerender } = renderLayout("md");
    const before = document.querySelector('textarea[aria-label="EDITOR"]');
    rerender(layout("lg"));
    rerender(layout("sm", "portrait"));
    rerender(layout("md", "landscape"));
    expect(document.querySelector('textarea[aria-label="EDITOR"]')).toBe(before);
  });

  // A 1440px window zoomed to 150% is 960 CSS px wide: it crosses from the
  // laptop layout to the tablet one, and a reader focused in the debug column
  // must not land on the page.
  it("keeps the register and tab nodes, and the focus in them, from laptop to tablet", () => {
    const withButtons = (breakpoint: Breakpoint) => (
      <FullLayout
        {...layout(breakpoint).props}
        registers={<button type="button">REGS</button>}
        rightTabs={<button type="button">TABS</button>}
      />
    );
    const { rerender } = render(withButtons("lg"));
    const button = (name: string) =>
      Array.from(document.querySelectorAll("button")).find((b) => b.textContent === name);
    const regs = button("REGS");
    const tabs = button("TABS");
    act(() => tabs?.focus());
    rerender(withButtons("md"));
    expect(button("REGS")).toBe(regs);
    expect(button("TABS")).toBe(tabs);
    expect(document.activeElement).toBe(tabs);
  });

  // The editor's node already survives (the case above it), but taking it
  // out of one arrangement and into the next drops the focus on the page.
  it("keeps the focus in the editor through a change of arrangement", () => {
    const { rerender } = renderLayout("lg");
    const editor = document.querySelector('textarea[aria-label="EDITOR"]') as HTMLTextAreaElement;
    act(() => editor.focus());
    rerender(layout("md"));
    expect(document.querySelector('textarea[aria-label="EDITOR"]')).toBe(editor);
    expect(document.activeElement).toBe(editor);
  });

  // The phone layout places its own copies of the panes, so none of the wider
  // layouts' stays mounted out of sight there: a hidden frames view or call
  // card would count its lines as said while nobody saw them.
  it("keeps no wider layout's pane mounted in the phone layout", () => {
    const mounted = new Set<string>();
    function Probe({ name }: { name: string }) {
      useEffect(() => {
        mounted.add(name);
        return () => {
          mounted.delete(name);
        };
      }, [name]);
      return <span>{name}</span>;
    }
    const probed = (breakpoint: Breakpoint, phone: PhoneShape = null) => (
      <FullLayout
        {...layout(breakpoint, phone).props}
        disassembly={<Probe name="DISASM" />}
        registers={<Probe name="REGS" />}
        rightTabs={<Probe name="TABS" />}
      />
    );
    const { rerender } = render(probed("lg"));
    // The disassembly is one of the tabs there.
    expect([...mounted].sort()).toEqual(["REGS", "TABS"]);
    // The phone opens on its code view, which shows none of the three.
    rerender(probed("sm", "portrait"));
    expect([...mounted]).toEqual([]);
    rerender(probed("md"));
    expect([...mounted].sort()).toEqual(["DISASM", "REGS", "TABS"]);
  });

  // The new layout's splits settle their sizes after the move, so a box that
  // was at its end (a console following its output) is kept at its end as it
  // resizes, until the reader scrolls it. jsdom has no layout: the box is
  // 200 px of content whose height the test sets, and the stub observer
  // reports when the test says the box resized.
  it("keeps a moved box at its end while the new layout resizes it", () => {
    const reports: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(report: () => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const withBox = (breakpoint: Breakpoint) => (
        <FullLayout {...layout(breakpoint).props} rightTabs={<div aria-label="BOX">output</div>} />
      );
      const { rerender } = render(withBox("lg"));
      const box = document.querySelector('[aria-label="BOX"]') as HTMLElement;
      const at = { top: 100, height: 100 };
      Object.defineProperties(box, {
        clientHeight: { configurable: true, get: () => at.height },
        scrollHeight: { configurable: true, get: () => 200 },
        scrollTop: { configurable: true, get: () => at.top, set: (v: number) => (at.top = Math.min(v, 200 - at.height)) },
      });
      rerender(withBox("md"));
      at.height = 40;
      act(() => reports.forEach((report) => report()));
      expect(box.scrollTop).toBe(160);
      // The reader scrolls up; a later resize leaves the box where they put it.
      at.top = 50;
      at.height = 60;
      act(() => reports.forEach((report) => report()));
      expect(box.scrollTop).toBe(50);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The resize that changes the arrangement reflows the old one first, so by
  // the time the box moves it may have shrunk away from its end; where its
  // last scroll left it is what counts.
  it("keeps a box at its end when the resize shrank it before the move", () => {
    const reports: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(report: () => void) {
          reports.push(report);
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const withBox = (breakpoint: Breakpoint) => (
        <FullLayout {...layout(breakpoint).props} rightTabs={<div aria-label="BOX">output</div>} />
      );
      const { rerender } = render(withBox("lg"));
      const box = document.querySelector('[aria-label="BOX"]') as HTMLElement;
      const at = { top: 100, height: 100 };
      Object.defineProperties(box, {
        clientHeight: { configurable: true, get: () => at.height },
        scrollHeight: { configurable: true, get: () => 200 },
        scrollTop: { configurable: true, get: () => at.top, set: (v: number) => (at.top = Math.min(v, 200 - at.height)) },
      });
      fireEvent.scroll(box);
      at.height = 40;
      rerender(withBox("md"));
      act(() => reports.forEach((report) => report()));
      expect(box.scrollTop).toBe(160);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
