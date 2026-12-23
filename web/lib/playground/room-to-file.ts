/**
 * Whether a program can be kept under recent before another takes its place,
 * asked before anything changes so the student can say no. Its own module,
 * because only the full playground asks and the landing carries the rest.
 */

import { loadSavedProgram } from "@/lib/playground/auto-save";
import type { SourceFile } from "@/lib/playground/file-map";
import {
  leavesBehind,
  nameForRecents,
  readRecents,
  storeNewest,
  storeRecents,
  toEntry,
  withEntry,
  type OpenProgram,
} from "@/lib/playground/recent-programs";
import { safeGetItem, safeKeys, safeSetItem } from "@/lib/playground/safe-storage";
import { KEY_RECENT, restoreRecents } from "@/lib/playground/saved-work";

/**
 * Whether the browser takes even a write that needs no room. Where it does
 * not, nothing is stored, so no load takes anything stored away.
 */
function storesAnything(): boolean {
  const key = safeKeys()[0];
  return key === undefined ? storeRecents([]) : safeSetItem(key, safeGetItem(key) ?? "");
}

/** Whether a copy of `open` fits beside the recent programs, or in place of the older ones. Leaves the list as it was. */
export function canFile(open: OpenProgram): boolean {
  const before = safeGetItem(KEY_RECENT);
  const entry = toEntry(nameForRecents(open.body), open, true);
  const fits = storeNewest(withEntry(entry, readRecents()));
  restoreRecents(before);
  return fits || !storesAnything();
}

/** Whether the program in the address can take the saved one's place without costing the student its only copy. */
export function canReplaceSaved(next: { source: string; files?: SourceFile[] }): boolean {
  const saved = loadSavedProgram();
  return !leavesBehind(saved, next) || canFile(saved);
}
