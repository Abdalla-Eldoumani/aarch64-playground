// The touch editor draws only the rows near the screen, so a block comment
// opened far above them has to be known without drawing the lines in between.
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TouchEditor } from "@/components/playground/TouchEditor";
import { KIND_CLASS } from "@/lib/asm/highlight-arm64";

afterEach(cleanup);

function drawnAt(lines: string[], line: number): { text: string; classes: string[] } {
  const { container } = render(
    <TouchEditor
      value={lines.join("\n")}
      onChange={() => {}}
      currentLine={null}
      breakpoints={new Set()}
      onToggleBreakpoint={() => {}}
      assemblyErrors={[]}
      onDrop={() => {}}
    />,
  );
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
