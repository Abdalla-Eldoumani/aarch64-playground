// The full playground's home directory, kept in IndexedDB so files survive a
// reload or a closed tab (up to 4 MiB of files crowds localStorage quotas).
// Every failure quietly falls back to session-only: a convenience must never
// take the playground down.

import { MAX_VFS_BYTES } from "@/lib/playground/upload-guard";
import { openDb, STORE } from "@/lib/playground/vfs-db";

const KEY = "working-set";

/** UTF-8 size of the whole working set; the persistence cap is the same
 *  cap the live VFS enforces, so persistence never widens what fits. */
export function workingSetBytes(files: Record<string, string>): number {
  let total = 0;
  for (const [name, body] of Object.entries(files)) {
    total += name.length + new TextEncoder().encode(body).byteLength;
  }
  return total;
}

function isWorkingSet(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((body) => typeof body === "string")
  );
}

/** The persisted working set, or null when none exists (first visit,
 *  storage unavailable, or a payload that fails the shape check). */
export async function loadPersistedVfs(): Promise<Record<string, string> | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
      request.onsuccess = () => {
        db.close();
        resolve(isWorkingSet(request.result) ? request.result : null);
      };
      request.onerror = () => {
        db.close();
        resolve(null);
      };
    } catch {
      db.close();
      resolve(null);
    }
  });
}

/** Persist the working set, and say what became of it. An over-cap set is
 *  skipped (the previous persisted copy stays) rather than truncated:
 *  dropping some of a student's files would be worse than keeping
 *  yesterday's whole set. */
export async function savePersistedVfs(files: Record<string, string>): Promise<"stored" | "refused" | "over"> {
  if (workingSetBytes(files) > MAX_VFS_BYTES) return "over";
  const db = await openDb();
  if (!db) return "refused";
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(files, KEY);
      tx.oncomplete = () => {
        db.close();
        resolve("stored");
      };
      tx.onerror = tx.onabort = () => {
        db.close();
        resolve("refused");
      };
    } catch {
      db.close();
      resolve("refused");
    }
  });
}
