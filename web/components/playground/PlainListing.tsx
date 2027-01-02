"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode, type RefObject } from "react";
import { drawnAs, KIND_CLASS, tokenizeLine, tokenizeLines } from "@/lib/asm/highlight-arm64";
import type { AssemblyError } from "@/lib/emulator/use-emulator";
import type { Goal, SheetFrame } from "@/components/playground/Sheet";

/** A row's height, `--row` in globals.css. */
export const ROW = 20;
/** How wide the column of the holes is. */
export const HOLE = 20;
// The numbers and the code draw a window around the scroll offset, not one row
// per line. A share link is allowed a 1 MB buffer, and 1 MB of bare newlines is
// a million lines, all committed in one render on a phone. 240 rows is 4800px,
// more than any screen shows at once, and the overscan keeps a flick from
// outrunning the scroll handler.
const WINDOW_ROWS = 240;
const OVERSCAN = 20;

export interface PlainListingProps {
  value: string;
  /** The line that runs next, counted from 1. */
  currentLine: number | null;
  breakpoints: Set<number>;
  onToggleBreakpoint: (line: number) => void;
  /** Only the hole sets a breakpoint: this stands for an editor that is on its way, and
   *  there the mouse selects a line by its number. */
  numbersSelect?: boolean;
  assemblyErrors?: AssemblyError[];
  /** Keep that line in view: off while a run drives and until the first step. */
  followCurrentLine?: boolean;
  /** The line Enter on the numbers is for. */
  keyLine: () => number;
  sheet?: SheetFrame;
  /** What scrolls. */
  boxRef: RefObject<HTMLDivElement | null>;
  /** The field over the letters, for a text that can be typed in. */
  children?: ReactNode;
}

/** What a text brings into view: what its sheet asks for, and without one the
 *  current line while that is followed. */
export function useGoal(sheet: SheetFrame | undefined, currentLine: number | null, isFollowed: boolean): Goal | null {
  const own = useMemo(() => (currentLine === null || !isFollowed ? null : { row: currentLine, foot: currentLine }), [currentLine, isFollowed]);
  return sheet ? sheet.goal : own;
}

/** The block comment still open after these lines, as tokenizeLine says it. Only a
 *  line with the next `/*` or its close can change it, so no other is tokenized. */
function commentAfter(lines: readonly string[]): string | undefined {
  let commentIn: string | undefined;
  for (const line of lines) {
    if (line.includes(commentIn === undefined ? "/*" : "*/")) commentIn = tokenizeLine(line, commentIn).commentIn;
  }
  return commentIn;
}

/** How many columns the widest line takes, so that only its own box scrolls the
 *  text sideways. A letter outside ASCII may be two wide. */
export function widest(lines: readonly string[]): number {
  let most = 0;
  for (const line of lines) {
    let columns = 0;
    for (const letter of line) columns += letter === "\t" ? 4 - (columns % 4) : letter > "~" ? 2 : 1;
    most = Math.max(most, columns);
  }
  return most;
}

const below = (rows: number) => `calc(${rows} * var(--high))`;

/** The wavy line under the word an error is about. The same text, unseen,
 *  holds its place, so tabs and wide characters move it as they move the code. */
function WrongWord({ text, error }: { text: string; error: AssemblyError }) {
  if (!error.mistake?.length) return null;
  const { column, length } = error.mistake;
  return (
    <span className="absolute left-0 text-transparent" style={{ top: below(error.line - 1) }}>
      {text.slice(0, column - 1)}
      <span className="squiggly-error underline decoration-pencil decoration-wavy decoration-1 underline-offset-2">
        {text.slice(column - 1, column - 1 + length)}
      </span>
    </span>
  );
}

/**
 * A program's text without Monaco, in one scroller with everything that stands
 * on its rows: the ruling, the holes and numbers, the machine code and the run.
 * They scroll as one thing, so none of them can trail another. The server draws
 * it too. Code is text in spans, so a program cannot inject markup.
 */
export function PlainListing({
  value,
  currentLine,
  breakpoints,
  onToggleBreakpoint,
  numbersSelect = false,
  assemblyErrors = [],
  followCurrentLine = true,
  keyLine,
  sheet,
  boxRef,
  children,
}: PlainListingProps) {
  const goal = useGoal(sheet, currentLine, followCurrentLine);
  const lines = useMemo(() => value.split("\n"), [value]);
  const columns = useMemo(() => widest(lines), [lines]);
  const opensAt = sheet?.opensAt ?? null;
  const [top, setTop] = useState(Math.max(0, (opensAt ?? 0) + OVERSCAN - WINDOW_ROWS));
  const first = Math.min(top, Math.max(0, lines.length - WINDOW_ROWS));
  const numbers = Array.from({ length: Math.min(WINDOW_ROWS, lines.length - first) }, (_, i) => first + i + 1);
  const wrong = new Set(assemblyErrors.map((error) => error.line));
  const marked = [...breakpoints].filter((line) => line <= lines.length).sort((a, b) => a - b);

  const onScroll = sheet?.onScroll;
  const scrolled = useCallback(
    (at: number) => {
      onScroll?.(at);
      setTop(Math.max(0, Math.floor(at / ROW / OVERSCAN) - 1) * OVERSCAN);
    },
    [onScroll],
  );

  // It opens where the text before it stood. One that the server moved up is
  // scrolled to the same place here.
  const topRef = sheet?.topRef;
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const top =
      topRef?.current ??
      (box.dataset.foot === undefined ? box.scrollTop : box.getBoundingClientRect().top - box.firstElementChild!.getBoundingClientRect().top);
    delete box.dataset.foot;
    if (box.scrollTop !== top) box.scrollTop = top;
    scrolled(box.scrollTop);
  }, [boxRef, topRef, scrolled]);

  // Follow the line the way Monaco's revealLine does: nearest, so the text moves
  // only as far as it must. The box's own scrollTop is written, since
  // scrollIntoView scrolls the page as well.
  useEffect(() => {
    const box = boxRef.current;
    if (!box || !goal) return;
    const at = (goal.row - 1) * ROW;
    if (at >= box.scrollTop && at + ROW <= box.scrollTop + box.clientHeight) return;
    box.scrollTop = Math.min(at, Math.max(box.scrollTop, goal.foot * ROW - box.clientHeight));
  }, [boxRef, goal]);

  // The numbers are one control, as tall as the program: a button per 20px line
  // was a target a fingertip could not hit reliably.
  const toggle = (event: MouseEvent<HTMLButtonElement>) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    if (numbersSelect && event.detail !== 0 && event.clientX - left > HOLE) return;
    const line = event.detail === 0 ? keyLine() : Math.floor((event.clientY - top) / ROW) + 1;
    if (line >= 1 && line <= lines.length) onToggleBreakpoint(line);
  };

  // Kept while the program is stepped, so a step draws one row or two and not all of them.
  const words = useMemo(
    () =>
      tokenizeLines(lines.slice(first, first + WINDOW_ROWS), commentAfter(lines.slice(0, first))).map((tokens) =>
        tokens.map((token, i) => (
          <span key={i} className={KIND_CLASS[drawnAs(token)]}>
            {token.text}
          </span>
        )),
      ),
    [lines, first],
  );
  const isTyped = children !== undefined;
  return (
    <div
      ref={boxRef}
      className="inner-scroll listing-scroll"
      data-foot={opensAt ?? undefined}
      style={{ "--foot": `${(opensAt ?? 0) * ROW}px` } as CSSProperties}
      onScroll={(event) => scrolled(event.currentTarget.scrollTop)}
    >
      <div
        className="listing-page"
        style={{ height: lines.length * ROW }}
      >
        {sheet?.behind}
        <button
          type="button"
          onClick={toggle}
          aria-label={`breakpoints${
            marked.length ? ` on line${marked.length > 1 ? "s" : ""} ${marked.join(", ")}` : ", none set"
          }: ${isTyped ? "tap a line number to set or clear one, or press Enter for the caret's line" : "press a line number to set or clear one"}`}
          className="listing-gutter focus-visible:-outline-offset-2"
          style={{ paddingTop: first * ROW }}
          data-holes={numbersSelect || undefined}
          data-walkthrough="gutter"
        >
          {numbers.map((n) => (
            <span
              key={n}
              aria-hidden="true"
              data-gutter-line={n}
              data-set={breakpoints.has(n) || undefined}
              data-lit={n === currentLine || undefined}
              data-wrong={wrong.has(n) || undefined}
            >
              {n}
            </span>
          ))}
        </button>
        {/* Arrow keys scroll the nearest box that can go their way, so this one
            takes the focus for both directions. */}
        <div className="listing-code focus-visible:-outline-offset-2" {...(isTyped ? {} : { role: "group", "aria-label": "program source", tabIndex: 0 })}>
          <div className="listing-source" data-typed={isTyped || undefined} style={{ "--columns": `${columns + 2}ch` } as CSSProperties}>
            <pre aria-hidden={isTyped || undefined} style={{ paddingTop: below(first) }}>
              {words.map((word, i) => (
                <div key={first + i} data-line={first + i + 1} data-current={first + i + 1 === currentLine || undefined}>
                  {word}
                </div>
              ))}
              {assemblyErrors
                .filter(({ line }) => line > first && line <= Math.min(first + WINDOW_ROWS, lines.length))
                .map((error) => (
                  <WrongWord key={error.line} text={lines[error.line - 1]} error={error} />
                ))}
            </pre>
            {children}
          </div>
        </div>
        {sheet?.over}
      </div>
    </div>
  );
}
