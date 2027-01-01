"use client";

import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type PointerEvent, type ReactNode, type RefObject } from "react";
import { ROW } from "@/components/playground/PlainListing";
import { RunDrawing, type Picture } from "@/components/playground/RunDrawing";
import { StaticCodeView } from "@/components/playground/StaticCodeView";
import { StepSlider } from "@/components/playground/StepSlider";
import type { RunPicture } from "@/lib/content/run-pictures";
import type { AssemblyError } from "@/lib/emulator/emulator-state";
import { COUNT } from "@/lib/emulator/format-steps";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";
import { useTouchText } from "@/lib/hooks/use-touch-text";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";
import type { DrawnRun } from "@/lib/run-drawing/positions";

/** What the program's text is told of the sheet it stands on, and what it tells back. */
export interface SheetFrame {
  /** The row of the line that runs next, null for none. */
  lit: number | null;
  /** The row a text that follows the run brings into view: where the run came
   *  to, at once, and not each row the pen goes through on its way there. */
  goal: number | null;
  /** How far in the code starts, and how much of the text's right the drawing has, in pixels. */
  left: number;
  right: number;
  /** Called with how far down the text is scrolled, in the turn it moves. */
  onScroll: (top: number) => void;
  /** Where that is now: a text that takes another's place opens there. Null before the first one. */
  topRef: RefObject<number | null>;
  /** Called with the line the caret is on, and null when it leaves the text. */
  onCaret: (line: number | null) => void;
  /** Set by Monaco, to be given the wheel over the drawing. */
  wheelRef: RefObject<((event: WheelEvent) => void) | null>;
  /** Called by Monaco once it can be written in, to take the plain copy's place. */
  takeOver: () => Handover;
  /** What a plain text has in its scroller, under its letters and over them.
   *  Monaco scrolls itself, and has them round it. */
  behind: ReactNode;
  over: ReactNode;
  /** The server drew the finished run, and the text opens at its foot. */
  startsAtFoot: boolean;
}

/** How the reader left the plain copy. */
export interface Handover {
  hadFocus: boolean;
  /** Where on the screen they pressed it last. */
  press: { x: number; y: number } | null;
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
  /** The switch is the student's setting, and on where there is room for it.
   *  Without it each sheet has its own, and it begins off. */
  keepsCodes?: boolean;
  /** The machine's own line, for a run that is not recorded. */
  currentLine: number | null;
  /** The text the run is of, where this one has changed since or does not build. */
  older?: string | null;
  /** The program was built with the typing, so its step is not said. */
  isQuiet?: boolean;
  /** The text and its marks, for the plain copy that stands here until the editor does. */
  source: string;
  breakpoints: Set<number>;
  onToggleBreakpoint: (line: number) => void;
  assemblyErrors?: AssemblyError[];
  followCurrentLine?: boolean;
  /** The finished run of this text as the server drew it, while nobody has touched it. */
  picture?: RunPicture;
  /** The reader has touched the program, so Monaco may load. */
  isAwake?: boolean;
  /** The editor. Without one the text is only read. */
  children?: (sheet: SheetFrame) => ReactNode;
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
function litRow({ lib, run, step, shown, isUnderWay }: PageRunView, drawn: DrawnRun | null, currentLine: number | null): number | null {
  const isKnown = step !== null || isUnderWay;
  if (!lib || !run || !drawn || !isKnown || shown < drawn.first) return isUnderWay ? null : currentLine;
  const next = lib.newest(drawn, shown) + 1;
  if (next < drawn.count) return drawn.rows[next] || null;
  return shown === run.recording.total && run.recording.end === "exited" ? null : currentLine;
}

/** The row the run stands at with the pen done, its last one where it is over. */
function goalRow(view: PageRunView, drawn: DrawnRun | null, currentLine: number | null): number | null {
  const shown = view.step ?? view.shown;
  const next = litRow({ ...view, shown }, drawn, currentLine);
  return next ?? (drawn && shown === view.run?.recording.total ? drawn.rows[drawn.count - 1] || null : null);
}

const lineAt = (text: string, row: number) => text.split("\n")[row - 1];
const rowAt = (row: number) => `translateY(calc(${row - 1} * var(--row)))`;

/** The newest value of each row, for a sheet with no room for the drawing. */
function lastValues({ lib, shown }: PageRunView, drawn: DrawnRun | null): RunPicture["values"] {
  if (!lib || !drawn) return [];
  return lib
    .marksOf(drawn, 0, lib.newest(drawn, shown))
    .filter(({ next }) => next === null)
    .map(({ i, row }): [number, string] => [row, drawn.label(i)])
    .filter(([, label]) => label !== "");
}

/**
 * A program on ruled paper with its run drawn beside it: the files and the
 * timeline on the top line, and under them one row a line, with its hole for a
 * breakpoint, its number, its machine code when asked for, its text, and what
 * it did at each step. The text is a plain copy until the editor that
 * `children` draws is ready: that one is a plain text too on a touch screen,
 * with the rest in its scroller, and elsewhere Monaco, which the rest follows.
 */
export function Sheet({
  run,
  files,
  rowOf,
  codes,
  keepsCodes = false,
  currentLine,
  older = null,
  isQuiet = false,
  source,
  breakpoints,
  onToggleBreakpoint,
  assemblyErrors,
  followCurrentLine,
  picture,
  isAwake = true,
  children,
}: SheetProps) {
  const view = useSyncExternalStore(run.subscribe, run.read, run.read);
  const { lib, shown, isMoving } = view;
  const drawn = useMemo(() => (lib && view.run ? lib.drawnRun(view.run, rowOf) : null), [lib, view.run, rowOf]);
  const words = useMemo(() => wordsOf(view), [view]);
  const atRest = drawn ? undefined : picture;
  // Until the changed text is drawn a row may hold another line, and that one does not run next.
  const next = atRest ? null : litRow(view, drawn, currentLine);
  const goal = atRest ? null : goalRow(view, drawn, currentLine);
  const lit = next !== null && older !== null && lineAt(older, next) !== lineAt(source, next) ? null : next;

  const [stored, store] = useStoredSetting(CODES_KEY, (raw) => raw);
  const [own, setOwn] = useState(false);
  const showsCodes = codes !== undefined && (!keepsCodes ? own : stored === null ? isWide() : stored === "1");
  const toggleCodes = () => (keepsCodes ? store(showsCodes ? "0" : "1") : setOwn(!showsCodes));

  const isTouched = useTouchText();
  const [hasMonaco, setHasMonaco] = useState(false);
  const isPlain = !children || isTouched || !hasMonaco;
  if (hasMonaco && (!children || isTouched)) setHasMonaco(false);

  // The stylesheet says where the code starts and ends. On a narrow sheet it has
  // all of the width, and the drawing's box measures 0. The server's picture
  // needs none of it, and a page of frames is not laid out once for each.
  const body = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ left: 0, right: 0, width: 0, height: 0, strip: 0 });
  useLayoutEffect(() => {
    const element = body.current;
    if (!element || !isAwake) return;
    const measure = () => {
      const width = box.current?.offsetWidth ?? 0;
      const next = {
        left: parseFloat(getComputedStyle(element).paddingLeft) || 0,
        right: width && element.clientWidth - (box.current?.offsetLeft ?? 0),
        width,
        height: element.clientHeight,
        strip: Math.floor(strip.current?.getBoundingClientRect().width ?? 0),
      };
      setSize((was) => (Object.keys(next) as Array<keyof typeof next>).every((key) => was[key] === next[key]) ? was : next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    // In a task of its own, as the memory view does: React can answer a set state
    // with work that waits, and WebKit reports that inside the observer's call as a loop.
    let measuring: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(measuring);
      measuring = setTimeout(measure);
    });
    observer.observe(element);
    if (strip.current) observer.observe(strip.current);
    return () => {
      observer.disconnect();
      clearTimeout(measuring);
    };
  }, [showsCodes, isPlain, isAwake]);

  const ruling = useRef<HTMLDivElement>(null);
  const behind = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const last = useRef<HTMLDivElement>(null);
  const topRef = useRef<number | null>(null);
  const scrolledRef = useRef(() => {});
  const wheelRef = useRef<((event: WheelEvent) => void) | null>(null);
  const press = useRef<Handover["press"]>(null);
  const still = useRef<HTMLDivElement>(null);
  const onScroll = useCallback(
    (top: number) => {
      topRef.current = top;
      // In a plain text they are in what scrolls.
      const moved = isPlain ? 0 : top;
      if (ruling.current) ruling.current.style.backgroundPositionY = `${-moved}px`;
      for (const rows of [behind, over, last]) if (rows.current) rows.current.style.transform = `translateY(${-moved}px)`;
      scrolledRef.current();
    },
    [isPlain],
  );
  // The layers stand where the text does from the first paint after they change hands.
  useLayoutEffect(() => onScroll(topRef.current ?? 0), [onScroll]);
  const takeOver = useCallback((): Handover => {
    setHasMonaco(true);
    return { hadFocus: still.current?.contains(document.activeElement) ?? false, press: press.current };
  }, []);
  const goTo = useCallback((step: number) => void run.goTo(step), [run]);
  const [caret, onCaret] = useState<number | null>(null);

  const { left, right, width } = size;
  const values = useMemo(
    () => (drawn ? (width === 0 ? lastValues(view, drawn) : []) : (atRest?.values ?? [])),
    [drawn, width, view, atRest],
  );
  const pictured: Picture = { lib, drawn, done: shown, isMoving };
  const under = (
    <>
      <div ref={ruling} className="ruled listing-ruling" aria-hidden="true" />
      <div ref={behind} className="listing-rows" aria-hidden="true">
        {lit !== null && <div className="listing-band" style={{ transform: rowAt(lit) }} />}
      </div>
    </>
  );
  const above = (
    <>
      <div className="listing-codes" aria-hidden="true" hidden={!showsCodes}>
        <div ref={over} className="listing-rows">
          {lit !== null && <span className="listing-lit" style={{ transform: rowAt(lit) }}>{codes?.[lit - 1]}</span>}
          {showsCodes && <pre>{codes.map((code, i) => (i + 1 === lit ? "" : code)).join("\n")}</pre>}
        </div>
      </div>
      <div ref={box} className="listing-drawing">
        {drawn && width > 0 && (
          <RunDrawing {...pictured} width={width} height={size.height} page={isPlain ? source.split("\n").length * ROW : 0} topRef={topRef} scrolledRef={scrolledRef} wheelRef={wheelRef} onGoTo={goTo} />
        )}
        {atRest && <div dangerouslySetInnerHTML={{ __html: atRest.drawing }} />}
      </div>
      {values.length > 0 && (
        <div ref={last} className="listing-rows listing-values" aria-hidden="true">
          {values.map(([row, label]) =>
            row === caret ? null : (
              <span key={row} data-lit={row === lit || undefined} data-barred={Math.floor((row - 1) / 3) % 2 === 0 || undefined} style={{ top: (row - 1) * ROW }}>
                {label}
              </span>
            ),
          )}
        </div>
      )}
    </>
  );
  const frame: SheetFrame = { lit, goal, left, right, onScroll, topRef, onCaret, wheelRef, takeOver, behind: under, over: above, startsAtFoot: picture !== undefined };
  const copy = (
    <div ref={still} className="contents" onPointerDownCapture={(event: PointerEvent) => void (press.current = { x: event.clientX, y: event.clientY })}>
      <StaticCodeView
        value={source}
        currentLine={lit}
        breakpoints={breakpoints}
        onToggleBreakpoint={onToggleBreakpoint}
        assemblyErrors={assemblyErrors}
        followCurrentLine={followCurrentLine}
        sheet={frame}
      />
    </div>
  );
  return (
    <div className="listing">
      <div className="listing-in" data-codes={showsCodes || undefined}>
        <div className="listing-line">
          <div className="listing-files">{files}</div>
          {codes && (
            <button type="button" role="switch" aria-checked={showsCodes} className="listing-switch" onClick={toggleCodes}>
              Machine code
            </button>
          )}
          <div ref={strip} className="listing-timeline">
            {drawn && words && size.strip > 0 && <StepSlider {...pictured} {...words} drawn={drawn} width={size.strip} onGoTo={goTo} />}
            {atRest && <div className="listing-strip" aria-hidden="true" dangerouslySetInnerHTML={{ __html: atRest.timeline }} />}
          </div>
        </div>
        <div ref={body} className="listing-body" data-ahead={older !== null || undefined}>
          {!isPlain && under}
          {children && isAwake && !isTouched && (
            // Behind the copy until it can be written in.
            <div key="editor" className="listing-text" data-waits={isPlain || undefined}>
              <Suspense fallback={null}>{children(frame)}</Suspense>
            </div>
          )}
          {isPlain && (children && isTouched ? <Suspense fallback={copy}>{children(frame)}</Suspense> : copy)}
          {!isPlain && above}
        </div>
      </div>
      {/* What the newest step did, said once it is known, and not while the pen draws. */}
      <p className="sr-only" aria-live="polite">
        {isQuiet ? "" : words?.sentence}
      </p>
    </div>
  );
}
