/** A recorded run as the drawing takes it. */

import { outlineOf, type DrawnRun } from "@/lib/run-drawing/positions";
import type { RunTrace } from "@/lib/run-words/trace";
import { stepWords } from "@/lib/run-words/words";

/**
 * `rowOf` is the row of the sheet for a line of the whole program, and 0 for a
 * line the sheet does not have: with several files open the sheet shows one.
 * A value is put into words when it is first drawn, not all of them at once.
 */
export function drawnRun(run: RunTrace, rowOf: (line: number) => number = (line) => line): DrawnRun {
  const { first, count, total, seen, ends, message } = run.recording;
  const steps = Array.from({ length: count }, (_, i) => i);
  const lines = steps.map((i) => run.line(i));
  const rows = new Map([...new Set(lines)].map((line) => [line, line && rowOf(line)]));
  const labels: string[] = [];
  return {
    count,
    first,
    total: total ?? seen,
    rows: lines.map((line) => rows.get(line) ?? 0),
    outline: outlineOf(lines),
    prints: steps.filter((i) => ends.texts[i] > (i ? ends.texts[i - 1] : 0)),
    isStopped: message !== null && first + count === total,
    label: (i) => (labels[i] ??= stepWords(run, i).label),
    wrote: (register, i) => run.wrote(register, i),
  };
}
