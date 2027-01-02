// The canvas and the picture in the server's HTML draw the same thing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { paintDrawing, paintTimeline, type Sheet, type Shown } from "@/lib/run-drawing/canvas";
import { CROSS, ringRound, type DrawnRun } from "@/lib/run-drawing/positions";
import { smallDrawing, smallSvg } from "@/lib/run-drawing/small";
import { drawingSvg, timelineSvg } from "@/lib/run-drawing/svg";
import { FORCED, laidOut, linesOf, ruleOf } from "@/lib/test/run-drawing/helpers/laid-out";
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
  "the middle of a longer run": madeRun(looping(2_500), { labels: LABELS, first: 698_750, total: 1_700_000, prints: [100, 1_500] }),
  "steps in another file": madeRun(wandering(60).map((row, i) => (i % 11 > 7 ? 0 : row)), { labels: LABELS }),
  "an end without a value": madeRun([3, 4, 5, 3, 4, 3], { labels: ["1", "2", "3", "4", "5", ""] }),
  "a fault": madeRun([3, 4, 5, 6], { labels: ["1", "2", "3", ""], isStopped: true }),
};
const WIDTHS = [180, 300, 333.5, 480, 657, 1_017.25, 1_744, 2_560];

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

    const written = (text: string, left: number, y: number, halo: string) => `${text} ${left.toFixed(1)} ${Math.round(y * 100) / 100} ${halo}`;
    const letters = ruleOf(".run-drawing text");
    const values = [...html.matchAll(/<g class="values" stroke="var\(--(\w+)\)">(.*?)<\/g>/g)].flatMap(([, behind, texts]) =>
      [...texts.matchAll(/<text y="([\d.]+)" style="([^"]*)">([^<]*)</g)].flatMap(([, y, style, text]) => {
        const size = of(" .values text", "font-size", style);
        const halo = `${behind} ${parseFloat(letters["stroke-width"])}`;
        return size > 0 ? [written(text, of(" .values text", "transform", style), Number(y), halo)] : [];
      }),
    );
    // What goes with the newest step: the ring and its value, or the cross.
    const MARK = /<g class="(newest|end)">.*?translate\(0 ([\d.]+)\)"(.*?) d="([^"]*)"\/>(?:<text[^>]*>([^<]*)<)?/g;
    const shapes = [...html.matchAll(MARK)].map(([, name, y, style, d, text]) => {
      const left = of(` .${name}`, "transform");
      if (text) values.push(written(text, left, Number(y) + 4.7, ""));
      const colour = (property: string) => new RegExp(`${property}="var\\(--(\\w+)`).exec(style)?.[1];
      const width = Number(/stroke-width="([\d.]+)/.exec(style)![1]);
      return { d, x: expect.closeTo(left, 1), y: Number(y), colour: colour("stroke") ?? "pen", width, fill: colour("fill") ?? "" };
    });
    expect(values.sort()).toEqual(seen.texts.map(({ text, x: at, y, halo }) => written(text.replaceAll("<", "&lt;"), at, y, halo)).sort());
    expect(seen.shapes).toEqual(shapes);
    const face = letters.font.replace(/var\(--([\w-]+)\)/, "$1").replaceAll(",", ", ");
    expect(seen.texts.filter(({ font, colour }) => font !== face || colour !== "pen")).toEqual([]);
    expect(seen.bars[0].x + 0.5).toBeCloseTo(of(" .end", "transform"), 5);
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

// The design's limit, said again: 18px at both ends, and 3px a step at least.
describe.each([290, 306, 390.25, 603, 1_104])("a run about as long as a sheet %dpx wide", (width) => {
  const longest = Math.floor((width - 36) / 3) + 1;
  it.each([-28, -9, -8, -1, 0, 1, 2].map((more) => longest + more))("has the marker on the step's line while it fits: %d steps", (count) => {
    const run = madeRun(looping(count), { labels: LABELS });
    const isLong = count > longest;
    for (const done of [0, 1, Math.ceil(count / 2), count]) {
      const marker = seenOn((canvas) => paintTimeline(canvas, run, width, { done })).bars.at(-1)!.x + 2;
      const seen = draw(run, { done }, { width });
      const line = done ? seen.bars[0].x + 0.5 : 18;
      if (isLong) expect(marker).toBeCloseTo(8 + (Math.max(0, done - 1) / (count - 1)) * (width - 16), 5);
      else expect([marker, Math.min(...seen.lines.map(({ at }) => at[0]))]).toEqual([expect.closeTo(line, 5), 18]);
      if (done < count) continue;
      const [drawing, timeline] = [drawingSvg(run, ROWS), timelineSvg(run)].map((html) => laidOut(html, width));
      const ends = [drawing, timeline].flatMap(({ of }) => [of(">.path", "left"), of(" .end", "transform")]);
      const wanted = isLong ? [width - 42 - (count - 1) * 3, width - 42, 8, width - 8] : [18, line, 18, line];
      expect(ends).toEqual(wanted.map((x) => expect.closeTo(x, 5)));
      // A browser at 67% has 100cqw up to 0.031px under the sheet's width.
      expect(laidOut(drawingSvg(run, ROWS), width - 0.031).of(">.path", "left")).toBeCloseTo(ends[0], 1);
    }
  });
});

describe("the canvas", () => {
  const run = madeRun([3, 4, 5, 3, 4, 5], { labels: ["1", "2", ""], wrote: (register, i) => register === 19 && i % 3 === 0 });

  it("draws nothing without a run, and without a step", () => {
    const empty = { texts: [], dots: [], lines: [], bars: [], shapes: [] };
    expect(draw(null)).toMatchObject(empty);
    expect(draw(madeRun([]))).toMatchObject(empty);
    expect(drawingSvg(madeRun([]), ROWS) + timelineSvg(madeRun([])) + smallSvg({ count: 0, path: [] })).toBe("");
  });

  it("is as sharp as the screen, and has nothing left of what it drew before", () => {
    const sheet = { width: 800, height: 200, top: 0 };
    const twice = seenOn((canvas) => [6, 2].forEach((done) => paintDrawing(canvas, run, sheet, { done })));
    expect(twice).toEqual(draw(run, { done: 2 }, sheet));
    expect(twice.size).toEqual([1_600, 400, 2]);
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
    expect(seen.texts.map(({ text, colour, halo }) => `${text} ${colour} on ${halo}`)).toEqual(["2 hi-ink on hi 4", "1 pen on bar 4", "1 pen on "]);
    expect(seen.lines.filter(({ alpha }) => alpha < 0.3)).toHaveLength(2);
  });

  it("has the words of the step that is shown in the ring, and not those of the one before", () => {
    const four = madeRun([3, 4, 5, 6], { labels: ["a", "b", "c", "d"] });
    expect([1, 2, 3, 4].map((done) => draw(four, { done }).texts.at(-1))).toMatchObject(["a", "b", "c", "d"].map((text) => ({ text, halo: "" })));
  });

  it("says where the newest value is cut", () => {
    const long = madeRun([3, 4], { labels: ["1", "-9223372036854775808"] });
    expect([222, 136].map((width) => draw(long, {}, { width }).texts.at(-1)!.text)).toEqual(["-9223372036854775808", "-922337203685…"]);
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
    const under = [seen.dots[1], seen.dots[4]].map(({ x, y }) => [x + 6, y + 9, x + 7 + 4.03, y + 7, x + 7 + 10.06, y + 9]);
    expect(seen.lines.filter(({ alpha }) => alpha === 1).map(({ at }) => at)).toEqual(under.map((at) => at.map((value) => expect.closeTo(value, 5))));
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
    expect(seen.bars).toMatchObject([{ y: 0, height: 200 }]);
    // A drawing beside rows of another height.
    expect(draw(run, {}, { row: 24 }).dots.at(-1)!.y).toBe(2.5 * 24);
  });

  it("leaves the sheet with the line to a step far out of sight, past another file's", () => {
    const rows = [...Array(100).fill(4), ...Array(600).fill(0), ...Array(1_800).fill(5)];
    const seen = draw(madeRun(rows), { done: 50 }, { width: 330 });
    expect(seen.lines.filter(({ alpha }) => Math.abs(alpha - 0.3 * 0.42) < 1e-9).map(({ at }) => [at[0], at[6]])).toEqual([[18 + 99 * 3, 18 + 700 * 3]]);
  });

  it("has the timeline dark up to the marker, and light after it", () => {
    const seen = seenOn((canvas) => paintTimeline(canvas, RUNS["a run that fits"], 800, { done: 40 }));
    const here = seen.bars.at(-1)!.x + 2;
    expect(new Set(seen.lines.map(({ alpha, clip }) => `${alpha} ${clip}`))).toEqual(new Set([`1 0,${here}`, `0.38 ${here},800`]));
  });

  it("has the system's colours where they are forced, and the HTML has the same", () => {
    const coloursOf = (isForced: boolean) => {
      const timeline = seenOn((canvas) => paintTimeline(canvas, RUNS["the middle of a longer run"], 800, { done: 700_000 }), { isForced });
      const pictures = [draw(RUNS["a fault"], {}, {}, isForced), draw(RUNS["a few steps"], {}, {}, isForced), timeline];
      return pictures.flatMap(({ texts, dots, lines, bars, shapes }) => [
        ...[...texts, ...dots, ...lines, ...bars, ...shapes].map(({ colour }) => colour),
        ...[...texts.map(({ halo }) => halo.split(" ")[0]), ...shapes.map(({ fill }) => fill)].filter(Boolean),
      ]);
    };
    const named = coloursOf(false);
    expect(new Set(named)).toEqual(new Set(["pen", "pencil", "ink", "print", "paper", "bar", "hi"]));
    expect(coloursOf(true)).toEqual(named.map((name) => FORCED[`--${name}`]));
    expect(FORCED).toMatchObject({ "forced-color-adjust": "none", "--pen": "CanvasText", "--paper": "Canvas", "--hi": "Highlight" });
    // The next line's band is an outline there, so its value's halo is the sheet's.
    expect(draw(run, { done: 4 }, {}, true).texts[0]).toMatchObject({ colour: "CanvasText", halo: "Canvas 4" });
  });
});

describe("the picture in the HTML", () => {
  it("has what a student wrote as text, not as markup", () => {
    const html = drawingSvg(madeRun([1, 2], { labels: ['"<b>&"', "a<i>"] }), 2);
    expect(html).toContain('>"&lt;b&gt;&amp;"</text>');
    expect(html).toContain(">a&lt;i&gt;</text>");
    expect(html).not.toMatch(/<[bi]>/);
  });

  it("has a value in its full size where there is only a hair of room for it", () => {
    const { of } = laidOut(drawingSvg(madeRun([3, 3], { labels: ["7", ""] }), ROWS), 60 + 16 * (9 + 8.06 + 0.004));
    expect(of(" .values text", "font-size", "--i:0;--cells:1;--gap:1")).toBe(13);
  });

  it("has a ring that goes the long way round, and does not quite close", () => {
    const [x0, y0, across, down, turn, isLong, isOnward, x1, y1] = ringRound(40).match(/-?[\d.]+/g)!.map(Number);
    expect([across, down, turn, isLong, isOnward]).toEqual([27, 10.8, -1.7, 1, 1]);
    expect(Math.hypot(x1 - x0, y1 - y0)).toBeLessThan(8);
    expect(Math.min(x0, x1)).toBeGreaterThan(35);
  });

  it("leaves out the steps and the values no width of a page has room for", () => {
    const html = drawingSvg(RUNS["2,500 steps"], ROWS);
    expect(html.match(/M\d+ \d+h0/g)!.length).toBeLessThan(900);
    expect(html.match(/<\w+/g)!.length).toBeLessThan(350);
  });
});

describe("a run the size of a stamp", () => {
  it("keeps the code round the path, without its comments, and a line of 200 characters inside its part", () => {
    const source = ["", "a:  // one", `\tmov x0, 1 // two`, "", "x".repeat(200), "b", "c", "d"].join("\n");
    const drawing = smallDrawing([3, 5], source);
    expect(drawing).toEqual({ count: 2, path: [[0, 3], [1, 5]], code: [[2, 0, 2], [3, 8, 9], [5, 0, 200], [6, 0, 1]] });
    const code = /stroke="var\(--ink\)"[^>]*/.exec(smallSvg(drawing))![0];
    const lines = [...code.matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)/g)].map((match) => match.slice(1).map(Number));
    expect(Math.max(...lines.map(([x, , wide]) => x + wide))).toBeLessThanOrEqual(54);
    // Six rows of 9px, so the code's lines and the path go down with the program's.
    expect(lines.map(([, y]) => y)).toEqual([13.5, 22.5, 40.5, 49.5]);
    expect(linesOf(/stroke-linejoin="round" d="([^"]*)"/.exec(smallSvg(drawing))![1])).toEqual([[62, 22.5, 144, 40.5]]);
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

  it("has dots while they are few enough to tell apart", () => {
    const dots = (count: number) => smallSvg(smallDrawing(wandering(count))).match(/h0/g)?.length ?? 0;
    expect([dots(59), dots(60)]).toEqual([59, 0]);
  });

  it("has nothing but numbers in it, whatever was stored", () => {
    const stored = JSON.parse('{"count":"\\"><img>","path":[["\\"><img>",1],[1,"\\"><img>"]]}');
    expect(smallSvg(stored)).not.toContain("img");
  });
});
