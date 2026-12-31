import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { KIND_CLASS } from "@/lib/asm/highlight-arm64";

const SNIPPET = [
  "// add two registers",
  "main:",
  "    mov x0, #1",
  "    add x0, x0, #0x2f",
  "    ret",
].join("\n");

afterEach(() => {
  cleanup();
});

describe("CodeBlock", () => {
  it("colors mnemonics, registers, numbers, comments, and labels from the syntax tokens", () => {
    render(<CodeBlock code={SNIPPET} />);
    // One ink for the code, told apart by weight; the comment is the
    // student's own handwriting, and a label is the printer's.
    expect(screen.getByText("ret").className).toBe(KIND_CLASS.keyword);
    expect(screen.getAllByText("x0")[0].className).toBe(KIND_CLASS.register);
    expect(screen.getByText("#1").className).toBe(KIND_CLASS.number);
    expect(screen.getByText(/^\/\//).className).toBe(KIND_CLASS.comment);
    expect(screen.getByText(/^main:?$/).className).toBe(KIND_CLASS.label);
    expect(new Set(Object.values(KIND_CLASS)).size).toBeGreaterThanOrEqual(4);
  });

  it("colors every mnemonic the reference lists", () => {
    // multiply-add, sign/zero-extend, sign-extending loads, pc-relative,
    // compare-and-branch, and the floating-point set color as keywords, like
    // add and ldr.
    const ADDED = [
      "madd", "msub", "sxtb", "sxth", "sxtw", "uxtb", "uxth",
      "ldrsb", "ldrsh", "ldrsw", "adr", "adrp",
      "cbz", "cbnz", "tbz", "tbnz",
      "fmov", "fadd", "fsub", "fmul", "fdiv", "fcmp", "scvtf", "fcvtzs",
    ];
    for (const mnemonic of ADDED) {
      const { unmount } = render(<CodeBlock code={`${mnemonic} d0, d1`} />);
      expect(screen.getByText(mnemonic).className).toBe(KIND_CLASS.keyword);
      unmount();
    }
  });

  it("colors quoted strings from the syntax-string token", () => {
    render(<CodeBlock code={'msg: .asciz "hello"'} />);
    expect(screen.getByText('"hello"').className).toBe(KIND_CLASS.string);
  });

  it("renders code as text, never as injected markup", () => {
    const { container } = render(
      <CodeBlock code={"mov x0, #1 // <img src=x onerror=alert(1)>"} />,
    );
    // the angle-bracket text is rendered literally; no element is created from it
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("leaves an unknown language as plain monospaced text", () => {
    render(<CodeBlock code="mov x0, #1" language="text" />);
    expect(screen.getByText("mov x0, #1")).toBeTruthy();
  });

  // A phone shows no scrollbar until a swipe, so a cut-off line needs a cue.
  it("fades the right edge only while a line runs past it", () => {
    const widths = (scroll: number, client: number) => {
      Object.defineProperty(HTMLElement.prototype, "scrollWidth", { configurable: true, get: () => scroll });
      Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => client });
    };
    const fade = (root: HTMLElement) => root.querySelector('[aria-hidden="true"].bg-fade');
    try {
      widths(600, 300);
      const wide = render(<CodeBlock code={SNIPPET} />);
      expect(fade(wide.container)).toBeTruthy();
      wide.unmount();
      widths(300, 300);
      const fits = render(<CodeBlock code={SNIPPET} />);
      expect(fade(fits.container)).toBeNull();
    } finally {
      // The prototype getters are jsdom's zeros; drop the overrides.
      delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth;
      delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
    }
  });

  it("copies the source to the clipboard on a single click", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<CodeBlock code={SNIPPET} />);
    fireEvent.click(screen.getByRole("button", { name: /copy code to clipboard/i }));
    // A single press writes once, with the exact source: no reveal step, no
    // second click needed to land the text on the clipboard.
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(SNIPPET);
  });

  it("writes every word of the marked line in the marker's own ink", () => {
    // The inks chosen for paper fall to 1.2:1 on some markers.
    render(<CodeBlock code={'fmt: .string "a"\n mov w0, 5 // b'} highlightLine={1} />);
    const line = screen.getByText("mov").parentElement;
    expect(line?.className).toContain("bg-hi ");
    expect(line?.className).toContain("[&>span]:text-hi-ink");
    expect([...(line?.children ?? [])].every((word) => word.tagName === "SPAN")).toBe(true);
  });
});
