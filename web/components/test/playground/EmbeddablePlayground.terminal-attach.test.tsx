// A raw-mode program the terminal pane takes over from a run it did not start:
// with the pane already open (here hidden behind the console tab), a Run in the
// console or gdb's continue at the pane's prompt wipes the pane and replays the
// program's setup (mouse reporting on, its first frame), which reached the
// console before the pane could attach. On the shipped hub and the node build,
// with xterm stubbed.
import { createRequire } from "node:module";
import path from "node:path";
import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeMemoryMap } from "@/lib/emulator/memory-map";

const nodeRequire = createRequire(import.meta.url);
const wasm = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
const machines: InstanceType<typeof wasm.Emulator>[] = [];

// The web build of the wasm cannot load under node, so the hub's machine is
// a node one.
vi.mock("@/lib/emulator/emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/emulator")>();
  return {
    ...real,
    loadEmulator: async () => {
      const emu = new wasm.Emulator();
      machines.push(emu);
      return new real.EmulatorInstance(emu);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
    loadMemoryMap: async () => normalizeMemoryMap(wasm.memoryMap()),
  };
});
vi.mock("@/components/playground/lazy-editor", async () => ({
  Editor: (await import("@/components/playground/Editor")).Editor,
}));
// The surface and the terminal pane themselves, not their dynamic() wrappers,
// which load only on their first render.
vi.mock("@/components/playground/lazy-full-chrome", async () => ({
  FullChromeSurface: (await import("@/components/playground/FullChromeSurface")).FullChromeSurface,
}));
vi.mock("@/components/playground/lazy-panels", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/lazy-panels")>()),
  TerminalPane: (await import("@/components/panels/TerminalPane")).TerminalPane,
}));
vi.mock("@/components/panels/RegisterPanel", () => ({
  RegisterPanel: () => <div data-testid="registers" />,
}));
vi.mock("@/components/playground/ResizableLayout", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/playground/ResizableLayout")>()),
  ResizableLayout: ({ rows, report }: { rows: ReactNode; report: ReactNode }) => (
    <div data-testid="layout">
      {rows}
      {report}
    </div>
  ),
  PaneSplit: ({ first, second }: { first: ReactNode; second: ReactNode }) => (
    <div data-testid="pane-split">
      {first}
      {second}
    </div>
  ),
}));

// xterm stand-in: what reached the pane, in order, a wipe as its own entry.
const xterm = vi.hoisted(() => ({ log: [] as string[] }));
const WIPE = "\x1bc";
vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    textarea = document.createElement("textarea");
    options: Record<string, unknown>;
    keyCb: ((e: { key: string; domEvent: KeyboardEvent }) => void) | null = null;
    dataCb: ((data: string) => void) | null = null;
    cols = 80;
    rows = 24;
    buffer = { active: { type: "normal" } };
    // The pane clamps control-sequence counts through the core's parser.
    _core = { registerCsiHandler: () => ({ dispose() {} }) };
    constructor(options: Record<string, unknown> = {}) {
      this.options = { ...options };
      this.textarea.addEventListener("keydown", (e) => {
        const key = e.key === "Enter" ? "\r" : e.key;
        this.keyCb?.({ key, domEvent: e });
        this.dataCb?.(key);
        e.preventDefault();
      });
    }
    open(container: HTMLElement) {
      container.appendChild(this.textarea);
    }
    focus() {
      this.textarea.focus();
    }
    blur() {
      this.textarea.blur();
    }
    loadAddon(addon: { activate?: (term: unknown) => void }) {
      addon.activate?.(this);
    }
    attachCustomKeyEventHandler() {}
    writeln(s: string) {
      xterm.log.push(s + "\n");
    }
    write(s: string) {
      xterm.log.push(s);
    }
    clear() {}
    reset() {
      xterm.log.push(WIPE);
    }
    dispose() {}
    onKey(cb: (e: { key: string; domEvent: KeyboardEvent }) => void) {
      this.keyCb = cb;
      return { dispose: () => {} };
    }
    onData(cb: (data: string) => void) {
      this.dataCb = cb;
      return { dispose: () => {} };
    }
    onResize() {
      return { dispose: () => {} };
    }
  },
}));
vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    activate() {}
    proposeDimensions() {
      return { cols: 80, rows: 24 };
    }
    fit() {}
  },
}));
vi.mock("@/lib/playground/vfs-persist", () => ({
  loadPersistedVfs: vi.fn(async () => null),
  savePersistedVfs: vi.fn(async () => {}),
}));

import { EmbeddablePlayground } from "@/components/playground/EmbeddablePlayground";
// The hub loads it with the first goal that ends, and the run is on until it has come.
import "@/lib/emulator/stop-reason";

// Turns raw mode on, turns mouse reporting on and draws, all in its first
// chunk, then waits for a key.
const RAW = `// raw mode, mouse reporting and a frame, then a read
TCGETS = 0x5401
TCSETS = 0x5402
ICANON = 0x0002
SYS_IOCTL = 29
SYS_READ = 63
SYS_WRITE = 64

        .data
termios:        .skip 60
setup:          .ascii "\\x1b[?1000h\\x1b[?1006hRAWFRAME"
setup_len = . - setup
key:            .skip 1

        .text
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     x0, 0
        mov     x1, TCGETS
        ldr     x2, =termios
        mov     x8, SYS_IOCTL
        svc     0
        ldr     x2, =termios
        ldr     w1, [x2, 12]
        mov     w3, ICANON
        bic     w1, w1, w3
        str     w1, [x2, 12]
        mov     x0, 0
        mov     x1, TCSETS
        mov     x8, SYS_IOCTL
        svc     0
        mov     x0, 1
        ldr     x1, =setup
        mov     x2, setup_len
        mov     x8, SYS_WRITE
        svc     0
        mov     x0, 0
        ldr     x1, =key
        mov     x2, 1
        mov     x8, SYS_READ
        svc     0
        mov     x0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
const SETUP = "\x1b[?1000h\x1b[?1006hRAWFRAME";
// The same, but it writes each key back and waits for the next.
const KEYS = RAW.replace(
  /( {8}mov {5}x0, 0\n {8}ldr {5}x1, =key\n[^]*?svc {5}0\n)/,
  "next:\n$1        mov     x0, 1\n        mov     x8, SYS_WRITE\n        svc     0\n        b       next\n",
);

function setWidth(px: number): void {
  Object.defineProperty(window, "innerWidth", { value: px, configurable: true, writable: true });
  window.dispatchEvent(new Event("resize"));
}

const pane = () => screen.getByRole("application", { name: "shell terminal" });

// The same, but it sleeps and goes round, as a game that waits for no key does.
const GAME = RAW.replace(
  /( {8}mov {5}x0, 0\n {8}ldr {5}x1, =key\n[^]*?svc {5}0\n)/,
  "round:  ldr     x0, =nap\n        mov     x1, 0\n        mov     x8, 101\n        svc     0\n        b       round\n",
).replace("key:            .skip 1\n", "        .balign 8\nnap:            .dword 0, 20000000\n");

// The same, but its loop is three calls: one that shows nothing, one that draws, and one that reads a key.
const CALLS = RAW.replace(
  / {8}mov {5}x0, 0\n {8}ldr {5}x1, =key\n[^]*/,
  `ready:  bl      nothing
drawn:  bl      draw
reads:  bl      getkey
after:  b       ready
nothing:
        ret
draw:   mov     x0, 1
        ldr     x1, =frame
        mov     x2, 5
        mov     x8, SYS_WRITE
        svc     0
        ret
getkey: mov     x0, 0
        ldr     x1, =key
        mov     x2, 1
        mov     x8, SYS_READ
        svc     0
        ret
`,
).replace("key:            .skip 1\n", "key:            .skip 1\nframe:          .ascii \"FRAME\"\n");

const isOn = (name: string) => !screen.getByRole("button", { name }).hasAttribute("disabled");
const selected = () => screen.getAllByRole("tab", { selected: true }).at(-1)?.textContent;
const type = (helper: HTMLElement, text: string) => {
  act(() => helper.focus());
  for (const key of text) fireEvent.keyDown(helper, { key: key === "\r" ? "Enter" : key });
};

/** The playground on `source` with the terminal pane opened once, so it is mounted. */
async function withThePaneOpen(source = RAW) {
  render(<EmbeddablePlayground chrome="full" startSource={source} />);
  fireEvent.click(await screen.findByRole("tab", { name: "Terminal" }, { timeout: 5000 }));
  const helper = await waitFor(() => {
    const t = pane().querySelector("textarea");
    expect(t).not.toBeNull();
    return t!;
  });
  return helper;
}

/** Whatever reached the pane after its wipe, joined. */
const afterWipe = () => {
  const at = xterm.log.lastIndexOf(WIPE);
  return at < 0 ? null : xterm.log.slice(at + 1).join("");
};

const realMatchMedia = window.matchMedia;

// A tablet's width, where the two fixed columns (split mocked to render both)
// hold the debug tabs; a coarse pointer, so the editor is the touch textarea.
beforeEach(() => {
  window.localStorage.setItem("aarch64-playground:backend", "main");
  window.matchMedia = ((query: string) => ({
    ...realMatchMedia(query),
    matches: query === "(pointer: coarse)",
  })) as typeof window.matchMedia;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  xterm.log.length = 0;
  setWidth(800);
});

afterEach(async () => {
  cleanup();
  // RAW still waits for its key: the drive stands down at its next 32 ms poll
  // and puts the machine back, so the machines are freed after that.
  await new Promise((done) => setTimeout(done, 100));
  localStorage.clear();
  window.matchMedia = realMatchMedia;
  vi.unstubAllGlobals();
  setWidth(1024);
  for (const emu of machines.splice(0)) emu.free();
});

describe("a raw-mode program the pane takes over from a run it did not start", () => {
  it("wipes the open pane and replays the program's setup after a Run in the console", async () => {
    await withThePaneOpen();
    // The pane stays mounted behind another tab.
    fireEvent.click(screen.getByRole("tab", { name: "Console" }));
    xterm.log.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "run" }));
    await waitFor(() => expect(afterWipe()).toContain(SETUP), { timeout: 10_000 });
    expect(xterm.log.filter((entry) => entry === WIPE)).toHaveLength(1);
  }, 20_000);

  it("does the same for gdb's continue at the pane's prompt", async () => {
    const helper = await withThePaneOpen();
    // gdb runs the program the editor assembled.
    fireEvent.click(screen.getAllByRole("button", { name: "assemble" })[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "step" }).hasAttribute("disabled")).toBe(false), {
      timeout: 10_000,
    });
    xterm.log.length = 0;
    act(() => helper.focus());
    for (const key of "gdb c\r") fireEvent.keyDown(helper, { key: key === "\r" ? "Enter" : key });
    await waitFor(() => expect(afterWipe()).toContain(SETUP), { timeout: 10_000 });
    expect(xterm.log.filter((entry) => entry === WIPE)).toHaveLength(1);
  }, 20_000);

  /** A program at a breakpoint in its loop, with the stack in front. */
  async function atItsBreakpoint(source = KEYS, label = "next") {
    const helper = await withThePaneOpen(source);
    fireEvent.click(screen.getAllByRole("button", { name: "assemble" })[0]);
    await waitFor(() => expect(isOn("step")).toBe(true), { timeout: 10_000 });
    type(helper, `gdb b ${label}\r`);
    await waitFor(() => expect(xterm.log.join("")).toContain("breakpoint 1 at"));
    fireEvent.click(screen.getByRole("tab", { name: "Console" }));
    fireEvent.click(screen.getByRole("button", { name: "run" }));
    // Raw mode brings the pane forward once.
    await waitFor(() => expect(selected()).toBe("Terminal"), { timeout: 10_000 });

    fireEvent.click(screen.getByRole("tab", { name: "Stack" }));
    await waitFor(() => expect(isOn("run")).toBe(true), { timeout: 10_000 });
    return helper;
  }

  it("gives it its keys back behind the tab the student has in front", async () => {
    const helper = await atItsBreakpoint();
    for (const key of ["a", "b"]) {
      await waitFor(() => expect(isOn("run")).toBe(true), { timeout: 10_000 });
      xterm.log.length = 0;
      fireEvent.click(screen.getByRole("button", { name: "run" }));
      await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
      expect(selected()).toBe("Stack");
      type(helper, key);
      await waitFor(() => expect(xterm.log).toContain(key), { timeout: 10_000 });
    }
  }, 40_000);

  it("does so for a game that was paused and waits for no key", async () => {
    const helper = await withThePaneOpen(GAME);
    fireEvent.click(screen.getByRole("button", { name: "run" }));
    await waitFor(() => expect(afterWipe()).toContain(SETUP), { timeout: 10_000 });
    fireEvent.click(await screen.findByRole("button", { name: "pause" }));
    await waitFor(() => expect(xterm.log.join("")).toContain("[program stopped]"), { timeout: 10_000 });

    fireEvent.click(screen.getByRole("tab", { name: "Stack" }));
    fireEvent.click(screen.getByRole("button", { name: "run" }));
    await waitFor(() => expect(afterWipe()).not.toContain("[program stopped]"), { timeout: 10_000 });
    expect(selected()).toBe("Stack");
    type(helper, "\x03");
    await waitFor(() => expect(xterm.log).toContain("^C\r\n"), { timeout: 10_000 });
  }, 40_000);

  it("leaves the pane and the keyboard alone in a step over that shows nothing, and draws in one that does", async () => {
    await atItsBreakpoint(CALLS, "ready");
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    xterm.log.length = 0;
    const over = screen.getByRole("button", { name: "step over" });
    act(() => over.focus());
    fireEvent.click(over);
    await screen.findByText(/^reached /, {}, { timeout: 10_000 });
    await waitFor(() => expect(document.activeElement).toBe(over));
    expect(xterm.log).toEqual([]);

    // Over in the page's first task of it, so before any render says that it runs.
    fireEvent.click(over);
    await waitFor(() => expect(afterWipe()).toContain("[program stopped]"), { timeout: 10_000 });
    expect(afterWipe()).toContain(`${SETUP}FRAME`);
    // The picture is there again, and not the prompt, while the next call waits for a key.
    fireEvent.click(over);
    await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
    await waitFor(() => expect(afterWipe()).toBe(`${SETUP}FRAME`));
  }, 40_000);

  it("keeps a step over's goal across the key its call waits for", async () => {
    const helper = await atItsBreakpoint(CALLS, "reads");
    fireEvent.click(screen.getByRole("button", { name: "step over" }));
    await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
    expect(selected()).toBe("Stack");
    type(helper, "a");
    // Without its goal it would go round to the breakpoint.
    await screen.findByText(/^reached /, {}, { timeout: 10_000 });
  }, 40_000);

  it("holds gdb's words and the prompt back until the program lets the pane go", async () => {
    const helper = await atItsBreakpoint(CALLS, "drawn");
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    type(helper, "gdb ni\r");
    await waitFor(() => expect(afterWipe()).toMatch(/FRAME[^]*\[program stopped\]\r\nreached [^$]*\$ $/), { timeout: 10_000 });
    type(helper, "gdb ni\r");
    await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
    await waitFor(() => expect(afterWipe()).toBe(`${SETUP}FRAME`));
    type(helper, "a");
    // Not "waiting for input", which it no longer does.
    await waitFor(() => expect(afterWipe()).toMatch(/\[program stopped\]\r\n\$ $/), { timeout: 10_000 });
  }, 40_000);

  it("does not give the program the enter of the command that set it going", async () => {
    const helper = await atItsBreakpoint(CALLS, "reads");
    fireEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    type(helper, "gdb c\r");
    await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
    // Longer than the pane takes to hand a key on.
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(screen.queryAllByText(/waiting for input/)).not.toEqual([]);
  }, 40_000);

  it("runs it with no pane on the page, and gives it the one the student opens", async () => {
    await atItsBreakpoint();
    // The phone's layout, whose terminal has not been opened yet.
    act(() => setWidth(390));
    expect(screen.queryByRole("application", { name: "shell terminal" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "run" }));
    await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
    fireEvent.click(screen.getByRole("tab", { name: "more" }));
    fireEvent.click(screen.getByRole("button", { name: "terminal" }));
    xterm.log.length = 0;
    await waitFor(() => expect(pane().querySelector("textarea")).not.toBeNull());
    type(pane().querySelector("textarea")!, "a");
    await waitFor(() => expect(xterm.log).toContain("a"), { timeout: 10_000 });
  }, 40_000);

  it("leaves it where its bookmark left it until the student runs it", async () => {
    const saves = [{ name: "far", savedAt: "2026-12-24T00:00:00Z", source: KEYS, stepCount: 21 }];
    localStorage.setItem("aarch64-playground:named-saves", JSON.stringify(saves));
    await withThePaneOpen(KEYS);
    fireEvent.click(screen.getByRole("tab", { name: "Saves" }));
    xterm.log.length = 0;
    fireEvent.click(await screen.findByRole("button", { name: "Load" }));
    await waitFor(() => expect(isOn("run")).toBe(true), { timeout: 10_000 });
    // Longer than the pane takes to pick a program up.
    await act(() => new Promise((done) => setTimeout(done, 300)));
    expect(xterm.log).toEqual([]);
    expect(isOn("run")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "run" }));
    await waitFor(() => expect(afterWipe()).toContain(SETUP), { timeout: 10_000 });
    await screen.findAllByText(/waiting for input/, {}, { timeout: 10_000 });
  }, 20_000);
});
