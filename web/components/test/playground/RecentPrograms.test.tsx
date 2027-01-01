import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RecentPrograms } from "@/components/playground/RecentPrograms";

afterEach(() => cleanup());

/** Open the custom select's listbox. */
function openList(): HTMLElement {
  fireEvent.click(screen.getByRole("combobox", { name: "load recent program" }));
  return screen.getByRole("listbox");
}

function pick(label: string) {
  const option = Array.from(
    openList().querySelectorAll('[role="option"]'),
  ).find((candidate) => candidate.textContent === label)!;
  fireEvent.pointerDown(option);
}

describe("RecentPrograms", () => {
  it("disables the select when no entries are present", () => {
    render(<RecentPrograms entries={[]} onLoad={() => {}} onClear={() => {}} />);
    const trigger = screen.getByRole("combobox", {
      name: "load recent program",
    }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
  });

  it("renders one option per entry plus 'clear history'", () => {
    const entries = [
      { id: "a", name: "first.asm", body: "// a", savedAt: 1 },
      { id: "b", name: "second.asm", body: "// b", savedAt: 2 },
    ];
    render(<RecentPrograms entries={entries} onLoad={() => {}} onClear={() => {}} />);
    openList();
    const options = screen.getAllByRole("option").map((o) => o.textContent);
    expect(options).toContain("first.asm");
    expect(options).toContain("second.asm");
    expect(options).toContain("clear history");
  });

  it("lists them under today, this week and older, and says no day that has none", () => {
    const day = 24 * 60 * 60 * 1000;
    const groups = (entries: number[]) => {
      render(
        <RecentPrograms
          entries={entries.map((ago, i) => ({ id: `${i}`, name: `${ago}.s`, body: `${ago}`, savedAt: Date.now() - ago * day }))}
          onLoad={() => {}}
          onClear={() => {}}
        />,
      );
      const listed = new Set(Array.from(openList().querySelectorAll('[role="option"]')).map((option) => option.parentElement!));
      const said = [...listed].map((group) => Array.from(group.children).map((line) => line.textContent));
      cleanup();
      return said;
    };
    expect(groups([0, 2, 3, 30])).toEqual([["Today", "0.s"], ["This week", "2.s", "3.s"], ["Older", "30.s"], ["clear history"]]);
    expect(groups([0])).toEqual([["Today", "0.s"], ["clear history"]]);
  });

  it("calls onLoad with the entry body when picked", () => {
    const onLoad = vi.fn();
    const entries = [{ id: "a", name: "first.asm", body: "// the body", savedAt: 1 }];
    render(<RecentPrograms entries={entries} onLoad={onLoad} onClear={() => {}} />);
    pick("first.asm");
    expect(onLoad).toHaveBeenCalledWith(entries[0]);
  });

  it("calls onClear when the user picks 'clear history'", () => {
    const onClear = vi.fn();
    const entries = [{ id: "a", name: "first.asm", body: "// a", savedAt: 1 }];
    render(<RecentPrograms entries={entries} onLoad={() => {}} onClear={onClear} />);
    pick("clear history");
    expect(onClear).toHaveBeenCalled();
  });

  it.each([
    [[{ kept: true }], "It deletes the program in it, and you cannot get it back. Press OK to delete it,"],
    [[{ kept: true }, {}, {}], "It deletes all 3 programs in it, and you cannot get them back. Press OK to delete them,"],
    [
      [{ kept: true, files: [{ name: "a.s", body: "" }] }, {}],
      "It deletes all 2 programs in it, one of them with helper files, and you cannot get them back. Press OK to delete them,",
    ],
  ])("asks before clearing a list with a program of the student's, whatever its files", (list, says) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onClear = vi.fn();
    const entries = list.map((e, i) => ({ id: `${i}`, name: `lab ${i}`, body: `${i}`, savedAt: i, ...e }));
    render(<RecentPrograms entries={entries} onLoad={() => {}} onClear={onClear} />);
    pick("clear history");
    expect(confirm.mock.calls).toEqual([[`Clear the recent list? ${says} or Cancel to keep the list.`]]);
    expect(onClear).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    pick("clear history");
    expect(onClear).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
  });

  it("keeps the focus on its button when clearing the list empties it, until the focus moves on", () => {
    const entries = [{ id: "a", name: "first.asm", body: "// a", savedAt: 1 }];
    const show = (list: typeof entries) => <RecentPrograms entries={list} onLoad={() => {}} onClear={() => {}} />;
    const { rerender } = render(show(entries));
    pick("clear history");
    rerender(show([]));
    const button = screen.getByRole("combobox", { name: "load recent program" });
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.blur(button);
    expect(button).toHaveProperty("disabled", true);
  });

  it("names the files a program has, and tells apart two that would read the same", () => {
    const at = new Date(2026, 8, 1, 10, 9).getTime();
    const file = (name: string) => ({ name, body: "" });
    const entries = [
      { id: "a", name: "my lab", body: "a", savedAt: at },
      { id: "b", name: "my lab", body: "b", savedAt: at, files: [file("twice.s")] },
      { id: "c", name: "my lab", body: "c", savedAt: at, files: [file("a.s"), file("b.s")] },
      { id: "d", name: "x".repeat(48), body: "d", savedAt: at },
      { id: "e", name: "x".repeat(48), body: "e", savedAt: at + 3_600_000 },
      { id: "f", name: "same minute", body: "f", savedAt: at },
      { id: "g", name: "same minute", body: "g", savedAt: at + 1 },
      { id: "h", name: "x".repeat(48), body: "h", savedAt: at, files: [file(`${"y".repeat(60)}.s`)] },
      { id: "i", name: "word ".repeat(9).trim(), body: "i", savedAt: at, files: [file("any.s")] },
    ];
    render(<RecentPrograms entries={entries} onLoad={() => {}} onClear={() => {}} />);
    openList();
    const labels = screen.getAllByRole("option").map((o) => o.textContent ?? "");
    expect(labels.slice(0, 3)).toEqual(["my lab", "my lab + twice.s", "my lab + 2 files"]);
    expect(labels[3]).toMatch(/^x+, .*10.09/);
    expect(labels[4]).toMatch(/^x+, .*11.09/);
    expect(labels[5]).toMatch(/^same minute, .* #6$/);
    expect(labels[7]).toMatch(/^x+ \+ 1 file$/);
    expect(labels[8]).toMatch(/^(word )+\+ any\.s$/);
    expect(new Set(labels).size).toBe(labels.length);
    // One line of a 375px phone's list.
    expect(Math.max(...labels.map((label) => label.length))).toBeLessThanOrEqual(48);
  });

  it("falls back to '(untitled)' for entries with empty names", () => {
    const entries = [{ id: "a", name: "", body: "// a", savedAt: 1 }];
    render(<RecentPrograms entries={entries} onLoad={() => {}} onClear={() => {}} />);
    openList();
    expect(screen.getByText("(untitled)")).toBeTruthy();
  });
});
