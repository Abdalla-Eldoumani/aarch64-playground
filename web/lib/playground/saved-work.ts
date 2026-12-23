/**
 * Storing the student's own work when the browser has run out of room. Kept
 * small and free of the workspace code, because the error pages and the
 * practice pages load it too.
 */

import { safeGetItem, safeRemoveItem, safeSetItem } from "@/lib/playground/safe-storage";

export const KEY_CURRENT = "aarch64-playground:auto-save:current";
export const KEY_RECENT = "aarch64-playground:auto-save:recent";

/** Load the last-saved editor buffer, or `null` if there is none. */
export function loadAutoSavedBuffer(): string | null {
  return safeGetItem(KEY_CURRENT);
}

/** Which recent program goes first when the store is full: the oldest, kept ones last. The newest of each kind stays. */
export function firstToGo(list: { kept?: boolean }[]): number {
  for (const kept of [false, true]) {
    const places = list.flatMap((e, i) => (Boolean(e?.kept) === kept ? [i] : []));
    if (places.length > 1) return places[places.length - 1];
  }
  return -1;
}

/** Puts the stored list back as it was read. */
export function restoreRecents(raw: string | null): void {
  if (raw === null) safeRemoveItem(KEY_RECENT);
  else safeSetItem(KEY_RECENT, raw);
}

/**
 * A write of the student's own work, such as the open program. When the store
 * is full the oldest recent programs make room for it, and come back if that
 * was not enough.
 */
export function storeWork(write: () => boolean): boolean {
  if (write()) return true;
  const before = safeGetItem(KEY_RECENT);
  let left: unknown = null;
  try {
    left = JSON.parse(before ?? "[]");
  } catch {
    // malformed, so there is nothing to choose from
  }
  if (!Array.isArray(left)) return false;
  for (let out = firstToGo(left); out >= 0; out = firstToGo(left)) {
    left.splice(out, 1);
    safeSetItem(KEY_RECENT, JSON.stringify(left));
    if (write()) return true;
  }
  restoreRecents(before);
  return false;
}
