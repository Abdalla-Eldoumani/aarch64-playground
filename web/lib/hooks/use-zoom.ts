"use client";

import { useCallback, useEffect, type RefObject } from "react";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";

const MIN = 0.6;
const MAX = 1.8;
const STEP = 0.1;

function parseScale(raw: string | null): number {
  const scale = parseFloat(raw ?? "");
  return scale >= MIN && scale <= MAX ? scale : 1;
}

/**
 * Per-panel zoom. Returns a scale (1 = default), setter, and the CSS
 * style object to spread onto the panel so children pick up
 * `--font-scale` for size inheritance. Persisted in localStorage under
 * the supplied key so each panel remembers its own zoom. With `panel`,
 * Ctrl and the wheel over it zoom it.
 */
export function useZoom(storageKey: string, panel?: RefObject<HTMLElement | null>) {
  const [scale, store] = useStoredSetting(`aarch64-playground:zoom:${storageKey}`, parseScale, false);

  const save = useCallback(
    (next: number) => store(String(Math.min(MAX, Math.max(MIN, Math.round(next * 100) / 100)))),
    [store],
  );

  const zoomIn = useCallback(() => save(scale + STEP), [save, scale]);
  const zoomOut = useCallback(() => save(scale - STEP), [save, scale]);
  const reset = useCallback(() => save(1), [save]);

  // Not React's onWheel: that one is passive, so preventDefault did nothing
  // and the browser zoomed the whole page along with the panel.
  useEffect(() => {
    const el = panel?.current;
    if (!el) return;
    const turn = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      if (event.deltaY < 0) zoomIn();
      else zoomOut();
    };
    el.addEventListener("wheel", turn, { passive: false });
    return () => el.removeEventListener("wheel", turn);
  }, [panel, zoomIn, zoomOut]);

  return {
    scale,
    style: { ["--font-scale" as string]: String(scale) } as React.CSSProperties,
    zoomIn,
    zoomOut,
    reset,
    setScale: save,
  };
}
