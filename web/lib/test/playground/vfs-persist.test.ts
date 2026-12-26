// The persistence contract: silent degradation without IndexedDB, a
// roundtrip through it when present, shape-checking on the way out, and the
// over-cap skip.
import { afterEach, describe, expect, it } from "vitest";
import { MAX_VFS_BYTES } from "@/lib/playground/upload-guard";
import { loadPersistedVfs, savePersistedVfs, workingSetBytes } from "@/lib/playground/vfs-persist";
import { installIdbStub, removeIdbStub } from "@/lib/test/playground/helpers/idb-stub";

afterEach(removeIdbStub);

describe("vfs persistence", () => {
  it("degrades to session-only when IndexedDB is absent", async () => {
    expect(await loadPersistedVfs()).toBeNull();
    await expect(savePersistedVfs({ "a.txt": "1" })).resolves.toBe("refused");
  });

  it("roundtrips the working set through the store", async () => {
    const backing = new Map<string, unknown>();
    installIdbStub(backing);
    await savePersistedVfs({ "numbers.txt": "1 2 3\n", "lab5.s": "mov x0, 0\n" });
    const loaded = await loadPersistedVfs();
    expect(loaded).toEqual({ "numbers.txt": "1 2 3\n", "lab5.s": "mov x0, 0\n" });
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
    expect(await savePersistedVfs({ "keep.txt": "safe" })).toBe("stored");
    // One byte past the live VFS cap must not replace the stored set.
    const oversized = { "huge.bin": "x".repeat(MAX_VFS_BYTES + 1) };
    expect(workingSetBytes(oversized)).toBeGreaterThan(MAX_VFS_BYTES);
    expect(await savePersistedVfs(oversized)).toBe("over");
    expect(await loadPersistedVfs()).toEqual({ "keep.txt": "safe" });
  });

  it("says when the store does not take it", async () => {
    const backing = new Map<string, unknown>();
    installIdbStub(backing, undefined, () => true);
    expect(await savePersistedVfs({ "a.txt": "1" })).toBe("refused");
    expect(backing.size).toBe(0);
  });

  it("measures the set in utf-8 bytes, names included", () => {
    expect(workingSetBytes({})).toBe(0);
    expect(workingSetBytes({ ab: "cd" })).toBe(4);
    // A two-byte character counts as two.
    expect(workingSetBytes({ a: "é" })).toBe(3);
  });
});
