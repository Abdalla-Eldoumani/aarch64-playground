"use client";

import { useId, useRef, useState } from "react";
import { useToast } from "@/components/ui/Toast";
import { useNamedSaves } from "@/lib/hooks/use-named-saves";
import { MAX_BOOKMARK_JSON_BYTES, checkUploadSize } from "@/lib/playground/upload-guard";
import type { HandoffPayload } from "@/lib/playground/playground-handoff";

export interface SavesPanelProps {
  /** Session save-state names from the live hub. */
  savedStates: string[];
  onSaveState: (name: string) => void;
  onLoadState: (name: string) => void;
  onDeleteState: (name: string) => void;
  /** Current editor buffer + args, captured into a persistent bookmark. */
  source: string;
  args: string;
  /** How far the program is, as the machine counts it and as the page does:
   *  null while nobody knows that one. */
  stepCount: number;
  step: number | null;
  /** Delivers the bookmarked program (source, args, stdin) as a full
   *  program handoff, so the machine resets and the bookmark's inputs
   *  become the seeds every later assemble re-applies. False when the
   *  student declines to replace their edits or checks. */
  onLoadProgram: (payload: HandoffPayload) => boolean;
  onRestoreBookmark: (params: {
    source: string;
    args?: string;
    stdin?: string;
    stepCount: number;
  }) => Promise<{
    success: boolean;
    stepped: number;
    /** The step the page shows there. */
    step: number;
    /** Files are kept, which may have changed since the bookmark was made. */
    hasFiles?: boolean;
  }>;
}

/**
 * Two persistence surfaces stacked in one panel: ephemeral session
 * save-states (in the live hub) and persistent bookmarks (localStorage via
 * useNamedSaves, with JSON export/import). Restoring a bookmark drives the
 * hub through assemble + stdin + step-to-count so the CPU lands where the
 * bookmark was taken.
 */
export function SavesPanel({
  savedStates,
  onSaveState,
  onLoadState,
  onDeleteState,
  source,
  args,
  stepCount,
  step,
  onLoadProgram,
  onRestoreBookmark,
}: SavesPanelProps) {
  const namedSaves = useNamedSaves();
  const toast = useToast();
  const [saveName, setSaveName] = useState("");
  const [bookmarkName, setBookmarkName] = useState("");
  const bookmarkImportRef = useRef<HTMLInputElement>(null);
  const id = useId();

  return (
    <div className="tab-body">
      <div className="tab-two">
        <section aria-labelledby={`${id}-now`}>
          <h2 id={`${id}-now`} className="mb-1 text-label font-semibold text-soft">
            This moment
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (saveName.trim()) {
                onSaveState(saveName.trim());
                setSaveName("");
              }
            }}
            className="mb-1.5 flex items-center gap-1.5"
          >
            <label htmlFor={`${id}-save`} className="text-soft">
              Name
            </label>
            <input
              id={`${id}-save`}
              type="text"
              value={saveName}
              onChange={(e) => setSaveName(e.target.value)}
              placeholder="before the loop"
              className="field field-code field-low min-w-0 max-w-[420px] flex-1 text-button"
              aria-label="save state name"
            />
            <button type="submit" className="btn btn-paper">
              Save
            </button>
          </form>
          {savedStates.length === 0 && (
            <p className="text-soft">Come back to this exact step later in this visit.</p>
          )}
          <ul className="max-w-[520px]">
            {savedStates.map((name) => (
              <li key={name} className="flex items-center gap-1">
                <span className="mr-auto min-w-0 truncate font-listing font-semibold">{name}</span>
                <button type="button" onClick={() => onLoadState(name)} aria-label="load" className="tab touch-target">
                  Load
                </button>
                <button type="button" onClick={() => onDeleteState(name)} aria-label="delete" className="tab touch-target">
                  Delete
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby={`${id}-kept`} className="tab-aside">
          <h2 id={`${id}-kept`} className="mb-1 text-label font-semibold text-soft">
            Bookmarks, kept on this computer
          </h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const name = bookmarkName.trim();
              if (!name) return;
              const stored = namedSaves.put({
                name,
                source,
                args: args || undefined,
                stepCount,
                step: step ?? undefined,
                savedAt: new Date().toISOString(),
              });
              // An overwrite that failed to store keeps rendering the stale
              // record; without the toast that reads as a successful update.
              if (!stored) {
                toast.error("bookmark not saved: browser storage is full or blocked. export json to keep this one, or delete old bookmarks");
                return;
              }
              setBookmarkName("");
            }}
            className="mb-1.5 flex items-center gap-1.5"
          >
            <label htmlFor={`${id}-bookmark`} className="text-soft">
              Name
            </label>
            <input
              id={`${id}-bookmark`}
              type="text"
              value={bookmarkName}
              onChange={(e) => setBookmarkName(e.target.value)}
              placeholder="lab 4"
              className="field field-code field-low min-w-0 flex-1 text-button"
              aria-label="bookmark name"
            />
            <button type="submit" className="btn btn-paper">
              Bookmark
            </button>
          </form>
          <ul>
            {namedSaves.saves.map((s) => (
              <li key={s.name} className="flex items-center gap-1">
                <span
                  className="mr-auto min-w-0 truncate font-listing font-semibold"
                  title={`${s.step === undefined ? "" : `step ${s.step}, `}saved ${s.savedAt}`}
                >
                  {s.name}
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    // A bookmark is a program delivery: the handoff resets
                    // the machine and installs the bookmark's args and
                    // stdin as the current seeds, so a later manual
                    // re-assemble replays the bookmark's inputs instead of
                    // whatever program was loaded before it.
                    const loaded = onLoadProgram({
                      source: s.source,
                      label: s.name,
                      args: s.args,
                      stdin: s.stdin,
                    });
                    if (!loaded) return;
                    try {
                      const verdict = await onRestoreBookmark({
                        source: s.source,
                        args: s.args,
                        stdin: s.stdin,
                        stepCount: s.stepCount,
                      });
                      // Report what actually happened: a failed assemble and a
                      // short walk each need their own message.
                      const files = verdict.hasFiles ? ", with the files as they are now" : "";
                      if (!verdict.success) {
                        toast.error(`${s.name} no longer assembles. fix the source, then bookmark it again`);
                      } else if (verdict.stepped < s.stepCount) {
                        toast.show(`restored ${s.name} (stopped at step ${verdict.step}${s.step === undefined ? "" : ` of ${s.step}`})${files}`);
                      } else {
                        toast.show(`restored ${s.name} (step ${verdict.step})${files}`);
                      }
                    } catch {
                      toast.error(`restore failed for ${s.name}`);
                    }
                  }}
                  aria-label="load"
                  className="tab touch-target"
                >
                  Load
                </button>
                <button type="button" onClick={() => namedSaves.remove(s.name)} aria-label="delete" className="tab touch-target">
                  Delete
                </button>
              </li>
            ))}
          </ul>
          <div className="mt-1.5 flex gap-1.5">
            <button
              type="button"
              aria-label="export json"
              title="copy your bookmarks as json"
              onClick={async () => {
                const bundle = namedSaves.exportBundle();
                try {
                  await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
                  toast.show(`exported ${bundle.saves.length} bookmark${bundle.saves.length === 1 ? "" : "s"} to clipboard`);
                } catch {
                  toast.error("clipboard write failed");
                }
              }}
              className="btn btn-paper"
            >
              Export
            </button>
            <button
              type="button"
              aria-label="import json"
              title="add bookmarks from a json file"
              onClick={() => bookmarkImportRef.current?.click()}
              className="btn btn-paper"
            >
              Import
            </button>
          </div>
          <input
            ref={bookmarkImportRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const sizeError = checkUploadSize(file.size, MAX_BOOKMARK_JSON_BYTES, "bookmark file");
              if (sizeError) {
                toast.error(sizeError);
                e.target.value = "";
                return;
              }
              try {
                const text = await file.text();
                const parsed = JSON.parse(text);
                const result = namedSaves.importBundle(parsed);
                // Three real outcomes: a flat count would green-check a
                // structurally wrong file.
                if (!result.ok) {
                  toast.error("that file is not a bookmark bundle (expected version 1 with a saves list)");
                } else if (!result.stored) {
                  toast.error("import failed: browser storage is full or blocked");
                } else if (result.added === 0 && result.skipped > 0) {
                  toast.error(`no bookmarks imported: all ${result.skipped} entries were invalid or already saved`);
                } else {
                  toast.show(`imported ${result.added}, skipped ${result.skipped}`);
                }
              } catch {
                toast.error("invalid bookmark bundle");
              } finally {
                e.target.value = "";
              }
            }}
            aria-label="import bookmark bundle"
          />
        </section>
      </div>
    </div>
  );
}
