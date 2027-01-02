import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";
// A relative path: Tailwind loads this file outside the bundler, where the
// `@/` alias does not resolve.
import { COLOUR_UTILITIES, themeCssBlocks } from "./lib/theme/tokens";

const MONO = ["ui-monospace", "Menlo", "Consolas", "monospace"];
// A slashed zero, and no ligature: `!=` in a program is two characters.
const CODE = { fontFeatureSettings: '"zero", "liga" 0, "calt" 0' };
const BOOK = ["var(--font-book)", "Rockwell", "Georgia", "serif"];
const CONTROLS = ["var(--font-controls)", "system-ui", "Segoe UI", "sans-serif"];
const LISTING: [string[], typeof CODE] = [["var(--font-listing)", ...MONO], CODE];

const config: Config = {
  // lib/ is scanned because the shared syntax highlighter keeps its class map
  // there (lib/asm/highlight-arm64.ts); without the glob its
  // colour utilities are never generated and code renders unlit.
  // Tests are left out: the style guards hold sample classes (hex colours,
  // faded text) that must never reach the shipped stylesheet.
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
    "!./**/test/**",
    "!./**/*.test.{ts,tsx}",
  ],
  theme: {
    // Not under `extend`: Tailwind's own palette is gone, so a class that names
    // a colour outside the papers paints nothing.
    colors: { ...COLOUR_UTILITIES, transparent: "transparent", current: "currentColor", inherit: "inherit" },
    boxShadow: { lift: "var(--lift)", none: "none" },
    extend: {
      // The four hands: what the site says in prose, what it says on its
      // controls, what the student typed, and what the run wrote.
      fontFamily: {
        book: BOOK,
        controls: CONTROLS,
        listing: LISTING,
        pen: [["var(--font-pen)", ...MONO], CODE],
        // The names of the look before this one.
        serif: BOOK,
        sans: CONTROLS,
        mono: LISTING,
      },
      // Named for what is set in them. globals.css has the ones a phone sets smaller.
      fontSize: {
        display: ["clamp(34px, 4.5vw, 64px)", { lineHeight: "1.0625", letterSpacing: "-0.01em" }],
        lesson: ["var(--size-lesson)", "1.08"],
        title: ["var(--size-title)", "1.1"],
        section: ["clamp(26px, 2.5vw, 36px)", "1.15"],
        prose: ["var(--size-prose)", "var(--rise-prose)"],
        lead: ["var(--size-lead)", "1.5"],
        place: ["28px", "1.1"],
        fact: ["16.5px", "1.5"],
        said: ["17.5px", "24px"],
        saying: ["19px", "26px"],
        note: ["17px", "27px"],
        register: ["16px", "26px"],
        body: ["15px", "1.5"],
        button: ["14.5px", "20px"],
        code: ["14px", "20px"],
        label: ["13.5px", "20px"],
        value: ["13px", "20px"],
        number: ["12.5px", "20px"],
        key: ["12px", "1"],
        wordmark: ["var(--size-wordmark)", "1"],
      },
      // The edge a sideways scroller fades into while there is more to see: the
      // tint it stands on (--ground, set by a note), or the paper.
      backgroundImage: { fade: "linear-gradient(to left, var(--ground, var(--paper)), transparent)" },
      // The rounded scale resolves to the radius tokens in globals.css.
      borderRadius: {
        none: "0",
        sm: "var(--radius-control)",
        DEFAULT: "var(--radius-control)",
        md: "var(--radius-card)",
        lg: "var(--radius-card)",
        xl: "var(--radius-modal)",
        "2xl": "var(--radius-modal)",
      },
      transitionTimingFunction: {
        DEFAULT: "var(--ease)",
      },
      transitionDuration: {
        DEFAULT: "var(--dur-ui)",
      },
    },
  },
  // Every paper's colours, written as custom properties into the base layer
  // from the one TypeScript source the editor and terminal read too.
  plugins: [plugin(({ addBase }) => addBase(themeCssBlocks()))],
};

export default config;
