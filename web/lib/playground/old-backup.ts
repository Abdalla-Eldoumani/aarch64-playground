/**
 * Up to 2.10.0 the helper files a load displaced went to one slot of their
 * own, offered back beside the file tabs. A recent program now holds its own
 * files, so whatever is still in the slot is made into one.
 */

import { loadSavedProgram } from "@/lib/playground/auto-save";
import { isSourceFiles } from "@/lib/playground/file-map";
import { readRecents, type OpenProgram } from "@/lib/playground/recent-programs";
import { safeGetItem, safeRemoveItem } from "@/lib/playground/safe-storage";

const KEY_BACKUP = "aarch64-playground:multi-files-backup";

const labelsIn = (code: string) =>
  new Set([...code.matchAll(/^[ \t]*([A-Za-z_.$][\w.$]*)[ \t]*:/gm)].map((m) => m[1]));

/** Whether `body` uses a name it leaves to another file, and one of `labels` is it. */
function needs(body: string, labels: Set<string>): boolean {
  const code = body.replace(/\/\/.*|"[^"\n]*"/g, "");
  const own = labelsIn(code);
  return (code.match(/[A-Za-z_.$][\w.$]*/g) ?? []).some((name) => labels.has(name) && !own.has(name));
}

/**
 * The slot's files with the program they came from: the newest one, saved or
 * recent, that needs a label they define. With none, the saved program, which
 * is where "restore" used to put them. Null when the slot is empty.
 */
export function programFromBackup(): OpenProgram | null {
  let files: unknown = null;
  try {
    files = JSON.parse(safeGetItem(KEY_BACKUP) ?? "null");
  } catch {
    // malformed, as good as empty
  }
  if (!isSourceFiles(files) || files.length === 0) return null;
  const labels = new Set(files.flatMap((f) => [...labelsIn(f.body)]));
  const saved = loadSavedProgram();
  const { body, files: beside = [], args } =
    [saved, ...readRecents()].find((program) => needs(program.body, labels)) ?? saved;
  const taken = new Set(files.map((f) => f.name));
  return { body, args, files: [...beside.filter((f) => !taken.has(f.name)), ...files], kept: true };
}

export function forgetBackup(): void {
  safeRemoveItem(KEY_BACKUP);
}
