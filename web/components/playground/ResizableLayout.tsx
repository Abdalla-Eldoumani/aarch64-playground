"use client";

import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  Group,
  Panel,
  Separator,
  useGroupRef,
  usePanelRef,
  type Layout,
} from "react-resizable-panels";
import type { Breakpoint, ScreenHeight } from "@/lib/hooks/use-breakpoint";
import { useLayoutPersistence } from "@/lib/hooks/use-layout-persistence";

export interface ResizableLayoutProps {
  breakpoint: Breakpoint;
  /** A short or tall window (useScreenHeight) opens on its own splits and
   *  saves its own. */
  height?: ScreenHeight;
  /** The rows of tools stand beside the machine's column (WIDE_MIN_WIDTH) and
   *  not over it. */
  isWide: boolean;
  /** The two rows of tools. */
  rows: ReactNode;
  program: ReactNode;
  tabs: ReactNode;
  /** What the last run said, over the registers. */
  report: ReactNode;
  registers: ReactNode;
  /** How high the registers would be with all their rows in sight. */
  registersHeight?: number;
  stack: ReactNode;
  /** The terminal in front gets more height than the other tabs, and the most
   *  while a program has taken over its screen, under a size of its own. */
  terminal?: "open" | "taken";
}

/** What one draggable pair is: its panes, its opening split (percent, with
 *  its own for a short or tall window), its floors in pixels, and the name a
 *  screen reader reads off the grip between them. */
export interface SplitSpec {
  ids: [string, string];
  defaults: [number, number];
  byHeight?: Partial<Record<ScreenHeight, [number, number]>>;
  minSizes: [number, number];
  /** Floors under a coarse pointer, where tabs and rows are 44px targets. */
  coarseMinSizes?: [number, number];
  /** The first pane's height on opening, at least, in pixels, per window
   *  height; a drag may still take it down to its floor. */
  openFloor?: Partial<Record<ScreenHeight, number>>;
  /** That opening height under a coarse pointer, whatever the window. */
  coarseOpenFloor?: number;
  label: string;
}

// The desk's three splits open on the sizes ResizableLayout gives them. Their
// `defaults` are the percentages 2.11.0 opened the same keys on, which 2.10.0
// stored unasked: nobody chose them, so they are read as no choice at all.
// The floors are pixels, so a pane keeps a usable size on any screen: a
// percentage floor let the disassembly shrink to two rows on a short laptop
// and grow a wasted band on a tall one.
export const MAIN_SPLIT: SplitSpec = {
  ids: ["panel-left", "panel-right"],
  defaults: [55, 45],
  minSizes: [400, 280],
  label: "resize editor and debug column",
};

export const TABS_SPLIT: SplitSpec = {
  ids: ["panel-editor", "panel-tabs"],
  defaults: [70, 30],
  byHeight: { short: [76, 24] },
  minSizes: [160, 120],
  // The row of tabs is 44px under a finger, and the console's input another.
  coarseMinSizes: [160, 240],
  label: "resize program and tabs",
};

export const STACK_SPLIT: SplitSpec = {
  ids: ["panel-regs", "panel-stack"],
  defaults: [60, 40],
  byHeight: { short: [73, 27], tall: [44, 56] },
  minSizes: [160, 140],
  label: "resize registers and stack",
};

// The two halves of a tablet.
// A short window gives the editor more of its column: at 1366x657 the
// authored 70% left it 15 lines, and 76% keeps 18 or more.
export const EDITOR_SPLIT: SplitSpec = {
  ids: ["panel-editor", "panel-disasm"],
  defaults: [70, 30],
  byHeight: { short: [76, 24] },
  minSizes: [160, 80],
  label: "resize editor and disassembly",
};

// The registers take the larger share: after one step they must show the
// write without scrolling at laptop heights, and the tabs below stay tall
// enough for a readable memory dump and console. With 12px labels in the
// decode strip, 56% held 14 x registers at 1440x900, under the 16 the panel
// aims for. In a short window the decode strip and replay bar that a run
// adds left 62% about six rows mid-run at 1366x657, so the registers take
// nearly three quarters there. On a 1440px-tall screen the list ended
// halfway down its pane, so a tall window gives the tabs the more.
// Under a coarse pointer the tabs wrap to two rows of 44px and the console's
// rows are touch targets, so 40% left a landscape iPad two console lines;
// 300px keeps six.
export const DEBUG_SPLIT: SplitSpec = {
  ids: ["panel-regs", "panel-tabs"],
  defaults: [60, 40],
  byHeight: { short: [73, 27], tall: [44, 56] },
  minSizes: [160, 140],
  coarseMinSizes: [160, 300],
  label: "resize registers and tabs",
};

// While the stack tab shows the frames, the tabs take the larger share, so
// a 48-byte frame of three locals shows whole: drawn in full at 1440x900,
// a line a box in a short window (FramesView). The registers still open on
// three rows: mid-step their header is 209px in a short window (the decode
// strip's short form) and 227px otherwise, plus three 19px rows. Under a
// coarse pointer (an iPad Mini) the decode strip's two-line gloss, the
// replay bar and a three-row header leave three rows only from 400px.
// Saved under a key of its own, so a split saved before the frames existed
// never hides them.
export const FRAMES_SPLIT: SplitSpec = {
  ...DEBUG_SPLIT,
  defaults: [41, 59],
  byHeight: { tall: [44, 56] },
  openFloor: { short: 270, regular: 288 },
  coarseOpenFloor: 400,
};

// Between two sheets the grip is the desk itself, with a line down it under the
// pointer. Inside a sheet it is the tear line. The library's data-separator
// states cover what :hover cannot: a pointer that has left the grip mid-drag is
// still dragging. z-10, so that a finger's wider target lies over the panes.
const GAP_CLASS =
  "relative z-10 w-2.5 cursor-col-resize bg-clip-content px-1 transition-colors min-[1181px]:w-3.5 min-[1181px]:px-1.5 " +
  "hover:bg-edge data-[separator=active]:bg-ink focus-visible:-outline-offset-2";
const TEAR_CLASS =
  "relative z-10 h-0.5 cursor-row-resize border-t-2 border-dashed border-tear bg-paper transition-colors " +
  "hover:border-ink data-[separator=active]:border-ink data-[separator=active]:[&+div>div]:!max-h-none " +
  "focus-visible:-outline-offset-2";
const TEAR_HEIGHT = 2;

// On a touch screen a grip takes a finger across 44px: a transparent ::before
// reaches past each edge, and the group's resizeTargetMinimumSize widens the
// library's own hit test to match.
const TOUCH_HIT_X =
  "[@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:inset-y-0 [@media(pointer:coarse)]:before:-inset-x-[17px]";
const TOUCH_HIT_Y =
  "[@media(pointer:coarse)]:before:absolute [@media(pointer:coarse)]:before:inset-x-0 [@media(pointer:coarse)]:before:-inset-y-[21px]";
const HIT_SIZE = { coarse: 44, fine: 10 };

const COARSE_POINTER = "(pointer: coarse)";

function subscribePointer(onChange: () => void): () => void {
  const query = window.matchMedia(COARSE_POINTER);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Whether the main pointer is a finger; false on the server. */
function useCoarsePointer(): boolean {
  return useSyncExternalStore(
    subscribePointer,
    () => window.matchMedia(COARSE_POINTER).matches,
    () => false,
  );
}

function toArray(layout: Layout | undefined, ids: string[], fallback: number[]): number[] {
  if (!layout) return fallback;
  return ids.map((id, i) => layout[id] ?? fallback[i] ?? 0);
}

function toLayout(sizes: number[], ids: string[]): Layout {
  const out: Layout = {};
  ids.forEach((id, i) => {
    out[id] = sizes[i] ?? 0;
  });
  return out;
}

export interface PaneSplitProps {
  orientation: "horizontal" | "vertical";
  spec: SplitSpec;
  /** localStorage scope: one entry per breakpoint per group. */
  storageKey: string;
  /** What the second pane opens on, in pixels, which it keeps as the window is
   *  resized, or in percent. Without it the spec's `defaults` open the split. */
  opens?: number | `${number}%`;
  /** How high the first pane is with nothing of it out of sight. The second then
   *  has the rest of the split, at least what it opens on, until someone moves the grip. */
  firstNeeds?: number;
  /** Each pane is a sheet of its own, whose shadow falls outside it. */
  isSheets?: boolean;
  /** A short or tall window keeps a split of its own, opening on the spec's
   *  split for that height. */
  height?: ScreenHeight;
  first: ReactNode;
  second: ReactNode;
}

/**
 * Two panes and the grip between them. Every split in the playground uses this,
 * so the grip's look, keyboard resize, and double-click reset live in one place.
 */
export function PaneSplit({
  orientation,
  spec,
  storageKey,
  opens,
  firstNeeds,
  isSheets = false,
  height = "regular",
  first,
  second,
}: PaneSplitProps) {
  const { ids, label } = spec;
  const coarse = useCoarsePointer();
  const minSizes = (coarse && spec.coarseMinSizes) || spec.minSizes;
  const defaults = spec.byHeight?.[height] ?? spec.defaults;
  const scope = height === "regular" ? storageKey : `${storageKey}-${height}`;
  const [sizes, save, , ready] = useLayoutPersistence(scope, defaults);
  const groupRef = useGroupRef();
  const secondRef = usePanelRef();
  const horizontal = orientation === "horizontal";
  const isUnchosen = sizes.every((v, i) => v === defaults[i]);
  const isFitted = firstNeeds !== undefined;
  const keepsPixels = !isFitted && typeof opens === "number" && (horizontal || !ready || isUnchosen);
  // A window that changes its size lays the panes out by their old shares first. A pane that is
  // higher for that moment pulls a box in it off its end, and a console stops following.
  const most = keepsPixels && !horizontal ? { maxHeight: Math.max(opens, minSizes[1]) } : undefined;
  // The opening split, frozen at mount. A Panel re-registers with the group
  // whenever its `defaultSize` prop changes, and re-registering mid-drag
  // restarts the drag from the pointer's current position: fed the live
  // sizes, every grip moved one pointer event per drag and no further.
  const [opening] = useState({ sizes, opens });

  // The library's own double-click resets a panel to its `defaultSize`, which
  // may be the persisted size. Ours writes the authored split through, and the
  // effect below moves the panes to it.
  const reset = useCallback(() => save(defaults), [defaults, save]);

  // The saved split loads in an effect, after the group has read its default
  // layout at mount, so it is applied here once `ready`. The drift check stops
  // a loop: a drag saves new sizes, which run this effect again. Where nobody
  // has chosen a size the second pane takes what it opens on, or the first pane
  // grows to its opening floor, worked out from its current pixels and share.
  const firstPane = useRef<HTMLDivElement>(null);
  const floor = (coarse && spec.coarseOpenFloor) || spec.openFloor?.[height];
  useEffect(() => {
    if (!ready) return;
    const handle = groupRef.current;
    if (!handle) return;
    if (isUnchosen && opens !== undefined) {
      if (!isFitted) secondRef.current?.resize(opens);
      return;
    }
    const current = handle.getLayout();
    let target = sizes;
    const shown = firstPane.current?.clientHeight ?? 0;
    const share = current[ids[0]] ?? 0;
    if (isUnchosen && floor && shown > 0 && share > 0) {
      const wanted = Math.min(100, (floor / shown) * share);
      if (wanted > sizes[0]) target = [wanted, 100 - wanted];
    }
    const drifted = ids.some(
      (id, i) => Math.abs((current[id] ?? 0) - (target[i] ?? 0)) > 0.01,
    );
    if (drifted) handle.setLayout(toLayout(target, ids));
  }, [floor, groupRef, ids, isFitted, isUnchosen, opens, ready, secondRef, sizes]);

  // After every render and every new height of the split, in an animation frame:
  // that comes before the paint, and never inside an observer's call, where panes
  // that move are what WebKit reports as a ResizeObserver loop.
  const fit = useEffectEvent(() => {
    const handle = groupRef.current;
    const split = firstPane.current?.parentElement;
    if (!ready || !isUnchosen || firstNeeds === undefined || !handle || !split) return;
    const room = split.clientHeight - TEAR_HEIGHT;
    if (room <= 0 || split.querySelector('[data-separator="active"]')) return;
    const least = typeof opens === "number" ? opens : minSizes[1];
    const second = Math.min(Math.max(least, room - firstNeeds), room - minSizes[0]);
    const share = (second / room) * 100;
    if (Math.abs((handle.getLayout()[ids[1]] ?? 0) - share) > 0.01) handle.setLayout(toLayout([100 - share, share], ids));
  });
  useLayoutEffect(() => {
    if (!isFitted) return;
    const frame = requestAnimationFrame(() => fit());
    return () => cancelAnimationFrame(frame);
  });
  useEffect(() => {
    const split = firstPane.current?.parentElement;
    if (!isFitted || !split || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit());
    });
    observer.observe(split);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [isFitted]);

  const overflow = isSheets ? "visible" : undefined;
  const share = (at: 0 | 1) => `${opening.sizes[at] ?? defaults[at]}%`;

  return (
    <Group
      orientation={orientation}
      groupRef={groupRef}
      defaultLayout={opening.opens === undefined ? toLayout(opening.sizes, ids) : undefined}
      // What a student did, and never what a window's resize or an opening did.
      onLayoutChanged={(layout, { isUserInteraction }) => {
        if (isUserInteraction) save(toArray(layout, ids, sizes));
      }}
      resizeTargetMinimumSize={HIT_SIZE}
      style={{ height: "100%", overflow }}
    >
      <Panel
        id={ids[0]}
        elementRef={firstPane}
        minSize={minSizes[0]}
        defaultSize={opening.opens === undefined ? share(0) : undefined}
        style={{ overflow }}
      >
        {first}
      </Panel>
      <Separator
        aria-label={label}
        className={horizontal ? `${GAP_CLASS} ${TOUCH_HIT_X}` : `${TEAR_CLASS} ${TOUCH_HIT_Y}`}
        disableDoubleClick
        onDoubleClick={reset}
      />
      <Panel
        id={ids[1]}
        panelRef={secondRef}
        minSize={minSizes[1]}
        defaultSize={opening.opens ?? share(1)}
        groupResizeBehavior={keepsPixels ? "preserve-pixel-size" : undefined}
        style={{ overflow, ...most }}
      >
        {second}
      </Panel>
    </Group>
  );
}

/**
 * The playground from DESK_MIN_WIDTH up: the sheet with its tabs under the tear
 * line, and the machine's column at the right. Each grip saves its position per
 * breakpoint, and per short or tall window, so resizing at laptop width leaves a
 * big screen's split alone.
 */
export function ResizableLayout({
  breakpoint,
  height = "regular",
  isWide,
  rows,
  program,
  tabs,
  report,
  registers,
  registersHeight,
  stack,
  terminal,
}: ResizableLayoutProps) {
  const isShort = height === "short";
  return (
    <div className="flex h-full min-h-0 flex-col px-2.5 pb-[var(--safe-bottom)] min-[1181px]:px-3.5">
      {!isWide && rows}
      <div className="min-h-0 flex-1">
        <PaneSplit
          orientation="horizontal"
          spec={MAIN_SPLIT}
          storageKey={breakpoint}
          opens={isWide ? 342 : 308}
          isSheets
          height={height}
          first={
            <div className="flex h-full min-h-0 flex-col">
              {isWide && rows}
              <div className="sheet min-h-0 flex-1 overflow-hidden">
                <PaneSplit
                  orientation="vertical"
                  spec={TABS_SPLIT}
                  storageKey={`${breakpoint}-${terminal === "taken" ? "screen" : "left"}`}
                  // The terminal opens on the share of the height it had in a
                  // column of its own, which shows a build and two runs whole.
                  opens={terminal === "taken" ? "60%" : terminal === "open" ? "40%" : height === "short" ? 172 : 206}
                  height={height}
                  first={program}
                  second={tabs}
                />
              </div>
            </div>
          }
          second={
            <div className="sheet flex h-full min-h-0 flex-col overflow-hidden">
              {report}
              <div className="min-h-0 flex-1">
                <PaneSplit
                  orientation="vertical"
                  spec={STACK_SPLIT}
                  storageKey={`${breakpoint}-right`}
                  // The registers show all their rows while the stack keeps enough to read one frame.
                  opens={registersHeight === undefined ? (isShort ? "30%" : "40%") : isShort ? 150 : 176}
                  firstNeeds={registersHeight}
                  height={height}
                  first={registers}
                  second={
                    <div role="group" aria-label="stack" className="h-full overflow-auto">
                      {stack}
                    </div>
                  }
                />
              </div>
            </div>
          }
        />
      </div>
    </div>
  );
}
