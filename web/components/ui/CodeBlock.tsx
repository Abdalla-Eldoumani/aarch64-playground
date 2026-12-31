"use client";

import { useCallback, useState } from "react";
import { ScrollingPre } from "@/components/ui/ScrollingPre";
import { drawnAs, KIND_CLASS, tokenizeLines, type Token } from "@/lib/asm/highlight-arm64";

export interface CodeBlockProps {
  /** The source to render, read-only. */
  code: string;
  /** Dialect hint. "arm64" assembly is tokenized; anything else renders as
   *  plain monospaced text. */
  language?: string;
  /** Zero-based line under the marker: the one a walk through the program is
   *  on, marked as the debugger marks the next line. */
  highlightLine?: number;
  className?: string;
}

/**
 * Code to read, on the paper's ruling with a line down its left, coloured as
 * the editor colours it. Code renders as text spans only, so a caller's string
 * cannot inject markup.
 */
export function CodeBlock({
  code,
  language = "arm64",
  highlightLine,
  className = "",
}: CodeBlockProps) {
  const lines = code.replace(/\n$/, "").split("\n");
  const tokenizedLines =
    language === "arm64"
      ? tokenizeLines(lines)
      : lines.map((line): Token[] => [{ text: line, kind: "text" }]);

  const [copied, setCopied] = useState(false);
  // Insecure contexts reject the clipboard write; the label stays put rather
  // than claiming a copy that did not happen.
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // clipboard is unavailable outside a secure context; no fallback here.
    }
  }, [code]);

  // On a phone the button would cover a line's end, so it sits under the code.
  return (
    <div className={`ruled relative border-l-[3px] border-line md:min-h-8 md:[@media(pointer:coarse)]:min-h-[44px] ${className}`}>
      <ScrollingPre preClassName="pl-3.5 font-listing text-body leading-5 text-ink md:pr-[76px]">
        <code>
          {tokenizedLines.map((tokens, lineIndex) => (
            <span
              key={lineIndex}
              data-current={lineIndex === highlightLine || undefined}
              className={`block min-h-5 ${lineIndex === highlightLine ? "bg-hi text-hi-ink [&>span]:text-hi-ink" : ""}`}
            >
              {tokens.map((token, tokenIndex) => (
                <span key={tokenIndex} className={KIND_CLASS[drawnAs(token)]}>
                  {token.text}
                </span>
              ))}
            </span>
          ))}
        </code>
      </ScrollingPre>
      <button
        type="button"
        onClick={copy}
        aria-label="copy code to clipboard"
        className="button button-quiet ml-2 md:absolute md:right-1 md:top-0 md:ml-0 md:min-h-[32px] md:bg-paper"
      >
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
