/**
 * The drawing and the timeline on a canvas, for a page that steps through a
 * run. Each call draws all that is in sight again; the rest costs nothing. The
 * canvases are hidden from assistive technology: the words of the step say what
 * they show.
 */

import {
  BIG_DOT,
  CROSS,
  drawPath,
  firstInSight,
  isBarred,
  marksOf,
  middleOf,
  newest,
  NEWEST_LEFT,
  newestFits,
  newestMoves,
  placeOf,
  ringRound,
  roomBeside,
  ROW,
  SMALL_DOT,
  TIMELINE_HEIGHT,
  timelineOf,
  VALUE_FOOT,
  VALUE_LEFT,
  VALUE_SIZE,
  widthOf,
  type DrawnRun,
} from "@/lib/run-drawing/positions";

export interface Sheet {
  width: number;
  height: number;
  /** How far the program is scrolled down. */
  top: number;
  /** The height of its rows, when the editor beside it has another. */
  row?: number;
}

export interface Shown {
  /** How many of the run's steps are done. */
  done: number;
  /** The register pointed at: x0 to x30 by number, sp as 31, v0 on from 32. */
  register?: number | null;
  /** The pen is on its way, so no value is the newest yet. */
  isMoving?: boolean;
}

/** How strong a fall is, a jump, all of the path to come, and what is not pointed at. */
const FALLS = 0.78;
const JUMPS = 0.42;
const AHEAD = 0.3;
const BACK = 0.22;

/** The paper's colours as they are now, so that a new theme's are there at the
 *  next call. Under forced colours all that is written has one. */
function coloursOf(canvas: HTMLCanvasElement) {
  const style = getComputedStyle(canvas);
  const isForced = matchMedia("(forced-colors: active)").matches;
  const token = (name: string, forced: string) => (isForced ? forced : style.getPropertyValue(`--${name}`).trim());
  return {
    pen: token("pen", "CanvasText"),
    pencil: token("pencil", "CanvasText"),
    ink: token("ink", "CanvasText"),
    print: token("print", "CanvasText"),
    paper: token("paper", "Canvas"),
    bar: token("bar", "Canvas"),
    marker: token("hi", "Highlight"),
    /** The next line, whose band is only an outline there. */
    band: token("hi", "Canvas"),
    onBand: token("hi-ink", "CanvasText"),
    font: `${VALUE_SIZE}px ${style.getPropertyValue("--font-pen").trim() || "monospace"}, ui-monospace, Consolas, monospace`,
  };
}

/** The canvas empty, at the screen's own resolution and measured in the page's pixels. */
function cleared(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const scale = window.devicePixelRatio || 1;
  const size = [Math.round(width * scale), Math.round(height * scale)];
  if (canvas.width !== size[0]) canvas.width = size[0];
  if (canvas.height !== size[1]) canvas.height = size[1];
  const pen = canvas.getContext("2d");
  pen?.setTransform(scale, 0, 0, scale, 0, 0);
  pen?.clearRect(0, 0, width, height);
  return pen;
}

/** Without a run the canvas is left empty. */
export function paintDrawing(canvas: HTMLCanvasElement, run: DrawnRun | null, sheet: Sheet, { done, register = null, isMoving = false }: Shown): void {
  const { width, height, top, row = ROW } = sheet;
  const pen = cleared(canvas, width, height);
  if (!pen || !run?.count) return;
  const colours = coloursOf(canvas);
  const at = newest(run, done);
  const place = placeOf(run, width, at);
  const x = (i: number) => place.left + i * place.width;
  const from = firstInSight(place);
  let to = Math.min(run.count - 1, Math.ceil((width - place.left) / place.width) + 1);
  while (to < run.count - 1 && !run.rows[to]) to++;

  pen.save();
  pen.translate(0, -top);
  pen.lineCap = "round";
  pen.lineWidth = 1.5;
  pen.strokeStyle = colours.pen;
  const path = (start: number, end: number, strength: number) => {
    for (const jumps of [true, false]) {
      pen.globalAlpha = strength * (jumps ? JUMPS : FALLS);
      pen.beginPath();
      drawPath(pen, run, place, start, end, jumps, row);
      pen.stroke();
    }
  };
  path(Math.max(at, from), to, AHEAD);
  path(from, at, 1);

  const nextRow = run.rows[at + 1];
  const newestRow = run.rows[at];
  const newestText = newestRow && !isMoving ? newestFits(width, run.label(at)) : "";
  const moved = newestText ? newestMoves(width, x(at), widthOf(newestText)) : 0;
  pen.font = colours.font;
  for (const mark of marksOf(run, from, at)) {
    const middle = middleOf(mark.row, row);
    if (middle < top - row || middle > top + height + row) continue;
    const text = run.label(mark.i);
    const isPointedAt = register !== null && run.wrote(register, mark.i);
    const isNext = mark.row === nextRow;
    pen.globalAlpha = register === null || isPointedAt ? 1 : BACK;
    pen.fillStyle = isNext ? colours.onBand : colours.pen;
    pen.beginPath();
    pen.arc(x(mark.i), middle, text ? BIG_DOT : SMALL_DOT, 0, 2 * Math.PI);
    pen.fill();
    if (!text || (newestText && mark.i === at)) continue;
    const wide = widthOf(text);
    if (roomBeside(width, place, mark, wide, newestText && mark.row === newestRow ? { at, moved } : undefined) <= 0) continue;
    const left = x(mark.i) + VALUE_LEFT;
    pen.lineWidth = 4;
    pen.strokeStyle = isNext ? colours.band : isBarred(mark.row) ? colours.bar : colours.paper;
    pen.strokeText(text, left, middle + VALUE_FOOT);
    pen.fillText(text, left, middle + VALUE_FOOT);
    if (!isPointedAt) continue;
    pen.lineWidth = 1.7;
    pen.strokeStyle = pen.fillStyle;
    pen.beginPath();
    pen.moveTo(left - 1, middle + 9);
    pen.quadraticCurveTo(left + wide / 2, middle + 7, left + wide + 2, middle + 9);
    pen.stroke();
  }

  if (at >= 0) {
    pen.globalAlpha = 0.28;
    pen.fillStyle = colours.ink;
    pen.fillRect(x(at) - 0.5, top, 1, height);
  }
  pen.globalAlpha = 1;
  if (newestRow) pen.translate(x(at), middleOf(newestRow, row));
  if (newestText) {
    const ring = new Path2D(ringRound(widthOf(newestText), row));
    pen.translate(NEWEST_LEFT - moved, 0);
    pen.fillStyle = isBarred(newestRow) ? colours.bar : colours.paper;
    pen.fill(ring);
    pen.lineWidth = 1.7;
    pen.strokeStyle = colours.pen;
    pen.stroke(ring);
    pen.fillStyle = colours.pen;
    pen.fillText(newestText, 0, VALUE_FOOT);
  } else if (run.isStopped && newestRow && at === run.count - 1) {
    pen.lineWidth = 2;
    pen.strokeStyle = colours.pencil;
    pen.stroke(new Path2D(CROSS));
  }
  pen.restore();
}

/** The whole run in small, in a strip `TIMELINE_HEIGHT` high. */
export function paintTimeline(canvas: HTMLCanvasElement, run: DrawnRun | null, width: number, { done }: Shown): void {
  const height = TIMELINE_HEIGHT;
  const pen = cleared(canvas, width, height);
  if (!pen || !run?.count) return;
  const colours = coloursOf(canvas);
  const { x, part } = timelineOf(run, width);
  const start = x(0);
  const here = x(Math.max(0, done - 1));
  pen.fillStyle = colours.marker;
  pen.globalAlpha = 0.28;
  pen.fillRect(start - 4, 0, here - start + 4, height);

  const line = new Path2D();
  const from = (left: number, y: number) => line.moveTo(left, y);
  run.outline.forEach(([i, y], k) => (k ? line.lineTo(x(run.first + i), y) : from(x(run.first + i), y)));
  if (part) {
    // What is not recorded of a longer run has no shape to show.
    from(start, height / 2);
    line.lineTo(part[0], height / 2);
    from(part[1], height / 2);
    line.lineTo(x(run.total - 1), height / 2);
  }
  pen.lineJoin = "round";
  pen.lineWidth = 1.3;
  pen.strokeStyle = colours.pen;
  const stroke = (left: number, right: number, strength: number) => {
    pen.save();
    pen.beginPath();
    pen.rect(left, 0, right - left, height);
    pen.clip();
    pen.globalAlpha = strength;
    pen.stroke(line);
    pen.restore();
  };
  stroke(0, here, 1);
  stroke(here, width, 0.38);
  pen.globalAlpha = 1;
  if (part) {
    pen.fillStyle = colours.ink;
    for (const [edge, inward] of [[part[0], 0], [part[1], -3]]) {
      pen.fillRect(edge - 0.5, 0, 1, height);
      pen.fillRect(edge + inward, 0, 3, 1);
      pen.fillRect(edge + inward, height - 1, 3, 1);
    }
  }
  pen.fillStyle = colours.print;
  for (const i of run.prints) pen.fillRect(x(run.first + i) - 1.25, height - 4, 2.5, 4);
  pen.fillStyle = colours.marker;
  pen.fillRect(here - 2, 0, 4, height);
}
