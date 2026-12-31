/**
 * The practice page's three sides (coding exercises, theory sets and frame
 * drawings) and the course's topic order, kept in this one place.
 */

import type { Exercise } from "@/lib/content/exercise-schema";

export type PracticeSide = "code" | "theory" | "frame";

export interface PracticeSideInfo {
  id: PracticeSide;
  /** Datasheet caption over the column. */
  caption: string;
  title: string;
  description: string;
}

export const PRACTICE_SIDES: readonly PracticeSideInfo[] = [
  {
    id: "code",
    caption: "code",
    title: "Coding exercises",
    description:
      "Write the program. The emulator runs it and checks the result, never a stored solution.",
  },
  {
    id: "theory",
    caption: "theory",
    title: "Theory sets",
    description: "Quizzes, fill-in-the-blank drills, and predict-the-output questions, graded on the page.",
  },
  {
    id: "frame",
    caption: "frames",
    title: "Frame drawings",
    description:
      "Draw a function's stack frame where the program stops: its size, where each variable sits, and where fp and lr were saved. The emulator checks it.",
  },
];

/** Which side an exercise belongs to, decided by how it is graded. */
export function practiceSide(exercise: Pick<Exercise, "variant">): PracticeSide {
  if (exercise.variant === "write" || exercise.variant === "identify-bug") return "code";
  return exercise.variant === "frame" ? "frame" : "theory";
}

/**
 * Topics in course order, with the label the index prints. A topic missing
 * from this table still renders (its id is the label) and sorts after
 * every listed one, so a new exercise file never disappears; add a row here
 * to place it.
 */
export const PRACTICE_TOPICS: readonly { id: string; label: string }[] = [
  { id: "architecture", label: "System architecture" },
  { id: "binary-logic", label: "Binary logic" },
  { id: "binary-arithmetic", label: "Binary arithmetic" },
  { id: "armv8", label: "ARMv8 basics" },
  { id: "branching", label: "Branching" },
  { id: "loops", label: "Loops" },
  { id: "bitwise", label: "Bitwise" },
  { id: "arrays", label: "Arrays" },
  { id: "strings", label: "Strings" },
  { id: "memory", label: "Memory and the stack" },
  { id: "functions", label: "Functions" },
  { id: "subroutines", label: "Subroutines" },
  { id: "io", label: "Input and output" },
  { id: "argv", label: "Command-line arguments" },
  { id: "external-data", label: "External data" },
  { id: "floating-point", label: "Floating point" },
];

const TOPIC_RANK = new Map(PRACTICE_TOPICS.map((topic, index) => [topic.id, index]));
const TOPIC_LABEL = new Map(PRACTICE_TOPICS.map((topic) => [topic.id, topic.label]));

/** Sort key for a topic id: table position, or after the table for an unlisted one. */
export function topicRank(id: string | undefined): number {
  if (id === undefined) return PRACTICE_TOPICS.length + 1;
  return TOPIC_RANK.get(id) ?? PRACTICE_TOPICS.length;
}

/** Printable label for a topic id; an unlisted id prints as itself. */
export function topicLabel(id: string): string {
  return TOPIC_LABEL.get(id) ?? id;
}
