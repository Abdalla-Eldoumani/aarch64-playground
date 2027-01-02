"use client";

import { useEffect, useMemo, useState } from "react";
import { ErrorBoundary } from "@/components/ui/ErrorBoundary";
import { callCard, spokenCard, type CallCard as Card } from "@/lib/emulator/call-cards";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import { frameBoxes } from "@/lib/emulator/frame-boxes";

export type CallCardProps = Pick<
  EmulatorState,
  "callCard" | "frames" | "frameLayout" | "registers" | "sp" | "pc" | "memoryRegions" | "lineLabel" | "isRunning"
> & {
  /** The card shown, and not said, while the last step ran no call. */
  resting?: Card | null;
  /** On the playground's desk: always a column of its own beside the output. A
   *  frame places its card by the room there is (`.embed-call` in globals.css). */
  isBeside?: boolean;
};

// The calls said, per program load, outside any one card, so a console
// mounted again (a phone's pane switch) or Back onto the call says none of
// them twice. Every assemble hands over a new layout object, so a reset or
// an edit starts a new set.
const saidPerLoad = new WeakMap<object, Set<string>>();

/** In a sentence of the card (call-cards.ts): a value, and the code's own names. */
const VALUE = /"(?:\\.|[^"\\])*"|(?<=(?:printed|stored|returned|read|for) )(?!nothing|only|\d+ char)\S+?(?=[\s,:]|$)|(?<=\bis )0x\S+/;
const NAME = /%\S+|(?<=(?:at|from|in) )(?!the )[\w.$]+/;
const PARTS = new RegExp(`(${VALUE.source})|(${NAME.source})`);

/** The sentence with its values in the pen and its names as the listing has them. */
const inHands = (sentence: string) =>
  sentence.split(PARTS).map((part, i) =>
    part === undefined || i % 3 === 0 ? part : (
      <span key={i} className={i % 3 === 1 ? "font-pen text-body leading-5 text-pen" : `font-listing ${part.startsWith("%") ? "" : "font-semibold"}`}>
        {part}
      </span>
    ),
  );

/**
 * What the printf or scanf call the last step ran did, with the console's
 * output: the format as written, then each conversion with its register,
 * its value, and what it printed or where it stored. Said once, politely.
 * One that cannot be drawn leaves the console around it standing.
 */
export function CallCard(props: CallCardProps) {
  return (
    <ErrorBoundary label="call card">
      <CardNow {...props} />
    </ErrorBoundary>
  );
}

function CardNow({ callCard: numbers, frames, frameLayout, registers, sp, pc, memoryRegions, lineLabel, isRunning, resting, isBeside = false }: CallCardProps) {
  const ran = useMemo(() => {
    if (!numbers || isRunning) return null;
    const stack = frameBoxes(frames, frameLayout, registers, sp, pc);
    return callCard(numbers, { stack, regions: memoryRegions, lineLabel });
  }, [numbers, isRunning, frames, frameLayout, registers, sp, pc, memoryRegions, lineLabel]);

  const [mountKey] = useState(() => ({}));
  const loadKey = frameLayout ?? mountKey;
  const unsaid = ran && !saidPerLoad.get(loadKey)?.has(ran.event) ? ran : null;
  const card = ran ?? resting;
  const [said, setSaid] = useState({ event: "", text: "", count: 0 });
  if (unsaid && unsaid.event !== said.event) {
    setSaid({ event: unsaid.event, text: spokenCard(unsaid), count: said.count + 1 });
  }
  useEffect(() => {
    if (!unsaid) return;
    let heard = saidPerLoad.get(loadKey);
    if (!heard) saidPerLoad.set(loadKey, (heard = new Set()));
    heard.add(unsaid.event);
  });

  return (
    <>
      {card && (
        <div
          role="group"
          aria-label={`what ${card.name} did`}
          tabIndex={isBeside ? 0 : undefined}
          data-resting={ran ? undefined : ""}
          className={`overflow-y-auto whitespace-pre-wrap break-words border-line font-controls text-label text-ink ${
            isBeside ? "w-[300px] max-w-[45%] flex-none border-l pl-5" : "embed-call"
          }`}
        >
          <div className="mb-[3px] flex flex-wrap items-baseline justify-between gap-x-3 text-soft">
            <h3 className="font-semibold">What {card.name} just did</h3>
            {card.line && <span>{card.line}</span>}
          </div>
          <p className="font-listing">{card.title}</p>
          {card.rows.length > 0 && (
            <ul>
              {card.rows.map((row, i) => (
                <li key={i}>
                  {inHands(row.text)}
                  {row.problem && <span className="block text-pencil">{row.problem}</span>}
                </li>
              ))}
            </ul>
          )}
          <p className="text-soft">{inHands(card.outcome)}</p>
        </div>
      )}
      {/* The space on every other card makes the same words in a loop's
          next call a change the screen reader says again. */}
      <p role="status" className="sr-only">
        {said.text}
        {said.count % 2 ? " " : ""}
      </p>
    </>
  );
}
