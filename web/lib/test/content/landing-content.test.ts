import { describe, expect, it } from "vitest";
import { FEATURES, HERO_NOTE, HERO_PROGRAM } from "@/lib/content/landing-content";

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

  it("HERO_NOTE goes from the loop's first line to the branch that closes it", () => {
    const lines = HERO_PROGRAM.split("\n");
    expect(lines[HERO_NOTE.from - 2]).toBe("tri_loop:");
    expect(lines[HERO_NOTE.to - 1]).toMatch(/b\.le\s+tri_loop/);
    // Its words and its line stand where the run draws nothing.
    expect(lines.slice(HERO_NOTE.row - 2, HERO_NOTE.row)).toEqual(["        .global tri", "tri:"]);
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
