"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { loadAutoSavedBuffer } from "@/lib/playground/safe-storage";

/**
 * The copy button hands over the autosaved program and the error, but no
 * machine state, since there is no emulator here. This boundary sits above the
 * (site) layout, so it renders its own <main id="main"> for the skip link.
 */
export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [copyState, setCopyState] = useState<"idle" | "ok" | "error">("idle");

  // Imported on demand, since a static import put the report builder in every
  // page's scripts. The report is built as soon as it loads, not in the click
  // handler, so the clipboard write happens in the same task as the press.
  const [report, setReport] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void import("@/lib/playground/bundle-markdown").then(({ bundleToMarkdown }) => {
      if (!live) return;
      // In production Next replaces the message with a generic string and
      // hands the real one to the server logs under `digest`, so the digest is
      // the only way a student's report can be matched to a log line.
      const detail = error.digest
        ? `${error.message} (digest ${error.digest})`
        : error.message;
      const markdown = bundleToMarkdown({
        // The autosaved buffer is the one piece of the student's work an error
        // page can read; an unreadable or absent autosave reports as empty
        // rather than failing the copy.
        source: loadAutoSavedBuffer() ?? "",
        error: detail,
        // The path rides in the status line, since the report ends with the
        // two sections the student fills in.
        status: `the page ${window.location.pathname} stopped with the error below`,
      });
      setReport(markdown);
    });
    return () => {
      live = false;
    };
  }, [error]);

  const onCopy = async () => {
    // Nothing to hand over until the builder's chunk lands, a beat after
    // mount; the button says so by staying disabled until then.
    if (report === null) return;
    try {
      await navigator.clipboard.writeText(report);
      setCopyState("ok");
      setTimeout(() => setCopyState("idle"), 1500);
    } catch {
      setCopyState("error");
      setTimeout(() => setCopyState("idle"), 2500);
    }
  };

  const copyLabel =
    copyState === "ok"
      ? "copied"
      : copyState === "error"
        ? "copy failed"
        : "copy error details";

  return (
    <main
      id="main"
      tabIndex={-1}
      className="flex flex-col items-center justify-center flex-1 min-h-0 gap-6 px-6 py-12 text-center"
    >
      <h1 className="font-book text-title">
        Something broke
      </h1>

      <p className="max-w-md text-lead text-soft">
        the app hit an error while rendering this page. your saved program is
        untouched.
      </p>

      <p className="rounded-[var(--radius-control)] border border-[var(--border)] bg-[var(--bg-sunken)] px-4 py-3 font-mono text-xs text-[var(--text-secondary)]">
        brk #0 · execution stopped before this page finished
      </p>

      <div className="flex flex-wrap items-center justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="button button-main"
        >
          try again
        </button>
        <Link
          href="/playground"
          className="button"
        >
          return to playground
        </Link>
        <button
          type="button"
          onClick={onCopy}
          disabled={report === null}
          className="button"
        >
          {copyLabel}
        </button>
      </div>
    </main>
  );
}
