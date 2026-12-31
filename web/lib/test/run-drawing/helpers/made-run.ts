// A run made of the rows its steps are on, for a test of what is drawn.
import { outlineOf, type DrawnRun } from "@/lib/run-drawing/positions";

/** `labels` go round again when there are fewer of them than steps. */
export function madeRun(rows: number[], { labels = [""], ...rest }: Partial<DrawnRun> & { labels?: string[] } = {}): DrawnRun {
  return {
    count: rows.length,
    first: 0,
    total: rows.length,
    rows,
    outline: outlineOf(rows),
    prints: [],
    isStopped: false,
    label: (i) => labels[i % labels.length],
    wrote: () => false,
    ...rest,
  };
}
