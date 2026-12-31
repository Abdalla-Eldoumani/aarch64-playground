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
 * a shadow, a gradient, a colour or a size of its own, and a dot, a dash or an
 * arrow doing the work of a word.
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
    "components/playground/PaneSwitch.tsx",
    "components/playground/PhoneLayout.tsx",
    "components/playground/PlaygroundHeaderBand.tsx",
    "components/playground/ReplayScrubber.tsx",
    "components/playground/ResizableLayout.tsx",
    "components/playground/RightTabs.tsx",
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
    "components/chrome/NotFound.tsx",
  ],
};

/** What stays although a rule below names it, each with its reason. */
const ALLOWED: { file: string; text: string; reason: string }[] = [
  { file: "components/playground/ExampleLoader.tsx", text: "uppercase a line", reason: "an example's name, not a class" },
  { file: "app/layout.tsx", text: "%s · ", reason: "a document's title, read in a tab and not on the page" },
  { file: "lib/content/seo.ts", text: " · ", reason: "the same title, taken apart" },
];

const sizes = Object.keys((config.theme?.extend?.fontSize ?? {}) as Record<string, unknown>);
const oldNames = Object.keys(OLD_NAMES).map((name) => name.replace(/^--/, "")).join("|");

/** What a class, a style or a stylesheet may not say. */
const STYLE_RULES: [string, RegExp][] = [
  ["capitals", /(?<![\w-])uppercase(?![\w-])/],
  ["letterspacing", /(?<![\w-])tracking-|letter-spacing|letterSpacing/],
  ["a shadow of its own", /(?<![\w-])(?:drop-)?shadow-(?!lift\b|none\b)[\w[]|box-shadow:(?!\s*(?:none|var\(--(?:lift|thick|thick-large|ring)\)))|(?<![\w-])ring-(?!pen\b|inset\b)/],
  ["a gradient of its own", /gradient/],
  ["a colour of its own", /(?<![\w&/])#(?:[0-9a-fA-F]{3,4}){1,2}\b(?!-)|(?<![\w-])(?:rgba?|hsla?|oklch|oklab)\(/],
  ["a colour by its old name", new RegExp(`--(?:${oldNames})(?![\\w-])`)],
  ["a size of its own", /(?<![\w-])text-(?:\[(?!var\(|color:)[^\]]*(?:px|rem|em)|xs|sm|base|lg|xl|\dxl)(?![\w-])|\[font(?:-size)?:|(?<![\w-])\d+(?:\.\d+)?px\/|--type-/],
];

/** What the site may not say to a reader in place of a word. */
const TEXT_RULES: [string, RegExp][] = [
  ["a dot between words", /·/],
  ["an em dash", /—/],
  ["an arrow", /(?:^|\s)(?:-&gt;|&lt;-|->|<-)(?:\s|$)|[←→↑↓↗↘⇒▸▶►◂]/],
];

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = `${dir}/${name}`;
    if (/(^|\/)(node_modules|test|wasm|wasm-node)$/.test(rel)) continue;
    if (statSync(path.join(ROOT, rel)).isDirectory()) walk(rel, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(rel);
  }
  return out;
}

/** Every string and every run of JSX text a file holds, comments left out. */
function stringsIn(file: string, source: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isJsxText(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) {
      if (node.getText().trim()) found.push(ts.isJsxText(node) ? node.getText() : node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX));
  return found;
}

/** What a file still says in the old way, as "rule: the string". */
function oldLookIn(file: string, source: string): string[] {
  // The papers themselves, and the one page that has to draw without them.
  if (file.startsWith("lib/theme/") || file === "app/global-error.tsx") return [];
  return stringsIn(file, source).flatMap((text) => {
    if (ALLOWED.some((entry) => entry.file === file && entry.text === text)) return [];
    const rules = [
      // A program or a title is somebody else's text: only what the site draws
      // and says on a page is held to these.
      ...(file.startsWith("lib/") ? [] : STYLE_RULES),
      ...(text.includes("\n") && !file.endsWith(".tsx") ? [] : TEXT_RULES),
    ];
    return rules.filter(([, rule]) => rule.test(text)).map(([what]) => `${what}: ${text.trim().slice(0, 90)}`);
  });
}

/** Read once, since both tests below ask it of every file. */
const OLD_LOOK = new Map(
  ["app", "components", "lib"]
    .flatMap((dir) => walk(dir))
    .map((file) => [file, oldLookIn(file, readFileSync(path.join(ROOT, file), "utf8"))]),
);

describe("the look comes from the tokens and the parts", () => {
  it("reads every rule off a line that breaks it, and none off one that does not", () => {
    const say = (code: string) => oldLookIn("components/x.tsx", code).map((line) => line.split(":")[0]);
    expect(say('<p className="uppercase tracking-wide text-[12px]" />')).toEqual(["capitals", "letterspacing", "a size of its own"]);
    expect(say('<p className="shadow-md [box-shadow:inset_2px_0_0_0_var(--pen)]" />')).toEqual(["a shadow of its own"]);
    expect(say('<p style={{ color: "#fff", background: "linear-gradient(red, blue)" }} />')).toEqual(["a colour of its own", "a gradient of its own"]);
    expect(say('<p className="text-[var(--text-primary)]">a · b</p>')).toEqual(["a colour by its old name", "a dot between words"]);
    expect(say("<p>next -&gt;</p>")).toEqual(["an arrow"]);
    expect(say('<p className="sheet text-soft text-label shadow-lift">x0 = 5, w1 is 3</p>')).toEqual([]);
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
    const css = readFileSync(path.join(ROOT, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    const named = Object.values((config.theme?.extend?.fontSize ?? {}) as Record<string, [string, string]>).map(([size]) => size);
    const used = [...css.matchAll(/(?<=font:[^;]*?|font-size:\s*)(\d+(?:\.\d+)?px)(?=\/|;| !)/g)].map((m) => m[1]);
    expect(sizes.length).toBeGreaterThan(10);
    expect(used.length).toBeGreaterThan(5);
    expect([...new Set(used)].filter((size) => !named.includes(size))).toEqual([]);
  });

  it("writes no shadow in the stylesheet but the tokens, and no gradient but the ruling", () => {
    const css = readFileSync(path.join(ROOT, "app/globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    const shadows = [...css.matchAll(/box-shadow:\s*([^;]+);/g)].map((m) => m[1]);
    expect(shadows.filter((shadow) => !/^(?:none|var\(--(?:lift|thick|thick-large)\))$/.test(shadow))).toEqual([]);
    const outsideRuling = css.replace(/\.ruled \{[^}]*\}/g, "");
    expect(outsideRuling).not.toMatch(/gradient/);
    expect(css).not.toMatch(/text-transform|letter-spacing/);
  });
});
