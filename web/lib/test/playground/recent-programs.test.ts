// Pins the recent list as stored: what an entry is called, what survives being
// read by this build, which entries go when the ten places or the storage run
// out, and that nothing goes when that would not have helped.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  nameForRecents,
  readRecents,
  storeNewest,
  toEntry,
  withEntry,
  type RecentEntry,
} from "@/lib/playground/recent-programs";
import { canFile } from "@/lib/playground/room-to-file";
import { safeSetItem } from "@/lib/playground/safe-storage";
import { KEY_RECENT, storeWork } from "@/lib/playground/saved-work";
import { limitStorage } from "@/lib/test/playground/helpers/limit-storage";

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
    storeNewest(withEntry(one("mine"), readRecents()));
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

  it("holds the ten newest kept sets", () => {
    expect(bodies(filed(11, (i) => pair(`p${i}`, "h")))).toEqual(
      Array.from({ length: 10 }, (_, i) => `p${10 - i}`),
    );
  });

  it("tells two programs with the same main.asm apart by their files", () => {
    const list = withEntry(pair("main", "mine"), [pair("main", "theirs"), one("main")]);
    expect(list).toHaveLength(3);
    expect(withEntry(pair("main", "mine"), list)).toHaveLength(3);
  });

  it("keeps a kept set kept when the same program is assembled again", () => {
    expect(withEntry(pair("main", "h", false), [pair("main", "h")])[0].kept).toBe(true);
  });
});

describe("a full store", () => {
  it("drops the oldest until the new one fits, one-file programs before kept files", () => {
    store([one(sized("new", 100)), one(sized("old", 100)), pair(sized("pair", 100), "h")]);
    const before = readRecents();
    limitStorage(KEY_RECENT.length + JSON.stringify(before).length);
    expect(storeNewest(withEntry(one(sized("next", 100)), before))).toBe(true);
    expect(readRecents().map((e) => e.body.replace(/x+$/, ""))).toEqual(["next", "new", "pair"]);
  });

  it("goes down to the new one alone, and no further", () => {
    store([one("a"), pair("b", "h")]);
    limitStorage(KEY_RECENT.length + JSON.stringify([one(sized("next", 60))]).length);
    expect(storeNewest(withEntry(one(sized("next", 60)), readRecents()))).toBe(true);
    expect(readRecents()).toHaveLength(1);
  });

  it("leaves the list alone when the new one does not fit even alone", () => {
    store([one("a"), one("b")]);
    limitStorage(300);
    expect(storeNewest(withEntry(one(sized("huge", 900)), readRecents()))).toBe(false);
    expect(bodies(readRecents())).toEqual(["a", "b"]);
  });

  it("answers whether there is room and changes nothing", () => {
    store([one("a"), one("b")]);
    const raw = window.localStorage.getItem(KEY_RECENT);
    limitStorage(300);
    expect(canFile({ body: "c" })).toBe(true);
    expect(canFile({ body: sized("huge", 900) })).toBe(false);
    expect(window.localStorage.getItem(KEY_RECENT)).toBe(raw);
  });

  it("asks for exactly the room a replaced program takes", () => {
    const open = { body: "main", files: [{ name: "help.s", body: "help" }] };
    store([toEntry("main", open, true)]);
    const exact = KEY_RECENT.length + window.localStorage.getItem(KEY_RECENT)!.length;
    window.localStorage.clear();
    limitStorage(exact);
    expect(canFile(open)).toBe(true);
    vi.restoreAllMocks();
    window.localStorage.clear();
    limitStorage(exact - 1);
    expect(canFile(open)).toBe(false);
  });

  it("makes room for the student's own work, but keeps the newest of each kind", () => {
    store([one("a"), one(sized("b", 200)), pair("c", "h"), pair(sized("d", 200), "h")]);
    limitStorage(KEY_RECENT.length + window.localStorage.getItem(KEY_RECENT)!.length);
    expect(storeWork(() => safeSetItem("work", "y".repeat(900)))).toBe(true);
    expect(bodies(readRecents())).toEqual(["a", "c"]);
  });

  it("puts the list back when dropping it did not make enough room", () => {
    store([one("a"), one("b"), one("c")]);
    const raw = window.localStorage.getItem(KEY_RECENT);
    limitStorage(KEY_RECENT.length + raw!.length);
    expect(storeWork(() => safeSetItem("work", "y".repeat(5000)))).toBe(false);
    expect(window.localStorage.getItem(KEY_RECENT)).toBe(raw);
  });
});

describe("a browser that refuses every write", () => {
  it("never says there is no room, unlike a full one", () => {
    const huge = { body: sized("huge", 900) };
    store([one("a")]);
    limitStorage(KEY_RECENT.length + window.localStorage.getItem(KEY_RECENT)!.length);
    expect(canFile(huge)).toBe(false);
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("no", "QuotaExceededError");
    });
    expect(canFile(huge)).toBe(true);
    window.localStorage.clear();
    expect(canFile(huge)).toBe(true);
  });
});
