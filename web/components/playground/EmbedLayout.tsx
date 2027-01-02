"use client";

import type { ReactNode } from "react";
import { useCallback, useRef, useState } from "react";
import { MAX_ARGS_CHARS } from "@/lib/playground/upload-guard";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import { useTypedBeforeHydration } from "@/lib/hooks/use-typed-before-hydration";
import { PointerContext, useSlotPointer } from "@/components/panels/slot-pointer";
import type { StepGoal } from "@/lib/emulator/emulator-state";
import { BACK, RESET, RUN, RunSign, STEP } from "@/components/playground/RunSign";
import { StepGoals } from "@/components/playground/lazy-step-goals";

export interface EmbedLayoutProps {
  editor: ReactNode;
  /** What the newest step did (RunSentence). */
  sentence: ReactNode;
  registers: ReactNode;
  /** The stack frames view, which takes the registers' place. */
  stack: ReactNode;
  console: ReactNode;
  /** The page's own button before the run's, and its own links at the row's end. */
  lead?: ReactNode;
  tail?: ReactNode;
  showRun: boolean;
  showReset: boolean;
  /** Step and back. On by default; the landing's demo opts out. */
  showStep: boolean;
  showBack: boolean;
  /** Checker chrome only; the shell folds the chrome test into this flag. */
  showCheck: boolean;
  /** The command-line box, present only when the host asks for one. */
  args?: { value: string; onChange: (next: string) => void };
  /** Disables run while one is in flight; a halted machine still runs again,
   *  because the embedded run re-assembles first. */
  isRunning: boolean;
  /** The program waits for input. */
  isWaiting: boolean;
  isHalted: boolean;
  /** The program has printed something, so a finished run is worth
   *  switching a narrow frame to the console for. */
  hasOutput: boolean;
  /** Step is live with nothing loaded and on a halted machine: the embedded
   *  step assembles first, the same way the embedded run does. */
  canStep: boolean;
  canStepBack: boolean;
  error: string | null;
  /** That is a pause at the limit of steps, and no fault of the program's. */
  isPaused: boolean;
  onRun: () => void;
  onReset: () => void;
  onStep: () => void;
  onStepBack: () => void;
  /** Step over, step out, run to cursor: offered wherever step is. */
  onRunUntil: (goal: StepGoal) => void;
  /** Why the last of those stopped, until the machine moves again. */
  stopReason: string | null;
  /** What an assemble noted in the console, said here for a screen reader. */
  assembleSaid: string | null;
  onCheck: () => void;
  /** A check is under way. */
  checking?: boolean;
  /** The program was built with the typing, so its read brings nothing forward. */
  isQuiet?: boolean;
}

/** Paired backticks mark code in the frames' cards and the crate's own words.
 *  GAS and ld quote a name as `name', and those lines stay word for word as the
 *  server prints them, so a pair holding an apostrophe is left as it is (one
 *  around a typed 'a' too). Controls draws the same marks as code from its own
 *  copy of the rule: a shared module costs both documents more than the copy. */
const CODE_MARK = /`([^`\n]*)`/g;

type Pane = "console" | "registers";

// The stack shares the registers' place, so its view is that pane with the
// stored side flipped.
const SIDES = [
  { label: "Registers", pane: "registers", isStack: false },
  { label: "Stack", pane: "registers", isStack: true },
] as const;
const VIEWS = [{ label: "Console", pane: "console", isStack: null }, ...SIDES] as const;

const STACK_KEY = "aarch64-playground:embed-stack";

/**
 * A program inside a page: the run row on the desk, the program on its sheet,
 * and under the line the sheet tears off at what the newest step did, the
 * console, and the registers or the stack. The styles (globals.css) follow the
 * frame's own width, not the window's. A narrow one shows one pane at a time
 * behind a switch; the code stays in sight above it.
 */
export function EmbedLayout({
  editor,
  sentence,
  registers,
  stack,
  console,
  lead,
  tail,
  showRun,
  showReset,
  showStep,
  showBack,
  showCheck,
  args,
  isRunning,
  isWaiting,
  isHalted,
  hasOutput,
  canStep,
  canStepBack,
  error,
  isPaused,
  onRun,
  onReset,
  onStep,
  onStepBack,
  onRunUntil,
  stopReason,
  assembleSaid,
  onCheck,
  checking = false,
  isQuiet = false,
}: EmbedLayoutProps) {
  const [pane, setPane] = useState<Pane>("console");
  // Registers first; a student who picks the stack keeps it in every frame.
  const [showsStack, setShowsStack] = usePersistedFlag(STACK_KEY);
  // A pressed pointer chip shows the stack in the registers' place.
  const pointer = useSlotPointer(useCallback(() => setShowsStack(true), [setShowsStack]), isRunning);
  // A read that blocks, or a run that finishes having printed, brings the
  // console forward in a narrow frame, the way the phone playground does.
  const asks = isWaiting && !isQuiet;
  const [seen, setSeen] = useState({ asks, isRunning });
  if (seen.asks !== asks || seen.isRunning !== isRunning) {
    setSeen({ asks, isRunning });
    const isFinished = seen.isRunning && !isRunning && isHalted && hasOutput;
    if ((asks && !seen.asks) || isFinished) setPane("console");
  }
  const argsRef = useRef<HTMLInputElement>(null);
  useTypedBeforeHydration(argsRef, args?.value ?? "", (typed) => args?.onChange(typed));

  // None of these advertises aria-keyshortcuts: the keys are bound by the
  // playground page, and no host of a frame binds them.
  return (
    <>
      <div role="group" aria-label="run controls" className="embed-run">
        {lead && <div data-beside className="contents">{lead}</div>}
        {showCheck && (
          <button type="button" onClick={onCheck} aria-label="check" aria-busy={checking} className="btn btn-main">
            {checking ? "Checking…" : "Check"}
          </button>
        )}
        {showRun && (
          // Live on a halted machine: the embedded run assembles again and
          // restarts, so a finished (or edited) program needs no reset.
          <button
            type="button"
            onClick={onRun}
            disabled={isRunning}
            aria-label="run"
            // One main button in a place: an exercise's is check.
            className={showCheck ? "btn" : "btn btn-main"}
          >
            <RunSign path={RUN} />
            Run
          </button>
        )}
        {showStep && (
          <button type="button" onClick={onStep} disabled={!canStep} aria-label="step" className="btn">
            <RunSign path={STEP} />
            Step
          </button>
        )}
        {showBack && (
          <button type="button" onClick={onStepBack} disabled={!canStepBack} aria-label="back" className="btn">
            <RunSign path={BACK} />
            Back
          </button>
        )}
        {showStep && <StepGoals onRunUntil={onRunUntil} disabled={!canStep} />}
        {showReset && (
          <button type="button" onClick={onReset} aria-label="reset" className="btn">
            <RunSign path={RESET} />
            Reset
          </button>
        )}
        {args && (
          // The next run assembles with whatever this holds, so a student can
          // try the command lines the hidden inputs use. Check keeps the
          // authored args, since the expected output was written for them.
          <label className="inline-flex items-center gap-2 pl-1.5 text-button text-soft">
            args
            <input
              ref={argsRef}
              type="text"
              value={args.value}
              onChange={(event) => args.onChange(event.target.value)}
              maxLength={MAX_ARGS_CHARS}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              autoComplete="off"
              className="field field-code field-low w-44"
            />
          </label>
        )}
        {tail && (
          <div data-beside className="embed-tail">
            {tail}
          </div>
        )}
      </div>
      <div className="embed-paper">
        <div className="embed-area-editor">{editor}</div>
        <div className="embed-under">
          <div className="embed-said">
            {/* A fault is said in words here too: without them a run that faults
                in a frame just stops. It wraps rather than ending in an ellipsis:
                a phone has no hover for a title. */}
            {error ? (
              <p role="alert" className={`break-words ${isPaused ? "" : "text-pencil"}`}>
                {error.replace(CODE_MARK, (pair, code: string) => (code.includes("'") ? pair : code))}
              </p>
            ) : (
              sentence
            )}
            {/* There before its words arrive: a status that mounts with them in it
                often goes unsaid. */}
            <p role="status" className={!error && stopReason ? "break-words text-soft" : "sr-only"}>
              {(!error && stopReason) || assembleSaid}
            </p>
          </div>
          <div role="group" aria-label="view" className="embed-view">
            {VIEWS.map((v) => (
              <button
                key={v.label}
                type="button"
                aria-label={v.label.toLowerCase()}
                aria-pressed={pane === v.pane && (v.isStack ?? showsStack) === showsStack}
                onClick={() => {
                  setPane(v.pane);
                  if (v.isStack !== null) setShowsStack(v.isStack);
                }}
                className="tab"
              >
                {v.label}
              </button>
            ))}
          </div>
          <div className="embed-grid" data-pane={pane}>
            <div className="embed-area-console">{console}</div>
            <div className="embed-area-registers">
              {/* A narrow frame's switch above carries the same choice. */}
              <div role="group" aria-label="registers or stack" className="embed-side">
                {SIDES.map(({ label, isStack }) => (
                  <button
                    key={label}
                    type="button"
                    aria-label={label.toLowerCase()}
                    aria-pressed={showsStack === isStack}
                    onClick={() => setShowsStack(isStack)}
                    className="tab"
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="min-h-0 flex-1 overflow-auto">
                <PointerContext.Provider value={pointer}>{showsStack ? stack : registers}</PointerContext.Provider>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
