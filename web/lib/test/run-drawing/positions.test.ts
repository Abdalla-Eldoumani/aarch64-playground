import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  CELL,
  doneAt,
  drawPath,
  isBarred,
  marksOf,
  middleOf,
  newest,
  newestFits,
  newestMoves,
  outlineOf,
  penAt,
  placeOf,
  roomBeside,
  thinned,
  timelineOf,
  VALUE_LEFT,
  VALUE_SIZE,
  widthOf,
} from "@/lib/run-drawing/positions";
import { madeRun } from "@/lib/test/run-drawing/helpers/made-run";

const repeated = (count: number, rows: number[] = [1]) => Array.from({ length: count }, (_, i) => rows[i % rows.length]);

describe("where a step is across the sheet", () => {
  it("spreads a run over the sheet, from 18px in to 42px before the end", () => {
    const { left, width } = placeOf(madeRun(repeated(87)), 800, 86);
    expect(left).toBe(18);
    expect(left + 86 * width).toBeCloseTo(800 - 42);
  });

  it("keeps a short run's steps 34px apart at most, and one step at the left", () => {
    expect(placeOf(madeRun(repeated(5)), 2_000, 4)).toEqual({ left: 18, width: 34 });
    expect(placeOf(madeRun([1]), 800, 0).left).toBe(18);
    expect(placeOf(madeRun([]), 800, -1).left).toBe(18);
  });

  it("scrolls a run that is too long, and holds the newest step at 74 percent of the way", () => {
    const run = madeRun(repeated(2_500));
    expect(placeOf(run, 800, 10)).toEqual({ left: 18, width: 3 });
    const middle = placeOf(run, 800, 1_200);
    expect(middle.left + 1_200 * middle.width).toBeCloseTo(0.74 * 800);
    const end = placeOf(run, 800, 2_499);
    expect(end.left + 2_499 * end.width).toBe(800 - 42);
  });

  it("knows how many steps are done at a place, and stays inside the recording", () => {
    const run = madeRun(repeated(2_500), { first: 698_750, total: 1_700_000 });
    const place = placeOf(run, 800, 1_200);
    expect(doneAt(run, place, 0.74 * 800)).toBe(698_750 + 1_201);
    expect(newest(run, 698_750 + 1_201)).toBe(1_200);
    expect(doneAt(run, place, -1e6)).toBe(698_750);
    expect(doneAt(run, place, 1e6)).toBe(701_250);
    expect(newest(run, 0)).toBe(-1);
    expect(newest(run, 1_700_000)).toBe(2_499);
  });
});

describe("the path", () => {
  const drawn = (rows: number[], jumps: boolean, to = rows.length - 1) => {
    const lines: string[] = [];
    let from = "";
    const pen = {
      moveTo: (x: number, y: number) => void (from = `${x},${y}`),
      lineTo: (x: number, y: number) => void lines.push(`${from} to ${x},${y}`),
      bezierCurveTo: (...at: number[]) => void lines.push(`${from} bends to ${at[4]},${at[5]}`),
    };
    drawPath(pen, madeRun(rows), { left: 0, width: 10 }, 0, to, jumps);
    return lines;
  };

  it("falls straight to the same row and the next two, and bends on every other way", () => {
    const rows = [5, 5, 6, 8, 11, 2];
    expect(drawn(rows, false)).toEqual(["0,90 to 10,90", "10,90 to 20,110", "20,110 to 30,150"]);
    expect(drawn(rows, true)).toEqual(["30,150 bends to 40,210", "40,210 bends to 50,30"]);
  });

  it("keeps a bend level for 15 percent of its way at both ends", () => {
    let bend: number[] = [];
    drawPath({ moveTo: () => {}, lineTo: () => {}, bezierCurveTo: (...at) => void (bend = at) }, madeRun([1, 9]), { left: 0, width: 20 }, 0, 1, true);
    expect(bend).toEqual([17, 10, 3, 170, 20, 170]);
  });

  it("goes past the steps in another file with one light curve", () => {
    expect(drawn([4, 0, 0, 5], true)).toEqual(["0,70 bends to 30,90"]);
    expect(drawn([4, 0, 0, 5], false)).toEqual([]);
    expect(drawn([0, 0, 5], true)).toEqual([]);
  });

  it("has nothing for no steps and for one", () => {
    expect(drawn([], false, -1)).toEqual([]);
    expect(drawn([3], false)).toEqual([]);
  });

  it("starts from the last step with a row when it is drawn from the middle", () => {
    const seen: number[] = [];
    drawPath({ moveTo: (x) => void seen.push(x), lineTo: () => {}, bezierCurveTo: () => {} }, madeRun([4, 0, 0, 5]), { left: 0, width: 10 }, 2, 3, true);
    expect(seen).toEqual([0]);
  });
});

describe("the values", () => {
  it("are left out when the next dot in their row stands in the way", () => {
    const mark = marksOf(madeRun([1, 2, 1, 2]), 0, 3)[3];
    expect(mark).toEqual({ i: 0, row: 1, next: 2 });
    // The next dot is 40px on, so the value has 31px.
    expect(roomBeside(800, { left: 18, width: 20 }, mark, 30)).toBeGreaterThan(0);
    expect(roomBeside(800, { left: 18, width: 20 }, mark, 31)).toBeLessThanOrEqual(0);
  });

  it("are left out when either edge of the sheet would cut them", () => {
    const last = { i: 0, row: 1, next: null };
    expect(roomBeside(800, { left: 700, width: 20 }, last, 91)).toBeGreaterThan(0);
    expect(roomBeside(800, { left: 700, width: 20 }, last, 92)).toBeLessThanOrEqual(0);
    expect(roomBeside(800, { left: -VALUE_LEFT, width: 20 }, last, 5)).toBeLessThanOrEqual(0);
  });

  it("are left out under the ring of a newest value that went to the left", () => {
    const mark = { i: 0, row: 1, next: null };
    const place = { left: 18, width: 20 };
    expect(roomBeside(800, place, mark, 60, { at: 5, moved: 0 })).toBeGreaterThan(0);
    expect(roomBeside(800, place, mark, 60, { at: 5, moved: 40 })).toBeLessThanOrEqual(0);
  });

  it("have the newest first, which goes to its dot's other side at the edge and never out of the sheet", () => {
    expect(marksOf(madeRun([1, 2, 1]), 0, 2)[0]).toEqual({ i: 2, row: 1, next: null });
    const wide = widthOf("a".repeat(24));
    expect(newestMoves(800, 300, wide)).toBe(0);
    const moved = newestMoves(800, 758, wide);
    expect(758 + 9 - moved + wide).toBeCloseTo(758 - 9);
    expect(20 + 9 - newestMoves(200, 20, wide)).toBeGreaterThanOrEqual(8);
  });

  it("end in three dots where the newest does not fit between the edges", () => {
    const [value, sheet] = ["4611686018427387904", 136];
    expect(newestFits(widthOf(value) + 17, value)).toBe(value);
    const cut = newestFits(sheet, value);
    expect(cut).toBe("4611686018427…");
    for (const x of [18, 100]) {
      const left = x + 9 - newestMoves(sheet, x, widthOf(cut));
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + widthOf(cut)).toBeLessThanOrEqual(sheet - 8);
    }
  });

  it("are as wide as the pen's face, which has one width for all of its characters", () => {
    // The tables of a woff2 file: name, length, and whether it is stored in another form.
    const file = fs.readFileSync(path.join(process.cwd(), "app/fonts/pen-latin-400.woff2"));
    let at = 48;
    const number = () => {
      let value = 0;
      for (;;) {
        const byte = file[at++];
        value = value * 128 + (byte & 127);
        if (byte < 128) return value;
      }
    };
    const tables = Array.from({ length: file.readUInt16BE(12) }, () => {
      const flags = file[at++];
      const isNamed = (flags & 63) === 63;
      if (isNamed) at += 4;
      const isMoved = (flags & 63) === 10 || (flags & 63) === 11 ? flags >> 6 !== 3 : flags >> 6 !== 0;
      const length = number();
      return { known: isNamed ? -1 : flags & 63, length: isMoved ? number() : length };
    });
    const data = zlib.brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20)));
    const table = (known: number) => {
      const place = tables.findIndex((entry) => entry.known === known);
      return data.subarray(tables.slice(0, place).reduce((sum, { length }) => sum + length, 0));
    };
    const [head, hhea, hmtx] = [table(1), table(2), table(3)];
    const widths = Array.from({ length: hhea.readUInt16BE(34) }, (_, glyph) => hmtx.readUInt16BE(glyph * 4));
    expect(new Set(widths.map((width) => width / head.readUInt16BE(18)))).toEqual(new Set([CELL / VALUE_SIZE]));
  });
});

describe("the timeline", () => {
  it("has a step where the drawing has it, while the run fits", () => {
    const run = madeRun(repeated(87));
    const { x, part } = timelineOf(run, 800);
    const { left, width } = placeOf(run, 800, 86);
    expect(part).toBeNull();
    for (const i of [0, 40, 86]) expect(x(i)).toBeCloseTo(left + i * width);
  });

  it("has the whole of a run that scrolls, and turns a place into steps done", () => {
    const { x, doneAt: done } = timelineOf(madeRun(repeated(2_500)), 800);
    expect([x(0), x(2_499)]).toEqual([8, 792]);
    for (const step of [0, 7, 1_250, 2_499]) expect(done(x(step))).toBe(step + 1);
    expect([done(-50), done(900)]).toEqual([0, 2_500]);
  });

  it("shows where the recorded part sits in a run of a million steps, wide enough to see", () => {
    const { x, part, doneAt: done } = timelineOf(madeRun(repeated(2_500), { first: 698_750, total: 1_700_000 }), 800);
    expect(part![1] - part![0]).toBe(10);
    expect((part![0] + part![1]) / 2).toBeCloseTo(8 + (700_000 / 1_700_000) * 784, 0);
    expect([x(698_750), x(701_249)]).toEqual(part);
    expect(done(x(300_000))).toBe(300_001);
    expect(done(792)).toBe(1_700_000);
  });

  it("keeps the recorded part inside at either end", () => {
    const at = (first: number) => timelineOf(madeRun(repeated(2_500), { first, total: 100_014 }), 300).part!;
    expect(at(0)[0]).toBe(8);
    expect(at(97_514)[1]).toBeCloseTo(292);
  });

  it("is one point for a run of one step", () => {
    const { x, doneAt: done } = timelineOf(madeRun([1]), 800);
    expect(x(0)).toBe(18);
    expect([done(0), done(18), done(700)]).toEqual([0, 1, 1]);
  });
});

describe("a run in small", () => {
  it("keeps every step while they are few, less those with no row", () => {
    expect(thinned([4, 0, 5, 9], 160)).toEqual([0, 2, 3]);
    expect(thinned([], 160)).toEqual([]);
  });

  it("keeps the furthest up and the furthest down of each stretch of a long one, in order", () => {
    const rows = repeated(2_500, [10, 11, 12, 13, 14]);
    rows[1_234] = 1;
    rows[1_800] = 90;
    const steps = thinned(rows, 160);
    expect(steps.length).toBe(160);
    expect(steps).toEqual([...steps].sort((a, b) => a - b));
    expect(steps).toContain(1_234);
    expect(steps).toContain(1_800);
  });

  it("is 6 to 18px down the timeline, and level for a run on one line", () => {
    expect(outlineOf([3, 9, 6])).toEqual([[0, 6], [1, 18], [2, 12]]);
    expect(outlineOf([7, 7])).toEqual([[0, 6], [1, 6]]);
    expect(outlineOf([])).toEqual([]);
  });
});

describe("the pen that draws the rest", () => {
  it("takes 220ms and 14 more a step, 1.5 seconds at most", () => {
    expect(penAt(0, 40, 0, false)).toBe(1);
    expect(penAt(0, 40, 390, false)).toBe(20);
    expect(penAt(0, 40, 780, false)).toBe(40);
    expect(penAt(0, 2_500, 750, false)).toBe(1_250);
    expect(penAt(100, 2_500, 1_500, false)).toBe(2_500);
  });

  it("is there at once with no motion, and for a step or none", () => {
    expect(penAt(0, 2_500, 0, true)).toBe(2_500);
    expect(penAt(4, 5, 0, false)).toBe(5);
    expect(penAt(5, 5, 0, false)).toBe(5);
  });
});

it("shades three rows and leaves three, from the first", () => {
  expect([1, 2, 3, 4, 5, 6, 7].map(isBarred)).toEqual([true, true, true, false, false, false, true]);
  expect(middleOf(1)).toBe(10);
});
