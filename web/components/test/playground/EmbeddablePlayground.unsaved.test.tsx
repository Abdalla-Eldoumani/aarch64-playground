// The notice that the program on screen is not saved, at a store with little
// room. After every step the store itself says whether the text on screen is
// in it, and the page speaks exactly when that has turned from yes to no: in a
// table of the steps that went wrong before, and in walks at random.
// WALKS=300 FROM=1000 runs more of them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef, type ReactNode } from "react";

type EditorProps = {
  value: string;
  onChange: (value: string, typed?: boolean, undone?: boolean) => void;
  onDropFile: (text: string, name: string) => void;
};
const editor = vi.hoisted(() => ({ current: null as null | EditorProps }));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: EditorProps) => {
    editor.current = props;
    return <div data-testid="editor" />;
  },
}));
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
// The machine's half of the page has no part in this.
vi.mock("@/components/playground/FullLayout", async (original) => ({
  ...(await original<typeof import("@/components/playground/FullLayout")>()),
  FullLayout: ({ tools, editor: pane }: { tools: ReactNode; editor: ReactNode }) => <div>{tools}{pane}</div>,
}));
vi.mock("@/components/playground/use-debug-panes", () => ({ useDebugPanes: () => ({}) }));
type Band = { onImportMany: (files: { name: string; body: string }[]) => void };
const band = vi.hoisted(() => ({ current: null as null | Band }));
vi.mock("@/components/playground/PlaygroundHeaderBand", () => ({
  PlaygroundHeaderBand: (props: Band) => {
    band.current = props;
    return null;
  },
}));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));
const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));

import { EmbeddablePlayground, type EmbeddablePlaygroundHandle } from "@/components/playground/EmbeddablePlayground";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import { leaveRoomFor } from "@/lib/test/playground/helpers/limit-storage";
import { storedList } from "@/lib/test/playground/helpers/stored-list";

const NOTICE =
  "The browser's storage for this site is full, so the program on screen is not saved. Export it to keep it.";
const CURRENT = "aarch64-playground:auto-save:current";
const FILES = "aarch64-playground:multi-files";
const LAB = `// my lab\n// its second line ${"x".repeat(300)}\nmain:   ret\n`;
const EXAMPLES = ["one", "two"].map((stem) => ({
  source: `// example ${stem}\n${"// the site's\n".repeat(stem === "one" ? 60 : 10)}main: ret\n`,
  stem,
}));
const LONG = `// typed ${"y".repeat(500)}\n`;

type Program = { body: string; files: { name: string; body: string }[] };
const stored = (): Program => ({
  body: window.localStorage.getItem(CURRENT) ?? "",
  files: JSON.parse(window.localStorage.getItem(FILES) ?? "[]"),
});
/** All of `a`, by name and text, is in `b`. */
const isIn = (a: Program, b: Program) =>
  (a.body.trim() === "" || a.body === b.body) &&
  a.files.every((f) => b.files.some((g) => g.name === f.name && g.body === f.body));

/** A page on the saved program, and the student in front of it. */
function open(room: number) {
  const ref = createRef<EmbeddablePlaygroundHandle>();
  const page = render(<EmbeddablePlayground ref={ref} chrome="full" startSource={stored().body} />);
  const handle = () => ref.current!;
  // As the editor keeps it: every change, a load's too, and what an undo took back.
  let done: string[] = [];
  let undone: string[] = [];
  let count = 0;
  /** Changes the text on screen; an undo and a redo give their own. */
  const change = (go: () => void, isStep = true) => {
    const was = editor.current!.value;
    act(go);
    if (!isStep || editor.current!.value === was) return;
    done.push(was);
    undone = [];
  };
  const type = (text: string) => change(() => editor.current!.onChange(text, true));
  const bring = (from: string[], to: string[]) => {
    const text = from.pop();
    if (text === undefined) return;
    to.push(editor.current!.value);
    change(() => editor.current!.onChange(text, true, true), false);
  };
  const steps: Record<string, () => unknown> = {
    example: () => change(() => handle().loadProgram(EXAMPLES[0])),
    "another example": () => change(() => handle().loadProgram(EXAMPLES[1])),
    link: () => change(() => handle().loadProgram({ source: `// a link ${count++}\n${"// theirs\n".repeat(40)}main: ret\n` })),
    "link with a file": () =>
      change(() => handle().loadProgram({ source: `// linked ${count++}\nmain: ret\n`, files: [{ name: "a.s", body: LONG }] })),
    drop: () => change(() => editor.current!.onDropFile(`// dropped ${count++}\n${"// theirs\n".repeat(60)}main: ret\n`, "d.s")),
    undo: () => bring(done, undone),
    redo: () => bring(undone, done),
    type: () => type(`// ${count++}\n${editor.current!.value}`),
    "type much": () => type(`${LONG}${editor.current!.value}`),
    "a letter and back": () => {
      steps.type();
      steps.undo();
    },
    "a letter and Backspace": () => {
      const was = editor.current!.value;
      type(`z${was}`);
      type(was);
    },
    "erase the first line": () => type(editor.current!.value.split("\n").slice(1).join("\n")),
    "erase all": () => type(""),
    assemble: () => act(async () => void (await handle().assemble())),
    "another window makes room": () => leaveRoomFor(20_000),
    "another window takes it": () => leaveRoomFor(0),
    reload: () => {
      page.unmount();
      cleanup();
      return "reload";
    },
  };
  return { steps, shown: (): Program => ({ body: handle().getSource(), files: handle().getFiles() }), room };
}

/** The sheet's one line: what the page has to say, or nothing. */
const noted = () => screen.queryByRole("button", { name: "Dismiss" })?.previousElementSibling?.textContent ?? null;

/** Takes the steps, each followed by the half second after which the page saves, and compares what it said. */
async function walk(steps: string[], room: number) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  window.localStorage.setItem(CURRENT, LAB);
  window.localStorage.setItem(FILES, "[]");
  leaveRoomFor(room);
  let page = open(room);
  let wasLost = false;
  let said = 0;
  for (const [i, step] of steps.entries()) {
    if ((await page.steps[step]()) === "reload") {
      page = open(room);
      wasLost = false;
    }
    act(() => void vi.advanceTimersByTime(600));
    const shown = page.shown();
    const sites = EXAMPLES.map(({ source }) => ({ body: source, files: [] }));
    const isLost = ![...sites, stored(), ...storedList()].some((program) => isIn(shown, program));
    const where = `room ${room}, ${steps.slice(0, i + 1).join(", ")}: ${isLost ? "stored nowhere" : "stored"}`;
    expect(noted() === NOTICE, where).toBe(isLost);
    if (isLost && !wasLost) said += 1;
    wasLost = isLost;
  }
  return said;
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
  window.localStorage.clear();
});

describe("a program that the store has no room for", () => {
  it.each([
    ["a load undone and redone", 600, "example, undo, redo"],
    ["a load undone, a letter and back at once", 600, "example, undo, a letter and back, a letter and Backspace"],
    ["a load with no room for it", 0, "example, undo, redo"],
    ["one example after another with no room for them", 0, "example, another example, undo, undo, redo, type"],
    ["a link with no room for it", 0, "link, undo, redo, undo"],
    ["a dropped file with no room for it", 0, "drop, undo, redo"],
    ["typed work that does not fit", 60, "type much, undo, redo, type, erase the first line"],
    ["one letter and back", 0, "a letter and Backspace, a letter and back, type, undo"],
    ["a first line erased, assembled and brought back", 0, "erase the first line, erase the first line, assemble, undo, undo, reload"],
    ["a program of two files", 0, "link with a file, undo, reload, type"],
    ["stored by an assemble in between", 0, "type much, another window makes room, assemble, another window takes it, type much"],
  ])("is told of when it comes to be stored nowhere: %s", async (_, room, steps) => {
    await walk(steps.split(", "), room);
  });

  it("is told of at random steps too, and is no rare thing there", async () => {
    const { WALKS = "24", FROM = "1" } = process.env;
    let said = 0;
    for (let seed = Number(FROM); seed < Number(FROM) + Number(WALKS); seed++) {
      // mulberry32: the same steps for the same seed.
      let state = seed;
      const random = () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
      const names = ["example", "another example", "link", "link with a file", "drop", "undo", "undo", "redo", "type", "type much",
        "a letter and back", "a letter and Backspace", "erase the first line", "erase all", "assemble", "assemble", "reload", "another window makes room", "another window takes it"];
      const steps = Array.from({ length: 14 }, () => names[Math.floor(random() * names.length)]);
      said += await walk(steps, [0, 60, 600, 2_000][seed % 4]);
      cleanup();
      vi.restoreAllMocks();
      vi.clearAllMocks();
      vi.useRealTimers();
      window.localStorage.clear();
      useEmulatorMock.mockReturnValue(makeHub());
    }
    expect(said).toBeGreaterThan(Number(WALKS) / 2);
  }, 120_000);

  it("keeps the line from what is said after it, until it is dismissed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    window.localStorage.setItem(CURRENT, LAB);
    leaveRoomFor(0);
    const page = open(0);
    page.steps["type much"]();
    act(() => void vi.advanceTimersByTime(600));
    expect(noted()).toBe(NOTICE);
    const choose = (name: string) => act(() => band.current!.onImportMany([{ name, body: "help: ret\n" }]));
    choose("one.s");
    expect(page.shown().files.map(({ name }) => name)).toEqual(["one.s"]);
    expect(noted()).toBe(NOTICE);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(noted()).toBeNull();
    choose("two.s");
    expect(noted()).toBe("imported two.s");
  });

  it("is not told of behind another window, but once the page is in front again", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    // Said at once is what the walk looks for.
    await expect(walk(["type much"], 0)).rejects.toThrow(/stored nowhere/);
    expect(noted()).toBeNull();
    hidden.mockReturnValue(false);
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(noted()).toBe(NOTICE);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(noted()).toBeNull();
  });
});
