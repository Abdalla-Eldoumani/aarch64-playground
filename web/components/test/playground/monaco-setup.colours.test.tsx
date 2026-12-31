// The desktop editor and the pages without one colour the same text alike. The
// real Monaco runs here, with the language, tokens and themes the site gives
// it: what is compared is the markup it makes for a line, in the colours of its
// own style sheet, with the highlighter's tokens in the classes a page gives
// them.
import { readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { editor } from "monaco-editor";
import { loadMonaco } from "@/components/playground/monaco-setup";
import { CodeBlock } from "@/components/ui/CodeBlock";
import { drawnAs, KIND_CLASS, tokenizeLines } from "@/lib/asm/highlight-arm64";
import { THEMES, type ThemeId } from "@/lib/theme/themes";
import { THEME_TOKENS } from "@/lib/theme/tokens";

// The widgets draw no code.
vi.mock("@/components/playground/monaco-features", () => ({ MONACO_FEATURES: [] }));

// Monaco's modules import their style sheets, which Node cannot read.
registerHooks({
  load: (url, context, next) =>
    url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context),
});

// Loaded here and not in a test: on a busy machine it can take longer than a
// test may.
await loadMonaco();
const monaco = await import("monaco-editor/editor");

/** One stretch of text in one style, blanks left out: Monaco draws a tab as spaces. */
type Span = [text: string, style: string];

function joined(spans: Iterable<Span>): Span[] {
  const out: Span[] = [];
  for (const [raw, style] of spans) {
    const text = raw.replace(/[\s\u200b]/g, "");
    const last = out.at(-1);
    if (text === "") continue;
    if (last?.[1] === style) last[0] += text;
    else out.push([text, style]);
  }
  return out;
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };

/** The spans of one line's markup, each styled by its classes. */
function spansOf(html: string, styleOf: (classes: string) => string): Span[] {
  return joined(
    [...html.matchAll(/<span class="([^"]*)">([^<]*)<\/span>/g)].map(([, classes, text]): Span => [
      text.replace(/&(?:#(x?)([\da-f]+)|(\w+));/gi, (_, hex, code, name) =>
        name ? ENTITY[name] : String.fromCodePoint(parseInt(code, hex ? 16 : 10)),
      ),
      styleOf(classes),
    ]),
  );
}

let model: editor.ITextModel | null = null;
function open(code: string): editor.ITextModel {
  model?.dispose();
  model = monaco.editor.createModel(code, "arm64");
  return model;
}
afterEach(() => {
  model?.dispose();
  model = null;
});

let colours = new Map<string, string>();
/** Puts Monaco in a site theme and reads the colour of each class in its style sheet. */
function setTheme(theme: ThemeId): void {
  monaco.editor.setTheme(`arm64-${theme}`);
  // The sheet arrives with the first line Monaco draws.
  monaco.editor.colorizeModelLine(open("nop"), 1);
  const sheet = [...document.querySelectorAll("style")].map((style) => style.textContent).join("\n");
  colours = new Map([...sheet.matchAll(/\.(mtk\d+) \{ color: (#[\da-f]{6})/gi)].map((m) => [m[1], m[2].toUpperCase()]));
}

/** What the desktop editor draws, line by line. */
function editorSpans(opened: editor.ITextModel): Span[][] {
  const styleOf = (classes: string) => {
    const colour = colours.get(/mtk\d+/.exec(classes)?.[0] ?? "") ?? `no colour for "${classes}"`;
    return colour + (/\bmtkb\b/.test(classes) ? " bold" : "") + (/\bmtki\b/.test(classes) ? " italic" : "");
  };
  return Array.from({ length: opened.getLineCount() }, (_, i) =>
    spansOf(monaco.editor.colorizeModelLine(opened, i + 1), styleOf),
  );
}

/**
 * How a page draws text of the given classes. The pen face is what Monaco calls
 * italic: globals.css gives it that face there.
 */
function pageStyle(theme: ThemeId): (classes: string) => string {
  const tokens = new Map<string, string>(Object.entries(THEME_TOKENS[theme]));
  return (classes) => {
    const colour = tokens.get(/\btext-(ink|soft|print|code-number|code-string)\b/.exec(classes)?.[1] ?? "ink") ?? "none";
    return (
      colour.toUpperCase() +
      (/\bfont-semibold\b/.test(classes) ? " bold" : "") +
      (/\bfont-pen\b/.test(classes) ? " italic" : "")
    );
  };
}

/** What a page without Monaco draws, line by line. */
function pageSpans(code: string, theme: ThemeId): Span[][] {
  const styleOf = pageStyle(theme);
  return tokenizeLines(code.split("\n")).map((tokens) =>
    joined(tokens.map((token): Span => [token.text, styleOf(KIND_CLASS[drawnAs(token)])])),
  );
}

function filesIn(dir: string, ending: string): string[] {
  return readdirSync(join(process.cwd(), dir), { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(ending))
    .map((name) => join(dir, name));
}

/** Every string of a JSON file that spans lines: its programs, and prose, which is no easier. */
function longStrings(value: unknown): string[] {
  if (typeof value === "string") return value.includes("\n") ? [value] : [];
  return value !== null && typeof value === "object" ? Object.values(value).flatMap(longStrings) : [];
}

const PROGRAMS: [file: string, code: string][] = [
  ...["public/examples", "lib/test/content/exercise-solutions"]
    .flatMap((dir) => filesIn(dir, ".s"))
    .map((file): [string, string] => [file, readFileSync(file, "utf8")]),
  ...["content/lessons", "content/exercises"]
    .flatMap((dir) => filesIn(dir, ".json"))
    .flatMap((file) => longStrings(JSON.parse(readFileSync(file, "utf8"))).map((code): [string, string] => [file, code])),
];

const EVERY_KIND = [
  "        .data",
  'total_str:  .string "one: %d; // not a comment\\n"',
  "        .text                   // a note",
  "main:   ldr     x0, =total_str /* open",
  "        mov     x1, 2",
  "        closed */ add w2, w2, #0x10 ; the end",
  "        cmp     w0, ';'",
].join("\n");

describe("the desktop editor's colours", () => {
  it("are the other pages' for every shipped program", { timeout: 60_000 }, () => {
    setTheme("dark");
    expect(PROGRAMS.length).toBeGreaterThan(400);
    const differ = PROGRAMS.flatMap(([file, code]) => {
      const inEditor = editorSpans(open(code));
      const onPage = pageSpans(code, "dark");
      const at = onPage.findIndex((spans, i) => JSON.stringify(spans) !== JSON.stringify(inEditor[i]));
      return at === -1 && inEditor.length === onPage.length
        ? []
        : [{ file, line: at + 1, inEditor: inEditor[at], onPage: onPage[at] }];
    });
    expect(differ).toEqual([]);
  });

  it.each(THEMES.map(({ id }) => id))("are a code block's in the %s theme", (id) => {
    setTheme(id);
    const inEditor = editorSpans(open(EVERY_KIND));
    const block = renderToStaticMarkup(<CodeBlock code={EVERY_KIND} />)
      .split('<span class="block ')
      .slice(1);
    expect(inEditor).toEqual(block.map((line) => spansOf(line, pageStyle(id))));
    // An instruction, a label, a string, a number, a comment, and the rest in plain ink.
    expect(new Set(inEditor.flat().map(([, style]) => style)).size).toBe(6);
  });

  it("follow an edit that opens or closes a block comment above", () => {
    setTheme("dark");
    const code = "        nop\n        add x0, x0, 1\n        ret */\n        nop";
    const edited = open(code);
    const before = editorSpans(edited);
    edited.applyEdits([{ range: new monaco.Range(1, 1, 1, 1), text: "/*" }]);
    expect(editorSpans(edited)).toEqual(pageSpans(`/*${code}`, "dark"));
    expect(editorSpans(edited)[1]).toHaveLength(1);
    edited.applyEdits([{ range: new monaco.Range(1, 1, 1, 3), text: "" }]);
    expect(editorSpans(edited)).toEqual(before);
  });

  it("leave a line of 20,000 characters or more plain, and go on after it", () => {
    setTheme("dark");
    const long = `        mov ${"1, ".repeat(7_000)}1`;
    const plain = THEME_TOKENS.dark.ink.toUpperCase();
    expect(editorSpans(open(`${long}\n        nop`)).map((spans) => spans.map(([, style]) => style))).toEqual([
      [plain],
      [`${plain} bold`],
    ]);
    const inComment = editorSpans(open(`/* open\n${long}\nnop */`));
    expect(inComment[2]).toEqual(pageSpans("/* open\nnop */", "dark")[1]);
  });
});
