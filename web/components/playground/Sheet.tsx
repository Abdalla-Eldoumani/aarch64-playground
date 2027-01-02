"use client";

import { Suspense, useCallback, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ClipboardEvent, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ROW, widest } from "@/components/playground/PlainListing";
import { Grip, RunDrawing, type Picture } from "@/components/playground/RunDrawing";
import { StaticCodeView } from "@/components/playground/StaticCodeView";
import { StepSlider } from "@/components/playground/StepSlider";
import { tokenizeLine } from "@/lib/asm/highlight-arm64";
import type { RunPicture } from "@/lib/content/run-pictures";
import type { AssemblyError } from "@/lib/emulator/emulator-state";
import { COUNT } from "@/lib/emulator/format-steps";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";
import { useTouchText } from "@/lib/hooks/use-touch-text";
import { countLines, mainRow } from "@/lib/playground/file-map";
import { inRows, rowOfLine, seenLine, UNFOLDED, type Folds } from "@/lib/playground/folded-rows";
import { movedRows } from "@/lib/playground/moved-rows";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";
import { onceLifted } from "@/lib/playground/pointer-lift";
import type { DrawnRun } from "@/lib/run-drawing/positions";

/** A row to bring into view, where it is not, with the rows under it as far as
 *  `foot`. Each time one is asked for it is a new one, also for the same row. */
export interface Goal {
  row: number;
  foot: number;
}

/** What the program's text is told of the sheet it stands on, and what it tells back. */
export interface SheetFrame {
  /** The line that runs next, null for none. Where it is folded away, its heading. */
  lit: number | null;
  /** Where the run came to, at once, and not each row the pen goes through on its
   *  way there. Null while the sheet stays where the student has it. */
  goal: Goal | null;
  /** How far in the code starts, and how much of the text's right the drawing has, in pixels. */
  left: number;
  right: number;
  /** How much of it the values at the rows' ends can cover, where there is no room for
   *  the drawing: the widest of them, and the one on the caret's row. */
  beneath: number;
  beneathCaret: number;
  /** Called with how far down the text is scrolled, in the turn it moves. */
  onScroll: (top: number) => void;
  /** Where that is now: a text that takes another's place opens there. Null before the first one. */
  topRef: RefObject<number | null>;
  /** Called with the line the caret is on, and null when it leaves the text. */
  onCaret: (line: number | null) => void;
  /** Called by Monaco, which alone folds, with the lines it has folded away and the boxes it has between them. */
  onFold: (folds: Folds) => void;
  /** Set by Monaco, to be given the wheel over the drawing. */
  wheelRef: RefObject<((event: WheelEvent) => void) | null>;
  /** Called by Monaco once it can be written in, to take the plain copy's place.
   *  It does as soon as no press is under way, and goes on from what it is told. */
  takeOver: (goOn: (left: Handover) => void) => void;
  /** What a plain text has in its scroller, under its letters and over them.
   *  Monaco scrolls itself, and has them round it. */
  behind: ReactNode;
  over: ReactNode;
  /** The last row in sight where the text opens, null for one that opens at its top. */
  opensAt: number | null;
}

/** How the reader left the plain copy. */
interface Handover {
  hadFocus: boolean;
  /** Where they pressed it last, from the corner of the whole text. */
  press: { x: number; y: number } | null;
  /** What they typed there, which the copy cannot show, as Monaco's own commands. */
  typed: EditorCommand[];
}

interface EditorCommand {
  id: string;
  payload?: { text: string };
}

/** The keys besides the letters that are kept for the editor while it loads. */
const KEPT_KEYS: Record<string, EditorCommand> = {
  Enter: { id: "type", payload: { text: "\n" } },
  Backspace: { id: "deleteLeft" },
  Delete: { id: "deleteRight" },
  ArrowLeft: { id: "cursorLeft" },
  ArrowRight: { id: "cursorRight" },
  ArrowUp: { id: "cursorUp" },
  ArrowDown: { id: "cursorDown" },
  Home: { id: "cursorHome" },
  End: { id: "cursorEnd" },
};

function commandOf({ key, ctrlKey, metaKey, altKey, shiftKey }: KeyboardEvent): EditorCommand | null {
  // AltGr types letters with both of them down.
  const isPlain = ctrlKey === altKey && !metaKey;
  if (isPlain && [...key].length === 1) return { id: "type", payload: { text: key } };
  const kept = isPlain ? KEPT_KEYS[key] : undefined;
  if (kept) return shiftKey && kept.id.startsWith("cursor") ? { id: `${kept.id}Select` } : kept;
  return !altKey && key.toLowerCase() === "a" ? { id: "editor.action.selectAll" } : null;
}

interface SheetProps {
  run: PageRun;
  /** The student goes to a step of the run, on the timeline or the drawing. Where
   *  the run is not there yet, this is how to find the step once it is. */
  onGoTo: (step: number | (() => number | null)) => void;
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
  /** The text the run is of, where this one has changed since. */
  older?: string | null;
  /** This one was tried, and does not build. */
  isBroken?: boolean;
  /** The program was built with the typing, so its step is not said. */
  isQuiet?: boolean;
  /** The text and its marks, for the plain copy that stands here until the editor does. */
  source: string;
  breakpoints: Set<number>;
  onToggleBreakpoint: (line: number) => void;
  assemblyErrors?: AssemblyError[];
  /** The line that runs next is brought into view as the run comes to another one. */
  followCurrentLine?: boolean;
  /** What the sheet opened for, a text or the program of an Assemble: its first
   *  line, or the one that stops its build, comes into view for each new one. */
  opensFor?: unknown;
  /** The finished run of this text as the server drew it, while nobody has touched it. */
  picture?: RunPicture;
  /** What is written over a run that stands at its end (`RunPicture.note`). */
  note?: string;
  /** The reader has touched the program, so Monaco may load. */
  isAwake?: boolean;
  readOnly?: boolean;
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

/** How many rows under a program's first line are in sight where it opens. */
const AHEAD = 3;

/** The row the run stands at with the pen done, its last one where it is over. */
function goalRow(view: PageRunView, drawn: DrawnRun | null, currentLine: number | null): number | null {
  const shown = view.step ?? view.shown;
  const next = litRow({ ...view, shown }, drawn, currentLine);
  return next ?? (drawn && shown === view.run?.recording.total ? drawn.rows[drawn.count - 1] || null : null);
}

const lineAt = (text: string, row: number) => text.split("\n")[row - 1];
/** How many columns of a line its instruction takes: a value at the row's end can have the rest. */
const instructionEnd = (line: string) =>
  widest([tokenizeLine(line).tokens.map(({ text, kind }) => (kind === "comment" ? "" : text)).join("").trimEnd()]);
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

/** How much of a row's end these can cover: letters of 14 px are 0.62 of that wide at
 *  most, with 16 px round them and 10 for the caret. */
const coveredBy = (values: RunPicture["values"]) =>
  values.length > 0 ? 26 + Math.ceil(8.7 * Math.max(...values.map(([, label]) => label.length))) : 0;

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
  onGoTo,
  files,
  rowOf,
  codes,
  keepsCodes = false,
  currentLine,
  older = null,
  isBroken = false,
  isQuiet = false,
  source,
  breakpoints,
  onToggleBreakpoint,
  assemblyErrors,
  followCurrentLine = false,
  opensFor = null,
  picture,
  note,
  isAwake = true,
  readOnly = false,
  children,
}: SheetProps) {
  const view = useSyncExternalStore(run.subscribe, run.read, run.read);
  const { lib, shown, isMoving } = view;
  // A program that takes the terminal over is not drawn: its sheet is code only.
  const isDrawn = view.run !== null && view.run.recording.end !== "terminal";
  const built = useMemo(() => (lib && view.run && isDrawn ? lib.drawnRun(view.run, rowOf) : null), [lib, view.run, isDrawn, rowOf]);
  const words = useMemo(() => wordsOf(view), [view]);
  const atRest = built ? undefined : picture;

  const isTouched = useTouchText();
  const [hasMonaco, setHasMonaco] = useState(false);
  const isPlain = !children || isTouched || !hasMonaco;
  const [folds, onFold] = useState(UNFOLDED);
  if (hasMonaco && (!children || isTouched)) {
    setHasMonaco(false);
    onFold(UNFOLDED);
  }

  // The rows are those of the text that was built. While the student types on, what
  // stands on them goes with its line.
  const [typed, setTyped] = useState({ older, source, rows: null as number[] | null });
  if (typed.older !== older || typed.source !== source) {
    const rows = older === null ? null : typed.older === older ? movedRows(typed.rows, typed.source, source) : movedRows(null, older, source);
    setTyped({ older, source, rows });
  }
  const { rows } = typed;
  const now = (row: number | null) => (row && rows ? rows[row - 1] || null : row || null);
  const unfolded = useMemo(
    () => (built && rows ? { ...built, rows: built.rows.map((row) => (row ? (rows[row - 1] ?? 0) : 0)) } : built),
    [built, rows],
  );
  // What is folded away is drawn along its heading, without its values.
  const drawn = useMemo(() => {
    if (!unfolded || folds.length === 0) return unfolded;
    const isSeen = (i: number) => seenLine(folds, unfolded.rows[i]) === unfolded.rows[i];
    return { ...unfolded, rows: unfolded.rows.map((line) => rowOfLine(folds, line)), label: (i: number) => (isSeen(i) ? unfolded.label(i) : "") };
  }, [unfolded, folds]);
  const lineCodes = useMemo(() => {
    if (!rows || !codes) return codes;
    const moved: string[] = [];
    rows.forEach((row, i) => row && (moved[row - 1] = codes[i] ?? ""));
    return Array.from(moved, (code) => code ?? "");
  }, [codes, rows]);
  const next = atRest ? null : litRow(view, built, currentLine);
  // A line that was rewritten into one that does not build is not the one that runs next.
  const isGone = isBroken && next !== null && older !== null && lineAt(older, next) !== lineAt(source, now(next) ?? 0);
  const lit = isGone ? null : now(next);
  const bandRow = lit && rowOfLine(folds, lit);
  // Where one of these changes the band's line has moved, and the band goes there at once.
  const by = (lit ?? 0) - (next ?? 0);
  const [moved, setMoved] = useState({ run: view.run, by, folds, times: 0 });
  if (moved.run !== view.run || moved.by !== by || moved.folds !== folds) setMoved({ run: view.run, by, folds, times: moved.times + 1 });

  // Asked for again for another step and another program, and not for a line that
  // was typed above it.
  const count = useMemo(() => countLines(source), [source]);
  const at = atRest ? null : (goalRow(view, built, currentLine) ?? (opensFor ? (assemblyErrors?.[0]?.line ?? mainRow(source)) : null));
  const goalFor = followCurrentLine ? (view.run ?? true) : opensFor;
  const goalNow = (): Goal | null => {
    const row = goalFor ? now(at) : null;
    return row === null ? null : { row, foot: followCurrentLine ? row : Math.min(count, row + AHEAD) };
  };
  const [came, setCame] = useState(() => ({ at, of: goalFor, rowOf, goal: goalNow() }));
  const isElsewhere = at !== null && (came.at !== at || (followCurrentLine && came.rowOf !== rowOf));
  if (isElsewhere || came.of !== goalFor) setCame({ at, of: goalFor, rowOf, goal: goalNow() });
  const { goal } = came;
  const [opensAt] = useState(picture ? count - Number(source.endsWith("\n")) : (goal?.foot ?? null));

  const [stored, store] = useStoredSetting(CODES_KEY, (raw) => raw);
  const [own, setOwn] = useState(false);
  const showsCodes = lineCodes !== undefined && (!keepsCodes ? own : stored === null ? isWide() : stored === "1");
  const toggleCodes = () => (keepsCodes ? store(showsCodes ? "0" : "1") : setOwn(!showsCodes));

  // The stylesheet says where the code starts and ends. On a narrow sheet it has
  // all of the width, and the drawing's box measures 0. The server's picture
  // needs none of it, and a page of frames is not laid out once for each.
  const body = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const topRef = useRef<number | null>(null);
  const [size, setSize] = useState({ left: 0, right: 0, width: 0, height: 0, strip: 0 });
  // The line that stays in sight when the sheet gets lower, and the row it is on.
  const keepRef = useRef<{ line: number; row: number } | null>(null);
  const heightRef = useRef(0);
  // The column of the numbers grows with their digits.
  const digits = String(count).length;
  useLayoutEffect(() => {
    const element = body.current;
    if (!element) return;
    const keep = () => {
      const [height, kept, top] = [heightRef.current, keepRef.current, topRef.current ?? 0];
      heightRef.current = element.clientHeight;
      const middle = ((kept?.row ?? 0) - 0.5) * ROW;
      if (kept && heightRef.current < height && middle > top && middle < top + height) setCame((was) => ({ ...was, goal: { row: kept.line, foot: kept.line } }));
    };
    const measure = () => {
      keep();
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
    if (isAwake) measure();
    if (typeof ResizeObserver === "undefined") return;
    // In a task of its own, as the memory view does: React can answer a set state
    // with work that waits, and WebKit reports that inside the observer's call as a loop.
    let measuring: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(measuring);
      measuring = setTimeout(isAwake ? measure : keep);
    });
    observer.observe(element);
    if (strip.current) observer.observe(strip.current);
    return () => {
      observer.disconnect();
      clearTimeout(measuring);
    };
  }, [showsCodes, isPlain, isAwake, digits]);

  const ruling = useRef<HTMLDivElement>(null);
  const behind = useRef<HTMLDivElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const last = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef(() => {});
  const wheelRef = useRef<((event: WheelEvent) => void) | null>(null);
  // Monaco is under the glass, not around it, so it is handed the wheel. Not by
  // React, whose own wheel listeners cannot hold the page still.
  const glassRef = useCallback((glass: HTMLDivElement | null) => {
    const onWheel = (event: WheelEvent) => wheelRef.current?.(event);
    glass?.addEventListener("wheel", onWheel, { passive: false });
    return () => glass?.removeEventListener("wheel", onWheel);
  }, []);
  const press = useRef<Handover["press"]>(null);
  const keys = useRef<EditorCommand[]>([]);
  const still = useRef<HTMLDivElement>(null);
  // They are for the text they were typed on.
  useLayoutEffect(() => {
    keys.current = [];
  }, [source]);
  const canType = children !== undefined && !readOnly && !isTouched;
  const keep = (event: KeyboardEvent | ClipboardEvent, command: EditorCommand | null) => {
    if (!command || !canType || event.defaultPrevented || (event.target as Element).closest("button")) return;
    // Until a caret has been put somewhere, these keys scroll the text.
    if (command.id.startsWith("cursor") && !press.current && keys.current.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    keys.current.push(command);
  };
  const moveLayers = useCallback(() => {
    // In a plain text they are in what scrolls.
    const moved = isPlain ? 0 : (topRef.current ?? 0);
    if (ruling.current) ruling.current.style.backgroundPositionY = `${-moved}px`;
    for (const layer of [behind, over, last]) if (layer.current) layer.current.style.transform = `translateY(${-moved}px)`;
  }, [isPlain]);
  const onScroll = useCallback(
    (top: number) => {
      topRef.current = top;
      moveLayers();
      scrolledRef.current();
    },
    [moveLayers],
  );
  // After each render: a layer that has just come in was not there when the text was scrolled.
  useLayoutEffect(moveLayers);
  const takeOver = useCallback((goOn: (left: Handover) => void) => {
    // All in one turn, so that no press and no key comes between: the copy goes, and only
    // then is a place on the sheet one of Monaco's. React does not do that in an effect,
    // where this is asked for.
    queueMicrotask(() =>
      onceLifted(() => {
        const hadFocus = still.current?.contains(document.activeElement) ?? false;
        flushSync(() => setHasMonaco(true));
        goOn({ hadFocus, press: press.current, typed: keys.current.splice(0) });
      }),
    );
  }, []);
  const [caret, onCaret] = useState<number | null>(null);
  // Not away from the caret, when the keys of a phone come up.
  useLayoutEffect(() => {
    const line = isTouched && caret !== null ? null : (lit ?? now(at));
    keepRef.current = line ? { line, row: rowOfLine(folds, line) } : null;
  });

  const { left, right, width } = size;
  const values = useMemo(
    () => (unfolded ? (width === 0 ? lastValues(view, unfolded).filter(([line]) => seenLine(folds, line) === line) : []) : (atRest?.values ?? [])),
    [unfolded, width, view, atRest, folds],
  );
  const ends = useMemo(() => {
    const lines = source.split("\n");
    return values.map(([line]) => instructionEnd(lines[line - 1] ?? ""));
  }, [values, source]);
  const beneath = coveredBy(values);
  const beneathCaret = coveredBy(values.filter(([line]) => line === caret));
  const rowCodes = lineCodes && inRows(folds, lineCodes, "");
  const pictured: Picture = { lib, drawn, done: shown, isMoving };
  /** The step under a place on the drawing or the timeline, null where no run is drawn yet. */
  const stepUnder = (on: "drawing" | "timeline", x: number): number | null => {
    const { lib, run: trace, shown } = run.read();
    if (!lib || !trace) return null;
    const of = drawn ?? lib.drawnRun(trace);
    if (on === "timeline") return lib.timelineOf(of, Math.floor(strip.current?.getBoundingClientRect().width ?? 0)).doneAt(x);
    return lib.doneAt(of, lib.placeOf(of, box.current?.offsetWidth ?? 0, lib.newest(of, shown)), x);
  };
  const goTo = (on: "drawing" | "timeline", x: number) => onGoTo(stepUnder(on, x) ?? (() => stepUnder(on, x)));
  const under = (
    <>
      <div ref={ruling} className="ruled listing-ruling" aria-hidden="true" />
      <div ref={behind} className="listing-rows" aria-hidden="true">
        {/* It slides for a step or a jump. With the pen it stands on the pen's own
            line, and another one takes its place where the pen sets out and stops, and
            where its line is moved. */}
        {bandRow !== null && <div key={`${isMoving} ${moved.times}`} className="listing-band" data-penned={isMoving || undefined} style={{ transform: rowAt(bandRow) }} />}
      </div>
    </>
  );
  const above = (
    <>
      {/* Over Monaco's margin, where a press would fold the line. */}
      <div ref={glassRef} className="listing-codes" aria-hidden="true" hidden={!showsCodes} onMouseDown={(event) => event.preventDefault()}>
        <div ref={over} className="listing-rows">
          {bandRow !== null && <span className="listing-lit" style={{ transform: rowAt(bandRow) }}>{rowCodes?.[bandRow - 1]}</span>}
          {showsCodes && <pre>{rowCodes?.map((code, i) => (i + 1 === bandRow ? "" : code)).join("\n")}</pre>}
        </div>
      </div>
      <div ref={box} className="listing-drawing">
        {drawn && width > 0 && (
          <RunDrawing {...pictured} width={width} height={size.height} page={isPlain ? count * ROW : 0} topRef={topRef} scrolledRef={scrolledRef} />
        )}
        {atRest && <div className="listing-picture" dangerouslySetInnerHTML={{ __html: atRest.drawing }} />}
        {note && !isMoving && <div dangerouslySetInnerHTML={{ __html: note }} />}
        {(drawn || atRest) && <Grip ref={glassRef} className="listing-glass" onMove={(x) => goTo("drawing", x)} />}
      </div>
      {values.length > 0 && (
        <div ref={last} className="listing-rows listing-values" aria-hidden="true">
          {values.map(([line, label], i) => {
            const row = rowOfLine(folds, line);
            return (
              <span
                key={line}
                data-lit={row === bandRow || undefined}
                data-barred={Math.floor((row - 1) / 3) % 2 === 0 || undefined}
                data-caret={line === caret || undefined}
                style={{ top: (row - 1) * ROW, "--letters-of": label.length, "--ends": ends[i] } as CSSProperties}
              >
                {label}
              </span>
            );
          })}
        </div>
      )}
    </>
  );
  const frame: SheetFrame = { lit: lit && seenLine(folds, lit), goal, left, right, beneath, beneathCaret, onScroll, topRef, onCaret, onFold, wheelRef, takeOver, behind: under, over: above, opensAt };
  const copy = (
    <div
      ref={still}
      className="contents"
      onPointerDownCapture={(event: PointerEvent) => {
        const { left, top } = body.current!.getBoundingClientRect();
        press.current = { x: event.clientX - left, y: event.clientY - top + (topRef.current ?? 0) };
      }}
      onKeyDown={(event) => keep(event, commandOf(event))}
      onPaste={(event) => keep(event, { id: "paste", payload: { text: event.clipboardData.getData("text/plain") } })}
    >
      <StaticCodeView
        value={source}
        currentLine={lit}
        breakpoints={breakpoints}
        onToggleBreakpoint={onToggleBreakpoint}
        numbersSelect={children !== undefined && !isTouched}
        assemblyErrors={assemblyErrors}
        sheet={frame}
      />
    </div>
  );
  return (
    <div className="listing">
      <div className="listing-in" data-codes={showsCodes || undefined} data-bare={(view.run !== null && !isDrawn) || undefined} style={{ "--digits": digits, "--beneath": `${beneath}px`, "--beneath-caret": `${beneathCaret}px` } as CSSProperties}>
        <div className="listing-line">
          <div className="listing-files">{files}</div>
          <div className="listing-tools">
            {codes && (
              <button type="button" role="switch" aria-checked={showsCodes} className="listing-switch" onClick={toggleCodes}>
                Machine code
              </button>
            )}
            <div ref={strip} className="listing-timeline">
              {drawn && words && size.strip > 0 && <StepSlider {...pictured} {...words} drawn={drawn} width={size.strip} onGoTo={onGoTo} />}
              {atRest && <div className="listing-strip" aria-hidden="true" dangerouslySetInnerHTML={{ __html: atRest.timeline }} />}
              {(drawn || atRest) && (
                <Grip
                  className="listing-grip"
                  onPress={() => strip.current?.querySelector("input")?.focus({ preventScroll: true })}
                  onMove={(x) => goTo("timeline", x)}
                />
              )}
            </div>
          </div>
        </div>
        <div ref={body} className="listing-body" data-ahead={isBroken || undefined}>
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
