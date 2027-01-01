import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import toast from "react-hot-toast";
import { SavesPanel, type SavesPanelProps } from "@/components/panels/SavesPanel";
import { putSave } from "@/lib/playground/named-saves";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

function renderPanel(overrides: Partial<SavesPanelProps> = {}) {
  const props: SavesPanelProps = {
    savedStates: [],
    onSaveState: vi.fn(),
    onLoadState: vi.fn(),
    onDeleteState: vi.fn(),
    source: "// buffer\nret",
    args: "",
    stepCount: 0,
    step: 0,
    onLoadProgram: vi.fn(() => true),
    onRestoreBookmark: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  render(<SavesPanel {...props} />);
  return props;
}

describe("SavesPanel bookmark load", () => {
  it("loads the whole bookmark in one handoff, then restores it", async () => {
    act(() => {
      putSave({
        name: "week8 walk",
        source: "mov x0, 7",
        args: "./prog 2",
        stdin: "85\n",
        stepCount: 3,
        savedAt: new Date().toISOString(),
      });
    });
    const props = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    // One handoff carries source, args, and stdin, so a later re-assemble
    // reuses the bookmark's inputs, not the previous program's.
    expect(props.onLoadProgram).toHaveBeenCalledWith({
      source: "mov x0, 7",
      label: "week8 walk",
      args: "./prog 2",
      stdin: "85\n",
    });
    await vi.waitFor(() =>
      expect(props.onRestoreBookmark).toHaveBeenCalledWith({
        source: "mov x0, 7",
        args: "./prog 2",
        stdin: "85\n",
        stepCount: 3,
      }),
    );
    // The handoff comes first, or the restore would step the program it
    // replaced.
    expect(
      (props.onLoadProgram as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0],
    ).toBeLessThan(
      (props.onRestoreBookmark as ReturnType<typeof vi.fn>).mock
        .invocationCallOrder[0],
    );
  });

  it("says that the program ran with the files as they are now, where there are any", async () => {
    act(() => {
      putSave({ name: "walk", source: "ret", stepCount: 30, step: 9, savedAt: new Date().toISOString() });
    });
    const said = vi.spyOn(toast, "success").mockReturnValue("");
    const verdict = vi.fn(async () => ({ success: true, stepped: 30, step: 9, hasFiles: true }));
    renderPanel({ onRestoreBookmark: verdict });
    const load = () => act(async () => void fireEvent.click(screen.getByRole("button", { name: "Load" })));
    await load();
    verdict.mockResolvedValue({ success: true, stepped: 12, step: 4, hasFiles: true });
    await load();
    verdict.mockResolvedValue({ success: true, stepped: 30, step: 9, hasFiles: false });
    await load();
    expect(said.mock.calls.map(([words]) => words)).toEqual([
      "restored walk (step 9), with the files as they are now",
      "restored walk (stopped at step 4 of 9), with the files as they are now",
      "restored walk (step 9)",
    ]);
  });

  it("restores nothing when the student declines to replace their work", async () => {
    act(() => {
      putSave({ name: "walk", source: "ret", stepCount: 2, savedAt: new Date().toISOString() });
    });
    const props = renderPanel({ onLoadProgram: vi.fn(() => false) });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(props.onLoadProgram).toHaveBeenCalledTimes(1);
    // A declined load keeps the current program, so stepping it to the
    // bookmark's step would walk the wrong program.
    await act(async () => {});
    expect(props.onRestoreBookmark).not.toHaveBeenCalled();
  });

  it("a bookmark without args or stdin still hands off with both undefined", () => {
    act(() => {
      putSave({
        name: "plain",
        source: "ret",
        stepCount: 0,
        savedAt: new Date().toISOString(),
      });
    });
    const props = renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    // No args and no stdin in the save means none in the handoff: the
    // delivery clears the previous program's inputs rather than keeping them.
    expect(props.onLoadProgram).toHaveBeenCalledWith({
      source: "ret",
      label: "plain",
      args: undefined,
      stdin: undefined,
    });
  });
});
