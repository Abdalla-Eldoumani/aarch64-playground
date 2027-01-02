// Pins what the Monaco editor does once it mounts: how soon a key's text comes
// back to it (its wrapper overwrites newer text with a value that lags, which
// lost letters on a slow computer), which changes it calls typed (the only
// ones saved when the page is left), the lint squiggle at page
// load (the first lint of the default program often lands while Monaco is
// still loading, and those warnings must still reach the model once the
// editor mounts, not wait for the next edit), the site theme it follows,
// that a line keeps to one row, how its hover cards and colour swatches draw,
// and when the hover card fetches its C line.
import { afterEach, describe, expect, it, vi } from "vitest";
import { useEffect, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { Editor } from "@/components/playground/Editor";

type HoverProvider = {
  provideHover: (
    model: { getWordAtPosition: () => unknown; getLineContent: () => string },
    position: { lineNumber: number; column: number },
  ) => Promise<{ contents: { value: string }[] } | null>;
};

const fake = vi.hoisted(() => {
  // Plain fields rather than mock call history, which vitest clears before
  // each test while the providers register once per module.
  const state = {
    hover: null as HoverProvider | null,
    cTableLoaded: false,
    // Set, the stand-in waits to mount until a test calls `mount`, as Monaco
    // does while its loader resolves.
    holdMount: false,
    mount: null as null | (() => void),
    definedThemes: [] as string[],
    /** The text the editor holds, and what was done to it, in order. */
    text: "",
    log: [] as string[],
    /** How far down it is scrolled, a line a pixel. */
    top: 0,
  };
  const model = { getLineCount: () => 3, getLineMaxColumn: () => 12 };
  const editor = {
    getModel: () => model,
    getValue: () => state.text,
    pushUndoStop: () => void state.log.push("undo stop"),
    getDomNode: () => null,
    onDidChangeCursorPosition: vi.fn(),
    onDidFocusEditorText: vi.fn(),
    onDidBlurEditorText: vi.fn(),
    onDidScrollChange: vi.fn(),
    onDidLayoutChange: vi.fn(),
    onDidChangeHiddenAreas: vi.fn(),
    onDidChangeViewZones: vi.fn(),
    onDidChangeModel: vi.fn(),
    getContribution: vi.fn((): unknown => null),
    updateOptions: vi.fn(),
    getLayoutInfo: () => ({ height: 400, contentWidth: 300 }),
    getScrollHeight: () => 60,
    getScrollLeft: () => 0,
    getScrollWidth: () => 300,
    hasTextFocus: () => false,
    getTopForLineNumber: (line: number) => (line - 1) * 20,
    getOption: () => ({ maxDigitWidth: 8 }),
    addCommand: vi.fn(),
    getPosition: () => ({ lineNumber: 2, column: 5 }),
    createContextKey: () => ({ set: vi.fn() }),
    onMouseDown: vi.fn(),
    onDidDispose: vi.fn(),
    deltaDecorations: vi.fn((_old: string[], _next: { options: { className?: string } }[]) => [] as string[]),
    layout: vi.fn(),
    revealLine: vi.fn((line: number) => void (state.top = line)),
    revealLineInCenter: vi.fn((line: number) => void (state.top = line)),
    getScrollTop: () => state.top,
    render: vi.fn(),
    setPosition: vi.fn(),
    focus: vi.fn(),
  };
  const monaco = {
    languages: {
      register: vi.fn(),
      setLanguageConfiguration: vi.fn(),
      setTokensProvider: vi.fn(),
      registerCompletionItemProvider: vi.fn(),
      registerHoverProvider: (_id: string, provider: HoverProvider) => {
        state.hover = provider;
      },
    },
    editor: {
      defineTheme: (name: string) => void state.definedThemes.push(name),
      setTheme: vi.fn(),
      setModelMarkers: vi.fn(),
      MouseTargetType: { GUTTER_GLYPH_MARGIN: 2, GUTTER_LINE_NUMBERS: 3 },
      EditorOption: { fontInfo: 1 },
      getModels: () => [],
    },
    MarkerSeverity: { Warning: 4 },
    KeyCode: { Escape: 9, Enter: 3, KeyF: 36, F8: 66, F9: 67 },
    KeyMod: { CtrlCmd: 2048, Shift: 1024 },
    Range: class {
      args: number[];
      constructor(...args: number[]) {
        this.args = args;
      }
    },
  };
  return {
    state,
    model,
    editor,
    monaco,
    options: null as null | Record<string, unknown>,
    value: "",
    type: null as null | ((text: string, isFlush?: boolean) => void),
  };
});

// The factory runs when the module is first imported, so the flag says when
// the editor asked for the C table.
vi.mock("@/lib/asm/c-equivalents", async (importOriginal) => {
  fake.state.cTableLoaded = true;
  return importOriginal();
});

vi.mock("@/components/playground/monaco-features", () => ({ MONACO_FEATURES: [] }));
vi.mock("monaco-editor/editor", () => fake.monaco);
// Two colour ids stand in for Monaco's registry, so the real editor never loads.
vi.mock("monaco-editor/platform/registry/common/platform", () => ({
  Registry: { as: () => ({ getColors: () => [{ id: "editor.background" }, { id: "focusBorder" }] }) },
}));
vi.mock("monaco-editor/platform/theme/common/colorUtils", () => ({
  Extensions: { ColorContribution: "base.contributions.colors" },
}));
vi.mock("@monaco-editor/react", () => ({
  loader: { config: vi.fn() },
  default: function MonacoStub({
    value,
    onChange,
    onMount,
    options,
  }: {
    value: string;
    onChange: (text: string, event: { isFlush: boolean }) => void;
    onMount: (editor: unknown, monaco: unknown) => void;
    options: Record<string, unknown>;
  }) {
    fake.value = value;
    fake.type = (text, isFlush = false) => {
      fake.state.log.push(`typed ${text}`);
      fake.state.text = text;
      onChange(text, { isFlush });
    };
    // As the real one puts in a text that is not its own.
    useEffect(() => {
      if (fake.state.text !== value) fake.state.log.push(`set ${value}`);
      fake.state.text = value;
    }, [value]);
    fake.options = options;
    // The real component keeps the first onMount and calls it once.
    const firstOnMount = useRef(onMount);
    useEffect(() => {
      const mount = () => firstOnMount.current(fake.editor, fake.monaco);
      if (fake.state.holdMount) fake.state.mount = mount;
      else mount();
    }, []);
    return null;
  },
}));

const base = {
  value: "main:\n  mov x0, 1\n  ret",
  onChange: () => {},
  currentLine: null,
  breakpoints: new Set<number>(),
  onToggleBreakpoint: () => {},
  assemblyErrors: [],
};

describe("Editor typing", () => {
  afterEach(() => {
    cleanup();
  });

  it("has a key's text back before the next key can land", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    function Program() {
      const [source, setSource] = useState("main:");
      return <Editor {...base} value={source} onChange={setSource} />;
    }
    render(<Program />);
    await waitFor(() => expect(fake.value).toBe("main:"));
    // As a key arrives in a browser: outside act, which would commit it by itself.
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", false);
    fake.type!("main: ret");
    vi.unstubAllGlobals();
    expect(fake.value).toBe("main: ret");
  });

  it("ends the undo step of the word typed last before a text is set from outside, and not at a key", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    let load = (_: string) => {};
    function Program() {
      const [source, setSource] = useState("main:");
      load = setSource;
      return <Editor {...base} value={source} onChange={setSource} />;
    }
    fake.state.text = "";
    render(<Program />);
    // In the editor, not only on its way there: typed before that, the text would be set over the word.
    await waitFor(() => expect(fake.state.text).toBe("main:"));
    fake.state.log = [];
    act(() => fake.type!("main: r"));
    act(() => fake.type!("main: ret"));
    act(() => load("// an example"));
    expect(fake.state.log).toEqual(["typed main: r", "typed main: ret", "undo stop", "set // an example"]);
  });

  it("tells where the caret is with a key's text, and not again in the caret's own event", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const onCursorChange = vi.fn();
    fake.editor.onDidChangeCursorPosition.mockClear();
    render(<Editor {...base} onCursorChange={onCursorChange} />);
    await waitFor(() => expect(fake.editor.onDidChangeCursorPosition).toHaveBeenCalled());
    const [moved] = fake.editor.onDidChangeCursorPosition.mock.calls[0] as [(event: { source: string; position: { lineNumber: number; column: number } }) => void];
    const move = (column: number) => moved({ source: "mouse", position: { lineNumber: 2, column } });
    act(() => fake.type!("main: ret"));
    move(5);
    expect(onCursorChange.mock.calls).toEqual([[{ line: 2, column: 5 }]]);
    move(9);
    move(5);
    expect(onCursorChange.mock.calls.slice(1)).toEqual([[{ line: 2, column: 9 }], [{ line: 2, column: 5 }]]);
  });

  it("calls a key's change typed, and not a value set whole or a file dropped on it", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const onChange = vi.fn();
    const { container } = render(<Editor {...base} onChange={onChange} />);
    await waitFor(() => expect(fake.value).toBe(base.value));
    fake.type!("main: ret");
    fake.type!("another program", true);
    fireEvent.drop(container.firstElementChild!, { dataTransfer: { files: [new File(["// dropped"], "mine.s")] } });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
    expect(onChange.mock.calls.map(([text, typed]) => [text, Boolean(typed)])).toEqual([
      ["main: ret", true],
      ["another program", false],
      ["// dropped", false],
    ]);
  });
});

describe("Editor lint markers", () => {
  afterEach(() => {
    cleanup();
  });

  it("marks warnings that arrived before Monaco mounted", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const { rerender } = render(<Editor {...base} lintWarnings={[]} />);
    rerender(<Editor {...base} lintWarnings={[{ line: 2, message: "x0 is never read" }]} />);
    // Monaco's chunk is still on its way, so nothing has been marked yet.
    expect(fake.monaco.editor.setModelMarkers).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(fake.monaco.editor.setModelMarkers).toHaveBeenLastCalledWith(fake.model, "lint", [
        expect.objectContaining({ startLineNumber: 2, endColumn: 12, message: "x0 is never read" }),
      ]),
    );
  });

  it("marks a text after a `;` as a warning, and no longer once its line is mended", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const value = "main: nop ; one // two\n  nop ; three";
    const marks = [{ line: 1, column: 11, end: 16 }, { line: 2, column: 7, end: 14 }];
    const props = { ...base, lintWarnings: [], semicolons: { file: null, text: value, marks } };
    const { rerender } = render(<Editor {...props} value={value} />);
    const mark = (startLineNumber: number, startColumn: number, endColumn: number) => ({
      severity: 4,
      message: "The text after `;` is only a comment here, but code to the server. Write the comment with `//`.",
      startLineNumber,
      startColumn,
      endLineNumber: startLineNumber,
      endColumn,
    });
    const shown = () => expect(fake.monaco.editor.setModelMarkers);
    // The marks are there once Monaco is.
    await waitFor(() => shown().toHaveBeenLastCalledWith(fake.model, "semicolon", [mark(1, 11, 16), mark(2, 7, 14)]));
    rerender(<Editor {...props} value={"new:\nmain: nop // one // two\n  nop ; three"} />);
    shown().toHaveBeenLastCalledWith(fake.model, "semicolon", [mark(3, 7, 14)]);
    // The next assemble found none.
    rerender(<Editor {...props} value={value} semicolons={undefined} />);
    shown().toHaveBeenLastCalledWith(fake.model, "semicolon", []);
  });

  it("puts the error first where the `;` is the word at fault", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const value = "add w0, w0; w2\nnop ; one";
    const marks = [{ line: 1, column: 11, end: 15 }, { line: 2, column: 5, end: 10 }];
    // The mistake counts its line in all files, the error in this one.
    const mistake = { line: 7, column: 11, length: 1, what: "A `;` ends the statement: a comma goes there." };
    const props = { ...base, semicolons: { file: "sum.s", text: value, marks }, assemblyErrors: [{ line: 1, message: mistake.what, mistake }] };
    const { rerender } = render(<Editor {...props} value={value} />);
    const markers = () =>
      fake.monaco.editor.setModelMarkers.mock.calls
        .findLast(([, owner]) => owner === "semicolon")?.[2]
        .map((mark: { startLineNumber: number; startColumn: number }) => [mark.startLineNumber, mark.startColumn]);
    // Monaco shows a marker's card above the error's, so the text after this `;` has none.
    await waitFor(() => expect(markers()).toEqual([[2, 5]]));
    const drawn = () =>
      (fake.editor.deltaDecorations.mock.calls.at(-1)![1] as unknown as {
        range: { args: number[] };
        options: { className: string; hoverMessage: { value: string } };
      }[]).map(({ range, options }) => [options.className, ...range.args, options.hoverMessage.value.slice(0, 18)]);
    // The `;` itself is left to the error.
    expect(drawn()).toEqual([["squiggly-warning", 1, 12, 1, 15, "The text after `;`"]]);
    // It moves with its line, as the markers do, and is gone once that is mended.
    rerender(<Editor {...props} value={`ret\n${value}`} />);
    expect([markers(), drawn()]).toEqual([[[3, 5]], [["squiggly-warning", 2, 12, 2, 15, "The text after `;`"]]]);
    rerender(<Editor {...props} value={value.replace("; w2", ", w2")} />);
    expect([markers(), drawn()]).toEqual([[[2, 5]], []]);
  });

  it("words a frame check finding into a warning on its line", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    // total_s: 8 bytes at fp + 20 in main's 32-byte frame (rule 3, off a multiple of 8).
    const finding = { line: 3, check: [3, 32, 20, 8, 0, 0], names: ["main", "total_s", ""] };
    render(<Editor {...base} lintWarnings={[{ line: 2, message: "x0 is never read" }, finding]} />);
    await waitFor(() =>
      expect(fake.monaco.editor.setModelMarkers).toHaveBeenLastCalledWith(fake.model, "lint", [
        expect.objectContaining({ startLineNumber: 2, message: "x0 is never read" }),
        expect.objectContaining({
          severity: fake.monaco.MarkerSeverity.Warning,
          startLineNumber: 3,
          message: expect.stringMatching(/^frame check: total_s holds 8 bytes at 20, .* such as 24\. \(The playground checks this; gcc on the server does not\.\)$/),
        }),
      ]),
    );
  });
});

describe("Editor lines", () => {
  afterEach(() => {
    cleanup();
  });

  // The drawing beside the code has one row a line, in a frame as in the
  // playground, so a long line runs on under it and the code scrolls sideways.
  it("keeps each line on one row", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.options?.wordWrap).toBe("off"));
  });
});

describe("Editor overlays", () => {
  afterEach(() => {
    cleanup();
  });

  // `#112` in a vector example read as a CSS colour and drew a swatch, and a
  // frame's overflow cut hover cards that ran past its edge.
  it("draws no colour swatch and fixes hover cards to the window", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.options).not.toBeNull());
    expect(fake.options?.defaultColorDecorators).toBe("never");
    expect(fake.options?.fixedOverflowWidgets).toBe(true);
  });
});

describe("Editor theme", () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-theme");
  });

  it("opens in the site's theme and follows every switch", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    document.documentElement.setAttribute("data-theme", "light");
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.monaco.editor.setTheme).toHaveBeenLastCalledWith("arm64-light"));
    document.documentElement.setAttribute("data-theme", "high-contrast");
    await waitFor(() => expect(fake.monaco.editor.setTheme).toHaveBeenLastCalledWith("arm64-high-contrast"));
    document.documentElement.setAttribute("data-theme", "ember");
    await waitFor(() => expect(fake.monaco.editor.setTheme).toHaveBeenLastCalledWith("arm64-ember"));
    // A value that is no theme paints the page dark, so the editor goes dark too.
    document.documentElement.setAttribute("data-theme", "neon");
    await waitFor(() => expect(fake.monaco.editor.setTheme).toHaveBeenLastCalledWith("arm64-dark"));
  });

  it("registers one editor theme per site theme", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.state.definedThemes).toHaveLength(10));
    expect(fake.state.definedThemes).toEqual([
      "arm64-dark",
      "arm64-light",
      "arm64-high-contrast",
      "arm64-midnight",
      "arm64-ember",
      "arm64-forest",
      "arm64-dusk",
      "arm64-paper",
      "arm64-glacier",
      "arm64-rose",
    ]);
  });

  // While this key is on, Monaco re-checks forced colours at every options
  // update and can trade the high-contrast theme for its own stock one.
  it("keeps Monaco from swapping the site's theme for its own", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.options).not.toBeNull());
    expect(fake.options?.autoDetectHighContrast).toBe(false);
  });
});

describe("Editor hover card", () => {
  afterEach(() => {
    cleanup();
  });

  // The C table is the editor's largest module and only the hover card reads
  // it, so it stays out of the editor's chunk until a card needs it.
  it("loads the C table on the first hover and adds its line to the card", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.state.hover).not.toBeNull());
    expect(fake.state.cTableLoaded).toBe(false);

    const model = {
      getWordAtPosition: () => ({ word: "b", startColumn: 3, endColumn: 4 }),
      getLineContent: () => "  b done",
    };
    const card = await fake.state.hover!.provideHover(model, { lineNumber: 1, column: 3 });
    expect(fake.state.cTableLoaded).toBe(true);
    const text = card!.contents[0].value;
    expect(text.startsWith("**b**")).toBe(true);
    expect(text).toContain("**c equivalent:** `goto label;`");
  });
});

describe("Editor before Monaco has loaded", () => {
  afterEach(() => {
    cleanup();
    fake.state.holdMount = false;
    fake.state.mount = null;
  });

  // A run started before the editor loaded (a pitfall's auto-run, a lesson's
  // first press) reported its error, but the failing line was never marked
  // or brought into view.
  it("marks and jumps to an error that arrived while Monaco was loading", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    fake.state.holdMount = true;
    const { rerender } = render(<Editor {...base} />);
    await waitFor(() => expect(fake.state.mount).not.toBeNull());
    const error = [{ line: 2, message: "expected a register here" }];
    rerender(<Editor {...base} assemblyErrors={error} focusRequest={{ line: 2, nonce: 1 }} />);
    expect(fake.editor.revealLineInCenter).not.toHaveBeenCalled();

    act(() => fake.state.mount!());
    expect(fake.editor.revealLineInCenter).toHaveBeenCalledWith(2);
    expect(fake.editor.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 1 });
    expect(fake.editor.focus).toHaveBeenCalledTimes(1);
    const painted = fake.editor.deltaDecorations.mock.calls.at(-1)![1];
    expect(painted.filter((d) => d.options.className === "error-line-highlight")).toHaveLength(1);
  });

  it("underlines the word at fault, and only the line when there is no word", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const mistake = { line: 2, column: 9, length: 3, what: "There is no instruction called `mvo`." };
    const errors = [{ line: 2, message: mistake.what, mistake }];
    const { rerender } = render(<Editor {...base} assemblyErrors={errors} />);
    const marks = () => fake.editor.deltaDecorations.mock.calls.at(-1)![1].map((d) => d.options.className);
    await waitFor(() => expect(marks()).toEqual(["error-line-highlight", "squiggly-error"]));
    const word = fake.editor.deltaDecorations.mock.calls.at(-1)![1][1] as unknown as { range: object };
    expect(word.range).toMatchObject({ args: [2, 9, 2, 12] });

    rerender(<Editor {...base} assemblyErrors={[{ line: 2, message: "memory fault" }]} />);
    expect(marks()).toEqual(["error-line-highlight"]);
  });

  it("draws the whole editor anew once, in the frame after a line is scrolled into view", async () => {
    const frame = () => act(() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    fake.state.top = 0;
    const view = render(<Editor {...base} />);
    await waitFor(() => expect(fake.editor.deltaDecorations).toHaveBeenCalled());
    await frame();
    view.rerender(<Editor {...base} value="nop\nmov" />);
    await frame();
    expect(fake.editor.render).not.toHaveBeenCalled();
    // A fault: the program stands at the line, and the page jumps to it, which moves nothing more.
    view.rerender(<Editor {...base} value="nop\nmov" currentLine={2} focusRequest={{ line: 2, nonce: 1 }} />);
    expect(fake.editor.revealLine).toHaveBeenCalledWith(2);
    expect(fake.editor.revealLineInCenter).toHaveBeenCalledWith(2);
    expect(fake.editor.render).not.toHaveBeenCalled();
    await frame();
    await frame();
    // A jump to where it stands already.
    view.rerender(<Editor {...base} value="nop\nmov" currentLine={2} focusRequest={{ line: 2, nonce: 2 }} />);
    await frame();
    await frame();
    expect(fake.editor.render.mock.calls).toEqual([[true]]);
    // Two steps, and the page left in the same frame.
    for (const line of [1, 3]) view.rerender(<Editor {...base} value="nop\nmov" currentLine={line} focusRequest={{ line: 2, nonce: 2 }} />);
    view.unmount();
    await new Promise((done) => setTimeout(done, 50));
    expect(fake.editor.render).toHaveBeenCalledTimes(1);
  });

  // The touch editor's rule: a remount never steals the focus.
  it("does not replay a jump that was already there when the editor mounted", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} focusRequest={{ line: 2, nonce: 7 }} />);
    await waitFor(() => expect(fake.editor.addCommand).toHaveBeenCalled());
    expect(fake.editor.revealLineInCenter).not.toHaveBeenCalled();
    expect(fake.editor.focus).not.toHaveBeenCalled();
  });
});

describe("Editor breakpoint keys", () => {
  afterEach(() => {
    cleanup();
  });

  /** The handler Monaco would run for one key chord. */
  function command(chord: number): () => void {
    const call = fake.editor.addCommand.mock.calls.find(([key]) => key === chord);
    expect(call, `no command bound to ${chord}`).toBeTruthy();
    return call![1] as () => void;
  }

  // The gutter dot is the only other way, and it needs a mouse.
  it("toggles a breakpoint on the caret's line with F9 and with Ctrl+F8", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const onToggleBreakpoint = vi.fn();
    render(<Editor {...base} onToggleBreakpoint={onToggleBreakpoint} />);
    await waitFor(() => expect(fake.editor.addCommand).toHaveBeenCalled());

    command(fake.monaco.KeyCode.F9)();
    command(fake.monaco.KeyMod.CtrlCmd | fake.monaco.KeyCode.F8)();
    expect(onToggleBreakpoint.mock.calls).toEqual([[2], [2]]);
  });

  // Monaco runs the mount handler once; a tab switch hands the editor a new
  // line mapping, and the keys and the gutter must use it.
  it("uses the newest breakpoint handler after the host passes another", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = render(<Editor {...base} onToggleBreakpoint={first} />);
    await waitFor(() => expect(fake.editor.addCommand).toHaveBeenCalled());
    rerender(<Editor {...base} onToggleBreakpoint={second} />);

    command(fake.monaco.KeyCode.F9)();
    const onGutter = fake.editor.onMouseDown.mock.calls[0][0] as (e: unknown) => void;
    onGutter({
      target: { type: fake.monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN, position: { lineNumber: 3 } },
    });
    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls).toEqual([[2], [3]]);
  });

  // Folding stands on parts of Monaco that are not in its types. Where an upgrade
  // takes one away, the rows would no longer be those the run is drawn beside.
  it.each([
    ["has no folding", null],
    ["folds in another way", { foldingDecorationProvider: {}, getFoldingModel: async () => null }],
  ])("folds nothing, and works on, with a Monaco that %s", async (_, folding) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    fake.editor.getContribution.mockReturnValue(folding);
    fake.editor.updateOptions.mockClear();
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.editor.updateOptions).toHaveBeenCalledWith({ folding: false }));
    expect(fake.editor.onMouseDown).toHaveBeenCalled();
  });

  // The pinned scope header covered a line and named a string's label as the
  // scope of `main`.
  it("pins no scope header over the code", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    render(<Editor {...base} />);
    await waitFor(() => expect(fake.options).not.toBeNull());
    expect(fake.options?.stickyScroll).toEqual({ enabled: false });
  });
});
