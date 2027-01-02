/** Where the rows of a text are after an edit, for what stands beside them: a run is
 *  drawn of a text that was built, and the student types on. */

const isRowStart = (text: string, at: number) => at === 0 || text.charCodeAt(at - 1) === 10;

const newlines = (text: string, from: number, to: number) => {
  let n = 0;
  for (let i = from; i < to; i++) if (text.charCodeAt(i) === 10) n++;
  return n;
};

/**
 * The row each one of a text is on now, by its place from 0, and 0 for one that is
 * gone; null while none has moved. `was` is what the edits before this one had
 * moved. The rows above the edit stay, those below it go with their text, and one
 * that was written over keeps its place while there is one.
 */
export function movedRows(was: number[] | null, before: string, now: string): number[] | null {
  const most = Math.min(before.length, now.length);
  let head = 0;
  while (head < most && before.charCodeAt(head) === now.charCodeAt(head)) head++;
  // Whole rows: two that begin alike are two rows.
  while (!isRowStart(before, head)) head--;
  let foot = 0;
  while (foot < most - head && before.charCodeAt(before.length - 1 - foot) === now.charCodeAt(now.length - 1 - foot)) foot++;
  const [end, endNow] = [before.length - foot, now.length - foot];
  const by = newlines(now, head, endNow) - newlines(before, head, end);
  if (by === 0) return was;
  const last = newlines(before, 0, end) + (isRowStart(before, end) && isRowStart(now, endNow) ? 0 : 1);
  const rows = was ?? Array.from({ length: newlines(before, 0, before.length) + 1 }, (_, i) => i + 1);
  return rows.map((row) => (row > last ? row + by : row > last + by ? 0 : row));
}
