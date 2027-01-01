import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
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

const components = path.join(process.cwd(), "components");
const SOURCES = readdirSync(components, { recursive: true, encoding: "utf8" })
  .filter((file) => /\.tsx?$/.test(file) && !/(^|[\\/])test[\\/]/.test(file))
  .map((file) => [path.basename(file), readFileSync(path.join(components, file), "utf8")]);
// Code always lies on paper, and its ruling and its selection show through a
// tint. Any other pane may stand on the desk too.
const CODE_VIEWS = ["Editor.tsx", "TouchEditor.tsx", "StaticCodeView.tsx"];
// What a name of the look before this one stands for now.
const OLD_NAMES = themeCssBlocks()[":root, [data-theme]"];
const meaning = (name: string) => (/var\(--([\w-]+)\)/.exec(OLD_NAMES[`--${name}`] ?? "")?.[1] ?? name) as Token;

/**
 * The tints the components lay under text, read from them: the line that runs,
 * an error's line, a chosen row, an answer's band. One that brings its own
 * paper is the same everywhere; a see-through one is held on the desk as well.
 * Over 25% it is a mark and has no words on it.
 */
const TINTS = [
  ...new Set(
    SOURCES.flatMap(([file, source]) =>
      [
        ...source.matchAll(
          /(?:bg-\[|background(?:Color)?:\s*["'`]?)color-mix\(in[ _]srgb,[ _]?var\(--([\w-]+)\)[ _](\d+)%,[ _]?(?:transparent|var\(--([\w-]+)\))\)/g,
        ),
      ].map(([, tint, share, under]) => `${meaning(tint)} ${share} ${under ? meaning(under) : CODE_VIEWS.includes(file) ? "paper" : ""}`),
    ),
  ),
]
  .map((words) => words.split(" "))
  .filter(([, share]) => Number(share) <= 25);

function onTints(t: Colours): Pair[] {
  return TINTS.flatMap(([tint, share, own]) =>
    (own ? [own] : ["paper", "desk"]).flatMap((under) =>
      // On the desk stand the site's own two inks, and the tint's own colour.
      (under === "desk" ? [...new Set([...ON_DESK, tint])] : TEXT).map((ink): Pair => [
        `${ink} on ${tint} ${share}% over ${under}`,
        t[ink as Token],
        over(t[tint as Token], t[under as Token], Number(share) / 100),
      ]),
    ),
  );
}

const stylesheet = readFileSync(path.join(process.cwd(), "app/globals.css"), "utf8");

/**
 * The inks written on the desk while the pointer is on them, read from the
 * components: what is inside a quiet button or a link of the site's bar, and
 * what each of those turns to there.
 */
const ON_DESK_HOVER = (() => {
  const grounds = /(?<![\w-])(?:btn-quiet|hover:bg-desk-hover)(?![\w-])|variant="ghost"/;
  const inks = new Set<Token>(["ink"]);
  // A key's name is soft at rest.
  if (!/\.btn-quiet:hover \.keys::after/.test(stylesheet)) inks.add("soft");
  const gather = (node: ts.Node): void => {
    // Names written with `${}` too: what is put in there is a string of its own, read below.
    const text = ts.isTemplateExpression(node)
      ? [node.head, ...node.templateSpans.map((span) => span.literal)].map((part) => part.text).join(" ")
      : ts.isStringLiteralLike(node)
        ? node.text
        : null;
    if (text !== null) {
      const named = (prefix: string) => [...text.matchAll(new RegExp(`(?<![\\w:-])${prefix}text-(${TEXT.join("|")})(?![\\w-])`, "g"))].map(([, ink]) => ink as Token);
      const turned = named("(?:group-)?hover:");
      for (const ink of turned.length > 0 ? turned : named("")) inks.add(ink);
    }
    ts.forEachChild(node, gather);
  };
  const visit = (node: ts.Node): void => {
    const opens = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : null;
    if (opens && grounds.test(opens.getText())) gather(node);
    else ts.forEachChild(node, visit);
  };
  for (const [file, source] of SOURCES) visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return [...inks];
})();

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

const converter = readFileSync(path.join(components, "panels/BaseConverter.tsx"), "utf8");

it("finds the tints the components lay under text", () => {
  expect(TINTS.length).toBeGreaterThan(8);
  expect(TINTS.map(([tint]) => tint)).toEqual(expect.arrayContaining(["pen", "pencil"]));
});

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
        ...onTints(t),
        // The site's bar and the tools on the desk, under the pointer.
        ...ON_DESK_HOVER.map((ink) => on(t, ink, "desk-hover")),
      ];
      expect(shortfalls(pairs, textBar)).toEqual([]);
    });

    it(`selected text reads on the selection at ${textBar}:1`, () => {
      // globals.css paints everything selected in ink, whatever it was written in.
      const pairs = (["paper", "bar", "desk", "hover"] as const).map(
        (under): Pair => [`ink on the selection over ${under}`, t.ink, over(t.sel, t[under])],
      );
      // The line that runs next, written in one ink on the marker.
      pairs.push(["hi-ink on the selection over hi", t["hi-ink"], over(t.sel, t.hi)]);
      // Selected code keeps its inks, which both editors write over the selection.
      // A browser that paints a field's selection over what lies on it washes both.
      for (const ink of ["ink", "soft", "print", "code-number", "code-string"] as const) {
        for (const under of ["paper", "bar"] as const) {
          pairs.push([`${ink} on the selection over ${under}`, t[ink], over(t.sel, t[under])]);
          pairs.push([`${ink} under the selection over ${under}`, over(t.sel, t[ink]), over(t.sel, t[under])]);
        }
      }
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
      // A field's edge is what says it can be typed in.
      const field = /\.field \{[^}]*border: [\d.]+px solid var\(--([\w-]+)\)/.exec(stylesheet)?.[1] ?? "missing";
      pairs.push([`a field's edge, ${field}`, t[field as Token], t.paper], [`a field's edge, ${field}`, t[field as Token], t.desk]);
      expect(shortfalls(pairs, 3)).toEqual([]);
    });
  });
}

describe("placeholder text", () => {
  // Tailwind's preflight paints every placeholder a fixed grey that no theme
  // is measured against, so globals.css must override it with a token.
  it("takes a measured text token, by default and where a field sets its own", () => {
    const rule =
      /@layer base\s*\{\s*input::placeholder,\s*textarea::placeholder\s*\{\s*color:\s*var\(--([a-z-]+)\);/.exec(stylesheet);
    expect(rule?.[1]).toBe("soft");
    expect(stylesheet.indexOf(rule?.[0] ?? "")).toBeGreaterThan(stylesheet.indexOf("@tailwind base"));

    // `placeholder:text-soft`, or an old name that stands for a measured ink.
    const own = SOURCES
      .flatMap(([, source]) => [...source.matchAll(/placeholder:text-(?:\[var\(--([a-z-]+)\)\]|([a-z-]+))/g)])
      .map(([, old, name]) => name ?? meaning(old));
    expect(own.filter((ink) => !(TEXT as readonly string[]).includes(ink))).toEqual([]);
  });
});
