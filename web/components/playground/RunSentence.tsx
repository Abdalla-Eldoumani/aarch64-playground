"use client";

import { useSyncExternalStore } from "react";
import type { PageRun } from "@/lib/playground/page-run";

interface RunSentenceProps {
  run: PageRun;
  /** What the picture's last step did, while the picture stands for the run. */
  atRest?: string;
  /** The frame has a step button for its first words to name. */
  hasStep: boolean;
}

/** What the newest step did, in the pen's hand, going along with the pen. A
 *  screen reader hears it from the sheet, once the pen is still. */
export function RunSentence({ run, atRest, hasStep }: RunSentenceProps) {
  const { lib, run: trace, shown, taken } = useSyncExternalStore(run.subscribe, run.read, run.read);
  let said = trace ? "" : atRest;
  if (lib && trace) {
    const i = shown - 1 - trace.recording.first;
    if (i >= 0 && i < trace.recording.count) said = `Line ${trace.line(i)}: ${lib.stepWords(trace, i).sentence}`;
  }
  if (said) return <p className="font-pen text-pen">{said}</p>;
  if (trace ? shown : taken) return null;
  return <p>Nothing has run yet. {hasStep ? "Press Step to run one line, or Run for all of them." : "Press Run to see what each line does."}</p>;
}
