// The touch editor draws only the rows near the screen, so a block comment
// opened far above them has to be known without drawing the lines in between,
// and a text that no longer reaches those rows has to be taken as well.
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TouchEditor } from "@/components/playground/TouchEditor";
import { KIND_CLASS } from "@/lib/asm/highlight-arm64";

afterEach(cleanup);

const editorOf = (lines: string[], currentLine: number | null = null) => (
  <TouchEditor
    value={lines.join("\n")}
    onChange={() => {}}
    currentLine={currentLine}
    breakpoints={new Set()}
    onToggleBreakpoint={() => {}}
    assemblyErrors={[]}
    onDrop={() => {}}
  />
);

function drawnAt(lines: string[], line: number): { text: string; classes: string[] } {
  const { container } = render(editorOf(lines));
  const box = screen.getByLabelText("assembly source");
  box.scrollTop = line * 24;
  fireEvent.scroll(box);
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
  const box = screen.getByLabelText("assembly source");
  box.scrollTop = 500 * 24;
  fireEvent.scroll(box);
  rerender(editorOf(lines));
  expect(box).toHaveProperty("value", lines[0]);
  // The browser moves the shorter text back into view, and says so.
  box.scrollTop = 0;
  fireEvent.scroll(box);
  expect(container.querySelector("pre")?.textContent).toBe(lines[0]);
});

it("keeps the code under the text when the machine steps to a line the text no longer has", () => {
  const { container, rerender } = render(editorOf(["ret"], 600));
  // As in a browser, a text that fits cannot be scrolled.
  Object.defineProperty(screen.getByLabelText("assembly source"), "scrollTop", { get: () => 0, set: () => {} });
  rerender(editorOf(["ret"], 601));
  expect(container.querySelector("pre")?.style.transform).toBe("translate(0px, 12px)");
});
