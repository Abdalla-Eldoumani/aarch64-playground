// A recent program is the whole workspace: whatever takes its place files
// every file of it first, opening it brings all of them back, and the student
// is asked only when something would be gone for good.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRef, useLayoutEffect, type ReactNode } from "react";

const editorProps = vi.hoisted(() => ({
  current: null as null | {
    value: string;
    path?: string;
    onChange: (value: string, typed?: boolean, undone?: boolean) => void;
    onDropFile: (text: string, name: string) => void;
  },
}));
/** What happens between the page's first render and its first effect, when another window can write. */
const whileLoading = vi.hoisted(() => ({ current: () => {} }));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: (props: NonNullable<typeof editorProps.current>) => {
    editorProps.current = props;
    useLayoutEffect(() => whileLoading.current(), []);
    return <div data-testid="editor" />;
  },
}));
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
vi.mock("@/components/panels/RegisterPanel", () => ({ RegisterPanel: () => <div /> }));
vi.mock("@/components/panels/ConsolePanel", () => ({ ConsolePanel: () => <div /> }));
vi.mock("@/components/panels/TerminalPane", () => ({ TerminalPane: () => <div /> }));
vi.mock("@/components/playground/ResizableLayout", () => ({
  ResizableLayout: ({ rows, report }: { rows: ReactNode; report: ReactNode }) => (
    <div data-testid="layout">
      {rows}
      {report}
    </div>
  ),
  PaneSplit: ({ first, second }: { first: ReactNode; second: ReactNode }) => (
    <div>
      {first}
      {second}
    </div>
  ),
  EDITOR_SPLIT: { label: "resize editor and disassembly" },
  DEBUG_SPLIT: { label: "resize registers and tabs" },
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), show: vi.fn(), info: vi.fn() }));
vi.mock("@/components/ui/Toast", () => ({ useToast: () => toast }));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));
const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));

import {
  EmbeddablePlayground,
  type EmbeddablePlaygroundHandle,
  type EmbeddablePlaygroundProps,
} from "@/components/playground/EmbeddablePlayground";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import { leaveRoomFor } from "@/lib/test/playground/helpers/limit-storage";

const KEY = {
  current: "aarch64-playground:auto-save:current",
  files: "aarch64-playground:multi-files",
  backup: "aarch64-playground:multi-files-backup",
  recent: "aarch64-playground:auto-save:recent",
};
const MAIN = "// my lab\nmain:   bl      twice\n        ret\n";
const HELPER = [{ name: "twice.s", body: "        .global twice\ntwice:  add w0, w0, w0\n        ret\n" }];
const EXAMPLE = "// an example\nmain: ret\n";
const NO_ROOM = "The browser's storage for this site is full, so no copy can be saved.";

const read = (key: keyof typeof KEY) => JSON.parse(window.localStorage.getItem(KEY[key]) ?? "null");
const put = (key: keyof typeof KEY, value: unknown) =>
  window.localStorage.setItem(KEY[key], typeof value === "string" ? value : JSON.stringify(value));

function setWidth(px: number): void {
  Object.defineProperty(window, "innerWidth", { value: px, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
}

async function open(props: Partial<EmbeddablePlaygroundProps> = {}) {
  const ref = createRef<EmbeddablePlaygroundHandle>();
  render(<EmbeddablePlayground ref={ref} chrome="full" startSource={MAIN} {...props} />);
  await screen.findByRole("group", { name: "source files" });
  return ref.current!;
}

function recentLabels(): string[] {
  const list = screen.getByRole("combobox", { name: "load recent program" });
  fireEvent.click(list);
  const labels = screen.queryAllByRole("option").map((option) => option.textContent ?? "");
  fireEvent.keyDown(list, { key: "Escape" });
  return labels.filter((label) => label !== "clear history");
}
function pick(label: string): void {
  fireEvent.click(screen.getByRole("combobox", { name: "load recent program" }));
  fireEvent.pointerDown(screen.getByRole("option", { name: label }));
}
/** Past the half second after which the open program is saved. */
const later = () => act(async () => void (await new Promise((done) => setTimeout(done, 600))));
const workspace = (handle: EmbeddablePlaygroundHandle) => ({
  main: handle.getSource(),
  files: handle.getFiles(),
  args: handle.getArgs(),
});

beforeEach(() => {
  useEmulatorMock.mockReturnValue(makeHub());
  // The tablet arrangement renders the editor and the tab strip directly.
  setWidth(800);
  put("current", MAIN);
  put("files", HELPER);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  whileLoading.current = () => {};
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
  setWidth(1024);
});

/** The sheet's one line: what the page has to say, or nothing. */
const noted = () => screen.queryByRole("button", { name: "Dismiss" })?.previousElementSibling?.textContent ?? null;

describe("a program of two files", () => {
  it("comes back whole after an example took its place, its args with it", async () => {
    const handle = await open();
    fireEvent.change(screen.getByLabelText("args (command-line arguments)"), { target: { value: "3 4" } });
    act(() => handle.loadProgram({ source: EXAMPLE }));
    expect(workspace(handle)).toEqual({ main: EXAMPLE, files: [], args: "" });
    expect(recentLabels()).toEqual(["my lab + twice.s"]);

    pick("my lab + twice.s");
    expect(workspace(handle)).toEqual({ main: MAIN, files: HELPER, args: "3 4" });
  });

  it("keeps a key typed as an example lands with the program on screen, and never mixes the two", async () => {
    let answer = (_: Response) => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((done) => (answer = done))));
    const handle = await open();
    fireEvent.click(screen.getByRole("combobox", { name: "load an example program" }));
    fireEvent.pointerDown(screen.getByRole("option", { name: /find max/i }));
    const type = (key: string) => editorProps.current!.onChange(editorProps.current!.value + key, true);
    act(() => type("// before\n"));
    await act(async () => {
      answer(new Response(EXAMPLE));
      // Until it is loaded, and then a key in the same task.
      while (handle.getSource() !== EXAMPLE && !read("recent")) await null;
      type("// after\n");
    });
    expect(workspace(handle)).toMatchObject({ main: `${EXAMPLE}// after\n`, files: [] });
    expect(read("recent")[0]).toMatchObject({ body: `${MAIN}// before\n`, files: HELPER });
    vi.unstubAllGlobals();
  });

  it("comes back in the terminal, with the choice its example offers", async () => {
    const handle = await open();
    act(() => handle.loadProgram({ source: "// calc\nmain: ret\n", stem: "calc", launch: "terminal" }));
    act(() => handle.loadProgram({ source: EXAMPLE }));
    expect(screen.queryByRole("group", { name: "run in" })).toBeNull();
    pick("calc");
    expect(screen.getByRole("button", { name: "run in the terminal" }).getAttribute("aria-pressed")).toBe("true");
    expect(handle.getArgs()).toBe("");
  });

  it("is filed before the program in the address is saved over it", async () => {
    const handle = await open({ startSource: EXAMPLE, startFiles: [], fromShare: true });
    expect(read("recent")).toMatchObject([{ body: MAIN, files: HELPER, kept: true }]);
    expect([window.localStorage.getItem(KEY.current), read("files")]).toEqual([MAIN, HELPER]);
    pick("my lab + twice.s");
    expect(workspace(handle)).toEqual({ main: MAIN, files: HELPER, args: "" });
  });

  it("is filed when only its helper would be lost", async () => {
    const handle = await open();
    act(() => handle.loadProgram({ source: MAIN, files: [{ ...HELPER[0], body: "// theirs\n" }] }));
    expect(read("recent")).toMatchObject([{ body: MAIN, files: HELPER }]);
    act(() => handle.loadProgram({ source: MAIN, files: [{ ...HELPER[0], body: "// theirs\n" }] }));
    expect(read("recent")).toHaveLength(1);
  });

  it("stays through ten assembles of the next program", async () => {
    const handle = await open();
    act(() => handle.loadProgram({ source: EXAMPLE }));
    for (let i = 0; i < 12; i++) {
      act(() => editorProps.current!.onChange(`// version ${i}\n`, true));
      await act(async () => void handle.assemble());
    }
    expect(recentLabels()).toHaveLength(11);
    expect(recentLabels()).toContain("my lab + twice.s");
  });

  it("stays although twelve more programs took each other's place", async () => {
    const handle = await open();
    for (let i = 0; i < 12; i++) act(() => handle.loadProgram({ source: `// program ${i}\nmain: ret\n` }));
    expect(recentLabels()).toHaveLength(12);
    expect(recentLabels()).toContain("my lab + twice.s");
  });

  it("cannot be pushed out by the program it takes the place of, even before it is saved", async () => {
    put("files", []);
    put("current", EXAMPLE);
    put("recent", Array.from({ length: 10 }, (_, i) => ({ id: `${i}`, name: `v${i}`, body: `// v${i}\n`, savedAt: 9 - i })));
    const handle = await open({ startSource: EXAMPLE });
    act(() => handle.loadProgram({ source: "// the site's\n", site: true }));
    pick("v9");
    expect(read("recent").map((e: { name: string }) => e.name)).toContain("v9");
  });

  it("is one entry however often its helper is changed and assembled", async () => {
    const handle = await open();
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    for (let i = 0; i < 3; i++) {
      act(() => editorProps.current!.onChange(`twice: mov w0, ${i}\n`, true));
      await act(async () => void handle.assemble());
    }
    expect(read("recent")).toHaveLength(1);
    expect(read("recent")[0].files[0].body).toBe("twice: mov w0, 2\n");
  });
});

describe("the other ways a file goes", () => {
  it("files the program before a helper's tab closes, and says where it is", async () => {
    const handle = await open();
    fireEvent.click(screen.getByLabelText("remove twice.s"));
    expect(handle.getFiles()).toEqual([]);
    expect(read("recent")).toMatchObject([{ body: MAIN, files: HELPER, kept: true }]);
    expect(noted()).toBe('removed twice.s. the program with it is under "recent"');
  });

  it("keeps a file removed after an assemble through every assemble that follows", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const handle = await open();
    await act(async () => void handle.assemble());
    fireEvent.click(screen.getByLabelText("remove twice.s"));
    expect(recentLabels()).toEqual(["my lab + twice.s"]);
    await act(async () => void handle.assemble());
    expect(recentLabels()).toEqual(["my lab", "my lab + twice.s"]);
    for (let i = 0; i < 11; i++) {
      act(() => editorProps.current!.onChange(`// version ${i}\n`, true));
      await act(async () => void handle.assemble());
    }
    pick("my lab + twice.s");
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
  });

  it("files one program for several tabs closed in a row", async () => {
    put("files", [...HELPER, { name: "b.s", body: "b: ret" }, { name: "c.s", body: "c: ret" }]);
    await open();
    for (const name of ["b.s", "twice.s", "c.s"]) fireEvent.click(screen.getByLabelText(`remove ${name}`));
    expect(recentLabels()).toEqual(["my lab + 3 files"]);
  });

  it("files nothing for a tab that still holds its first line", async () => {
    put("files", []);
    await open();
    fireEvent.change(screen.getByLabelText("new file name"), { target: { value: "new.s" } });
    fireEvent.click(screen.getByLabelText("add file"));
    fireEvent.click(screen.getByLabelText("remove new.s"));
    expect(read("recent")).toBeNull();
  });

  it("files the program before a dropped file takes the open file's place", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const handle = await open();
    act(() => editorProps.current!.onDropFile("// dropped\n", "lab.s"));
    expect(workspace(handle)).toMatchObject({ main: "// dropped\n", files: HELPER });
    expect(read("recent")).toMatchObject([{ body: MAIN, files: HELPER }]);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("asks before a dropped file takes the place of edits, in the tab that is open", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const handle = await open();
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    act(() => editorProps.current!.onChange("// edited\n", true));
    act(() => editorProps.current!.onDropFile("// dropped\n", "lab.s"));
    expect(confirm).toHaveBeenCalledWith(
      'Load lab.s? It replaces your edits in twice.s. The current code stays under "recent" if you want it back.',
    );
    expect(handle.getFiles()[0].body).toBe("// edited\n");
    confirm.mockReturnValue(true);
    act(() => editorProps.current!.onDropFile("// dropped\n", "lab.s"));
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: [{ name: "twice.s", body: "// dropped\n" }] });
    expect(read("recent")[0].files[0].body).toBe("// edited\n");
  });

  it("files the program before an import writes over it", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const handle = await open();
    const input = document.querySelector<HTMLInputElement>('input[type="file"][data-import-input]')!;
    fireEvent.change(input, { target: { files: [new File([EXAMPLE], "main.s", { type: "text/plain" })] } });
    await waitFor(() => expect(handle.getSource()).toBe(EXAMPLE));
    expect(read("recent")).toMatchObject([{ body: MAIN, files: HELPER }]);
  });

  /** A file that is read once it is told to. */
  const slowly = (body: string, name: string) => {
    let read = () => {};
    const file = new File([body], name);
    file.text = () => new Promise((done) => (read = () => done(body)));
    return { file, read: () => read() };
  };
  const bringIn = (...files: File[]) =>
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"][data-import-input]')!, { target: { files } });
  const type = (key: string) => editorProps.current!.onChange(editorProps.current!.value + key, true);

  it("keeps a key typed as an import lands with the program on screen, and never mixes the two", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const handle = await open();
    const { file, read: isRead } = slowly(EXAMPLE, "lab.s");
    bringIn(file);
    act(() => type("// before\n"));
    await act(async () => {
      isRead();
      while (!read("recent")) await null;
      type("// after\n");
    });
    expect(workspace(handle)).toMatchObject({ main: `${EXAMPLE}// after\n`, files: HELPER });
    expect(read("recent")[0]).toMatchObject({ body: `${MAIN}// before\n`, files: HELPER });
  });

  it("keeps what was typed in a helper's tab while another file was read", async () => {
    const handle = await open();
    const { file, read: isRead } = slowly("// cube\n", "cube.s");
    bringIn(file);
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    act(() => type("// typed\n"));
    await act(async () => isRead());
    const [twice] = HELPER;
    expect(workspace(handle)).toMatchObject({
      main: MAIN,
      files: [{ name: "twice.s", body: `${twice.body}// typed\n` }, { name: "cube.s", body: "// cube\n" }],
    });
  });

  it("puts a dropped file where it was dropped, beside what was typed elsewhere since", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    put("files", [...HELPER, { name: "cube.s", body: "// cube\n" }]);
    const handle = await open();
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    const drop = editorProps.current!.onDropFile;
    fireEvent.click(screen.getByRole("button", { name: "cube.s" }));
    act(() => type("// typed\n"));
    act(() => drop("// dropped\n", "lab.s"));
    const cube = { name: "cube.s", body: "// cube\n// typed\n" };
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: [{ name: "twice.s", body: "// dropped\n" }, cube] });
    // The tab is gone by the time the file is read: it comes back, and main.asm stays.
    fireEvent.click(screen.getByRole("button", { name: "remove twice.s" }));
    expect(handle.getFiles()).toEqual([cube]);
    act(() => drop("// late\n", "lab.s"));
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: [cube, { name: "twice.s", body: "// late\n" }] });
  });

  it("asks before clearing a list that holds helper files", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const handle = await open();
    act(() => handle.loadProgram({ source: EXAMPLE }));
    pick("clear history");
    expect(confirm).toHaveBeenCalledWith(
      "Clear the recent list? It deletes the program in it and its helper files, and you cannot get them back. " +
        "Press OK to delete them, or Cancel to keep the list.",
    );
    expect(recentLabels()).toHaveLength(1);
    confirm.mockReturnValue(true);
    pick("clear history");
    expect(read("recent")).toEqual([]);
  });
});

describe("a link that opens the page", () => {
  const LINK = { startSource: EXAMPLE, startFiles: [{ name: "l.s", body: "// theirs\n" }], fromShare: true };
  const saved = () => [window.localStorage.getItem(KEY.current), read("files")];
  const listed = () => (read("recent") ?? []).map((e: { body: string }) => e.body);

  it("is saved although nobody types in it, with the program it replaced under recent", async () => {
    await open(LINK);
    await later();
    expect(saved()).toEqual([EXAMPLE, LINK.startFiles]);
    expect(read("recent")).toMatchObject([{ body: MAIN, files: HELPER, kept: true }]);
  });

  it("is saved where nothing was", async () => {
    window.localStorage.clear();
    await open(LINK);
    await later();
    expect([...saved(), listed()]).toEqual([EXAMPLE, LINK.startFiles, []]);
  });

  it("is saved at once in a full store, and typing in it straight away lists nothing more", async () => {
    const older = { id: "older", name: "older", body: `// older\n${"x".repeat(300)}`, savedAt: 1, kept: true };
    put("recent", [older]);
    leaveRoomFor(60);
    await open(LINK);
    expect([...saved(), listed()]).toEqual([EXAMPLE, LINK.startFiles, [MAIN]]);
    act(() => editorProps.current!.onChange(`${EXAMPLE}// mine\n`, true));
    await later();
    expect([...saved(), listed()]).toEqual([`${EXAMPLE}// mine\n`, LINK.startFiles, [MAIN]]);
  });

  it("leaves the saved program as it is when the page is left within the half second", async () => {
    await open(LINK);
    cleanup();
    expect([...saved(), listed()]).toEqual([MAIN, HELPER, [MAIN]]);
  });
});

describe("another window that saves while this one is loading", () => {
  const THEIRS = "// typed in the other window\nmain: ret\n";
  const listed = () => (read("recent") ?? []).map((e: { body: string }) => e.body);
  beforeEach(() => {
    whileLoading.current = () => put("current", THEIRS);
  });

  it("keeps its program as the saved one until something is typed here, and under recent after that", async () => {
    await open();
    await later();
    expect([window.localStorage.getItem(KEY.current), listed()]).toEqual([THEIRS, []]);
    act(() => editorProps.current!.onChange(`${MAIN}// mine\n`, true));
    await later();
    expect([window.localStorage.getItem(KEY.current), listed()]).toEqual([`${MAIN}// mine\n`, [THEIRS]]);
  });

  it("keeps it whole, and this one whole, when it saved between the page's read and the first render here", async () => {
    put("current", THEIRS);
    put("files", [{ name: "theirs.s", body: "// theirs\n" }]);
    const handle = await open({ startSaved: { body: MAIN, files: HELPER } });
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
    act(() => editorProps.current!.onChange(`${MAIN}// mine\n`, true));
    await later();
    expect([window.localStorage.getItem(KEY.current), read("files")]).toEqual([`${MAIN}// mine\n`, HELPER]);
    expect(read("recent")).toMatchObject([{ body: THEIRS, files: [{ name: "theirs.s" }], kept: true }]);
  });

  it("finds its program under recent when a link opened here", async () => {
    await open({ startSource: EXAMPLE, startFiles: [], fromShare: true });
    await later();
    expect(window.localStorage.getItem(KEY.current)).toBe(EXAMPLE);
    expect(listed().sort()).toEqual([MAIN, THEIRS].sort());
  });
});

const NOT_SAVED = "The browser's storage for this site is full, so the program on screen is not saved. Export it to keep it.";

describe("no room for a copy", () => {
  it("asks before a link takes the program's place, and changes nothing on a no", async () => {
    const handle = await open();
    leaveRoomFor(20);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    act(() => handle.loadProgram({ source: EXAMPLE, label: "shared program" }));
    expect(confirm).toHaveBeenCalledWith(
      `Load shared program? It replaces the current code. ${NO_ROOM} To keep it, press Cancel and export it first.`,
    );
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
    expect(read("recent")).toBeNull();
  });

  it("lists the replaced program for as long as the page is open after a yes", async () => {
    const handle = await open();
    leaveRoomFor(20);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    act(() => handle.loadProgram({ source: EXAMPLE }));
    expect(handle.getSource()).toBe(EXAMPLE);
    expect(read("recent")).toBeNull();
    pick("my lab + twice.s");
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
  });

  it("asks one question, not two, when edits are at stake as well", async () => {
    const handle = await open();
    act(() => handle.loadProgram({ source: EXAMPLE }));
    act(() => editorProps.current!.onChange(`// edited ${"x".repeat(400)}`, true));
    leaveRoomFor(20);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    pick("my lab + twice.s");
    expect(confirm.mock.calls).toEqual([
      [`Load this program? It replaces the current code. ${NO_ROOM} To keep it, press Cancel and export it first.`],
    ]);
  });

  it("says so before an import writes over the program", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const handle = await open();
    leaveRoomFor(20);
    const input = document.querySelector<HTMLInputElement>('input[type="file"][data-import-input]')!;
    fireEvent.change(input, { target: { files: [new File([EXAMPLE], "main.s", { type: "text/plain" })] } });
    await waitFor(() =>
      expect(confirm.mock.calls).toEqual([
        [
          `Import main.s? It replaces the code in main.asm. ${NO_ROOM} To keep it, press Cancel and export it first.`,
        ],
      ]),
    );
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
  });

  it("asks before a helper's tab closes", async () => {
    const handle = await open();
    leaveRoomFor(20);
    vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByLabelText("remove twice.s"));
    expect(handle.getFiles()).toEqual(HELPER);
  });

  it("says once that the program on screen is not saved, and again only after a save", async () => {
    await open();
    const type = async (text: string) => {
      act(() => editorProps.current!.onChange(text, true));
      await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    };
    const long = `// typed ${"x".repeat(400)}`;
    leaveRoomFor(20);
    await type(long);
    await type(`${long}, and more`);
    expect(noted()).toBe(NOT_SAVED);
    expect(window.localStorage.getItem(KEY.current)).toBe(MAIN);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await type(`${long}, and more still`);
    expect(noted()).toBeNull();
    await type("// short");
    await type(long);
    expect(noted()).toBe(NOT_SAVED);
  });

  it("says so for a program opened into a full store, and not again when it is typed in", async () => {
    const handle = await open();
    leaveRoomFor(20);
    vi.spyOn(window, "confirm").mockReturnValue(true);
    const opened = `// opened ${"x".repeat(400)}`;
    act(() => handle.loadProgram({ source: opened }));
    const later = () => act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    await later();
    expect(window.localStorage.getItem(KEY.current)).toBe(MAIN);
    expect(noted()).toBe(NOT_SAVED);
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    for (const more of ["a", "ab"]) {
      act(() => editorProps.current!.onChange(opened + more, true));
      await later();
    }
    expect(noted()).toBeNull();
  });

  it("asks nothing where the browser stores nothing, and lists the program meanwhile", async () => {
    window.localStorage.clear();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("no", "SecurityError");
    });
    const confirm = vi.spyOn(window, "confirm");
    const handle = await open({ startFiles: HELPER });
    act(() => handle.loadProgram({ source: EXAMPLE }));
    expect(confirm).not.toHaveBeenCalled();
    pick("my lab + twice.s");
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
    act(() => editorProps.current!.onChange("// typed", true));
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(noted()).toBeNull();
  });
});

describe("a full store and a recent program", () => {
  const entry = (name: string, chars: number) => {
    const body = `// ${name}\n${"x".repeat(chars)}\n`;
    return { id: name, name, body, savedAt: 1, kept: true };
  };
  const mine = `// mine\n${"y".repeat(3000)}\n`;
  const start = async (recent: object[], spare: number) => {
    put("files", []);
    put("recent", recent);
    put("current", mine);
    const handle = await open({ startSource: mine });
    act(() => editorProps.current!.onChange(`${mine}// edited\n`, true));
    await act(async () => void (await new Promise((done) => setTimeout(done, 600))));
    leaveRoomFor(spare);
    return handle;
  };

  it.each([
    ["there is room for only one of the two", 3000, 60],
    ["there is room for both but not for the one that opens", 10_000, 8500],
  ])("keeps the program it replaced when %s", async (_, chars, spare) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const handle = await start([entry("other", chars)], spare);
    pick("other");
    for (const wait of [async () => {}, later]) {
      await wait();
      expect(read("recent").map((e: { body: string }) => e.body)).toContain(`${mine}// edited\n`);
    }
    expect(confirm.mock.calls).toEqual([
      ['Load this program? It replaces your edits in main.asm. The current code stays under "recent" if you want it back.'],
    ]);
    expect(handle.getSource()).toBe(entry("other", chars).body);
    expect(window.localStorage.getItem(KEY.current)).toBe(handle.getSource());
  });

  it("keeps both when something was typed just before and the page is left just after", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await start([entry("other", 3000)], 60);
    act(() => editorProps.current!.onChange(`${mine}// edited again\n`, true));
    pick("other");
    cleanup();
    expect(window.localStorage.getItem(KEY.current)).toBe(entry("other", 3000).body);
    expect(read("recent").map((e: { body: string }) => e.body)).toEqual([`${mine}// edited again\n`]);
  });

  it("gives up nothing when Ctrl+Z brings back the text before it, and lists what it took away", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    put("files", HELPER);
    put("recent", [entry("other", 3000), entry("older", 100)]);
    put("current", mine);
    await open({ startSource: mine });
    leaveRoomFor(60);
    pick("other");
    const kept = () => read("recent").map((e: { name: string; files?: unknown }) => [e.name, e.files]);
    expect(kept()).toEqual([["mine", HELPER], ["older", undefined]]);
    act(() => editorProps.current!.onChange(mine, true, true));
    await later();
    expect(kept()).toEqual([["mine", HELPER], ["older", undefined]]);
    expect(recentLabels()).toEqual(["other", "mine + twice.s", "older"]);
    // Only the saved program has it, until the student goes on with the older text.
    act(() => editorProps.current!.onChange(`// a step further back\n${mine}`, true, true));
    await later();
    expect(window.localStorage.getItem(KEY.current)).toBe(entry("other", 3000).body);
    act(() => editorProps.current!.onChange(`${mine}// on\n`, true));
    await later();
    expect(window.localStorage.getItem(KEY.current)).toBe(`${mine}// on\n`);
    expect(kept()[0]).toEqual(["mine", HELPER]);
  });

  it("saves what Ctrl+Z brings back when the student gave up its copy", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(true);
    put("files", []);
    put("current", mine);
    const handle = await open({ startSource: mine });
    leaveRoomFor(60);
    act(() => handle.loadProgram({ source: `// a link\n${"z".repeat(3000)}` }));
    await later();
    expect(read("recent")).toBeNull();
    act(() => editorProps.current!.onChange(mine, true, true));
    await later();
    expect(window.localStorage.getItem(KEY.current)).toBe(mine);
    expect(recentLabels()).toContain("a link");
  });

  it("counts an example as the student's once a file was added to it, after a reload too", async () => {
    const site = { source: EXAMPLE, files: [{ name: "site.s", body: "// theirs\n" }], stem: "find-max" };
    put("files", []);
    const handle = await open();
    act(() => handle.loadProgram(site));
    await later();
    cleanup();
    const again = await open({ startSource: EXAMPLE });
    act(() => again.loadProgram({ source: "// next\n" }));
    expect(read("recent")).toMatchObject([{ body: EXAMPLE, site: true, stem: "find-max" }, { body: MAIN, kept: true }]);
    act(() => again.loadProgram(site));
    fireEvent.change(screen.getByLabelText("new file name"), { target: { value: "mine.s" } });
    fireEvent.click(screen.getByLabelText("add file"));
    act(() => editorProps.current!.onChange("// my own words\n", true));
    act(() => again.loadProgram({ source: "// next again\n" }));
    expect(read("recent")[0]).toMatchObject({ body: EXAMPLE, kept: true, stem: "find-max" });
    expect(read("recent")[0].files).toHaveLength(2);
  });

  it("counts a program typed in place of an example as the student's own once nothing of the example is left", async () => {
    const example = "// find the largest\n        .text\nmain:   mov     w0, 0           // the largest so far\n        ret\n";
    const stemOf = (next: string) => {
      act(() => editorProps.current!.onChange(next, true));
      act(() => handle.loadProgram({ source: "// next\n" }));
      const { stem } = read("recent")[0];
      act(() => handle.loadProgram({ source: example, stem: "find-max" }));
      return stem;
    };
    const handle = await open();
    act(() => handle.loadProgram({ source: example, stem: "find-max" }));
    expect(stemOf(`// my try\n${example}`)).toBe("find-max");
    expect(stemOf("// homework 1\nmain:   mov     w0, 0           // the largest so far\n")).toBe("find-max");
    // What any two programs share says nothing.
    expect(stemOf("// homework 2\n        .text\nmain:   mov     w0, 0\n        ret\n")).toBeUndefined();
    // Emptied, and taken back with Ctrl+Z: it is a try of the example again.
    act(() => editorProps.current!.onChange("", true));
    act(() => editorProps.current!.onChange(example, true, true));
    expect(stemOf(`${example}// and mine\n`)).toBe("find-max");
  });

  it("gives up nothing the page last said is listed when the open program grows", async () => {
    put("recent", [entry("older", 500)]);
    put("files", HELPER);
    put("current", MAIN);
    const handle = await open();
    act(() => handle.loadProgram({ source: "// next\n" }));
    await later();
    leaveRoomFor(20);
    act(() => editorProps.current!.onChange(`// next\n${"x".repeat(200)}`, true));
    await later();
    expect(read("recent").map((e: { name: string }) => e.name)).toEqual(["my lab"]);
    act(() => editorProps.current!.onChange(`// next\n${"x".repeat(2000)}`, true));
    await later();
    expect(read("recent").map((e: { name: string }) => e.name)).toEqual(["my lab"]);
    expect(window.localStorage.getItem(KEY.current)).toHaveLength(208);
  });

  it("gives up an older program before the one just replaced, and says nothing of an unchanged example", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const handle = await start([entry("newer", 3000), entry("older", 3000)], 60);
    act(() => handle.loadProgram({ source: EXAMPLE, stem: "find-max" }));
    await later();
    act(() => handle.loadProgram({ source: "// next\n" }));
    await later();
    expect(read("recent").map((e: { name: string }) => e.name).slice(-2)).toEqual(["mine", "newer"]);
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe("checks and a link", () => {
  const LINK = { source: EXAMPLE, checks: [{ name: "theirs", stdin: "", args: "", stdout: "7\n" }] };

  it("opens over the checks another link brought without asking", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const handle = await open();
    act(() => handle.loadProgram(LINK));
    act(() => handle.loadProgram({ source: MAIN }));
    expect(confirm).not.toHaveBeenCalled();
    expect(handle.getSource()).toBe(MAIN);
  });

  it("asks before it removes checks the student wrote", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const handle = await open();
    fireEvent.click(screen.getByRole("tab", { name: "Checks" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add check" }));
    act(() => handle.loadProgram({ source: EXAMPLE, label: "shared program" }));
    expect(confirm).toHaveBeenCalledWith(
      "Load shared program? It removes your check. Checks are not saved anywhere, so you cannot get them back. " +
        "Press OK to load it, or Cancel to keep your check.",
    );
    expect([handle.getSource(), handle.getChecks().length]).toEqual([MAIN, 1]);
  });
});

describe("a store left by 2.10.0", () => {
  const OLD = [{ id: "1", name: "my lab", body: MAIN, savedAt: 1 }];

  it("turns the files it had set aside into one recent program, once", async () => {
    put("current", EXAMPLE);
    put("files", []);
    put("recent", OLD);
    put("backup", HELPER);
    const handle = await open({ startSource: EXAMPLE });
    expect(window.localStorage.getItem(KEY.backup)).toBeNull();
    expect(recentLabels()).toEqual(["my lab + twice.s", "my lab"]);
    pick("my lab + twice.s");
    expect(workspace(handle)).toMatchObject({ main: MAIN, files: HELPER });
  });

  it("leaves them where they were while there is no room, and lists them", async () => {
    put("recent", OLD);
    put("backup", HELPER);
    leaveRoomFor(20);
    await open();
    expect(read("backup")).toEqual(HELPER);
    expect(read("recent")).toEqual(OLD);
    expect(recentLabels()).toContain("my lab + twice.s");
  });
});

describe("a page opened with ?embed=1", () => {
  it("touches none of it, in the first render as the full playground either", async () => {
    window.history.replaceState(null, "", "/playground?embed=1");
    put("backup", HELPER);
    const kept = () => Object.values(KEY).map((key) => window.localStorage.getItem(key));
    const before = kept();
    const handle = await open({ startSource: EXAMPLE, startFiles: [] });
    act(() => handle.loadProgram({ source: "// next\n" }));
    await act(async () => void handle.assemble());
    await act(async () => void (await new Promise((done) => setTimeout(done, 600))));
    expect(kept()).toEqual(before);
  });
});

describe("the editor's undo", () => {
  it("has a list for each file, kept through a rename and never handed to another file", async () => {
    vi.spyOn(window, "prompt").mockReturnValue("double.s");
    const handle = await open();
    const paths = [editorProps.current!.path];
    const see = () => paths.push(editorProps.current!.path);
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    see();
    fireEvent.doubleClick(screen.getByRole("button", { name: "twice.s" }));
    see();
    const add = (name: string) => {
      fireEvent.change(screen.getByLabelText("new file name"), { target: { value: name } });
      fireEvent.click(screen.getByLabelText("add file"));
      see();
    };
    add("twice.s");
    fireEvent.click(screen.getByLabelText("remove twice.s"));
    add("twice.s");
    act(() => handle.loadProgram({ source: EXAMPLE, files: [{ name: "twice.s", body: "" }] }));
    see();
    fireEvent.click(screen.getByRole("button", { name: "twice.s" }));
    see();
    const [main, twice, renamed, second, third, nextMain, nextTwice] = paths;
    expect(renamed).toBe(twice);
    expect(nextMain).toBe(main);
    expect(new Set([main, twice, second, third, nextTwice]).size).toBe(5);
  });
});
