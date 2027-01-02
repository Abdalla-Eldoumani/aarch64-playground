import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes, ReactNode } from "react";

// prefetch is a next/link prop, not a DOM attribute, so only a recorder can see it.
vi.mock("next/link", () => ({
  default: ({ href, prefetch, children, ...rest }: { href: string; prefetch?: boolean | null; children?: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));

import { WhereToGo } from "@/components/landing/WhereToGo";
import { loadExerciseIndex } from "@/lib/content/exercises";
import { loadLessonIndex } from "@/lib/content/lessons";
import { NAV_ROUTES } from "@/lib/content/site";

afterEach(() => cleanup());

describe("WhereToGo", () => {
  it("has one line for each place of the site's bar besides the playground, by its own name", () => {
    render(<WhereToGo />);
    const links = screen.getAllByRole("link");
    expect(links.map((link) => [link.textContent, link.getAttribute("href")])).toEqual(
      NAV_ROUTES.filter(({ href }) => href !== "/playground").map(({ label, href }) => [label, href]),
    );
    for (const link of links) expect(link.getAttribute("data-prefetch")).toBe("false");
  });

  it("counts the lessons and the exercises there are", () => {
    render(<WhereToGo />);
    expect(screen.getByText(new RegExp(`^${loadLessonIndex().length} lessons`))).toBeTruthy();
    expect(screen.getByText(new RegExp(`^${loadExerciseIndex().length} exercises`))).toBeTruthy();
  });

  it("shows a piece of each: four runs, four inputs of an exercise, one instruction", () => {
    render(<WhereToGo />);
    const [learn, practice, reference] = screen.getAllByRole("listitem");
    expect(learn.querySelectorAll("svg.run-small")).toHaveLength(4);
    expect(within(practice).getAllByText(/^n =/).map((input) => input.textContent)).toEqual([
      "n = 10 passed",
      "n = 0 passed",
      "n = \u22125 passed",
      "n = 1 passed",
    ]);
    expect(reference.querySelector("code")?.textContent).toBe("madd x0, x1, x2, x3");
  });
});
