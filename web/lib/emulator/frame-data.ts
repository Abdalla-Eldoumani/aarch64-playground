/**
 * The frames exports as they cross the worker: `frames()` once per
 * snapshot, `frame_layout()` and `frame_names()` once per assemble, read
 * with a feature test so a wasm build without them answers null. The
 * numbers stay raw until the frames view decodes them (stack-frames.ts), so
 * the decoders ship in the view's chunk, not with every page the hub runs on.
 */

/** The two exports a layout comes in, as the worker passes them on. */
export interface FrameLayoutPayload {
  numbers: number[];
  names: string[];
  /** The cards the run row has said, each with its step (frame-cards.ts): here
   *  because every assemble hands over a new layout object. */
  said?: Record<string, number>;
}

/** The frames exports as a wasm build has them: absent on one that
 *  predates the stack frames view, which hides the view. */
export interface FrameExports {
  /** `rows` asks for the few rows a checked run needs, with no chain mark and no call tree. */
  frames?(rows?: boolean): Float64Array;
  frame_layout?(): Float64Array;
  frame_names?(): string[];
}

/** One snapshot's call stack numbers, or null on an older wasm. */
export function readFrames(emu: FrameExports): number[] | null {
  const numbers = emu.frames?.();
  return numbers ? Array.from(numbers) : null;
}

/** The last assemble's layout, or null on an older wasm. */
export function readFrameLayout(emu: FrameExports): FrameLayoutPayload | null {
  const numbers = emu.frame_layout?.();
  const names = emu.frame_names?.();
  return numbers && names ? { numbers: Array.from(numbers), names } : null;
}

/** The numbers `view_numbers` (emulator/src/frames.rs) sends before the
 *  frame rows, and in each row: here, not in stack-frames.ts, so the leftover
 *  walk below reads them without loading the frames view's chunk. */
export const FRAMES_HEADER = 17;
export const FRAME_ROW = 18;

/** How many calls deep the program is, main counted: the drawn frames, the
 *  ones folded between main and them, and the ones past the machine's cap
 *  (header slots 8, 2 and 1 of `view_numbers` in emulator/src/frames.rs). */
export function callDepth(frames: ArrayLike<number>): number {
  return frames[8] + frames[2] + frames[1];
}

/** The x19 to x28 a returning call left changed and nothing has written
 *  since: the register of each pair after the header and the frame rows
 *  (header slot 9 counts them; the call tree follows them). */
export function calleeLeftovers(frames: readonly number[] | null): number[] {
  if (!frames) return [];
  const out: number[] = [];
  for (let k = 0; k < frames[9]; k++) out.push(frames[FRAMES_HEADER + frames[8] * FRAME_ROW + k * 2]);
  return out;
}
