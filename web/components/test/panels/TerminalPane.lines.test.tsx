// The typed line on the real xterm, at the widths of a phone and of a wide
// pane: what is on its screen after each key.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { Terminal } from "@xterm/xterm";

const pane = vi.hoisted(() => {
  // xterm asks for one as it loads, and does without.
  HTMLCanvasElement.prototype.getContext = () => null;
  return { cols: 40, rows: 12, term: null as Terminal | null, refit: () => {} };
});
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    activate(term: Terminal) {
      pane.term = term;
    }
    proposeDimensions() {
      return { cols: pane.cols, rows: pane.rows };
    }
    fit() {
      pane.term!.resize(pane.cols, pane.rows);
    }
    dispose() {}
  },
}));

import { TerminalPane } from "@/components/panels/TerminalPane";
import { dispatchCommand, type DispatchContext } from "@/lib/terminal/dispatch";

vi.mock("@/lib/terminal/dispatch", async (original) => ({
  ...(await original<typeof import("@/lib/terminal/dispatch")>()),
  dispatchCommand: vi.fn(async () => ({ status: "ok", lines: ["done"] })),
}));

const GCC = "gcc main.s sensors.s clamp.s average.s print.s -o sensors";

/** What the terminal shows once it has drawn everything: each line whole, however many rows it takes. */
async function shown(): Promise<string[]> {
  const term = pane.term!;
  await new Promise<void>((done) => term.write("", done));
  const lines: string[] = [];
  for (let y = 0; y < term.buffer.active.length; y++) {
    const row = term.buffer.active.getLine(y)!;
    if (row.isWrapped) lines.push(lines.pop() + row.translateToString(true));
    else lines.push(row.translateToString(true));
  }
  while (lines.at(-1) === "") lines.pop();
  return lines.slice(1).map((line) => line.trimEnd());
}
/** Where the cursor stands, counted in columns from where its line begins. */
function column(): number {
  const { active } = pane.term!.buffer;
  let y = active.baseY + active.cursorY;
  let at = active.cursorX;
  for (; active.getLine(y)!.isWrapped; y--) at += pane.term!.cols;
  return at;
}
const type = (text: string) => {
  for (const letter of text) pane.term!.input(letter);
};
const press = (key: string, keyCode: number) =>
  pane.term!.textarea!.dispatchEvent(new KeyboardEvent("keydown", { key, keyCode, bubbles: true, cancelable: true }));
const resize = (cols: number) => {
  pane.cols = cols;
  pane.refit();
};

const context = () =>
  ({ listVfs: () => ["a_long_name_for_a_file.txt", "notes.txt"], built: new Map() }) as unknown as DispatchContext;

beforeEach(() => {
  pane.cols = 40;
  pane.rows = 12;
  vi.stubGlobal("ResizeObserver", class {
    constructor(refit: () => void) {
      pane.refit = refit;
    }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
  // jsdom lays nothing out, and xterm and the pane both ask for a size.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(300);
  render(<TerminalPane buildContext={context} />);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows the end of a line longer than the whole screen, however far it is taken back", async () => {
  pane.rows = 3;
  resize(40);
  type("x".repeat(300));
  for (let left = 294; left >= 0; left -= 6) {
    type("\x7f".repeat(6));
    // Twice: where the rest had left the screen it is drawn anew, one write later.
    await shown();
    await shown();
    const { active } = pane.term!.buffer;
    const rows = [0, 1, 2].map((y) => active.getLine(active.baseY + y)!.translateToString(true));
    const screen = rows.join("").trimEnd();
    expect(screen).toMatch(left ? /x$/ : /^\$$/);
    expect(`$ ${"x".repeat(left)}`.trimEnd().endsWith(screen)).toBe(true);
  }
  type("ls");
  expect((await shown()).at(-1)).toBe("$ ls");
});

describe.each([40, 120])("a line wider than a terminal of %i columns", (cols) => {
  const long = GCC.padEnd(cols * 2 + 7, " and.more.s");

  beforeEach(() => resize(cols));

  it("wraps as it is typed, and stands there once", async () => {
    type(long);
    expect(await shown()).toEqual([`$ ${long}`]);
    expect(column()).toBe(long.length + 2);
  });

  it("is taken back over the wraps, letter by letter, and typed on", async () => {
    type(long);
    for (let left = long.length - 1; left >= 0; left--) {
      type("\x7f");
      if (left % cols > 2 && left > 8) continue;
      expect(await shown()).toEqual([`$ ${long.slice(0, left)}`.trimEnd()]);
      expect(column()).toBe(left + 2);
    }
    type(`${long}!`);
    expect(await shown()).toEqual([`$ ${long}!`]);
  });

  it("gives its place to another from the history, and has it back", async () => {
    type("ls");
    press("Enter", 13);
    await vi.waitFor(async () => expect((await shown()).at(-1)).toBe("$"));
    type(long);
    press("Enter", 13);
    await vi.waitFor(async () => expect((await shown()).at(-1)).toBe("$"));
    const above = (await shown()).slice(0, -1);
    expect(above).toEqual(["$ ls", "done", `$ ${long}`, "done"]);
    for (const [key, code, line] of [["ArrowUp", 38, long], ["ArrowUp", 38, "ls"], ["ArrowDown", 40, long], ["ArrowDown", 40, ""]] as const) {
      press(key, code);
      expect(await shown()).toEqual([...above, `$ ${line}`.trimEnd()]);
      expect(column()).toBe(line.length + 2);
    }
  });

  it("is completed by Tab, pasted, and dropped by Ctrl+C", async () => {
    const start = `${"x".repeat(cols - 8)} `;
    type(`${start}a_l`);
    press("Tab", 9);
    expect(await shown()).toEqual([`$ ${start}a_long_name_for_a_file.txt`]);
    pane.term!.paste(` ${long}`);
    const line = `${start}a_long_name_for_a_file.txt ${long}`;
    expect(await shown()).toEqual([`$ ${line}`]);
    type("\x03");
    expect(await shown()).toEqual([`$ ${line}^C`, "$"]);
    type("ls");
    press("Enter", 13);
    await vi.waitFor(() => expect(vi.mocked(dispatchCommand).mock.calls.map(([sent]) => sent)).toEqual(["ls"]));
  });

  it("is drawn anew at each width the pane takes while it stands there", async () => {
    type("ls");
    press("Enter", 13);
    await vi.waitFor(async () => expect((await shown()).at(-1)).toBe("$"));
    type(long);
    for (const next of [31, 90, 200, 47, cols]) {
      resize(next);
      expect(await shown()).toEqual(["$ ls", "done", `$ ${long}`]);
      expect(column()).toBe(long.length + 2);
      type("\x7f");
      type(long.slice(-1));
      expect(await shown()).toEqual(["$ ls", "done", `$ ${long}`]);
    }
  });

  it("holds letters two columns wide and accents, each taken back whole", async () => {
    // At an odd width a wide letter leaves the last column of its row empty.
    resize(cols - 1);
    const wide = "\u6570\u636e".repeat(cols / 4 + 3);
    type(`cat ${wide}e\u0301\u{1f600}`);
    expect(await shown()).toEqual([`$ cat ${wide}e\u0301\u{1f600}`]);
    for (const left of [`${wide}e\u0301`, wide, wide.slice(0, -1)]) {
      type("\x7f");
      expect(await shown()).toEqual([`$ cat ${left}`]);
    }
    for (let i = 0; i < 8; i++) type("\x7f");
    type(".txt");
    expect(await shown()).toEqual([`$ cat ${wide.slice(0, -9)}.txt`]);
    press("Enter", 13);
    await vi.waitFor(() => expect(vi.mocked(dispatchCommand).mock.calls.at(-1)?.[0]).toBe(`cat ${wide.slice(0, -9)}.txt`));
  });

  it("is typed ahead and taken back over the wrap while a command works", async () => {
    let done = () => {};
    vi.mocked(dispatchCommand).mockImplementationOnce(
      () => new Promise((resolve) => (done = () => resolve({ status: "ok", lines: ["done"] }))),
    );
    type("gcc");
    press("Enter", 13);
    await vi.waitFor(() => expect(dispatchCommand).toHaveBeenCalled());
    type(long);
    for (let i = 0; i < cols; i++) type("\x7f");
    expect(await shown()).toEqual(["$ gcc", long.slice(0, -cols).trimEnd()]);
    done();
    await vi.waitFor(async () => expect((await shown()).slice(2)).toEqual(["done", `$ ${long.slice(0, -cols)}`.trimEnd()]));
  });
});
