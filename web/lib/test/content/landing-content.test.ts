import { describe, expect, it } from "vitest";
import { FEATURES, ROUTE_REGISTERS, HERO_PROGRAM } from "@/lib/content/landing-content";
import { NAV_ROUTES } from "@/lib/content/site";

describe("landing data", () => {
  it("FEATURES is a non-empty catalog with a title and description per entry", () => {
    // Adding a feature is one entry, so only the shape is checked: every entry
    // needs a title and a description to render.
    expect(FEATURES.length).toBeGreaterThanOrEqual(3);
    for (const feature of FEATURES) {
      expect(feature.title.trim().length).toBeGreaterThan(0);
      expect(feature.description.trim().length).toBeGreaterThan(0);
    }
  });

  it("ROUTE_REGISTERS is four rows with the playground primary, reusing NAV_ROUTES", () => {
    expect(ROUTE_REGISTERS).toHaveLength(4);

    const primary = ROUTE_REGISTERS.filter((row) => row.primary);
    expect(primary).toHaveLength(1);
    expect(primary[0].href).toBe("/playground");

    // The non-primary rows reuse the Learn / Practice / Reference hrefs straight
    // from NAV_ROUTES so the addresses can never drift from the canonical source.
    const expectedSecondary = NAV_ROUTES.filter(
      (route) => route.href !== "/playground",
    ).map((route) => route.href);
    const nonPrimary = ROUTE_REGISTERS.filter((row) => !row.primary).map(
      (row) => row.href,
    );
    expect(nonPrimary).toEqual(expectedSecondary);
  });

  it("HERO_PROGRAM is a lowercase course-style snippet that prints", () => {
    // Only the structure is checked here; the deployed hero's visuals are
    // checked in a browser.
    expect(HERO_PROGRAM).toContain("define(");
    expect(HERO_PROGRAM).toContain("main:");
    expect(HERO_PROGRAM).toContain(".global");
    expect(HERO_PROGRAM).toMatch(/stp\s+fp,\s*lr,\s*\[sp,\s*-16\]!/);
    expect(HERO_PROGRAM).toMatch(/ldp\s+fp,\s*lr,\s*\[sp\],\s*16/);
    expect(HERO_PROGRAM).toMatch(/ldp[\s\S]*\bret\b/);

    // The hero demonstrates the console: a line for each pass of its loop,
    // with the format in a .string literal.
    expect(HERO_PROGRAM).toMatch(/bl\s+printf/);
    expect(HERO_PROGRAM).toContain(".string");

    // No read, so its run ends with nobody there to type.
    expect(HERO_PROGRAM).not.toMatch(/scanf|getchar|svc/);

    // Lowercase mnemonics only: no line begins with an uppercase instruction.
    expect(HERO_PROGRAM).not.toMatch(/^\s*[A-Z]{2,}/m);

    // Decimal immediates only: no #0x hex literals.
    expect(HERO_PROGRAM).not.toMatch(/#0x/i);
  });
});
