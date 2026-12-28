/**
 * Whether a program can be kept under recent before another takes its place,
 * asked before anything changes so the student can say no. Its own module,
 * because only the full playground asks and the landing carries the rest.
 */

import { loadSavedProgram } from "@/lib/playground/auto-save";
import {
  fileBefore,
  leavesBehind,
  nameForRecents,
  storeRecents,
  toEntry,
  type NextProgram,
  type OpenProgram,
  type WithTheirs,
} from "@/lib/playground/recent-programs";
import { safeGetItem, safeKeys, safeSetItem } from "@/lib/playground/safe-storage";

/**
 * Whether the browser takes even a write that needs no room. Where it does
 * not, nothing is stored, so no load takes anything stored away.
 */
export function storesAnything(): boolean {
  const key = safeKeys()[0];
  return key === undefined ? storeRecents([]) : safeSetItem(key, safeGetItem(key) ?? "");
}

/** Whether `next` can take the place of `open` without costing the student its only copy. */
export function canReplace(open: OpenProgram, next: NextProgram, withTheirs?: WithTheirs): boolean {
  if (open.site || !leavesBehind(open, next)) return true;
  const entry = toEntry(nameForRecents(open.body), { ...open, kept: true });
  return fileBefore(next, entry, withTheirs, true) || !storesAnything();
}

/** The same for the program in the address and the saved one. */
export const canReplaceSaved = (next: NextProgram): boolean => canReplace(loadSavedProgram(), next);
