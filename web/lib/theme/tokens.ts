import type { ThemeId } from "./themes";

/**
 * Every colour the site paints. This file is the only place one is written:
 * the Tailwind config turns it into the `[data-theme]` custom properties and
 * names the utilities after it, and the editor, the terminal, the theme-color
 * meta and the manifest read it from here. theme-contrast.test.ts measures
 * every ink on everything it is written on.
 */

/** One sheet: what a theme is made of. */
export interface Paper {
  ruling: "bands" | "lines" | "grid";
  /** The page behind everything; tools lie on it. */
  desk: string;
  /** What is read or written lies on this. */
  paper: string;
  /** The other three rows of a banded paper; the paper itself on the rest. */
  bar: string;
  ink: string;
  /** Quieter text, and what a disabled control says. */
  soft: string;
  /** What the printer printed: line numbers, labels, directives. */
  print: string;
  /** What the run wrote, and keyboard focus. Nothing else. */
  pen: string;
  /** An error or a breakpoint. Nothing else. */
  pencil: string;
  /** The marker, which says "here". A fill: it does not read as text. */
  hi: string;
  "hi-ink": string;
  /** A pressed switch. */
  btn: string;
  "btn-ink": string;
  /** Hairlines, and the ruling where it has no `rule` of its own. */
  line: string;
  rule?: string;
}

export const PAPERS: Record<ThemeId, Paper> = {
  // Night copy
  dark: {
    ruling: "bands",
    desk: "#0b0c10",
    paper: "#14171c",
    bar: "#1b2027",
    ink: "#edeef1",
    soft: "#a8b0bd",
    print: "#49d694",
    pen: "#74d3f2",
    pencil: "#ff9d8c",
    hi: "#ffb224",
    "hi-ink": "#1c1100",
    btn: "#edeef1",
    "btn-ink": "#14171c",
    line: "#313843",
  },
  // Green bar
  light: {
    ruling: "bands",
    desk: "#d5e4d9",
    paper: "#ffffff",
    bar: "#e2f2e6",
    ink: "#14231b",
    soft: "#47604f",
    print: "#1c6a43",
    pen: "#1d3faa",
    pencil: "#b92616",
    hi: "#ffe552",
    "hi-ink": "#14231b",
    btn: "#14231b",
    "btn-ink": "#ffffff",
    line: "#b5d3bf",
  },
  // Black and white
  "high-contrast": {
    ruling: "lines",
    desk: "#000000",
    paper: "#000000",
    bar: "#000000",
    ink: "#ffffff",
    soft: "#e6e6e6",
    print: "#9ef0c1",
    pen: "#9fe4f7",
    pencil: "#ffc4b8",
    hi: "#ffc247",
    "hi-ink": "#000000",
    btn: "#ffffff",
    "btn-ink": "#000000",
    line: "#8c8c8c",
    rule: "#3d3d3d",
  },
  // Blueprint
  midnight: {
    ruling: "grid",
    desk: "#0b1231",
    paper: "#13235a",
    bar: "#13235a",
    ink: "#eef2ff",
    soft: "#b3c1ee",
    print: "#7be6ba",
    pen: "#b5ceff",
    pencil: "#ffb0a3",
    hi: "#f5c542",
    "hi-ink": "#171000",
    btn: "#eef2ff",
    "btn-ink": "#13235a",
    line: "#2b4290",
  },
  // Kraft
  ember: {
    ruling: "lines",
    desk: "#14100d",
    paper: "#2b1f16",
    bar: "#2b1f16",
    ink: "#f7ede2",
    soft: "#cbb6a2",
    print: "#97dcbc",
    pen: "#7edccf",
    pencil: "#ffab95",
    hi: "#f98637",
    "hi-ink": "#1e0c00",
    btn: "#f7ede2",
    "btn-ink": "#2b1f16",
    line: "#4a3728",
  },
  // Chalkboard
  forest: {
    ruling: "bands",
    desk: "#0f211a",
    paper: "#1d3a2f",
    bar: "#254638",
    ink: "#f4f7f1",
    soft: "#bfd2c5",
    print: "#c0e787",
    pen: "#a9f1dc",
    pencil: "#ffb5a8",
    hi: "#ffd166",
    "hi-ink": "#1a1400",
    btn: "#f4f7f1",
    "btn-ink": "#1d3a2f",
    line: "#3f6a57",
  },
  // Carbon copy
  dusk: {
    ruling: "lines",
    desk: "#1a1124",
    paper: "#281b38",
    bar: "#281b38",
    ink: "#f5edfb",
    soft: "#c6b4d8",
    print: "#90e6bc",
    pen: "#c9c3ff",
    pencil: "#ffa9a4",
    hi: "#f976c4",
    "hi-ink": "#2b0419",
    btn: "#f5edfb",
    "btn-ink": "#281b38",
    line: "#46325f",
  },
  // Ruled pad
  paper: {
    ruling: "lines",
    desk: "#e6dcc6",
    paper: "#fffaec",
    bar: "#fffaec",
    ink: "#2a2019",
    soft: "#65574a",
    print: "#17613f",
    pen: "#0a5668",
    pencil: "#a92a18",
    hi: "#f6cf70",
    "hi-ink": "#2a2019",
    btn: "#2a2019",
    "btn-ink": "#fffaec",
    line: "#c9d5de",
  },
  // Engineering pad
  glacier: {
    ruling: "grid",
    desk: "#cfe0e1",
    paper: "#f7fcfb",
    bar: "#f7fcfb",
    ink: "#0e1f33",
    soft: "#43586b",
    print: "#0b6450",
    pen: "#1256b0",
    pencil: "#ab2c12",
    hi: "#ffbf85",
    "hi-ink": "#0e1f33",
    btn: "#0e1f33",
    "btn-ink": "#f7fcfb",
    line: "#c5dedd",
  },
  // Pink copy
  rose: {
    ruling: "bands",
    desk: "#ecd2d8",
    paper: "#fff8f8",
    bar: "#fae6ea",
    ink: "#3a1024",
    soft: "#73475a",
    print: "#17604a",
    pen: "#912169",
    pencil: "#b0261b",
    hi: "#9fe0d8",
    "hi-ink": "#3a1024",
    btn: "#3a1024",
    "btn-ink": "#fff8f8",
    line: "#e6c0c9",
  },
};

/** Steps between two of a paper's own colours: this share of the first over the second. */
const MIXES = {
  /** A row or a control under the pointer, and the tint behind a note. */
  hover: ["ink", 0.08, "paper"],
  "desk-hover": ["ink", 0.09, "desk"],
  /** The edge of what lies on the desk. */
  edge: ["ink", 0.22, "desk"],
  /** The dashed line between a program and its output. */
  tear: ["ink", 0.38, "paper"],
  "hi-hover": ["hi", 0.82, "paper"],
  "hi-edge": ["hi-ink", 0.55, "hi"],
  "btn-hover": ["btn", 0.86, "print"],
  /** A number and a string in a program, on the way from what is typed to what is printed. */
  "code-number": ["ink", 0.45, "print"],
  "code-string": ["ink", 0.1, "print"],
} as const satisfies Record<string, readonly [keyof Paper, number, keyof Paper]>;

/**
 * Selected text: how much of the pen lies over the paper. As much as leaves
 * every ink of a program readable on it, since an editor keeps its colours.
 */
const SELECTION: Record<ThemeId, number> = {
  dark: 0.2,
  light: 0.14,
  "high-contrast": 0.28,
  midnight: 0.24,
  ember: 0.24,
  forest: 0.14,
  dusk: 0.24,
  paper: 0.22,
  glacier: 0.24,
  rose: 0.2,
};

/** Colours the browser lays over others, so they carry their alpha (#RRGGBBAA). */
type Laid = "sel" | "rule" | "rule-across";
export type Token = Exclude<keyof Paper, "ruling" | "rule"> | keyof typeof MIXES | Laid;

const NONE = "#00000000";

function channels(hex: string): number[] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

/** `share` of one colour over another, as the browser paints it. */
export function mix(over: string, share: number, under: string): string {
  const to = channels(under);
  return `#${channels(over)
    .map((from, i) => Math.round(from * share + to[i] * (1 - share)).toString(16).padStart(2, "0"))
    .join("")}`;
}

const alpha = (share: number) => Math.floor(share * 255).toString(16).padStart(2, "0");

function resolve(id: ThemeId, { ruling, rule, ...paper }: Paper): Record<Token, string> {
  const mixes = Object.fromEntries(
    Object.entries(MIXES).map(([name, [over, share, under]]) => [name, mix(paper[over], share, paper[under])]),
  ) as Record<keyof typeof MIXES, string>;
  return {
    ...paper,
    ...mixes,
    // See-through, so marks under it show.
    sel: `${paper.pen}${alpha(SELECTION[id])}`,
    rule: ruling === "bands" ? NONE : (rule ?? paper.line),
    "rule-across": ruling === "grid" ? (rule ?? paper.line) : NONE,
  };
}

/** Each theme's colours, the mixed ones worked out. */
export const THEME_TOKENS = Object.fromEntries(
  Object.entries(PAPERS).map(([id, paper]) => [id, resolve(id as ThemeId, paper)]),
) as Record<ThemeId, Record<Token, string>>;

/**
 * What the names of the look before this one mean on paper. Pages that still
 * use them are listed in look.test.ts; the last one to be redrawn takes this
 * table with it.
 */
export const OLD_NAMES: Record<string, Token | "lift"> = {
  "bg-base": "paper",
  "bg-sunken": "paper",
  "bg-raised": "paper",
  "bg-panel": "paper",
  "bg-elevated": "hover",
  border: "line",
  "border-strong": "edge",
  "border-control": "soft",
  "text-primary": "ink",
  "text-secondary": "soft",
  "text-tertiary": "soft",
  "text-disabled": "soft",
  amber: "pen",
  "amber-dim": "sel",
  cyan: "btn",
  "cyan-dim": "hover",
  "on-cyan": "btn-ink",
  success: "pen",
  warning: "pencil",
  danger: "pencil",
  changed: "pen",
  focus: "pen",
  selection: "sel",
  "shadow-overlay": "lift",
  "shadow-frame": "lift",
};

/**
 * The one blurred shadow, for a sheet on the desk; the thickness of a button
 * that lies there, and of the home page's large one; the dark behind a dialog.
 */
const SHADOW = {
  lift: "0 1px 0 color-mix(in srgb, var(--ink) 16%, transparent), 0 10px 24px -14px #0000008c",
  thick: "0 1px 0 color-mix(in srgb, var(--ink) 18%, transparent)",
  "thick-large": "0 2px 0 color-mix(in srgb, var(--ink) 40%, transparent)",
  shade: "#00000099",
};

export type AnsiHue = "red" | "green" | "yellow" | "blue" | "magenta" | "cyan";

/**
 * The terminal's six hues. A program that prints yellow expects yellow, so
 * these are not a paper's own colours; editor-themes.test.ts holds each to its
 * hue and to the contrast of text.
 */
export const ANSI: Record<ThemeId, Record<AnsiHue, string>> = {
  dark: { red: "#ff6b6b", green: "#4ade80", yellow: "#ffb224", blue: "#6fa8ff", magenta: "#b49bff", cyan: "#3ec5e8" },
  light: { red: "#b2322b", green: "#186a2d", yellow: "#81520c", blue: "#1d4ed8", magenta: "#6d28d9", cyan: "#0c6882" },
  "high-contrast": { red: "#ff9595", green: "#5cf06b", yellow: "#ffc247", blue: "#8be0ff", magenta: "#d4b6ff", cyan: "#5ad7f0" },
  midnight: { red: "#ff6f7d", green: "#5ee3a1", yellow: "#f5c542", blue: "#6b9bff", magenta: "#e08bff", cyan: "#7fd4ff" },
  ember: { red: "#f96a82", green: "#82dc73", yellow: "#eec84b", blue: "#93b8ff", magenta: "#c8a2f5", cyan: "#5ccfc3" },
  forest: { red: "#ff7b92", green: "#b4e36a", yellow: "#ffd166", blue: "#8ccbff", magenta: "#c3a6ff", cyan: "#5fe3be" },
  dusk: { red: "#fb7367", green: "#6fdf90", yellow: "#e6dc7d", blue: "#9cc0ff", magenta: "#f976c4", cyan: "#7fe0d2" },
  paper: { red: "#ab1d44", green: "#2f6419", yellow: "#735a00", blue: "#1d4b9e", magenta: "#8a37a3", cyan: "#0a5f6b" },
  glacier: { red: "#ac1d44", green: "#17653b", yellow: "#6d5d00", blue: "#1d4fd0", magenta: "#7f3399", cyan: "#0b6450" },
  rose: { red: "#a9121e", green: "#3a5518", yellow: "#7a4906", blue: "#3148b8", magenta: "#9a2270", cyan: "#00666e" },
};

const vars = (tokens: Record<string, string>) =>
  Object.fromEntries(Object.entries(tokens).map(([name, value]) => [`--${name}`, value]));

/**
 * The custom properties the Tailwind config adds to the base layer. Dark is
 * the default, so its block covers :root. An element with a `data-theme` of
 * its own is painted in that theme wherever it sits, so the names that stand
 * for others are written again there.
 */
export function themeCssBlocks(): Record<string, Record<string, string>> {
  const names = Object.fromEntries(Object.entries(OLD_NAMES).map(([old, name]) => [old, `var(--${name})`]));
  const blocks = { ":root, [data-theme]": vars({ ...SHADOW, ...names }) };
  for (const [id, tokens] of Object.entries(THEME_TOKENS)) {
    Object.assign(blocks, { [id === "dark" ? ':root, [data-theme="dark"]' : `[data-theme="${id}"]`]: vars(tokens) });
  }
  return blocks;
}

/** Tailwind's colour names: `bg-paper`, `text-soft`, `border-line`. */
export const COLOUR_UTILITIES = Object.fromEntries(
  [...Object.keys(THEME_TOKENS.dark), "shade"].map((name) => [name, `var(--${name})`]),
);
