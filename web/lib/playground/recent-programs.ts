/**
 * The recent programs as the browser keeps them, each one a whole workspace.
 * One that something replaced stays until the student clears the list or the
 * store is full (saved-work has that rule, and how the list is stored).
 * Versions the student assembled and typed over, and examples nobody changed,
 * share ten places beside those. The list is read again before every write,
 * because another tab may have added to it since this page last looked.
 */

import { isSourceFiles, sameWorkspace, type SourceFile } from "@/lib/playground/file-map";
import { KEY_CURRENT, safeGetItem } from "@/lib/playground/safe-storage";
import { isWithin, KEY_FILES, readList, storeWork, type RoomFor, type Stored } from "@/lib/playground/saved-work";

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
  /** Where a run starts, and the example the program came from. */
  launch?: string;
  stem?: string;
  /** The student's work, which something replaced: this may be its only copy. */
  kept?: boolean;
  /** The site's own program with nothing of the student's in it. */
  site?: boolean;
  /** Listed when another tab saved over it: the tab it was typed in takes it out again with its next save. Says
   *  whether that leaves the version the student assembled. */
  turn?: "new" | "version";
}

/** A program as it is open, main.asm first. `kept` is false for a version of it, assembled. */
export type OpenProgram = Pick<RecentEntry, "body" | "files" | "args" | "launch" | "stem" | "kept" | "site">;

type Workspace = Pick<OpenProgram, "body" | "files">;

/** The program that takes its place, as a load hands it over. `kept` when it is the student's, back from the list. */
export type NextProgram = Pick<RecentEntry, "files" | "args" | "stem" | "kept" | "site"> & { source: string };

/** Whether a load brings the site's own program, which the site can bring again. */
export const isSites = (next: NextProgram): boolean =>
  next.site || (next.stem !== undefined && !next.kept);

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
    if (inBlock || /^(?:\/\/|[;#])/.test(text)) {
      const words = text.split("*/")[0].replace(/^(?:\/\/|[;#]|[/*]+)\s*/, "").trim();
      if (/[\p{L}\p{N}]/u.test(words)) return words.slice(0, MAX_NAME_CHARS);
    }
    if (text.includes("*/")) inBlock = false;
  }
  return source.trim().split("\n")[0].trim().slice(0, MAX_NAME_CHARS);
}

/** One file keeps the id it always had. A pair's is its own, or 2.10.0 would put a lone main.asm in its place. */
const idOf = (body: string, files: SourceFile[] = []): string =>
  hashString(files.length > 0 ? JSON.stringify([body, files]) : body);

export function toEntry(name: string, { body, files, args, launch, stem, kept, site }: OpenProgram): RecentEntry {
  return {
    id: idOf(body, files),
    name,
    body,
    savedAt: Date.now(),
    ...(files?.length && { files }),
    args,
    launch,
    stem,
    ...(kept && { kept }),
    ...(site && { site }),
  };
}

/** The example the saved program came from, and its id while nobody has changed it. */
export const KEY_EXAMPLE = "aarch64-playground:auto-save:example";

/** The open program as storage holds it, for the next visit. */
export function savedAs({ body, files, stem = "", site }: OpenProgram): Record<string, string> {
  return {
    [KEY_CURRENT]: body,
    ...(files && { [KEY_FILES]: JSON.stringify(files) }),
    // Nothing to say of the student's own program where nothing was said before.
    ...((stem || site || safeGetItem(KEY_EXAMPLE)) && { [KEY_EXAMPLE]: `${stem} ${site ? idOf(body, files) : ""}` }),
  };
}

/** What savedAs said of the saved program, which may have changed since: it is the site's only to the letter. */
export function savedFrom(
  body: string,
  files: SourceFile[],
  said = safeGetItem(KEY_EXAMPLE),
): Pick<OpenProgram, "stem" | "site"> {
  const [stem, id] = (said ?? "").split(" ");
  return { stem: stem || undefined, site: !!id && id === idOf(body, files) };
}

const linesOf = ({ body, files = [] }: Workspace): string[] =>
  [body, ...files.map((f) => f.body)].join("\n").split("\n").map((line) => line.trim());

/**
 * What tells that a program came from `example`: its lines with a comment.
 * Hardly any two programs share one of those, and most share `main:`, `ret`
 * and the like.
 */
export const marksOf = (example: Workspace): Set<string> =>
  new Set(linesOf(example).filter((line) => /\/[/*]/.test(line) && /\p{L}/u.test(line.slice(line.search(/\/[/*]/)))));

/** Whether any of those lines is still in `open`. With none it is the student's own, wherever it was typed. */
export const hasMark = (marks: Set<string>, open: Workspace): boolean => linesOf(open).some((line) => marks.has(line));

/** Whether opening `next` leaves anything of `open` behind, so that it needs a copy. */
export const leavesBehind = (open: OpenProgram, next: NextProgram): boolean =>
  !isWithin(open, { body: next.source, files: next.files });

const isText = (v: unknown): v is string => typeof v === "string";
/** What readEntry gave, which is good as it is: a list of a thousand is read again after every write. */
const checked = new WeakSet<object>();

/**
 * Stored entries are untrusted: another tab, an older build, or a hand edit
 * can leave anything there, and a wrong-shaped one would load an empty
 * program or show a name that is not text. A field this build does not know
 * stays on the entry, for the newer build that wrote it.
 */
function readEntry(v: unknown): RecentEntry[] {
  if (v == null || typeof v !== "object") return [];
  if (checked.has(v)) return [v as RecentEntry];
  const { files, args, launch, stem, ...entry } = v as RecentEntry;
  if (!isText(entry.id) || !isText(entry.name) || !isText(entry.body)) return [];
  if (typeof entry.savedAt !== "number" || !Number.isFinite(entry.savedAt)) return [];
  // Up to 2.10.0 a program with no comment was named by the clock.
  if (entry.name.startsWith("snippet ")) entry.name = nameForRecents(entry.body);
  const good: RecentEntry = {
    ...entry,
    ...(isSourceFiles(files) && files.length > 0 && { files }),
    ...(isText(args) && { args }),
    ...(isText(launch) && { launch }),
    ...(isText(stem) && { stem }),
  };
  checked.add(good);
  return [good];
}

/** Every kept program, and beside them the ten newest of the rest: assembling must not push out an only copy. */
function capped(list: RecentEntry[]): RecentEntry[] {
  let versions = 0;
  return list.filter((e) => e.kept || versions++ < MAX_VERSIONS);
}

/** The entries of the list they were read from, so that an unchanged list is read once. */
let known: { list: Stored[]; entries: RecentEntry[] } | null = null;

/** The stored entries, or those of `text`, which an event brought. Never changed in place. */
export function readRecents(text?: string): RecentEntry[] {
  const list = readList(text);
  if (known?.list !== list) known = { list, entries: capped(list.flatMap(readEntry)) };
  return known.entries;
}

export const sameProgram = (a: Workspace, b: Workspace): boolean =>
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

/** The list once `program` is in it, which another tab saved over, and the entry that has it. */
export function withSavedOver(program: OpenProgram, list: RecentEntry[]): { list: RecentEntry[]; holder: RecentEntry } {
  const holders = list.filter((e) => e.kept && isWithin(program, e));
  // The largest: a smaller one may go as a copy of it.
  const holder = holders.find((e) => holders.every((other) => isWithin(other, e))) ?? holders[0];
  if (holder) return { list, holder };
  const turn = list.some((e) => sameProgram(e, program)) ? "version" : "new";
  const entry = { ...toEntry(nameForRecents(program.body), { ...program, kept: true }), turn } as const;
  const listed = withEntry(entry, list);
  return { list: listed, holder: listed[0] };
}

/** Stores the list as it is. False when it does not fit, and then the stored one is untouched. */
export function storeRecents(list: RecentEntry[]): boolean {
  return storeWork({}, { list, mayGo: "nothing" });
}

/** The stored list when `next` opens. A program it brings back is the student's work from then on. */
export function recentsUnder(next?: NextProgram): RecentEntry[] {
  if (!next?.kept) return readRecents();
  return readRecents().map((e) => (e.body === next.source ? { ...e, kept: true, turn: undefined } : e));
}

/**
 * The list with the program another tab saved since this page last did, and
 * the entry that holds it, when `open` is about to be saved over it. Null when
 * the list can stay as `read` gives it. With `replaces`, a save of the program
 * that `open` takes the place of is no longer to come: it would take the room.
 */
export type WithTheirs = (
  open: Stored,
  read?: () => RecentEntry[],
  replaces?: boolean,
) => { list: RecentEntry[]; holding: RecentEntry[] } | null;

/**
 * Files `entry` before `next` takes its place, or with `dry` only finds out
 * whether it can. With room for both, `next` is left to the save that follows
 * a load half a second later. Without, both are written here and at once, and
 * what makes the room may be the list's own copy of `next`. No kept program
 * goes for an example nobody has changed: with no room for that, no program is
 * saved as the open one, since the list has the one before. False when there
 * is no room even so, and then nothing changed.
 */
export function fileBefore(
  next: NextProgram,
  entry: RecentEntry,
  withTheirs: WithTheirs = () => null,
  dry = false,
): boolean {
  const { source: body, files = [], stem } = next;
  const site = isSites(next);
  const under = recentsUnder(next);
  const theirs = withTheirs({ body, files }, () => under, !dry) ?? { list: under, holding: [] };
  const list = withEntry(entry, theirs.list);
  const holding = [list[0], ...theirs.holding];
  const opens = { ...savedAs({ body, files, stem, site }), ...(next.args && { [argsKey(body)]: next.args }) };
  const asItIs: RoomFor = { list, mayGo: "nothing" };
  if (storeWork(opens, { ...asItIs, dry: true }) && storeWork({}, { ...asItIs, dry })) return true;
  const room: RoomFor = { open: { body, files }, list, holding, dry };
  if (!site) return storeWork(opens, room);
  const none = { body: "", files: [] };
  return storeWork(opens, { ...room, mayGo: "copies" }) || storeWork(savedAs(none), { ...room, open: none });
}
