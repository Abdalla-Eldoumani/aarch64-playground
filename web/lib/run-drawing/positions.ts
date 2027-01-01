/**
 * Where everything in the drawing of a run goes: a step has one place across,
 * and a line of the program one row down. Pure, in pixels, with no browser: the
 * canvas on the page (canvas.ts) and the picture in the server's HTML (svg.ts)
 * take every place and every rule from here, so the same run is the same
 * picture in both.
 *
 * A step is known by `i`, its place in the recording from 0, as in the words.
 * The page counts the steps that are done, so with 41 done the newest is 40
 * (`newest`), and with none it is -1.
 */

export interface DrawnRun {
  /** How many steps are recorded, the number of the first one, and how long the
   *  whole run is, or how far it was looked at. */
  count: number;
  first: number;
  total: number;
  /** The row of the sheet each step is on, from 1; 0 where it has none, as a
   *  step in another file. */
  rows: number[];
  /** The recording in small, for the timeline. */
  outline: Array<[i: number, y: number]>;
  /** The steps that printed something. */
  prints: number[];
  /** Its last step is a mistake that stopped it. */
  isStopped: boolean;
  /** What is written beside a step's dot; "" is a small dot and nothing. */
  label: (i: number) => string;
  wrote: (register: number, i: number) => boolean;
}

/** The height of a row, unless the editor beside the drawing has another. */
export const ROW = 20;
/** The first step's distance from the left, and the last one's from the right
 *  with the room its value has. */
const EDGE = 18;
const TAIL = 24;
const NARROWEST = 3;
const WIDEST = 34;
/** A run fits, and is not scrolled, while its steps at their narrowest leave so
 *  much of the sheet: an edge at both ends, less a hair. At some zooms 100cqw,
 *  which svg.ts goes by, is up to 0.031px under the sheet's width, and a run just
 *  as long as the sheet has to fit in both. The last values may have no room there. */
export const LEFT_OVER = 2 * EDGE - 0.05;
/** A run of a few steps is not spread over the whole sheet. */
const FEWEST = 16;
/** Where the newest step stands, of the width, in a drawing that scrolls. */
const HERE = 0.74;
/** How far a jump's curve leaves its two ends level, of its width. */
const BEND = 0.15;

/** One character of a value. The pen's face is 0.62em wide in every character it
 *  has (positions.test.ts reads the file); the few it lacks, such as the
 *  rounding sign, come near it from any system's own face. */
export const VALUE_SIZE = 13;
export const CELL = 0.62 * VALUE_SIZE;
/** From a dot to its value, and from the middle of the row down to the letters' foot. */
export const VALUE_LEFT = 7;
export const VALUE_FOOT = 4.7;
export const BIG_DOT = 2.3;
export const SMALL_DOT = 1.5;
/** The newest value stands further off, for the ring round it. */
export const NEWEST_LEFT = 9;
const RING_LEFT = 7;

const clamp = (value: number, least: number, most: number) => Math.max(least, Math.min(most, value));
export const round = (value: number) => Math.round(value * 100) / 100;

export const middleOf = (row: number, height = ROW) => (row - 0.5) * height;
/** Three rows on and three off, as the ruling is: true on the shaded ones. */
export const isBarred = (row: number) => Math.floor((row - 1) / 3) % 2 === 0;
export const widthOf = (text: string) => [...text].length * CELL;

export const newest = ({ first, count }: DrawnRun, done: number) => clamp(done - first, 0, count) - 1;

/** Step `i` is at `left + i * width`. */
export interface Place {
  left: number;
  width: number;
}

const roomIn = (sheet: number) => sheet - 2 * EDGE - TAIL;
const fits = (count: number, sheet: number) => (count - 1) * NARROWEST <= sheet - LEFT_OVER;

/** Where the steps go on a sheet this wide while `at` is the newest: over all of
 *  it, and in a run too long for that, scrolled. */
export function placeOf({ count }: DrawnRun, sheet: number, at: number): Place {
  const room = roomIn(sheet);
  const width = clamp(room / Math.max(count - 1, FEWEST), NARROWEST, WIDEST);
  if (fits(count, sheet)) return { left: EDGE, width };
  return { left: EDGE - clamp(EDGE + Math.max(at, 0) * width - HERE * sheet, 0, (count - 1) * width - room), width };
}

/** The first step to draw: its value reaches into the sheet, or the line out of it does. */
export const firstInSight = ({ left, width }: Place) => Math.max(0, Math.floor((-left - VALUE_LEFT) / width) - 1);

/** How many steps are done at a place across the sheet. */
export function doneAt({ first, count }: DrawnRun, { left, width }: Place, x: number): number {
  return first + clamp(Math.round((x - left) / width) + 1, 0, count);
}

/** What draws a line: a canvas does, and so does the writer of an SVG's path. */
export type Pen = Pick<CanvasPath, "moveTo" | "lineTo" | "bezierCurveTo">;

/**
 * Draws the lines into the steps after `from`, up to `to`. One pass draws those
 * to the same row or the next two, straight, and one the jumps, which are drawn
 * lighter: up, further down, or past steps that have no row here.
 */
export function drawPath(pen: Pen, { rows }: DrawnRun, place: Place, from: number, to: number, jumps: boolean, row = ROW) {
  let last = from;
  while (last > 0 && !rows[last]) last--;
  for (let i = from + 1; i <= to; i++) {
    if (!rows[i]) continue;
    const fall = rows[i] - rows[last];
    const isJump = fall < 0 || fall > 2 || i - last > 1;
    if (rows[last] && isJump === jumps) {
      const [x0, y0] = [place.left + last * place.width, middleOf(rows[last], row)];
      const [x, y] = [place.left + i * place.width, middleOf(rows[i], row)];
      const bend = (x - x0) * BEND;
      pen.moveTo(x0, y0);
      if (isJump) pen.bezierCurveTo(x - bend, y0, x0 + bend, y, x, y);
      else pen.lineTo(x, y);
    }
    last = i;
  }
}

export interface Mark {
  i: number;
  row: number;
  /** The next dot in its row, null for the last one there. */
  next: number | null;
}

/** The dots of the steps from `from` to the newest, which comes first. */
export function marksOf({ rows }: DrawnRun, from: number, at: number): Mark[] {
  const nextIn = new Map<number, number>();
  const marks: Mark[] = [];
  for (let i = at; i >= from; i--) {
    const row = rows[i];
    if (!row) continue;
    marks.push({ i, row, next: nextIn.get(row) ?? null });
    nextIn.set(row, i);
  }
  return marks;
}

/**
 * The room a value has to spare. One without any is left out, since half a
 * number is another number: it touches neither the next dot in its row, nor an
 * edge, nor the ring round the newest value when that `moved` onto its row.
 */
export function roomBeside(sheet: number, { left, width }: Place, { i, next }: Mark, wide: number, ring?: { at: number; moved: number }): number {
  const x = left + i * width;
  const room = Math.min(
    next === null ? Infinity : (next - i) * width - 9,
    ring ? (ring.at - i) * width - VALUE_LEFT - ring.moved : Infinity,
    sheet - x - 8,
  );
  return Math.min(x + VALUE_LEFT, room - wide);
}

/** As much of the newest value as fits between the edges. Digits cut off at one,
 *  with nothing to say so, would be another number. */
export function newestFits(sheet: number, text: string): string {
  const cells = Math.floor((sheet - 16) / CELL);
  const letters = [...text];
  return letters.length > cells ? `${letters.slice(0, cells - 1).join("")}…` : text;
}

/** The newest value is always written: how far to the left it goes when it
 *  would run over the edge, which is to the other side of its dot. */
export function newestMoves(sheet: number, x: number, wide: number): number {
  return x + NEWEST_LEFT + wide > sheet - 8 ? Math.min(wide + 2 * NEWEST_LEFT, x + 1) : 0;
}

/** A ring drawn by hand, so not quite closed, round a value that starts at 0 in
 *  a row whose middle is 0. */
export function ringRound(wide: number, row = ROW): string {
  const [across, down] = [wide / 2 + RING_LEFT, 0.54 * row];
  const at = (angle: number) => {
    const [x, y] = [across * Math.cos(angle), down * Math.sin(angle)];
    return `${round(wide / 2 + x + 0.03 * y)} ${round(0.5 + y - 0.03 * x)}`;
  };
  return `M${at(-0.5)}A${round(across)} ${round(down)}-1.7 1 1 ${at(5.55)}`;
}

/** The mark of a mistake, round 0. */
export const CROSS = "M-5-5L5 5M5-5L-5 5";

/* The timeline: the whole run in small, in one strip. */

export const TIMELINE_HEIGHT = 24;
/** The ends of a timeline that has a scale of its own. */
const TRACK_EDGE = 8;
/** What is recorded of a much longer run is still a thing to see. */
const NARROWEST_PART = 10;
/** As many points as show on a wide screen. */
const OUTLINE_POINTS = 600;

export interface Timeline {
  /** Where a step of the whole run is, counted from 0. */
  x: (step: number) => number;
  /** How many steps are done at a place across it. */
  doneAt: (x: number) => number;
  /** The two ends of what is recorded of a longer run. */
  part: [from: number, to: number] | null;
}

/** While the whole run fits on the sheet, a step is where the drawing has it. */
export function timelineOf(run: DrawnRun, sheet: number): Timeline {
  const { first, count, total } = run;
  const last = Math.max(total - 1, 1);
  const ends = [TRACK_EDGE, sheet - TRACK_EDGE];
  if (count < total) {
    const at = (step: number) => TRACK_EDGE + (step / last) * (ends[1] - ends[0]);
    const wide = Math.max(NARROWEST_PART, at(count - 1) - TRACK_EDGE);
    const from = clamp((at(first) + at(first + count - 1) - wide) / 2, ends[0], ends[1] - wide);
    return scale([0, first, first + count - 1, last], [ends[0], from, from + wide, ends[1]], total, [from, from + wide]);
  }
  const { left, width } = placeOf(run, sheet, 0);
  return scale([0, last], fits(count, sheet) ? [left, left + last * width] : ends, total, null);
}

function scale(steps: number[], places: number[], total: number, part: Timeline["part"]): Timeline {
  const read = (from: number[], to: number[], value: number) => {
    let k = 1;
    while (k < from.length - 1 && value > from[k]) k++;
    const span = from[k] - from[k - 1];
    return to[k - 1] + (span ? (value - from[k - 1]) / span : 0) * (to[k] - to[k - 1]);
  };
  return {
    x: (step) => read(steps, places, step),
    doneAt: (x) => clamp(Math.round(read(places, steps, x)) + 1, 0, total),
    part,
  };
}

/** The path of the timeline, from each step's line in the whole program. */
export function outlineOf(lines: ArrayLike<number>): DrawnRun["outline"] {
  const steps = thinned(lines, OUTLINE_POINTS);
  const top = steps.reduce((least, i) => Math.min(least, lines[i]), Infinity);
  const foot = steps.reduce((most, i) => Math.max(most, lines[i]), 0);
  return steps.map((i) => [i, round(6 + ((lines[i] - top) / Math.max(1, foot - top)) * (TIMELINE_HEIGHT - 12))]);
}

/**
 * At most `most` steps that keep a run's shape: of each stretch the one furthest
 * up and the one furthest down, in their order. Those without a row are left out.
 */
export function thinned(rows: ArrayLike<number>, most: number): number[] {
  const steps = Array.from({ length: rows.length }, (_, i) => i).filter((i) => rows[i] > 0);
  if (steps.length <= most) return steps;
  const stretches = Math.floor(most / 2);
  const cut = (k: number) => Math.floor((k * steps.length) / stretches);
  return Array.from({ length: stretches }, (_, k) => {
    const stretch = steps.slice(cut(k), cut(k + 1));
    const top = stretch.reduce((best, i) => (rows[i] < rows[best] ? i : best));
    const foot = stretch.reduce((best, i) => (rows[i] >= rows[best] ? i : best));
    return top < foot ? [top, foot] : [foot, top];
  }).flat();
}

/* The pen that draws the rest of the path when Run is pressed. */

const PEN_MS = 220;
const PEN_MS_A_STEP = 14;
const PEN_MOST_MS = 1_500;

/** How many steps are done, some milliseconds after the pen left `from` for
 *  `to`: all of them at once for a visitor who asked for no motion. */
export function penAt(from: number, to: number, ms: number, isStill: boolean): number {
  const steps = to - from;
  if (isStill || steps < 2) return to;
  const share = Math.min(1, ms / Math.min(PEN_MOST_MS, PEN_MS + PEN_MS_A_STEP * steps));
  return from + Math.max(1, Math.round(steps * share));
}
