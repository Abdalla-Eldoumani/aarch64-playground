import type { AssemblyError } from "@/lib/emulator/emulator-state";
import { placeLines, type Workspace } from "@/lib/playground/file-map";
import type { AssembleResultPayload } from "@/lib/worker/protocol";

/**
 * A refusal in parts, as the crate hands it over (`emulator/src/mistake.rs`):
 * the editor marks the word from `column` on, the messages say `what`, a fix is
 * there only when it is certain, and the server's words come last.
 */
export interface Mistake {
  /** The line in the joined source, or 0 when none is at fault. */
  line: number;
  /** Where the word starts, counted from 1, and how long it is; 0 for no word. */
  column: number;
  length: number;
  what: string;
  /** What goes in the marked word's place. */
  fix?: string;
  server?: string;
}

/**
 * A message in a student's order. The crate leads with the line the server
 * prints, as a terminal does, and here it goes under what is wrong. A run
 * paused or stopped at the step ceiling has no such line: what stands under
 * its message is a frame's card.
 */
export const serverLast = (error: string) => error.replace(/^(?!paused|stopped)(.+)\n([^]+)$/, "$2\n$1");

/** A refusal as the editor shows it: in words, and on its line in the files joined. */
export function readRefusal(
  { error = "", error_line: line, mistake }: AssembleResultPayload,
  workspace: Workspace,
): { message: string | null; errors: AssemblyError[] } {
  const message = serverLast(placeLines(error, workspace)) || null;
  // Line 0 means "no line available" (a few linker errors); Monaco clamps a 0
  // range to line 1, which paints the error onto an unrelated first line.
  if (!line || !message) return { message, errors: [] };
  const placed = mistake && { ...mistake, what: placeLines(mistake.what, workspace) };
  return { message, errors: [{ line, message, mistake: placed }] };
}
