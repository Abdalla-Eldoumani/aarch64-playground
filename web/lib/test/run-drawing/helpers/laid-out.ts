// Works out the stylesheet of the pictures in the server's HTML at one width,
// as a browser does, to say where their marks go.
import { PICTURE_STYLE } from "@/lib/run-drawing/svg";

type Properties = Record<string, string>;

const RULES = new Map<string, Properties>();
const readDeclarations = (text: string): Properties =>
  Object.fromEntries([...text.matchAll(/([\w-]+)\s*:\s*([^;]+)/g)].map(([, name, value]) => [name, value.replaceAll("\n", " ")]));
for (const [, selectors, body] of PICTURE_STYLE.replace(/@media[^]*$/, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  for (const selector of selectors.split(",")) {
    RULES.set(selector.trim(), { ...RULES.get(selector.trim()), ...readDeclarations(body) });
  }
}

/** What each token is under forced colours. */
export const FORCED = readDeclarations(/@media \(forced-colors:active\)\{[^{]*\{([^}]*)\}/.exec(PICTURE_STYLE)![1]);
/** What a rule says, as it is written. */
export const ruleOf = (selector: string) => RULES.get(selector)!;

/** A CSS length in pixels, for a picture `width` wide. */
function lengthOf(value: string, properties: Properties, width: number): number {
  let text = value;
  while (text.includes("var(")) {
    text = text.replace(/var\((--[\w-]+)(?:,([^()]*))?\)/, (_, name: string, other?: string) => `(${properties[name] ?? other})`);
  }
  const code = text.replaceAll("calc(", "(").replace(/([\d.]+)cqw/g, `($1*${width / 100})`).replace(/([\d.])px/g, "$1");
  const clamp = (least: number, wanted: number, most: number) => Math.max(least, Math.min(most, wanted));
  return Function("min", "max", "clamp", `return ${code}`)(Math.min, Math.max, clamp) as number;
}

/** `picture` is the HTML; `of` gives a property of what a rule selects, with the element's own style. */
export function laidOut(picture: string, width: number) {
  const root = /^<div class="(run-\w+)( part)?"[^>]* style="([^"]*)"/.exec(picture)!;
  const [, name, part, own] = root;
  const all = {
    ...readDeclarations(own),
    ...RULES.get(`.${name}>svg`),
    ...(part ? RULES.get(`.${name}.part>svg`) : {}),
  };
  const of = (selector: string, property: string, style = "") => {
    const rule = RULES.get(`.${name}${selector}`)!;
    const value = rule[property].replace(/^translateX\((.*)\)$/, "$1");
    return lengthOf(value, { ...all, ...rule, ...readDeclarations(style) }, width);
  };
  return { of, isPart: Boolean(part) };
}

/** An SVG path's lines and curves, each by its numbers from where it starts. */
export function linesOf(d: string): number[][] {
  const lines: number[][] = [];
  let from: number[] = [];
  for (const [, letter, text] of d.matchAll(/([MLCh])([^MLCh]*)/g)) {
    const at = text.trim().split(/[\s,]+/).map(Number);
    if (letter === "L" || letter === "C") lines.push([...from, ...at]);
    if (letter !== "h") from = at.slice(-2);
  }
  return lines;
}
