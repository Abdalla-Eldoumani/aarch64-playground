"use client";

import { useId, useState, type ReactNode } from "react";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import { EMBED_MORE_KEY } from "@/components/playground/embed-more-key";
import { Button } from "@/components/ui/Button";
import { ShortcutChip } from "@/components/ui/ShortcutChip";
import { explainError } from "@/lib/asm/error-explain";
import type { StepGoal } from "@/lib/emulator/emulator-state";
import type { ReturnCard } from "@/lib/emulator/frame-cards";
import { formatSteps } from "@/lib/emulator/format-steps";

// The keys page.tsx binds: F10 is step, so its Ctrl forms run further.
const GOALS: { goal: StepGoal; label: string; keys: string }[] = [
  { goal: "over", label: "step over", keys: "Ctrl+F10" },
  { goal: "out", label: "step out", keys: "Ctrl+Shift+F10" },
  { goal: "cursor", label: "run to cursor", keys: "Ctrl+F9" },
];

/** Text with its marked code drawn as code: EmbedLayout's marks (GAS's `name'
 *  quoting stays), and the fix lines'. */
const withCode = (text: string) =>
  text
    .split(/(`[^`\n]*`)/)
    .map((part, k) => (k % 2 && !part.includes("'") ? <code key={k} className="font-mono">{part.slice(1, -1)}</code> : part));

interface ControlsProps {
  onAssemble: () => void;
  onStep: () => void;
  onStepBack?: () => void;
  canStepBack?: boolean;
  /** Step over, step out, run to cursor. */
  onRunUntil?: (goal: StepGoal) => void;
  /** Why the last of those stopped, until the machine moves again. */
  stopReason?: string | null;
  /** What an assemble noted in the console, said here for a screen reader. */
  assembleSaid?: string | null;
  onRun: () => void;
  onPause: () => void;
  onReset: () => void;
  isRunning: boolean;
  /** True while an assemble is in flight; the first one also downloads
   *  and compiles the emulator, so the button must visibly say so. */
  isAssembling?: boolean;
  isHalted: boolean;
  /** False until a successful assemble, and false again after reset or a
   *  failed one. Step and back have nothing to execute without a program, so
   *  they render disabled instead of silently no-oping. Run stays live: with
   *  nothing loaded it assembles first, so it waits only for an assemble
   *  already in flight, and one press cannot start two. */
  programLoaded: boolean;
  /** True while the program sits at a blocked read waiting for stdin. Run,
   *  step, and back cannot make progress past the read (the machine just
   *  re-blocks), so they disable; assemble and reset stay live because both
   *  genuinely escape the wait by starting over. */
  blocked?: boolean;
  error: string | null;
  /** The frames' card `error` carries (the hub's `errorCard`): the fix
   *  line comes from its cause. */
  errorCard?: ReturnCard | null;
  stepCount?: number;
  /** The phone row: five buttons sharing the width, no key chips, and no
   *  step counter or halted chip, which the phone's status line carries. The
   *  phone layout pads the safe area itself. */
  compact?: boolean;
  /** A short laptop window: the row's padding tightens and the key chips go
   *  (each button's title and the shortcut list still carry its key), so the
   *  header band's tools fit at the row's end. */
  short?: boolean;
  /** What rides at the row's end: the playground tools, in a short window. */
  trailing?: ReactNode;
}

export function Controls({
  onAssemble,
  onStep,
  onStepBack,
  canStepBack,
  onRunUntil,
  stopReason,
  assembleSaid,
  onRun,
  onPause,
  onReset,
  isRunning,
  isAssembling = false,
  isHalted,
  programLoaded,
  blocked = false,
  error,
  errorCard = null,
  stepCount,
  compact = false,
  short = false,
  trailing,
}: ControlsProps) {
  // The step counter uses a key tied to the count so the scale-up animation
  // restarts each step without extra effects. The visible 44px controls are
  // the obvious path; the page owns the keyboard shortcuts (a single window
  // listener), so these buttons advertise them via aria-keyshortcuts without
  // binding any keys themselves.

  // The explainer adds a cause and a fix beside the raw error string, so a
  // first failed program says what to do next.
  // While a run goes, the last stop's alert keeps its room, unseen, so the
  // panes below do not drop away and come back on each press: on an iPad,
  // WebKit then reports the panel group's resize as a ResizeObserver loop.
  const [held, setHeld] = useState<{ error: string; card: ReturnCard | null } | null>(null);
  if (error && error !== held?.error) setHeld({ error, card: errorCard });
  else if (!error && !isRunning && held) setHeld(null);
  const shown = error ?? (isRunning && held ? held.error : null);
  const card = error ? errorCard : held?.card;
  const explanation = shown ? explainError(shown, card) : null;
  // A later pause's words leave out a card already said (faultText): it stays
  // in view with its fix, outside the alert, which says only the pause.
  const saidCard = shown && card && !shown.includes(card.text) ? card.text : null;
  // The phone's status line says a read's wait and how a program ended itself.
  const stop = error || (compact && (blocked || isHalted)) ? null : stopReason;

  // On a phone the five buttons share the row, assemble a little wider for
  // its longer word, so all five fit a 320px screen with nothing to scroll.
  const share = (weight: string) => (compact ? `${weight} min-w-0 !px-1 !text-[13px]` : undefined);
  const chips = !compact && !short;
  // The phone row has no room for three more, so they open as a row of
  // their own; the same remembered choice as a lesson frame's ellipsis.
  const [more, setMore] = usePersistedFlag(EMBED_MORE_KEY);
  const goalsId = useId();
  const steppable = programLoaded && !isRunning && !isHalted && !blocked;
  const goalButtons = onRunUntil
    ? GOALS.map(({ goal, label, keys }) => (
        <Button
          key={goal}
          variant="secondary"
          onClick={() => onRunUntil(goal)}
          aria-label={label}
          aria-keyshortcuts={keys.replace("Ctrl", "Control")}
          title={keys}
          className={share("flex-1")}
          disabled={!steppable}
        >
          <span>{label}</span>
          {chips && <ShortcutChip keys={keys} />}
        </Button>
      ))
    : null;

  return (
    <div
      style={
        compact
          ? undefined
          : { paddingBottom: `calc(${short ? "0.25rem" : "0.5rem"} + var(--safe-bottom))` }
      }
      className={
        compact
          ? "flex flex-col gap-1.5 px-2 py-1 border-t border-[var(--border)] bg-[var(--bg-sunken)]"
          : `flex flex-col gap-1.5 px-2 border-t border-[var(--border)] bg-[var(--bg-sunken)] sm:flex-row sm:flex-wrap sm:items-center sm:gap-2 sm:px-4 ${short ? "pt-1" : "pt-2"}`
      }
    >
      {/* The assemble error is its own row under the buttons on a phone and
          sits inline beside them from sm up, where this row dissolves and
          every control is a direct child of the outer one. */}
      <div className={compact ? "flex items-center gap-1" : "flex items-center gap-1.5 sm:contents"}>
        <Button
          variant="primary"
          onClick={onAssemble}
          disabled={isAssembling}
          aria-label="assemble"
          data-walkthrough="assemble"
          aria-busy={isAssembling}
          aria-keyshortcuts="F6"
          title="F6"
          className={share("flex-[1.4]")}
        >
          <span>{isAssembling ? "loading…" : "assemble"}</span>
          {chips && <ShortcutChip keys="F6" />}
        </Button>
        <Button
          variant="primary"
          onClick={isRunning ? onPause : onRun}
          aria-label={isRunning ? "pause" : "run"}
          data-walkthrough="run"
          aria-keyshortcuts="F5"
          title="F5"
          className={share("flex-1")}
          disabled={isAssembling || (blocked && !isRunning)}
        >
          <span>{isRunning ? "pause" : "run"}</span>
          {chips && <ShortcutChip keys="F5" />}
        </Button>
        <Button
          variant="secondary"
          onClick={onStep}
          aria-label="step"
          data-walkthrough="step"
          aria-keyshortcuts="F10"
          title="F10"
          className={share("flex-1")}
          disabled={!programLoaded || isRunning || isHalted || blocked}
        >
          <span>step</span>
          {chips && <ShortcutChip keys="F10" />}
        </Button>
        {onStepBack && (
          <Button
            variant="secondary"
            onClick={onStepBack}
            aria-label="back"
            aria-keyshortcuts="Shift+F10"
            title="Shift+F10"
            className={share("flex-1")}
            disabled={!programLoaded || isRunning || !canStepBack || blocked}
          >
            <span>back</span>
            {chips && <ShortcutChip keys="Shift+F10" />}
          </Button>
        )}
        {goalButtons &&
          (compact ? (
            // An ellipsis, not "more": the phone's view tabs already have one.
            <Button
              variant="secondary"
              onClick={() => setMore(!more)}
              aria-label="more ways to step"
              aria-expanded={more}
              aria-controls={goalsId}
              className={`${share("flex-[0.6]")} !min-w-[2.75rem]`}
            >
              <span>…</span>
            </Button>
          ) : (
            goalButtons
          ))}
        <Button
          variant="secondary"
          onClick={onReset}
          aria-label="reset"
          aria-keyshortcuts="Shift+F5"
          title="Shift+F5"
          className={share("flex-1")}
        >
          <span>reset</span>
          {chips && <ShortcutChip keys="Shift+F5" />}
        </Button>

        {/* With tools at the row's end, the count stays by the buttons and
            the tools take the push to the right instead. */}
        {!compact && !trailing && <div className="flex-1" />}

        {!compact && stepCount != null && stepCount > 0 && (
          <span
            key={stepCount}
            className="hidden sm:inline text-[12px] text-[var(--text-secondary)] font-mono anim-step-pop"
            role="status"
            aria-label={`${stepCount} ${stepCount === 1 ? "instruction" : "instructions"} executed`}
          >
            {formatSteps(stepCount)}
          </span>
        )}

        {!compact && isHalted && !error && (
          <span
            className="hidden sm:inline-flex items-center gap-2 font-sans text-xs tracking-wide text-[var(--text-secondary)]"
            role="status"
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
            halted
          </span>
        )}
      </div>
      {/* Kept while shut, so the ellipsis' aria-controls names an element; a
          class only when open, since Tailwind's flex beats the hidden rule. */}
      {compact && goalButtons && (
        <div id={goalsId} hidden={!more} className={more ? "flex items-center gap-1" : undefined}>
          {goalButtons}
        </div>
      )}
      {/* There before its words arrive: a status that mounts with them in it
          often goes unsaid. */}
      <p role="status" className={stop ? "min-w-0 break-words font-sans text-[12px] text-[var(--text-secondary)]" : "sr-only"}>
        {stop ?? assembleSaid}
      </p>

      {shown && (
        <div
          role={error && !saidCard ? "alert" : undefined}
          aria-hidden={error ? undefined : true}
          // Keyed by the message so a NEW error replays the ~200ms decaying
          // shake; under prefers-reduced-motion the class is inert and the
          // danger-colored text alone carries the state. The held box has a
          // key of its own, so the next stop's alert mounts fresh and is said.
          key={error ?? `held:${shown}`}
          // A readable box, not a truncated line: long messages wrap in
          // full view (scrolling only past ~4 lines) instead of hiding
          // behind a hover title. In a short window it takes a full-width
          // line of its own under the buttons, so the tools keep their place
          // beside them and the wider box needs fewer lines.
          className={`${error ? "anim-error-shake" : "invisible"} min-w-0 max-w-md rounded border px-2.5 py-1.5 text-left ${
            short ? "sm:order-last sm:basis-full sm:max-w-none" : ""
          }`}
          style={{
            borderColor: "color-mix(in srgb, var(--danger) 45%, transparent)",
            background: "color-mix(in srgb, var(--danger) 8%, transparent)",
          }}
        >
          <p className="max-h-16 overflow-y-auto whitespace-pre-wrap break-words font-sans text-xs leading-snug text-[var(--danger)]">
            {error && saidCard ? <span role="alert">{withCode(shown)}</span> : withCode(shown)}
            {saidCard && <>{"\n"}{withCode(saidCard)}</>}
          </p>
          {explanation && (
            <p className="mt-0.5 hidden max-h-12 overflow-y-auto whitespace-pre-wrap break-words font-sans text-[12px] leading-snug text-[var(--text-tertiary)] sm:block">
              {withCode(explanation.fix)}
            </p>
          )}
        </div>
      )}
      {trailing}
    </div>
  );
}
