"use client";

import { useId, type ComponentProps, type ReactNode } from "react";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import { EMBED_MORE_KEY } from "@/components/playground/embed-more-key";
import { BACK, CURSOR, OUT, OVER, RESET, RUN, RunSign, STEP } from "@/components/playground/RunSign";
import { Button } from "@/components/ui/Button";
import { ShortcutChip } from "@/components/ui/ShortcutChip";
import type { StepGoal } from "@/lib/emulator/emulator-state";

// The keys page.tsx binds: F10 is step, so its Ctrl forms run further.
const GOALS: { goal: StepGoal; words: string; keys: string; icon: string }[] = [
  {
    goal: "over",
    words: "Step over",
    keys: "Ctrl+F10",
    icon: OVER,
  },
  { goal: "out", words: "Step out", keys: "Ctrl+Shift+F10", icon: OUT },
  { goal: "cursor", words: "Run to cursor", keys: "Ctrl+F9", icon: CURSOR },
];

interface ControlsProps {
  onAssemble: () => void;
  onStep: () => void;
  onStepBack?: () => void;
  canStepBack?: boolean;
  /** Step over, step out, run to cursor. */
  onRunUntil?: (goal: StepGoal) => void;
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
  /** The phone row: five buttons sharing the width, no icons and no keys. The
   *  phone layout pads the safe area itself. */
  compact?: boolean;
  /** At the right of the buttons: where the program runs, and its arguments. */
  beside?: ReactNode;
  /** Under the buttons: what the run says (RunReport), where nothing else has
   *  room for it. */
  children?: ReactNode;
}

/** One button of the row. Its key is in the tooltip and for a screen reader at
 *  every width, and in the button where the row has room (globals.css). */
function RunButton({
  words,
  name = words.toLowerCase(),
  keys,
  icon,
  compact,
  ...rest
}: { words: string; name?: string; keys: string; icon: string; compact: boolean } & ComponentProps<typeof Button>) {
  return (
    <Button
      variant="secondary"
      aria-label={name}
      aria-keyshortcuts={keys.replace("Ctrl", "Control")}
      title={keys}
      {...rest}
    >
      {!compact && <RunSign path={icon} />}
      <span>{words}</span>
      {!compact && <ShortcutChip keys={keys.replaceAll("+", " ")} />}
    </Button>
  );
}

/**
 * The run row. The page owns the keyboard shortcuts (a single window listener),
 * so these buttons name their keys without binding any.
 */
export function Controls({
  onAssemble,
  onStep,
  onStepBack,
  canStepBack,
  onRunUntil,
  onRun,
  onPause,
  onReset,
  isRunning,
  isAssembling = false,
  isHalted,
  programLoaded,
  blocked = false,
  compact = false,
  beside,
  children,
}: ControlsProps) {
  // On a phone the five buttons share the row, assemble a little wider for
  // its longer word, so all five fit a 320px screen with nothing to scroll.
  const share = (weight: string) => (compact ? `${weight} min-w-0 !px-1 !text-value` : undefined);
  // The phone row has no room for three more, so they open as a row of
  // their own; the same remembered choice as a lesson frame's ellipsis.
  const [more, setMore] = usePersistedFlag(EMBED_MORE_KEY);
  const goalsId = useId();
  const steppable = programLoaded && !isRunning && !isHalted && !blocked;
  const goalButtons = onRunUntil
    ? GOALS.map(({ goal, ...look }) => (
        <RunButton
          key={goal}
          {...look}
          compact={compact}
          onClick={() => onRunUntil(goal)}
          className={share("flex-1")}
          disabled={!steppable}
        />
      ))
    : null;

  const buttons = (
    <>
      <RunButton
        words={isAssembling ? "Loading..." : "Assemble"}
        name="assemble"
        keys="F6"
        icon="M1 2h10v1.7H1zM1 5.2h7v1.7H1zM1 8.4h10v1.7H1z"
        compact={compact}
        onClick={onAssemble}
        disabled={isAssembling}
        data-walkthrough="assemble"
        aria-busy={isAssembling}
        className={share("flex-[1.4]")}
      />
      <RunButton
        variant="primary"
        words={isRunning ? "Pause" : "Run"}
        keys="F5"
        icon={isRunning ? "M2 1h3v10H2zM7 1h3v10H7z" : RUN}
        compact={compact}
        onClick={isRunning ? onPause : onRun}
        disabled={isAssembling || (blocked && !isRunning)}
        data-walkthrough="run"
        className={share("flex-1")}
      />
      <RunButton
        words="Step"
        keys="F10"
        icon={STEP}
        compact={compact}
        onClick={onStep}
        disabled={!steppable}
        data-walkthrough="step"
        className={share("flex-1")}
      />
      {onStepBack && (
        <RunButton
          words="Back"
          keys="Shift+F10"
          icon={BACK}
          compact={compact}
          onClick={onStepBack}
          disabled={!programLoaded || !canStepBack}
          className={share("flex-1")}
        />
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
      <RunButton
        words="Reset"
        keys="Shift+F5"
        icon={RESET}
        compact={compact}
        onClick={onReset}
        className={share("flex-1")}
      />
    </>
  );

  if (compact) {
    return (
      <div className="flex flex-col gap-1.5 bg-desk px-2 py-1">
        <div className="flex items-center gap-1">{buttons}</div>
        {/* Kept while shut, so the ellipsis' aria-controls names an element; a
            class only when open, since Tailwind's flex beats the hidden rule. */}
        {goalButtons && (
          <div id={goalsId} hidden={!more} className={more ? "flex items-center gap-1" : undefined}>
            {goalButtons}
          </div>
        )}
        {children}
      </div>
    );
  }
  return (
    <div className="flex-none">
      <div className="flex min-h-[52px] items-center gap-3 py-[5px] [@media(max-height:780px)]:min-h-[48px]">
        <div className="row-room">
          <div className="run-row">{buttons}</div>
        </div>
        {beside}
      </div>
      {children}
    </div>
  );
}
