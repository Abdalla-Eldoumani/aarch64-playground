"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { explainError } from "@/lib/asm/error-explain";
import type { ReturnCard } from "@/lib/emulator/frame-cards";
import { formatSteps } from "@/lib/emulator/format-steps";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";

/** Text with its marked code drawn as code: EmbedLayout's marks (GAS's `name'
 *  quoting stays), and the fix lines'. */
const withCode = (text: string) =>
  text
    .split(/(`[^`\n]*`)/)
    .map((part, k) => (k % 2 && !part.includes("'") ? <code key={k} className="font-listing">{part.slice(1, -1)}</code> : part));

/** A fault's own words: its line, which stands over them, what happened, and what there is to say about it. */
const FAULT = /^((?:\S+ )?line \d+: (?:stopped: )?)?([^]*?(?:[.:](?=\s)|(?= \()|(?=\n)|$))\s*([^]*)$/;

/** The step the machine has just taken, in words. Null at the start, and while nobody knows it. */
function lastStep({ lib, run, step }: Pick<PageRunView, "lib" | "run" | "step">): { place: string; sentence: string; isFault: boolean } | null {
  const i = run && step ? step - 1 - run.recording.first : -1;
  if (!lib || !run || i < 0 || i >= run.count) return null;
  const { pcs, end, total } = run.recording;
  const place = run.text.program.lineLabel(pcs[i]) ?? `line ${run.line(i)}`;
  return { place: place.replace(/^line /, "Line "), sentence: lib.stepWords(run, i).sentence, isFault: step === total && (end === "fault" || end === "wall") };
}

export interface RunReportProps {
  run: PageRun;
  /** Null while something has run and it is not yet known how much. */
  stepCount: number | null;
  isRunning: boolean;
  isHalted: boolean;
  blocked?: boolean;
  error: string | null;
  /** The frames' card `error` carries (the hub's `errorCard`): the fix line
   *  comes from its cause. */
  errorCard?: ReturnCard | null;
  /** Why a step over, a step out or a run to the cursor stopped, until the
   *  machine moves again. */
  stopReason?: string | null;
  /** What an assemble noted in the console, said here for a screen reader. */
  assembleSaid?: string | null;
  /** The program was built with the typing, so its step is not said. */
  isQuiet?: boolean;
  /** A phone's status line says the steps, a read's wait and how a program
   *  ended, so those words stay out of here. */
  compact?: boolean;
}

/** What the last step did, why the run stopped, and what is wrong with the
 *  program: over the registers, or under the buttons where the machine has no
 *  column. */
export function RunReport({
  run,
  stepCount,
  isRunning,
  isHalted,
  blocked = false,
  error,
  errorCard = null,
  stopReason,
  assembleSaid,
  isQuiet = false,
  compact = false,
}: RunReportProps) {
  const view = useSyncExternalStore(run.subscribe, run.read, run.read);
  const { lib, run: trace, step } = view;
  const last = useMemo(() => lastStep({ lib, run: trace, step }), [lib, trace, step]);
  // The timeline has the number in sight, except for a program that takes the terminal over.
  const isCounted = last !== null && view.run?.recording.end !== "terminal";
  const isIdle = stepCount === 0 && !isRunning;
  // While a run goes, the last stop's alert keeps its room, unseen, so the
  // panes below do not drop away and come back on each press: on an iPad,
  // WebKit then reports the panel group's resize as a ResizeObserver loop.
  const [held, setHeld] = useState<{ error: string; card: ReturnCard | null } | null>(null);
  if (error && error !== held?.error) setHeld({ error, card: errorCard });
  else if (!error && !isRunning && held) setHeld(null);
  const shown = error ?? (isRunning && held ? held.error : null);
  const card = error ? errorCard : held?.card;
  // The cause and the fix beside the machine's own words, so a first failed
  // program says what to do next.
  const explanation = shown ? explainError(shown, card) : null;
  // A later pause's words leave out a card already said (faultText): it stays
  // in view with its fix, outside the alert, which says only the pause.
  const saidCard = shown && card && !shown.includes(card.text) ? card.text : null;
  const stop = error || (compact && (blocked || isHalted)) ? null : stopReason;
  // The line that stopped the program did not run, and its words are the alert's.
  const isFault = !compact && shown !== null && last !== null && last.isFault;
  const [, lead, what, more] = (isFault && FAULT.exec(shown)) || [];
  const fix = explanation && withCode(explanation.fix);

  return (
    <div className={compact ? "contents" : "said"}>
      {!compact && (
        <p className="flex gap-2 text-label font-semibold text-soft">
          {last ? <span>{last.place} {isFault ? "stopped the program" : "just ran"}</span> : !stepCount && <span>{isIdle ? "Nothing has run yet" : isRunning ? "Running" : "\u00a0"}</span>}
          {!!stepCount && (
            <span
              role="status"
              aria-label={`${stepCount} ${stepCount === 1 ? "instruction" : "instructions"} executed`}
              className={isCounted ? "sr-only" : ""}
            >
              {formatSteps(stepCount)}
            </span>
          )}
          {/* In sight, the next line's place says that the program has ended. */}
          {isHalted && !error && <span role="status" className="sr-only">halted</span>}
        </p>
      )}
      {/* Said once the step is known, and not for a program that was built with the typing. */}
      <p aria-live={isQuiet ? "off" : "polite"} className={compact || isFault ? "sr-only" : "said-words"} title={compact || isFault ? undefined : last?.sentence}>
        {!isFault && last?.sentence}
      </p>
      {!compact && isIdle && !shown && <p className="said-plain">Press Step to run one line, or Run for all of them.</p>}
      {/* There before its words arrive: a status that mounts with them in it
          often goes unsaid. */}
      <p role="status" className={stop ? "min-w-0 break-words text-label text-ink" : "sr-only"}>
        {stop ?? assembleSaid}
      </p>
      {shown && (
        <div
          role={error && !saidCard ? "alert" : "group"}
          aria-label="what went wrong"
          aria-hidden={error ? undefined : true}
          tabIndex={compact ? undefined : 0}
          // Keyed by the message, and the held box has a key of its own, so
          // the next stop's alert mounts fresh and is said.
          key={error ?? `held:${shown}`}
          // In the machine's column it scrolls in itself, so that the registers
          // and the next instruction stay in sight.
          className={
            isFault
              ? `said-fault ${error ? "" : "invisible"}`
              : `${error ? "" : "invisible"} ${compact ? "" : "min-[861px]:max-h-[134px] min-[861px]:overflow-y-auto min-[861px]:[@media(max-height:780px)]:max-h-[94px]"} min-w-0 rounded-[var(--radius-control)] border border-pencil bg-paper px-2.5 py-1.5`
          }
        >
          {isFault ? (
            <>
              <p className="said-words">
                <span className="sr-only">{lead}</span>
                {withCode(what)}
              </p>
              {(more || saidCard) && <p className="said-note">{withCode([more, saidCard].filter(Boolean).join("\n"))}</p>}
              {fix && <p className="said-note">{fix}</p>}
            </>
          ) : (
            <>
              {/* Long messages wrap in full view and scroll only past a few lines. */}
              <p className={`${compact ? "max-h-16" : "max-h-40 min-[861px]:max-h-none"} overflow-y-auto whitespace-pre-wrap break-words text-label text-pencil`}>
                {error && saidCard ? <span role="alert">{withCode(shown)}</span> : withCode(shown)}
                {saidCard && <>{"\n"}{withCode(saidCard)}</>}
              </p>
              {fix && (
                <p className="mt-0.5 hidden max-h-24 overflow-y-auto whitespace-pre-wrap break-words text-label text-ink min-[861px]:max-h-none sm:block">{fix}</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
