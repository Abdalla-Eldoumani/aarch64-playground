// The touch editor draws only the rows near the screen, so a block comment
// opened far above them has to be known without drawing the lines in between,
// and a text that no longer reaches those rows has to be taken as well.
import { afterEach, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { cloneElement } from "react";
import { TouchEditor, type TouchEditorProps } from "@/components/playground/TouchEditor";
import { KIND_CLASS } from "@/lib/asm/highlight-arm64";
import type { AssemblyError } from "@/lib/emulator/emulator-state";
import type { FileMarks } from "@/lib/emulator/semicolon-note";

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

/** What the assembler told of a file whose `line` ends in a comment of that `text`. */
const readAsComment = (lines: string[], line: number, text: string): FileMarks => {
  const column = lines[line - 1].length - text.length + 1;
  const tokens = [{ text: lines[line - 1].slice(0, column - 1), kind: "text" as const }, { text, kind: "comment" as const }];
  return { file: null, text: lines.join("\n"), marks: [{ line, column, end: column + text.length, runs: false, tokens }] };
};

function drawnAt(lines: string[], line: number, semicolons?: FileMarks): { text: string; classes: string[] } {
  const { container } = render(cloneElement(editorOf(lines), { semicolons }));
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

it("colours the text after a `;` as the assembler read it, and marks the statement that is next", () => {
  const lines = ["main:   b done ; mov w0, 1", "        nop ; b done"];
  const editor = (props: Partial<TouchEditorProps>) => (
    <TouchEditor
      value={lines.join("\n")}
      onChange={() => {}}
      currentLine={null}
      breakpoints={new Set()}
      onToggleBreakpoint={() => {}}
      assemblyErrors={[]}
      onDrop={() => {}}
      {...props}
    />
  );
  const { container, rerender } = render(editor({}));
  const spans = (row: number) => [...container.querySelectorAll("pre > div")[row].querySelectorAll("span")];
  const comment = (row: number) => spans(row).filter((span) => span.className === KIND_CLASS.comment).map((span) => span.textContent);
  expect(comment(1)).toEqual([]);

  const semicolons = readAsComment(lines, 2, "; b done");
  rerender(editor({ semicolons }));
  expect(comment(0)).toEqual([]);
  expect(comment(1)).toEqual(["; b done"]);
  // An edited line is read by its shape again.
  rerender(editor({ semicolons, value: `${lines.join("\n")}s` }));
  expect(comment(1)).toEqual([]);

  rerender(editor({ currentLine: 1, currentSpan: [18, 27] }));
  const next = spans(0).filter((span) => span.className.includes("--amber"));
  expect(next.map((span) => span.textContent).join("")).toBe("mov w0, 1");
  expect(container.querySelectorAll("pre > div")[0].textContent).toBe(lines[0]);
});

it("colours that text far down a program too", () => {
  const lines = FILE.with(499, "        nop ; b done");
  const { text, classes } = drawnAt(lines, 500, readAsComment(lines, 500, "; b done"));
  expect(text).toBe(lines[499]);
  expect(classes.at(-1)).toBe(KIND_CLASS.comment);
});

it("draws a wavy line under the word at fault, over the same text, and leaves the rows as they are", () => {
  const lines = ["main:", "\tmvo\tw0, 0"];
  const mistake = { line: 2, column: 2, length: 3, what: "There is no instruction called `mvo`." };
  const { container, rerender } = render(editorOf(lines, null, [{ line: 2, message: mistake.what, mistake }]));
  const word = container.querySelector("pre .squiggly-error")!;
  expect(word.textContent).toBe("mvo");
  expect(word.parentElement).toHaveProperty("textContent", "\tmvo");
  expect(word.parentElement).toHaveProperty("style.top", "24px");
  expect([...container.querySelectorAll("pre > div")].map((row) => row.textContent)).toEqual(lines);

  // A fault has a line and no word.
  rerender(editorOf(lines, null, [{ line: 2, message: "memory fault" }]));
  expect(container.querySelector(".squiggly-error")).toBeNull();
});
