// A canvas that keeps what is drawn on it, in the page's pixels.
import { vi } from "vitest";

export interface Seen {
  texts: Array<{ text: string; x: number; y: number; colour: string; alpha: number }>;
  dots: Array<{ x: number; y: number; r: number; alpha: number }>;
  /** Every line and curve, by its numbers from where it starts. */
  lines: Array<{ at: number[]; alpha: number; colour: string }>;
  bars: Array<{ x: number; y: number; width: number; height: number; colour: string; alpha: number }>;
  /** The outlines given as text: the ring, the cross. */
  shapes: Array<{ d: string; x: number; y: number; colour: string }>;
}

export const TOKENS: Record<string, string> = Object.fromEntries(
  ["pen", "pencil", "ink", "print", "paper", "bar", "hi", "hi-ink", "font-pen"].map((name) => [`--${name}`, ` ${name} `]),
);

/** What `paint` draws. Stands in for the browser, so call it inside a test that unstubs globals. */
export function seenOn(paint: (canvas: HTMLCanvasElement) => void, { isForced = false } = {}): Seen {
  const seen: Seen = { texts: [], dots: [], lines: [], bars: [], shapes: [] };
  let state = { x: 0, y: 0, globalAlpha: 1, fillStyle: "", strokeStyle: "" };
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
  const pen = {
    save: () => void kept.push({ ...state }),
    restore: () => void Object.assign(state, kept.pop()),
    translate: (x: number, y: number) => void ((state.x += x), (state.y += y)),
    beginPath() {
      line = [];
      Object.assign(pen, pathOn(line));
    },
    arc: (x: number, y: number, r: number) => void seen.dots.push({ x: x + state.x, y: y + state.y, r, alpha: state.globalAlpha }),
    fillText: (text: string, x: number, y: number) =>
      void seen.texts.push({ text, x: x + state.x, y: y + state.y, colour: state.fillStyle, alpha: state.globalAlpha }),
    fillRect: (x: number, y: number, width: number, height: number) =>
      void seen.bars.push({ x: x + state.x, y: y + state.y, width, height, colour: state.fillStyle, alpha: state.globalAlpha }),
    stroke(shape?: Path2D) {
      const colour = state.strokeStyle;
      if (shape?.d) seen.shapes.push({ d: shape.d, x: state.x, y: state.y, colour });
      const moved = (at: number[]) => at.map((value, k) => value + (k % 2 ? state.y : state.x));
      for (const at of shape?.line ?? line) seen.lines.push({ at: moved(at), alpha: state.globalAlpha, colour });
    },
    ...Object.fromEntries(["setTransform", "clearRect", "strokeText", "fill", "rect", "clip"].map((name) => [name, () => {}])),
  };
  for (const name of ["globalAlpha", "fillStyle", "strokeStyle"] as const) {
    Object.defineProperty(pen, name, { get: () => state[name], set: (value) => void (state = { ...state, [name]: value }) });
  }
  vi.stubGlobal("window", { devicePixelRatio: 2 });
  vi.stubGlobal("Path2D", Path2D);
  vi.stubGlobal("matchMedia", () => ({ matches: isForced }));
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (name: string) => TOKENS[name] ?? "" }));
  paint({ width: 0, height: 0, getContext: () => pen } as unknown as HTMLCanvasElement);
  return seen;
}
