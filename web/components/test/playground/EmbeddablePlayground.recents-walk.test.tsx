// A student at random: everything they type carries a mark, and after every
// step each mark not deleted since is on screen or in the stored recent list.
// A full store may take one, but only with the oldest program, and never one
// the page has just filed or said is under recent: that it must ask about
// before it replaces anything. WALKS=300 FROM=1000 runs more of them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, type ReactNode } from "react";

const editorProps = vi.hoisted(() => ({
  current: null as null | {
    value: string;
    path?: string;
    onChange: (value: string, typed?: boolean, undone?: boolean) => void;
    onDropFile: (text: string, name: string) => void;
  },
}));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: NonNullable<typeof editorProps.current>) => {
    editorProps.current = props;
    return <div data-testid="editor" />;
  },
}));
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
// The machine's half of the page has no part in this, and drawing it is most of a step's time.
vi.mock("@/components/playground/FullLayout", async (original) => ({
  ...(await original<typeof import("@/components/playground/FullLayout")>()),
  FullLayout: ({ editor }: { editor: ReactNode }) => <div>{editor}</div>,
}));
vi.mock("@/components/playground/use-debug-panes", () => ({ useDebugPanes: () => ({}) }));
vi.mock("@/components/playground/Toolbar", () => ({ Toolbar: () => null }));
vi.mock("@/components/playground/ExampleLoader", () => ({ ExampleLoader: () => null }));
vi.mock("@/components/playground/lazy-panels", () => ({
  InstructionView: () => null,
  InterfaceWalkthrough: () => null,
  ReplayScrubber: () => null,
  TutorialRunner: () => null,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), show: vi.fn(), info: vi.fn() }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));
const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));

import { EmbeddablePlayground, type EmbeddablePlaygroundHandle } from "@/components/playground/EmbeddablePlayground";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import { leaveRoomFor } from "@/lib/test/playground/helpers/limit-storage";

const KEY = {
  current: "aarch64-playground:auto-save:current",
  files: "aarch64-playground:multi-files",
  recent: "aarch64-playground:auto-save:recent",
};
const NO_ROOM = "no copy can be saved";
const read = (key: keyof typeof KEY) => JSON.parse(window.localStorage.getItem(KEY[key]) ?? "null");
const mount = () => {
  const ref = createRef<EmbeddablePlaygroundHandle>();
  render(
    <EmbeddablePlayground ref={ref} chrome="full" startSource={window.localStorage.getItem(KEY.current) ?? ""} />,
  );
  return ref;
};

type Program = { body: string; files: { name: string; body: string }[]; kept?: boolean; savedAt?: number };
// Each of the five fails when some part of the rule is taken out.
const { WALKS, FROM = "1" } = process.env;
const SEEDS = WALKS ? Array.from({ length: Number(WALKS) }, (_, i) => Number(FROM) + i) : [1, 2, 7, 9, 9127];
const STEPS = 40;

/** mulberry32: the same steps for the same seed. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const texts = ({ body, files }: Program) => [body, ...(files ?? []).map((f) => f.body)];
const marks = (text: string) => text.match(/T\d+;/g) ?? [];
// By selector: finding by role reads the whole page, a dozen times slower.
const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
const press = (selector: string) => void fireEvent.click(at(selector));
const menu = () => {
  if (!at('[role="option"]')) press('[aria-label="load recent program"]');
  return [...document.querySelectorAll('[role="option"]')];
};
/** Every file of `a` is in `b`, by name and text. */
const whole = (a: Program, b: Program) =>
  (a.body.trim() === "" || a.body === b.body) &&
  a.files.every((f) => b.files.some((g) => g.name === f.name && g.body === f.body));
/** The same, but for a new file nobody wrote in. */
const within = (a: Program, b: Program) =>
  whole({ ...a, files: a.files.filter((f) => f.body !== `// ${f.name}\n`) }, b);

async function walk(seed: number, room: number | null) {
  const random = dice(seed);
  const one = <T,>(all: T[]) => all[Math.floor(random() * all.length)];
  let count = 0;
  // Every mark typed and not deleted since.
  const owed = new Set<string>();
  const typed = () => {
    const mark = `T${count++};`;
    owed.add(mark);
    return `// ${mark}\n`;
  };
  const text = (label = "main") => `// ${label} ${seed}.${count++}\n${label}: ret\n${"// pad\n".repeat(one([1, 1, 20]))}`;
  const list = () => ((read("recent") ?? []) as Program[]).map((e) => ({ ...e, files: e.files ?? [] }));
  const saved = (): Program => ({ body: window.localStorage.getItem(KEY.current) ?? "", files: read("files") ?? [] });
  const log: string[] = [];
  const must = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`seed ${seed}, room ${room}: ${what}\n  after ${log.join(", ")}`);
  };

  window.localStorage.clear();
  window.localStorage.setItem(KEY.current, typed() + text());
  const beside = random() < 0.7 ? [{ name: "a.s", body: typed() + text("a") }] : [];
  window.localStorage.setItem(KEY.files, JSON.stringify(beside));
  const used = () => Object.entries(window.localStorage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const capacity = room === null ? Infinity : used() + room;
  if (room !== null) leaveRoomFor(room);
  /** Whether `open` fits in the store beside nothing but the program last replaced. */
  const canSave = (open: Program) => {
    const newest = list().filter((e) => e.kept && !whole(e, open)).slice(0, 1);
    const now = [saved().body, JSON.stringify(saved().files), window.localStorage.getItem(KEY.recent) ?? ""];
    const then = [open.body, JSON.stringify(open.files), JSON.stringify(newest)];
    return used() - now.join("").length + then.join("").length <= capacity;
  };
  let answer = true;
  const asked: string[] = [];
  vi.spyOn(window, "confirm").mockImplementation((question) => {
    asked.push(question!);
    return answer;
  });

  let handle = mount().current!;
  const screen_ = (): Program => ({ body: handle.getSource(), files: handle.getFiles() });
  // The site's own program, for as long as nobody changes it.
  let site: Program | null = null;
  // Opened from what the menu lists but the store had no room for, and not saved yet.
  let unsaved = false;
  // What the editor could undo in each file, as Monaco keeps it, and whether a load made the change.
  let undo = new Map<string, { was: string; load: boolean }[]>();
  let seen = new Map<string, string>();
  const look = (load: boolean) => {
    const { path = "", value } = editorProps.current!;
    const was = seen.get(path);
    if (was !== undefined && was !== value) undo.set(path, [...(undo.get(path) ?? []), { was, load }]);
    seen.set(path, value);
  };
  look(true);
  const change = (value: string, undone = false) => act(() => editorProps.current!.onChange(value, true, undone));
  const forget = (from: string, to = "") => marks(from).forEach((m) => !to.includes(m) && owed.delete(m));
  const openTab = (name: string) => {
    const tabs = [...document.querySelectorAll('[aria-label="source files"] button')];
    fireEvent.click(tabs.find((button) => button.textContent === name)!);
  };

  /** Nothing typed is gone, and what a full store took from the list as it was `before` was what may go first. */
  const settle = (before: Program[], where: Program) => {
    const now = list();
    const newest = now.find((n) => n.kept);
    // A program that has all of a newer one stands in its place.
    const age = (n: Program) => before.findIndex((b) => within(b, n));
    for (const [i, e] of before.entries()) {
      if (!e.kept || within(e, saved()) || now.some((n) => within(e, n))) continue;
      const gone = `program ${i} of ${before.length} (${marks(texts(e).join())})`;
      must(room !== null, `${gone} left a list with room`);
      for (const n of now.filter((n) => before.some((b) => b.savedAt === n.savedAt && whole(b, n)))) {
        must(!n.kept || age(n) < i, `${gone} went before an older one, ${age(n)}`);
        must(!!n.kept, `${gone} went before a version`);
        const spare = whole(n, saved()) || (n !== newest && now.some((other) => other !== n && whole(n, other)));
        must(!spare, `${gone} went before a copy, ${age(n)}`);
      }
      texts(e).forEach((t) => forget(t, JSON.stringify([where, now])));
    }
    const all = JSON.stringify([where, now]);
    for (const m of owed) must(all.includes(m), `${m} is nowhere`);
  };

  /** Runs what replaces the open program, and holds the page to what it says of it. */
  const replace = async (go: () => void | Promise<void>, gives?: Program) => {
    const before = screen_();
    const stored = JSON.stringify([saved(), list()]);
    const questions = asked.length;
    await go();
    await act(async () => {});
    const question = asked.length > questions ? asked.at(-1)! : "";
    if (question && !answer) {
      must(JSON.stringify(screen_()) === JSON.stringify(before), `a no changed the program: ${question}`);
      must(JSON.stringify([saved(), list()]) === stored, `a no changed what is stored: ${question}`);
      return "no";
    }
    const now = screen_();
    if (gives) must(within(gives, now) && within(now, gives), "the program did not open whole");
    if (question.includes(NO_ROOM)) {
      // A version of it may still be listed, and is no promise.
      texts(before).forEach((t) => forget(t, JSON.stringify([now, list().filter((e) => e.kept)])));
      return "no copy";
    }
    const fromSite = site !== null && within(before, site) && within(site, before);
    must(fromSite || within(before, now) || list().some((e) => within(before, e)), "the program before is not listed");
    return "";
  };

  const steps: Record<string, () => unknown> = {
    type: () => change(typed() + editorProps.current!.value),
    "type in a file": () => {
      const files = screen_().files;
      if (files.length === 0) return null;
      openTab(one(files).name);
      look(true);
      change(typed() + editorProps.current!.value);
    },
    erase: () => {
      const { value } = editorProps.current!;
      const next = value.replace(/^\/\/ T\d+;\n/, "");
      if (next === value) return null;
      change(next);
      forget(value, next);
    },
    undo: () => {
      const { path = "", value } = editorProps.current!;
      const step = undo.get(path)?.pop();
      if (!step) return null;
      seen.set(path, step.was);
      change(step.was, true);
      if (!step.load) forget(value, step.was);
      // With no room for it, the page still lists what the undo took away, and cannot ask first.
      else if (menu().length - 1 > list().length) forget(value, JSON.stringify([screen_(), list()]));
      return step.load ? "a load" : "";
    },
    main: () => openTab("main.asm"),
    link: async () => {
      const next = { body: text(), files: random() < 0.5 ? [{ name: one(["a.s", "x.s"]), body: text("x") }] : [] };
      const got = await replace(() => act(() => handle.loadProgram({ source: next.body, files: next.files })), next);
      if (got !== "no") site = null;
      return got;
    },
    "the same main.asm": async () => {
      const next = { body: screen_().body, files: [{ name: "a.s", body: text("a") }] };
      const got = await replace(() => act(() => handle.loadProgram({ source: next.body, files: next.files })), next);
      if (got !== "no") site = null;
      return got;
    },
    example: async () => {
      const next = { body: `// example ${one([1, 2, 3])}\nmain: ret\n`, files: [] };
      const got = await replace(() => act(() => handle.loadProgram({ source: next.body, site: true })), next);
      if (got !== "no") site = next;
      return got;
    },
    recent: async () => {
      const all = list();
      const options = menu().slice(0, -1);
      if (options.length === 0) return null;
      const option = one(options);
      // In a store with room the menu is the stored list. In a full one it also has what found no room.
      const gives = room === null ? all[options.indexOf(option)] : undefined;
      const got = await replace(() => void fireEvent.pointerDown(option), gives);
      if (got !== "no") site = null;
      if (got !== "no") unsaved = !all.some((e) => whole(screen_(), e));
      return `${option.textContent} ${got}`;
    },
    remove: async () => {
      const { files } = screen_();
      if (files.length === 0) return null;
      const { name } = one(files);
      return `${name} ${await replace(() => press(`[aria-label="remove ${name}"]`))}`;
    },
    add: () => {
      fireEvent.change(at('[aria-label="new file name"]'), { target: { value: `n${count++}.s` } });
      press('[aria-label="add file"]');
    },
    drop: () => {
      const label = at('[aria-label="source files"] [aria-current]').textContent!.split(".")[0];
      return replace(() => act(() => editorProps.current!.onDropFile(text(label), "dropped.s")));
    },
    import: () =>
      replace(async () => {
        const input = document.querySelector<HTMLInputElement>('input[type="file"][data-import-input]')!;
        const files = [new File([text()], "main.s"), new File([text("a")], "a.s")].slice(0, one([1, 2]));
        fireEvent.change(input, { target: { files } });
        await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
      }),
    assemble: () => act(async () => void (await handle.assemble())),
    "assemble eleven versions": async () => {
      for (let i = 0; i < 11; i++) {
        change(typed() + editorProps.current!.value);
        look(false);
        await steps.assemble();
      }
    },
    clear: () => {
      const options = random() < 0.3 ? menu() : [];
      if (options.length === 0) return null;
      fireEvent.pointerDown(options.at(-1)!);
      if (list().length > 0) return "no";
      forget([...owed].join(" "), JSON.stringify(screen_()));
    },
    reload: async () => {
      const before = list();
      const shown = screen_();
      const lost = unsaved || !canSave(shown);
      cleanup();
      // Typed, and no room for it even so: it is on screen until the page goes.
      if (lost) texts(shown).forEach((t) => forget(t, JSON.stringify([saved(), before])));
      settle(before, saved());
      handle = mount().current!;
      [site, undo, seen] = [null, new Map(), new Map()];
    },
    "say no": () => String((answer = !answer)),
    wait: () => act(() => void vi.advanceTimersByTime(600)),
  };
  // What a student tends to do next, and where the list has lost work before.
  const then: Record<string, string[]> = {
    type: ["reload", "recent", "example"],
    assemble: ["remove", "remove", "recent"],
    remove: ["assemble", "assemble eleven versions", "recent"],
    recent: ["recent", "undo", "reload"],
  };
  const often = { type: 5, "type in a file": 3, recent: 4, remove: 3, link: 3, example: 2, assemble: 5, undo: 2, wait: 2 };
  const bag = Object.keys(steps).flatMap((name) => Array<string>(often[name as keyof typeof often] ?? 1).fill(name));

  let name = "";
  for (let step = 0; step < STEPS; step++) {
    name = random() < 0.4 ? one(then[name] ?? bag) : one(bag);
    let before = list();
    log.push(name);
    const got = await steps[name]();
    if (got === null) {
      log.pop();
      continue;
    }
    if (got) log.push(`${log.pop()} (${String(got).trim()})`);
    look(!/^type|^erase/.test(name));
    for (const later of [false, true]) {
      if (later) {
        if (random() < 0.5) break;
        act(() => void vi.advanceTimersByTime(600));
        unsaved = false;
      } else act(() => void vi.advanceTimersByTime(2));
      settle(name === "clear" ? [] : before, screen_());
      before = list();
    }
  }
  cleanup();
  vi.restoreAllMocks();
  if (WALKS) console.log(`seed ${seed}, room ${room}, ${asked.length} questions, ${list().length} listed: ${log.join(", ")}`);
}

beforeEach(async () => {
  useEmulatorMock.mockReturnValue(makeHub());
  // The surface loads once, and the page then mounts at once, so the clock can stand still.
  mount();
  await screen.findByRole("group", { name: "source files" });
  cleanup();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  window.localStorage.clear();
});

describe("what the student typed", () => {
  it.each([null, 6000, 1200, 200])("is on screen or in the list, with room for %s more characters", async (room) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    for (const seed of SEEDS) await walk(seed, room);
    expect(document.querySelector("[data-testid=editor]")).toBeNull();
  }, 30_000 + SEEDS.length * 5_000);
});
