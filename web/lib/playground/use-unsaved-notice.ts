"use client";

import { useCallback, useEffect, useRef } from "react";
import { isEmbedAddress, loadSavedProgram } from "@/lib/playground/auto-save";
import type { SourceFile } from "@/lib/playground/file-map";
import { readRecents, type OpenProgram } from "@/lib/playground/recent-programs";
import { storesAnything } from "@/lib/playground/room-to-file";
import { isWithin } from "@/lib/playground/saved-work";

/** Just after the half second in which useAutoSave has saved what fits. */
const AFTER_SAVE_MS = 550;

/** Whether a reload loses `open`: it is neither saved nor under recent, nor one of `sites`, which the site can open again. */
const isNowhere = (open: OpenProgram, sites: OpenProgram[]): boolean =>
  ![loadSavedProgram(), ...sites, ...readRecents()].some((program) => isWithin(open, program));

/**
 * Calls `tell(true)` when the program on screen comes to be stored nowhere,
 * however it got there (typed, loaded, undone), and `tell(false)` once it is
 * stored again. What tells is the store itself, not how the text came about.
 */
export function useUnsavedNotice(
  source: string,
  files: SourceFile[],
  /** New at every assemble, which stores the program where there is room by now. */
  assembled: unknown,
  openProgram: () => OpenProgram,
  tell: (isLost: boolean) => void,
): void {
  const wasLostRef = useRef(false);
  // The site's own programs this page has shown. An undo brings one back as mere text.
  const sitesRef = useRef<OpenProgram[]>([]);
  const ask = useCallback(() => {
    // Behind another window it waits until the page is in front again, since a notice goes by itself.
    if (document.hidden || isEmbedAddress()) return;
    const open = openProgram();
    if (open.site) sitesRef.current = [open, ...sitesRef.current.filter((site) => !isWithin(site, open))];
    // Where the browser stores nothing at all, there is no room to miss.
    const isLost = isNowhere(open, sitesRef.current) && storesAnything();
    if (isLost !== wasLostRef.current) tell(isLost);
    wasLostRef.current = isLost;
  }, [openProgram, tell]);
  useEffect(() => {
    const timer = setTimeout(ask, AFTER_SAVE_MS);
    return () => clearTimeout(timer);
  }, [source, files, assembled, ask]);
  useEffect(() => {
    document.addEventListener("visibilitychange", ask);
    return () => document.removeEventListener("visibilitychange", ask);
  }, [ask]);
}
