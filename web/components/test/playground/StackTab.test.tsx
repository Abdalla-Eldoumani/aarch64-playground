// Pins the playground stack tab's three versions: it opens on the frames, the
// switch in its header shows the bytes or the calls, and the choice outlives
// the tab. The choice is one per viewer: every copy on the page and another
// tab follow it, even when storage throws. Where it has the steps too, they
// take turns with the stack.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { PointerContext } from "@/components/panels/slot-pointer";
import { StackTab } from "@/components/playground/StackTab";

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const views = { frames: <div data-testid="frames" />, bytes: <div data-testid="bytes" />, calls: <div data-testid="calls" /> };
const tab = () => render(<StackTab {...views} />);
const press = (name: string) =>
  fireEvent.click(within(screen.getByRole("group", { name: "frames or bytes" })).getByRole("button", { name }));

describe("StackTab", () => {
  it("opens on the frames", () => {
    tab();
    expect(screen.getByTestId("frames")).toBeTruthy();
    expect(screen.queryByTestId("bytes")).toBeNull();
  });

  it("switches to the bytes and back, keeping the choice for the next visit", () => {
    tab();
    press("Bytes");
    expect(screen.getByTestId("bytes")).toBeTruthy();
    cleanup();
    tab();
    expect(screen.getByTestId("bytes")).toBeTruthy();
    press("Frames");
    expect(screen.getByTestId("frames")).toBeTruthy();
    expect(window.localStorage.getItem("aarch64-playground:stack-bytes")).toBe("0");
  });

  it("keeps the calls for the next visit too", () => {
    tab();
    press("Calls");
    expect(screen.getByTestId("calls")).toBeTruthy();
    expect(screen.queryByTestId("frames")).toBeNull();
    cleanup();
    tab();
    expect(screen.getByTestId("calls")).toBeTruthy();
  });

  it("offers no steps where the host has none", () => {
    tab();
    expect(screen.queryByRole("group", { name: "stack or steps" })).toBeNull();
  });

  it("puts the steps in the stack's place, and the slot that a register points to brings the stack back", () => {
    const at = (reveal: number) => (
      <PointerContext.Provider value={{ pointed: { reg: 1, reveal }, point: vi.fn() }}>
        <StackTab {...views} steps={<div data-testid="steps" />} />
      </PointerContext.Provider>
    );
    const { rerender } = render(at(1));
    const steps = screen.getByRole("button", { name: "Steps" });
    expect(steps.getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByTestId("frames")).toBeTruthy();
    fireEvent.click(steps);
    expect(steps.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("steps")).toBeTruthy();
    expect(screen.queryByTestId("frames")).toBeNull();
    expect(screen.queryByRole("group", { name: "frames or bytes" })).toBeNull();
    rerender(at(2));
    expect(screen.getByTestId("frames")).toBeTruthy();
    expect(screen.queryByTestId("steps")).toBeNull();
  });

  function pair() {
    render(
      <>
        <StackTab frames={<div data-testid="frames-a" />} bytes={<div data-testid="bytes-a" />} calls={null} />
        <StackTab frames={<div data-testid="frames-b" />} bytes={<div data-testid="bytes-b" />} calls={null} />
      </>,
    );
    return screen.getAllByRole("group", { name: "frames or bytes" });
  }

  it("moves every copy on the page at once", () => {
    const [first] = pair();
    fireEvent.click(within(first).getByRole("button", { name: "Bytes" }));
    expect(screen.getByTestId("bytes-a")).toBeTruthy();
    expect(screen.getByTestId("bytes-b")).toBeTruthy();
  });

  it("follows a change made in another tab", () => {
    tab();
    act(() => {
      window.localStorage.setItem("aarch64-playground:stack-bytes", "1");
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "aarch64-playground:stack-bytes",
          newValue: "1",
          storageArea: window.localStorage,
        }),
      );
    });
    expect(screen.getByTestId("bytes")).toBeTruthy();
  });

  it("still moves every copy on the page when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("blocked");
    });
    const [first] = pair();
    fireEvent.click(within(first).getByRole("button", { name: "Bytes" }));
    expect(screen.getByTestId("bytes-a")).toBeTruthy();
    expect(screen.getByTestId("bytes-b")).toBeTruthy();
  });
});
