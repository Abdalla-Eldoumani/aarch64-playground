import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import config from "@/tailwind.config";
import { OLD_NAMES } from "@/lib/theme/tokens";

/**
 * The site's look comes from its tokens (lib/theme/tokens.ts, the Tailwind
 * config, globals.css) and from its parts (components/ui). This fails on what
 * would bring back another look one line at a time: capitals and letterspacing,
 * slanted or faded words, a shadow, a gradient, a colour, a size or a focus mark
 * of its own, and a dot, a dash or an arrow doing the work of a word.
 */

const ROOT = process.cwd();

/**
 * Files that still wear the look before this one, by the page that shows them.
 * Redrawing a page takes its files off. A listed file with nothing left to
 * redraw fails, so the list only gets shorter; a release has it empty.
 */
const NOT_YET_REDRAWN: Record<string, string[]> = {
  "the playground": [
    "components/panels/BaseConverter.tsx",
    "components/panels/CallCard.tsx",
    "components/panels/CallTree.tsx",
    "components/panels/ConsolePanel.tsx",
    "components/panels/DecodeStrip.tsx",
    "components/panels/DRegisterRow.tsx",
    "components/panels/frame-styles.ts",
    "components/panels/FrameRow.tsx",
    "components/panels/FramesView.tsx",
    "components/panels/InstructionView.tsx",
    "components/panels/MemoryPanel.tsx",
    "components/panels/MemoryWatches.tsx",
    "components/panels/PointerChips.tsx",
    "components/panels/RegisterPanel.tsx",
    "components/panels/RegisterRow.tsx",
    "components/panels/SavesPanel.tsx",
    "components/panels/StackPanel.tsx",
    "components/panels/TerminalPane.tsx",
    "components/panels/VRegisterRow.tsx",
    "components/panels/WatchPanel.tsx",
    "components/playground/ArgsInput.tsx",
    "components/playground/ChecksPanel.tsx",
    "components/playground/CommandPalette.tsx",
    "components/playground/Controls.tsx",
    "components/playground/DiagnosticBundle.tsx",
    "components/playground/Editor.tsx",
    "components/playground/EmbeddableCore.tsx",
    "components/playground/EmbedLayout.tsx",
    "components/playground/ExampleLoader.tsx",
    "components/playground/FirstRunState.tsx",
    "components/playground/FullChromeSurface.tsx",
    "components/playground/FullLayout.tsx",
    "components/playground/ImportExport.tsx",
    "components/playground/InterfaceWalkthrough.tsx",
    "components/playground/lazy-editor.tsx",
    "components/playground/lazy-full-chrome.tsx",
    "components/playground/monaco-setup.ts",
    "components/playground/MoreSheet.tsx",
    "components/playground/MultiFileTabs.tsx",
    "components/playground/PhoneLayout.tsx",
    "components/playground/PlaygroundHeaderBand.tsx",
    "components/playground/ReplayScrubber.tsx",
    "components/playground/ResizableLayout.tsx",
    "components/playground/RunStatus.tsx",
    "components/playground/ShareDialog.tsx",
    "components/playground/ShortcutsHelp.tsx",
    "components/playground/StaticCodeView.tsx",
    "components/playground/Toolbar.tsx",
    "components/playground/TouchEditor.tsx",
    "components/playground/TutorialRunner.tsx",
    "lib/asm/explain-line.ts",
    "lib/asm/instruction-docs.ts",
    "lib/emulator/stack-frames.ts",
  ],
  "the list of lessons": [
    "components/learn/LessonIndex.tsx",
  ],
  "a lesson": [
    "components/learn/LessonArticle.tsx",
    "components/learn/LessonMarkdown.tsx",
    "components/learn/LessonNav.tsx",
  ],
  "the list of exercises": [
    "components/practice/ExerciseIndex.tsx",
  ],
  "an exercise": [
    "components/practice/BlanksBlock.tsx",
    "components/practice/ExerciseView.tsx",
    "components/practice/FrameExerciseView.tsx",
    "components/practice/PredictionBlock.tsx",
    "components/practice/QuizBlock.tsx",
  ],
  "the reference": [
    "components/diagrams/AapcsRail.tsx",
    "components/diagrams/BitFieldDiagram.tsx",
    "components/diagrams/CondCodeExplorer.tsx",
    "components/diagrams/FlagEffect.tsx",
    "components/diagrams/FpRegisterFileDiagram.tsx",
    "components/diagrams/FrameWalk.tsx",
    "components/diagrams/RegisterFileDiagram.tsx",
    "components/diagrams/StackAlignment.tsx",
    "components/diagrams/StackDiagram.tsx",
    "components/diagrams/VectorRegisterViews.tsx",
    "components/reference/CallingConventionGuide.tsx",
    "components/reference/DirectivesAndDebugger.tsx",
    "components/reference/InstructionReference.tsx",
    "components/reference/PitfallCard.tsx",
    "components/reference/PitfallsCatalog.tsx",
    "components/reference/ReferenceView.tsx",
  ],
  "the page for an address that is not there, and the error page": [
    "app/error.tsx",
    "app/global-error.tsx",
    "components/chrome/NotFound.tsx",
  ],
};

/** What stays although a rule below names it, each with its reason. */
const ALLOWED: { file: string; text: string; reason: string }[] = [
  { file: "components/playground/TouchEditor.tsx", text: "outline-none", reason: "its caret says where the keyboard is, as in every editor" },
  { file: "components/playground/TouchEditor.tsx", text: "focus-visible:outline-none", reason: "the same" },
  { file: "components/playground/TouchEditor.tsx", text: "●", reason: "a breakpoint in the margin, as on a computer" },
  { file: "components/playground/ExampleLoader.tsx", text: "uppercase a line", reason: "an example's name, not a class" },
  { file: "app/layout.tsx", text: "%s · ", reason: "a document's title, read in a tab and not on the page" },
  { file: "lib/content/seo.ts", text: " · ", reason: "the same title, taken apart" },
];

const sizes = Object.keys((config.theme?.extend?.fontSize ?? {}) as Record<string, unknown>);
const oldNames = Object.keys(OLD_NAMES).map((name) => name.replace(/^--/, "")).join("|");

// A colour written out, and Tailwind's own reds and greys.
const COLOUR = /(?<![\w&/])#(?:[0-9a-fA-F]{3,4}){1,2}\b(?!-)|(?<![\w-])(?:rgba?|hsla?|oklch|oklab)\(/;
const TAILWIND_COLOUR = /(?<![\w-])(?:text|bg|border|fill|stroke|outline|decoration|caret|accent|from|via|to|divide|placeholder)-(?:white|black|[a-z]+-(?:50|\d00|950)|\[(?:color:)?(?!inherit\b)[a-z]+\])(?![\w-])/;

/** What a class or a style may not say; a style is read as "name: value". */
const STYLE_RULES: [string, RegExp][] = [
  ["capitals", /(?<![\w-])uppercase(?![\w-])/],
  ["letterspacing", /(?<![\w-])tracking-|letter-spacing|letterSpacing/],
  ["slanted words", /(?<![\w-])(?:not-)?italic(?![\w-])/],
  ["faded words", /(?<![\w-])opacity-(?!0\b|100\b)[\d[]|^\w*pacity: (?![01]$)/],
  ["a shadow of its own", /(?<![\w-])(?:drop-)?shadow-(?!lift\b|none\b)[\w[]|drop-shadow(?![\w-])|(?:box-shadow|boxShadow):(?!\s*(?:none|var\(--(?:lift|thick|thick-large)\)))|textShadow:/],
  ["a focus mark of its own", /(?<![\w-])ring-[\w[]|(?<![\w-])outline-(?!offset-2\b)|(?<![\w-])focus(?:-visible|-within)?:(?:shadow|border|bg|ring|\[box-shadow)/],
  ["a gradient of its own", /gradient/],
  ["a colour of its own", new RegExp(`${COLOUR.source}|${TAILWIND_COLOUR.source}`)],
  ["a colour by its old name", new RegExp(`--(?:${oldNames})(?![\\w-])`)],
  ["a field's edge in the faint colour", /^(?=[^]*(?<![\w-])field(?![\w-]))[^]*(?<![\w-])border-(?:edge|line|tear)(?![\w-])/],
  ["words a style writes", /(?<![\w-])content-\[(?!''\]|attr\()/],
  ["a size of its own", /(?<![\w-])text-(?:\[(?!var\(|color:)[^\]]*(?:px|rem|em)|xs|sm|base|lg|xl|\dxl)(?![\w-])|\[font(?:-size)?:|(?<![\w-])\d+(?:\.\d+)?px\/|fontSize:(?! var\()|--type-/],
];

const COLOUR_PROPERTY = /^(?:color|fill|stroke|background|border(?:-(?:top|right|bottom|left))?|outline|(?:background|border|outline|caret|accent|text-decoration)-color)$/;
const NOT_A_COLOUR = /^(?:transparent|inherit|none|currentcolor|solid|dashed|dotted|in|srgb|color-mix|calc|repeating-linear-gradient|deg|px)$/i;
/** Whether a style, or a line of the stylesheet, gives a colour by its name in
 *  CSS. The names a system has (Highlight) begin with a capital. */
function namesAColour(property: string, value: string): boolean {
  if (!COLOUR_PROPERTY.test(property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`))) return false;
  const words = value.replace(/var\([^)]*\)|!important/g, " ").match(/(?<![\w#.-])[a-z][a-z-]*/g) ?? [];
  return words.some((word) => !NOT_A_COLOUR.test(word));
}

/** What the site may not say to a reader in place of a word. */
const TEXT_RULES: [string, RegExp][] = [
  ["a dot between words", /·/],
  ["a bullet between words", /[•◦‣●○▪▫■□]/],
  ["an em dash", /—/],
  ["an arrow", /(?:^|\s)(?:->|<-)(?:\s|$)|[←→↑↓↔↗↘⇒▸▶►◂]/],
];

const ENTITIES: Record<string, string> = { middot: "·", bull: "•", mdash: "—", larr: "←", rarr: "→", uarr: "↑", darr: "↓", harr: "↔", rArr: "⇒", lt: "<", gt: ">" };
/** An entity is the letter it stands for. */
const spelled = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (whole: string, hex?: string, decimal?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? whole;
    return String.fromCodePoint(hex ? parseInt(hex, 16) : Number(decimal));
  });

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (/(^|\/)(node_modules|test|wasm|wasm-node)$/.test(rel)) continue;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(rel);
  }
  return out;
}

/** What a property can come to: the strings and numbers in it, or its own words when it has neither. */
function valuesOf(node: ts.Expression): string[] {
  const values: string[] = [];
  const visit = (at: ts.Node): void => {
    if (ts.isStringLiteralLike(at) || ts.isNumericLiteral(at)) values.push(at.text);
    else if (ts.isTemplateExpression(at)) values.push(at.getText().slice(1, -1));
    else if (ts.isConditionalExpression(at)) [at.whenTrue, at.whenFalse].forEach(visit);
    else ts.forEachChild(at, visit);
  };
  visit(node);
  return values.length > 0 ? values : [node.getText()];
}

/** Every string and every run of JSX text a file holds, comments left out, and
 *  each style as "name: value". */
function stringsIn(file: string, source: string): { said: string[]; styles: [string, string][] } {
  const found: string[] = [];
  const styles: [string, string][] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      if (node.getText().trim()) found.push(spelled(ts.isJsxText(node) ? node.getText() : node.text));
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
      for (const value of valuesOf(node.initializer)) styles.push([node.name.text, value]);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return { said: found, styles };
}

/** What a file still says in the old way, as "rule: the string". */
function oldLookIn(file: string, source: string): string[] {
  // The papers themselves.
  if (file.startsWith("lib/theme/")) return [];
  // Under lib a program's #100 reads as a colour, and one file names classes. The
  // last error page has to draw without the stylesheet, so its styles are its own.
  const styled = file === "lib/asm/highlight-arm64.ts" || !(file.startsWith("lib/") || file === "app/global-error.tsx");
  const allowed = ALLOWED.filter((entry) => entry.file === file).map((entry) => entry.text);
  const { said, styles } = stringsIn(file, source);
  const breaks = (text: string, rules: [string, RegExp][]) =>
    rules.filter(([, rule]) => rule.test(text)).map(([what]) => `${what}: ${text.trim().slice(0, 90)}`);
  return [
    ...said.flatMap((whole) => {
      if (allowed.includes(whole)) return [];
      const text = whole.split(" ").filter((word) => !allowed.includes(word)).join(" ");
      return breaks(text, [...(styled ? STYLE_RULES : []), ...(text.includes("\n") && !file.endsWith(".tsx") ? [] : TEXT_RULES)]);
    }),
    // A style's value has been read as a string above; what is left is what its name makes of it.
    ...(styled ? styles : []).flatMap(([name, value]) => [
      ...(/^(?:fontSize|boxShadow|textShadow|\w*[oO]pacity)$/.test(name) ? breaks(`${name}: ${value}`, STYLE_RULES) : []),
      ...(/^(?:fontStyle|textTransform|letterSpacing)$/.test(name) ? [`another face: ${name}: ${value}`] : []),
      ...(namesAColour(name, value) ? [`a colour of its own: ${name}: ${value}`] : []),
    ]),
  ];
}

/** Read once, since both tests below ask it of every file. */
const OLD_LOOK = new Map(
  ["app", "components", "lib"]
    .flatMap((dir) => walk(dir))
    .map((file) => [file, oldLookIn(file, readFileSync(path.join(ROOT, file), "utf8"))]),
);

const stylesheet = () => readFileSync(path.join(ROOT, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");

describe("the look comes from the tokens and the parts", () => {
  it("reads every rule off a line that breaks it, and none off one that does not", () => {
    const say = (code: string) => oldLookIn("components/x.tsx", code).map((line) => line.split(":")[0]);
    expect(say('<p className="uppercase tracking-wide text-[12px]" />')).toEqual(["capitals", "letterspacing", "a size of its own"]);
    expect(say('<p className="shadow-md [box-shadow:inset_2px_0_0_0_var(--pen)]" />')).toEqual(["a shadow of its own"]);
    expect(say('<p style={{ color: "#fff", background: "linear-gradient(red, blue)" }} />')).toEqual(["a colour of its own", "a gradient of its own", "a colour of its own"]);
    expect(say('<p style={{ boxShadow: "0 2px 8px var(--ink)" }} />')).toEqual(["a shadow of its own"]);
    expect(say("<p style={{ fontSize: 11 }} />")).toEqual(["a size of its own"]);
    expect(say('<p style={{ fontSize: "11px" }} />')).toEqual(["a size of its own"]);
    expect(say('<p style={{ color: on ? "tomato" : "var(--ink)" }} />')).toEqual(["a colour of its own"]);
    expect(say('<p className="text-[tomato] bg-white" />')).toEqual(["a colour of its own"]);
    expect(say('<p className="border-red-500" />')).toEqual(["a colour of its own"]);
    expect(say('<p className="italic opacity-50" />')).toEqual(["slanted words", "faded words"]);
    expect(say("<p style={{ opacity: 0.5 }} />")).toEqual(["faded words"]);
    expect(say("<p style={{ opacity: on ? 1 : 0 }} />")).toEqual([]);
    expect(say('<p style={{ filter: "drop-shadow(0 2px 8px var(--ink))" }} />')).toEqual(["a shadow of its own"]);
    expect(say('<input className="field border-edge" />')).toEqual(["a field's edge in the faint colour"]);
    expect(say("<p className=\"before:content-['→']\" />")).toEqual(["words a style writes", "an arrow"]);
    expect(say("<p>a &bull; b</p>")).toEqual(["a bullet between words"]);
    for (const own of ["outline-none", "outline-2", "ring-2", "focus-visible:border-pen", "focus:outline-none"]) {
      expect(say(`<p className="${own}" />`), own).toEqual(["a focus mark of its own"]);
    }
    expect(say("<p>a &middot; b</p>")).toEqual(["a dot between words"]);
    expect(say("<p>a &mdash; b &#8212; c</p>")).toEqual(["an em dash"]);
    expect(say("<p>next &rarr;</p>")).toEqual(["an arrow"]);
    expect(say('<p className="text-[var(--text-primary)]">a · b</p>')).toEqual(["a colour by its old name", "a dot between words"]);
    expect(say("<p>next -&gt;</p>")).toEqual(["an arrow"]);
    expect(say('<p className="sheet text-soft text-label shadow-lift focus-visible:-outline-offset-2">x0 = 5, w1 is 3</p>')).toEqual([]);
    expect(say('<p style={{ color: "var(--ink)", border: "1px dashed color-mix(in srgb, var(--pen) 40%, transparent)", outline: "2px solid Highlight" }} />')).toEqual([]);
  });

  it("finds nothing of the old look in a file that is not on the list", () => {
    const listed = new Set(Object.values(NOT_YET_REDRAWN).flat());
    const found = [...OLD_LOOK]
      .filter(([file]) => !listed.has(file))
      .flatMap(([file, lines]) => lines.map((line) => `${file}: ${line}`));
    expect(found).toEqual([]);
  });

  it("lists only files that are there, once each, with something left to redraw", () => {
    const listed = Object.values(NOT_YET_REDRAWN).flat();
    expect(listed.filter((file, at) => listed.indexOf(file) !== at)).toEqual([]);
    expect(listed.filter((file) => !OLD_LOOK.has(file))).toEqual([]);
    expect(listed.filter((file) => OLD_LOOK.get(file)?.length === 0)).toEqual([]);
  });

  it("sets every size in the stylesheet to one the config names", () => {
    const css = stylesheet();
    const named = Object.values((config.theme?.extend?.fontSize ?? {}) as Record<string, [string, string]>).map(([size]) => size);
    const used = [...css.matchAll(/(?<=font:[^;]*?|font-size:\s*)(\d+(?:\.\d+)?px)(?=\/|;| !)/g)].map((m) => m[1]);
    expect(sizes.length).toBeGreaterThan(10);
    expect(used.length).toBeGreaterThan(5);
    expect([...new Set(used)].filter((size) => !named.includes(size))).toEqual([]);
  });

  it("writes no shadow in the stylesheet but the tokens, and no gradient but the ruling", () => {
    const css = stylesheet();
    const shadows = [...css.matchAll(/box-shadow:\s*([^;]+);/g)].map((m) => m[1]);
    expect(shadows.filter((shadow) => !/^(?:none|var\(--(?:lift|thick|thick-large)\))$/.test(shadow))).toEqual([]);
    const outsideRuling = css.replace(/\.ruled \{[^}]*\}/g, "");
    expect(outsideRuling).not.toMatch(/gradient/);
    expect(css).not.toMatch(/text-transform|letter-spacing|text-shadow|drop-shadow/);
  });

  it("fades nothing in the stylesheet, and writes no word or arrow there", () => {
    const css = stylesheet();
    const values = (property: string) => [...css.matchAll(new RegExp(`(?<![\\w-])${property}:\\s*([^;}]+)`, "g"))].map(([, value]) => value.trim());
    expect(values("opacity").filter((value) => !/^[01]$/.test(value))).toEqual([]);
    // A key's name comes from the button it is on.
    expect(values("content").filter((value) => value !== '""')).toEqual(["attr(data-keys)"]);
  });

  // The coloured program lies under the box a phone types in, letter on letter:
  // spaced in one of the two, they part.
  it("spaces no letters in the touch editor", () => {
    expect(OLD_LOOK.get("components/playground/TouchEditor.tsx")?.filter((line) => /letterspacing|letterSpacing/.test(line))).toEqual([]);
  });

  // Their widgets stand in the same page: a `.button` of ours once dressed the
  // ones in the editor's find box.
  it("takes no class name that the editor or the terminal uses, unless the rule is for the editor", () => {
    const classesIn = (css: string) => [...css.replace(/url\([^)]*\)/g, "").matchAll(/\.(-?[_a-z][\w-]*)/gi)].map(([, name]) => name);
    const theirs = new Set(
      ["node_modules/monaco-editor/esm", "node_modules/@xterm/xterm"].flatMap((dir) =>
        readdirSync(path.join(ROOT, dir), { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".css"))
          .flatMap((file) => classesIn(readFileSync(path.join(ROOT, dir, file), "utf8"))),
      ),
    );
    expect([...theirs]).toEqual(expect.arrayContaining(["button", "codicon", "xterm-viewport"]));
    const selectors = [...stylesheet().matchAll(/([^{};]+)\{/g)].flatMap(([, rule]) => rule.split(/,(?![^(]*\))/)).map((selector) => selector.trim());
    expect(selectors.length).toBeGreaterThan(100);
    const forTheEditor = /^\.(?:monaco-editor|context-view\.monaco-component)(?![\w-])/;
    expect(selectors.filter((selector) => !forTheEditor.test(selector)).filter((selector) => classesIn(selector).some((name) => theirs.has(name)))).toEqual([]);
  });

  it("writes no colour in the stylesheet, by number, by name or by its old name", () => {
    const css = stylesheet();
    expect(css.match(new RegExp(COLOUR, "g")) ?? []).toEqual([]);
    expect(css.match(new RegExp(`--(?:${oldNames})(?![\\w-])`, "g")) ?? []).toEqual([]);
    const lines = [...css.matchAll(/(?<=[;{]\s*)([\w-]+):\s*([^;{}]+);/g)].map(([, name, value]) => [name, value]);
    expect(lines.length).toBeGreaterThan(200);
    expect(lines.filter(([name, value]) => namesAColour(name, value))).toEqual([]);
    expect(namesAColour("color", "tomato")).toBe(true);
    expect(namesAColour("border", "1px solid red")).toBe(true);
  });

  // No face here has a slant, and the book has one weight: asked for more, a
  // browser pushes the letters over or thickens them itself.
  it("never lets the browser slant or thicken a letter", () => {
    const css = stylesheet();
    expect(css).toMatch(/html \{[^}]*font-synthesis: none;/);
    expect(css.match(/font-synthesis[\w-]*: (?!none)[^;]*;|font-style: (?!normal)[^;]*;/g) ?? []).toEqual([]);
  });

  it("draws focus in one place", () => {
    const css = stylesheet();
    const marks = [...css.matchAll(/([^{};]*:focus[^{]*)\{([^}]*)\}/g)].filter(([, , body]) => /outline(?!-offset)|box-shadow|border(?!-radius)/.test(body));
    // The rule itself, and the system's colour where a system chooses. Corners are no mark.
    expect(marks.map(([, selector]) => selector.trim().split("\n").at(-1)?.trim())).toEqual([":focus-visible", ":focus-visible"]);
  });
});
