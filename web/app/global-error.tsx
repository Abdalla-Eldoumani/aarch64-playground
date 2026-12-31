"use client";

import { useEffect, useState } from "react";
import { loadAutoSavedBuffer } from "@/lib/playground/safe-storage";

/**
 * The error boundary for the root layout itself. It replaces the whole
 * document, so the stylesheet, font variables and theme may all be missing:
 * the colours below restate the dark tokens from lib/theme/tokens.ts and must move
 * with them, and the fonts fall back to generic stacks.
 */

const DESK = "#0b0c10";
const PAPER = "#14171c";
const HOVER = "#25282d";
const LINE = "#313843";
const INK = "#edeef1";
const SOFT = "#a8b0bd";
const PENCIL = "#ff9d8c";
const MARKER = "#ffb224";
const ON_MARKER = "#1c1100";

const LISTING = 'ui-monospace, "Consolas", monospace';
const CONTROLS = "system-ui, sans-serif";
const BOOK = "Rockwell, Georgia, serif";

const BUTTON_BASE: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 44,
  padding: "0 20px",
  borderRadius: 7,
  fontWeight: 600,
  cursor: "pointer",
  textDecoration: "none",
};

export default function GlobalError({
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
    <html lang="en">
      <body style={{ margin: 0, background: DESK, color: INK }}>
        <main
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: 24,
            minHeight: "100vh",
            padding: "0 24px",
            textAlign: "center",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              gap: 12,
              borderBottom: `1px solid ${LINE}`,
              paddingBottom: 8,
              fontFamily: LISTING,
              fontSize: 12,
              color: SOFT,
            }}
          >
            <span>runtime fault</span>
            <span style={{ color: PENCIL }}>0x00000500</span>
          </div>

          <h1
            style={{
              margin: 0,
              fontFamily: BOOK,
              fontSize: 30,
              fontWeight: 500,
              color: INK,
            }}
          >
            Something broke
          </h1>

          <p
            style={{
              margin: 0,
              maxWidth: 448,
              fontFamily: CONTROLS,
              fontSize: 14,
              lineHeight: 1.6,
              color: SOFT,
            }}
          >
            the app hit an error before the page could load. your saved program is
            untouched.
          </p>

          <p
            style={{
              margin: 0,
              border: `1px solid ${LINE}`,
              borderRadius: 4,
              background: PAPER,
              padding: "12px 16px",
              fontFamily: LISTING,
              fontSize: 12,
              color: SOFT,
            }}
          >
            brk #0 · execution stopped before this page finished
          </p>

          <div
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              justifyContent: "center",
              gap: 12,
            }}
          >
            <button
              type="button"
              onClick={reset}
              style={{
                ...BUTTON_BASE,
                border: "none",
                background: MARKER,
                color: ON_MARKER,
                fontFamily: CONTROLS,
                fontSize: 14,
              }}
            >
              try again
            </button>
            {/* A plain anchor, not next/link: the root layout failed, so a full
                document load is the recovery, and the router is the thing we
                are least sure of here. */}
            <a
              href="/playground"
              style={{
                ...BUTTON_BASE,
                border: `1px solid ${LINE}`,
                background: PAPER,
                color: INK,
                fontFamily: CONTROLS,
                fontSize: 14,
              }}
            >
              return to playground
            </a>
            <button
              type="button"
              onClick={onCopy}
              disabled={report === null}
              style={{
                ...BUTTON_BASE,
                border: `1px solid ${LINE}`,
                background: copyState === "idle" ? PAPER : HOVER,
                color: SOFT,
                fontFamily: LISTING,
                fontSize: 12,
              }}
            >
              {copyLabel}
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
