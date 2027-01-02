import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

/**
 * Rules in globals.css that jsdom cannot apply, read from the real file:
 * every animation waits for no-preference, nothing animated is left unused,
 * Monaco's own fades stop under reduced motion, a frame keeps its height and
 * some rows of its code on a short screen, and a control with no focus style of
 * its own gets the pen's.
 */

// Comments out and line endings normalized, so prose about a rule never
// passes for the rule and the lookups hold on a CRLF checkout.
const css = readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8")
  .replace(/\r\n/g, "\n")
  .replace(/\/\*[\s\S]*?\*\//g, "");

/** The body of every block whose prelude is exactly `prelude`. */
function blocks(prelude: string): string[] {
  const bodies: string[] = [];
  for (let at = css.indexOf(prelude); at >= 0; at = css.indexOf(prelude, at + 1)) {
    const open = css.indexOf("{", at);
    let depth = 0;
    for (let i = open; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) {
        bodies.push(css.slice(open + 1, i));
        break;
      }
    }
  }
  expect(bodies.length, `a block opens with ${prelude}`).toBeGreaterThan(0);
  return bodies;
}

/** Every .ts and .tsx file the site ships, tests left out. */
const shipped = ["app", "components", "lib"]
  .flatMap((dir) =>
    (readdirSync(dir, { recursive: true }) as string[]).map((file) => path.join(dir, file)),
  )
  .filter((file) => /\.tsx?$/.test(file) && !file.split(path.sep).includes("test"))
  .map((file) => readFileSync(file, "utf8"))
  .join("\n");

describe("motion in globals.css", () => {
  it("plays every animation only for a reader who has not asked for less motion", () => {
    let outside = css;
    for (const body of blocks("@media (prefers-reduced-motion: no-preference)")) {
      outside = outside.replace(body, "");
    }
    expect(outside).not.toMatch(/\banimation(?:-name)?\s*:/);
  });

  it("plays every keyframes rule and leaves no animation class unused", () => {
    const played = new Set([...css.matchAll(/\banimation(?:-name)?\s*:\s*([\w-]+)/g)].map((m) => m[1]));
    for (const [, name] of css.matchAll(/@keyframes\s+([\w-]+)/g)) {
      expect(played, `@keyframes ${name}`).toContain(name);
    }
    for (const name of new Set([...css.matchAll(/\.(anim-[\w-]+)/g)].map((m) => m[1]))) {
      expect(shipped.includes(name), `.${name} is used by a component`).toBe(true);
    }
  });

  it("moves the theme row only for a reader who has not asked for less motion", () => {
    let outside = css;
    for (const body of blocks("@media (prefers-reduced-motion: no-preference)")) {
      outside = outside.replace(body, "");
    }
    // The picker opens at once; a small sheet in it lifts under the pointer.
    expect(outside).not.toMatch(/\.sheet-sample[^{]*\{[^}]*\b(?:transition|transform)\s*:/);
    const moving = blocks("@media (prefers-reduced-motion: no-preference)").join("\n");
    expect(moving).toMatch(/\.sheet-sample\s*\{\s*transition: transform var\(--motion-tilt\)/);
    expect(moving).toMatch(/:hover > \.sheet-sample\s*\{\s*transform: rotate\(-1\.6deg\) translateY\(-3px\)/);
  });

  it("keeps every motion token at 300ms or less", () => {
    const tokens = [...css.matchAll(/--motion-[\w-]+:\s*(\d+)ms/g)].map((m) => Number(m[1]));
    expect(tokens).toEqual([90, 160]);
  });

  it("stops Monaco's own fades under reduced motion", () => {
    const reduce = blocks("@media (prefers-reduced-motion: reduce)").join("\n");
    expect(reduce).toMatch(/\.monaco-editor,\s*\.monaco-editor \*\s*\{\s*transition: none !important;\s*\}/);
  });
});

describe("a program inside a page", () => {
  it("keeps one height under the sheet, whatever it shows", () => {
    const [under] = blocks(".embed-under {");
    expect(under).toMatch(/flex: none;/);
    expect(under).toMatch(/height: var\(--under\);/);
  });

  it("has at least four rows of the code in sight", () => {
    expect(blocks(".embed-area-editor {")[0]).toMatch(/min-height: calc\(44px \+ 4 \* var\(--row\)\);/);
  });

  it("is no higher than the window in a narrow frame and on a short screen", () => {
    expect(blocks("@container framed (width < 600px)").join("\n")).toMatch(
      /flex-basis: min\(var\(--sheet\), 100svh - 116px - var\(--under\)\);/,
    );
    expect(blocks("@media (max-height: 499.98px)").join("\n")).toMatch(
      /\.embed-area-editor\s*\{\s*flex-basis: min\(var\(--sheet\), 100svh - 176px\);/,
    );
  });
});

describe("focus in globals.css", () => {
  it("draws the cyan band on any control that has no focus style of its own", () => {
    expect(css).toMatch(
      /(?<=[},/]\s*):focus-visible\s*\{\s*outline: 2px solid var\(--pen\);\s*outline-offset: 2px;\s*\}/,
    );
  });
});
