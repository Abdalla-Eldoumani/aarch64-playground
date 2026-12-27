// The full playground's home directory, kept in IndexedDB so files survive a
// reload or a closed tab (up to 4 MiB of files crowds localStorage quotas).
// Every failure quietly falls back to session-only: a convenience must never
// take the playground down.

import { MAX_VFS_BYTES } from "@/lib/playground/upload-guard";

const DB_NAME = "aarch64-playground";
const DB_VERSION = 1;
const STORE = "vfs";
/** The files as text, which is all that 2.10.0 and before wrote. A tab still
 *  open on one of those takes no set with anything else in it, and would then
 *  store its own files over the student's. */
const KEY = "working-set";
/** The same files' bytes, which text loses where they are not UTF-8. */
const BYTES_KEY = "working-set-bytes";

/** Size of the whole working set; the persistence cap is the same cap the
 *  live VFS enforces, so persistence never widens what fits. */
export function workingSetBytes(files: Record<string, Uint8Array>): number {
  let total = 0;
  for (const [name, body] of Object.entries(files)) total += name.length + body.byteLength;
  return total;
}

const decode = (data: Uint8Array) => new TextDecoder().decode(data);

/** Each file as its bytes: the ones in `kept` where they still stand for the
 *  text, which an older tab may have written since. */
function asBytes(texts: Record<string, string>, kept: unknown): Record<string, Uint8Array> {
  const enc = new TextEncoder();
  return Object.fromEntries(
    Object.entries(texts).map(([name, text]) => {
      const bytes = (kept as Record<string, unknown> | undefined)?.[name];
      return [name, bytes instanceof Uint8Array && decode(bytes) === text ? bytes : enc.encode(text)];
    }),
  );
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
      resolve(null);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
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
export async function loadPersistedVfs(): Promise<Record<string, Uint8Array> | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const store = db.transaction(STORE, "readonly").objectStore(STORE);
      const kept = store.get(BYTES_KEY);
      // Asked last, so it is answered last.
      const request = store.get(KEY);
      request.onsuccess = () => {
        db.close();
        resolve(isWorkingSet(request.result) ? asBytes(request.result, kept.result) : null);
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

/** Persist the working set. An over-cap set is skipped (the previous
 *  persisted copy stays) rather than truncated: silently dropping some of
 *  a student's files would be worse than keeping yesterday's whole set. */
export async function savePersistedVfs(files: Record<string, Uint8Array>): Promise<void> {
  if (workingSetBytes(files) > MAX_VFS_BYTES) return;
  const db = await openDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      store.put(Object.fromEntries(Object.entries(files).map(([name, body]) => [name, decode(body)])), KEY);
      store.put(files, BYTES_KEY);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}
