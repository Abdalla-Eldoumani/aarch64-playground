"use client";

import { useCallback, useContext, useState, type ReactNode } from "react";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";
import { PointerContext } from "@/components/panels/slot-pointer";
import { Segmented } from "@/components/ui/Segmented";

type StackView = "frames" | "bytes" | "calls";

const VIEWS = [
  { value: "frames", label: "Frames" },
  { value: "bytes", label: "Bytes" },
  { value: "calls", label: "Calls" },
] as const;

/** How the stack is read, kept per viewer. The key held "1" for the bytes and
 *  "0" for the frames before there was a third, and still does. */
export function useStackView(): [StackView, (next: StackView) => void] {
  const [view, save] = useStoredSetting<StackView>("aarch64-playground:stack-bytes", (raw) =>
    raw === "1" ? "bytes" : raw === "calls" ? "calls" : "frames",
  );
  const pick = useCallback((next: StackView) => save(next === "bytes" ? "1" : next === "calls" ? "calls" : "0"), [save]);
  return [view, pick];
}

/** The stack as the frames the course draws, as the bytes from sp up, or as
 *  the calls made so far. Where the machine has a column of its own, the steps
 *  of the run stand beside it. */
export function StackTab({ steps, ...views }: Record<StackView, ReactNode> & { steps?: ReactNode }) {
  const [view, pick] = useStackView();
  const [isSteps, setIsSteps] = useState(false);
  // A press on the slot that a register points to brings the stack forward.
  const asked = useContext(PointerContext)?.pointed?.reveal ?? 0;
  const [answered, setAnswered] = useState(asked);
  if (asked !== answered) {
    setAnswered(asked);
    if (asked) setIsSteps(false);
  }
  const hasSteps = steps !== undefined;
  const isStack = !hasSteps || !isSteps;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-[40px] flex-wrap items-center justify-between gap-x-2 gap-y-1 pl-1 pr-3.5 pt-2 min-[1181px]:pl-2 min-[1181px]:pr-[18px]">
        {hasSteps && (
          <div role="group" aria-label="stack or steps" className="flex gap-0.5">
            {["Stack", "Steps"].map((name, at) => (
              <button key={name} type="button" aria-pressed={isStack === (at === 0)} onClick={() => setIsSteps(at === 1)} className="tab text-body">
                {name}
              </button>
            ))}
          </div>
        )}
        {isStack && <Segmented label="frames or bytes" options={VIEWS} value={view} onChange={pick} className={hasSteps ? "" : "ml-2"} />}
      </div>
      {/* A size container, so that a long list of calls knows how much room
          the frames need. */}
      <div className="min-h-0 flex-1 overflow-auto [container-type:size]">{isStack ? views[view] : steps}</div>
    </div>
  );
}
