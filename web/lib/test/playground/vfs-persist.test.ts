// The persistence contract: silent degradation without IndexedDB, a
// roundtrip through it when present, shape-checking on the way out, and the
// over-cap skip. The stub below implements exactly the IDB surface the
// module touches (open -> transaction -> objectStore -> get/put), backed by
// a plain Map, so the tests pin behavior without a fake-IDB dependency.
import { afterEach, describe, expect, it } from "vitest";
import { MAX_VFS_BYTES } from "@/lib/playground/upload-guard";
import { loadPersistedVfs, savePersistedVfs, workingSetBytes } from "@/lib/playground/vfs-persist";

const bytes = (text: string) => new TextEncoder().encode(text);

type Handler = (() => void) | null;

function installIdbStub(backing: Map<string, unknown>) {
  const makeRequest = <T,>(produce: () => T) => {
    const request: {
      result: T | undefined;
      onsuccess: Handler;
      onerror: Handler;
    } = { result: undefined, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      request.result = produce();
      request.onsuccess?.();
    });
    return request;
  };
  const store = {
    get: (key: string) => makeRequest(() => backing.get(key)),
    put: (value: unknown, key: string) => makeRequest(() => void backing.set(key, value)),
  };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction: () => {
      const tx: { oncomplete: Handler; onerror: Handler; onabort: Handler; objectStore: () => typeof store } = {
        oncomplete: null,
        onerror: null,
        onabort: null,
        objectStore: () => store,
      };
      // Complete after the put's microtask has landed.
      queueMicrotask(() => queueMicrotask(() => tx.oncomplete?.()));
      return tx;
    },
    close: () => {},
  };
  const open = () => {
    const request: { result: typeof db; onupgradeneeded: Handler; onsuccess: Handler; onerror: Handler; onblocked: Handler } = {
      result: db,
      onupgradeneeded: null,
      onsuccess: null,
      onerror: null,
      onblocked: null,
    };
    queueMicrotask(() => request.onsuccess?.());
    return request;
  };
  (globalThis as Record<string, unknown>).indexedDB = { open };
}

afterEach(() => {
  delete (globalThis as Record<string, unknown>).indexedDB;
});

describe("vfs persistence", () => {
  it("degrades to session-only when IndexedDB is absent", async () => {
    expect(await loadPersistedVfs()).toBeNull();
    await expect(savePersistedVfs({ "a.txt": bytes("1") })).resolves.toBeUndefined();
  });

  it("roundtrips the working set through the store", async () => {
    const backing = new Map<string, unknown>();
    installIdbStub(backing);
    const files = {
      "numbers.txt": bytes("1 2 3\n"),
      "every.bin": Uint8Array.from({ length: 256 }, (_, byte) => byte),
      "marked.txt": bytes("\ufeff7\n"),
      "empty.bin": new Uint8Array(),
      ["__proto__"]: bytes("a name like any other"),
    };
    await savePersistedVfs(files);
    expect(await loadPersistedVfs()).toEqual(files);
  });

  it("reads a set that holds only the texts, as 2.10.0 stored it", async () => {
    installIdbStub(new Map([["working-set", { "numbers.txt": "1 2 3\n", "caf\u00e9.txt": "\u00e9" }]]));
    expect(await loadPersistedVfs()).toEqual({ "numbers.txt": bytes("1 2 3\n"), "caf\u00e9.txt": bytes("\u00e9") });
  });

  it("stores the texts for a tab still open on an older version, and takes what that one makes of them", async () => {
    const backing = new Map<string, unknown>();
    installIdbStub(backing);
    const double = new Uint8Array([0x9a, 0x99, 0xb9, 0x3f]);
    await savePersistedVfs({ "a.bin": double, "b.bin": double, "c.bin": double });
    const texts = backing.get("working-set") as Record<string, string>;
    expect(texts).toEqual({ "a.bin": "\ufffd\ufffd\ufffd?", "b.bin": "\ufffd\ufffd\ufffd?", "c.bin": "\ufffd\ufffd\ufffd?" });
    // It stores the whole set again with one file as it was, one written over and one removed.
    backing.set("working-set", { "a.bin": texts["a.bin"], "b.bin": "new", "d.txt": "7" });
    expect(await loadPersistedVfs()).toEqual({ "a.bin": double, "b.bin": bytes("new"), "d.txt": bytes("7") });
  });

  it("rejects a persisted payload that is not a name-to-text map", async () => {
    const backing = new Map<string, unknown>();
    backing.set("working-set", ["not", "a", "map"]);
    installIdbStub(backing);
    expect(await loadPersistedVfs()).toBeNull();
  });

  it("skips an over-cap save and keeps the previous copy", async () => {
    const backing = new Map<string, unknown>();
    installIdbStub(backing);
    await savePersistedVfs({ "keep.txt": bytes("safe") });
    // One byte past the live VFS cap must not replace the stored set.
    const oversized = { "huge.bin": new Uint8Array(MAX_VFS_BYTES + 1) };
    expect(workingSetBytes(oversized)).toBeGreaterThan(MAX_VFS_BYTES);
    await savePersistedVfs(oversized);
    expect(await loadPersistedVfs()).toEqual({ "keep.txt": bytes("safe") });
  });

  it("measures the set in utf-8 bytes, names included", () => {
    expect(workingSetBytes({})).toBe(0);
    expect(workingSetBytes({ ab: bytes("cd") })).toBe(4);
    // A two-byte character counts as two.
    expect(workingSetBytes({ a: bytes("é") })).toBe(3);
    // One byte, for which the text would stand with three.
    expect(workingSetBytes({ a: new Uint8Array([0xff]) })).toBe(2);
  });
});
