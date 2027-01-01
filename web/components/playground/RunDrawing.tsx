"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, type PointerEvent, type RefObject } from "react";
import type { DrawnProgram } from "@/lib/playground/page-run";
import type { DrawnRun } from "@/lib/run-drawing/positions";

/** What both pictures of the run are painted from. */
export interface Picture {
  lib: DrawnProgram | null;
  drawn: DrawnRun | null;
  /** The steps that are done. */
  done: number;
  isMoving: boolean;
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

/** A press and a drag, each told by how far across the element it is. */
export function acrossOf(onMove: (x: number) => void) {
  const tell = (event: PointerEvent<HTMLElement>) =>
    onMove(event.clientX - event.currentTarget.getBoundingClientRect().left);
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0) return;
      // The editor keeps the focus, and no text is selected.
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      tell(event);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (event.buttons & 1) tell(event);
    },
  };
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
  height: number;
  /** How far the program is scrolled down, and the way to hear that it moved. */
  topRef: RefObject<number>;
  scrolledRef: RefObject<() => void>;
  wheelRef: RefObject<((event: WheelEvent) => void) | null>;
  onGoTo: (step: number) => void;
}

/** The run drawn beside its program. */
export function RunDrawing({ lib, drawn, done, isMoving, width, height, topRef, scrolledRef, wheelRef, onGoTo }: RunDrawingProps) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const again = usePainted(() => {
    if (canvas.current) lib?.paintDrawing(canvas.current, drawn, { width, height, top: topRef.current }, { done, isMoving });
  });
  useEffect(() => {
    scrolledRef.current = again;
  }, [scrolledRef, again]);
  // The editor is under the glass, not around it, so it is handed the wheel. Not
  // by React, whose own wheel listeners cannot hold the page still.
  const glass = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = glass.current;
    const onWheel = (event: WheelEvent) => wheelRef.current?.(event);
    element?.addEventListener("wheel", onWheel, { passive: false });
    return () => element?.removeEventListener("wheel", onWheel);
  }, [wheelRef]);
  const goTo = (x: number) => {
    if (lib && drawn) onGoTo(lib.doneAt(drawn, lib.placeOf(drawn, width, lib.newest(drawn, done)), x));
  };
  return (
    <>
      <canvas ref={canvas} aria-hidden="true" style={{ width, height }} />
      <div ref={glass} className="listing-glass" {...acrossOf(goTo)} />
    </>
  );
}
