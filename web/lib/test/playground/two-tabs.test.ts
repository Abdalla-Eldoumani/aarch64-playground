// Pins what two tabs in processes of their own leave in the store when they
// write at the same moment. jsdom has one storage, so each tab here gets its
// own copy of it and its own copy of the modules, and the writes travel as a
// browser sends them: in order from each tab, to every tab in one order, a
// little later. FROM=1000 SEEDS=5000 runs more of them.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { NextProgram, OpenProgram } from "@/lib/playground/recent-programs";

const KEY = {
  current: "aarch64-playground:auto-save:current",
  files: "aarch64-playground:multi-files",
  recent: "aarch64-playground:auto-save:recent",
};
const { SEEDS = "60", FROM = "1" } = process.env;

type Change = { from: number; key: string; was: string | null; now: string | null };
type Listener = (event: Event) => void;
type Tab = {
  id: number;
  /** The store as this tab sees it. */
  view: Map<string, string>;
  /** Its own writes to a key that are still on their way hide the others' writes to it. */
  underWay: Map<string, number>;
  sent: Change[];
  heard: Change[];
  listeners: [string, Listener][];
  open: OpenProgram & { typed: boolean };
  /** The last program it loaded. */
  brought?: string;
  show: (open: OpenProgram, typed?: boolean) => void;
  file: (open: OpenProgram, next: NextProgram) => boolean;
  clear: () => void;
};

let active: Tab;
/** What every tab will be told, in one order: the browser's own copy is the sum of it. */
let store: Map<string, string>;
let tabs: Tab[];

const inTab = <T,>(tab: Tab, what: () => T): T => {
  const before = active;
  active = tab;
  try {
    return what();
  } finally {
    active = before;
  }
};
const write = (key: string, now: string | null) => {
  const was = active.view.get(key) ?? null;
  if (was === now) return;
  if (now === null) active.view.delete(key);
  else active.view.set(key, now);
  active.underWay.set(key, (active.underWay.get(key) ?? 0) + 1);
  active.sent.push({ from: active.id, key, was, now });
};
const storage = {
  getItem: (key: string) => active.view.get(key) ?? null,
  setItem: (key: string, value: string) => write(key, value),
  removeItem: (key: string) => write(key, null),
};
/** The browser takes a tab's next write, and puts it on its way to all of them. */
const send = (tab: Tab) => {
  const change = tab.sent.shift();
  if (!change) return;
  const was = store.get(change.key) ?? null;
  if (change.now === null) store.delete(change.key);
  else store.set(change.key, change.now);
  for (const to of tabs) to.heard.push({ ...change, was });
};
const hear = (tab: Tab) => {
  const change = tab.heard.shift();
  if (!change) return;
  const { from, key, was, now } = change;
  if (from === tab.id) {
    tab.underWay.set(key, tab.underWay.get(key)! - 1);
    return;
  }
  if (!tab.underWay.get(key)) {
    if (now === null) tab.view.delete(key);
    else tab.view.set(key, now);
  }
  tell(tab, "storage", new StorageEvent("storage", { key, oldValue: was, newValue: now }));
};
const tell = (tab: Tab, type: string, event = new Event(type)) =>
  inTab(tab, () => act(() => tab.listeners.filter(([t]) => t === type).forEach(([, listener]) => listener(event))));

async function openTab(id: number, open: OpenProgram): Promise<Tab> {
  vi.resetModules();
  const { useAutoSave, useRecentPrograms } = await import("@/lib/playground/auto-save");
  const { followOtherTabs } = await import("@/lib/playground/two-tabs");
  const tab: Tab = {
    id,
    view: new Map(store),
    underWay: new Map(),
    sent: [],
    heard: [],
    listeners: [],
    open: { ...open, typed: false },
    show: () => {},
    file: () => false,
    clear: () => {},
  };
  inTab(tab, () => {
    const { result, rerender } = renderHook(
      ({ body, files, typed }: Tab["open"]) => {
        const withTheirs = useAutoSave(body, true, typed, files);
        return useRecentPrograms(true, withTheirs);
      },
      { initialProps: tab.open },
    );
    followOtherTabs();
    tab.show = (next, typed = false) => {
      tab.open = { ...next, typed };
      inTab(tab, () => rerender(tab.open));
    };
    tab.file = (was, next) => {
      let fits = false;
      inTab(tab, () => act(() => void (fits = result.current.push(was.body, was.body, { ...was, kept: true }, next))));
      return fits;
    };
    tab.clear = () => inTab(tab, () => act(() => result.current.clear()));
  });
  return tab;
}

beforeEach(() => {
  vi.useFakeTimers();
  store = new Map();
  vi.spyOn(window, "localStorage", "get").mockImplementation(() => storage as unknown as Storage);
  const own = ["storage", "pagehide", "visibilitychange", "aarch64-playground:stored-change"];
  for (const target of [window, document]) {
    const real = target.addEventListener.bind(target);
    vi.spyOn(target, "addEventListener").mockImplementation((type: string, listener: unknown, options?: unknown) => {
      if (own.includes(type)) active.listeners.push([type, listener as Listener]);
      else real(type, listener as Listener, options as boolean);
    });
  }
  const dispatch = window.dispatchEvent.bind(window);
  vi.spyOn(window, "dispatchEvent").mockImplementation((event) => {
    if (!own.includes(event.type)) return dispatch(event);
    active.listeners.filter(([type]) => type === event.type).forEach(([, listener]) => listener(event));
    return true;
  });
  // A timer runs in the tab that set it.
  const later = globalThis.setTimeout;
  vi.stubGlobal("setTimeout", (what: () => void, ms?: number) => {
    const tab = active;
    return later(() => (tab ? inTab(tab, what) : what()), ms);
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** mulberry32: the same steps for the same seed. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const program = (mark: string, helper = true): OpenProgram => ({
  body: `// ${mark}\nmain: ret\n`,
  files: helper ? [{ name: "h.s", body: `// ${mark} too\n` }] : [],
});
const marksIn = (text: string) => new Set(text.match(/M\d+/g) ?? []);
const everything = () => Object.values(KEY).map((key) => store.get(key) ?? "").join();

/** Programs in the list that nobody had: one's main.asm beside another's file. */
const mixedInList = () =>
  (JSON.parse(store.get(KEY.recent) ?? "[]") as OpenProgram[])
    .filter((e) => [...marksIn(e.body)].slice(-1)[0] !== [...marksIn(JSON.stringify(e.files))][0])
    .map((e) => `${e.body}${JSON.stringify(e.files)}`);

type Act = "type" | "load" | "back" | "leave" | "clear";
const next = (program: OpenProgram) => ({ source: program.body, files: program.files, kept: false }) as NextProgram;

/** A tab does what the page does: a load files the program it replaces, and its own is saved half a second later. */
function doIn(tab: Tab, what: Act, mark: string) {
  if (what === "type") tab.show({ ...tab.open, body: `// ${mark}\n${tab.open.body}` }, true);
  else if (what === "load" || what === "back") {
    const to = program(mark);
    tab.file(tab.open, next(to));
    tab.show(to);
    tab.brought = mark;
  } else if (what === "leave") tell(tab, "pagehide");
  else tab.clear();
}

/** Lets the writes travel for `ms`, each a few milliseconds behind, in an order nobody can count on. */
async function pass(ms: number, random: () => number) {
  for (let gone = 0; gone < ms; gone += 4) {
    for (const tab of tabs) {
      while (random() < 0.5 && tab.sent.length > 0) send(tab);
      while (random() < 0.5 && tab.heard.length > 0) hear(tab);
    }
    await act(() => vi.advanceTimersByTimeAsync(4));
  }
}
async function settle() {
  await pass(1200, () => 0.4);
  for (let left = 50; tabs.some((tab) => tab.sent.length + tab.heard.length > 0); left--) {
    if (left === 0) throw new Error("the tabs never stop answering each other");
    await pass(8, () => 0.4);
  }
}

it.each([1, 2])("lists no program of another tab's write that it has %i keys of when it saves", async (sent) => {
  const start = program("M0");
  store.set(KEY.current, start.body);
  store.set(KEY.files, JSON.stringify(start.files));
  tabs = [await openTab(0, start), await openTab(1, start)];
  doIn(tabs[1], "load", "M1");
  await pass(20, () => 0.4);
  doIn(tabs[0], "load", "M2");
  await pass(476, () => 0.4);
  // Tab 1 saves M1, and what tab 0 sees of it when it saves M2 is only the first of the write.
  await act(() => vi.advanceTimersByTimeAsync(8));
  expect(tabs[1].sent.length).toBeGreaterThan(sent);
  for (let n = 0; n < sent; n++) send(tabs[1]);
  for (let n = 0; n < sent; n++) hear(tabs[0]);
  await act(() => vi.advanceTimersByTimeAsync(20));
  await settle();
  expect(mixedInList()).toEqual([]);
  expect([...marksIn(everything())].sort()).toEqual(["M0", "M1", "M2"]);
});

it.each([0, 1])("keeps a list cleared that the other tab writes to in the same moment, tab %i clearing", async (cleaner) => {
  const start = program("M0");
  store.set(KEY.current, start.body);
  store.set(KEY.files, JSON.stringify(start.files));
  const listed = ["M1", "M2", "M3"].map((mark, i) => ({ id: mark, name: mark, ...program(mark), savedAt: 3 - i, kept: true }));
  store.set(KEY.recent, JSON.stringify(listed));
  tabs = [await openTab(0, start), await openTab(1, start)];
  // Neither has heard of the other's write, and the writes of tab 1 land last.
  doIn(tabs[cleaner], "clear", "");
  doIn(tabs[1 - cleaner], "load", "M4");
  await settle();
  expect([...marksIn(store.get(KEY.recent)!)]).toEqual(["M0"]);
  expect([...marksIn(store.get(KEY.current)!)]).toEqual(["M4"]);
});

it("follows the others once, though the page asks for it each time the playground opens", async () => {
  const tab = await openTab(0, program("M0"));
  const followers = tab.listeners.length;
  const { followOtherTabs } = await import("@/lib/playground/two-tabs");
  inTab(tab, followOtherTabs);
  expect(tab.listeners).toHaveLength(followers);
});

/** Whether the store has one program's main.asm beside another's file, as between the two halves of a write. */
const isHalf = () => [...marksIn(store.get(KEY.current)!)].slice(-1)[0] !== [...marksIn(store.get(KEY.files)!)][0];

const seeds = Array.from({ length: Number(SEEDS) }, (_, i) => Number(FROM) + i);
it.each([
  ...seeds.map((seed) => ({ seed, opens: false, name: `walk ${seed}` })),
  ...seeds.map((seed) => ({ seed, opens: true, name: `walk ${seed}, in which tabs open` })),
])("loses nothing in $name", async ({ seed, opens }) => {
  const random = dice(seed);
  // The writes' own ids too, or a walk would not be the same twice.
  vi.spyOn(Math, "random").mockImplementation(dice(seed + 0.5));
  const one = <T,>(all: T[]) => all[Math.floor(random() * all.length)];
  let count = 0;
  const start = program("M0");
  store.set(KEY.current, start.body);
  store.set(KEY.files, JSON.stringify(start.files));
  tabs = [];
  const many = opens ? 2 : Number(process.env.TABS) || one([2, 2, 3]);
  let opened = 0;
  while (opened < (opens ? 1 : many)) tabs.push(await openTab(opened++, start));
  const log: string[] = [];
  /** A tab opens while another's writes are on their way: by a link, or with what was saved last. */
  const openAnother = async () => {
    for (let left = 9; isHalf() && left > 0; left--) tabs.forEach(send);
    if (isHalf()) return;
    const tab = await openTab(opened++, { body: store.get(KEY.current)!, files: JSON.parse(store.get(KEY.files)!) });
    tabs.push(tab);
    if (random() < 0.6) doIn(tab, "load", `M${++count}`);
    log.push(`${tab.id} opens${tab.brought ? ` with ${tab.brought}` : ""}`);
  };
  // Brought in by a tab that closed before it was saved: nobody typed it, so leaving does not save it.
  const unsaved = new Set<string>();
  for (let round = 0; round < 4; round++) {
    // Every tab does one thing, all within a few milliseconds of each other.
    for (const tab of tabs) {
      const what = one<Act>(["type", "type", "load", "load", "back"]);
      // Back to an earlier one, which can leave the list as it is.
      const mark = `M${what === "back" ? Math.floor(random() * (count + 1)) : ++count}`;
      log.push(`${tab.id} ${what} ${mark}`);
      doIn(tab, what, mark);
      if (random() < 0.5) doIn(tab, "leave", "");
      await pass(one([0, 0, 4, 12, 40]), random);
    }
    if (opens && tabs.length < many) {
      await openAnother();
      await pass(one([0, 0, 4, 12, 40, 480]), random);
    }
    // Sometimes the next acts come while the tabs still count these writes as being on their way.
    if (round < 3 && random() < 0.5) {
      await pass(one([300, 620, 800]), () => 0.4);
      continue;
    }
    if (random() < 0.3 && tabs.length > 1) {
      // Its last writes are out, and it hears nothing more.
      const [gone] = tabs.splice(tabs.indexOf(one(tabs)), 1);
      log.push(`${gone.id} closes`);
      if (!gone.open.typed && gone.brought) unsaved.add(gone.brought);
      doIn(gone, "leave", "");
      while (gone.sent.length > 0) send(gone);
      gone.listeners.length = 0;
    }
    await settle();
    const [has, owed] = [marksIn(everything()), Array.from({ length: count + 1 }, (_, i) => `M${i}`)];
    expect(owed.filter((mark) => !has.has(mark) && !unsaved.has(mark)), `${log.join(", ")}\n${[...store].join("\n")}`).toEqual([]);
    // Of two tabs, one's main.asm never stays beside the other's files.
    const [oldest] = [...marksIn(store.get(KEY.current)!)].slice(-1);
    if (many === 2) expect([...marksIn(store.get(KEY.files)!)], log.join(", ")).toEqual([oldest]);
    if (many === 2) expect(mixedInList(), log.join(", ")).toEqual([]);
  }
  // Cleared in one tab, long after the last of it: it stays cleared, whatever is typed in the others then.
  const cleaner = one(tabs);
  const cleared = marksIn(store.get(KEY.recent) ?? "[]");
  // The saved program is listed once a tab saves over it, a closed tab's too.
  const saved = store.get(KEY.current);
  doIn(cleaner, "clear", "");
  await pass(one([20, 200]), random);
  for (const tab of tabs) doIn(tab, "type", `M${++count}`);
  await settle();
  const open = marksIn(tabs.map((tab) => tab.open.body).join() + saved + store.get(KEY.current));
  const back = [...marksIn(store.get(KEY.recent) ?? "[]")].filter((mark) => cleared.has(mark) && !open.has(mark));
  expect(back, `${log.join(", ")}, ${cleaner.id} clears`).toEqual([]);
});
