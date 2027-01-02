import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { CREDIBILITY } from "@/lib/content/site";

// Stub the four sections so this test checks only the order the page stacks
// them in, without loading the Monaco editor, the WASM worker, or the shared
// playground that the live Hero brings in. Each section has its own test.
vi.mock("@/components/landing/Hero", async () => {
  const React = await import("react");
  return { Hero: () => React.createElement("div", { "data-testid": "hero" }) };
});
vi.mock("@/components/landing/WhereToGo", async () => {
  const React = await import("react");
  return { WhereToGo: () => React.createElement("div", { "data-testid": "routes" }) };
});
vi.mock("@/components/landing/PickYourPaper", async () => {
  const React = await import("react");
  return { PickYourPaper: () => React.createElement("div", { "data-testid": "papers" }) };
});
vi.mock("@/components/landing/FeatureCatalog", async () => {
  const React = await import("react");
  return {
    FeatureCatalog: () =>
      React.createElement("div", { "data-testid": "catalog" }),
  };
});

import LandingPage from "./page";

afterEach(() => cleanup());

describe("landing composition", () => {
  it("renders the hero, routes, and catalog sections", async () => {
    render(await LandingPage());
    expect(screen.getByTestId("hero")).toBeTruthy();
    expect(screen.getByTestId("routes")).toBeTruthy();
    expect(screen.getByTestId("catalog")).toBeTruthy();
  });

  it("stacks the sections in document order", async () => {
    const { container } = render(await LandingPage());
    const order = Array.from(
      container.querySelectorAll("[data-testid]"),
    ).map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual(["hero", "routes", "papers", "catalog"]);
  });

  it("ships no footer of its own; the single footer comes from the layout", async () => {
    render(await LandingPage());
    // The footer carries the repository, license, and disclaimer, so the page
    // must not restate them.
    expect(screen.queryByRole("contentinfo")).toBeNull();
    expect(screen.queryByText(new RegExp(CREDIBILITY.disclaimer))).toBeNull();
  });
});
