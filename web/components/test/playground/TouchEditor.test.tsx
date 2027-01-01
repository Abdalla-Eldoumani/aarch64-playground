// The touch editor draws only the rows near the screen, so a block comment
// opened far above them has to be known without drawing the lines in between,
// and a text that no longer reaches those rows has to be taken as well.
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TouchEditor } from "@/components/playground/TouchEditor";
import { KIND_CLASS } from "@/lib/asm/highlight-arm64";
import type { AssemblyError } from "@/lib/emulator/use-emulator";

afterEach(cleanup);

const editorOf = (lines: string[], currentLine: number | null = null, errors: AssemblyError[] = []) => (
  <TouchEditor
    value={lines.join("\n")}
    onChange={() => {}}
    currentLine={currentLine}
    breakpoints={new Set()}
    onToggleBreakpoint={() => {}}
    assemblyErrors={errors}
    onDrop={() => {}}
  />
);

/** What scrolls: the numbers, the code and its text in one box. */
const scroller = () => screen.getByLabelText("assembly source").closest<HTMLElement>(".listing-scroll")!;
function scrollTo(top: number): void {
  scroller().scrollTop = top;
  fireEvent.scroll(scroller());
}

function drawnAt(lines: string[], line: number): { text: string; classes: string[] } {
  const { container } = render(editorOf(lines));
  scrollTo(line * 20);
  const numbers = [...container.querySelectorAll("[data-gutter-line]")];
  const row = container.querySelectorAll("pre > div")[numbers.findIndex((n) => n.getAttribute("data-gutter-line") === String(line))];
  return { text: row.textContent ?? "", classes: [...row.querySelectorAll("span")].map((span) => span.className) };
}

const FILE = Array.from({ length: 600 }, (_, i) => `        add     x0, x0, ${i + 1}`);

it("colours a line inside a block comment opened 500 lines above it", () => {
  const opened = drawnAt(["/* open", ...FILE.slice(1)], 501);
  expect(opened).toEqual({ text: "        add     x0, x0, 501", classes: [KIND_CLASS.comment] });
});

it("colours the line as code once the comment above is closed", () => {
  const closed = drawnAt(["/* open", "closed */", ...FILE.slice(2)], 501);
  expect(closed.text).toBe("        add     x0, x0, 501");
  expect(closed.classes).toContain(KIND_CLASS.keyword);
  expect(closed.classes).not.toContain(KIND_CLASS.comment);
});

it.each([
  ["a shorter program", ["        ret"]],
  ["no text at all", [""]],
])("takes %s in place of a long one that was scrolled far down", (_, lines) => {
  const { container, rerender } = render(editorOf(FILE));
  scrollTo(500 * 20);
  rerender(editorOf(lines));
  expect(screen.getByLabelText("assembly source")).toHaveProperty("value", lines[0]);
  // The browser moves the shorter text back into view, and says so.
  scrollTo(0);
  expect(container.querySelector("pre")?.textContent).toBe(lines[0]);
});

it("keeps the code under the text when the machine steps to a line the text no longer has", () => {
  const { container, rerender } = render(editorOf(["ret"], 600));
  // As in a browser, a text that fits cannot be scrolled.
  Object.defineProperty(scroller(), "scrollTop", { get: () => 0, set: () => {} });
  rerender(editorOf(["ret"], 601));
  expect(container.querySelector("pre")?.textContent).toBe("ret");
  expect(container.querySelector("pre")?.style.paddingTop).toBe("calc(0 * var(--high))");
  expect(container.querySelector("[data-gutter-line]")?.textContent).toBe("1");
});

it("draws a wavy line under the word at fault, over the same text, and leaves the rows as they are", () => {
  const lines = ["main:", "\tmvo\tw0, 0"];
  const mistake = { line: 2, column: 2, length: 3, what: "There is no instruction called `mvo`." };
  const { container, rerender } = render(editorOf(lines, null, [{ line: 2, message: mistake.what, mistake }]));
  const word = container.querySelector("pre .squiggly-error")!;
  expect(word.textContent).toBe("mvo");
  expect(word.parentElement).toHaveProperty("textContent", "\tmvo");
  expect(word.parentElement).toHaveProperty("style.top", "calc(1 * var(--high))");
  expect([...container.querySelectorAll("pre > div")].map((row) => row.textContent)).toEqual(lines);

  // A fault has a line and no word.
  rerender(editorOf(lines, null, [{ line: 2, message: "memory fault" }]));
  expect(container.querySelector(".squiggly-error")).toBeNull();
});

it("says a line stops the build on its number and under its word, with no colour behind either", () => {
  const mistake = { line: 2, column: 9, length: 3, what: "There is no instruction called `rte`." };
  const { container } = render(editorOf(["main:", "        rte // done"], null, [{ line: 2, message: mistake.what, mistake }]));
  expect([...container.querySelectorAll("[data-wrong]")].map((number) => number.textContent)).toEqual(["2"]);
  expect(container.querySelector(".squiggly-error")?.textContent).toBe("rte");
  expect(container.querySelector(".error-line-highlight")).toBeNull();
});
