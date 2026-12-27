import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

// page.tsx alone owns the keyboard shortcuts and drives the playground
// through its handle; Controls binds no keys. The heavy surface and modals
// are mocked so these tests see only the page's key routing, and can prove
// each key fires exactly once.
const handle = vi.hoisted(() => ({
  assemble: vi.fn(),
  assembleAndRun: vi.fn(),
  run: vi.fn(),
  pause: vi.fn(),
  step: vi.fn(),
  stepBack: vi.fn(),
  runUntil: vi.fn(),
  reset: vi.fn(),
  loadSource: vi.fn(),
  loadProgram: vi.fn(),
  getSource: vi.fn(() => ""),
  getArgs: vi.fn(() => ""),
  getCursor: vi.fn(() => ({ line: 1, column: 1 })),
  getChecks: vi.fn(() => []),
  getCommands: vi.fn(() => []),
  toggleBreakpoint: vi.fn(),
  notifyError: vi.fn(),
}));

// The last props the stub received, so boot tests can assert what start
// buffer the page resolved without rendering the heavy surface.
const receivedPropsRef = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
// What the page has set going before the playground's first write.
const firstWriteRef = vi.hoisted(() => ({ current: () => {} }));
// Has the stub show a text, as the playground shows the program it is given.
const showRef = vi.hoisted(() => ({ current: (_: string) => {} }));

vi.mock("@/components/playground/EmbeddablePlayground", async () => {
  const React = await import("react");
  return {
    EmbeddablePlayground: React.forwardRef(function Stub(
      props: Record<string, unknown>,
      ref: React.ForwardedRef<unknown>,
    ) {
      React.useLayoutEffect(() => firstWriteRef.current(), []);
      React.useEffect(() => {
        receivedPropsRef.current = props;
      });
      React.useImperativeHandle(ref, () => handle, []);
      const [shown, show] = React.useState("");
      React.useEffect(() => void (showRef.current = show), []);
      return shown || null;
    }),
  };
});
vi.mock("@/components/playground/CommandPalette", () => ({ CommandPalette: () => null }));
// The help modal renders its keys while open, so a test can see what `?` did
// and what the help lists.
vi.mock("@/components/playground/ShortcutsHelp", () => ({
  ShortcutsHelp: ({ open, shortcuts }: { open: boolean; shortcuts: { keys: string }[] }) =>
    open ? (
      <div data-testid="shortcuts-help">
        {shortcuts.map((s) => (
          <kbd key={s.keys}>{s.keys}</kbd>
        ))}
      </div>
    ) : null,
}));
vi.mock("@/components/playground/ShareDialog", () => ({ ShareDialog: () => null }));
vi.mock("@/components/chrome/SiteNav", () => ({ SiteNav: () => null }));

// Boot failures go through the handle's notifyError, because in production
// the page's own toast import is a separate copy no Toaster listens to.
const toastError = () => handle.notifyError as ReturnType<typeof vi.fn>;

import Home from "./page";
import { buildShareHash } from "@/lib/playground/share";
import { leaveRoomFor } from "@/lib/test/playground/helpers/limit-storage";
import { encodeBundle } from "@/lib/playground/diagnostic-bundle";
import { storeAll, writes } from "@/lib/playground/saved-work";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, "", "/playground");
  window.localStorage.clear();
  firstWriteRef.current = () => {};
  writes.onStored = null;
});

describe("page keyboard ownership", () => {
  it("routes F10 to a single step (no double-fire)", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F10" });
    expect(handle.step).toHaveBeenCalledTimes(1);
    expect(handle.stepBack).not.toHaveBeenCalled();
  });

  it("routes Shift+F10 to step back", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F10", shiftKey: true });
    expect(handle.stepBack).toHaveBeenCalledTimes(1);
    expect(handle.step).not.toHaveBeenCalled();
  });

  it("routes F6 to assemble", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F6" });
    expect(handle.assemble).toHaveBeenCalledTimes(1);
  });

  it("routes F5 to a single run", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F5" });
    expect(handle.run).toHaveBeenCalledTimes(1);
    expect(handle.pause).not.toHaveBeenCalled();
  });

  it("routes Shift+F5 to reset", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F5", shiftKey: true });
    expect(handle.reset).toHaveBeenCalledTimes(1);
  });

  it("routes Ctrl+Enter to assemble-and-run, once", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    expect(handle.assembleAndRun).toHaveBeenCalledTimes(1);
    expect(handle.assemble).not.toHaveBeenCalled();
  });

  it("routes Ctrl+F10, Ctrl+Shift+F10 and Ctrl+F9 to step over, step out and run to cursor", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F10", ctrlKey: true });
    fireEvent.keyDown(window, { key: "F10", ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: "F9", ctrlKey: true });
    expect(handle.runUntil.mock.calls).toEqual([["over"], ["out"], ["cursor"]]);
    // None of them reaches the plain keys' actions.
    expect(handle.step).not.toHaveBeenCalled();
    expect(handle.stepBack).not.toHaveBeenCalled();
    expect(handle.toggleBreakpoint).not.toHaveBeenCalled();
  });

  it("routes F9 and Ctrl+F8 to the caret-line breakpoint, and F8 alone nowhere", () => {
    render(<Home />);
    fireEvent.keyDown(window, { key: "F9" });
    fireEvent.keyDown(window, { key: "F8", ctrlKey: true });
    fireEvent.keyDown(window, { key: "F8" });
    expect(handle.toggleBreakpoint).toHaveBeenCalledTimes(2);
  });

  // The editor holds Ctrl+K as the start of its two-key commands, so the
  // page has to see it first or the palette never opens from the editor.
  it("opens the palette on Ctrl+K before the editor can keep the key", () => {
    render(<Home />);
    const editor = document.createElement("div");
    editor.className = "monaco-editor";
    const surface = document.createElement("textarea");
    editor.appendChild(surface);
    document.body.appendChild(editor);
    const editorSaw = vi.fn();
    editor.addEventListener("keydown", editorSaw);
    try {
      const event = new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true });
      surface.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      expect(editorSaw).not.toHaveBeenCalled();
      expect(handle.getCommands).toHaveBeenCalledTimes(1);
    } finally {
      editor.remove();
    }
  });
});

describe("the help key", () => {
  it("opens the shortcuts help from anywhere outside a text surface", async () => {
    const { findByTestId } = render(<Home />);
    fireEvent.keyDown(document.body, { key: "?" });
    expect(await findByTestId("shortcuts-help")).toBeTruthy();
  });

  it("lists the breakpoint key and the way out of the terminal", async () => {
    const { findByTestId } = render(<Home />);
    fireEvent.keyDown(document.body, { key: "?" });
    const keys = [...(await findByTestId("shortcuts-help")).querySelectorAll("kbd")].map(
      (k) => k.textContent,
    );
    expect(keys).toContain("F9");
    expect(keys).toContain("Ctrl+M, then Tab");
  });

  it("leaves a ? typed in the editor to the editor", () => {
    const { queryByTestId } = render(<Home />);
    // Monaco's editing surface: a textarea in some browsers, and in Chrome a
    // plain focusable div (EditContext), inside the .monaco-editor node.
    const editor = document.createElement("div");
    editor.className = "monaco-editor";
    const surface = document.createElement("div");
    surface.className = "native-edit-context";
    surface.tabIndex = 0;
    editor.appendChild(surface);
    document.body.appendChild(editor);
    try {
      const event = new KeyboardEvent("keydown", { key: "?", bubbles: true, cancelable: true });
      surface.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
      expect(queryByTestId("shortcuts-help")).toBeNull();
    } finally {
      editor.remove();
    }
  });
});

describe("page boot and handoff", () => {
  it("boots a share link from the first page load into the start buffer, without loading it twice", () => {
    window.history.replaceState(
      {},
      "",
      `/playground${buildShareHash({ source: "mov x9, 1", args: "a" })}`,
    );
    render(<Home />);
    expect(receivedPropsRef.current.startSource).toBe("mov x9, 1");
    expect(receivedPropsRef.current.startArgs).toBe("a");
    expect(receivedPropsRef.current.fromShare).toBe(true);
    // The boot consumed the hash; the post-mount pass must not apply it twice.
    expect(handle.loadProgram).not.toHaveBeenCalled();
  });

  it("hands a share link's checks to the playground at boot", () => {
    const checks = [{ name: "nine", stdin: "", args: "", stdout: "9\n", exitCode: 0 }];
    window.history.replaceState({}, "", `/playground${buildShareHash({ source: "ret", checks })}`);
    render(<Home />);
    expect(receivedPropsRef.current.startChecks).toEqual(checks);
  });

  it("boots the autosave when the URL carries no program", () => {
    window.localStorage.setItem(
      "aarch64-playground:auto-save:current",
      "// my saved work",
    );
    render(<Home />);
    expect(receivedPropsRef.current.startSource).toBe("// my saved work");
    expect(handle.loadProgram).not.toHaveBeenCalled();
  });

  it("boots a saved program whose main.asm is empty as it was left, without the example", () => {
    window.localStorage.setItem("aarch64-playground:auto-save:current", "");
    window.localStorage.setItem("aarch64-playground:multi-files", '[{"name":"main.s","body":"main: ret"}]');
    render(<Home />);
    expect(receivedPropsRef.current.startSource).toBe("");
    cleanup();
    // Also when a link has to ask first, since there is no room to keep them.
    window.history.replaceState({}, "", `/playground${buildShareHash({ source: "mov x9, 1" })}`);
    leaveRoomFor(0);
    render(<Home />);
    vi.restoreAllMocks();
    expect(receivedPropsRef.current).toMatchObject({ startSource: "", fromShare: false });
  });

  it.each([
    ["the saved program itself", "", "// my saved work"],
    ["a link's", buildShareHash({ source: "mov x9, 1" }), "mov x9, 1"],
  ])("hands on the saved program as it read it, when it opens %s", (_, hash, opened) => {
    window.localStorage.setItem("aarch64-playground:auto-save:current", "// my saved work");
    window.localStorage.setItem("aarch64-playground:multi-files", '[{"name":"a.s","body":"// a"}]');
    window.history.replaceState({}, "", `/playground${hash}`);
    render(<Home />);
    const { startSource, startSaved } = receivedPropsRef.current;
    expect([startSource, startSaved]).toMatchObject([
      opened,
      { body: "// my saved work", files: [{ name: "a.s", body: "// a" }] },
    ]);
  });

  it("delivers an ?example= deep link with its payload through loadProgram", async () => {
    window.history.replaceState({}, "", "/playground?example=echo");
    const routes: Record<string, string> = {
      "/examples/cpsc355/echo.s": "// echo source\n",
      "/examples/cpsc355/fixtures/echo.stdin": "hello\n",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: url in routes,
        status: url in routes ? 200 : 404,
        statusText: "",
        text: async () => routes[url] ?? "",
      })),
    );
    render(<Home />);
    await waitFor(() =>
      expect(handle.loadProgram).toHaveBeenCalledWith({
        source: "// echo source\n",
        label: "echo",
        stem: "echo",
        stdin: "hello\n",
      }),
    );
  });

  it("applies ?run= to the example payload, and only to an example", async () => {
    window.history.replaceState({}, "", "/playground?example=echo&run=terminal");
    const routes: Record<string, string> = {
      "/examples/cpsc355/echo.s": "// echo source\n",
      "/examples/cpsc355/fixtures/echo.stdin": "hello\n",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: url in routes,
        status: url in routes ? 200 : 404,
        statusText: "",
        text: async () => routes[url] ?? "",
      })),
    );
    render(<Home />);
    await waitFor(() =>
      expect(handle.loadProgram).toHaveBeenCalledWith({
        source: "// echo source\n",
        label: "echo",
        stem: "echo",
        stdin: "hello\n",
        launch: "terminal",
      }),
    );
  });

  it("leaves the example's own default in place when ?run= is unknown", async () => {
    window.history.replaceState({}, "", "/playground?example=echo&run=interactive");
    const routes: Record<string, string> = {
      "/examples/cpsc355/echo.s": "// echo source\n",
      "/examples/cpsc355/fixtures/echo.stdin": "hello\n",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => ({
        ok: url in routes,
        status: url in routes ? 200 : 404,
        statusText: "",
        text: async () => routes[url] ?? "",
      })),
    );
    render(<Home />);
    await waitFor(() => expect(handle.loadProgram).toHaveBeenCalled());
    const payload = (handle.loadProgram as unknown as { mock: { calls: unknown[][] } })
      .mock.calls[0][0] as { launch?: string };
    expect(payload.launch).toBeUndefined();
  });

  it("ignores ?run= with no ?example=, since there is no program to apply it to", async () => {
    window.history.replaceState({}, "", "/playground?run=terminal");
    render(<Home />);
    // No delivery at all: the autosaved buffer is not a program handoff.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(handle.loadProgram).not.toHaveBeenCalled();
  });

  it("keeps the booted buffer when the example fetch fails", async () => {
    window.history.replaceState({}, "", "/playground?example=missing");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 404,
        statusText: "Not Found",
        text: async () => "",
      })),
    );
    render(<Home />);
    // Let the rejected fetch settle; nothing may be delivered.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(handle.loadProgram).not.toHaveBeenCalled();
    // ...but the student is told: the old empty catch shipped the wrong
    // buffer to a whole class off one typo'd instructor link, silently.
    // Boot toasts fire on a short delay (the Toaster subscribes after the
    // first commit), so wait past it.
    await waitFor(() => expect(toastError()).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(String(toastError().mock.calls[0][0])).toContain("404");
  });

  it("reports a damaged share link instead of silently booting the autosave", async () => {
    window.history.replaceState({}, "", "/playground#p2=z");
    render(<Home />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(handle.loadProgram).not.toHaveBeenCalled();
    await waitFor(() => expect(toastError()).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(String(toastError().mock.calls[0][0])).toContain("damaged");
  });
});

describe("what the other windows hear", () => {
  const WRITE = "aarch64-playground:auto-save:write";
  const save = (body: string) => storeAll({ "aarch64-playground:auto-save:current": body });

  it("has a name from the playground's first write to the one it makes as the page is left", () => {
    const names: (string | null)[] = [];
    firstWriteRef.current = () => {
      save("// filed");
      names.push(window.localStorage.getItem(WRITE));
    };
    const { unmount } = render(<Home />);
    unmount();
    save("// left");
    names.push(window.localStorage.getItem(WRITE));
    expect(names).toEqual([expect.stringMatching(/^\w{6} /), expect.stringMatching(/^\w{6} /)]);
    expect(names[0]).not.toBe(names[1]);
  });

  it("is nothing of a page opened with ?embed=1", () => {
    window.history.replaceState({}, "", "/playground?embed=1");
    render(<Home />);
    save("// elsewhere");
    expect(window.localStorage.getItem(WRITE)).toBeNull();
  });
});

describe("page delivery on a URL change without a remount", () => {
  // `boot` is captured once at mount, so a URL that changes underneath this
  // page (the back button, or a second share link pasted into the address
  // bar of an open tab) used to deliver nothing at all.
  it("delivers a share hash that arrives after mount", async () => {
    render(<Home />);
    expect(handle.loadProgram).not.toHaveBeenCalled();

    window.history.replaceState(
      {},
      "",
      `/playground${buildShareHash({ source: "mov x4, 9", args: "z" })}`,
    );
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });

    await waitFor(() => expect(handle.loadProgram).toHaveBeenCalledTimes(1));
    expect(handle.loadProgram.mock.calls[0][0]).toMatchObject({
      source: "mov x4, 9",
      args: "z",
      fromShare: true,
    });
  });

  it("has the linked program on screen before the next key", async () => {
    const { container } = render(<Home />);
    let shown = "";
    handle.loadProgram.mockImplementationOnce(({ source }: { source: string }) => {
      showRef.current(source);
      queueMicrotask(() => (shown = container.textContent ?? ""));
    });
    window.history.replaceState({}, "", `/playground${buildShareHash({ source: "mov x4, 9" })}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await waitFor(() => expect(handle.loadProgram).toHaveBeenCalledTimes(1));
    expect(shown).toContain("mov x4, 9");
  });

  it("does not re-deliver the URL the boot already consumed", async () => {
    const hash = buildShareHash({ source: "mov x9, 1" });
    window.history.replaceState({}, "", `/playground${hash}`);
    render(<Home />);
    expect(handle.loadProgram).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(handle.loadProgram).not.toHaveBeenCalled();
  });

  it("reports a damaged link that arrives after mount", async () => {
    render(<Home />);
    window.history.replaceState({}, "", "/playground#p2=z");
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(toastError()).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(String(toastError().mock.calls[0][0])).toContain("damaged");
    expect(handle.loadProgram).not.toHaveBeenCalled();
  });
});

// A diagnostic link keeps its bundle in the fragment, so the request for the
// page does not carry it; links made before that put it in the query.
describe("page delivery of a diagnostic link", () => {
  const encoded = encodeBundle({
    source: "bl helper",
    files: [{ name: "util.s", body: "helper:\n    ret\n" }],
    args: "a b",
    stdin: "7\n",
  });
  const delivered = {
    source: "bl helper",
    files: [{ name: "util.s", body: "helper:\n    ret\n" }],
    args: "a b",
    stdin: "7\n",
    label: "diagnostic bundle",
  };

  it("delivers a #bundle= link on a cold load", async () => {
    window.history.replaceState({}, "", `/playground#bundle=${encoded}`);
    render(<Home />);
    await waitFor(() => expect(handle.loadProgram).toHaveBeenCalledTimes(1));
    expect(handle.loadProgram.mock.calls[0][0]).toEqual(delivered);
    expect(receivedPropsRef.current.fromShare).toBe(false);
  });

  it("delivers a #bundle= link pasted into an open tab", async () => {
    render(<Home />);
    window.history.replaceState({}, "", `/playground#bundle=${encoded}`);
    act(() => {
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await waitFor(() => expect(handle.loadProgram).toHaveBeenCalledTimes(1));
    expect(handle.loadProgram.mock.calls[0][0]).toEqual(delivered);
  });

  it("still delivers an older ?bundle= link on a cold load", async () => {
    window.history.replaceState({}, "", `/playground?bundle=${encoded}`);
    render(<Home />);
    await waitFor(() => expect(handle.loadProgram).toHaveBeenCalledTimes(1));
    expect(handle.loadProgram.mock.calls[0][0]).toEqual(delivered);
  });
});
