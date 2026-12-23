/**
 * The recent programs as the browser keeps them, each one a whole workspace.
 * The list is read again before every write, because another tab may have
 * added to it since this page last looked.
 */

import { isSourceFiles, sameWorkspace, type SourceFile } from "@/lib/playground/file-map";
import { safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";
import { firstToGo, KEY_RECENT } from "@/lib/playground/saved-work";

const MAX_RECENT = 10;
const MAX_NAME_CHARS = 48;

/** The first four fields are all that versions up to 2.10.0 wrote, and all they read. */
export interface RecentEntry {
  id: string;
  name: string;
  /** main.asm */
  body: string;
  savedAt: number;
  files?: SourceFile[];
  args?: string;
  /** Where a run starts, and the example that offers the choice. */
  launch?: string;
  stem?: string;
  /** It has helper files and something took its place, so this is their only copy. */
  kept?: boolean;
}

/** What an entry holds of a program, main.asm first. */
export type OpenProgram = Pick<RecentEntry, "body" | "files" | "args" | "launch" | "stem">;

export function hashString(s: string): string {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(16);
}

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

/** `replaced` when something is taking the program's place. */
export function toEntry(
  name: string,
  { body, files, args, launch, stem }: OpenProgram,
  replaced: boolean,
): RecentEntry {
  // One file keeps the id it always had. A pair's is its own, or 2.10.0 would put a lone main.asm in its place.
  const own = files?.length
    ? { id: hashString(JSON.stringify([body, files])), files, ...(replaced && { kept: true }) }
    : { id: hashString(body) };
  return { ...own, name, body, savedAt: Date.now(), args, launch, stem };
}

/** Whether opening `next` leaves anything of `open` behind, so that it needs a copy. */
export function leavesBehind(
  open: OpenProgram,
  next: { source: string; files?: SourceFile[] },
): boolean {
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

/**
 * The ten newest, and beside them the ten newest kept workspaces: assembling
 * ten versions of one program must not push out another one's only copy.
 */
function capped(list: RecentEntry[]): RecentEntry[] {
  const seen = { kept: 0, other: 0 };
  return list.filter((e) => seen[e.kept ? "kept" : "other"]++ < MAX_RECENT);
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

/** The list with `entry` on top, and in it once. */
export function withEntry(entry: RecentEntry, others: RecentEntry[]): RecentEntry[] {
  const kept = entry.kept || others.some((e) => e.kept && sameProgram(e, entry));
  return capped([kept ? { ...entry, kept } : entry, ...others.filter((e) => !sameProgram(e, entry))]);
}

/** Stores the list as it is. False when it does not fit, and then the stored one is untouched. */
export function storeRecents(list: RecentEntry[]): boolean {
  return safeSetItem(KEY_RECENT, JSON.stringify(list));
}

/** Stores the list, the oldest going while it does not fit. False when its first entry does not fit even alone. */
export function storeNewest(list: RecentEntry[]): boolean {
  let left = list;
  while (!storeRecents(left)) {
    if (left.length <= 1) return false;
    const out = firstToGo(left);
    const goes = out < 0 ? left.length - 1 : out;
    left = left.filter((_, i) => i !== goes);
  }
  return true;
}
