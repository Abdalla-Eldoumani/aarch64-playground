"use client";

import { useRef, type PointerEvent, type RefObject } from "react";

/** Where a text stands: how far it is scrolled, how much of it is in sight, and all of it. */
export function showScrolled(bar: HTMLElement | null, at: number, seen: number, all: number) {
  if (!bar) return;
  const rest = all - seen;
  // The one across takes its height from the editor, which may be telling of its
  // size this moment: a browser logs an error where that changes meanwhile.
  requestAnimationFrame(() => void (bar.hidden = rest < 1));
  bar.style.setProperty("--at", String(Math.min(1, at / Math.max(1, rest))));
  bar.style.setProperty("--seen", String(seen / Math.max(1, all)));
}

interface ScrollBarProps {
  barRef: RefObject<HTMLDivElement | null>;
  isAcross?: boolean;
  /** Told how far it is pulled, from 0 to 1. */
  onPull: (at: number) => void;
}

/**
 * A scrollbar beside Monaco's text, in place of its own, which lie over the code
 * and cut the ruling. It is the mouse's alone: the wheel and the keys scroll the
 * text itself.
 */
export function ScrollBar({ barRef, isAcross = false, onPull }: ScrollBarProps) {
  /** Where on the thumb the press was. */
  const held = useRef(0);
  const measure = ({ currentTarget, clientX, clientY }: PointerEvent<HTMLElement>) => {
    const [bar, thumb] = [currentTarget, currentTarget.firstElementChild!].map((element) => element.getBoundingClientRect());
    return isAcross
      ? { at: clientX - bar.left, long: bar.width, from: thumb.left - bar.left, thumb: thumb.width }
      : { at: clientY - bar.top, long: bar.height, from: thumb.top - bar.top, thumb: thumb.height };
  };
  const pull = (event: PointerEvent<HTMLElement>) => {
    const { at, long, thumb } = measure(event);
    onPull(Math.max(0, Math.min(1, (at - held.current) / Math.max(1, long - thumb))));
  };
  return (
    <div
      ref={barRef}
      hidden
      aria-hidden="true"
      className="listing-scrollbar"
      data-across={isAcross || undefined}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // The editor keeps the focus.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        const { at, from, thumb } = measure(event);
        held.current = at >= from && at <= from + thumb ? at - from : thumb / 2;
        pull(event);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) pull(event);
      }}
    >
      <span />
    </div>
  );
}
