import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useAutoSave, loadAutoSavedBuffer, useRecentPrograms, type Typed } from "@/lib/playground/auto-save";
import type { SourceFile } from "@/lib/playground/file-map";
import { fileBefore, readRecents, toEntry } from "@/lib/playground/recent-programs";
import { leaveRoomFor } from "@/lib/test/playground/helpers/limit-storage";

const CURRENT_KEY = "aarch64-playground:auto-save:current";
const RECENT_KEY = "aarch64-playground:auto-save:recent";

function flushDebounce(ms = 600): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
});

const FILES_KEY = "aarch64-playground:multi-files";

type Buffer = { v: string; typed?: boolean; enabled?: boolean };
const autoSave = (initialProps: Buffer) =>
  renderHook(({ v, typed, enabled }: Buffer) => useAutoSave(v, enabled, typed), { initialProps });

/** Every way a page is left: the background on a phone, a closed tab, another page of the site. */
function leave(unmount: () => void): void {
  document.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("pagehide"));
  unmount();
}

describe("useAutoSave", () => {
  it("writes the stable buffer value to localStorage after the debounce", async () => {
    const { rerender } = renderHook(({ v }: { v: string }) => useAutoSave(v), {
      initialProps: { v: "first" },
    });
    rerender({ v: "second" });
    await act(async () => {
      await flushDebounce();
    });
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("second");
  });

  it("writes what was typed at once when the tab closes or another page opens before the debounce", () => {
    const { rerender, unmount } = autoSave({ v: "first" });
    rerender({ v: "second", typed: true });
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("second");
    rerender({ v: "third", typed: true });
    unmount();
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("third");
  });

  it("writes what was typed at once when a phone puts the page in the background", () => {
    const { rerender, unmount } = autoSave({ v: "first" });
    rerender({ v: "typed", typed: true });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("typed");
    unmount();
  });

  it("writes what was typed on the next leave event when the first is cut off at the write", () => {
    const { rerender, unmount } = autoSave({ v: "first" });
    rerender({ v: "typed", typed: true });
    // Firefox can end a closing tab's listener at the write: nothing lands, and the next leave event comes.
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("typed");
    unmount();
  });

  it("keeps the saved work on leaving, whatever changed the program, unless it was typed", () => {
    window.localStorage.setItem(CURRENT_KEY, "saved work");
    const { rerender, unmount } = autoSave({ v: "the program the page opened with" });
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("saved work");
    rerender({ v: "a program from anywhere" });
    leave(unmount);
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("saved work");
  });

  it("writes what was typed just before another program came in, not that program", () => {
    const { rerender, unmount } = autoSave({ v: "saved work" });
    rerender({ v: "saved work, one more line", typed: true });
    rerender({ v: "an example" });
    leave(unmount);
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("saved work, one more line");
  });

  it("does not write when disabled, so embedded surfaces never overwrite the saved buffer", async () => {
    window.localStorage.setItem(CURRENT_KEY, "playground work");
    const { rerender } = renderHook(
      ({ v }: { v: string }) => useAutoSave(v, false),
      { initialProps: { v: "hero program" } },
    );
    rerender({ v: "hero program stepped" });
    await act(async () => {
      await flushDebounce();
    });
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("playground work");
  });

  it("never writes on a page opened with ?embed=1, which is still enabled in its first render", async () => {
    window.localStorage.setItem(CURRENT_KEY, "playground work");
    window.history.replaceState(null, "", "/playground?embed=1");
    const { rerender, unmount } = autoSave({ v: "a shared program" });
    window.dispatchEvent(new Event("pagehide"));
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("playground work");
    // A computer so slow that the second render comes after the debounce.
    await act(async () => {
      await flushDebounce();
    });
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("playground work");
    rerender({ v: "a shared program, typed in", typed: true, enabled: false });
    leave(unmount);
    expect(window.localStorage.getItem(CURRENT_KEY)).toBe("playground work");
  });

  describe("with helper files", () => {
    type Open = { v: string; files: SourceFile[]; typed?: boolean };
    const file = (body: string): SourceFile[] => [{ name: "mine.s", body }];
    const saved = () => [localStorage.getItem(CURRENT_KEY), localStorage.getItem(FILES_KEY)];
    const open = (initialProps: Open) =>
      renderHook(({ v, files, typed }: Open) => useAutoSave(v, true, typed, files), { initialProps });
    const mine = file("// mine");

    beforeEach(() => {
      localStorage.setItem(CURRENT_KEY, "saved work");
      localStorage.setItem(FILES_KEY, JSON.stringify(mine));
    });

    it("saves a program that came in with its files, both or, on leaving sooner, neither", async () => {
      const { rerender, unmount } = open({ v: "saved work", files: mine });
      rerender({ v: "an example", files: [] });
      leave(unmount);
      expect(saved()).toEqual(["saved work", JSON.stringify(mine)]);

      const again = open({ v: "saved work", files: mine });
      again.rerender({ v: "an example", files: [] });
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()).toEqual(["an example", "[]"]);
    });

    it("writes an edit to a file at once, with the main.asm it belongs to", () => {
      const { rerender, unmount } = open({ v: "saved work", files: mine });
      rerender({ v: "an example", files: file("// theirs") });
      rerender({ v: "an example", files: file("// theirs, edited"), typed: true });
      expect(saved()).toEqual(["an example", JSON.stringify(file("// theirs, edited"))]);
      unmount();
    });

    it("writes the files that came in when main.asm is typed in before they were saved", () => {
      const { rerender, unmount } = open({ v: "saved work", files: mine });
      const theirs = file("// theirs");
      rerender({ v: "an example", files: theirs });
      rerender({ v: "an example, typed in", files: theirs, typed: true });
      leave(unmount);
      expect(saved()).toEqual(["an example, typed in", JSON.stringify(theirs)]);
    });

    it("saves its own files over another tab's, and lists the program that tab had saved", async () => {
      const { rerender } = open({ v: "saved work", files: mine });
      localStorage.setItem(CURRENT_KEY, "the other tab's");
      localStorage.setItem(FILES_KEY, JSON.stringify(file("// theirs")));
      rerender({ v: "saved work, typed in", files: mine, typed: true });
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()).toEqual(["saved work, typed in", JSON.stringify(mine)]);
      expect(readRecents()).toMatchObject([{ body: "the other tab's", files: file("// theirs"), kept: true }]);
    });

    it("keeps one program for each other tab, however often two tabs take turns", () => {
      const [a, b] = [open({ v: "saved work", files: mine }), open({ v: "saved work", files: mine })];
      for (let n = 1; n < 9; n++) {
        a.rerender({ v: "saved work", files: file(`// a${n}`), typed: true });
        b.rerender({ v: "saved work", files: file(`// b${n}`), typed: true });
        expect(saved()[1]).toBe(JSON.stringify(file(`// b${n}`)));
        expect(readRecents()).toMatchObject([{ files: file(`// a${n}`), kept: true }]);
      }
      // One that the other tab filed itself is no longer its to take out.
      const recents = renderHook(() => useRecentPrograms()).result;
      act(() => void recents.current.push("a", "saved work", { files: file("// a8"), kept: true }, { source: "next" }));
      a.rerender({ v: "saved work", files: file("// a9"), typed: true });
      expect(readRecents()).toMatchObject([{ files: file("// b8") }, { files: file("// a8") }]);
    });

    it("saves what was typed and taken back when the other tab has saved since", () => {
      const { rerender } = open({ v: "saved work", files: mine });
      rerender({ v: "saved work", files: file("// mine, typed in"), typed: true });
      localStorage.setItem(CURRENT_KEY, "the other tab's");
      rerender({ v: "saved work", files: file("// mine, typed in"), typed: true });
      expect(saved()).toEqual(["saved work", JSON.stringify(file("// mine, typed in"))]);
      expect(readRecents()).toMatchObject([{ body: "the other tab's", kept: true }]);
    });

    it("lists the other tab's program although what was open here had all of it", () => {
      const { rerender } = open({ v: "saved work", files: mine });
      localStorage.setItem(FILES_KEY, "[]");
      rerender({ v: "saved work", files: [...mine] });
      rerender({ v: "saved work, typed in", files: file("// typed in"), typed: true });
      expect(saved()[0]).toBe("saved work, typed in");
      expect(readRecents()).toMatchObject([{ body: "saved work", kept: true }]);
    });

    it("leaves a version the student assembled when it takes out the other tab's copy of it", () => {
      const [a, b] = [open({ v: "saved work", files: mine }), open({ v: "saved work", files: mine })];
      const recents = renderHook(() => useRecentPrograms()).result;
      a.rerender({ v: "saved work", files: file("// a1"), typed: true });
      act(() => void recents.current.push("a", "saved work", { files: file("// a1") }));
      b.rerender({ v: "saved work", files: file("// b1"), typed: true });
      expect(readRecents()).toMatchObject([{ files: file("// a1"), kept: true }]);
      a.rerender({ v: "saved work", files: file("// a2"), typed: true });
      expect(readRecents().map((e) => [e.files![0].body, !!e.kept])).toEqual([["// b1", true], ["// a1", false]]);
    });

    it("does not save over another tab's program that there is no room to list", () => {
      const { rerender } = open({ v: "saved work", files: mine });
      localStorage.setItem(CURRENT_KEY, `the other tab's${"x".repeat(300)}`);
      leaveRoomFor(100);
      rerender({ v: "saved work", files: file("// typed"), typed: true });
      expect(saved()[0]).toMatch(/^the other tab's/);
      expect(readRecents()).toEqual([]);
    });

    it("gives up a newer program before the one that the other tab has saved, which it saves over", () => {
      const { rerender } = open({ v: "saved work", files: mine });
      const listed = ["c", "b", "a"].map((id) => ({ id, name: id, body: id.repeat(300), savedAt: 1, kept: true }));
      localStorage.setItem(RECENT_KEY, JSON.stringify(listed));
      localStorage.setItem(CURRENT_KEY, listed[2].body);
      localStorage.setItem(FILES_KEY, "[]");
      leaveRoomFor(50);
      rerender({ v: "saved work", files: file("x".repeat(500)), typed: true });
      expect(saved()[0]).toBe("saved work");
      expect(readRecents().map((e) => e.id)).toEqual(["c", "a"]);
    });

    it("does not save a program again that was replaced at a full store before its half second was over", async () => {
      const typed = `saved work${"x".repeat(200)}`;
      const { rerender, result } = open({ v: "saved work", files: mine });
      rerender({ v: typed, files: mine, typed: true });
      localStorage.setItem(RECENT_KEY, JSON.stringify([{ id: "old", name: "old", body: "o".repeat(300), savedAt: 1, kept: true }]));
      leaveRoomFor(150);
      const entry = toEntry("typed", { body: typed, files: mine, kept: true });
      expect(fileBefore({ source: "y".repeat(100) }, entry, result.current)).toBe(true);
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()[0]).toBe("y".repeat(100));
      expect(readRecents()).toMatchObject([{ body: typed, files: mine, kept: true }]);
    });

    it("gives up nothing for an undo, and an older program for the same text typed", async () => {
      const old = { id: "old", name: "old", body: "o".repeat(300), savedAt: 1, kept: true };
      localStorage.setItem(RECENT_KEY, JSON.stringify([{ ...old, id: "new", body: "n".repeat(300) }, old]));
      const undo = renderHook(({ v, typed }: { v: string; typed: Typed }) => useAutoSave(v, true, typed), {
        initialProps: { v: "saved work", typed: false as Typed },
      });
      leaveRoomFor(50);
      const longer = `saved work${"x".repeat(200)}`;
      undo.rerender({ v: longer, typed: "undone" });
      await act(async () => {
        await flushDebounce();
      });
      expect([readRecents().length, saved()[0]]).toEqual([2, "saved work"]);
      undo.rerender({ v: `${longer}.`, typed: true });
      undo.unmount();
      expect([readRecents().length, saved()[0]]).toEqual([1, `${longer}.`]);
    });

    it("tells of no room for what is typed, and not for what an undo brings back", async () => {
      const told = vi.fn();
      const undo = renderHook(
        ({ v, typed }: { v: string; typed: Typed }) => useAutoSave(v, true, typed, undefined, undefined, undefined, told),
        { initialProps: { v: "saved work", typed: false as Typed } },
      );
      leaveRoomFor(50);
      const later = () =>
        act(async () => {
          await flushDebounce();
        });
      const longer = `saved work${"x".repeat(200)}`;
      undo.rerender({ v: longer, typed: "undone" });
      await later();
      expect([saved()[0], told.mock.calls.length]).toEqual(["saved work", 0]);
      undo.rerender({ v: `${longer}.`, typed: true });
      await later();
      expect([saved()[0], told.mock.calls.length]).toEqual(["saved work", 1]);
    });

    it("takes only the room there is for an example nobody changed", async () => {
      localStorage.setItem(RECENT_KEY, JSON.stringify([1, 2].map((n) => ({ id: `${n}`, name: "", body: `${n}`.repeat(300), savedAt: n, kept: true }))));
      const site = () => ({ stem: "dsav", site: true });
      const { rerender } = renderHook(({ v }: { v: string }) => useAutoSave(v, true, false, [], site), { initialProps: { v: "saved work" } });
      leaveRoomFor(100);
      rerender({ v: "e".repeat(400) });
      await act(async () => {
        await flushDebounce();
      });
      expect([readRecents().length, saved()[0]]).toEqual([2, "saved work"]);
    });

    it("tries again on leaving what found no room when it was typed", async () => {
      const { rerender, unmount } = open({ v: "saved work", files: mine });
      leaveRoomFor(5);
      rerender({ v: "saved work, typed in", files: mine, typed: true });
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()[0]).toBe("saved work");
      vi.restoreAllMocks();
      leave(unmount);
      expect(saved()[0]).toBe("saved work, typed in");
    });

    it("saves both again when the store was emptied under the page", () => {
      const { rerender, unmount } = open({ v: "saved work", files: mine });
      localStorage.clear();
      rerender({ v: "saved work, typed in", files: mine, typed: true });
      leave(unmount);
      expect(saved()).toEqual(["saved work, typed in", JSON.stringify(mine)]);
    });

    it("leaves another tab's program alone while nothing changes here", async () => {
      open({ v: "saved work", files: mine });
      localStorage.setItem(CURRENT_KEY, "the other tab's, newer");
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()[0]).toBe("the other tab's, newer");
    });

    it("keeps the saved program whole when the next one's main.asm does not fit", async () => {
      const { rerender } = open({ v: "saved work", files: mine });
      leaveRoomFor(50);
      rerender({ v: "x".repeat(500), files: [] });
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()).toEqual(["saved work", JSON.stringify(mine)]);
    });

    it("leaves the playground's helper files alone on a page opened with ?embed=1", async () => {
      window.history.replaceState(null, "", "/playground?embed=1");
      const { rerender } = open({ v: "a shared program", files: [] });
      rerender({ v: "a shared program", files: file("// typed in"), typed: true });
      await act(async () => {
        await flushDebounce();
      });
      expect(saved()).toEqual(["saved work", JSON.stringify(mine)]);
    });
  });

  it("loadAutoSavedBuffer surfaces whatever was last saved", () => {
    window.localStorage.setItem(CURRENT_KEY, "saved");
    expect(loadAutoSavedBuffer()).toBe("saved");
  });

  it("loadAutoSavedBuffer returns null when nothing has been saved", () => {
    expect(loadAutoSavedBuffer()).toBeNull();
  });
});

describe("useRecentPrograms", () => {
  it("starts empty and populates via push", () => {
    const { result } = renderHook(() => useRecentPrograms());
    expect(result.current.entries).toEqual([]);
    act(() => result.current.push("first", "mov x0, 1"));
    expect(result.current.entries).toHaveLength(1);
    expect(result.current.entries[0].name).toBe("first");
  });

  it("dedupes by content hash: re-pushing the same body moves it to the front", () => {
    const { result } = renderHook(() => useRecentPrograms());
    act(() => result.current.push("a", "mov x0, 1"));
    act(() => result.current.push("b", "mov x0, 2"));
    act(() => result.current.push("a-again", "mov x0, 1"));
    // Two distinct hashes, latest-first order.
    expect(result.current.entries).toHaveLength(2);
    expect(result.current.entries[0].name).toBe("a-again");
    expect(result.current.entries[1].name).toBe("b");
  });

  it("caps the ring at 10 entries", () => {
    const { result } = renderHook(() => useRecentPrograms());
    act(() => {
      for (let i = 0; i < 15; i++) {
        result.current.push(`name${i}`, `body${i}`);
      }
    });
    expect(result.current.entries).toHaveLength(10);
    expect(result.current.entries[0].name).toBe("name14");
    expect(result.current.entries[9].name).toBe("name5");
  });

  it("drops stored entries of the wrong shape instead of handing them to the UI", () => {
    // Another tab, an older build, or a hand-edited localStorage can hold
    // anything; an entry with no body would load an empty program.
    window.localStorage.setItem(
      RECENT_KEY,
      JSON.stringify([
        { id: "a", name: "keeper", body: "mov x0, 1", savedAt: 1 },
        { id: "b", name: "no body", savedAt: 2 },
        { id: 3, name: "numeric id", body: "ret", savedAt: 4 },
        { id: "d", name: "string clock", body: "ret", savedAt: "yesterday" },
        { id: "e", body: "ret", savedAt: 5 },
        "not an object",
        null,
        42,
      ]),
    );
    const { result } = renderHook(() => useRecentPrograms());
    expect(result.current.entries).toHaveLength(1);
    expect(result.current.entries[0].name).toBe("keeper");
  });

  it("re-applies the ring cap to a stored array that outgrew it", () => {
    const stored = Array.from({ length: 25 }, (_, i) => ({
      id: `id${i}`,
      name: `name${i}`,
      body: `body${i}`,
      savedAt: i,
    }));
    window.localStorage.setItem(RECENT_KEY, JSON.stringify(stored));
    const { result } = renderHook(() => useRecentPrograms());
    expect(result.current.entries).toHaveLength(10);
    expect(result.current.entries[0].name).toBe("name0");
  });

  it("ignores a stored value that is not an array at all", () => {
    window.localStorage.setItem(RECENT_KEY, JSON.stringify({ id: "x" }));
    const { result } = renderHook(() => useRecentPrograms());
    expect(result.current.entries).toEqual([]);
  });

  it("keeps what another tab filed since this one opened, and lists it at once", () => {
    const a = renderHook(() => useRecentPrograms()).result;
    const b = renderHook(() => useRecentPrograms()).result;
    act(() => void a.current.push("a", "from a"));
    act(() => void b.current.push("b", "from b"));
    act(() => void a.current.push("a2", "from a, later"));
    const stored = JSON.parse(localStorage.getItem(RECENT_KEY)!) as { name: string }[];
    expect(stored.map((e) => e.name)).toEqual(["a2", "b", "a"]);
    // The browser tells the other tab; jsdom has one window for both.
    act(() => void window.dispatchEvent(new StorageEvent("storage", { key: RECENT_KEY })));
    expect(b.current.entries.map((e) => e.name)).toEqual(["a2", "b", "a"]);
  });

  it("drops the oldest for a program something replaces, and nothing for an assembled one", () => {
    const { result } = renderHook(() => useRecentPrograms());
    act(() => void result.current.push("old", "o".repeat(300)));
    act(() => void result.current.push("new", "n".repeat(300)));
    leaveRoomFor(150);
    act(() => expect(result.current.push("assembled", "a".repeat(300))).toBe(false));
    expect(readRecents().map((e) => e.name)).toEqual(["new", "old"]);
    expect(result.current.entries.map((e) => e.name)).toEqual(["assembled", "new", "old"]);
    const next = { source: "next" };
    act(() => expect(result.current.push("replaced", "r".repeat(300), { kept: true }, next)).toBe(true));
    expect(readRecents().map((e) => e.name)).toEqual(["replaced", "new"]);
  });

  it("stores what fits although an earlier program did not, and still lists that one", () => {
    let now = 1;
    vi.spyOn(Date, "now").mockImplementation(() => now++);
    const { result } = renderHook(() => useRecentPrograms());
    leaveRoomFor(400);
    const next = { source: "next" };
    act(() => expect(result.current.push("huge", "h".repeat(900), { kept: true }, next)).toBe(false));
    act(() => expect(result.current.push("small", "s")).toBe(true));
    expect(readRecents().map((e) => e.name)).toEqual(["small"]);
    expect(result.current.entries.map((e) => e.name)).toEqual(["small", "huge"]);
    // Listed once when it is stored after all.
    vi.restoreAllMocks();
    act(() => expect(result.current.push("huge", "h".repeat(900))).toBe(true));
    expect(result.current.entries.map((e) => e.name)).toEqual(["huge", "small"]);
    expect(readRecents()).toHaveLength(2);
  });

  it("writes nothing on a page opened with ?embed=1", () => {
    window.history.replaceState(null, "", "/playground?embed=1");
    const { result } = renderHook(() => useRecentPrograms());
    act(() => void result.current.push("a", "mov x0, 1"));
    expect(localStorage.getItem(RECENT_KEY)).toBeNull();
  });

  it("clear empties the ring and persists the empty state", () => {
    const { result } = renderHook(() => useRecentPrograms());
    act(() => result.current.push("one", "one"));
    act(() => result.current.clear());
    expect(result.current.entries).toEqual([]);
    expect(window.localStorage.getItem(RECENT_KEY)).toBe("[]");
  });
});
