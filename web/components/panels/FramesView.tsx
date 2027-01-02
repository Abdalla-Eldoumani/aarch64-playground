"use client";

import { useContext, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import { drawCalls } from "@/lib/emulator/call-tree";
import { formatWord32 } from "@/lib/emulator/format-hex";
import { calleeCards, plain, returnCard, writeCards, writtenSlots, type Card } from "@/lib/emulator/frame-cards";
import {
  decodeFrameLayout,
  decodeFrames,
  drawFrames,
  rangesToRead,
  typed,
  wordAt,
  type StackBox,
  type StackBytes,
} from "@/lib/emulator/stack-frames";
import { CallTree } from "@/components/panels/CallTree";
import { FrameSlot } from "@/components/panels/FrameSlot";
import { PointerContext } from "@/components/panels/slot-pointer";

type FramesViewProps = Pick<
  EmulatorState,
  | "frames"
  | "frameLayout"
  | "registers"
  | "sp"
  | "pc"
  | "getMemory"
  | "dirtyAddrs"
  | "memoryRegions"
  | "lineLabel"
  | "programLoaded"
> &
  Partial<Pick<EmulatorState, "programLines" | "noteRows" | "readMemory" | "errorCard">> & {
    running: boolean;
    /** The calls made so far: over the frames once there are two, or in place of them. */
    calls?: "above" | "alone";
    /** The page says each step in a sentence, and so its call or return. */
    isTold?: boolean;
  };

// The cards' inputs before a program has run: an embed's idle stack side.
const NO_LINES: EmulatorState["programLines"] = { linePlace: () => null, lineAddr: () => null };
const NO_ROWS: number[] = [];

// The card events said, per program load, outside any one view, so a view
// mounted again (the memory tab and back, a phone's chip press) or Back onto
// a step says none of them twice. Every assemble hands the view a new layout
// object, so a reset, an edit or a run from the start, each of which
// assembles again, starts a new set.
const saidPerLoad = new WeakMap<object, Set<string>>();

/** Scrolls `box` the least that shows its content from `top` to `bottom`,
 *  or that span's low end when it is taller than the box. */
function showSpan(box: HTMLElement, top: number, bottom: number) {
  if (bottom - top > box.clientHeight || bottom > box.scrollTop + box.clientHeight) {
    box.scrollTop = bottom - box.clientHeight;
  } else if (top < box.scrollTop) box.scrollTop = top;
}

/** "fp and sp point here", said of the frame that they point into, or "". */
function here(boxes: readonly StackBox[]): string {
  const marks = boxes.flatMap((box) => (box.marker ? box.marker.split(", ") : [])).sort();
  return marks.length > 0 ? `${marks.join(" and ")} ${marks.length > 1 ? "point" : "points"} here` : "";
}

/**
 * Each call's frame as the course draws it, main first and the innermost
 * call last, the high address on top: a row per saved register, local and
 * gap, with its offset from fp, and where sp and fp point. What the last step
 * wrote is on the marker. Nothing moves while a program steps: growth is new
 * rows and the marks moving.
 */
export function FramesView({
  frames,
  frameLayout,
  registers,
  sp,
  pc,
  getMemory,
  dirtyAddrs,
  memoryRegions,
  lineLabel,
  programLines = NO_LINES,
  noteRows = NO_ROWS,
  readMemory,
  errorCard = null,
  programLoaded,
  running,
  calls,
  isTold = false,
}: FramesViewProps) {
  const snapshot = useMemo(() => (frames ? decodeFrames(frames) : null), [frames]);
  const layout = useMemo(() => (frameLayout ? decodeFrameLayout(frameLayout) : null), [frameLayout]);
  const spValue = parseInt(sp, 16) || 0;
  const fpValue = parseInt(registers[29] ?? "", 16) || 0;
  const memory = snapshot ? rangesToRead(snapshot).map(([addr, len]) => ({ addr, bytes: getMemory(addr, len) })) : [];
  const stack = snapshot
    ? drawFrames({
        snapshot,
        layout,
        sp: spValue,
        fp: fpValue,
        pc,
        memory,
        written: dirtyAddrs,
        regions: memoryRegions,
        lineLabel,
      })
    : null;
  const tree = useMemo(
    () => (calls && frames ? drawCalls(frames, layout, memoryRegions) : null),
    [calls, frames, layout, memoryRegions],
  );
  // A write card quotes the slot's new word as the machine holds it: the
  // bytes above come from the panel cache, which answers zeros until its own
  // read lands, and a card worded from those was painted and said twice.
  const [slotWords, setSlotWords] = useState<{ frames: readonly number[]; bytes: StackBytes[] } | null>(null);
  useEffect(() => {
    const slots = snapshot ? writtenSlots(snapshot) : [];
    if (!frames || !readMemory || slots.length === 0) return;
    let live = true;
    Promise.all(slots.map(({ addr }) => readMemory(addr, 8))).then(
      (read) => {
        if (live) setSlotWords({ frames, bytes: slots.map(({ addr }, i) => ({ addr, bytes: read[i] })) });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [frames, snapshot, readMemory]);
  const written = slotWords?.frames === frames ? slotWords.bytes : [];

  // The slot a register's pointer chip names, marked with the register while
  // the chip is under the mouse or focus or after a press.
  const pointed = useContext(PointerContext)?.pointed ?? null;
  const litAt = pointed ? parseInt(registers[pointed.reg] ?? "", 16) : NaN;
  // What went wrong, under the frames: a write over a caller's saved fp or
  // lr at the step that made it, a return that went to no caller or past its
  // own caller from then on, and a caller reading x19 to x28 a call left
  // changed at the step it read.
  const context = snapshot && { ...programLines, snapshot, layout };
  const ret = context && returnCard(context, BigInt(registers[30] ?? 0));
  const cards: Card[] = context
    ? [
        ...writeCards(context, (addr) => wordAt(written, addr)),
        ...(ret ? [ret] : []),
        ...calleeCards(noteRows, programLines, frameLayout),
      ]
    : [];

  // A call or a return is said once, after the step that made it; a run
  // says nothing, and neither does its stop. Back undoes one step, so it
  // says the call or return it took back; a reset or a new program moves
  // the machine further than that and says nothing. What was said belongs to
  // the load it was said on: after a new one, or a reset, the words go.
  const [mountKey] = useState(() => ({}));
  const loadKey = frameLayout ?? mountKey;
  const depth = stack?.depth ?? 0;
  const step = snapshot?.step ?? 0;
  const innermost = stack?.frames[stack.frames.length - 1]?.name ?? "";
  const [seen, setSeen] = useState({ depth, innermost, running, step });
  const [said, setSaid] = useState({ text: "", count: 0, load: loadKey });
  if (seen.depth !== depth || seen.running !== running || seen.step !== step) {
    setSeen({ depth, innermost, running, step });
    const back = step === seen.step - 1;
    if (!isTold && depth !== seen.depth && !running && !seen.running && depth > 0 && seen.depth > 0 && (back || step > seen.step)) {
      const text =
        depth > seen.depth
          ? back
            ? `back inside ${innermost}`
            : `${innermost} called`
          : back
            ? `back before the call to ${seen.innermost}`
            : // With the calls listed, the value the call left, read as w0
              // or x0 the way it was last written, as the list reads it.
              `${seen.innermost} returned${tree ? ` ${typed(BigInt(registers[0] || 0), tree.x0Width, false, memoryRegions).value}` : ""}`;
      setSaid((prev) => ({ text, count: prev.count + 1, load: loadKey }));
    }
  }
  // A card is said once per program load, without the backticks that mark
  // its code, when its event first shows at a stop: after a step, and when a
  // run stops however it stopped (a breakpoint, a goal, a pause, a fault);
  // never while a run goes, and not when the run row's alert carries the
  // same card. Its event counts as said either way, once the stop renders.
  const cardKey = cards.map((card) => card.event).join("\n");
  const unsaid = running ? [] : cards.filter((card) => !saidPerLoad.get(loadKey)?.has(card.event));
  const unsaidKey = unsaid.map((card) => card.event).join("\n");
  const [lastUnsaid, setLastUnsaid] = useState("");
  if (unsaidKey !== lastUnsaid) {
    setLastUnsaid(unsaidKey);
    const spoken = unsaid.filter((card) => card.event !== errorCard?.event);
    if (spoken.length > 0) setSaid((prev) => ({ text: spoken.map(plain).join(" "), count: prev.count + 1, load: loadKey }));
  }
  useEffect(() => {
    if (unsaid.length === 0) return;
    let heard = saidPerLoad.get(loadKey);
    if (!heard) saidPerLoad.set(loadKey, (heard = new Set()));
    for (const card of unsaid) heard.add(card.event);
  });

  // While stepping, what the step wrote stays in view (a write over a
  // caller's frame is the bug to see), with the rest of its call and the
  // innermost one when they fit, else that one's first line, else its own
  // (.frame-head, which stays at the top of the box while rows go past it).
  // Where nothing was written it is the innermost call: the nearest edge, or
  // the low end, where sp is, of anything taller than the box. The cards come
  // along when they fit beside it, and stay a scroll away when not. Written to
  // this box alone, so the page never scrolls under the reader. A rotation or
  // a resize of the window or the pane brings it back the same way.
  // A pressed pointer chip's slot holds the view instead, until the machine
  // next moves.
  const boxRef = useRef<HTMLDivElement>(null);
  const innermostRef = useRef<HTMLLIElement>(null);
  const slotHeld = useRef(false);
  const reveal = useEffectEvent(() => {
    const box = boxRef.current;
    const part = box?.parentElement;
    if (!box || !part || running) return;
    // In a low part the calls and the frames flow as one, and the part scrolls.
    const scroller = getComputedStyle(part).overflowY === "auto" ? part : box;
    const above = scroller === box ? 0 : box.offsetTop;
    // The list of calls scrolls on its own in a tall one, its current call
    // kept in sight. It is a tab stop only while it scrolls, so keys reach a
    // list that needs them and a list that flows adds no empty stop.
    const list = part.querySelector<HTMLElement>("[data-calls]");
    if (list && list.scrollHeight > list.clientHeight) list.tabIndex = 0;
    else if (list) {
      // A list that stops scrolling under the keyboard (a zoom, a rotation)
      // hands its focus to the frames box, or the focus falls to the page.
      if (document.activeElement === list) box.focus({ preventScroll: true });
      list.removeAttribute("tabindex");
    }
    const current = list?.querySelector<HTMLElement>("[data-current]");
    if (list && current) showSpan(list, current.offsetTop, current.offsetTop + current.offsetHeight);
    type Span = [top: number, bottom: number];
    const callOf = (el: HTMLElement) => el.closest<HTMLElement>("[data-call]") ?? el;
    const headOf = (call: HTMLElement) => call.querySelector<HTMLElement>(".frame-head")?.offsetHeight ?? 0;
    const whole = (el: HTMLElement): Span => [el.offsetTop, el.offsetTop + el.offsetHeight];
    // A slot with room over it for its call's first line.
    const slot = (el: HTMLElement): Span => [Math.max(el.offsetTop - headOf(callOf(el)), callOf(el).offsetTop), whole(el)[1]];
    const lit = slotHeld.current ? box.querySelector<HTMLElement>("[data-lit]") : null;
    const wrote = Array.from(box.querySelectorAll<HTMLElement>("[data-wrote]"));
    const slots = wrote.map(slot);
    const calls = wrote.map(callOf).map(whole);
    const now = innermostRef.current;
    const cards = box.querySelector<HTMLElement>("[data-cards]");
    const anchors: Span[][] = now ? [[...calls, whole(now)], [...slots, [now.offsetTop, now.offsetTop + headOf(now)]], calls, slots] : [calls, slots];
    if (wrote.length === 0) anchors.splice(now ? 1 : 0);
    const tries = cards ? [...anchors.map((spans) => [...spans, whole(cards)]), ...anchors] : anchors;
    // With no call drawn, the cards alone.
    if (tries.length === 0 && cards) tries.push([whole(cards)]);
    if (lit) tries.splice(0, tries.length, [slot(lit)]);
    if (tries.length === 0) return;
    const spans = tries.map((parts): Span => [Math.min(...parts.map(([t]) => t)), Math.max(...parts.map(([, b]) => b))]);
    const [top, bottom] = spans.find(([t, b]) => b - t <= scroller.clientHeight) ?? spans[spans.length - 1];
    showSpan(scroller, top + above, bottom + above);
    // Where that leaves a part of the list of calls over the frames, it makes way for them.
    const first = above + (box.querySelector<HTMLElement>("[data-call]")?.offsetTop ?? 0) - 8;
    if (scroller === part && scroller.scrollTop > 0 && scroller.scrollTop < first) scroller.scrollTop = first;
  });
  // Only the machine moving lets a held slot go: a write card whose word
  // lands after the press leaves it held.
  useEffect(() => {
    slotHeld.current = false;
  }, [frames, running]);
  useEffect(() => {
    reveal();
  }, [frames, cardKey, running, calls]);
  useEffect(() => {
    const box = boxRef.current;
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => reveal());
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  // A chip pressed in a pane this view replaced took the focus with it, so
  // the focus comes here, where the slot is.
  const revealSlot = useEffectEvent(() => {
    if (running) return;
    slotHeld.current = true;
    reveal();
    const active = document.activeElement;
    if (!active || active === document.body) boxRef.current?.focus({ preventScroll: true });
  });
  const asked = pointed?.reveal ?? 0;
  useEffect(() => {
    if (asked) revealSlot();
  }, [asked]);

  const isBeforeMain = step === 0 && stack?.frames.length === 1 && stack.frames[0].boxes.length === 0;
  const idle = !programLoaded
    ? "Step through the program to watch each call's frame being built."
    : !stack
      ? "The emulator loaded here cannot draw stack frames."
      : stack.frames.length === 0 || isBeforeMain
        ? "A frame appears here when a function makes one with stp."
        : null;
  // main alone says nothing that its frame does not.
  const hasCalls = tree !== null && (tree.hidden !== null || tree.rows.length + (tree.rows[0]?.children.length ?? 0) > 1);
  const isAlone = calls === "alone";

  return (
    <div className="stack-part inner-scroll">
      {/* Still there once main has returned and no frame is left. */}
      {programLoaded && tree && !isAlone && hasCalls && (
        <div className="stack-calls">
          <p className="text-label font-semibold text-soft">Calls so far</p>
          <CallTree calls={tree} over={idle ? "words" : "frames"} />
        </div>
      )}
      <div ref={boxRef} role="group" aria-label="stack frames" tabIndex={0} className="stack-frames inner-scroll focus-visible:-outline-offset-2">
        {isAlone ? (
          programLoaded && tree ? (
            <CallTree calls={tree} over={null} />
          ) : (
            <p className="text-code text-soft">
              {programLoaded ? "The emulator loaded here cannot list the calls." : "The calls are listed here as the program makes them."}
            </p>
          )
        ) : idle || !stack ? (
          <p className="text-code text-soft">{idle}</p>
        ) : (
          // In a wide pane a value must not stand far from its name. In a low one
          // the frames can have it to themselves, with the calls over its edge.
          <ol aria-label="calls, main first" className="max-w-[30rem] [@container(height<220px)]:min-h-[calc(100cqh-22px)]">
            {stack.frames.map((frame, i) => (
              <li
                key={frame.index}
                ref={i === stack.frames.length - 1 ? innermostRef : undefined}
                data-call=""
                className="mt-2 first:mt-0"
              >
                {/* A call with no frame of its own has no box either. */}
                <div className={frame.boxes.length === 0 ? "" : `frame ${i === stack.frames.length - 1 ? "frame-now" : ""}`}>
                  <p className="frame-head">
                    <span>
                      <span>{frame.name}</span>, {frame.bytes} bytes
                    </span>
                    {frame.from && <small> {frame.from}</small>}
                    {/* The rows say it too; a call's own line has no room for both. */}
                    {!frame.from && here(frame.boxes) && <small> {here(frame.boxes)}</small>}
                  </p>
                  {frame.state && <p className="text-number leading-[18px] text-ink">{frame.state}</p>}
                  {frame.boxes.length > 0 && (
                    <ul aria-label={`${frame.name}'s frame, high address first`}>
                      {frame.boxes.map((box) => {
                        const lit = litAt >= box.addr && litAt < box.addr + box.size;
                        return (
                          <FrameSlot
                            key={box.addr}
                            data-wrote={box.wrote || undefined}
                            data-lit={lit || undefined}
                            title={`${formatWord32(box.addr)}: ${box.detail}`}
                            offset={box.offset}
                            label={box.label}
                            value={box.value}
                            sort={box.sort}
                            marker={[box.marker, lit && `x${pointed?.reg}`].filter(Boolean).join(", ")}
                            isOverwritten={box.overwritten}
                            isNew={box.wrote}
                          />
                        );
                      })}
                    </ul>
                  )}
                </div>
                {i === 0 && stack.folded && <p className="mt-2 text-label text-soft">{stack.folded}</p>}
              </li>
            ))}
          </ol>
        )}
        {stack?.untracked && !isAlone && <p className="mt-2 text-label text-soft">{stack.untracked}</p>}
        {cards.length > 0 && (
          <ul data-cards="" aria-label="what went wrong" className="mt-2">
            {cards.map((card, i) => (
              <li key={i} className="mt-1.5 flex gap-1.5 text-label text-pencil first:mt-0">
                <svg
                  aria-hidden="true"
                  viewBox="0 0 16 16"
                  className="mt-px h-4 w-4 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M8 1.75 15 14.25H1Z" strokeLinejoin="round" />
                  <path d="M8 6v4M8 11.75v.5" strokeLinecap="round" />
                </svg>
                {/* Backticks mark an instruction as written. */}
                <span className="min-w-0 break-words">
                  {card.text.split("`").map((part, k) => (k % 2 ? <code key={k} className="font-listing text-value">{part}</code> : part))}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p role="status" className="sr-only">
          {said.load === loadKey && programLoaded ? said.text : ""}
          {said.count % 2 ? " " : ""}
        </p>
      </div>
    </div>
  );
}
