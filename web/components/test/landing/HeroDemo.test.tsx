import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// The landing's demo is a program to look at: its finished run is there before
// any script, and its scroll boxes leave the page's own scroll alone.

const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: () => <div data-testid="editor" />,
}));

import { HeroDemo } from "@/components/landing/HeroDemo";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import { runPicture } from "@/lib/content/run-pictures";

beforeEach(() => void useEmulatorMock.mockReturnValue(makeHub()));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("HeroDemo", () => {
  it("shows its finished run with no emulator and no editor", async () => {
    const { container } = render(<HeroDemo picture={await runPicture(HERO_PROGRAM)} />);
    expect(container.querySelector(".run-drawing")).not.toBeNull();
    expect(container.querySelector(".run-timeline")?.textContent).toBe("end, step 87");
    expect(container.querySelector(".embed-area-console")?.textContent).toContain("tri(6) = 21");
    expect(await screen.findByRole("group", { name: "what printf did" })).toBeTruthy();
    expect(useEmulatorMock.mock.calls.filter(([isStarted]) => isStarted)).toEqual([]);
    expect(screen.queryByTestId("editor")).toBeNull();
  });

  it("gives wheel and touch to the page until the reader clicks into the demo", () => {
    const { container } = render(<HeroDemo />);
    const frame = container.querySelector("[data-embed]") as HTMLElement;
    const code = screen.getByRole("group", { name: "program source" });
    expect(frame.hasAttribute("data-hands-off")).toBe(true);
    fireEvent.wheel(code);
    fireEvent.touchStart(code);
    expect(frame.hasAttribute("data-hands-off")).toBe(true);
    fireEvent.click(code);
    expect(frame.hasAttribute("data-hands-off")).toBe(false);
  });

  it("names only the run button in the console's hint, since the demo has no step", () => {
    render(<HeroDemo />);
    expect(screen.getByText(/Press run under the editor/)).toBeTruthy();
    expect(screen.queryByText(/step or run/)).toBeNull();
  });
});
