// Pins the recent list as stored: what an entry is called, what survives being
// read by this build, which entries go when the ten places or the storage run
// out, and that nothing goes when that would not have helped.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  argsKey,
  fileBefore,
  nameForRecents,
  readRecents,
  storeRecents,
  toEntry,
  withEntry,
  type RecentEntry,
} from "@/lib/playground/recent-programs";
import { canReplace } from "@/lib/playground/room-to-file";
import { KEY_CURRENT } from "@/lib/playground/safe-storage";
import { KEY_FILES, KEY_RECENT, storeAll, storeWork } from "@/lib/playground/saved-work";
import { leaveRoomFor, limitStorage } from "@/lib/test/playground/helpers/limit-storage";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const one = (body: string): RecentEntry => ({ id: body, name: body, body, savedAt: 1 });
const pair = (body: string, helper: string, kept = true): RecentEntry => ({
  ...one(body),
  id: `${body}+${helper}`,
  files: [{ name: "help.s", body: helper }],
  ...(kept && { kept }),
});
const bodies = (list: RecentEntry[]) => list.map((e) => e.body);
const store = (list: unknown) => window.localStorage.setItem(KEY_RECENT, JSON.stringify(list));
/** A main.asm of exactly `chars` characters. */
const sized = (tag: string, chars: number) => tag.padEnd(chars, "x");

describe("nameForRecents", () => {
  it.each([
    ["// my lab 4\nmain: ret", "my lab 4"],
    ["\n  ; semicolons too\nmain: ret", "semicolons too"],
    ["//\n// --------\n// under a rule\n", "under a rule"],
    ["/*\n * CPSC 355, assignment 2\n */\nmain: ret", "CPSC 355, assignment 2"],
    ["/*\n   no star\n*/", "no star"],
    ["/* one line */ mov x0, 1", "one line"],
    ["/* */ mov x0, 1\n// after an empty one", "after an empty one"],
    ["// واجب ٣\nmain: ret", "واجب ٣"],
  ])("takes the first line of comment that says something: %j", (source, name) => {
    expect(nameForRecents(source)).toBe(name);
  });

  it("falls back to the first line of the program, never the time", () => {
    expect(nameForRecents("\n        .data\nx: .word 1\n")).toBe(".data");
    expect(nameForRecents("")).toBe("");
  });

  it("stays quick on a megabyte of comment openings that never close", () => {
    const started = performance.now();
    nameForRecents("/*\n".repeat(350_000));
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("readRecents", () => {
  it("names a 2.10.0 entry that was named by the clock after its program", () => {
    store([{ ...one("        .text\nmain: ret"), name: "snippet 10:09:57 AM" }]);
    expect(readRecents()[0].name).toBe(".text");
  });

  it("ignores a wrong-shaped file list and keeps main.asm", () => {
    store([{ ...one("a"), files: [{ name: "x.s" }] }, { ...one("b"), files: "x", args: 3 }]);
    expect(readRecents()).toEqual([one("a"), one("b")]);
  });

  it("keeps a newer build's fields through a write", () => {
    store([{ ...one("theirs"), color: "red" }]);
    storeRecents(withEntry(one("mine"), readRecents()));
    expect(JSON.parse(window.localStorage.getItem(KEY_RECENT)!)[1]).toEqual({ ...one("theirs"), color: "red" });
  });
});

describe("withEntry", () => {
  const filed = (count: number, make: (i: number) => RecentEntry) =>
    Array.from({ length: count }, (_, i) => make(i)).reduce<RecentEntry[]>((list, e) => withEntry(e, list), []);

  it("never lets newer programs push out a kept set of files", () => {
    const list = filed(12, (i) => one(`v${i}`)).concat(pair("main", "help"));
    expect(bodies(withEntry(one("v12"), list))).toEqual([
      ...Array.from({ length: 10 }, (_, i) => `v${12 - i}`),
      "main",
    ]);
  });

  it("holds every kept program, with one file or more", () => {
    expect(filed(40, (i) => (i % 2 ? pair(`p${i}`, "h") : { ...one(`p${i}`), kept: true }))).toHaveLength(40);
  });

  it("tells two programs with the same main.asm apart by their files", () => {
    const list = withEntry(pair("main", "mine"), [pair("main", "theirs"), one("main")]);
    expect(list).toHaveLength(3);
    expect(withEntry(pair("main", "mine"), list)).toHaveLength(3);
  });

  it("keeps a kept set kept when the same program is assembled again", () => {
    expect(withEntry(pair("main", "h", false), [pair("main", "h")])[0].kept).toBe(true);
  });

  it("puts a new version in the place of one with the same main.asm, but never of a kept one", () => {
    const list = [pair("main", "v1", false), pair("main", "removed"), one("other")];
    expect(withEntry(pair("main", "v2", false), list).map((e) => e.id)).toEqual(["main+v2", "main+removed", "other"]);
  });
});

describe("a full store", () => {
  const kept = (body: string): RecentEntry => ({ ...one(body), kept: true });
  const tags = () => readRecents().map((e) => e.body.replace(/x+$/, ""));
  /** Leaves no room for one more character. */
  const full = () => leaveRoomFor(0);
  const NEXT = { source: "next" };

  it("drops first what is stored elsewhere, then a version, then the oldest", () => {
    // Each time the filed program needs the room of one, and "twin" has its text in the open program.
    const twin = kept(sized("twin", 100));
    const list = [kept(sized("new", 100)), twin, one(sized("version", 100)), kept(sized("old", 100))];
    const next = { source: twin.body };
    for (const left of [
      ["filed", "new", "version", "old"],
      ["filed", "new", "old"],
      ["filed", "new"],
    ]) {
      window.localStorage.clear();
      window.localStorage.setItem(KEY_CURRENT, sized("mine", 100));
      window.localStorage.setItem(KEY_FILES, "[]");
      store(list);
      leaveRoomFor(40);
      expect(fileBefore(next, kept(sized("filed", 100)))).toBe(true);
      expect(tags()).toEqual(left);
      vi.restoreAllMocks();
      list.splice(list.indexOf(list.find((e) => !left.includes(e.body.replace(/x+$/, "")))!), 1);
    }
  });

  it("does not count a version as the copy of a replaced program", () => {
    const mine = kept(sized("mine", 100));
    window.localStorage.setItem(KEY_FILES, "[]");
    store([kept(sized("new", 100)), pair(mine.body, "added since", false), mine, kept(sized("old", 100))]);
    leaveRoomFor(40);
    expect(fileBefore({ source: "next" }, kept(sized("filed", 100)))).toBe(true);
    expect(tags()).toEqual(["filed", "new", "mine", "old"]);
    vi.restoreAllMocks();
    leaveRoomFor(40);
    expect(fileBefore({ source: "next" }, kept(sized("again", 100)))).toBe(true);
    expect(tags()).toEqual(["again", "filed", "new", "mine"]);
  });

  it("lets an older program that has all of a newer one stand in its place", () => {
    const main = sized("main", 100);
    const both: RecentEntry = { ...pair(main, "helper"), name: main };
    window.localStorage.setItem(KEY_CURRENT, sized("mine", 100));
    window.localStorage.setItem(KEY_FILES, "[]");
    store([kept(sized("new", 100)), kept(main), kept(sized("middle", 100)), both]);
    for (const [filed, left] of [
      ["first", ["first", "new", "main", "middle"]],
      ["second", ["second", "first", "new", "main"]],
    ] as const) {
      leaveRoomFor(40);
      expect(fileBefore({ source: sized("next", 100) }, kept(sized(filed, 100)))).toBe(true);
      expect(tags()).toEqual(left);
      expect(readRecents().find((e) => e.body === main)?.files).toHaveLength(1);
      vi.restoreAllMocks();
    }
  });

  it("goes down to the filed one alone, and no further", () => {
    store([one("a"), pair("b", "h")]);
    limitStorage(KEY_RECENT.length + JSON.stringify([kept(sized("filed", 60))]).length + KEY_CURRENT.length + KEY_FILES.length + 6);
    expect(fileBefore(NEXT, kept(sized("filed", 60)))).toBe(true);
    expect(tags()).toEqual(["filed"]);
  });

  it("changes nothing when the filed one does not fit even alone", () => {
    window.localStorage.setItem(KEY_CURRENT, "open");
    store([one("a"), one("b")]);
    const before = JSON.stringify(window.localStorage);
    leaveRoomFor(200);
    expect(fileBefore(NEXT, kept(sized("huge", 900)))).toBe(false);
    expect(JSON.stringify(window.localStorage)).toBe(before);
  });

  it("answers whether there is room and changes nothing", () => {
    store([one("a"), one("b")]);
    const raw = window.localStorage.getItem(KEY_RECENT);
    limitStorage(300);
    expect(canReplace({ body: "c", kept: true }, NEXT)).toBe(true);
    expect(canReplace({ body: sized("huge", 900), kept: true }, NEXT)).toBe(false);
    // The site can bring its own program again, so it needs no room.
    expect(canReplace({ body: sized("huge", 900), kept: false }, NEXT)).toBe(true);
    expect(window.localStorage.getItem(KEY_RECENT)).toBe(raw);
  });

  it("counts the program that opens, not only the copy, down to the character", () => {
    const open = { body: "// main", files: [{ name: "help.s", body: "help" }], kept: true };
    const next = { source: sized("next", 300), files: [], args: "1 2" };
    expect(fileBefore(next, toEntry("main", open))).toBe(true);
    window.localStorage.setItem(KEY_CURRENT, next.source);
    window.localStorage.setItem(KEY_FILES, "[]");
    window.localStorage.setItem(argsKey(next.source), "1 2");
    const exact = Object.entries(window.localStorage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
    for (const [spare, fits] of [[0, true], [-1, false]] as const) {
      window.localStorage.clear();
      limitStorage(exact + spare);
      expect(canReplace(open, next)).toBe(fits);
      vi.restoreAllMocks();
    }
  });

  it("makes room for the student's own work, but keeps the newest program that something replaced", () => {
    store([one("a"), one(sized("b", 200)), kept("c"), pair(sized("d", 200), "h")]);
    full();
    expect(storeWork({ work: "y".repeat(900) })).toBe(true);
    expect(tags()).toEqual(["c"]);
    expect(storeWork({ work: "y".repeat(5000) })).toBe(false);
    expect(tags()).toEqual(["c"]);
  });

  it("puts the list back when dropping it did not make enough room", () => {
    store([one("a"), one("b"), one("c")]);
    const raw = window.localStorage.getItem(KEY_RECENT);
    full();
    expect(storeWork({ work: "y".repeat(5000) })).toBe(false);
    expect(window.localStorage.getItem(KEY_RECENT)).toBe(raw);
  });

  it("writes several keys or none", () => {
    window.localStorage.setItem("a", "x".repeat(100));
    window.localStorage.setItem("b", "y");
    full();
    // Written in this order, "b" would find no room.
    expect(storeAll({ b: "y".repeat(90), a: "x" })).not.toBeNull();
    expect(storeAll({ a: "", b: "y".repeat(300), c: "new" })).toBeNull();
    expect({ ...window.localStorage }).toEqual({ a: "x", b: "y".repeat(90) });
  });

  it("finds room among a thousand programs in a few writes", () => {
    store(Array.from({ length: 1000 }, (_, i) => kept(`${i}`)));
    full();
    const writes = vi.mocked(window.localStorage.setItem).mock.calls;
    expect(storeWork({ work: "y".repeat(20_000) })).toBe(true);
    expect(writes.length).toBeLessThan(40);
    expect(readRecents().length).toBeGreaterThan(500);
  });
});

describe("a browser that refuses every write", () => {
  it("never says there is no room, unlike a full one", () => {
    const huge = { body: sized("huge", 900), kept: true };
    const next = { source: "next" };
    store([one("a")]);
    leaveRoomFor(0);
    expect(canReplace(huge, next)).toBe(false);
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("no", "QuotaExceededError");
    });
    expect(canReplace(huge, next)).toBe(true);
    window.localStorage.clear();
    expect(canReplace(huge, next)).toBe(true);
  });
});
