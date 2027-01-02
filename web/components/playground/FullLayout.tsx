"use client";

import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Breakpoint, PhoneShape, ScreenHeight } from "@/lib/hooks/use-breakpoint";
import { PhoneLayout, type PhoneLayoutProps } from "@/components/playground/PhoneLayout";
import {
  DEBUG_SPLIT,
  EDITOR_SPLIT,
  FRAMES_SPLIT,
  PaneSplit,
  ResizableLayout,
} from "@/components/playground/ResizableLayout";
import type { DebugPanes } from "@/components/playground/RightTabs";

export interface FullLayoutProps {
  breakpoint: Breakpoint;
  /** Set when the viewport wants the phone arrangement; it wins over the
   *  width breakpoint, since a phone on its side is tablet-wide. */
  phone: PhoneShape;
  /** The sheet, its tabs and the machine's column (DESK_MIN_WIDTH); a tablet
   *  under it has two halves. */
  isDesk: boolean;
  /** The desk's rows of tools stand beside the column (WIDE_MIN_WIDTH). */
  isWide?: boolean;
  /** A short or tall window (useScreenHeight): the splits open, and save,
   *  on their own sizes. */
  height?: ScreenHeight;
  /** The tools: a row of the desk's, over a tablet's halves, and a phone's bar. */
  tools: ReactNode;
  /** The run controls: a row of the desk's, under a tablet's halves, and a cell
   *  of the phone grid. */
  controls: ReactNode;
  /** What the run says, over the desk's registers. The controls hold it
   *  elsewhere. */
  report: ReactNode;
  editor: ReactNode;
  /** A pane of a tablet's and a view of a phone's; on the desk it is a tab. */
  disassembly: ReactNode;
  registers: ReactNode;
  /** The tab strip; the phone layout reaches the same views through `panes`,
   *  so both arrive already rendered. */
  rightTabs: ReactNode;
  /** The stack tab is showing the frames, which open a tablet's debug column
   *  on their own split. */
  framesOpen?: boolean;
  /** How high the registers would be with all their rows in sight. */
  registersHeight?: number;
  /** The terminal is in front, or a program has taken over its screen. */
  terminal?: "open" | "taken";
  panes: DebugPanes;
  consoleBlocked: boolean;
  consoleUnread?: boolean;
  runStatus: PhoneLayoutProps["runStatus"];
  paneRequest?: { pane: string; nonce: number };
  onPaneShown?: (pane: string) => void;
}

const FILL = "h-full min-h-0 flex flex-col";
/** No box of its own: what a host holds lays out as it would in the slot's
 *  parent. */
export const PASS_THROUGH = "contents";

// What a host held when it left a slot, for the slot that takes it next in the
// same commit: the focused control, and each scroll box's offset (a box
// scrolled to its end, such as a following console, stays at its end).
type Held = { focused: HTMLElement | null; scrolls: [Element, number, number, boolean][] };
const held = new WeakMap<HTMLElement, Held>();

// Whether each scroll box sat at its end after its last scroll. The resize
// that changes the arrangement reflows the old one before the move, so a box
// at its end a moment ago may have shrunk away from it by then.
const endAfterScroll = new WeakMap<Element, boolean>();
const atEnd = (box: Element) => box.scrollTop + box.clientHeight >= box.scrollHeight - 1;
const noteEnd = (event: Event) => {
  if (event.target instanceof Element) endAfterScroll.set(event.target, atEnd(event.target));
};

/**
 * Where a host node is attached in whichever arrangement is on screen. Taking
 * the node out of the page drops its focus on the body and resets its scroll
 * boxes to the top, so the slot that takes it next puts both back: React runs
 * the old slot's cleanup before the new slot's effect in one commit.
 */
export function HostSlot({ host, className = FILL }: { host: HTMLElement; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const slot = ref.current;
    if (!slot) return;
    slot.appendChild(host);
    // A scroll event does not bubble, so the host listens in the capture phase.
    host.addEventListener("scroll", noteEnd, true);
    const was = held.get(host);
    // The new arrangement's splits settle their sizes after this commit, so a
    // box put back at its end is kept there as it resizes, until the reader
    // moves it: a console following its output keeps following.
    let settle: ResizeObserver | null = null;
    if (was) {
      const ends = new Map<Element, number>();
      for (const [box, top, left, atEnd] of was.scrolls) {
        box.scrollTop = atEnd ? box.scrollHeight : top;
        box.scrollLeft = left;
        if (atEnd) ends.set(box, box.scrollTop);
      }
      if (ends.size > 0 && typeof ResizeObserver !== "undefined") {
        settle = new ResizeObserver(() => {
          for (const [box, pinned] of ends) {
            if (box.scrollTop !== pinned) continue;
            box.scrollTop = box.scrollHeight;
            ends.set(box, box.scrollTop);
          }
        });
        for (const box of ends.keys()) settle.observe(box);
      }
      if (was.focused?.isConnected && document.activeElement === document.body) {
        was.focused.focus({ preventScroll: true });
      }
    }
    return () => {
      settle?.disconnect();
      host.removeEventListener("scroll", noteEnd, true);
      const active = document.activeElement;
      const scrolls = Array.from(host.querySelectorAll("*"))
        .filter((box) => box.scrollTop > 0 || box.scrollLeft > 0)
        .map((box): [Element, number, number, boolean] => [
          box,
          box.scrollTop,
          box.scrollLeft,
          endAfterScroll.get(box) ?? atEnd(box),
        ]);
      held.set(host, {
        focused: active instanceof HTMLElement && host.contains(active) ? active : null,
        scrolls,
      });
      queueMicrotask(() => held.delete(host));
      if (host.parentNode === slot) slot.removeChild(host);
    };
  }, [host]);
  return <div ref={ref} className={className} />;
}

/** A node of its own, made once, for content that renders there and is
 *  attached by a HostSlot; null on the server. */
export function useHostNode(className = FILL): HTMLElement | null {
  const [host] = useState(() => {
    if (typeof document === "undefined") return null;
    const node = document.createElement("div");
    node.className = className;
    return node;
  });
  return host;
}

/**
 * Picks the full playground's arrangement for the screen size. The tools, the
 * run controls, the editor, the disassembly, the registers and the tabs each
 * render once into a node of their own that each arrangement attaches, so a
 * resize across a breakpoint moves them without a remount: the caret, the undo
 * history, the focused control and a terminal session survive. The phone layout
 * places its own copies of all but the editor, so crossing into it still
 * remounts them.
 */
export function FullLayout({
  breakpoint,
  phone,
  isDesk,
  isWide = true,
  height = "regular",
  tools,
  controls,
  report,
  editor,
  disassembly,
  registers,
  rightTabs,
  framesOpen = false,
  registersHeight,
  terminal,
  panes,
  consoleBlocked,
  consoleUnread = false,
  runStatus,
  paneRequest,
  onPaneShown,
}: FullLayoutProps) {
  const toolsHost = useHostNode(PASS_THROUGH);
  const controlsHost = useHostNode(PASS_THROUGH);
  const editorHost = useHostNode();
  const disasmHost = useHostNode(PASS_THROUGH);
  const regsHost = useHostNode(PASS_THROUGH);
  const tabsHost = useHostNode(PASS_THROUGH);
  const place = (host: HTMLElement | null, node: ReactNode, className?: string) =>
    host ? <HostSlot host={host} className={className} /> : node;
  const placedTools = place(toolsHost, tools, PASS_THROUGH);
  const placedControls = place(controlsHost, controls, PASS_THROUGH);
  const placed = place(editorHost, editor);
  const placedDisasm = place(disasmHost, disassembly, PASS_THROUGH);
  const placedRegs = place(regsHost, registers, PASS_THROUGH);
  const placedTabs = place(tabsHost, rightTabs, PASS_THROUGH);

  return (
    <>
      {phone ? (
        <>
          {tools}
          {/* A labeled section, not a main: the playground component is
              composed inside the landing hero, lessons, exercises, and the
              reference, all of which already sit inside their page's main. The
              /playground route supplies the one main around it. */}
          <section aria-label="AArch64 Playground" className="flex-1 min-h-0 flex flex-col">
            <PhoneLayout
              shape={phone}
              editor={placed}
              disassembly={disassembly}
              registers={registers}
              panes={panes}
              controls={controls}
              runStatus={runStatus}
              consoleBlocked={consoleBlocked}
              consoleUnread={consoleUnread}
              paneRequest={paneRequest}
              onPaneShown={onPaneShown}
            />
          </section>
        </>
      ) : isDesk ? (
        <section aria-label="AArch64 Playground" className="flex-1 min-h-0">
          <ResizableLayout
            breakpoint={breakpoint}
            height={height}
            isWide={isWide}
            rows={
              <>
                {placedTools}
                {placedControls}
              </>
            }
            program={placed}
            tabs={placedTabs}
            report={report}
            registers={placedRegs}
            registersHeight={registersHeight}
            stack={panes.stack}
            terminal={terminal}
          />
        </section>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col px-3.5 pb-[var(--safe-bottom)]">
          {placedTools}
          <section aria-label="AArch64 Playground" className="sheet flex min-h-0 flex-1 overflow-hidden">
            <div className="w-1/2 min-h-0 border-r border-line">
              <PaneSplit
                orientation="vertical"
                spec={EDITOR_SPLIT}
                storageKey={`${breakpoint}-left`}
                height={height}
                first={placed}
                second={placedDisasm}
              />
            </div>
            <div className="w-1/2 min-h-0">
              <PaneSplit
                orientation="vertical"
                spec={framesOpen ? FRAMES_SPLIT : DEBUG_SPLIT}
                storageKey={`${breakpoint}-${framesOpen ? "frames" : "right"}`}
                height={height}
                first={placedRegs}
                second={placedTabs}
              />
            </div>
          </section>
          {placedControls}
        </div>
      )}
      {editorHost && createPortal(editor, editorHost)}
      {/* Only where a slot places them: the phone layout mounts its own, and
          a pane kept mounted out of sight would speak unseen. */}
      {!phone && toolsHost && createPortal(tools, toolsHost)}
      {!phone && controlsHost && createPortal(controls, controlsHost)}
      {!phone && !isDesk && disasmHost && createPortal(disassembly, disasmHost)}
      {!phone && regsHost && createPortal(registers, regsHost)}
      {!phone && tabsHost && createPortal(rightTabs, tabsHost)}
    </>
  );
}
