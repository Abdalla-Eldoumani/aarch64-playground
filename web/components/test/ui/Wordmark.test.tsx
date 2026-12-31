import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Wordmark } from "@/components/ui/Wordmark";

afterEach(() => cleanup());

describe("Wordmark", () => {
  it("renders one home link whose accessible name carries the visible brand text", () => {
    render(<Wordmark />);

    const link = screen.getByRole("link", { name: /aarch64/i });
    expect(link.getAttribute("href")).toBe("/");

    // The name and the screen-reader-only " home" name one link, not two.
    expect(screen.getByRole("link", { name: /home/i })).toBe(link);
  });

  it("carries no aria-label that could diverge from the visible text", () => {
    // An aria-label would replace the visible name in the link's name,
    // so a screen reader could say something the screen does not.
    render(<Wordmark />);
    const link = screen.getByRole("link", { name: /aarch64/i });
    expect(link.getAttribute("aria-label")).toBeNull();
    expect(link.getAttribute("aria-labelledby")).toBeNull();
  });

  it("keeps one home link with no aria-label when the label shows", () => {
    render(<Wordmark />);
    const link = screen.getByRole("link", { name: /^AArch64 Playground ?home$/ });
    expect(link.getAttribute("aria-label")).toBeNull();
    // The whole name shows at every width: the smallest phone has room for it.
    expect(link.className).not.toMatch(/hidden/);
  });
});
