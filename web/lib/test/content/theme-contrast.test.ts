import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { THEMES } from "@/lib/theme/themes";
import { THEME_TOKENS, themeCssBlocks, type Token } from "@/lib/theme/tokens";
import { contrast, over } from "@/lib/test/content/helpers/contrast";

/**
 * WCAG 2.2 AA in every theme, measured on the token values the page paints:
 * every ink on everything it is written on at 4.5:1 (7:1 in high contrast),
 * and the marks a reader must find (field edges, focus, what the run wrote,
 * an error's stroke) at 3:1. Checking text only against the page background
 * is how high contrast once shipped a 2.8:1 highlight.
 */

// Every colour that is drawn as text. The marker is not one: it is a fill.
const CHOSEN = ["ink", "soft", "print", "pen", "pencil"] as const satisfies readonly Token[];
// With the two mixed for a program's numbers and strings.
const TEXT = [...CHOSEN, "code-number", "code-string"] as const satisfies readonly Token[];
// The site's own words, the two inks that are also written straight on the desk.
const ON_DESK = ["ink", "soft"] as const;

type Colours = Record<Token, string>;
type Pair = [name: string, ink: string, under: string];

const on = (t: Colours, ink: Token, under: Token): Pair => [`${ink} on ${under}`, t[ink], t[under]];

// The tints that pages not yet redrawn lay on paper under text, 15% at the
// strongest: the line that runs, a line with a breakpoint or an error, a
// chosen row, and the bands an answer gets.
function tints(t: Colours): [string, string][] {
  return (["ink", "pen", "pencil"] as const).map((tint) => [`${tint} 15% on paper`, over(t[tint], t.paper, 0.15)]);
}

function shortfalls(pairs: Pair[], bar: number): string[] {
  return pairs
    .map(([name, fg, bg]) => [name, contrast(fg, bg)] as const)
    .filter(([, ratio]) => ratio < bar)
    .map(([name, ratio]) => `${name}: ${ratio.toFixed(2)}`);
}

/** The pairs the ten papers were chosen by, before any mixed colour. */
function chosenPairs(t: Colours): Pair[] {
  return [
    ...CHOSEN.flatMap((ink) => [on(t, ink, "paper"), on(t, ink, "bar")]),
    ...ON_DESK.map((ink) => on(t, ink, "desk")),
    on(t, "hi-ink", "hi"),
    on(t, "btn-ink", "btn"),
  ];
}
const lowest = (t: Colours) => Math.min(...chosenPairs(t).map(([, fg, bg]) => contrast(fg, bg)));

const components = path.join(process.cwd(), "components");
const converter = readFileSync(path.join(components, "panels/BaseConverter.tsx"), "utf8");
// What a name of the look before this one stands for now.
const OLD_NAMES = themeCssBlocks()[":root, [data-theme]"];
const meaning = (name: string) => /var\(--([\w-]+)\)/.exec(OLD_NAMES[`--${name}`] ?? "")?.[1] ?? name;

describe("the ten papers", () => {
  it("read as well as when they were chosen: 5.11:1 at the lowest, 13.06:1 in high contrast", () => {
    expect(Math.min(...THEMES.map(({ id }) => lowest(THEME_TOKENS[id])))).toBeCloseTo(5.11, 2);
    expect(lowest(THEME_TOKENS["high-contrast"])).toBeCloseTo(13.06, 2);
  });
});

for (const { id } of THEMES) {
  const t = THEME_TOKENS[id];
  const textBar = id === "high-contrast" ? 7 : 4.5;

  describe(`${id} theme contrast`, () => {
    it(`every text token reads on every surface and fill at ${textBar}:1`, () => {
      const pairs = [
        ...chosenPairs(t),
        // A row under the pointer and the tint behind a note.
        ...TEXT.flatMap((ink) => [on(t, ink, "paper"), on(t, ink, "bar"), on(t, ink, "hover")]),
        ...TEXT.flatMap((ink) => tints(t).map(([name, fill]): Pair => [`${ink} on ${name}`, t[ink], fill])),
        // The site's bar and the tools on the desk, under the pointer.
        on(t, "ink", "desk-hover"),
      ];
      expect(shortfalls(pairs, textBar)).toEqual([]);
    });

    it(`selected text reads on the selection at ${textBar}:1`, () => {
      // globals.css paints everything selected in ink, whatever it was written in.
      const pairs = (["paper", "bar", "desk"] as const).map(
        (under): Pair => [`ink on the selection over ${under}`, t.ink, over(t.sel, t[under])],
      );
      expect(shortfalls(pairs, textBar)).toEqual([]);
    });

    it(`the filled controls keep their labels at ${textBar}:1`, () => {
      const pairs = [
        // The one main button and a pressed switch, at rest and under the pointer.
        on(t, "hi-ink", "hi"),
        on(t, "hi-ink", "hi-hover"),
        on(t, "btn-ink", "btn"),
        on(t, "btn-ink", "btn-hover"),
        // The embed's run button labels its fill with the paper's colour.
        on(t, "paper", "btn"),
      ];
      expect(shortfalls(pairs, textBar)).toEqual([]);
    });

    it("disabled text reads on every surface", () => {
      // WCAG exempts a disabled control, but a reader still needs to know what
      // it would do: it is written in the soft ink and held to what all text is.
      const pairs = (["paper", "bar", "desk", "hover"] as const).map((under) => on(t, "soft", under));
      expect(shortfalls(pairs, textBar)).toEqual([]);
    });

    it("field edges, focus and the machine's marks stand out at 3:1", () => {
      const pairs = (["soft", "pen", "pencil"] as const).flatMap((mark) =>
        (["paper", "bar", "desk", "hover", "desk-hover"] as const).map((under) => on(t, mark, under)),
      );
      // A breakpoint dot on the line that runs next.
      pairs.push(["pencil on the current line", t.pencil, over(t.pen, t.paper, 0.15)]);
      // The hover edge of BaseConverter's bit cells is read from the component.
      const edge = /hover:border-(?:\[var\(--([\w-]+)\)\]|([\w-]+))/.exec(converter);
      const name = meaning(edge?.[1] ?? edge?.[2] ?? "missing");
      pairs.push([`converter hover ${name}`, t[name as Token], t.paper]);
      expect(shortfalls(pairs, 3)).toEqual([]);
    });
  });
}

describe("placeholder text", () => {
  // Tailwind's preflight paints every placeholder a fixed grey that no theme
  // is measured against, so globals.css must override it with a token.
  it("takes a measured text token, by default and where a field sets its own", () => {
    const css = readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");
    const rule =
      /@layer base\s*\{\s*input::placeholder,\s*textarea::placeholder\s*\{\s*color:\s*var\(--([a-z-]+)\);/.exec(css);
    expect(rule?.[1]).toBe("soft");
    expect(css.indexOf(rule?.[0] ?? "")).toBeGreaterThan(css.indexOf("@tailwind base"));

    // `placeholder:text-soft`, or an old name that stands for a measured ink.
    const own = readdirSync(components, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".tsx"))
      .flatMap((f) => [
        ...readFileSync(path.join(components, f), "utf8").matchAll(
          /placeholder:text-(?:\[var\(--([a-z-]+)\)\]|([a-z-]+))/g,
        ),
      ])
      .map(([, old, name]) => name ?? meaning(old));
    expect(own.length).toBeGreaterThan(0);
    expect(own.filter((ink) => !(TEXT as readonly string[]).includes(ink))).toEqual([]);
  });
});
