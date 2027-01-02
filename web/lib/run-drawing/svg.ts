/**
 * The finished drawing and its timeline as text for the server's HTML, where
 * they stand until a reader touches the program and a canvas takes their place.
 *
 * The server does not know how wide the sheet will be, so what depends on it is
 * left to the stylesheet below, which says positions.ts again in CSS: the width
 * of a step and the scroll (`placeOf`), the values that have no room
 * (`roomBeside`) and the newest one's side (`newestMoves`). pictures.test.ts works
 * both out at many widths and holds them equal. A finished run is scrolled to
 * its end, so the newest step's own place in the scroll is not there. The paths
 * are drawn one unit to a step and stretched, with strokes that do not stretch.
 *
 * CSS has no "if" for a length. `clamp(0px, (a - b) * 1e6, c)` is one: `c` where
 * a is larger than b, and otherwise nothing. With a small factor it is a part of
 * `c` where a is larger by a hair.
 */

import {
  BIG_DOT,
  CELL,
  CROSS,
  drawPath,
  firstInSight,
  isBarred,
  LEFT_OVER,
  marksOf,
  middleOf,
  placeOf,
  ringRound,
  roomBeside,
  round,
  ROW,
  SMALL_DOT,
  TIMELINE_HEIGHT,
  VALUE_FOOT,
  VALUE_SIZE,
  widthOf,
  type DrawnRun,
  type Mark,
} from "@/lib/run-drawing/positions";

/** What is out of sight on a sheet this wide, or has no room, is not sent.
 *  shortcut: on a wider sheet, which takes a screen of over 2,560px, a run of
 *  over 840 steps lacks its left end; revisit when students have such screens. */
const WIDEST_SHEET = 2_560;

const STEP_WIDTH = "clamp(3px,(100cqw - 60px)/max(var(--last),16),34px)";
const FIRST_STEP = `calc(18px - clamp(0px,(var(--last)*3px + ${LEFT_OVER}px - 100cqw)*1e4,var(--last)*3px + 60px - 100cqw))`;

/** Once on a page, in a style element, however many pictures there are. */
export const PICTURE_STYLE = `
.run-drawing,.run-timeline{position:relative;container-type:inline-size;overflow:hidden}
.run-drawing>svg,.run-timeline>svg{position:absolute;top:0;left:0;width:100%;height:100%;overflow:visible;fill:none;stroke:var(--pen);stroke-linecap:round;stroke-linejoin:round;
--step:${STEP_WIDTH}}
.run-drawing>svg{--left:${FIRST_STEP};
--end:calc(var(--left) + var(--last)*var(--step));
--moved:clamp(0px,(var(--end) + 17px + var(--newest) - 100cqw)*1e4,min(var(--newest) + 18px,var(--end) + 1px))}
.run-drawing>.path{left:var(--left);width:calc((var(--last) + 1)*var(--step))}
.run-drawing>.path path,.run-timeline>.path path{vector-effect:non-scaling-stroke}
.run-drawing .end{transform:translateX(var(--end))}
.run-drawing .newest{transform:translateX(calc(var(--end) + 9px - var(--moved)))}
.run-drawing text{fill:var(--pen);stroke-width:4px;paint-order:stroke;font:${VALUE_SIZE}px var(--font-pen),ui-monospace,Consolas,monospace;font-feature-settings:normal;white-space:pre}
.run-drawing .values text{--x:calc(var(--left) + var(--i)*var(--step));transform:translateX(calc(var(--x) + 7px));
font-size:clamp(0px,min(var(--x) + 7px,min(var(--gap,9999)*var(--step) - 9px,var(--ring,9999)*var(--step) - 7px - var(--moved),100cqw - var(--x) - 8px) - var(--cells)*${CELL}px)*1e6,${VALUE_SIZE}px)}
.run-timeline{height:${TIMELINE_HEIGHT}px;overflow:clip visible}
.run-timeline>.tag{position:absolute;top:-18px;right:0;left:calc(2*(var(--left) + var(--wide)) - 100cqw);display:flex;direction:rtl;justify-content:safe center}
.run-timeline>svg,.run-timeline>.tag{--step:${STEP_WIDTH};--long:calc((var(--last)*3px + ${LEFT_OVER}px - 100cqw)*1e4);
--left:calc(18px - clamp(0px,var(--long),10px));--wide:min(var(--last)*var(--step) + clamp(0px,var(--long),20px),100cqw - 16px)}
.run-timeline.part>svg,.run-timeline.part>.tag{--wide:max(10px,var(--share)*(100cqw - 16px));
--left:clamp(8px,8px + (var(--from) + var(--share)/2)*(100cqw - 16px) - var(--wide)/2,100cqw - 8px - var(--wide))}
.run-timeline>.path{left:var(--left);width:max(1px,var(--wide))}
.run-timeline .tint{x:calc(var(--left) - 4px);width:calc(var(--wide) + 4px)}
.run-timeline .before{x:8px;width:calc(var(--left) - 8px)}
.run-timeline .tint.part{x:4px;width:calc(var(--left) + var(--wide) - 4px)}
.run-timeline .after{width:calc(100cqw - 8px - var(--left) - var(--wide))}
.run-timeline .start{transform:translateX(var(--left))}
.run-timeline .end{transform:translateX(calc(var(--left) + var(--wide)))}
@media (forced-colors:active){.run-drawing,.run-timeline{forced-color-adjust:none;
--pen:CanvasText;--pencil:CanvasText;--ink:CanvasText;--print:CanvasText;--paper:Canvas;--bar:Canvas;--hi:Highlight}}
`;

/** Besides, on a page with a note: a line over the steps it is about, and the words
 *  on it where the drawing has room for them (--wide). */
export const NOTE_STYLE = `
.run-drawing.noted{position:absolute;inset:0 0 auto;height:100%}
.noted>div{--step:${STEP_WIDTH};--left:${FIRST_STEP};position:absolute;left:calc(var(--left) + var(--i)*var(--step) - 3px);width:calc(var(--steps)*var(--step) + 6px);height:7px;border:2px solid color-mix(in srgb,var(--pen) 80%,transparent);border-bottom:0;border-radius:7px 7px 0 0}
.noted span{position:absolute;bottom:10px;left:50%;color:var(--pen);font:clamp(0px,(100cqw - var(--wide))*1e6,16px)/20px var(--font-pen),ui-monospace,Consolas,monospace;white-space:nowrap;transform:translateX(-50%)}
`;

/** Words in the pen's hand over a stretch of a run. */
export interface Note {
  text: string;
  /** From the step before the first on one line of the program to the last on another. */
  from: number;
  to: number;
  /** The row its line is on; the words stand on the one above. */
  row: number;
}

export function noteHtml({ rows, count }: DrawnRun, { text, from, to, row }: Note): string {
  const first = rows.indexOf(from) - 1;
  const wide = Math.ceil((widthOf(text) / VALUE_SIZE) * 16 + 16);
  return (
    `<div class="run-drawing noted" aria-hidden="true" style="--last:${count - 1}">` +
    `<div style="top:${(row - 1) * ROW + 2}px;--i:${first};--steps:${rows.lastIndexOf(to) - first};--wide:${wide}px"><span>${escaped(text)}</span></div></div>`
  );
}

/** The run with all of its steps done, on a sheet of so many rows. */
export function drawingSvg(run: DrawnRun, rowCount: number): string {
  const { count } = run;
  if (!count) return "";
  const at = count - 1;
  const height = rowCount * ROW;
  const widest = placeOf(run, WIDEST_SHEET, at);
  const from = firstInSight(widest);
  const marks = marksOf(run, from, at);
  const newestRow = run.rows[at];
  const newestText = newestRow ? run.label(at) : "";
  const newestWidth = widthOf(newestText);

  // A run that fits with little to spare has more room at its right edge on a
  // narrower sheet, where it scrolls: that edge is the stylesheet's to judge.
  const isWritten = (mark: Mark) => {
    const text = run.label(mark.i);
    if (!text || (newestText && mark.i === at)) return false;
    return roomBeside(Infinity, widest, mark, widthOf(text), newestText && mark.row === newestRow ? { at, moved: 0 } : undefined) > 0;
  };
  const value = ({ i, row, next }: Mark) => {
    const text = run.label(i);
    const gap = next === null ? "" : `;--gap:${next - i}`;
    const ring = newestText && row === newestRow ? `;--ring:${at - i}` : "";
    return `<text y="${footOf(row)}" style="--i:${i};--cells:${[...text].length}${gap}${ring}">${escaped(text)}</text>`;
  };
  const values = (barred: boolean) =>
    `<g class="values" stroke="var(--${barred ? "bar" : "paper"})">${marks
      .filter((mark) => isBarred(mark.row) === barred && isWritten(mark))
      .map(value)
      .join("")}</g>`;
  const dots = (isBig: boolean) =>
    `<path stroke-width="${2 * (isBig ? BIG_DOT : SMALL_DOT)}" d="${marks
      .filter(({ i }) => (run.label(i) !== "") === isBig)
      .map(({ i, row }) => `M${i} ${middleOf(row)}h0`)
      .join("")}"/>`;
  const newest = newestText
    ? `<g class="newest"><g transform="translate(0 ${middleOf(newestRow)})"><path stroke-width="1.7" fill="var(--${isBarred(newestRow) ? "bar" : "paper"})" d="${ringRound(newestWidth)}"/><text y="${VALUE_FOOT}" stroke="none">${escaped(newestText)}</text></g></g>`
    : run.isStopped && newestRow
      ? `<g class="end"><path transform="translate(0 ${middleOf(newestRow)})" stroke="var(--pencil)" stroke-width="2" d="${CROSS}"/></g>`
      : "";
  return (
    `<div class="run-drawing" aria-hidden="true" style="height:${height}px;--last:${at};--newest:${newestText ? round(newestWidth) : 0}px">` +
    `<svg class="path" viewBox="0 0 ${count} ${height}" preserveAspectRatio="none" stroke-width="1.5">` +
    `<path opacity=".42" d="${pathOf(run, from, true)}"/><path opacity=".78" d="${pathOf(run, from, false)}"/>${dots(true)}${dots(false)}</svg>` +
    `<svg>${values(true)}${values(false)}<path class="end" stroke="var(--ink)" stroke-linecap="butt" opacity=".28" d="M0 0V${height}"/>${newest}</svg></div>`
  );
}

/** The timeline of the run with all of its steps done, and over its end a tag. */
export function timelineSvg({ first, count, total, outline, prints }: DrawnRun, tag = ""): string {
  if (!count) return "";
  const last = count - 1;
  const isPart = count < total;
  const part = isPart ? " part" : "";
  const whole = Math.max(total - 1, 1);
  const rest = `y="${TIMELINE_HEIGHT / 2 - 0.65}" height="1.3" fill="var(--pen)" stroke="none"`;
  const bracket = `stroke="var(--ink)" stroke-linecap="butt" d="M`;
  return (
    `<div class="run-timeline${part}" aria-hidden="true" style="--last:${last};--from:${first / whole};--share:${last / whole}">` +
    `<svg><rect class="tint${part}" height="${TIMELINE_HEIGHT}" fill="var(--hi)" stroke="none" opacity=".28"/>${isPart ? `<rect class="before" ${rest}/><rect class="end after" ${rest} opacity=".38"/>` : ""}</svg>` +
    `<svg class="path" viewBox="0 0 ${Math.max(last, 1)} ${TIMELINE_HEIGHT}" preserveAspectRatio="none">` +
    `<path stroke-width="1.3" d="${outline.map(([i, y], k) => `${k ? "L" : "M"}${i} ${y}`).join("")}"/>` +
    `<path stroke="var(--print)" stroke-width="2.5" stroke-linecap="butt" d="${prints.map((i) => `M${i} 20v4`).join("")}"/></svg>` +
    `<svg>${isPart ? `<path class="start" ${bracket}3 .5H0v23H3"/><path class="end" ${bracket}-3 .5H0v23H-3"/>` : ""}<rect class="end" x="-2" width="4" height="${TIMELINE_HEIGHT}" fill="var(--hi)" stroke="none"/></svg>${tag && `<div class="tag"><span dir="ltr">${escaped(tag)}</span></div>`}</div>`
  );
}

const footOf = (row: number) => round(middleOf(row) + VALUE_FOOT);

/** Names and text in a value are the student's. */
const escaped = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The path one unit wide to a step, each stretch of it without a break. */
function pathOf(run: DrawnRun, from: number, jumps: boolean): string {
  let path = "";
  let end = "";
  const to = (x: number, y: number) => (end = `${round(x)} ${round(y)}`);
  drawPath(
    {
      moveTo: (x, y) => {
        if (end !== `${round(x)} ${round(y)}`) path += `M${to(x, y)}`;
      },
      lineTo: (x, y) => {
        path += `L${to(x, y)}`;
      },
      bezierCurveTo: (x1, y1, x2, y2, x, y) => {
        path += `C${round(x1)} ${round(y1)} ${round(x2)} ${round(y2)} ${to(x, y)}`;
      },
    },
    run,
    { left: 0, width: 1 },
    from,
    run.count - 1,
    jumps,
  );
  return path;
}
