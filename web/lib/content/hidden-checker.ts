/**
 * Grades an exercise's hidden cases, and words what a call in one broke.
 * Imported on the first check, so the page's own chunk never carries it.
 */

import {
  display,
  NO_EXIT,
  type FrameNote,
  type HiddenCaseCheck,
  type HiddenMiss,
  type HiddenRunOutcome,
} from "@/lib/content/exercise-checker";
import type { HiddenCase } from "@/lib/content/exercise-schema";

/** A frame note in the words the stack frames view's cards use. */
export function frameNoteText(note: FrameNote): string {
  const lineText = (line: number | null | undefined) => (line == null ? "a line" : `line ${line}`);
  const call = `${note.fn}, called on ${lineText(note.line)}`;
  switch (note.kind) {
    case "sp":
      return `${lineText(note.line)} in ${note.by} calls ${note.fn} with sp not a multiple of 16`;
    case "fp":
    case "lr": {
      const slot = note.line === null ? `${note.fn}'s saved ${note.kind}` : `the saved ${note.kind} of ${call}`;
      return `${lineText(note.at)} in ${note.by} wrote over ${slot}`;
    }
    case "fpChanged":
      return `${call}, changed fp and did not put it back`;
    case "callee":
      return (
        `${call}, changed x${note.register} and did not put it back. ` +
        (note.shared
          ? `That is not counted: the whole program uses x${note.register} as one shared variable.`
          : "x19 to x28 are callee-saved: a function that uses one must save it first and put it back before it returns.")
      );
    default: {
      const exhaustive: never = note.kind;
      return exhaustive;
    }
  }
}

/**
 * Grade one hidden case. Beyond output and exit status, it fails an unbalanced
 * stack or a write into the caller's frame: real hardware punishes both later
 * (a misaligned sp at the next call, the caller's saved registers overwritten).
 * So does a frame note, for the same reason, unless it is of a register the
 * program shares. The output comes first: a function that destroyed a value
 * its caller needed leaves a register read like a shared one, and a wrong
 * result behind it.
 */
export function checkHiddenCase(testCase: HiddenCase, outcome: HiddenRunOutcome): HiddenCaseCheck {
  const missed = (miss: HiddenMiss, detail = ""): HiddenCaseCheck => ({ pass: false, miss, detail });
  if (outcome.assembleError !== null) return missed("assemble", outcome.assembleError);
  if (outcome.error !== null) return missed("fault", outcome.error);
  if (!outcome.finished) return missed("unfinished");
  if (outcome.stdout !== testCase.stdout) return missed("stdout", display(outcome.stdout));
  if (outcome.exitCode !== testCase.exitCode) {
    return missed("exit", outcome.exitCode === null ? NO_EXIT : String(outcome.exitCode));
  }
  if (outcome.stackBalanced === false) return missed("stack");
  if (!outcome.frameIntact) return missed("frame");
  const broken = outcome.frameNotes.find((note) => !note.shared);
  if (broken) return missed("calls", frameNoteText(broken));
  return { pass: true, miss: null, detail: "" };
}
