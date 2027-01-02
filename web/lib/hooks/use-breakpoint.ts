"use client";

import { useSyncExternalStore } from "react";

/**
 * Named Tailwind breakpoints. `xs` covers everything below `sm` (640px).
 * Call sites compare names instead of repeating pixel thresholds.
 */
export type Breakpoint = "xs" | "sm" | "md" | "lg" | "xl" | "2xl";

function classify(width: number): Breakpoint {
  if (width >= 1536) return "2xl";
  if (width >= 1280) return "xl";
  if (width >= 1024) return "lg";
  if (width >= 768) return "md";
  if (width >= 640) return "sm";
  return "xs";
}

// The window as its last `resize` left it, null while nobody listens. WebKit can
// call the observers before it sends the event: a render among them that asked the
// window itself would move the page under them, which it reports as a ResizeObserver loop.
let size: { width: number; height: number } | null = null;
const look = () => ({ width: window.innerWidth, height: window.innerHeight });
const seen = () => size ?? look();
const listeners = new Set<() => void>();

function onResize(): void {
  size = look();
  for (const tell of listeners) tell();
}

function subscribeResize(onChange: () => void): () => void {
  if (listeners.size === 0) {
    size = look();
    window.addEventListener("resize", onResize);
  }
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
    if (listeners.size > 0) return;
    size = null;
    window.removeEventListener("resize", onResize);
  };
}

/**
 * The current breakpoint, tracking window resizes. The server and a hydrating
 * render see `lg`, so server HTML stays stable; a component that mounts after
 * hydration reads the real width on its first render. Both callers mount that
 * way, and reading the width one effect late made every phone and tablet mount
 * the laptop layout, lay it out, and throw it away a frame later.
 */
export function useBreakpoint(): Breakpoint {
  return useSyncExternalStore(
    subscribeResize,
    () => classify(seen().width),
    (): Breakpoint => "lg",
  );
}

/** How a phone is held, or null when the screen is big enough for the
 *  tablet split and up. */
export type PhoneShape = "portrait" | "landscape" | null;

/**
 * Below 500px of height a phone is on its side: wide enough for the tablet
 * split but too short for it, which left an editor five lines tall and no
 * register rows at all. So the phone arrangement is chosen by height as well
 * as width.
 */
export function phoneShape(width: number, height: number): PhoneShape {
  if (width >= 768 && height >= 500) return null;
  return width > height ? "landscape" : "portrait";
}

/** The phone arrangement for the current viewport, tracking resizes and
 *  rotation. Null on the server and in a hydrating render, like
 *  useBreakpoint's `lg`. */
export function usePhoneShape(): PhoneShape {
  return useSyncExternalStore(
    subscribeResize,
    () => phoneShape(seen().width, seen().height),
    (): PhoneShape => null,
  );
}

/** From here up the playground is a desk: the sheet, its tabs under it, and the
 *  machine at the right. Below it a tablet has two halves. */
export const DESK_MIN_WIDTH = 861;
/** From here up the machine's column is wider and stands beside the two rows of
 *  tools, which run the whole width below it. */
export const WIDE_MIN_WIDTH = 1181;

/** Whether the window is this wide, tracking resizes; true on the server and in
 *  a hydrating render, like useBreakpoint's `lg`. */
export function useMinWidth(width: number): boolean {
  return useSyncExternalStore(
    subscribeResize,
    () => seen().width >= width,
    () => true,
  );
}

/** From here up the next instruction says what each of its fields holds. In a
 *  lower window the registers need the room. */
export const FIELD_WORDS_MIN_HEIGHT = 761;

/** Whether the window is this tall, as `useMinWidth` has it for the width. */
export function useMinHeight(height: number): boolean {
  return useSyncExternalStore(
    subscribeResize,
    () => seen().height >= height,
    () => true,
  );
}

/** A laptop window this short (browser bars take 100 to 130px of a 768 to 900px
 *  screen) has lower rows and tabs, so that the program keeps its lines. */
export const SHORT_SCREEN_MAX_HEIGHT = 780;
/** From this height the register list ends well above its pane's floor, so
 *  the panes below it get the larger share. */
export const TALL_SCREEN_MIN_HEIGHT = 1200;

export type ScreenHeight = "short" | "regular" | "tall";

export function screenHeight(height: number): ScreenHeight {
  if (height <= SHORT_SCREEN_MAX_HEIGHT) return "short";
  return height >= TALL_SCREEN_MIN_HEIGHT ? "tall" : "regular";
}

/** The window's height class, tracking resizes; "regular" on the server and
 *  in a hydrating render. */
export function useScreenHeight(): ScreenHeight {
  return useSyncExternalStore(
    subscribeResize,
    () => screenHeight(seen().height),
    (): ScreenHeight => "regular",
  );
}
