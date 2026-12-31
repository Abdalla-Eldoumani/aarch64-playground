"use client";

import { useRef, useState } from "react";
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
  stepCount: number;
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
  onLoadProgram,
  onRestoreBookmark,
}: SavesPanelProps) {
  const namedSaves = useNamedSaves();
  const toast = useToast();
  const [saveName, setSaveName] = useState("");
  const [bookmarkName, setBookmarkName] = useState("");
  const bookmarkImportRef = useRef<HTMLInputElement>(null);

  return (
    <div className="p-3 text-xs flex flex-col h-full overflow-auto">
      <h2 className="text-[var(--text-secondary)] uppercase tracking-wider text-[12px] mb-2">
        save states (this session)
      </h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (saveName.trim()) {
            onSaveState(saveName.trim());
            setSaveName("");
          }
        }}
        className="flex gap-1 mb-2"
      >
        <input
          type="text"
          value={saveName}
          onChange={(e) => setSaveName(e.target.value)}
          placeholder="checkpoint name"
          className="touch-target flex-1 bg-[var(--bg-sunken)] border border-[var(--border)] rounded px-2 py-0.5 text-[12px] text-[var(--text-primary)]"
          aria-label="save state name"
        />
        <button
          type="submit"
          className="touch-target px-2 py-0.5 text-[12px] rounded bg-[var(--cyan-dim)] hover:bg-[var(--cyan)] hover:text-[var(--on-cyan)] text-[var(--text-primary)]"
        >
          save
        </button>
      </form>
      <ul className="space-y-1 mb-4">
        {savedStates.length === 0 && (
          <li className="text-[12px] text-[var(--text-secondary)]">
            no saved states yet.
          </li>
        )}
        {savedStates.map((name) => (
          <li
            key={name}
            className="flex items-center justify-between gap-2 font-mono"
          >
            <span className="text-[var(--text-primary)] truncate">{name}</span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onLoadState(name)}
                className="touch-target text-[12px] text-[var(--cyan)] hover:underline"
              >
                load
              </button>
              <button
                type="button"
                onClick={() => onDeleteState(name)}
                className="touch-target text-[12px] text-[var(--text-secondary)] hover:text-[var(--danger)]"
              >
                delete
              </button>
            </div>
          </li>
        ))}
      </ul>

      <div className="flex items-center justify-between mb-2">
        <h2 className="text-[var(--text-secondary)] uppercase tracking-wider text-[12px]">
          bookmarks (persistent)
        </h2>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={async () => {
              const bundle = namedSaves.exportBundle();
              try {
                await navigator.clipboard.writeText(JSON.stringify(bundle, null, 2));
                toast.show(`exported ${bundle.saves.length} bookmark${bundle.saves.length === 1 ? "" : "s"} to clipboard`);
              } catch {
                toast.error("clipboard write failed");
              }
            }}
            className="touch-target text-[12px] text-[var(--cyan)] hover:underline"
          >
            export json
          </button>
          <button
            type="button"
            onClick={() => bookmarkImportRef.current?.click()}
            className="touch-target text-[12px] text-[var(--cyan)] hover:underline"
          >
            import json
          </button>
        </div>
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
        className="flex gap-1 mb-2"
      >
        <input
          type="text"
          value={bookmarkName}
          onChange={(e) => setBookmarkName(e.target.value)}
          placeholder="bookmark name"
          className="touch-target flex-1 bg-[var(--bg-sunken)] border border-[var(--border)] rounded px-2 py-0.5 text-[12px] text-[var(--text-primary)]"
          aria-label="bookmark name"
        />
        <button
          type="submit"
          className="touch-target px-2 py-0.5 text-[12px] rounded bg-[var(--cyan-dim)] hover:bg-[var(--cyan)] hover:text-[var(--on-cyan)] text-[var(--text-primary)]"
        >
          bookmark
        </button>
      </form>
      <ul className="space-y-1">
        {namedSaves.saves.length === 0 && (
          <li className="text-[12px] text-[var(--text-secondary)]">
            no bookmarks yet.
          </li>
        )}
        {namedSaves.saves.map((s) => (
          <li
            key={s.name}
            className="flex items-center justify-between gap-2 font-mono"
          >
            <span className="text-[var(--text-primary)] truncate" title={`step ${s.stepCount} · saved ${s.savedAt}`}>
              {s.name}
            </span>
            <div className="flex items-center gap-1">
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
                      toast.show(`restored ${s.name} (stopped at step ${verdict.stepped} of ${s.stepCount})${files}`);
                    } else {
                      toast.show(`restored ${s.name} (step ${verdict.stepped})${files}`);
                    }
                  } catch {
                    toast.error(`restore failed for ${s.name}`);
                  }
                }}
                className="touch-target text-[12px] text-[var(--cyan)] hover:underline"
              >
                load
              </button>
              <button
                type="button"
                onClick={() => namedSaves.remove(s.name)}
                className="touch-target text-[12px] text-[var(--text-secondary)] hover:text-[var(--danger)]"
              >
                delete
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
