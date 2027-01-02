// A canvas that keeps what is drawn on it, in the page's pixels.
import { vi } from "vitest";

export interface Seen {
  /** The canvas's own pixels across, down and to one of the page's. */
  size: number[];
  /** `halo` is the colour and the width of the stroke behind the letters. */
  texts: Array<{ text: string; x: number; y: number; colour: string; alpha: number; font: string; halo: string }>;
  dots: Array<{ x: number; y: number; r: number; colour: string; alpha: number }>;
  /** Every line and curve, by its numbers from where it starts, and the part of the width it shows in. */
  lines: Array<{ at: number[]; alpha: number; colour: string; clip: number[] }>;
  bars: Array<{ x: number; y: number; width: number; height: number; colour: string; alpha: number }>;
  /** The outlines given as text: the ring, the cross. */
  shapes: Array<{ d: string; x: number; y: number; colour: string; width: number; fill: string }>;
}

export const TOKENS: Record<string, string> = Object.fromEntries(
  ["pen", "pencil", "ink", "print", "paper", "bar", "hi", "hi-ink", "font-pen"].map((name) => [`--${name}`, ` ${name} `]),
);

/** What `paint` draws. Stands in for the browser, so call it inside a test that unstubs globals. */
export function seenOn(paint: (canvas: HTMLCanvasElement) => void, { isForced = false } = {}): Seen {
  const nothing = (): Omit<Seen, "size"> => ({ texts: [], dots: [], lines: [], bars: [], shapes: [] });
  const seen: Seen = { size: [], ...nothing() };
  const canvas = { width: 0, height: 0, getContext: () => pen };
  let state = { x: 0, y: 0, scale: 1, clip: [-Infinity, Infinity], globalAlpha: 1, fillStyle: "", strokeStyle: "", lineWidth: 1, font: "" };
  const kept: Array<typeof state> = [];
  type Line = number[][];
  const pathOn = (line: Line) => {
    let from: number[] = [];
    const to = (...at: number[]) => {
      line.push([...from, ...at]);
      from = at.slice(-2);
    };
    return { moveTo: (x: number, y: number) => void (from = [x, y]), lineTo: to, bezierCurveTo: to, quadraticCurveTo: to };
  };
  class Path2D {
    line: Line = [];
    constructor(readonly d = "") {
      Object.assign(this, pathOn(this.line));
    }
  }
  let line: Line = [];
  let dots: Array<{ x: number; y: number; r: number }> = [];
  let box: number[] = [];
  let halo = { at: "", is: "" };
  let filled = { at: "", fill: "" };
  const pen = {
    setTransform: (scale: number) => void Object.assign(state, { x: 0, y: 0, scale }),
    clearRect(x: number, y: number, width: number, height: number) {
      const isAll = Math.max(x, y) <= 0 && Math.min(width * state.scale - canvas.width, height * state.scale - canvas.height) > -1;
      if (isAll) Object.assign(seen, { size: [canvas.width, canvas.height, state.scale], ...nothing() });
    },
    save: () => void kept.push({ ...state }),
    restore: () => void Object.assign(state, kept.pop()),
    translate: (x: number, y: number) => void ((state.x += x), (state.y += y)),
    beginPath() {
      [line, dots] = [[], []];
      Object.assign(pen, pathOn(line));
    },
    arc: (x: number, y: number, r: number) => void dots.push({ x: x + state.x, y: y + state.y, r }),
    rect: (x: number, _y: number, width: number) => void (box = [x + state.x, x + state.x + width]),
    clip: () => void (state.clip = box),
    strokeText: (...at: [text: string, x: number, y: number]) => void (halo = { at: at.join(), is: `${state.strokeStyle} ${state.lineWidth}` }),
    fillText(...at: [text: string, x: number, y: number]) {
      const { x, y, fillStyle: colour, globalAlpha: alpha, font } = state;
      seen.texts.push({ text: at[0], x: at[1] + x, y: at[2] + y, colour, alpha, font, halo: halo.at === at.join() ? halo.is : "" });
    },
    fillRect: (x: number, y: number, width: number, height: number) =>
      void seen.bars.push({ x: x + state.x, y: y + state.y, width, height, colour: state.fillStyle, alpha: state.globalAlpha }),
    fill(shape?: Path2D) {
      const { x, y, fillStyle: colour, globalAlpha: alpha } = state;
      if (shape) filled = { at: [shape.d, x, y].join(), fill: colour };
      else seen.dots.push(...dots.map((dot) => ({ ...dot, colour, alpha })));
    },
    stroke(shape?: Path2D) {
      const { x, y, strokeStyle: colour, lineWidth: width, globalAlpha: alpha, clip } = state;
      if (shape?.d) seen.shapes.push({ d: shape.d, x, y, colour, width, fill: filled.at === [shape.d, x, y].join() ? filled.fill : "" });
      const moved = (at: number[]) => at.map((value, k) => value + (k % 2 ? y : x));
      for (const at of shape?.line ?? line) seen.lines.push({ at: moved(at), alpha, colour, clip });
    },
  };
  for (const name of ["globalAlpha", "fillStyle", "strokeStyle", "lineWidth", "font"] as const) {
    Object.defineProperty(pen, name, { get: () => state[name], set: (value) => void (state = { ...state, [name]: value }) });
  }
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("Path2D", Path2D);
  vi.stubGlobal("matchMedia", () => ({ matches: isForced }));
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => TOKENS[name] ?? "" }));
  paint(canvas as unknown as HTMLCanvasElement);
  return seen;
}
