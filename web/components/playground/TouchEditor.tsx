"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import { PlainListing, ROW, widest, type PlainListingProps } from "@/components/playground/PlainListing";
import { toggleLineComment } from "@/lib/asm/line-comment";

export interface TouchEditorProps extends Omit<PlainListingProps, "keyLine" | "boxRef" | "children"> {
  onChange: (value: string) => void;
  onDrop: (e: React.DragEvent) => void;
  onCursorChange?: (pos: { line: number; column: number }) => void;
  readOnly?: boolean;
  /** Jump to a line (an error to fix), as Editor's prop of the same name. */
  focusRequest?: { line: number; nonce: number } | null;
}

const caretOf = (field: HTMLTextAreaElement) => {
  const upto = field.value.slice(0, field.selectionStart).split("\n");
  return { line: upto.length, column: upto[upto.length - 1].length + 1 };
};

/** The room a caret has before the edge. */
const CARET = 10;

/** Moves the code sideways as far as its caret needs: out from under a value that came to
 *  its row, and to the end of a line that is longer than the browser knew. */
function showColumn(field: HTMLTextAreaElement, beneath: number): void {
  const { line, column } = caretOf(field);
  const code = field.closest(".listing-code");
  const row = code?.querySelector(`[data-line="${line}"]`);
  if (!code || !row || field.selectionStart !== field.selectionEnd) return;
  const text = field.value.split("\n")[line - 1];
  const letters = document.createRange();
  letters.selectNodeContents(row);
  const at = (letters.getBoundingClientRect().width * widest([text.slice(0, column - 1)])) / Math.max(1, widest([text]));
  code.scrollLeft = Math.min(at, Math.max(code.scrollLeft, at + CARET - (code.clientWidth - beneath)));
}

/**
 * The editor for touch screens and very narrow windows: a real `<textarea>`,
 * so the phone's own keyboard, selection handles, and dictation all work,
 * with transparent glyphs over a coloured copy of the same text. It is as large
 * as the text, so it never scrolls: the listing it lies in does.
 */
export function TouchEditor({ onChange, onDrop, onCursorChange, readOnly = false, focusRequest = null, ...listing }: TouchEditorProps) {
  const field = useRef<HTMLTextAreaElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const onCaret = listing.sheet?.onCaret;
  const beneath = listing.sheet?.beneathCaret ?? 0;
  // The browser shows the caret before the page has made room for what was put in.
  const putInRef = useRef(false);
  useLayoutEffect(() => {
    const [ta, box] = [field.current, boxRef.current];
    if (!ta || !box || !putInRef.current) return;
    const foot = caretOf(ta).line * ROW;
    box.scrollTop = Math.min(foot - ROW, Math.max(box.scrollTop, foot - box.clientHeight));
  }, [listing.value]);
  useLayoutEffect(() => {
    if (field.current && (putInRef.current || document.activeElement === field.current)) showColumn(field.current, beneath);
    putInRef.current = false;
  }, [listing.value, beneath]);
  // A comment toggle changes the controlled `value`, so the DOM selection is
  // lost on the re-render. Stash the target range and reapply it after the new
  // value lands (before paint, so the caret never visibly jumps).
  const pendingSelRef = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    const pending = pendingSelRef.current;
    const ta = field.current;
    if (!pending || !ta) return;
    pendingSelRef.current = null;
    const max = ta.value.length;
    ta.setSelectionRange(Math.min(pending.start, max), Math.min(pending.end, max));
  });

  // Jump to an error: the line centred, the caret at its start, the focus in
  // the editor, as Monaco's revealLineInCenter does. A request already there
  // at mount is not replayed, as Monaco drops one it gets before it loads, so
  // a remount never steals the focus.
  const seenFocusRef = useRef(focusRequest?.nonce ?? null);
  useEffect(() => {
    const [ta, box] = [field.current, boxRef.current];
    if (!ta || !box || !focusRequest || focusRequest.nonce === seenFocusRef.current) return;
    seenFocusRef.current = focusRequest.nonce;
    const lines = ta.value.split("\n");
    const line = Math.min(Math.max(1, focusRequest.line), lines.length);
    const start = lines.slice(0, line - 1).reduce((sum, text) => sum + text.length + 1, 0);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(start, start);
    box.scrollTop = (line - 1) * ROW - (box.clientHeight - ROW) / 2;
    const sideways = ta.closest(".listing-code");
    if (sideways) sideways.scrollLeft = 0;
  }, [focusRequest]);

  // Ctrl/Cmd + / toggles line comments on the touched lines, as Monaco does,
  // for a tablet with a keyboard. `onChange` (the parent's over-cap guard)
  // may reject a near-cap add, in which case nothing changes.
  const handleCommentToggle = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (readOnly) return;
    if (!(e.ctrlKey || e.metaKey) || e.key !== "/") return;
    e.preventDefault();
    const ta = e.currentTarget;
    const next = toggleLineComment(ta.value, ta.selectionStart, ta.selectionEnd);
    if (next.text === ta.value) return;
    pendingSelRef.current = { start: next.selStart, end: next.selEnd };
    onChange(next.text);
  };

  return (
    <PlainListing {...listing} boxRef={boxRef} keyLine={() => (field.current ? caretOf(field.current).line : 1)}>
      <textarea
        ref={field}
        // The glyphs are transparent so the coloured layer shows through.
        className="listing-field"
        value={listing.value}
        onChange={(e) => {
          putInRef.current = true;
          onChange(e.target.value);
        }}
        onKeyDown={handleCommentToggle}
        readOnly={readOnly}
        // Phones would otherwise capitalise the first letter of every line
        // and "correct" mnemonics into words.
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        autoComplete="off"
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
        onSelect={(e) => {
          const at = caretOf(e.currentTarget);
          onCaret?.(at.line);
          onCursorChange?.(at);
        }}
        onBlur={() => onCaret?.(null)}
        aria-label="assembly source"
      />
    </PlainListing>
  );
}
