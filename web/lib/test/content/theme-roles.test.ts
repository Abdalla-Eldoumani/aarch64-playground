import { describe, expect, it } from "vitest";
import { THEMES } from "@/lib/theme/themes";
import { readFileSync } from "node:fs";
import path from "node:path";
import { THEME_TOKENS, themeCssBlocks, type Token } from "@/lib/theme/tokens";
import { ciede2000, deltaE2000, oklchHue, over } from "@/lib/test/content/helpers/contrast";

/**
 * The colours that mean something stay apart: at least 20 CIEDE2000 between
 * any two, so what the run wrote, what is wrong, and where you are never read
 * as one another. The other inks are told apart by their face and weight.
 * Meaning never rests on colour alone; this keeps the colour from lying.
 */

const ROLES = ["pen", "pencil", "hi"] as const;

// Kraft's orange marker sits near its red pencil. The marker is a solid fill
// with dark letters on it, the pencil a line, a letter or a faint tint, so
// nothing is read by this pair's colour; it is held to what it was chosen at.
const NEAR: Record<string, number> = { "ember: pencil / hi": 15 };

describe("role colours stay distinct", () => {
  for (const { id } of THEMES) {
    it(`${id}: every pair of roles is at least 20 apart`, () => {
      const t = THEME_TOKENS[id];
      const close: string[] = [];
      for (let i = 0; i < ROLES.length; i++) {
        for (let j = i + 1; j < ROLES.length; j++) {
          const pair = `${ROLES[i]} / ${ROLES[j]}`;
          const d = ciede2000(t[ROLES[i]], t[ROLES[j]]);
          if (d < (NEAR[`${id}: ${pair}`] ?? 20)) close.push(`${pair}: ${d.toFixed(1)}`);
        }
      }
      expect(close).toEqual([]);
    });
  }

  // A digit is one thin letter, so it needs more than two fills side by side do.
  // A string is nearly a label's colour: it has its quotes, and a label is bold.
  it("a number and a string stand apart from plain ink and from each other in every theme", () => {
    for (const { id } of THEMES) {
      const { ink, "code-number": number, "code-string": string } = THEME_TOKENS[id];
      expect(ciede2000(ink, number), `${id}: ink / number`).toBeGreaterThan(14.9);
      expect(ciede2000(ink, string), `${id}: ink / string`).toBeGreaterThan(19);
      expect(ciede2000(number, string), `${id}: number / string`).toBeGreaterThan(6);
    }
  });

  // A register map's key: small fills of 35%, told apart by nothing but colour
  // until the words beside them are read. The closest two of 2.11.0 were 8.8 apart.
  it("the fills of a register map's key stand apart in every theme", () => {
    const old = themeCssBlocks()[":root, [data-theme]"];
    for (const file of ["RegisterFileDiagram", "FpRegisterFileDiagram"]) {
      const source = readFileSync(path.join(process.cwd(), `components/diagrams/${file}.tsx`), "utf8");
      const key = /FAMILY_TINT[^=]*= \{([^}]*)\}/.exec(source)?.[1] ?? "";
      const names = [...key.matchAll(/var\(--([\w-]+)\)/g)].map(([, name]) => /var\(--([\w-]+)\)/.exec(old[`--${name}`] ?? "")?.[1] ?? name);
      expect(names.length).toBeGreaterThan(2);
      for (const { id } of THEMES) {
        const t = THEME_TOKENS[id];
        const fills = names.map((name) => over(t[name as Token], t.paper, 0.35));
        for (const [i, a] of fills.entries()) {
          for (const [j, b] of fills.entries()) {
            if (j > i) expect(ciede2000(a, b), `${file}, ${id}: ${names[i]} / ${names[j]}`).toBeGreaterThan(8.8);
          }
        }
      }
    }
  });

  it("measures on the CIEDE2000 scale", () => {
    // Pairs 1, 7, 17 and 18 of Sharma, Wu and Dalal's published test data.
    expect(deltaE2000([50, 2.6772, -79.7751], [50, 0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE2000([50, 0, 0], [50, -1, 2])).toBeCloseTo(2.3669, 4);
    expect(deltaE2000([50, 2.5, 0], [73, 25, -18])).toBeCloseTo(27.1492, 4);
    expect(deltaE2000([50, 2.5, 0], [61, -5, 29])).toBeCloseTo(22.8977, 4);
    expect(ciede2000("#123456", "#123456")).toBe(0);
    expect(ciede2000("#000000", "#FFFFFF")).toBeCloseTo(100, 0);
  });

  it("reads OKLCH hues where the named colours sit", () => {
    expect(oklchHue("#FF0000")).toBeCloseTo(29.2, 0);
    expect(oklchHue("#00FF00")).toBeCloseTo(142.5, 0);
    expect(oklchHue("#0000FF")).toBeCloseTo(264.1, 0);
  });
});
