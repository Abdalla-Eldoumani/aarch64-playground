// A student at random, in one tab or two: everything they type carries a mark,
// and after every step each mark not deleted since is on screen or in the
// store. A program of theirs may leave the list only for the reasons and in
// the order lib/playground/saved-work.ts gives, and only when the store would
// not have taken it. WALKS=300 FROM=1000 runs more of them, ROOM=1200 one room.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, type ReactNode } from "react";

type EditorProps = {
  value: string;
  path?: string;
  onChange: (value: string, typed?: boolean, undone?: boolean) => void;
  onDropFile: (text: string, name: string) => void;
};
/** The editor of each tab, by the number on the box the tab is drawn in. */
const editors = vi.hoisted(() => ({}) as Record<string, EditorProps>);
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: EditorProps) => (
    <div
      data-testid="editor"
      ref={(node) => {
        const tab = node?.closest("[data-tab]")?.getAttribute("data-tab");
        if (tab) editors[tab] = props;
      }}
    />
  ),
}));
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
// The machine's half of the page has no part in this, and drawing it is most of a step's time.
vi.mock("@/components/playground/FullLayout", async (original) => ({
  ...(await original<typeof import("@/components/playground/FullLayout")>()),
  FullLayout: ({ tools, editor }: { tools: ReactNode; editor: ReactNode }) => (
    <div>
      {tools}
      {editor}
    </div>
  ),
}));
vi.mock("@/components/playground/use-debug-panes", () => ({ useDebugPanes: () => ({}) }));
vi.mock("@/components/playground/Toolbar", () => ({ Toolbar: () => null }));
vi.mock("@/components/playground/ExampleLoader", () => ({ ExampleLoader: () => null }));
vi.mock("@/components/playground/lazy-panels", () => ({
  InstructionView: () => null,
  StepsList: () => null,
  InterfaceWalkthrough: () => null,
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
import { listText, storedList, type StoredProgram } from "@/lib/test/playground/helpers/stored-list";

const KEY = {
  current: "aarch64-playground:auto-save:current",
  files: "aarch64-playground:multi-files",
  recent: "aarch64-playground:auto-save:recent",
};
const NO_ROOM = "no copy can be saved";
const get = (key: keyof typeof KEY) => window.localStorage.getItem(KEY[key]) ?? "";

type Program = Pick<StoredProgram, "body" | "files">;
const { WALKS, FROM = "1", ROOM } = process.env;
// Each fails when some part of the rule is taken out.
const SEEDS = WALKS ? Array.from({ length: Number(WALKS) }, (_, i) => Number(FROM) + i) : [4, 10, 11, 12, 35];
const ROOMS = ROOM ? [Number(ROOM)] : [null, 6000, 1200, 200];
const STEPS = 40;

/** Three small ones, one long file, and two of four files that are long beside what the student types. */
const helper = (example: number, n: number) => ({
  name: `h${n}.s`,
  body: `// example ${example}, file ${n}\n${`h${n}: ret // the site's\n`.repeat(60)}`,
});
const EXAMPLES: (Program & { stem: string })[] = [1, 2, 3, 4, 5, 6].map((n) => ({
  stem: `example-${n}`,
  body: `// example ${n}\nmain: ret\n${n === 4 ? "// the site's\n".repeat(150) : ""}`,
  files: n > 4 ? [1, 2, 3].map((file) => helper(n, file)) : [],
}));

/** mulberry32: the same steps for the same seed. */
const dice = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const texts = ({ body, files }: Program) => [body, ...files.map((f) => f.body)];
const marks = (text: string) => text.match(/T\d+;/g) ?? [];
// By selector: finding by role reads the whole page, a dozen times slower.
const at = (selector: string) => document.querySelector<HTMLElement>(selector)!;
/** Every file of `a` is in `b`, by name and text. */
const whole = (a: Program, b: Program) =>
  (a.body.trim() === "" || a.body === b.body) &&
  a.files.every((f) => b.files.some((g) => g.name === f.name && g.body === f.body));
const same = (a: Program, b: Program) => whole(a, b) && whole(b, a);
/** The same as whole, but for a new file nobody wrote in. */
const within = (a: Program, b: Program) =>
  whole({ ...a, files: a.files.filter((f) => f.body !== `// ${f.name}\n`) }, b);

type Tab = {
  id: number;
  box: HTMLElement;
  handle: EmbeddablePlaygroundHandle;
  close: () => void;
  /** The example as it was opened, for as long as this tab knows where the program came from. */
  site: Program | null;
  /** Reopened with the text of an example, which the page may or may not know it for. */
  maybe: Program | null;
  stem?: string;
  /** The saved program as this tab last read or wrote it: older than what it shows, or the same. */
  mine: Program;
  /** Typed and not saved yet, or brought in by a load and not saved yet. */
  pending: boolean;
  loaded: boolean;
  /** Opened from what the menu lists but the store had no room for, and not saved yet. */
  unstored: boolean;
  /** On screen by an undo, which costs no other program, for as long as nothing else is typed or loaded. */
  undone: boolean;
  /** What the undo took away and the list had no room for: it stays saved for as long. */
  held: string;
  /** What the editor could undo in each file, as Monaco keeps it, and whether a load made the change. */
  undo: Map<string, { was: string; load: boolean }[]>;
  seen: Map<string, string>;
};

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
  const saved = (): Program => ({ body: get("current"), files: JSON.parse(get("files") || "[]") });
  const log: string[] = [];
  const must = (ok: boolean, what: string) => {
    if (!ok) throw new Error(`seed ${seed}, room ${room}: ${what}\n  after ${log.join(", ")}\n${dump()}`);
  };

  /** A program in a few words, for a walk that fails. */
  const brief = (p: StoredProgram) =>
    `${marks(p.body).slice(0, 3).join("") || p.body.slice(3).split("\n")[0]}${p.files.map((f) => `+${f.name}:${marks(f.body).join("")}`).join("")}` +
    `${p.stem ? ` of ${p.stem}` : ""}${p.kept ? "*" : ""}${p.site ? "=" : ""}${p.turn ? "~" : ""}`;
  let earlier: StoredProgram[] = [];
  const dump = () =>
    `  before: ${earlier.map(brief).join(" | ")}\n  now: ${storedList().map(brief).join(" | ")}\n  saved: ${brief(saved())}\n` +
    `  on screen: ${tabs.map((t) => (t ? brief({ ...screenOf(t), stem: t.stem, site: isSites(t) }) : "closed")).join(" | ")}`;

  window.localStorage.clear();
  window.localStorage.setItem(KEY.current, typed() + text());
  const beside = random() < 0.7 ? [{ name: "a.s", body: typed() + text("a") }] : [];
  window.localStorage.setItem(KEY.files, JSON.stringify(beside));
  const used = () => Object.entries(window.localStorage).reduce((sum, [key, value]) => sum + key.length + value.length, 0);
  const capacity = room === null ? Infinity : used() + room;
  if (room !== null) leaveRoomFor(room);
  /** Whether the store takes `open` as the open program beside exactly `list`, with `spare` left over. */
  const takes = (open: Program, list: StoredProgram[], spare = 0) => {
    const now = [get("current"), get("files"), get("recent")].join("").length;
    const then = [open.body, JSON.stringify(open.files), listText(list)].join("").length;
    return used() - now + then + spare <= capacity;
  };
  const asEntry = (open: Program): StoredProgram => ({ ...open, name: open.body.slice(0, 48), savedAt: Date.now(), kept: true });

  let answer = true;
  const asked: string[] = [];
  vi.spyOn(window, "confirm").mockImplementation((question) => {
    asked.push(question!);
    return answer;
  });

  const open = (id: number, link?: Program): Tab => {
    const box = document.body.appendChild(document.createElement("div"));
    box.dataset.tab = `${id}`;
    const ref = createRef<EmbeddablePlaygroundHandle>();
    const start = link ? { startSource: link.body, startFiles: link.files, fromShare: true } : { startSource: get("current") };
    const { unmount } = render(<EmbeddablePlayground ref={ref} chrome="full" {...start} />, { container: box });
    const close = () => {
      unmount();
      box.remove();
    };
    const flags = { maybe: null, pending: false, loaded: false, unstored: false, undone: false, held: "" };
    return { id, box, handle: ref.current!, close, site: null, mine: saved(), ...flags, undo: new Map(), seen: new Map() };
  };
  const tabs: (Tab | null)[] = [open(0), null];
  let tab = tabs[0]!;
  /** What was replaced or assembled, with the example it came from: the page still knows that when the store had no room. */
  const filed: Pick<StoredProgram, "body" | "files" | "stem">[] = [];
  // What the saved program came from.
  let origin: { site: boolean; stem?: string } = { site: false };
  const editor = () => editors[tab.id];
  const screenOf = ({ handle }: Tab): Program => ({ body: handle.getSource(), files: handle.getFiles() });
  const shown = () => screenOf(tab);
  const screens = () => tabs.flatMap((t) => (t ? [screenOf(t)] : []));
  /** Nothing of the student's is in it, and the page can know that. */
  const isSites = (t: Tab) => t.site !== null && whole(screenOf(t), t.site);
  const mayBeSites = (t: Tab) => isSites(t) || (t.maybe !== null && whole(screenOf(t), t.maybe));
  const inTab = (selector: string) => tab.box.querySelector<HTMLElement>(selector)!;
  const press = (selector: string) => void fireEvent.click(inTab(selector));
  const menu = () => {
    if (!at('[role="option"]')) press('[aria-label="load recent program"]');
    return [...document.querySelectorAll('[role="option"]')];
  };
  const look = (load: boolean) => {
    const { path = "", value } = editor();
    const was = tab.seen.get(path);
    if (was !== undefined && was !== value) tab.undo.set(path, [...(tab.undo.get(path) ?? []), { was, load }]);
    tab.seen.set(path, value);
  };
  look(true);
  const letGo = () => {
    forget(tab.held, JSON.stringify([screens(), storedList().filter((e) => e.kept)]));
    Object.assign(tab, { undone: false, held: "" });
  };
  const change = (value: string, undone = false) => {
    if (undone) tab.undone = true;
    else {
      tab.pending = true;
      letGo();
    }
    act(() => editor().onChange(value, true, undone));
  };
  const forget = (from: string, to = "") => marks(from).forEach((m) => !to.includes(m) && owed.delete(m));
  const openTab = (name: string) => {
    const buttons = [...tab.box.querySelectorAll('[aria-label="source files"] button')];
    fireEvent.click(buttons.find((button) => button.textContent === name)!);
  };

  /**
   * Nothing typed is gone, and what a full store took from the list as it was `before` is what had to go, for
   * something that may cost the student a program: one of theirs that was replaced, or what they typed.
   */
  const settle = (before: StoredProgram[], was: Program, mayCost: boolean) => {
    earlier = before;
    const { mine } = tab;
    const now = storedList();
    const open = saved();
    const isOld = (n: StoredProgram) => before.some((b) => b.savedAt === n.savedAt && whole(b, n));
    const newest = now.find((n) => n.kept);
    // One that is whole in another goes first, unless it was listed last, and an older one that holds it takes its place.
    const holder = (e: StoredProgram) =>
      whole(e, open) || (newest && same(e, newest)) ? undefined : before.find((other) => other !== e && other.kept && whole(e, other));
    const place = (n: Program) => before.findIndex((b) => same(b, n) || (b.kept && holder(b) && same(holder(b)!, n)));
    // One the student has changed again since, in the list or on screen.
    const isVersion = (e: StoredProgram) =>
      e.stem !== undefined &&
      ((e.stem === tab.stem && tab.pending && !isSites(tab)) ||
        [...now.filter((n) => !isOld(n)), ...before.slice(0, place(e)).map((b) => now.find((n) => same(b, n)) ?? b)].some(
          (n) => n.kept && n.stem === e.stem,
        ));

    must(window.localStorage.getItem("~") === null, "a trial of the room is left behind");
    must(now.every((n, i) => now.every((other, j) => i >= j || !(whole(n, other) && whole(other, n)))), "one is listed twice");
    if (!same(was, open)) {
      const isExample = origin.site || EXAMPLES.some((e) => whole(was, e));
      const kept = isExample || same(was, mine) || whole(was, open) || now.some((n) => n.kept && within(was, n));
      must(kept, `what the other tab had saved is written over and not kept: ${brief(was)}, not ${brief(mine)}`);
      const isTurn = !same(was, mine) && !whole(was, open);
      must(!isTurn || !now.some((n) => n.turn && same(n, mine)), "two tabs taking turns fill the list");
      tab.mine = open;
      // A tab that is left on a program nobody typed in may save what was typed before it.
      origin = same(open, screenOf(tab))
        ? { site: mayBeSites(tab), stem: tab.stem }
        : { site: false, stem: filed.find((p) => same(p, open))?.stem };
    }
    // An assembled version may go at any time, so what is only in one is not kept.
    const left = JSON.stringify([screens(), open, now.filter((n) => n.kept)]);
    const went: StoredProgram[] = [];
    for (const e of before) {
      // Listed when the other tab took over from this one, which has typed over it since.
      if (e.turn && same(e, mine)) texts(e).forEach((t) => forget(t, left));
      else if (e.kept && !within(e, open) && !now.some((n) => within(e, n))) went.push(e);
    }
    for (const e of went) {
      const i = before.indexOf(e);
      const gone = `program ${i} of ${before.length} (${marks(texts(e).join())})`;
      must(room !== null, `${gone} left a list with room`);
      must(mayCost, `${gone} went for an undo, or for nothing of the student's`);
      must(before.find((b) => b.kept) !== e || !!newest && !isOld(newest), `${gone} is the one last said to be listed`);
      for (const n of now.filter(isOld)) {
        must(!!n.kept, `${gone} went before one that is no student's only copy`);
        // Nor may the one go that holds what the other tab had saved.
        if (n === newest || holder(e) || (!same(was, mine) && whole(was, n))) continue;
        const spare = whole(n, open) || now.some((other) => other !== n && whole(n, other));
        must(!spare, `${gone} went before a copy, ${place(n)}`);
        must(isVersion(e) || !isVersion(n), `${gone} went before an older version of an example, ${place(n)}`);
        must(isVersion(e) !== isVersion(n) || place(n) < i, `${gone} went before an older one, ${place(n)}`);
      }
      texts(e).forEach((t) => forget(t, left));
    }
    // The last to go is the newest of them that is no copy of another and no older version.
    const gone = before
      .filter((e) => e.kept && !(e.turn && same(e, mine)) && ![open, ...now].some((n) => whole(e, n)))
      .sort((a, b) => place(a) - place(b));
    const last = gone.find((e) => !holder(e) && !isVersion(e)) ?? gone.find((e) => !holder(e)) ?? gone[0];
    // Nor for an example nobody changed: that is saved in the room the others leave, or no program is.
    const beside = isSites(tab) ? { body: "", files: [] } : open;
    must(!last || !takes(beside, [...now, last]), `${last && brief(last)} went although there was room for it`);
    const all = JSON.stringify([screens(), open, now]);
    for (const m of owed) must(all.includes(m), `${m} is nowhere`);
  };

  /** Runs what replaces the open program, and holds the page to what it says of it. */
  const replace = async (go: () => void | Promise<void>, gives?: Program) => {
    const before = shown();
    const [wasSites, theirs] = [mayBeSites(tab), heldForTheOther()];
    filed.unshift({ ...before, stem: tab.stem });
    const stored = JSON.stringify([saved(), storedList()]);
    const questions = asked.length;
    await go();
    await act(async () => {});
    const question = asked.length > questions ? asked.at(-1)! : "";
    if (question && !answer) {
      must(JSON.stringify(shown()) === JSON.stringify(before), `a no changed the program: ${question}`);
      must(JSON.stringify([saved(), storedList()]) === stored, `a no changed what is stored: ${question}`);
      return "no";
    }
    const now = shown();
    if (gives) must(within(gives, now) && within(now, gives), "the program did not open whole");
    if (question.includes(NO_ROOM)) {
      must(!takes(now, [asEntry(before), ...theirs], 200), "it says there is no room, and there is");
      // A version of it may still be listed, and is no promise.
      texts(before).forEach((t) => forget(t, JSON.stringify([screens(), storedList().filter((e) => e.kept)])));
      letGo();
      return "no copy";
    }
    const listed = wasSites || within(before, now) || storedList().some((e) => e.kept && within(before, e));
    letGo();
    must(listed, `the program before is not listed: ${brief(before)}`);
    return "";
  };
  const brought = (next: Program & { stem?: string }, site: Tab["site"], got: string) => {
    if (got !== "no") Object.assign(tab, { site, maybe: null, stem: next.stem, pending: false, loaded: !site, unstored: false });
    return got;
  };
  const load = async (next: Program & { stem?: string }, site: Tab["site"] = null) => {
    const { body: source, files, stem } = next;
    return brought(next, site, await replace(() => act(() => tab.handle.loadProgram({ source, files, stem })), next));
  };

  /** The program the other tab saved since this one last did: a save here has to keep it in the list. */
  const heldForTheOther = () => {
    if (same(saved(), tab.mine) || origin.site) return [];
    return [storedList().find((e) => e.kept && whole(saved(), e)) ?? asEntry(saved())];
  };
  /** Whether what the tab shows fits in the store, beside the program that may not go for it. */
  const canSave = () => {
    const program = shown();
    const list = storedList().filter((e) => e.kept);
    const theirs = heldForTheOther();
    // With the undone main.asm in the list, the saved program may stay the copy of what the undo took away.
    if (tab.undone && (tab.held || list.some((e) => e.body === program.body))) return false;
    if (tab.undone) return takes(program, [...theirs, ...storedList()], 200);
    return takes(program, [...theirs, ...list.filter((e) => !whole(e, program))].slice(0, 2), 200);
  };

  const steps: Record<string, () => unknown> = {
    type: () => change(typed() + editor().value),
    "type in a file": () => {
      const { files } = shown();
      if (files.length === 0) return null;
      openTab(one(files).name);
      look(true);
      change(typed() + editor().value);
    },
    erase: () => {
      const { value } = editor();
      const next = value.replace(/^\/\/ T\d+;\n/, "");
      if (next === value) return null;
      change(next);
      forget(value, next);
    },
    undo: () => {
      const { path = "", value } = editor();
      const step = tab.undo.get(path)?.pop();
      if (!step) return null;
      tab.seen.set(path, step.was);
      tab.loaded = false;
      change(step.was, true);
      if (!step.load) forget(value, JSON.stringify(screens()));
      else {
        if (path === "main") tab.stem = undefined;
        const kept = storedList().filter((e) => e.kept);
        // With no room for what the undo took away, the saved program is its copy while the list has the other text.
        if (kept.some((e) => e.body === value)) return "a load";
        if (kept.some((e) => e.body === step.was)) tab.held += value;
        else if (menu().length - 1 > storedList().length) forget(value, JSON.stringify([screens(), kept]));
      }
      return step.load ? "a load" : "";
    },
    main: () => openTab("main.asm"),
    link: () => load({ body: text(), files: random() < 0.5 ? [{ name: one(["a.s", "x.s"]), body: text("x") }] : [] }),
    "the same main.asm": () => load({ body: shown().body, files: [{ name: "a.s", body: text("a") }] }),
    example: () => {
      const next = one(EXAMPLES);
      return load(next, next);
    },
    "big example": () => {
      const next = one(EXAMPLES.slice(3));
      return load(next, next);
    },
    recent: async () => {
      const options = menu().slice(0, -1);
      if (options.length === 0) return null;
      const all = storedList();
      const option = one(options);
      // In a store with room the menu is the stored list. In a full one it also has what found no room.
      const gives = room === null ? all[options.indexOf(option)] : undefined;
      const got = await replace(() => void fireEvent.pointerDown(option), gives);
      if (got === "no") return `${option.textContent} no`;
      const entry = all.find((e) => same(shown(), e));
      const example = EXAMPLES.find((e) => whole(shown(), e));
      const { stem } = entry ?? filed.find((p) => same(shown(), p)) ?? {};
      brought({ ...shown(), stem: stem ?? example?.stem }, entry?.site ? shown() : null, got);
      Object.assign(tab, { unstored: !entry, maybe: entry ? null : example ?? null });
      return `${option.textContent} ${got}`;
    },
    remove: async () => {
      const { files } = shown();
      if (files.length === 0) return null;
      const { name } = one(files);
      const got = await replace(() => press(`[aria-label="remove ${name}"]`));
      tab.pending ||= got !== "no";
      return `${name} ${got}`;
    },
    add: () => {
      fireEvent.change(inTab('[aria-label="new file name"]'), { target: { value: `n${count++}.s` } });
      tab.pending = true;
      letGo();
      press('[aria-label="add file"]');
    },
    drop: async () => {
      const name = inTab('[aria-label="source files"] [aria-current]').textContent!;
      const got = await replace(() => act(() => editor().onDropFile(text(name.split(".")[0]), "dropped.s")));
      if (got !== "no") Object.assign(tab, { pending: false, loaded: true, ...(name === "main.asm" && { stem: undefined }) });
      return got;
    },
    import: async () => {
      const got = await replace(async () => {
        const input = inTab('input[type="file"][data-import-input]') as HTMLInputElement;
        const files = [new File([text()], "main.s"), new File([text("a")], "a.s")].slice(0, one([1, 2]));
        fireEvent.change(input, { target: { files } });
        await act(async () => void (await vi.advanceTimersByTimeAsync(50)));
      });
      if (got !== "no") Object.assign(tab, { pending: false, loaded: true, stem: undefined });
      return got;
    },
    assemble: () => {
      filed.unshift({ ...shown(), stem: tab.stem });
      return act(async () => void (await tab.handle.assemble()));
    },
    "assemble eleven versions": async () => {
      for (let i = 0; i < 11; i++) {
        change(typed() + editor().value);
        look(false);
        await steps.assemble();
      }
    },
    clear: () => {
      if (random() < 0.7) return null;
      still();
      const options = menu();
      if (options.length === 0) return "nothing";
      const questions = asked.length;
      const hadKept = storedList().some((e) => e.kept);
      fireEvent.pointerDown(options.at(-1)!);
      must(!hadKept || asked.length > questions, "clearing a program of the student's did not ask");
      if (storedList().length > 0) return "no";
      forget([...owed].join(" "), JSON.stringify(shown()));
    },
    reload: () => {
      leave();
      openSaved(tab.id);
    },
    "other tab": () => {
      const other = tabs[1 - tab.id];
      if (other) tab = other;
      else openSaved(1 - tab.id);
    },
    "close the tab": () => {
      const other = tabs[1 - tab.id];
      if (!other) return null;
      leave();
      tabs[tab.id] = null;
      tab = other;
    },
    "say no": () => String((answer = !answer)),
    wait: () => act(() => void vi.advanceTimersByTime(600)),
  };
  /** Long enough for the page to save. */
  const still = () => {
    const [before, was] = [storedList(), saved()];
    act(() => void vi.advanceTimersByTime(600));
    settle(before, was, tab.pending || tab.loaded);
    if (same(shown(), saved())) Object.assign(tab, { mine: saved(), pending: false, loaded: false, unstored: false });
  };
  /** The tab goes, and saves what was typed. Whatever else is in no other place by now was on screen only. */
  const leave = () => {
    const [before, was, program, { pending, unstored }] = [storedList(), saved(), shown(), tab];
    const lost = unstored || isSites(tab) || !canSave();
    tab.close();
    if (lost || !pending) texts(program).forEach((t) => forget(t, JSON.stringify([saved(), storedList().filter((e) => e.kept)])));
    else if (!storedList().some((e) => e.kept && within(program, e))) {
      must(whole(program, saved()), "what was typed is not saved on leaving, and there is room");
    }
    tabs[tab.id] = null;
    tab.handle = { ...tab.handle, getSource: () => program.body, getFiles: () => program.files };
    settle(before, was, pending);
  };
  /** A page opens the saved program, and knows an example again when it is one to the letter. */
  const openSaved = (id: number) => {
    const maybe = EXAMPLES.find((e) => same(saved(), e)) ?? null;
    tab = tabs[id] = Object.assign(open(id), { site: origin.site ? saved() : null, maybe, stem: origin.stem });
    look(true);
  };

  // What a student tends to do next, and where the list has lost work before.
  const then: Record<string, string[]> = {
    type: ["reload", "recent", "example", "big example", "other tab"],
    assemble: ["remove", "remove", "recent"],
    remove: ["assemble", "assemble eleven versions", "recent"],
    recent: ["recent", "undo", "reload"],
    link: ["undo", "type"],
    "big example": ["type", "type", "add", "undo"],
    "other tab": ["type", "type", "assemble eleven versions", "big example"],
  };
  const often = { type: 5, "type in a file": 3, recent: 4, remove: 3, link: 3, example: 2, assemble: 4, undo: 3, wait: 2, "other tab": 3 };
  const bag = Object.keys(steps).flatMap((name) => Array<string>(often[name as keyof typeof often] ?? 1).fill(name));
  const REPLACES = ["link", "the same main.asm", "example", "big example", "recent", "remove", "drop", "import"];

  let name = "";
  for (let step = 0; step < STEPS; step++) {
    name = random() < 0.4 ? one(then[name] ?? bag) : one(bag);
    // A tab that is left saves what was typed in it, as one that goes to the background does.
    if (name === "other tab" || name === "close the tab") {
      still();
      fireEvent.pointerDown(document.body);
    }
    let [before, was] = [storedList(), saved()];
    const [at, showed] = [tab, shown()];
    log.push(name);
    const got = await steps[name]();
    if (got === null) {
      log.pop();
      continue;
    }
    if (got) log.push(`${log.pop()} (${String(got).trim()})`);
    if (/reload|tab$|clear/.test(name)) [before, was] = [storedList(), saved()];
    look(!/^type|^erase/.test(name));
    for (const later of [false, true]) {
      if (later && random() < 0.5) break;
      act(() => void vi.advanceTimersByTime(later ? 600 : 2));
      settle(before, was, tab.pending || tab.loaded || (!later && REPLACES.includes(name)));
      if (later) {
        const isSaved = same(shown(), saved());
        const isKept = isSaved || isSites(tab) || storedList().some((e) => e.kept && within(shown(), e));
        const isTyped = /^type|^erase|^add|eleven/.test(name) && tab.pending;
        must(isKept || !isTyped || !canSave(), "what was typed is not saved, and there is room");
        must(isKept || name !== "undo" || !canSave(), "what an undo brought back is not saved, and there is room");
        if (isSaved) Object.assign(tab, { pending: false, loaded: false, unstored: false });
      }
      // The page looks at what is saved when its own program changes.
      if (tab === at && !same(shown(), showed) && same(shown(), saved())) tab.mine = saved();
      [before, was] = [storedList(), saved()];
    }
  }
  if (WALKS) console.log(`seed ${seed}, room ${room}, ${asked.length} questions, ${storedList().length} listed: ${log.join(", ")}`);
}

beforeEach(async () => {
  useEmulatorMock.mockReturnValue(makeHub());
  // The surface loads once, and the page then mounts at once, so the clock can stand still.
  render(<EmbeddablePlayground chrome="full" startSource="" />);
  await screen.findByRole("group", { name: "source files" });
  cleanup();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  cleanup();
  document.body.replaceChildren();
  window.localStorage.clear();
});

describe("what the student typed", () => {
  it.each(ROOMS)("is on screen or in the list, with room for %s more characters", async (room) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const failed: string[] = [];
    for (const seed of SEEDS) {
      await walk(seed, room).catch((error: Error) => failed.push(error.message));
      cleanup();
      vi.restoreAllMocks();
    }
    expect(failed.join("\n")).toBe("");
    expect(document.querySelector("[data-testid=editor]")).toBeNull();
  }, 30_000 + SEEDS.length * 5_000);
});
