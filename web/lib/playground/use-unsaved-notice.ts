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
 * Calls `tell` when the program on screen comes to be stored nowhere, however
 * it got there (typed, loaded, undone), and again only once it was stored in
 * between. What tells is the store itself, not how the text came about.
 */
export function useUnsavedNotice(
  source: string,
  files: SourceFile[],
  openProgram: () => OpenProgram,
  tell: () => void,
): void {
  /** The program last found to be nowhere, while that has not changed. */
  const lostRef = useRef<OpenProgram | null>(null);
  // The site's own programs this page has shown. An undo brings one back as mere text.
  const sitesRef = useRef<OpenProgram[]>([]);
  const ask = useCallback(() => {
    // Behind another window it waits until the page is in front again, since a notice goes by itself.
    if (document.hidden || isEmbedAddress()) return;
    const open = openProgram();
    if (open.site) sitesRef.current = [open, ...sitesRef.current.filter((site) => !isWithin(site, open))];
    // Where the browser stores nothing at all, there is no room to miss.
    const isLost = isNowhere(open, sitesRef.current) && storesAnything();
    if (isLost && !lostRef.current) tell();
    lostRef.current = isLost ? open : null;
  }, [openProgram, tell]);
  useEffect(() => {
    // An assemble may have listed it since.
    if (lostRef.current && !isNowhere(lostRef.current, sitesRef.current)) lostRef.current = null;
    const timer = setTimeout(ask, AFTER_SAVE_MS);
    return () => clearTimeout(timer);
  }, [source, files, ask]);
  useEffect(() => {
    document.addEventListener("visibilitychange", ask);
    return () => document.removeEventListener("visibilitychange", ask);
  }, [ask]);
}
