"use client";

import { useEffect } from "react";

/**
 * Runs `callback` when the reader leaves: for another page of the site, which
 * unmounts the component, or by a reload or a closed tab, which unmounts
 * nothing and is heard only as "pagehide". A phone can end a page it has put
 * in the background with no event at all, so going there counts as leaving.
 * It can run more than once.
 */
export function useOnLeave(callback: () => void): void {
  useEffect(() => {
    window.addEventListener("pagehide", callback);
    document.addEventListener("visibilitychange", callback);
    return () => {
      window.removeEventListener("pagehide", callback);
      document.removeEventListener("visibilitychange", callback);
      callback();
    };
  }, [callback]);
}
