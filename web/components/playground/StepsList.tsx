"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import type { PageRun } from "@/lib/playground/page-run";

/** A row of one line, until the page has one to measure. */
const ROW = 28;
/** Drawn beyond either edge, so that a turn of the wheel finds rows there. */
const MARGIN = 240;

type Heights = ReadonlyMap<number, number>;
const NONE: Heights = new Map();

/** Where each row stands under the one before, and where the last one ends. A
 *  row that nobody has measured counts as one line, the lowest height there is. */
function topsOf(count: number, heights: Heights): number[] {
  let row = heights.size > 0 ? Infinity : ROW;
  for (const height of heights.values()) row = Math.min(row, height);
  const tops = [0];
  for (let i = 0; i < count; i++) tops.push(tops[i] + (heights.get(i) ?? row));
  return tops;
}

const steps = (n: number, which: string) => `${n.toLocaleString("en-US")} ${which} ${n === 1 ? "step" : "steps"}`;

/**
 * Every step of the run as a sentence, which is also the drawing in words. A
 * press on one takes the program there. There are up to 2,500 of them, so only
 * the rows in sight are drawn.
 */
export function StepsList({ run, onGoTo }: { run: PageRun; onGoTo: (step: number) => void }) {
  const view = useSyncExternalStore(run.subscribe, run.read, run.read);
  const { lib, run: trace } = view;
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [box, setBox] = useState({ top: 0, height: 0, width: 0 });
  const [sizes, setSizes] = useState<{ of: unknown; width: number; heights: Heights }>({ of: null, width: 0, heights: NONE });
  // The step whose row has the focus, as the run counts it: another stretch of
  // a long run has the same step in another row.
  const [focused, setFocused] = useState<number | null>(null);
  const isMoving = useRef(false);

  const isListed = lib !== null && trace !== null && trace.recording.end !== "terminal";
  const first = trace?.recording.first ?? 0;
  const count = isListed ? trace.count : 0;
  // While the pen draws, the step is another one with every frame.
  const current = view.isMoving ? -1 : view.shown - 1 - first;
  const heights = sizes.of === trace && sizes.width === box.width ? sizes.heights : NONE;
  const tops = useMemo(() => topsOf(count, heights), [count, heights]);
  const stop = Math.min(Math.max(focused === null ? current : focused - 1 - first, 0), count - 1);
  const rows: number[] = [];
  for (let i = 0; i < count; i++) {
    if (i === stop || (tops[i + 1] > box.top - MARGIN && tops[i] < box.top + box.height + MARGIN)) rows.push(i);
  }

  const look = useCallback(() => {
    const scroller = boxRef.current;
    if (!scroller) return;
    const now = { top: scroller.scrollTop, height: scroller.clientHeight, width: scroller.clientWidth };
    setBox((old) => (old.top === now.top && old.height === now.height && old.width === now.width ? old : now));
  }, []);
  useEffect(() => {
    const scroller = boxRef.current;
    if (!scroller) return;
    look();
    // In a task of its own, as in MemoryPanel: inside the observer's call React
    // does all the work it has waiting, and WebKit reports a loop.
    let looking: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(looking);
      looking = setTimeout(look);
    });
    observer.observe(scroller);
    return () => {
      observer.disconnect();
      clearTimeout(looking);
    };
  }, [look]);

  // The step that the program stands at is brought into sight when it changes,
  // and kept there as the box gets lower. A reader who scrolls away stays there.
  const shown = useRef<{ trace: unknown; current: number; height: number; isInSight: boolean }>({ trace: null, current: -1, height: 0, isInSight: true });
  // Before the page is painted. A row that turns out higher than one line moves
  // the ones below it, so the scroll moves with them, and what is read stands still.
  useLayoutEffect(() => {
    const scroller = boxRef.current;
    const list = listRef.current;
    if (!scroller || !list || box.height === 0) return;
    const last = shown.current;
    if (last.trace !== trace || last.current !== current) shown.current = { trace, current, height: box.height, isInSight: false };
    else if (last.height !== box.height) {
      const [top, bottom] = [tops[current], tops[current + 1]].map((y) => y + list.offsetTop - scroller.scrollTop);
      shown.current = { ...last, height: box.height, isInSight: last.isInSight && !(top > -2 && bottom < last.height + 2) };
    }
    const next = new Map(heights);
    let isNew = false;
    for (const li of list.children) {
      const { offsetHeight, dataset } = li as HTMLElement;
      if (next.get(Number(dataset.row)) === offsetHeight) continue;
      next.set(Number(dataset.row), offsetHeight);
      isNew = true;
    }
    const now = isNew ? topsOf(count, next) : tops;
    let to = scroller.scrollTop;
    if (isNew) {
      const under = tops.findIndex((top) => top > to - list.offsetTop);
      if (under > 0) to += now[under - 1] - tops[under - 1];
      setSizes({ of: trace, width: box.width, heights: next });
    }
    if (!shown.current.isInSight && current >= 0 && current < count) {
      const top = list.offsetTop + now[current];
      const bottom = list.offsetTop + now[current + 1];
      // A zoomed page scrolls by parts of a pixel.
      if (top < to - 1) to = top;
      else if (bottom > to + scroller.clientHeight + 1) to = bottom - scroller.clientHeight;
    }
    if (to !== scroller.scrollTop) {
      scroller.scrollTop = to;
      look();
    } else if (!isNew) shown.current.isInSight = true;
  }, [box, count, current, heights, look, stop, tops, trace]);

  // The row with the tab stop is always drawn. It has the focus before the
  // next key comes, or a quick Enter would press the row before it.
  useLayoutEffect(() => {
    if (!isMoving.current) return;
    isMoving.current = false;
    listRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
  }, [stop]);

  const onKeyDown = (event: KeyboardEvent) => {
    const to = { ArrowDown: stop + 1, ArrowUp: stop - 1, Home: 0, End: count - 1 }[event.key];
    if (to === undefined || event.ctrlKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    const next = Math.min(Math.max(to, 0), count - 1);
    if (next === stop) return;
    isMoving.current = true;
    setFocused(first + 1 + next);
  };

  const length = trace ? (trace.recording.total ?? trace.recording.seen) : 0;
  const isOpenEnded = trace !== null && trace.recording.total === null;
  return (
    <div
      ref={boxRef}
      onScroll={look}
      className="inner-scroll relative h-full overflow-y-auto overscroll-contain px-3.5 pb-3.5 pt-1 [overflow-anchor:none] min-[1181px]:px-[18px]"
    >
      {!isListed && <p className="pt-1 text-code text-soft">Every step is a sentence here, once the program is built.</p>}
      {/* The step right before the first row is where this stretch starts, so
          the one before that brings the earlier stretch. */}
      {first > 0 && count > 0 && (
        <button type="button" className="tab -ml-2.5" onClick={() => onGoTo(first - 1)}>
          {steps(first, "earlier")}
        </button>
      )}
      {lib && trace && count > 0 && (
        <ol ref={listRef} aria-label="steps" className="steps" style={{ height: tops[count] }} onKeyDown={onKeyDown}>
          {rows.map((i) => {
            const [, file, line] = /^(?:(.+) )?line (\d+)$/.exec(trace.text.program.lineLabel(trace.recording.pcs[i]) ?? "") ?? [];
            return (
              <li
                key={first + i}
                data-row={i}
                aria-posinset={first + i + 1}
                aria-setsize={isOpenEnded ? -1 : length}
                className={i % 2 ? "" : "steps-odd"}
                style={{ top: tops[i] }}
              >
                <button
                  type="button"
                  aria-current={i === current ? "step" : undefined}
                  tabIndex={i === stop ? 0 : -1}
                  onFocus={() => setFocused(first + i + 1)}
                  onBlur={() => setFocused(null)}
                  onClick={() => onGoTo(first + i + 1)}
                >
                  <span>{line}</span>
                  <span>
                    {file && <small>{file} </small>}
                    {lib.stepWords(trace, i).sentence}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>
      )}
      {count > 0 && first + count < length && (
        <button type="button" className="tab -ml-2.5" onClick={() => onGoTo(first + count + 1)}>
          {isOpenEnded ? "more than " : ""}
          {steps(length - first - count, "later")}
        </button>
      )}
    </div>
  );
}
