/**
 * Two tabs that write at the same moment. A tab's writes reach the others a
 * little later, so each can write over what the other has just stored without
 * having seen it. So a tab names each of its writes, beside the last one of
 * another tab that it knew of. A tab that hears of a write that did not know
 * of its own puts the two together: what either one added stays, what either
 * one took out is gone, and what either one had open is in the store. Both
 * tabs do it and come to the same programs, so one is enough when the other
 * has closed.
 */

import { loadSavedProgram } from "@/lib/playground/auto-save";
import {
  hashString,
  KEY_EXAMPLE,
  readRecents,
  sameProgram,
  savedAs,
  withSavedOver,
  type OpenProgram,
  type RecentEntry,
} from "@/lib/playground/recent-programs";
import { KEY_CURRENT, safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";
import { isWithin, KEY_FILES, KEY_RECENT, storeWork, writes, type Written } from "@/lib/playground/saved-work";

/** Written after a write to any of the shared keys: its id, the last of another tab's it knew of, and its programId. */
const KEY_WRITE = "aarch64-playground:auto-save:write";
const PROGRAM_KEYS = [KEY_CURRENT, KEY_FILES, KEY_EXAMPLE];
const SHARED_KEYS = [...PROGRAM_KEYS, KEY_RECENT];
/** How long a write can be on its way to a busy tab. */
const ON_ITS_WAY_MS = 1000;

/** The shared keys as some write left them. The list, which can be long, only when a write changed it. */
type Texts = Record<string, string | null>;
const textsOf = (written: Written, part: "was" | "value"): Texts =>
  Object.fromEntries(written.map((change) => [change.key, change[part]]));

/** This tab's writes that the others may not know of, the last one last, each with the program it was written `over`,
 *  and the texts before the first of them. */
let ours: { id: string; at: number; after: Texts; over: Texts }[] = [];
let before: Texts = {};
/** What the others wrote meanwhile, and those of theirs that nobody knows of without knowing of ours. */
let theirs: Texts | null = null;
let later: string[] = [];
let [ownId, theirId] = ["", "nobody"];
/** The programs that the last few of their writes left. */
let wholeIds: string[] = [];
/** What a tab has or can have read of a write that was half through: programs that nobody had. */
let halves: OpenProgram[] = [];

/** Tells one program from one tab's main.asm beside another's files. */
const programId = (body: string | null, files: string | null) => hashString(`${body} ${files}`).padStart(8, "0");
const storedId = () => programId(safeGetItem(KEY_CURRENT), safeGetItem(KEY_FILES));
const programIn = (texts: Texts) => loadSavedProgram((key) => texts[key] ?? null);

const noteHalf = (texts: Texts) => {
  halves = [programIn(texts), ...halves.slice(0, 7)];
};

function noteOwn(all: Written): void {
  const written = all.filter(({ key }) => SHARED_KEYS.includes(key));
  if (written.length === 0) return;
  const stored = safeGetItem(KEY_WRITE)?.split(" ")[0] ?? ownId;
  if (stored !== ownId) theirId = stored;
  ownId = Math.random().toString(36).slice(2, 8).padEnd(6, "0");
  // The same length every time, so a full store takes it.
  safeSetItem(KEY_WRITE, `${ownId} ${theirId} ${storedId()}`);

  const at = Date.now();
  while (ours.length > 0 && at - ours[0].at > ON_ITS_WAY_MS) Object.assign(before, ours.shift()!.after);
  if (ours.length === 0) [before, theirs] = [{}, null];
  const now = textsOf(written, "value");
  for (const key of PROGRAM_KEYS) now[key] ??= safeGetItem(key);
  const over = { ...now, ...textsOf(written, "was") };
  if (now[KEY_CURRENT] !== over[KEY_CURRENT] && now[KEY_FILES] !== over[KEY_FILES]) {
    for (const key of [KEY_CURRENT, KEY_FILES]) noteHalf({ ...over, [key]: now[key] });
  }
  before = { ...over, ...before };
  ours.push({ id: ownId, at, after: { ...ours.at(-1)?.after, ...now }, over });
  later = [];
}

/** What two lists come to that were both made from `was`. */
function mergeLists(was: RecentEntry[], a: RecentEntry[], b: RecentEntry[]): RecentEntry[] {
  const [old, inA, inB] = [was, a, b].map((list) => new Map(list.map((e) => [e.id, e])));
  return [...a, ...b.filter((e) => !inA.has(e.id))]
    .flatMap((e) => {
      const [x, y] = [inA.get(e.id), inB.get(e.id)];
      if (x && y) {
        const [kept, turn] = [x.kept || y.kept, x.turn && y.turn];
        return e.kept === kept && e.turn === turn ? [e] : [{ ...e, kept, turn }];
      }
      // In one of them: that tab has just filed it, or the other has taken it out.
      return old.get(e.id)?.savedAt === e.savedAt ? [] : [e];
    })
    .sort((x, y) => y.savedAt - x.savedAt);
}

/** Stores what `mine` and `other` come to, both written over `was`. */
function putTogether(was: Texts, mine: Texts, other: Texts, isMineFirst: boolean): void {
  const programs = [mine, other].map(programIn);
  const stored = loadSavedProgram();
  // The two can have landed one's main.asm beside the other's files. Both tabs choose the same one to be open.
  const isWhole = programs.some((program) => sameProgram(program, stored)) || wholeIds.includes(storedId());
  const open = isWhole ? stored : programs[isMineFirst ? 0 : 1];
  const [old, a, b] = [was, mine, other].map((texts) => readRecents(texts[KEY_RECENT] ?? "[]"));
  let list = mergeLists(old, a, b);
  const holding: RecentEntry[] = [];
  for (const program of programs) {
    if (program.site || isWithin(program, open)) continue;
    const listed = withSavedOver(program, list);
    list = listed.list;
    holding.push(listed.holder);
  }
  // One tab can have saved over the other's program, and listed it, when it had only half of that. It goes once
  // both of its parts are in other programs.
  const isHalf = (e: RecentEntry) => {
    if (old.some((was) => sameProgram(was, e)) || !halves.some((half) => sameProgram(half, e))) return false;
    const others = [...programs, ...list].filter((program) => !sameProgram(program, e));
    return (
      others.some((program) => program.body === e.body) &&
      others.some((program) => sameProgram({ ...program, body: e.body }, e))
    );
  };
  list = list.filter((e) => !isHalf(e));
  // Only for what is missing, what is half, or what one tab cleared: the two would answer each other for ever over the rest.
  const now = new Map(readRecents().map((e) => [e.id, e]));
  const hasHalf = [...now.values()].some(isHalf);
  const isCleared = (a.length === 0 || b.length === 0) && list.length < now.size;
  const isThere = (e: RecentEntry, as = now.get(e.id)) => !e.kept || (as?.kept && (e.turn || !as.turn));
  if (isWhole && !isCleared && !hasHalf && list.every((e) => isThere(e))) return;
  storeWork(isWhole ? {} : savedAs(open), { open, list, holding });
}

/** Another tab wrote `id`, `knew` was the last it knew of, and `program` is the one the store held for it then. */
function hearTheirs([id, knew, program]: string[], written: Written): void {
  theirId = id;
  wholeIds = [program, ...wholeIds.slice(0, 7)];
  const known = ours.findIndex((own) => own.id === knew);
  const last = ours.at(-1);
  if (!last || last === ours[known] || later.includes(knew)) {
    ours = [];
    return;
  }
  // The store has theirs now, so whoever knows of that one knows of ours, which came before it.
  if (safeGetItem(KEY_WRITE)?.startsWith(id)) later.push(id);
  // What both had last seen. A list that neither has written is the stored one.
  const list = { [KEY_RECENT]: safeGetItem(KEY_RECENT) };
  const was: Texts = { ...list, ...textsOf(written, "was"), ...before, ...ours[known]?.after };
  const now = textsOf(written, "value");
  // Ours that found only half of this one in the store.
  const early = ours.filter(
    ({ over }) =>
      (now[KEY_CURRENT] === over[KEY_CURRENT] || now[KEY_FILES] === over[KEY_FILES]) &&
      programId(over[KEY_CURRENT], over[KEY_FILES]) !== program,
  );
  // What it did not change, it had from one of these. Its program is the pair that has the id.
  const seen = [now, theirs ?? {}, ...ours.map((own) => own.after), was];
  const held = (key: string) => seen.flatMap((texts) => (key in texts ? [texts[key]] : []));
  let pair = [was[KEY_CURRENT], was[KEY_FILES]];
  for (const body of held(KEY_CURRENT)) {
    const files = held(KEY_FILES).find((text) => programId(body, text) === program);
    if (files !== undefined) pair = [body, files];
  }
  const whole = { [KEY_CURRENT]: pair[0], [KEY_FILES]: pair[1] };
  for (const { over, after } of early) {
    noteHalf(over);
    // A write to the list alone left the store's program as it was, so half.
    if (after[KEY_CURRENT] === over[KEY_CURRENT] && after[KEY_FILES] === over[KEY_FILES]) Object.assign(after, whole);
  }
  theirs = { ...(ours[known]?.after ?? theirs ?? was), ...now, ...whole };
  putTogether(was, { [KEY_RECENT]: was[KEY_RECENT], ...last.after }, theirs, last.id > id);
}

/** Names this tab's writes and listens for the others'. Returns the end of it. */
export function followOtherTabs(): () => void {
  let written: Written = [];
  const follow = ({ key, oldValue, newValue }: StorageEvent) => {
    if (key === KEY_WRITE && newValue) {
      const all = written;
      written = [];
      hearTheirs(newValue.split(" "), all);
    } else if (key && SHARED_KEYS.includes(key)) {
      const again = written.find((change) => change.key === key);
      if (again) again.value = newValue ?? "";
      else written.push({ key, was: oldValue, value: newValue ?? "" });
    }
  };
  writes.onStored = noteOwn;
  window.addEventListener("storage", follow);
  return () => {
    writes.onStored = null;
    window.removeEventListener("storage", follow);
  };
}
