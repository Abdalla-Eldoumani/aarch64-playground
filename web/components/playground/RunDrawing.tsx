"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent, type Ref, type RefObject } from "react";
import type { DrawnProgram } from "@/lib/playground/page-run";
import type { DrawnRun } from "@/lib/run-drawing/positions";

/** What both pictures of the run are painted from. */
export interface Picture {
  lib: DrawnProgram | null;
  drawn: DrawnRun | null;
  /** The steps that are done. */
  done: number;
  isMoving: boolean;
  /** The register whose marks stay while the others step back. */
  register?: number | null;
}

/** Paints after each render, and when something changes that a painter reads off
 *  the page: the paper, forced colours, the pen's face, the screen's resolution. */
function usePainted(paint: () => void): () => void {
  const latest = useRef(paint);
  useLayoutEffect(() => {
    latest.current = paint;
    paint();
  });
  const again = useCallback(() => latest.current(), []);
  useEffect(() => {
    const root = document.documentElement;
    const paper = new MutationObserver(again);
    paper.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    const forced = window.matchMedia?.("(forced-colors: active)");
    forced?.addEventListener("change", again);
    window.addEventListener("resize", again);
    const face = getComputedStyle(root).getPropertyValue("--font-pen").trim();
    if (face) void document.fonts?.load(`13px ${face}`).then(again, () => {});
    return () => {
      paper.disconnect();
      forced?.removeEventListener("change", again);
      window.removeEventListener("resize", again);
    };
  }, [again]);
  return again;
}

interface GripProps {
  ref?: Ref<HTMLDivElement>;
  className: string;
  onPress?: () => void;
  onMove: (x: number) => void;
}

/** Tells of a press, and of a drag that began with one, by how far across it they are. */
export function Grip({ ref, className, onPress, onMove }: GripProps) {
  const tell = (event: PointerEvent<HTMLElement>) =>
    onMove(event.clientX - event.currentTarget.getBoundingClientRect().left);
  return (
    <div
      ref={ref}
      className={className}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // The editor keeps the focus, and no text is selected.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        onPress?.();
        tell(event);
      }}
      onPointerMove={(event) => {
        if (event.buttons & 1 && event.currentTarget.hasPointerCapture(event.pointerId)) tell(event);
      }}
    />
  );
}

/** The timeline's strip, as wide as the drawing under it. */
export function Timeline({ lib, drawn, done, isMoving, width }: Picture & { width: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  usePainted(() => {
    if (canvas.current) lib?.paintTimeline(canvas.current, drawn, width, { done, isMoving });
  });
  return <canvas ref={canvas} aria-hidden="true" className="listing-strip" style={{ width }} />;
}

interface RunDrawingProps extends Picture {
  width: number;
  /** How much of the program is in sight. */
  height: number;
  /** The whole height of a plain text, whose scroller the drawing is in; 0 beside Monaco. */
  page: number;
  /** How far the program is scrolled down, and the way to hear that it moved. */
  topRef: RefObject<number | null>;
  scrolledRef: RefObject<() => void>;
}

/** The run drawn beside its program. Not painted again for a key that leaves it as it was. */
export const RunDrawing = memo(function RunDrawing({ lib, drawn, done, isMoving, register, width, height, page, topRef, scrolledRef }: RunDrawingProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // In a scroller the picture goes with the code by itself. It is as tall as three
  // sights of it, and painted further down once one of its ends comes near.
  const tall = page ? Math.min(page, 3 * height) : height;
  const from = useRef(0);
  const follow = useCallback(() => {
    const top = topRef.current ?? 0;
    const isInside = top >= from.current && top + height <= from.current + tall;
    if (page && isInside) return false;
    from.current = page ? Math.max(0, Math.min(top - height, page - tall)) : top;
    return true;
  }, [topRef, page, height, tall]);
  const again = usePainted(() => {
    follow();
    const element = canvas.current;
    if (!element) return;
    element.style.top = page ? `${from.current}px` : "";
    lib?.paintDrawing(element, drawn, { width, height: tall, top: from.current }, { done, isMoving, register });
  });
  // Not a passive one: where the sheet gets lower, the editor scrolls in an effect of the same commit.
  useLayoutEffect(() => {
    scrolledRef.current = () => {
      if (follow()) again();
    };
    return () => {
      scrolledRef.current = () => {};
    };
  }, [scrolledRef, follow, again]);
  return <canvas ref={canvas} aria-hidden="true" style={{ width, height: tall }} />;
});
