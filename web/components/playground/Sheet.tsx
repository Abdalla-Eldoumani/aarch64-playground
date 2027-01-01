"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { RunDrawing, type Picture } from "@/components/playground/RunDrawing";
import { StepSlider } from "@/components/playground/StepSlider";
import { COUNT } from "@/lib/emulator/format-steps";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";
import type { DrawnRun } from "@/lib/run-drawing/positions";

/** What the program's text is told of the sheet it stands on, and what it tells back. */
export interface SheetFrame {
  /** The row of the line that runs next, null for none. */
  lit: number | null;
  /** How far in the code starts, and how much of the text's right the drawing has, in pixels. */
  left: number;
  right: number;
  /** Called with how far down the text is scrolled, in the turn it moves. */
  onScroll: (top: number) => void;
  /** Set by a text that scrolls itself, to be given the wheel over the drawing. */
  wheelRef: RefObject<((event: WheelEvent) => void) | null>;
}

interface SheetProps {
  run: PageRun;
  /** What stands at the left of the top line: the program's files, or its name. */
  files: ReactNode;
  /** The row a line of the assembled program is on, 0 when its file is not the
   *  one shown. The same function until the program or the file is another. */
  rowOf?: (line: number) => number;
  /** The address and machine code of each row, for the switch that shows them. */
  codes?: string[];
  /** The machine's own line, for a run that is not recorded. */
  currentLine: number | null;
  /** The text has changed since it was built ("typing"), or does not build ("broken"). */
  text?: "built" | "typing" | "broken";
  children: (sheet: SheetFrame) => ReactNode;
}

const CODES_KEY = "aarch64-playground:machine-code";
/** From here on there is room for the machine code beside everything else. */
const WIDE = "(min-width: 1600px)";
const isWide = () => typeof window !== "undefined" && (window.matchMedia?.(WIDE).matches ?? false);

/** What the step's tag and the slider say of a run. */
function wordsOf({ lib, run, step, shown, isMoving }: PageRunView): { tag: string; value: string; sentence: string } | null {
  if (!lib || !run) return null;
  const { first, count, total, end } = run.recording;
  const at = `step ${COUNT.format(shown)}${total === null ? "" : ` of ${COUNT.format(total)}`}`;
  if (shown === 0) return { tag: "start", value: `${at}, at the start`, sentence: "" };
  const i = shown - 1 - first;
  const isKnown = !isMoving && step !== null && i >= 0 && i < count;
  const sentence = isKnown ? lib.stepWords(run, i).sentence : "";
  const line = isKnown ? run.line(i) : 0;
  const isLast = shown === total && !isMoving;
  return {
    tag: !isLast ? at : end === "input" ? "waiting for input" : `end, step ${COUNT.format(shown)}`,
    value: `${at}${line ? `, line ${line}` : ""}${sentence && `: ${sentence}`}`,
    sentence,
  };
}

/** The row the marker is on: the next step's, or the machine's own line past what is recorded. */
function litRow({ lib, run, step, shown }: PageRunView, drawn: DrawnRun | null, currentLine: number | null): number | null {
  if (!lib || !run || !drawn || step === null || shown < drawn.first) return currentLine;
  const next = lib.newest(drawn, shown) + 1;
  if (next < drawn.count) return drawn.rows[next] || null;
  return shown === run.recording.total && run.recording.end === "exited" ? null : currentLine;
}

const rowAt = (row: number) => `translateY(calc(${row - 1} * var(--row)))`;

/**
 * A program on ruled paper with its run drawn beside it: the files and the
 * timeline on the top line, and under them one row a line, with its hole for a
 * breakpoint, its number, its machine code when asked for, its text, and what
 * it did at each step. The text is whatever `children` draws, an editor or a
 * plain copy, and scrolls itself; the sheet follows it.
 */
export function Sheet({ run, files, rowOf, codes, currentLine, text = "built", children }: SheetProps) {
  const view = useSyncExternalStore(run.subscribe, run.read, run.read);
  const { lib, shown, isMoving } = view;
  const drawn = useMemo(
    () => (lib && view.run && text !== "broken" ? lib.drawnRun(view.run, rowOf) : null),
    [lib, view.run, rowOf, text],
  );
  const words = useMemo(() => wordsOf(view), [view]);
  const lit = text === "broken" ? null : litRow(view, drawn, currentLine);

  const [stored, store] = useStoredSetting(CODES_KEY, (raw) => raw);
  const showsCodes = codes !== undefined && (stored === null ? isWide() : stored === "1");

  // The stylesheet says where the code starts and ends. On a narrow sheet it has
  // all of the width, and the drawing's box measures 0.
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ left: 0, right: 0, width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const body = element.parentElement as HTMLElement;
    const measure = () => {
      const width = element.offsetWidth;
      const next = {
        left: parseFloat(getComputedStyle(body).paddingLeft) || 0,
        right: width && body.clientWidth - element.offsetLeft,
        width,
        height: element.offsetHeight,
      };
      setSize((was) => (Object.keys(next) as Array<keyof typeof next>).every((key) => was[key] === next[key]) ? was : next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    return () => observer.disconnect();
  }, [showsCodes]);

  const ruling = useRef<HTMLDivElement>(null);
  const behind = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const topRef = useRef(0);
  const scrolledRef = useRef(() => {});
  const wheelRef = useRef<((event: WheelEvent) => void) | null>(null);
  const onScroll = useCallback((top: number) => {
    if (topRef.current === top) return;
    topRef.current = top;
    if (ruling.current) ruling.current.style.backgroundPositionY = `${-top}px`;
    for (const rows of [behind.current, over.current]) if (rows) rows.style.transform = `translateY(${-top}px)`;
    scrolledRef.current();
  }, []);
  const goTo = useCallback((step: number) => void run.goTo(step), [run]);

  const { left, right, width } = size;
  const content = useMemo(() => children({ lit, left, right, onScroll, wheelRef }), [children, lit, left, right, onScroll]);
  const picture: Picture = { lib, drawn, done: shown, isMoving };
  return (
    <div className="listing">
      <div className="listing-in" data-codes={showsCodes || undefined}>
        <div className="listing-line">
          <div className="listing-files">{files}</div>
          {codes && (
            <button type="button" role="switch" aria-checked={showsCodes} className="listing-switch" onClick={() => store(showsCodes ? "0" : "1")}>
              Machine code
            </button>
          )}
          {drawn && words && <StepSlider {...picture} {...words} drawn={drawn} width={width} onGoTo={goTo} />}
        </div>
        <div className="listing-body" data-text={text}>
          <div ref={ruling} className="ruled listing-ruling" aria-hidden="true" />
          <div ref={behind} className="listing-rows" aria-hidden="true">
            {lit !== null && <div className="listing-band" style={{ transform: rowAt(lit) }} />}
          </div>
          <div className="listing-text">{content}</div>
          <div className="listing-codes" aria-hidden="true" hidden={!showsCodes}>
            <div ref={over} className="listing-rows">
              {lit !== null && <span className="listing-lit" style={{ transform: rowAt(lit) }}>{codes?.[lit - 1]}</span>}
              {showsCodes && <pre>{codes.map((code, i) => (i + 1 === lit ? "" : code)).join("\n")}</pre>}
            </div>
          </div>
          <div ref={box} className="listing-drawing">
            {drawn && width > 0 && (
              <RunDrawing {...picture} width={width} height={size.height} topRef={topRef} scrolledRef={scrolledRef} wheelRef={wheelRef} onGoTo={goTo} />
            )}
          </div>
        </div>
      </div>
      {/* What the newest step did, said once it is known, and not while the pen draws. */}
      <p className="sr-only" aria-live="polite">
        {words?.sentence}
      </p>
    </div>
  );
}
