// The persistence contract: silent degradation without IndexedDB, a
// roundtrip through it when present, shape-checking on the way out, and the
// over-cap skip.
import { afterEach, describe, expect, it } from "vitest";
import { MAX_VFS_BYTES } from "@/lib/playground/upload-guard";
import { loadPersistedVfs, savePersistedVfs, workingSetBytes } from "@/lib/playground/vfs-persist";
import { installIdbStub, removeIdbStub } from "@/lib/test/playground/helpers/idb-stub";

const bytes = (text: string) => new TextEncoder().encode(text);

afterEach(removeIdbStub);

describe("vfs persistence", () => {
  it("degrades to session-only when IndexedDB is absent", async () => {
    expect(await loadPersistedVfs()).toBeNull();
    await expect(savePersistedVfs({ "a.txt": bytes("1") })).resolves.toBe("refused");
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
    expect(await savePersistedVfs({ "keep.txt": bytes("safe") })).toBe("stored");
    // One byte past the live VFS cap must not replace the stored set.
    const oversized = { "huge.bin": new Uint8Array(MAX_VFS_BYTES + 1) };
    expect(workingSetBytes(oversized)).toBeGreaterThan(MAX_VFS_BYTES);
    expect(await savePersistedVfs(oversized)).toBe("over");
    expect(await loadPersistedVfs()).toEqual({ "keep.txt": bytes("safe") });
  });

  it("takes only what this tab changed, so another tab's files stay", async () => {
    installIdbStub(new Map());
    const mine = { "a.txt": bytes("mine"), "both.txt": bytes("1") };
    expect(await savePersistedVfs(mine)).toBe("stored");
    // Another tab, opened before, knows of none of them.
    expect(await savePersistedVfs({ "b.bin": new Uint8Array([0xff]) })).toBe("stored");
    expect(await savePersistedVfs({ "b.bin": new Uint8Array([0xff]), "both.txt": bytes("2") }, { "b.bin": new Uint8Array() })).toBe("stored");
    const { "a.txt": _, ...rest } = mine;
    expect(await savePersistedVfs(rest, mine)).toBe("stored");
    expect(await loadPersistedVfs()).toEqual({ "b.bin": new Uint8Array([0xff]), "both.txt": bytes("2") });
    // Together with the other tab's it is too much, and nothing changes.
    expect(await savePersistedVfs({ "huge.bin": new Uint8Array(MAX_VFS_BYTES - 10) })).toBe("over");
    expect(Object.keys((await loadPersistedVfs()) ?? {}).sort()).toEqual(["b.bin", "both.txt"]);
  });

  it("does not bring back what another tab removed", async () => {
    installIdbStub(new Map());
    const both = { "a.txt": bytes("1"), "b.txt": bytes("2") };
    await savePersistedVfs(both);
    // Two tabs have read the set. One removes a file, and the other, which still has it, takes an upload.
    await savePersistedVfs({ "b.txt": both["b.txt"] }, both);
    await savePersistedVfs({ ...both, "c.txt": bytes("3") }, both);
    expect(Object.keys((await loadPersistedVfs()) ?? {}).sort()).toEqual(["b.txt", "c.txt"]);
  });

  it("says when the store does not take it", async () => {
    const backing = new Map<string, unknown>();
    installIdbStub(backing, undefined, () => true);
    expect(await savePersistedVfs({ "a.txt": bytes("1") })).toBe("refused");
    expect(backing.size).toBe(0);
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
