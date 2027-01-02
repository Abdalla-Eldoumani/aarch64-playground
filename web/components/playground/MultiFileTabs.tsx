"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { combineSources, type SourceFile } from "@/lib/playground/file-map";

// Re-exported so the tab strip stays the one import site for the
// multi-file workspace pieces; the model itself lives in lib, and
// lib/playground/auto-save keeps the files with the program.
export { combineSources, type SourceFile };

export interface MultiFileTabsProps {
  /** The helper files; main.asm is not in this list, and index -1 selects it. */
  files: SourceFile[];
  activeIndex: number;
  onSelect: (idx: number) => void;
  onAdd: (name: string) => void;
  onRemove: (idx: number) => void;
  onRename: (idx: number, name: string) => void;
}

/** How much of an end the strip fades over where it is cut, as in globals.css. */
const FADE = 24;

/**
 * Tab strip for the helper files joined onto main.asm before assembling, for
 * the tutorials that split `bl` callers and callees across files.
 */
export function MultiFileTabs({
  files,
  activeIndex,
  onSelect,
  onAdd,
  onRemove,
  onRename,
}: MultiFileTabsProps) {
  const [pending, setPending] = useState("");
  const tabRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const nameInputRef = useRef<HTMLInputElement>(null);
  // A remove button goes with its file: the open file's tab takes the focus it had.
  const removingRef = useRef(false);
  useEffect(() => {
    if (removingRef.current && document.activeElement === document.body) {
      tabRefs.current[activeIndex]?.focus({ preventScroll: true });
    }
    removingRef.current = false;
  }, [files, activeIndex]);

  // On a phone the tabs are one strip that scrolls: the open file's stays in
  // sight, and the strip says at which of its ends there is more.
  const strip = useRef<HTMLDivElement>(null);
  const sayCut = () => {
    const box = strip.current;
    if (!box) return;
    const rest = box.scrollWidth - box.clientWidth - box.scrollLeft;
    box.dataset.cut = `${box.scrollLeft > 1 ? "left" : ""} ${rest > 1 ? "right" : ""}`;
  };
  const showOpen = useCallback(() => {
    const [box, tab] = [strip.current, tabRefs.current[activeIndex]?.closest<HTMLElement>(".listing-file")];
    if (!box || !tab) return;
    const [start, end] = [tab.offsetLeft - FADE, tab.offsetLeft + tab.offsetWidth + FADE];
    box.scrollLeft = Math.min(start, Math.max(box.scrollLeft, end - box.clientWidth));
    sayCut();
  }, [activeIndex]);
  useLayoutEffect(showOpen, [showOpen, files]);
  useEffect(() => {
    if (!strip.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(showOpen);
    observer.observe(strip.current);
    return () => observer.disconnect();
  }, [showOpen]);

  function promptRename(idx: number, current: string) {
    const next = window.prompt("rename file", current);
    if (next && next.trim()) onRename(idx, next.trim());
  }

  // Arrow keys are bound to the tabs themselves rather than the strip: the
  // strip also holds the new-file input, whose own caret movement must not
  // be hijacked.
  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const order = [-1, ...files.map((_, i) => i)];
    const at = order.indexOf(index);
    if (at < 0) return;
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const next = order[(at + delta + order.length) % order.length];
    onSelect(next);
    tabRefs.current[next]?.focus();
  }

  return (
    // A labelled group, not a `tablist`: the strip's children include the
    // label, remove buttons, and the new-file form, and a tablist may hold
    // only tabs (axe aria-required-children). The active
    // file is stated with `aria-current`, which carries the same not-by-
    // color-alone fact without the tab contract.
    <div
      ref={strip}
      onScroll={sayCut}
      role="group"
      aria-label="source files"
      data-walkthrough="files"
      className="listing-tabs"
    >
      <button
        type="button"
        aria-current={activeIndex === -1 ? "true" : undefined}
        tabIndex={activeIndex === -1 ? 0 : -1}
        ref={(node) => {
          tabRefs.current[-1] = node;
        }}
        onClick={() => onSelect(-1)}
        onKeyDown={(e) => onTabKeyDown(e, -1)}
        className="listing-file"
      >
        main.asm
      </button>
      {files.map((f, i) => (
        <span key={`${f.name}-${i}`} className="listing-file">
          <button
            type="button"
            aria-current={activeIndex === i ? "true" : undefined}
            tabIndex={activeIndex === i ? 0 : -1}
            ref={(node) => {
              tabRefs.current[i] = node;
            }}
            onClick={() => onSelect(i)}
            onDoubleClick={() => promptRename(i, f.name)}
            // F2 is the rename key; Enter and Space stay activation, or a
            // keyboard student could not select a tab at all.
            onKeyDown={(e) => {
              if (e.key === "F2") {
                e.preventDefault();
                promptRename(i, f.name);
                return;
              }
              onTabKeyDown(e, i);
            }}
          >
            {f.name}
          </button>
          <button
            type="button"
            onClick={() => {
              removingRef.current = true;
              onRemove(i);
            }}
            aria-label={`remove ${f.name}`}
            className="listing-remove"
          >
            <svg viewBox="0 0 10 10" aria-hidden="true" focusable={false}>
              <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" />
            </svg>
          </button>
        </span>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (pending.trim()) {
            onAdd(pending.trim());
            setPending("");
          } else {
            // The box the name goes in opens when it has the focus.
            nameInputRef.current?.focus();
          }
        }}
      >
        <input
          ref={nameInputRef}
          type="text"
          value={pending}
          onChange={(e) => setPending(e.target.value)}
          // A file-like placeholder ("new.asm") read as a second tab. Short
          // enough to fit the box whole.
          placeholder="file name"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          aria-label="new file name"
          className="field field-code field-low"
        />
        <button type="submit" aria-label="add file" title="add a file">
          +
        </button>
      </form>
    </div>
  );
}
