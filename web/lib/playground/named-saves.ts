"use client";

/**
 * Named bookmarks that survive a reload: the source, args, stdin, and step
 * count needed to reach one step again. Restore re-assembles and steps forward
 * instead of storing registers and memory, so a bookmark stays small and can
 * be exported.
 */

import { safeGetItem } from "@/lib/playground/safe-storage";
import { storeWork } from "@/lib/playground/saved-work";
import { subscribeStored, writeStored } from "@/lib/hooks/use-stored-setting";

export interface NamedSave {
  name: string;
  source: string;
  args?: string;
  stdin?: string;
  /** The machine's count, which a restore goes to. */
  stepCount: number;
  /** The same moment as the page counts it. Older bookmarks have none. */
  step?: number;
  /** ISO-8601 timestamp; the UI sorts by this when present. */
  savedAt: string;
}

export interface SaveBundle {
  version: 1;
  saves: NamedSave[];
}

const STORAGE_KEY = "aarch64-playground:named-saves";

/** Calls back when the saves change, in this tab or another; returns the unsubscribe. */
export function subscribeSaves(callback: () => void): () => void {
  return subscribeStored(STORAGE_KEY, callback);
}

function readAll(): NamedSave[] {
  const raw = safeGetItem(STORAGE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidSave);
  } catch {
    return [];
  }
}

function writeAll(saves: NamedSave[]): boolean {
  // Quota / private mode: report it. Swallowing the failure let an overwrite
  // render the STALE record as if the update landed.
  const text = JSON.stringify(saves);
  return storeWork({ [STORAGE_KEY]: text }) && writeStored(STORAGE_KEY, text);
}

function isValidSave(v: unknown): v is NamedSave {
  if (v == null || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return (
    typeof o.name === "string" &&
    o.name.length > 0 &&
    typeof o.source === "string" &&
    typeof o.stepCount === "number" &&
    // An imported bundle is untrusted: a 1e12 or negative count passed
    // the bare typeof check and drove the restore loop unbounded.
    Number.isInteger(o.stepCount) &&
    o.stepCount >= 0 &&
    o.stepCount <= 10_000_000 &&
    (o.step === undefined || (Number.isInteger(o.step) && (o.step as number) >= 0)) &&
    // args/stdin are optional strings; an imported bundle is untrusted, and
    // a non-string here would later crash the restore (`args.split(...)`).
    (o.args === undefined || typeof o.args === "string") &&
    (o.stdin === undefined || typeof o.stdin === "string") &&
    typeof o.savedAt === "string"
  );
}

export function listSaves(): NamedSave[] {
  return readAll();
}

export function getSave(name: string): NamedSave | null {
  return readAll().find((s) => s.name === name) ?? null;
}

/** Returns whether the bookmark actually reached storage. */
export function putSave(save: NamedSave): boolean {
  const all = readAll();
  const idx = all.findIndex((s) => s.name === save.name);
  if (idx >= 0) all[idx] = save;
  else all.push(save);
  return writeAll(all);
}

export function removeSave(name: string): boolean {
  const all = readAll().filter((s) => s.name !== name);
  return writeAll(all);
}

export function clearSaves(): boolean {
  return writeAll([]);
}

export function exportBundle(): SaveBundle {
  return { version: 1, saves: readAll() };
}

export type ImportResult =
  | { ok: false; reason: "not-a-bundle" }
  | { ok: true; added: number; skipped: number; stored: boolean };

/**
 * Validate + merge a foreign bundle. Existing names take precedence (no
 * clobber). A structurally wrong payload is a distinct outcome, not a zero
 * count; the flat counts let the panel green-check a rejection.
 */
export function importBundle(bundle: unknown): ImportResult {
  if (
    bundle == null ||
    typeof bundle !== "object" ||
    (bundle as { version?: unknown }).version !== 1 ||
    !Array.isArray((bundle as { saves?: unknown }).saves)
  ) {
    return { ok: false, reason: "not-a-bundle" };
  }
  const existing = readAll();
  const existingNames = new Set(existing.map((s) => s.name));
  let added = 0;
  let skipped = 0;
  const incoming = (bundle as { saves: unknown[] }).saves;
  for (const candidate of incoming) {
    if (!isValidSave(candidate)) {
      skipped++;
      continue;
    }
    if (existingNames.has(candidate.name)) {
      skipped++;
      continue;
    }
    existing.push(candidate);
    existingNames.add(candidate.name);
    added++;
  }
  const stored = added > 0 ? writeAll(existing) : true;
  return { ok: true, added, skipped, stored };
}
