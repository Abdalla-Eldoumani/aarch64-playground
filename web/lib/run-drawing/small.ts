/**
 * A run in the size of a stamp, for a list: the shape of the program's code and
 * the path the run took over it. Small enough to keep as data, for a lesson's
 * program in content/lesson-drawings.json and for a student's own run.
 */

import { withoutComment } from "@/lib/asm/without-comment";
import { thinned } from "@/lib/run-drawing/positions";

/** More points than this do not show, and a store or a page would carry them. */
const MOST_POINTS = 160;
/** The rows of the program shown above the highest one the run was on, and under the lowest. */
const ABOVE = 3;
const UNDER = 1;

export interface SmallDrawing {
  /** How many steps the run has. */
  count: number;
  path: Array<[step: number, row: number]>;
  /** The lines of code round the path, where the program is to show. */
  code?: Array<[row: number, indent: number, length: number]>;
}

export function smallDrawing(rows: ArrayLike<number>, source?: string): SmallDrawing {
  const path = thinned(rows, MOST_POINTS).map((i): [number, number] => [i, rows[i]]);
  if (source === undefined) return { count: rows.length, path };
  const [top, foot] = rowsOf(path);
  const code = source.split("\n").flatMap((line, k): Array<[number, number, number]> => {
    const text = withoutComment(line).trim();
    const isShown = text && k + 1 >= top && k + 1 <= foot;
    return isShown ? [[k + 1, line.replaceAll("\t", "        ").search(/\S/), text.length]] : [];
  });
  return { count: rows.length, path, code };
}

/** As near as a stamp shows. */
const tenth = (value: number) => Math.round(value * 10) / 10;

const rowsOf = (path: SmallDrawing["path"]): [top: number, foot: number] => {
  const rows = path.map(([, row]) => row);
  return [Math.max(1, Math.min(...rows) - ABOVE), Math.max(...rows) + UNDER];
};

/**
 * The drawing as text for HTML. It fills the box it is put in; the lines keep
 * their width. All that is written into it is a number, whatever a store held.
 */
export function smallSvg({ count, path, code }: SmallDrawing): string {
  if (!path.length) return "";
  const [width, height] = code ? [150, 54] : [78, 34];
  const [top, foot] = rowsOf(path);
  const row = height / (foot - top + 1);
  const left = code ? width * 0.36 : 0;
  const x = (step: number) => tenth(left + 8 + (step / Math.max(1, count - 1)) * (width - left - 14));
  const y = (line: number) => tenth((line - top + 0.5) * row);

  const band = height / 6;
  const bars = [0, 2, 4].map((k) => `M0 ${tenth(k * band)}h${width}v${tenth(band)}H0z`).join("");
  // A character's width there, so that 46 of them fill the code's part.
  const cell = (left - 6) / 46;
  const lines = (code ?? []).map(([line, indent, length]) => {
    const wide = Math.max(2, Math.min(left - 6 - indent * cell, length * cell));
    return `M${tenth(4 + indent * cell)} ${y(line)}h${tenth(wide)}`;
  });
  const points = path.map(([step, line]) => `${x(step)} ${y(line)}`);
  const stroke = `fill="none" vector-effect="non-scaling-stroke"`;
  const dots = `<path ${stroke} stroke="var(--pen)" stroke-width="3" stroke-linecap="round" d="${points.map((at) => `M${at}h0`).join("")}"/>`;
  return (
    `<svg class="run-small" viewBox="0 0 ${width} ${height}" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true">` +
    `<style>@media (forced-colors:active){.run-small{--pen:CanvasText;--ink:CanvasText;--bar:Canvas}}</style>` +
    `<path fill="var(--bar)" d="${bars}"/>` +
    (code ? `<path ${stroke} stroke="var(--ink)" stroke-width="${tenth(Math.min(1.2, row * 0.7))}" opacity=".6" d="${lines.join("")}"/>` : "") +
    `<path ${stroke} stroke="var(--pen)" stroke-width="${count > MOST_POINTS ? 0.9 : 1.35}" stroke-linejoin="round" d="M${points.join("L")}"/>` +
    `${count < 60 ? dots : ""}</svg>`
  );
}
