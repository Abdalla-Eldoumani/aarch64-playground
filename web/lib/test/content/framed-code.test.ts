import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { GUIDE_EXAMPLES } from "@/lib/content/calling-convention-examples";
import { loadAllExercises } from "@/lib/content/exercises";
import { HERO_PROGRAM } from "@/lib/content/landing-content";
import { loadAllLessons } from "@/lib/content/lessons";
import { PITFALLS } from "@/lib/content/pitfall-data";
import { REFERENCE_INSTRUCTIONS } from "@/lib/content/reference-data";
import { playgroundSource } from "@/lib/playground/playground-source";

/**
 * Beside a drawing the code of a program inside a page fades at its column's
 * end. That may take a comment and never a part of an instruction, in any of
 * the programs the site shows that way. The widths are read from the stylesheet.
 */

const css = readFileSync("app/globals.css", "utf8");
const FADE = 30;
// A letter of the listing's font is 0.62em.
const LETTER = 14 * 0.62;

/** The longest line of the programs up to its comment, in columns; data and defines are no instructions. */
function longest(programs: string[]) {
  return programs
    .flatMap((program) => program.replace(/\/\*[\s\S]*?\*\//g, "").split("\n"))
    .map((line) => line.replace(/\/\/.*$/, "").trimEnd())
    .filter((line) => !/^\s*(?:[\w.$]+:\s*)?(?:\.|define\b|$)/.test(line))
    .reduce((most, line) => (line.length > most.length ? line : most), "");
}

describe("the code column of a program inside a page", () => {
  it("holds the longest instruction of every lesson, exercise and reference program", () => {
    const programs = [
      ...loadAllLessons().flatMap(({ body }) => body.flatMap((block) => (block.type === "editor" ? [block.starter] : []))),
      ...loadAllExercises().flatMap((exercise) => ("starter" in exercise ? [exercise.starter] : [])),
      ...REFERENCE_INSTRUCTIONS.map(playgroundSource),
      ...Object.values(GUIDE_EXAMPLES).map(({ source }) => source),
      ...PITFALLS.flatMap(({ broken, fixed }) => [broken.source, fixed.source]),
    ];
    expect(programs.length).toBeGreaterThan(400);
    const column = Number(/\.embed-frame \{[^}]*--column: max\((\d+)px/.exec(css)?.[1]);
    const line = longest(programs);
    expect(line.length * LETTER, line).toBeLessThanOrEqual(column - FADE);
  });

  it("holds the longest instruction of the home page's program", () => {
    const column = Number(/\.embed-home \{\s*--column: clamp\((\d+)px/.exec(css)?.[1]);
    const line = longest([HERO_PROGRAM]);
    expect(line.length * LETTER, line).toBeLessThanOrEqual(column - FADE);
  });
});
