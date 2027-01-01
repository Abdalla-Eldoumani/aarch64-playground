// Pins the phone fallback editor (under 480px, Monaco is replaced by a
// textarea beside a gutter, in one box that scrolls both): the gutter numbers
// every line of a real program, follows that scroll, renders a bounded number of rows no
// matter how many lines the buffer carries, and is one 44px-wide control
// that toggles the tapped line or, from the keyboard, the caret's line. Its
// changes are called typed, a file dropped on it is not.
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Editor } from "@/components/playground/Editor";

function narrowViewport(): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 375,
  });
}

function renderFallback(
  value: string,
  { breakpoints = new Set<number>(), onToggleBreakpoint = () => {} } = {},
) {
  narrowViewport();
  return render(
    <Editor
      value={value}
      onChange={() => {}}
      currentLine={null}
      breakpoints={breakpoints}
      onToggleBreakpoint={onToggleBreakpoint}
      assemblyErrors={[]}
    />,
  );
}

/** The line number each gutter row stands for. */
function gutterLines(): number[] {
  return Array.from(document.querySelectorAll("[data-gutter-line]")).map((row) =>
    Number(row.getAttribute("data-gutter-line")),
  );
}

function gutter(): HTMLElement {
  return screen.getByRole("button", { name: /^breakpoints/ });
}

/** jsdom gives every element a zero scrollTop and clientHeight, and a plain
 *  `value` descriptor is read-only, but the reveal has to write scrollTop. */
function makeScrollable(el: HTMLElement, clientHeight: number): void {
  let top = 0;
  Object.defineProperty(el, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (next: number) => {
      top = next;
    },
  });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
}

/** What scrolls: the text, its numbers and its run together. */
const scroller = () => screen.getByLabelText("assembly source").closest<HTMLElement>(".listing-scroll")!;

function scrollTo(pixels: number): void {
  Object.defineProperty(scroller(), "scrollTop", { configurable: true, value: pixels });
  fireEvent.scroll(scroller());
}

describe("Editor fallback typing", () => {
  afterEach(() => {
    cleanup();
  });

  it("calls a key and a comment toggle typed, and not a file dropped on it", async () => {
    narrowViewport();
    const onChange = vi.fn();
    render(
      <Editor
        value="ret"
        onChange={onChange}
        currentLine={null}
        breakpoints={new Set<number>()}
        onToggleBreakpoint={() => {}}
        assemblyErrors={[]}
      />,
    );
    const textarea = screen.getByLabelText("assembly source");
    fireEvent.change(textarea, { target: { value: "nop" } });
    fireEvent.keyDown(textarea, { key: "/", ctrlKey: true });
    fireEvent.drop(textarea, { dataTransfer: { files: [new File(["// dropped"], "mine.s")] } });
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(3));
    expect(onChange.mock.calls.map(([text, typed]) => [text, Boolean(typed)])).toEqual([
      ["nop", true],
      ["// ret", true],
      ["// dropped", false],
    ]);
  });
});

describe("a file dropped on a surface that opens programs", () => {
  afterEach(() => {
    cleanup();
  });

  it("is handed over with its name, and refused before that when it is too large", async () => {
    narrowViewport();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const onChange = vi.fn();
    const onDropFile = vi.fn();
    render(
      <Editor
        value="ret"
        onChange={onChange}
        onDropFile={onDropFile}
        currentLine={null}
        breakpoints={new Set<number>()}
        onToggleBreakpoint={() => {}}
        assemblyErrors={[]}
      />,
    );
    const drop = (text: string, name: string) =>
      fireEvent.drop(screen.getByLabelText("assembly source"), {
        dataTransfer: { files: [new File([text], name)] },
      });
    drop("// far too long\n".repeat(80_000), "big.s");
    drop("// dropped", "mine.s");
    await waitFor(() => expect(onDropFile).toHaveBeenCalled());
    expect(onDropFile.mock.calls).toEqual([["// dropped", "mine.s"]]);
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each(["that opens programs", "of one text"])("is on screen before the next key, on a surface %s", async (surface) => {
    narrowViewport();
    let shown = "";
    function Surface() {
      const [text, setText] = useState("ret");
      const take = (next: string) => {
        setText(next);
        // Before anything else the browser has to do, a key too.
        queueMicrotask(() => (shown = screen.getByLabelText<HTMLTextAreaElement>("assembly source").value));
      };
      return (
        <Editor
          value={text}
          onChange={take}
          onDropFile={surface === "of one text" ? undefined : take}
          currentLine={null}
          breakpoints={new Set<number>()}
          onToggleBreakpoint={() => {}}
          assemblyErrors={[]}
        />
      );
    }
    render(<Surface />);
    fireEvent.drop(screen.getByLabelText("assembly source"), { dataTransfer: { files: [new File(["// dropped"], "mine.s")] } });
    await waitFor(() => expect(shown).toBe("// dropped"));
  });
});

describe("Editor fallback gutter", () => {
  afterEach(() => {
    cleanup();
  });

  it("numbers every line of a program that fits on screen", () => {
    renderFallback(Array.from({ length: 40 }, (_, i) => `  mov x0, ${i}`).join("\n"));
    const lines = gutterLines();
    expect(lines).toHaveLength(40);
    expect(lines[0]).toBe(1);
    expect(lines[39]).toBe(40);
  });

  it("bounds the gutter no matter how many lines the buffer has", () => {
    // A share link may hand the editor a 1 MB buffer, and 1 MB of bare
    // newlines is over a million lines. One button per line froze the tab
    // on the first paint, before the student touched anything.
    renderFallback("\n".repeat(49_999));
    const lines = gutterLines();
    expect(lines.length).toBeLessThan(300);
    expect(lines[0]).toBe(1);
  });

  it("follows the textarea's scroll so the numbers stay correct", () => {
    renderFallback("\n".repeat(49_999));
    // 20px lines: 20000px down puts line 1000 at the top of the view.
    scrollTo(20_000);
    const lines = gutterLines();
    expect(lines.length).toBeLessThan(300);
    expect(lines[0]).toBeGreaterThan(1);
    expect(lines[0]).toBeLessThanOrEqual(1_000);
    // A screenful below the scroll position is drawn too, so a flick does
    // not expose a blank strip.
    expect(lines[lines.length - 1]).toBeGreaterThanOrEqual(1_040);
  });

  it("reveals the pc line by the nearest scroll, and leaves a visible one alone", () => {
    narrowViewport();
    const program = Array.from({ length: 200 }, (_, i) => `  mov x0, ${i}`).join("\n");
    const { rerender } = render(
      <Editor
        value={program}
        onChange={() => {}}
        currentLine={null}
        breakpoints={new Set<number>()}
        onToggleBreakpoint={() => {}}
        assemblyErrors={[]}
      />,
    );
    makeScrollable(scroller(), 240);

    const withLine = (line: number) =>
      rerender(
        <Editor
          value={program}
          onChange={() => {}}
          currentLine={line}
          breakpoints={new Set<number>()}
          onToggleBreakpoint={() => {}}
          assemblyErrors={[]}
        />,
      );

    // Line 60 starts at 59*20 = 1180 and ends at 1200; the nearest scroll
    // that brings its bottom into a 240px window is 960. Centring would land
    // on 1070.
    withLine(60);
    expect(scroller().scrollTop).toBe(960);

    // Line 59 is already inside the window, so the buffer must not move.
    withLine(59);
    expect(scroller().scrollTop).toBe(960);
  });

  it("holds the pc reveal while following is off, and reveals once it turns on", () => {
    // An assemble puts the pc on the entry line before the first step; the
    // student's scroll has to stay where it is until then.
    narrowViewport();
    const program = Array.from({ length: 200 }, (_, i) => `  mov x0, ${i}`).join("\n");
    const at = (follow: boolean) => (
      <Editor
        value={program}
        onChange={() => {}}
        currentLine={60}
        breakpoints={new Set<number>()}
        onToggleBreakpoint={() => {}}
        assemblyErrors={[]}
        followCurrentLine={follow}
      />
    );
    const { rerender } = render(at(false));
    makeScrollable(scroller(), 240);
    rerender(at(false));
    expect(scroller().scrollTop).toBe(0);
    rerender(at(true));
    expect(scroller().scrollTop).toBe(960);
  });

  it("jumps to a requested error line: centred, caret at its start, focused", () => {
    narrowViewport();
    const program = Array.from({ length: 200 }, (_, i) => `  mov x0, ${i}`).join("\n");
    const at = (request: { line: number; nonce: number } | null) => (
      <Editor
        value={program}
        onChange={() => {}}
        currentLine={null}
        breakpoints={new Set<number>()}
        onToggleBreakpoint={() => {}}
        assemblyErrors={[]}
        focusRequest={request}
      />
    );
    const { rerender } = render(at(null));
    const textarea = screen.getByLabelText("assembly source") as HTMLTextAreaElement;
    makeScrollable(scroller(), 240);
    rerender(at({ line: 76, nonce: 1 }));
    // Line 76 starts at 75*20 = 1500; centred in 240px: 1500 - 110.
    expect(scroller().scrollTop).toBe(1390);
    expect(document.activeElement).toBe(textarea);
    // Each earlier line is "  mov x0, N" plus its newline.
    const start = program.split("\n").slice(0, 75).join("\n").length + 1;
    expect(textarea.selectionStart).toBe(start);
    expect(textarea.selectionEnd).toBe(start);
  });

  it("does not replay a jump that was already requested when it mounted", () => {
    narrowViewport();
    render(
      <Editor
        value={"  mov x0, 1\n".repeat(100)}
        onChange={() => {}}
        currentLine={null}
        breakpoints={new Set<number>()}
        onToggleBreakpoint={() => {}}
        assemblyErrors={[]}
        focusRequest={{ line: 90, nonce: 3 }}
      />,
    );
    expect(document.activeElement).not.toBe(screen.getByLabelText("assembly source"));
  });

  it("keeps the numbers on the lines the window actually shows", () => {
    renderFallback("\n".repeat(49_999));
    scrollTo(20_000);
    const first = document.querySelector("[data-gutter-line]");
    expect(first?.textContent).toBe(String(gutterLines()[0]));
  });

  it("toggles the line under a tap, counting the textarea's scroll", () => {
    const onToggleBreakpoint = vi.fn();
    renderFallback("\n".repeat(99), { onToggleBreakpoint });
    scrollTo(200);
    // 20px lines: 50px down the view is line 3, and with the gutter scrolled
    // ten lines up with the text it is line 13.
    vi.spyOn(gutter(), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100 - 200, 44, 2000));
    fireEvent.click(gutter(), { clientY: 150, detail: 1 });
    expect(onToggleBreakpoint).toHaveBeenCalledWith(13);
  });

  it("toggles the caret's line from the keyboard and names the set lines", () => {
    const onToggleBreakpoint = vi.fn();
    renderFallback("mov x0, 1\nmov x1, 2\nmov x2, 3", {
      breakpoints: new Set([1, 3]),
      onToggleBreakpoint,
    });
    expect(gutter().getAttribute("aria-label")).toMatch(/^breakpoints on lines 1, 3:/);
    const textarea = screen.getByLabelText("assembly source") as HTMLTextAreaElement;
    textarea.setSelectionRange(12, 12);
    fireEvent.click(gutter(), { detail: 0 });
    expect(onToggleBreakpoint).toHaveBeenCalledWith(2);
  });
});
