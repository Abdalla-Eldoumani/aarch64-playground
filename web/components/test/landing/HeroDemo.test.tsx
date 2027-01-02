import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The landing's demo is a program to look at: its finished run is there before
// any script, and its scroll boxes leave the page's own scroll alone.

const useEmulatorMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/emulator/use-emulator", () => ({ useEmulator: useEmulatorMock }));
vi.mock("@/components/playground/lazy-editor", () => ({
  Editor: () => <div data-testid="editor" />,
}));

import { HeroDemo } from "@/components/landing/HeroDemo";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import { HERO_NOTE, HERO_PROGRAM } from "@/lib/content/landing-content";
import { runPicture } from "@/lib/content/run-pictures";

beforeEach(() => void useEmulatorMock.mockReturnValue(makeHub()));
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("HeroDemo", () => {
  it("shows its finished run with no emulator and no editor", async () => {
    const { container } = render(<HeroDemo picture={await runPicture(HERO_PROGRAM, { note: HERO_NOTE })} href="/playground" />);
    expect(container.querySelector(".run-drawing")).not.toBeNull();
    expect(container.querySelector(".run-timeline")?.textContent).toBe("end, step 87");
    expect(container.querySelector(".listing-name")?.textContent).toBe("tri.s");
    expect(container.querySelector(".embed-said")?.textContent).toBe("Line 44: main returns 0 and the program ends");
    // From the cmp before line 31's first step to line 40's last.
    const note = container.querySelector<HTMLElement>(".listing-picture > .noted > div")!;
    expect(note.textContent).toBe(HERO_NOTE.text);
    expect([note.style.getPropertyValue("--i"), note.style.getPropertyValue("--steps")]).toEqual(["5", "78"]);
    expect(container.querySelector(".embed-area-console")?.textContent).toContain("tri(6) = 21");
    expect(await screen.findByRole("group", { name: "what printf did" })).toBeTruthy();
    expect(useEmulatorMock.mock.calls.filter(([isStarted]) => isStarted)).toEqual([]);
    expect(screen.queryByTestId("editor")).toBeNull();
  });

  it("gives wheel and touch to the page until the reader clicks into the demo", () => {
    const { container } = render(<HeroDemo href="/playground" />);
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
    render(<HeroDemo href="/playground" />);
    expect(screen.getByText(/Press run above the editor/)).toBeTruthy();
    expect(screen.queryByText(/step or run/)).toBeNull();
  });

  describe("pause", () => {
    /** What the stylesheet does in a browser: jsdom has no animations. */
    function uncovering() {
      const animation = { animationName: "uncover", finished: Promise.resolve(), end: () => {}, breakOff: () => {}, pause: vi.fn(), play: vi.fn() };
      const begin = () => {
        animation.finished = new Promise<void>((resolve, reject) => Object.assign(animation, { end: () => (resolve(), begin()), breakOff: reject }));
      };
      begin();
      const other = { animationName: "", finished: Promise.resolve(), pause: vi.fn(), play: vi.fn() };
      Object.defineProperty(HTMLElement.prototype, "getAnimations", { configurable: true, value: () => [animation, other] });
      return { animation, other };
    }
    afterEach(() => void delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations);

    it("holds the drawing while it is uncovered, lets it go on, and shows it again", async () => {
      const { animation, other } = uncovering();
      render(<HeroDemo picture={await runPicture(HERO_PROGRAM)} href="/playground" />);
      fireEvent.click(screen.getByRole("button", { name: "pause" }));
      expect(animation.pause).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: "play" }));
      expect(animation.play).toHaveBeenCalledTimes(1);
      animation.end();
      fireEvent.click(await screen.findByRole("button", { name: "play" }));
      expect(animation.play).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("button", { name: "pause" })).toBeTruthy();
      expect(other.pause).not.toHaveBeenCalled();
    });

    it("has nothing left to hold once the picture goes", async () => {
      const { animation } = uncovering();
      render(<HeroDemo href="/playground" />);
      animation.breakOff();
      expect(await screen.findByRole("button", { name: "play" })).toBeTruthy();
    });

    it("keeps a picture that a turned phone broke off from playing by itself, until play is pressed", async () => {
      const { animation } = uncovering();
      const { container } = render(<HeroDemo picture={await runPicture(HERO_PROGRAM)} href="/playground" />);
      const frame = container.querySelector(".embed-home")!;
      expect(frame.classList).not.toContain("embed-over");
      fireEvent.click(screen.getByRole("button", { name: "pause" }));
      animation.breakOff();
      await waitFor(() => expect(frame.classList).toContain("embed-over"));
      fireEvent.click(screen.getByRole("button", { name: "play" }));
      expect(frame.classList).not.toContain("embed-over");
      expect(screen.getByRole("button", { name: "pause" })).toBeTruthy();
    });

    it("starts no emulator and takes no wheel from the page", () => {
      uncovering();
      const { container } = render(<HeroDemo href="/playground" />);
      const pause = screen.getByRole("button", { name: "pause" });
      fireEvent.pointerDown(pause);
      fireEvent.focusIn(pause);
      fireEvent.click(pause);
      expect(useEmulatorMock.mock.calls.filter(([isStarted]) => isStarted)).toEqual([]);
      expect(container.querySelector("[data-hands-off]")).not.toBeNull();
    });

    it("runs the program where there is no picture left to uncover", async () => {
      const hub = makeHub();
      useEmulatorMock.mockReturnValue(hub);
      render(<HeroDemo href="/playground" />);
      fireEvent.click(await screen.findByRole("button", { name: "play" }));
      await waitFor(() => expect(hub.assemble).toHaveBeenCalled());
    });
  });
});
