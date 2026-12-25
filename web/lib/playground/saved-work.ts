/**
 * Storing the student's own work, and the one rule for a browser with no room:
 *
 * A recent program goes only while the store is full, one at a time. First
 * one that is whole somewhere else, open or in another of the list, then one
 * that is not `kept`, then an older version of an example the student changed
 * again since, then the oldest. Never one that holds what the write itself
 * replaces, nor the newest that something replaced, which the page last said
 * is under recent, unless it is open again. A write that would need them fails
 * and changes nothing, so whatever is about to replace a program asks first.
 *
 * Kept small and free of the workspace code, because the practice pages load
 * it too.
 */

import { tellStored } from "@/lib/hooks/use-stored-setting";
import { KEY_CURRENT, safeGetItem, safeRemoveItem, safeSetItem } from "@/lib/playground/safe-storage";

export const KEY_FILES = "aarch64-playground:multi-files";
export const KEY_RECENT = "aarch64-playground:auto-save:recent";
/** One character, so that it can try a gap of one. */
const KEY_TRIAL = "~";

type StoredFile = { name?: unknown; body?: unknown; id?: unknown; same?: unknown } | null;
/** A program as storage holds it, unchecked: another tab, an older build or a hand edit wrote it. */
export type Stored = {
  body?: unknown;
  files?: unknown;
  kept?: unknown;
  savedAt?: unknown;
  stem?: unknown;
  site?: unknown;
  typed?: unknown;
} | null;

const filesOf = (p: Stored) => (Array.isArray(p?.files) ? (p.files as StoredFile[]) : []);

function parseList(text: string | null): Stored[] {
  try {
    const list = JSON.parse(text ?? "[]") as unknown;
    if (Array.isArray(list)) return list as Stored[];
  } catch {
    // malformed, as good as empty
  }
  return [];
}

/**
 * A file this long is in the stored list once: the first program that has it
 * holds it under a number, and the others name the number. Twenty edits of one
 * example would otherwise hold twenty copies of the site's own files.
 */
const LONG = 1000;
/** Four digits, so that every number takes the same room. */
const FIRST_ID = 1000;
const isLong = (f: StoredFile) => typeof f?.body === "string" && f.body.length >= LONG;

/** The list as it is stored. */
function toText(list: Stored[]): string {
  const ids = new Map<unknown, number>();
  const pack = (f: StoredFile) => {
    if (!isLong(f)) return f;
    const same = ids.get(f?.body);
    if (same !== undefined) return { name: f?.name, same };
    const id = FIRST_ID + ids.size;
    ids.set(f?.body, id);
    return { name: f?.name, body: f?.body, id };
  };
  const toJson = (e: Stored) => {
    const { text, long } = sizeOf(e);
    return long.length > 0 ? JSON.stringify({ ...e, files: filesOf(e).map(pack) }) : text;
  };
  return `[${list.map(toJson).join(",")}]`;
}

/** The list as last read or written, good for as long as the store holds that text. Never changed in place. */
let latest = { text: "[]", list: [] as Stored[] };

/** The stored list, each file with its text. A file whose text is gone is left out, never given another's. */
export function readList(text = safeGetItem(KEY_RECENT) ?? "[]"): Stored[] {
  if (text === latest.text) return latest.list;
  const list = parseList(text);
  const texts = new Map(list.flatMap(filesOf).map((f) => [f?.id, f?.body]));
  const unpack = (f: StoredFile) => {
    if (f?.id !== undefined) return [{ name: f.name, body: f.body }];
    if (f?.same === undefined) return [f];
    return texts.has(f.same) ? [{ name: f.name, body: texts.get(f.same) }] : [];
  };
  latest = {
    text,
    list: list.map((e) => (filesOf(e).length > 0 ? { ...e, files: filesOf(e).flatMap(unpack) } : e)),
  };
  return latest.list;
}

/** Whether `other` has all of `program`: main.asm, unless that is blank, and every file by its name and text. */
export function isWithin(program: Stored, other: Stored): boolean {
  const main = program?.body;
  if (typeof main === "string" && main !== other?.body && main.trim() !== "") return false;
  return filesOf(program).every((f) => filesOf(other).some((o) => o?.name === f?.name && o?.body === f?.body));
}

/** Safari counts bytes, two to every character of a text that has one past ÿ. The others count characters. */
const isDouble = (text: string) => navigator.vendor.startsWith("Apple") && /[^\0-\xff]/.test(text);
const weigh = (text: string) => text.length * (isDouble(text) ? 2 : 1);

type Size = { chars: number; double: boolean };
type Part = Size & { text: string; long: string[] };
const sizes = new WeakMap<object, Part>();

/** A program's part of the stored list while another holds its long files. Worked out once. */
function sizeOf(e: Stored): Part {
  const known = e && sizes.get(e);
  if (known) return known;
  const long = filesOf(e).filter(isLong);
  const files = filesOf(e).map((f) => (isLong(f) ? { name: f?.name, same: FIRST_ID } : f));
  const text = JSON.stringify(long.length > 0 ? { ...e, files } : e);
  const size = { text, chars: text.length, double: isDouble(text), long: long.map((f) => f?.body as string) };
  if (e && typeof e === "object") sizes.set(e, size);
  return size;
}

/** What toText(list) weighs, without writing it. `texts` has the sizes of the long files seen so far. */
function weighList(list: Stored[], texts: Map<string, Size>): number {
  let [chars, double] = [Math.max(2, list.length + 1), false];
  const add = (size: Size) => {
    chars += size.chars;
    double ||= size.double;
  };
  const held = new Set<string>();
  for (const e of list) {
    const size = sizeOf(e);
    add(size);
    for (const text of size.long) {
      if (held.has(text)) continue;
      held.add(text);
      // "body":<text>,"id":1000 where the others have "same":1000.
      const it = texts.get(text) ?? { chars: JSON.stringify(text).length + 6, double: isDouble(text) };
      texts.set(text, it);
      add(it);
    }
  }
  return chars * (double ? 2 : 1);
}

/** Whether the store takes `more` than it holds, tried with a text of that length and taken back. */
function hasRoom(more: number): boolean {
  if (more <= 0) return true;
  const fits = safeSetItem(KEY_TRIAL, "x".repeat(more - KEY_TRIAL.length));
  safeRemoveItem(KEY_TRIAL);
  return fits;
}

/** What a write changed: each key's text before it, and after. */
export type Written = { key: string; was: string | null; value: string }[];
/** Told of every write, for two-tabs, which only the full playground loads. */
export const writes = { onStored: null as ((written: Written) => void) | null };

/** Writes all of `values` or none. What shrinks goes first, to make the room the rest needs. */
export function storeAll(values: Record<string, string>): boolean {
  const changed = Object.entries(values)
    .map(([key, value]) => ({ key, value, was: safeGetItem(key) }))
    .filter(({ value, was }) => value !== was)
    .sort((a, b) => a.value.length - (a.was?.length ?? 0) - (b.value.length - (b.was?.length ?? 0)));
  const failed = changed.findIndex(({ key, value }) => !safeSetItem(key, value));
  // Backwards, so the store is never fuller than it has been.
  for (const { key, was } of changed.slice(0, Math.max(failed, 0)).reverse()) {
    if (was === null) safeRemoveItem(key);
    else safeSetItem(key, was);
  }
  if (failed < 0) writes.onStored?.(changed);
  return failed < 0;
}

/**
 * The programs of `list` in the order they go, as the list that is `left` after so many of them. The first `safe`
 * cost no kept program its last copy. `open` is stored beside the list, and `holding` has to stay.
 */
function leaving(list: Stored[], open: Stored, holding: Stored[]) {
  const order: { gone: Stored; holder?: Stored; younger?: Stored }[] = [];
  const left = (count = order.length) => {
    const after = new Map<Stored, Stored | undefined>();
    for (const { gone, holder, younger } of order.slice(0, count)) {
      if (holder) after.set(holder, undefined);
      after.set(gone, younger);
    }
    const now: Stored[] = [];
    for (let e of list as (Stored | undefined)[]) {
      while (e !== undefined && after.has(e)) e = after.get(e);
      if (e !== undefined) now.push(e);
    }
    return now;
  };
  const place = new Map(list.map((e, i) => [e, i]));
  const drop = (gone: Stored, holder?: Stored) => {
    // An older program that has all of it takes its age and place, or the promise would go with the older one.
    if (gone?.kept && holder && place.get(holder)! > place.get(gone)!) {
      const younger = { ...holder, savedAt: gone.savedAt };
      if (stays.includes(holder)) stays.push(younger);
      place.set(younger, place.get(gone)!);
      order.push({ gone, holder, younger });
    } else order.push({ gone });
  };
  const oldestFirst = () => left().reverse();
  const stays = [...holding, list.find((e) => e?.kept)];

  const mains = new Map<unknown, number>();
  for (const e of list) mains.set(e?.body, (mains.get(e?.body) ?? 0) + 1);
  for (const e of oldestFirst()) {
    if (isWithin(e, open)) drop(e);
    // With a main.asm of its own, it is whole in no other.
    else if (!stays.includes(e) && (mains.get(e?.body) !== 1 || String(e?.body).trim() === "")) {
      // One that is not kept goes before any that is, so it cannot hold that one's copy.
      const holder = left().find((other) => other !== e && (other?.kept || !e?.kept) && isWithin(e, other));
      if (holder) drop(e, holder);
    }
  }
  for (const e of oldestFirst()) if (!e?.kept) drop(e);
  const safe = order.length;

  for (const e of oldestFirst()) {
    if (stays.includes(e) || !e?.stem) continue;
    const isTyped = open?.typed === true && !open.site && open.stem === e.stem;
    if (isTyped || list.slice(0, place.get(e)).some((o) => o?.kept && o.stem === e.stem)) drop(e);
  }
  for (const e of oldestFirst()) if (!stays.includes(e)) drop(e);
  return { left, safe, all: order.length };
}

export type RoomFor = {
  /** The program that will be the open one. Without it, the stored one. */
  open?: Stored;
  /** The recent programs as they are to be. Without it, the stored ones. */
  list?: Stored[];
  /** The programs of `list` that hold what this write replaces. */
  holding?: Stored[];
  /** What may go to make the room: nothing, only what costs no kept program its last copy, or any but the newest. */
  mayGo?: "nothing" | "copies" | "any";
  /** Changes nothing and only says whether it would fit. */
  dry?: boolean;
};

/**
 * The one way the student's own work is written: the open program, the recent
 * ones, a bookmark, a practice answer. Writes `values` and as many of `list`
 * as fit beside them, or nothing. The room is worked out by adding up, so the
 * list is written once, however many programs have to go.
 */
export function storeWork(
  values: Record<string, string>,
  { open, list, holding = [], mayGo = "any", dry }: RoomFor = {},
): boolean {
  if (!list && storeAll(values)) return true;
  if (!list && mayGo === "nothing") return false;
  const from = list ?? readList();
  const beside = open ?? { body: safeGetItem(KEY_CURRENT), files: parseList(safeGetItem(KEY_FILES)) };
  const { left, safe, all } =
    mayGo === "nothing" ? { left: () => from, safe: 0, all: 0 } : leaving(from, beside, holding);
  const last = mayGo === "copies" ? safe : all;

  const others = Object.entries({ ...values, [KEY_RECENT]: "" }).reduce((sum, [key, value]) => {
    const was = safeGetItem(key);
    return sum + weigh(value) - (was === null ? -key.length : weigh(was));
  }, 0);
  const texts = new Map<string, Size>();
  const fits = (gone: number) => hasRoom(others + weighList(left(gone), texts));
  if (!fits(last)) return false;
  if (dry) return true;
  let [fewest, most] = [0, last];
  while (fewest < most) {
    const gone = (fewest + most) >> 1;
    if (fits(gone)) most = gone;
    else fewest = gone + 1;
  }
  // The first try lands, unless this browser counts in some other way: then by halves of what is left.
  for (let gone = fewest; ; gone = (gone + last + 1) >> 1) {
    const now = left(gone);
    const text = toText(now);
    if (storeAll({ ...values, [KEY_RECENT]: text })) {
      // The browser's own copy of the text: two of those compare many times faster than one of them and one of ours.
      latest = { text: safeGetItem(KEY_RECENT) ?? "[]", list: now };
      tellStored(KEY_RECENT, latest.text);
      return true;
    }
    if (gone === last) return false;
  }
}
