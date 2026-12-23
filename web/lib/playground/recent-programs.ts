/**
 * The recent programs as the browser keeps them, each one a whole workspace.
 * One that something replaced stays until the student clears the list or the
 * store is full (saved-work has that rule). Versions the student assembled and
 * typed over, and examples nobody changed, share ten places beside those. The
 * list is read again before every write, because another tab may have added to
 * it since this page last looked.
 */

import { isSourceFiles, sameWorkspace, type SourceFile } from "@/lib/playground/file-map";
import { KEY_CURRENT, safeGetItem } from "@/lib/playground/safe-storage";
import { KEY_FILES, KEY_RECENT, makeRoom, storeAll } from "@/lib/playground/saved-work";

const MAX_VERSIONS = 10;
const MAX_NAME_CHARS = 48;

/** The first four fields are all that versions up to 2.10.0 wrote, and all they read. */
export interface RecentEntry {
  id: string;
  name: string;
  /** main.asm */
  body: string;
  savedAt: number;
  files?: SourceFile[];
  /** Beside the args box's own memory, which goes by main.asm alone: two programs can share one. */
  args?: string;
  /** Where a run starts, and the example that offers the choice. */
  launch?: string;
  stem?: string;
  /** The student's work, which something replaced: this may be its only copy. */
  kept?: boolean;
}

/** A program as it is open, main.asm first. `kept` when it may be the student's own. */
export type OpenProgram = Pick<RecentEntry, "body" | "files" | "args" | "launch" | "stem" | "kept">;

/** The program that takes its place, as a load hands it over. `kept` when it comes back from the list. */
export type NextProgram = { source: string; files?: SourceFile[]; args?: string; kept?: boolean };

export function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

/** Where the args box keeps what was last typed for this main.asm. */
export const argsKey = (source: string): string => `aarch64-playground:args:${hashString(source)}`;

/** What the list calls a program: its first comment line with a word in it, else its first line. */
export function nameForRecents(source: string): string {
  let inBlock = false;
  for (const line of source.split("\n")) {
    const text = line.trim();
    inBlock ||= text.startsWith("/*");
    if (inBlock || /^(?:\/\/|;)/.test(text)) {
      const words = text.split("*/")[0].replace(/^(?:\/\/|;|[/*]+)\s*/, "").trim();
      if (/[\p{L}\p{N}]/u.test(words)) return words.slice(0, MAX_NAME_CHARS);
    }
    if (text.includes("*/")) inBlock = false;
  }
  return source.trim().split("\n")[0].trim().slice(0, MAX_NAME_CHARS);
}

export function toEntry(name: string, { body, files, args, launch, stem, kept }: OpenProgram): RecentEntry {
  // One file keeps the id it always had. A pair's is its own, or 2.10.0 would put a lone main.asm in its place.
  const own = files?.length
    ? { id: hashString(JSON.stringify([body, files])), files }
    : { id: hashString(body) };
  return { ...own, name, body, savedAt: Date.now(), args, launch, stem, ...(kept && { kept }) };
}

/** Whether opening `next` leaves anything of `open` behind, so that it needs a copy. */
export function leavesBehind(open: OpenProgram, next: NextProgram): boolean {
  const lost = (f: SourceFile) => !next.files?.some((n) => n.name === f.name && n.body === f.body);
  return (open.body.trim() !== "" && open.body !== next.source) || (open.files ?? []).some(lost);
}

const isText = (v: unknown): v is string => typeof v === "string";

/**
 * Stored entries are untrusted: another tab, an older build, or a hand edit
 * can leave anything there, and a wrong-shaped one would load an empty
 * program or show a name that is not text. A field this build does not know
 * stays on the entry, for the newer build that wrote it.
 */
function readEntry(v: unknown): RecentEntry[] {
  if (v == null || typeof v !== "object") return [];
  const { files, args, launch, stem, ...entry } = v as RecentEntry;
  if (!isText(entry.id) || !isText(entry.name) || !isText(entry.body)) return [];
  if (typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt)) return [];
  // Up to 2.10.0 a program with no comment was named by the clock.
  if (entry.name.startsWith("snippet ")) entry.name = nameForRecents(entry.body);
  return [
    {
      ...entry,
      ...(isSourceFiles(files) && files.length > 0 && { files }),
      ...(isText(args) && { args }),
      ...(isText(launch) && { launch }),
      ...(isText(stem) && { stem }),
    },
  ];
}

/** Every kept program, and beside them the ten newest of the rest: assembling must not push out an only copy. */
function capped(list: RecentEntry[]): RecentEntry[] {
  let versions = 0;
  return list.filter((e) => e.kept || versions++ < MAX_VERSIONS);
}

export function readRecents(): RecentEntry[] {
  try {
    const parsed = JSON.parse(safeGetItem(KEY_RECENT) ?? "[]") as unknown;
    if (Array.isArray(parsed)) return capped(parsed.flatMap(readEntry));
  } catch {
    // malformed; drop.
  }
  return [];
}

const sameProgram = (a: RecentEntry, b: RecentEntry) =>
  sameWorkspace({ main: a.body, extras: a.files ?? [] }, { main: b.body, extras: b.files ?? [] });

/** The list with `entry` on top, and in it once. A new version takes the place of one with the same main.asm. */
export function withEntry(entry: RecentEntry, others: RecentEntry[]): RecentEntry[] {
  const kept = entry.kept || others.some((e) => e.kept && sameProgram(e, entry));
  const isOlder = (e: RecentEntry) => !kept && !e.kept && e.body === entry.body;
  return capped([
    kept ? { ...entry, kept } : entry,
    ...others.filter((e) => !sameProgram(e, entry) && !isOlder(e)),
  ]);
}

/** Whether one program of the list holds every file of `open`. */
export const isListed = (open: OpenProgram, list = readRecents()): boolean =>
  list.some((e) => !leavesBehind(open, { source: e.body, files: e.files }));

/** Stores the list as it is. False when it does not fit, and then the stored one is untouched. */
export function storeRecents(list: RecentEntry[]): boolean {
  return storeAll({ [KEY_RECENT]: JSON.stringify(list) }) !== null;
}

/** The stored list when `next` opens. A program it brings back is the student's work from then on. */
export function recentsUnder(next?: NextProgram): RecentEntry[] {
  return readRecents().map((e) => (next?.kept && e.body === next.source ? { ...e, kept: true } : e));
}

/**
 * Files `entry` before `next` takes its place, or with `dry` only finds out
 * whether it can. With room for both, the open program is left to the save
 * that follows a load half a second later. Without, both are written here and
 * at once, and what makes the room may be the list's own copy of `next`.
 * False when there is no room even so, and then nothing has changed.
 */
export function fileBefore(next: NextProgram, entry: RecentEntry, dry = false): boolean {
  const list = withEntry(entry, recentsUnder(next));
  const opens = {
    [KEY_CURRENT]: next.source,
    [KEY_FILES]: JSON.stringify(next.files ?? []),
    ...(next.args && { [argsKey(next.source)]: next.args }),
  };
  const undoList = storeAll({ [KEY_RECENT]: JSON.stringify(list) });
  const undoOpen = undoList && storeAll(opens);
  undoOpen?.();
  if (undoList && (dry || !undoOpen)) undoList();
  if (undoOpen) return true;
  const undo = makeRoom(opens, { body: next.source, files: next.files }, list, list[0]);
  if (dry) undo?.();
  return undo !== null;
}
