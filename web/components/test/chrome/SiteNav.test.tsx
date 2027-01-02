import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// usePathname must resolve to a real route so the active-route assertion below is
// meaningful; "/practice" is one of the four nav routes.
vi.mock("next/navigation", () => ({
  usePathname: () => "/practice",
}));

import { SiteNav } from "@/components/chrome/SiteNav";
import { NAV_ROUTES } from "@/lib/content/site";

afterEach(() => cleanup());

describe("SiteNav", () => {
  // The inset is a utility on the bar itself, so a second top padding added
  // later sits in the same class list where Tailwind's order decides openly,
  // not under a global rule that silently overrode it.
  it("takes the notch's safe area as its only top padding", () => {
    render(<SiteNav />);
    const classes = screen.getByRole("navigation", { name: "primary" }).className.split(/\s+/);
    expect(classes).toContain("pt-[var(--safe-top)]");
    expect(classes.filter((c) => /^(p|py|pt)-/.test(c))).toEqual(["pt-[var(--safe-top)]"]);
  });

  // Tailwind's boxes are border-box, so a bar of 56px with the inset as top
  // padding left the row a 9px strip under a 47px notch and the toggle hung
  // into the status bar. The inset is added to the height instead.
  it("adds the safe area to the bar's height, so the row below keeps its own", () => {
    render(<SiteNav />);
    const classes = screen.getByRole("navigation", { name: "primary" }).className.split(/\s+/);
    expect(classes).toContain("h-[calc(50px+var(--safe-top))]");
    expect(classes.filter((c) => /^(md:)?h-/.test(c)).every((c) => c.includes("var(--safe-top)"))).toBe(true);
  });

  // Nothing scrolls under the bar. A blur behind it takes WebKit up to a second
  // of the first frame on a computer without a graphics card.
  it("is opaque and blurs nothing", () => {
    render(<SiteNav />);
    const classes = screen.getByRole("navigation", { name: "primary" }).className;
    expect(classes).toContain("bg-desk");
    expect(classes).not.toMatch(/blur|filter/);
  });

  it("carries the site's name, the routes and the github link, and marks the active route", () => {
    render(<SiteNav />);

    expect(screen.getByRole("link", { name: /^AArch64 Playground ?home$/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: "source on github" }).getAttribute("rel")).toBe("noreferrer noopener");

    // All four routes render as links pointing at their own hrefs.
    expect(NAV_ROUTES).toHaveLength(4);
    for (const route of NAV_ROUTES) {
      const link = screen.getByRole("link", { name: route.label });
      expect(link.getAttribute("href")).toBe(route.href);
    }

    // Exactly the current route (/practice) is flagged aria-current="page";
    // a different route is not.
    expect(
      screen.getByRole("link", { name: "Practice" }).getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("link", { name: "Learn" }).getAttribute("aria-current"),
    ).toBeNull();
  });

  it("has one link to the playground", () => {
    render(<SiteNav />);
    const hrefs = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(hrefs.filter((href) => href === "/playground")).toHaveLength(1);
  });

  it("shows the star count in the source link when one is passed", () => {
    render(<SiteNav stars={214} />);

    // The count is spelled into the accessible name; the numeral itself is
    // aria-hidden, so the link is still one target with one label.
    const github = screen.getByRole("link", {
      name: "source on github, 214 stars",
    });
    expect(github.getAttribute("rel")).toBe("noreferrer noopener");
    expect(screen.getByText("214")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "source on github" })).toBeNull();
  });

  it("shortens a count over a thousand and still says it whole", () => {
    render(<SiteNav stars={1204} />);
    expect(
      screen.getByRole("link", { name: "source on github, 1204 stars" }),
    ).toBeTruthy();
    expect(screen.getByText("1.2k")).toBeTruthy();
  });

  it("says star, not stars, at a count of one", () => {
    render(<SiteNav stars={1} />);
    expect(
      screen.getByRole("link", { name: "source on github, 1 star" }),
    ).toBeTruthy();
  });

  it("keeps exactly one reachable theme control", () => {
    render(<SiteNav />);
    // With the drawer closed the bar's is the only one in the document.
    const buttons = screen.getAllByRole("button", { name: /^theme/ });
    expect(buttons).toHaveLength(1);
    expect(screen.getAllByRole("radiogroup", { name: "theme" })).toHaveLength(1);
    // No width hides it (jsdom runs no media queries, so this reads the
    // classes), and the drawer's own copy comes only with the drawer, which
    // covers the bar.
    for (let at: Element | null = buttons[0]; at; at = at.parentElement) {
      expect(at.className).not.toMatch(/(?:^|\s)hidden(?:\s|$)/);
    }
  });
});
