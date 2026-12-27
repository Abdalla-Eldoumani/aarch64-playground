// The full playground's home directory, kept in IndexedDB so files survive a
// reload or a closed tab (up to 4 MiB of files crowds localStorage quotas).
// Every failure quietly falls back to session-only: a convenience must never
// take the playground down.

import { MAX_VFS_BYTES } from "@/lib/playground/upload-guard";
import { openDb, STORE } from "@/lib/playground/vfs-db";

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

function isWorkingSet(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((body) => typeof body === "string")
  );
}

/** Hands over the set in `store`, or null when there is none or it fails the shape check. */
function readSet(store: IDBObjectStore, got: (files: Record<string, Uint8Array> | null) => void): void {
  const kept = store.get(BYTES_KEY);
  // Asked last, so it is answered last.
  const texts = store.get(KEY);
  texts.onsuccess = () => got(isWorkingSet(texts.result) ? asBytes(texts.result, kept.result) : null);
}

/** The persisted working set, or null when none exists (first visit,
 *  storage unavailable, or a payload that fails the shape check). */
export async function loadPersistedVfs(): Promise<Record<string, Uint8Array> | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise((resolve) => {
    let files: Record<string, Uint8Array> | null = null;
    const done = () => {
      db.close();
      resolve(files);
    };
    try {
      const tx = db.transaction(STORE, "readonly");
      readSet(tx.objectStore(STORE), (read) => (files = read));
      tx.oncomplete = tx.onerror = tx.onabort = done;
    } catch {
      done();
    }
  });
}

/** Persist what this tab changed in the working set since it was `known`, as
 *  this tab last read or stored it, and say what became of it: the files
 *  another tab has put there stay. An over-cap set is skipped (the previous
 *  persisted copy stays) rather than truncated: dropping some of a student's
 *  files would be worse than keeping yesterday's whole set. */
export async function savePersistedVfs(
  files: Record<string, Uint8Array>,
  known: Record<string, Uint8Array> = {},
): Promise<"stored" | "refused" | "over"> {
  const db = await openDb();
  if (!db) return "refused";
  return new Promise((resolve) => {
    let outcome: "stored" | "over" = "stored";
    const done = (said: "stored" | "refused" | "over") => {
      db.close();
      resolve(said);
    };
    try {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      readSet(store, (there) => {
        const isChanged = ([name]: [string, Uint8Array]) => files[name] !== known[name];
        const next = Object.fromEntries([
          ...Object.entries(there ?? {}).filter((file) => !isChanged(file)),
          ...Object.entries(files).filter(isChanged),
        ]);
        if (workingSetBytes(next) > MAX_VFS_BYTES) {
          outcome = "over";
          return;
        }
        store.put(Object.fromEntries(Object.entries(next).map(([name, body]) => [name, decode(body)])), KEY);
        store.put(next, BYTES_KEY);
      });
      tx.oncomplete = () => done(outcome);
      tx.onerror = tx.onabort = () => done("refused");
    } catch {
      done("refused");
    }
  });
}
