// The canvas and the picture in the server's HTML draw the same thing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { paintDrawing, paintTimeline, type Sheet, type Shown } from "@/lib/run-drawing/canvas";
import { CROSS, type DrawnRun } from "@/lib/run-drawing/positions";
import { smallDrawing, smallSvg } from "@/lib/run-drawing/small";
import { drawingSvg, timelineSvg } from "@/lib/run-drawing/svg";
import { laidOut, linesOf } from "@/lib/test/run-drawing/helpers/laid-out";
import { madeRun } from "@/lib/test/run-drawing/helpers/made-run";
import { seenOn } from "@/lib/test/run-drawing/helpers/seen-canvas";

afterEach(() => vi.unstubAllGlobals());

const ROWS = 24;
const LABELS = ["", "7", "3 < 6", "yes", "fmt", "-1245026533", "nums[2]", "", "5, 2", "0x7ffffff0"];
/** Steps that fall, jump and go round, the same each time. */
const wandering = (count: number) => Array.from({ length: count }, (_, i) => 2 + ((i * 7 + Math.floor(i / 9) * 5) % 20));
const looping = (count: number) => Array.from({ length: count }, (_, i) => 4 + (i % 5) * 3);

const RUNS: Record<string, DrawnRun> = {
  "one step": madeRun([3], { labels: ["12"], prints: [0] }),
  "a few steps": madeRun([3, 4, 5, 5, 9, 2], { labels: LABELS.slice(1), prints: [2] }),
  // 5 characters at 300px: the ring has no room by a fraction of a pixel.
  "a newest value at the edge": madeRun(looping(16), { labels: ["3 < 6"] }),
  "one line": madeRun(Array(60).fill(6), { labels: LABELS }),
  "a run that fits": madeRun(wandering(87), { labels: LABELS, prints: [3, 40, 86] }),
  "a loop of 40 passes": madeRun(looping(214), { labels: LABELS.slice(1), prints: [213] }),
  "2,500 steps": madeRun(wandering(2_500), { labels: LABELS, prints: [0, 2_000] }),
  "the middle of a longer run": madeRun(looping(2_500), { labels: LABELS, first: 698_750, total: 1_700_000 }),
  "steps in another file": madeRun(wandering(60).map((row, i) => (i % 11 > 7 ? 0 : row)), { labels: LABELS }),
  "an end without a value": madeRun([3, 4, 5, 3, 4, 3], { labels: ["1", "2", "3", "4", "5", ""] }),
  "a fault": madeRun([3, 4, 5, 6], { labels: ["1", "2", "3", ""], isStopped: true }),
};
const WIDTHS = [180, 300, 333.5, 480, 657, 800, 1_017.25, 1_440];

const draw = (run: DrawnRun | null, shown: Partial<Shown> = {}, sheet: Partial<Sheet> = {}, isForced = false) =>
  seenOn(
    (canvas) =>
      paintDrawing(canvas, run, { width: 800, height: ROWS * 20, top: 0, ...sheet }, { done: run ? run.first + run.count : 0, ...shown }),
    { isForced },
  );

const within = (a: number[], b: number[]) => a.length === b.length && a.every((value, k) => Math.abs(value - b[k]) < 0.2);
/** Both have what the other has, as far as it is in sight. */
function expectSame(canvas: number[][], html: number[][], width: number) {
  const inSight = (marks: number[][]) =>
    marks.filter((mark) => mark.some((x, k) => k % 2 === 0 && x > 0) && mark.some((x, k) => k % 2 === 0 && x < width));
  const [a, b] = [inSight(canvas), inSight(html)];
  expect(b.filter((mark) => !a.some((other) => within(mark, other)))).toEqual([]);
  expect(a.filter((mark) => !b.some((other) => within(mark, other)))).toEqual([]);
}

describe.each(Object.entries(RUNS))("the drawing of %s", (_, run) => {
  it.each(WIDTHS)("is the same in the HTML as on the canvas, %dpx wide", (width) => {
    const seen = draw(run, {}, { width });
    const html = drawingSvg(run, ROWS);
    const { of } = laidOut(html, width);
    const left = of(">.path", "left");
    const step = of(">.path", "width") / run.count;
    const x = (i: number) => left + i * step;
    const stretched = (d: string) => linesOf(d).map((line) => line.map((value, k) => (k % 2 ? value : x(value))));

    const [jumps, falls] = [...html.matchAll(/<path opacity="[^"]*" d="([^"]*)"/g)].map((match) => match[1]);
    const lines = (alpha: number) => seen.lines.filter((line) => Math.abs(line.alpha - alpha) < 1e-9).map(({ at }) => at);
    expectSame(lines(0.42), stretched(jumps), width);
    expectSame(lines(0.78), stretched(falls), width);

    for (const r of [2.3, 1.5]) {
      const d = new RegExp(`stroke-width="${r * 2}" d="([^"]*)"`).exec(html)![1];
      const dots = [...d.matchAll(/M(\d+) (\d+)/g)].map(([, i, y]) => [x(Number(i)), Number(y)]);
      expectSame(seen.dots.filter((dot) => dot.r === r).map((dot) => [dot.x, dot.y]), dots, width);
    }

    const values = [...html.matchAll(/<text y="([\d.]+)" style="([^"]*)">([^<]*)</g)].flatMap(([, y, style, text]) => {
      const size = of(" .values text", "font-size", style);
      return size > 0 ? [`${text} ${of(" .values text", "transform", style).toFixed(1)} ${y}`] : [];
    });
    const newest = /class="newest"><g transform="translate\(0 ([\d.]+)\)".*<text[^>]*>([^<]*)</.exec(html);
    if (newest) values.push(`${newest[2]} ${of(" .newest", "transform").toFixed(1)} ${Number(newest[1]) + 4.7}`);
    const plain = (text: string) => text.replaceAll("<", "&lt;");
    expect(values.sort()).toEqual(seen.texts.map(({ text, x: at, y }) => `${plain(text)} ${at.toFixed(1)} ${Math.round(y * 100) / 100}`).sort());

    expect(seen.bars[0].x + 0.5).toBeCloseTo(of(" .end", "transform"), 5);
    expect(html.includes(CROSS)).toBe(seen.shapes.some(({ d }) => d === CROSS));
  });

  it.each(WIDTHS)("has the same timeline, %dpx wide", (width) => {
    const seen = seenOn((canvas) => paintTimeline(canvas, run, width, { done: run.first + run.count }));
    const html = timelineSvg(run);
    const { of, isPart } = laidOut(html, width);
    const left = of(">.path", "left");
    const wide = of(">.path", "width");
    const x = (i: number) => left + (run.count > 1 ? (i / (run.count - 1)) * wide : 0);
    const [path, prints] = [...html.matchAll(/<path stroke[^>]* d="([^"]*)"\/>/g)].map((match) => match[1]).filter((d) => !d.includes("H"));
    const dark = seen.lines.filter(({ alpha }) => alpha === 1).map(({ at }) => at);
    const inside = linesOf(path).map((line) => line.map((value, k) => (k % 2 ? value : x(value))));
    const outside = isPart ? [[8, 12, left, 12], [left + wide, 12, width - 8, 12]] : [];
    expectSame(dark, [...inside, ...outside], width);
    const ticks = seen.bars.filter(({ colour }) => colour === "print").map((bar) => (bar.x + 1.25).toFixed(1));
    expect([...prints.matchAll(/M(\d+)/g)].map((match) => x(Number(match[1])).toFixed(1))).toEqual(ticks);
    const [tint, marker] = seen.bars.filter(({ colour }) => colour === "hi");
    expect(marker.x + 2).toBeCloseTo(of(" .end", "transform"), 1);
    expect(tint.x).toBeCloseTo(isPart ? of(" .tint.part", "x") : of(" .tint", "x"), 1);
    expect(tint.width).toBeCloseTo(isPart ? of(" .tint.part", "width") : of(" .tint", "width"), 1);
  });
});

describe("the canvas", () => {
  const run = madeRun([3, 4, 5, 3, 4, 5], { labels: ["1", "2", ""], wrote: (register, i) => register === 19 && i % 3 === 0 });

  it("draws nothing without a run, and without a step", () => {
    const empty = { texts: [], dots: [], lines: [], bars: [], shapes: [] };
    expect(draw(null)).toEqual(empty);
    expect(draw(madeRun([]))).toEqual(empty);
    expect(drawingSvg(madeRun([]), ROWS) + timelineSvg(madeRun([])) + smallSvg({ count: 0, path: [] })).toBe("");
  });

  it("has only the path to come before the first step", () => {
    const seen = draw(run, { done: 0 });
    expect(seen.lines).toHaveLength(5);
    expect(seen.lines.every(({ alpha }) => alpha < 0.3)).toBe(true);
    expect([seen.texts, seen.dots, seen.bars, seen.shapes]).toEqual([[], [], [], []]);
  });

  it("rings the newest value, and writes the next line's in the marker's ink", () => {
    const seen = draw(run, { done: 4 });
    expect(seen.shapes).toHaveLength(1);
    expect(seen.texts.map(({ text, colour }) => `${text} ${colour}`)).toEqual(["2 hi-ink", "1 pen", "1 pen"]);
    expect(seen.lines.filter(({ alpha }) => alpha < 0.3)).toHaveLength(2);
  });

  it("rings nothing while the pen is on its way", () => {
    const seen = draw(run, { done: 5, isMoving: true });
    expect(seen.shapes).toEqual([]);
    expect(seen.texts).toHaveLength(4);
  });

  it("keeps a register's own marks dark and underlined, and sets the others back", () => {
    const seen = draw(run, { register: 19, done: 5 });
    expect(seen.texts.map(({ text, alpha }) => [text, alpha])).toEqual([["1", 1], ["2", 0.22], ["1", 1], ["2", 1]]);
    expect(seen.dots.map(({ alpha }) => alpha)).toEqual([0.22, 1, 0.22, 0.22, 1]);
    expect(seen.lines.filter(({ alpha }) => alpha === 1)).toHaveLength(2);
    // The path itself stays as it was.
    expect(seen.lines.filter(({ alpha }) => alpha === 0.78 || alpha === 0.42)).toHaveLength(4);
  });

  it("marks a mistake with a cross at the step that stopped, and only there", () => {
    const fault = RUNS["a fault"];
    expect(draw(fault).shapes).toMatchObject([{ d: CROSS, colour: "pencil", y: 110 }]);
    expect(draw(fault, { done: 3 }).shapes).toHaveLength(1);
    expect(draw(fault, { done: 3 }).shapes[0].d).not.toBe(CROSS);
  });

  it("goes with the program as it scrolls, and leaves out what is out of sight", () => {
    const tall = madeRun(Array.from({ length: 300 }, (_, i) => i + 1), { labels: ["1"] });
    const seen = draw(tall, {}, { top: 3_000, height: 200 });
    expect(seen.dots.length).toBeLessThan(15);
    expect(Math.max(...seen.dots.map(({ y }) => y))).toBeLessThan(230);
    // A drawing beside rows of another height.
    expect(draw(run, {}, { row: 24 }).dots.at(-1)!.y).toBe(2.5 * 24);
  });

  it("leaves the sheet with the line to a step far out of sight, past another file's", () => {
    const rows = [...Array(100).fill(4), ...Array(600).fill(0), ...Array(1_800).fill(5)];
    const seen = draw(madeRun(rows), { done: 50 }, { width: 330 });
    expect(seen.lines.filter(({ alpha }) => Math.abs(alpha - 0.3 * 0.42) < 1e-9).map(({ at }) => [at[0], at[6]])).toEqual([[18 + 99 * 3, 18 + 700 * 3]]);
  });

  it("has the system's colours where they are forced", () => {
    const seen = draw(RUNS["a fault"], { done: 3 }, {}, true);
    expect(new Set([...seen.texts, ...seen.lines, ...seen.shapes, ...seen.bars].map(({ colour }) => colour))).toEqual(new Set(["CanvasText"]));
  });
});

describe("the picture in the HTML", () => {
  it("has what a student wrote as text, not as markup", () => {
    const html = drawingSvg(madeRun([1, 2], { labels: ['"<b>&"', "a<i>"] }), 2);
    expect(html).toContain('>"&lt;b&gt;&amp;"</text>');
    expect(html).toContain(">a&lt;i&gt;</text>");
    expect(html).not.toMatch(/<[bi]>/);
  });

  it("leaves out the steps and the values no width of a page has room for", () => {
    const html = drawingSvg(RUNS["2,500 steps"], ROWS);
    expect(html.match(/M\d+ \d+h0/g)!.length).toBeLessThan(500);
    expect(html.match(/<\w+/g)!.length).toBeLessThan(200);
  });
});

describe("a run the size of a stamp", () => {
  it("keeps the code round the path, without its comments, and a line of 200 characters inside its part", () => {
    const source = ["", "a:  // one", `\tmov x0, 1 // two`, "", "x".repeat(200), "b", "c", "d"].join("\n");
    const drawing = smallDrawing([3, 5], source);
    expect(drawing).toEqual({ count: 2, path: [[0, 3], [1, 5]], code: [[2, 0, 2], [3, 8, 9], [5, 0, 200], [6, 0, 1]] });
    const code = /stroke="var\(--ink\)"[^>]*/.exec(smallSvg(drawing))![0];
    const lines = [...code.matchAll(/M([\d.]+) [\d.]+h([\d.]+)/g)].map(([, x, wide]) => Number(x) + Number(wide));
    expect(Math.max(...lines)).toBeLessThanOrEqual(54);
  });

  it("is 160 points at most, on its own when there is no program to show", () => {
    const drawing = smallDrawing(wandering(2_500));
    expect(drawing).toMatchObject({ count: 2_500 });
    expect(drawing).not.toHaveProperty("code");
    expect(drawing.path.length).toBeLessThanOrEqual(160);
    const html = smallSvg(drawing);
    expect(html).toContain('viewBox="0 0 78 34"');
    expect(linesOf(/stroke-linejoin="round" d="([^"]*)"/.exec(html)![1])).toHaveLength(drawing.path.length - 1);
  });

  it("has nothing but numbers in it, whatever was stored", () => {
    const stored = JSON.parse('{"count":"\\"><img>","path":[["\\"><img>",1],[1,"\\"><img>"]]}');
    expect(smallSvg(stored)).not.toContain("img");
  });
});
