// The token source and the stylesheet it becomes: every theme carries every
// token in a form the contrast tests can measure, and the Tailwind config
// writes one custom-property block per theme, dark on :root as the default.
import { describe, expect, it, vi } from "vitest";
import tailwindConfig from "@/tailwind.config";
import { THEMES } from "@/lib/theme/themes";
import { OLD_NAMES, THEME_TOKENS, themeCssBlocks } from "@/lib/theme/tokens";

// Drawn over something else, so it carries alpha.
const TRANSLUCENT = new Set(["sel"]);
// A ruling's lines are clear on a paper that has none.
const RULING = new Set(["rule", "rule-across"]);

describe("the token source", () => {
  it("gives every theme an opaque #RRGGBB for each token, and #RRGGBBAA only where it blends", () => {
    const wrong: string[] = [];
    for (const { id } of THEMES) {
      for (const [name, value] of Object.entries(THEME_TOKENS[id])) {
        const shape = TRANSLUCENT.has(name)
          ? /^#[0-9a-f]{8}$/
          : RULING.has(name)
            ? /^#(?:[0-9a-f]{6}|00000000)$/
            : /^#[0-9a-f]{6}$/;
        if (!shape.test(value)) wrong.push(`${id} ${name}: ${value}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("writes one block per theme, with dark as the default on :root", () => {
    const blocks = themeCssBlocks();
    expect(Object.keys(blocks)).toEqual([
      ":root, [data-theme]",
      ':root, [data-theme="dark"]',
      '[data-theme="light"]',
      '[data-theme="high-contrast"]',
      '[data-theme="midnight"]',
      '[data-theme="ember"]',
      '[data-theme="forest"]',
      '[data-theme="dusk"]',
      '[data-theme="paper"]',
      '[data-theme="glacier"]',
      '[data-theme="rose"]',
    ]);
    // The one shadow, mixed from the ink of the theme it is drawn in.
    expect(blocks[":root, [data-theme]"]["--lift"]).toContain("var(--ink)");
    expect(blocks['[data-theme="ember"]']["--desk"]).toBe("#14100d");
    expect(Object.keys(blocks['[data-theme="rose"]'])).toHaveLength(Object.keys(THEME_TOKENS.rose).length);
  });

  // Pages not yet redrawn still say `--bg-base` or `--amber`; a name that
  // stood for nothing would leave their text or their surface unpainted.
  it("stands every name of the old look for a colour the theme has", () => {
    const names = Object.entries(OLD_NAMES);
    expect(names.length).toBeGreaterThan(0);
    const known = new Set([...Object.keys(THEME_TOKENS.dark), "lift"]);
    expect(names.filter(([, meaning]) => !known.has(meaning))).toEqual([]);
    const root = themeCssBlocks()[":root, [data-theme]"];
    for (const [name, meaning] of names) expect(root[`--${name}`]).toBe(`var(--${meaning})`);
  });

  it("gives no colour the name of a size, which text-* would set along with it", () => {
    const sizes = tailwindConfig.theme?.extend?.fontSize ?? {};
    expect(sizes).toHaveProperty("body");
    expect(Object.keys(THEME_TOKENS.dark).filter((name) => name in sizes)).toEqual([]);
  });

  it("reaches the stylesheet through the Tailwind config's base layer", () => {
    const addBase = vi.fn();
    const plugins = tailwindConfig.plugins as unknown as { handler: (api: { addBase: typeof addBase }) => void }[];
    for (const p of plugins) p.handler({ addBase });
    expect(addBase).toHaveBeenCalledWith(themeCssBlocks());
  });
});
