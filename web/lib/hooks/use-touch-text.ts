"use client";

import { useSyncExternalStore } from "react";

/**
 * Touch screens get the plain text field at every size: Monaco's caret jumps
 * lines when a soft keyboard shrinks the view, and its iPad keyboard button
 * sits on the code. Pointer type never changes on rotation, so the editor, its
 * caret, and its undo history survive a turn of the phone. A mouse gets it
 * only in a window too narrow for Monaco's gutter and code together. The
 * listing's rows in globals.css ask the same question.
 */
function wantsTouchText(): boolean {
  return window.matchMedia("(pointer: coarse)").matches || window.innerWidth < 480;
}

// A desktop window dragged narrow or wide gets the editor that fits it.
function onResize(ask: () => void): () => void {
  window.addEventListener("resize", ask);
  return () => window.removeEventListener("resize", ask);
}

/** Whether the program's text is a plain field here, and not Monaco. The server says it is not. */
export const useTouchText = (): boolean => useSyncExternalStore(onResize, wantsTouchText, () => false);
