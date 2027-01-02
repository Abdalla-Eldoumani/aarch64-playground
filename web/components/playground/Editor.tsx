"use client";

import MonacoEditor, { type EditorProps as MonacoProps, type OnMount } from "@monaco-editor/react";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import type { AssemblyError } from "@/lib/emulator/use-emulator";
import type { LintWarning } from "@/lib/emulator/emulator-state";
import { wordLint } from "@/lib/emulator/frame-check";
import { marksNow, SEMICOLON, type FileMarks, type Mark } from "@/lib/emulator/semicolon-note";
import { errorHoverMarkdown } from "@/lib/asm/error-explain";
import { useToast } from "@/components/ui/Toast";
import { HOLE, ROW, useGoal } from "@/components/playground/PlainListing";
import { ScrollBar, showScrolled } from "@/components/playground/ScrollBar";
import type { SheetFrame } from "@/components/playground/Sheet";
import { TouchEditor } from "@/components/playground/TouchEditor";
import { useTouchText } from "@/lib/hooks/use-touch-text";
import { rowOfLine, seenLine, type Folds } from "@/lib/playground/folded-rows";
import { MAX_SOURCE_BYTES, checkUploadSize, validateSource } from "@/lib/playground/upload-guard";
import { applyDocumentTheme, loadMonaco, resolveMonoFontFamily } from "@/components/playground/monaco-setup";

interface EditorProps {
  value: string;
  /** Which file `value` is, for a surface that shows several in turn: each
   *  path has an undo list of its own. */
  path?: string;
  /** `typed` marks an edit made in the editor: a key, a paste, an undo, a
   *  completion. A file dropped on it, or a value set on it, is not one.
   *  `undone` says it was an undo, which can reach back past a load. */
  onChange: (value: string, typed?: boolean, undone?: boolean) => void;
  currentLine: number | null;
  /** The pc is inside a libc call and `currentLine` is the call site, so the
   *  marker goes quieter: three steps inside printf should not read as three
   *  steps on the `bl`. */
  currentLineInCall?: boolean;
  breakpoints: Set<number>;
  onToggleBreakpoint: (line: number) => void;
  assemblyErrors: AssemblyError[];
  /** Advisory pre-assembly lint warnings and frame check findings,
   *  rendered as Monaco WARNING markers (yellow squiggles with the remedy in
   *  the hover). */
  lintWarnings?: LintWarning[];
  /** The texts after a `;` the last assemble found in this file, marked as
   *  the lint's warnings are. */
  semicolons?: FileMarks;
  onCursorChange?: (pos: { line: number; column: number }) => void;
  /** Format-source command bound to Ctrl+Shift+F inside Monaco. The
   *  parent owns the formatter implementation so the keybinding and
   *  the command-palette entry share one code path. */
  onFormat?: () => void;
  /** Takes a file dropped here, for a surface that opens it as a program;
   *  without it the file replaces the text. */
  onDropFile?: (text: string, name: string) => void;
  /** When true the surface rejects input: Monaco and the phone fallback
   *  both become read-only (embed and checker snapshots). */
  readOnly?: boolean;
  /** Jump the editor to a line (an error the student should fix): the
   *  parent bumps the nonce so the same line can be requested twice. */
  focusRequest?: { line: number; nonce: number } | null;
  /** Keep the current line in view. Off during a run (the marker moves many
   *  times a second) and before the first step (assembling must not scroll
   *  away from the line being edited); turning it back on reveals the line,
   *  which shows a breakpoint hit when a run stops. */
  followCurrentLine?: boolean;
  /** Ctrl+Enter (Cmd+Enter) inside the editor. Monaco binds that chord to
   *  "insert line below" and stops the key there, so the page's own shortcut
   *  never saw it; a surface that runs programs passes its action here. */
  onRunShortcut?: () => void;
  /** The sheet it stands on. */
  sheet?: SheetFrame;
}

const FONT_SIZE = 14;
/** How much of its end a line fades over. */
const FADE = 30;
/** How wide the scrollbar is. */
const BAR = 10;
const EDGE: Pick<SheetFrame, "left" | "right"> = { left: 60, right: 0 };

type MonacoInstance = Parameters<OnMount>[0];

/** What of Monaco's folding is not in its own types, so an upgrade may change it. */
interface Folding {
  foldingDecorationProvider: { showFoldingControls: "mouseover" };
  triggerFoldingModelChanged(): void;
  getFoldingModel(): Promise<{
    getAllRegionsAtLine?(line: number, filter: (region: FoldedPart) => boolean): FoldedPart[];
    toggleCollapseState?(regions: FoldedPart[]): void;
  } | null> | null;
}
interface FoldedPart {
  startLineNumber: number;
  isCollapsed: boolean;
}
interface HiddenLines {
  _getViewModel?(): { getHiddenAreas?(): Array<{ startLineNumber: number; endLineNumber: number }> } | null;
}

const hiddenLines = (editor: MonacoInstance) => (editor as unknown as HiddenLines)._getViewModel?.()?.getHiddenAreas?.();

/** The lines it has folded away, and the boxes it has between two lines, told by how far down the lines stand. */
function foldsOf(editor: MonacoInstance): Folds {
  const folds = (hiddenLines(editor) ?? []).map(({ startLineNumber, endLineNumber }) => [startLineNumber, endLineNumber] as const);
  const rowsIn = (line: number) =>
    Math.round((editor.getTopForLineNumber(line) - editor.getTopForLineNumber(1)) / ROW) + 1 - rowOfLine(folds, line);
  const boxes = (above: number, under: number): Folds => {
    const rows = rowsIn(under) - rowsIn(above);
    if (rows === 0) return [];
    if (under - above === 1) return [[under, above, rows]];
    const middle = Math.floor((above + under) / 2);
    return [...boxes(above, middle), ...boxes(middle, under)];
  };
  return [...folds, ...boxes(1, editor.getModel()?.getLineCount() ?? 1)].sort(([a], [b]) => a - b);
}

/** How far the rows are scrolled. They begin with the first line: the find box has room of its own above it. */
const scrolledTo = (editor: MonacoInstance) => editor.getScrollTop() - editor.getTopForLineNumber(1);

/** Null where it lacks anything the sheet needs: then nothing may fold, as the run would stand beside other lines. */
function foldingOf(editor: MonacoInstance): Folding | null {
  const folding = editor.getContribution("editor.contrib.folding") as unknown as Partial<Folding> | null;
  const isWhole = folding?.foldingDecorationProvider && folding.triggerFoldingModelChanged && folding.getFoldingModel && hiddenLines(editor);
  return isWhole ? (folding as Folding) : null;
}

/** Calls `show` once a line is in no part that is folded away, which is at once for most. Returns what calls it off. */
function onceOpen(editor: MonacoInstance, line: number, show: () => void): () => void {
  let isWanted = true;
  const open = async () => {
    const model = await foldingOf(editor)?.getFoldingModel();
    const parts = model?.getAllRegionsAtLine?.(line, (part) => part.isCollapsed && part.startLineNumber < line);
    if (parts) model?.toggleCollapseState?.(parts);
    if (isWanted) show();
  };
  if (seenLine(foldsOf(editor), line) === line) show();
  else void open();
  return () => {
    isWanted = false;
  };
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function Editor({
  value,
  path,
  onChange,
  onDropFile,
  currentLine,
  currentLineInCall = false,
  breakpoints,
  onToggleBreakpoint,
  assemblyErrors,
  lintWarnings = [],
  semicolons,
  onCursorChange,
  onFormat,
  readOnly,
  focusRequest,
  followCurrentLine = true,
  onRunShortcut,
  sheet,
}: EditorProps) {
  const { left } = sheet ?? EDGE;
  const right = Math.max(BAR, (sheet ?? EDGE).right);
  const beneath = sheet?.beneath ?? 0;
  const beneathCaret = sheet?.beneathCaret ?? 0;
  const goal = useGoal(sheet, currentLine, followCurrentLine);
  const editorRef = useRef<Parameters<OnMount>[0] | null>(null);
  const monacoRef = useRef<Parameters<OnMount>[1] | null>(null);
  // Before each path: the editor's own memory of a path (its caret, its scroll)
  // outlives the page, and must not meet the next visit's file of that name.
  const [mount] = useState(() => `editor-${Date.now()}`);
  const decorationsRef = useRef<string[]>([]);
  // Lint markers live in Monaco's marker system (owner "lint"), separate
  // from the decoration pipeline: markers give the yellow squiggle, the
  // hover message, and the problems affordance for free. The first lint of a
  // page load often lands while Monaco is still loading, so the mount applies
  // the latest warnings too, not only a change to them.
  const lintRef = useRef<AssemblyError[]>([]);
  const applyLint = useCallback(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    const model = editor?.getModel();
    if (!editor || !monaco || !model) return;
    monaco.editor.setModelMarkers(
      model,
      "lint",
      lintRef.current.map((w) => ({
        severity: monaco.MarkerSeverity.Warning,
        message: w.message,
        startLineNumber: w.line,
        startColumn: 1,
        endLineNumber: w.line,
        endColumn: model.getLineMaxColumn(Math.min(w.line, model.getLineCount())),
      })),
    );
  }, []);
  useEffect(() => {
    lintRef.current = wordLint(lintWarnings);
    applyLint();
  }, [lintWarnings, applyLint, path]);
  // Placed again at each edit, so a mark is gone once its line is mended.
  const hadSemicolonsRef = useRef(false);
  const applySemicolonsRef = useRef(() => {});
  const underErrorRef = useRef<string[]>([]);
  useEffect(() => {
    hadSemicolonsRef.current ||= semicolons !== undefined;
    applySemicolonsRef.current = () => {
      const monaco = monacoRef.current;
      const editor = editorRef.current;
      const model = editor?.getModel();
      if (!hadSemicolonsRef.current || !monaco || !editor || !model) return;
      const place = (marks: Mark[] = []) =>
        semicolons && marks.length > 0 ? marksNow({ ...semicolons, marks }, value) : [];
      const isError = (mark: Mark) =>
        assemblyErrors.some((err) => err.line === mark.line && err.mistake?.column === mark.column);
      monaco.editor.setModelMarkers(
        model,
        "semicolon",
        place(semicolons?.marks.filter((mark) => !isError(mark))).map(({ line, column, end }) => ({
          severity: monaco.MarkerSeverity.Warning,
          message: SEMICOLON,
          startLineNumber: line,
          startColumn: column,
          endLineNumber: line,
          endColumn: end,
        })),
      );
      // Monaco shows a marker's card above the error's. So where the `;` is the
      // word at fault, the text behind it is drawn as a warning and is no marker.
      underErrorRef.current = editor.deltaDecorations(
        underErrorRef.current,
        place(semicolons?.marks.filter(isError)).map(({ line, column, end }) => ({
          range: new monaco.Range(line, column + 1, line, end),
          options: { className: "squiggly-warning", hoverMessage: { value: SEMICOLON } },
        })),
      );
    };
    applySemicolonsRef.current();
  }, [semicolons, assemblyErrors, value, path]);
  const fallback = useTouchText();
  // Keep the latest format handler accessible from the Monaco command
  // (registered once at mount).
  const onFormatRef = useRef(onFormat);
  useEffect(() => {
    onFormatRef.current = onFormat;
  }, [onFormat]);
  // Same for the run chord, plus the context key that decides whether Monaco
  // gives the chord to it at all: without a handler, Ctrl+Enter keeps its
  // stock "insert line below".
  const onRunShortcutRef = useRef(onRunShortcut);
  const canRunKeyRef = useRef<{ set: (value: boolean) => void } | null>(null);
  useEffect(() => {
    onRunShortcutRef.current = onRunShortcut;
    canRunKeyRef.current?.set(Boolean(onRunShortcut));
  }, [onRunShortcut]);
  // Monaco calls the mount handler once, so a gutter click or F9 reading the
  // prop from there would keep the first tab's line mapping after a switch.
  const onToggleBreakpointRef = useRef(onToggleBreakpoint);
  useEffect(() => {
    onToggleBreakpointRef.current = onToggleBreakpoint;
  }, [onToggleBreakpoint]);
  // The same for the caret report: the host passes none while another file's
  // tab is open, so that caret never stands in for main.asm's.
  const onCursorChangeRef = useRef(onCursorChange);
  useEffect(() => {
    onCursorChangeRef.current = onCursorChange;
  }, [onCursorChange]);
  // The place of the caret that was told with the text it came with.
  const toldRef = useRef<{ lineNumber: number; column: number } | null>(null);
  const sheetRef = useRef(sheet);
  useLayoutEffect(() => {
    sheetRef.current = sheet;
  }, [sheet]);
  // The folds the sheet has been told of.
  const foldedRef = useRef("");
  const tellFolds = useCallback(() => {
    const folds = editorRef.current ? foldsOf(editorRef.current) : [];
    if (foldedRef.current === String(folds)) return;
    foldedRef.current = String(folds);
    sheetRef.current?.onFold(folds);
  }, []);
  // What a turn of the wheel over the drawing does.
  useImperativeHandle(
    sheet?.wheelRef,
    () => (event: WheelEvent) => {
      const editor = editorRef.current;
      if (!editor) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? HOLE : 1;
      const [top, across] = [editor.getScrollTop(), editor.getScrollLeft()];
      editor.setScrollPosition({ scrollTop: top + event.deltaY * unit, scrollLeft: across + event.deltaX * unit });
      // At its end the page takes over, as it does from the editor itself.
      if (editor.getScrollTop() !== top || editor.getScrollLeft() !== across) event.preventDefault();
    },
    [],
  );
  // Its column for the numbers, three digits wide at least, leaves the arrow 12 px and more before the code.
  const [digit, setDigit] = useState(FONT_SIZE * 0.62);
  const digits = Math.max(3, String(value.split("\n").length).length);
  const toast = useToast();
  // The vendored build has to be named to the loader BEFORE
  // @monaco-editor/react asks for it: an unnamed instance is exactly what sends
  // the loader off to its CDN default. Child effects run first, so the editor
  // itself mounts once the chunk is in. A phone-fallback mount never requests
  // the chunk at all.
  const [monacoReady, setMonacoReady] = useState(false);
  useEffect(() => {
    if (fallback) return;
    let live = true;
    void loadMonaco().then(
      () => {
        if (live) setMonacoReady(true);
      },
      () => {
        if (live) toast.error("the editor failed to load. reload the page to try again");
      },
    );
    return () => {
      live = false;
    };
  }, [fallback, toast]);

  // Guard the source ingress (typing, paste, and drop all flow here). A
  // change that would push the buffer over MAX_SOURCE_BYTES is rejected and
  // the last in-bounds buffer is kept.
  const handleChange = useCallback(
    (next: string, typed?: boolean, undone?: boolean) => {
      const error = validateSource(next);
      if (error) {
        toast.error(error);
        // A rejected over-cap input goes to the console as well as the toast,
        // per the input-validation policy.
        console.warn(`rejected over-cap source: ${error}`);
        return;
      }
      onChange(next, typed, undone);
    },
    [onChange, toast],
  );

  const inkedRef = useRef<number | null>(null);
  const updateDecorations = useCallback(() => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;

    const decorations: Parameters<typeof editor.deltaDecorations>[1] = [];

    // The sheet draws the marker behind this line. Here it is named, and its
    // words and its number are put in the marker's ink.
    const model = editor.getModel();
    if (currentLine != null && model && currentLine <= model.getLineCount()) {
      decorations.push({
        range: new monaco.Range(currentLine, 1, currentLine, model.getLineMaxColumn(currentLine)),
        options: {
          isWholeLine: true,
          className: currentLineInCall ? "current-line-in-call" : "current-line-highlight",
          inlineClassName: "current-line-words",
          lineNumberClassName: "current-line-number",
          marginClassName: "lit-line-margin",
        },
      });
    }

    for (const line of breakpoints) {
      decorations.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          isWholeLine: false,
          glyphMarginClassName: "breakpoint-glyph",
        },
      });
    }

    // A line that stops the build is named here, and its number says so.
    for (const err of assemblyErrors) {
      decorations.push({
        range: new monaco.Range(err.line, 1, err.line, 1),
        options: {
          isWholeLine: true,
          className: "error-line-highlight",
          lineNumberClassName: "error-line-number",
          hoverMessage: { value: errorHoverMarkdown(err.message, err.card), isTrusted: false },
        },
      });
      // The word at fault, underlined as Monaco draws an error.
      if (err.mistake?.length) {
        const { column, length } = err.mistake;
        decorations.push({
          range: new monaco.Range(err.line, column, err.line, column + length),
          options: { className: "squiggly-error" },
        });
      }
    }

    decorationsRef.current = editor.deltaDecorations(
      decorationsRef.current,
      decorations
    );
    // In this frame: the sheet's marker stands on its row by now, and the line
    // it left would be written in the marker's ink on the paper.
    if (sheetRef.current && inkedRef.current !== currentLine) editor.render();
    inkedRef.current = currentLine;
  }, [currentLine, currentLineInCall, breakpoints, assemblyErrors]);
  const updateDecorationsRef = useRef(updateDecorations);
  useEffect(() => {
    updateDecorationsRef.current = updateDecorations;
    updateDecorations();
  }, [updateDecorations, path]);
  // A file that was changed while another one was open: the wrapper hands its
  // text over only when `value` changes, which two files with the same text
  // never do, and then the old text would stay on screen.
  const valueRef = useRef(value);
  useEffect(() => {
    valueRef.current = value;
  }, [value]);
  // A text that is set from outside is an undo step of its own. The wrapper
  // sets it in a later effect and ends the step only after it, so an undo took
  // the word typed last before a load back with it.
  useLayoutEffect(() => {
    const editor = editorRef.current;
    if (editor && editor.getValue() !== value) editor.pushUndoStop();
  }, [value]);
  useEffect(() => {
    const model = editorRef.current?.getModel();
    if (!model) return;
    const text = valueRef.current.replace(/\r\n?/g, "\n");
    if (model.getValue(monacoRef.current?.editor.EndOfLinePreference.LF) !== text) model.setValue(text);
  }, [path]);

  // Brings a line into view. Where that scrolls to a line wider than the editor,
  // Monaco can leave the rows a scrollbar's height above their numbers; a whole
  // redraw behind its own, in the same frame, puts them together.
  const redrawRef = useRef(0);
  const reveal = useCallback((line: number, how: "revealLine" | "revealLineInCenter") => {
    const editor = editorRef.current;
    if (!editor) return;
    const top = editor.getScrollTop();
    editor[how](line);
    if (editor.getScrollTop() === top) return;
    cancelAnimationFrame(redrawRef.current);
    redrawRef.current = requestAnimationFrame(() => editor.render(true));
  }, []);
  useEffect(() => () => cancelAnimationFrame(redrawRef.current), []);

  // Jump-to-error: reveal, place the cursor, and focus so the student
  // lands on the offending line instead of hunting for it. A request made
  // while Monaco is still loading waits for the mount. One already there when
  // this editor mounted is not replayed, as in the touch editor, so a remount
  // never steals the focus.
  const focusRequestRef = useRef(focusRequest);
  const seenFocusRef = useRef(focusRequest?.nonce ?? null);
  const applyFocusRequest = useCallback(() => {
    const editor = editorRef.current;
    const request = focusRequestRef.current;
    if (!editor || !request || request.nonce === seenFocusRef.current) return;
    seenFocusRef.current = request.nonce;
    onceOpen(editor, request.line, () => {
      reveal(request.line, "revealLineInCenter");
      editor.setPosition({ lineNumber: request.line, column: 1 });
      editor.focus();
    });
  }, [reveal]);
  useEffect(() => {
    focusRequestRef.current = focusRequest;
    // The touch editor takes a request made while it is the one on screen.
    if (fallback) seenFocusRef.current = focusRequest?.nonce ?? seenFocusRef.current;
    else applyFocusRequest();
  }, [focusRequest, fallback, applyFocusRequest]);

  // Follow the pc: a step or a stop below the fold brings the line into view
  // by the nearest scroll, as the phone fallback does, so stepping through
  // visible code never scrolls. The cursor stays where the student left it.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !goal) return;
    return onceOpen(editor, goal.row, () => {
      // A sheet that has just got lower asks too, and Monaco may not have seen that yet.
      editor.layout();
      const top = editor.getTopForLineNumber(goal.row) - editor.getScrollTop();
      if (top < 0 || top + ROW > editor.getLayoutInfo().height) reveal(goal.foot, "revealLine");
      reveal(goal.row, "revealLine");
    });
  }, [goal, reveal]);

  // A value that comes to the caret's row does not stay over the caret.
  useEffect(() => {
    const editor = editorRef.current;
    const at = editor?.hasTextFocus() ? editor.getScrolledVisiblePosition(editor.getPosition()!) : null;
    if (!editor || !at) return;
    const over = at.left + HOLE - (editor.getLayoutInfo().width - beneathCaret);
    if (over > 0) editor.setScrollLeft(editor.getScrollLeft() + over);
  }, [beneathCaret]);

  const downRef = useRef<HTMLDivElement>(null);
  const acrossRef = useRef<HTMLDivElement>(null);

  const handleMount: OnMount = useCallback(
    (editor, monaco) => {
      editorRef.current = editor;
      monacoRef.current = monaco;

      // Per mount: the component prop above just forced arm64-dark; put
      // the document's theme back before first paint settles.
      applyDocumentTheme(monaco);

      // Surface cursor position to the parent so the share-state hash
      // can encode it. The callback fires on arrow keys, click, and any
      // edit; the parent throttles persistence as needed.
      // The caret's line is the one that does not fade where the drawing starts.
      const text = editor.getDomNode()?.querySelector<HTMLElement>(".editor-scrollable");
      const clearCaret = () => {
        const at = editor.hasTextFocus() ? editor.getPosition() : null;
        const top = at ? editor.getTopForLineNumber(at.lineNumber) - editor.getScrollTop() : -HOLE;
        if (text) text.style.maskPosition = `0 0, 0 ${top}px`;
      };
      // Before Monaco draws: how far it moves the code for the caret goes by the value on its row.
      const tellCaret = () => {
        clearCaret();
        const line = editor.hasTextFocus() ? (editor.getPosition()?.lineNumber ?? null) : null;
        queueMicrotask(() => flushSync(() => sheetRef.current?.onCaret(line)));
      };
      // The code is moved sideways no longer than the caret needs it: it has a
      // part of the sheet, and its labels would be out of sight. A press leaves
      // it where the student is reading.
      const comeBack = ({ lineNumber, column }: { lineNumber: number; column: number }) => {
        const upto = editor.getModel()?.getLineContent(lineNumber).slice(0, column - 1).replace(/\t/g, "    ") ?? "";
        const { fontInfo, layoutInfo, revealHorizontalRightPadding } = monaco.editor.EditorOption;
        const room = editor.getOption(layoutInfo).contentWidth - editor.getOption(revealHorizontalRightPadding);
        if (upto.length * editor.getOption(fontInfo).maxDigitWidth < room) editor.setScrollLeft(0);
      };
      editor.onDidChangeCursorPosition((e) => {
        clearCaret();
        if (e.source !== "mouse" && editor.getScrollLeft() > 0) comeBack(e.position);
        const told = toldRef.current;
        toldRef.current = null;
        if (told?.lineNumber === e.position.lineNumber && told.column === e.position.column) return;
        tellCaret();
        onCursorChangeRef.current?.({ line: e.position.lineNumber, column: e.position.column });
      });
      editor.onDidFocusEditorText(tellCaret);
      editor.onDidBlurEditorText(tellCaret);
      const showBars = () => {
        const { height, contentWidth } = editor.getLayoutInfo();
        showScrolled(downRef.current, editor.getScrollTop(), height, editor.getScrollHeight());
        showScrolled(acrossRef.current, editor.getScrollLeft(), contentWidth, editor.getScrollWidth());
      };
      showBars();
      editor.onDidLayoutChange(showBars);
      const tellTop = () => {
        sheetRef.current?.onScroll(scrolledTo(editor));
        clearCaret();
      };
      editor.onDidScrollChange((e) => {
        showBars();
        if (e.scrollTopChanged) tellTop();
      });
      setDigit(editor.getOption(monaco.editor.EditorOption.fontInfo).maxDigitWidth);

      // Set an aria-label so screen readers announce the editor as more
      // than "edit text"; Monaco's default label is generic.
      editor.getDomNode()?.setAttribute("aria-label", "ARM64 assembly source code editor");

      // Escape leaves the editor so a keyboard user is not trapped (Tab indents
      // in here). Focus sits on Monaco's inner input, so that is what blurs.
      // The context lets Monaco's own Escape go first, closing find or suggest
      // or collapsing a selection; a second Escape leaves.
      editor.addCommand(
        monaco.KeyCode.Escape,
        () => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && editor.getDomNode()?.contains(active)) {
            active.blur();
          }
        },
        "!findWidgetVisible && !suggestWidgetVisible && !editorHasSelection && !editorHasMultipleSelections",
      );

      const canRun = editor.createContextKey("playgroundCanRun", Boolean(onRunShortcutRef.current));
      canRunKeyRef.current = canRun;
      editor.addCommand(
        monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter,
        () => onRunShortcutRef.current?.(),
        "playgroundCanRun",
      );

      // Ctrl+Shift+F invokes the playground's source formatter (the
      // command palette uses the same handler). Mirrors VS Code's
      // "Format Document" binding so muscle memory transfers.
      editor.addCommand(
        monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyF,
        () => onFormatRef.current?.(),
      );

      const node = editor.getDomNode();
      const { GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS } = monaco.editor.MouseTargetType;
      editor.onMouseDown(({ target }) => {
        const line = target.position?.lineNumber;
        if (line != null && target.type === GUTTER_GLYPH_MARGIN) onToggleBreakpointRef.current(line);
      });
      // Monaco takes everything from a number's last digit to the code for its arrows. Where
      // there is none, a press there is given to it again as one on the number.
      node?.addEventListener(
        "mousedown",
        (event) => {
          const { clientX, clientY, button, buttons, detail, shiftKey, ctrlKey, altKey, metaKey, offsetX } = event;
          const pressed = event.target as Element;
          // It takes no press on an arrow's first 4 px.
          if (pressed.matches(".codicon") && offsetX >= 4) return;
          if (editor.getTargetAtClientPoint(clientX, clientY)?.type !== GUTTER_LINE_DECORATIONS) return;
          event.preventDefault();
          event.stopPropagation();
          const onNumber = node.getBoundingClientRect().left + HOLE + 2;
          const again = { clientX: onNumber, clientY, button, buttons, detail, shiftKey, ctrlKey, altKey, metaKey };
          pressed.dispatchEvent(new MouseEvent("mousedown", { ...again, bubbles: true, cancelable: true, view: window }));
        },
        true,
      );

      // Monaco widens its margin by 16 px for its arrows, unless it is told to show
      // none. They have their place between the number and the code.
      // It may have looked for what folds already, and then looks again, as it does
      // when the option changes.
      const folding = foldingOf(editor);
      if (folding) {
        folding.foldingDecorationProvider.showFoldingControls = "mouseover";
        folding.triggerFoldingModelChanged();
      } else editor.updateOptions({ folding: false });
      // At once, as the text moves, but not inside the commit that may have set it.
      const tellFoldsSoon = () => queueMicrotask(() => flushSync(tellFolds));
      editor.onDidChangeHiddenAreas(tellFoldsSoon);
      editor.onDidChangeModel(tellFoldsSoon);
      editor.onDidChangeViewZones(() => {
        tellTop();
        tellFoldsSoon();
      });

      // A selection that is pulled over the drawing goes on under it, as Monaco has it
      // go on past its own edge, which is the sheet's: the code moves, and the
      // selection ends at the last letter in sight.
      const { CONTENT_TEXT, CONTENT_EMPTY } = monaco.editor.MouseTargetType;
      let isPulled = false;
      let pulling = 0;
      editor.onMouseDown(({ target }) => {
        isPulled = target.type === CONTENT_TEXT || target.type === CONTENT_EMPTY;
      });
      node?.addEventListener("pointerup", () => {
        isPulled = false;
      });
      node?.addEventListener("pointermove", ({ clientX, clientY, buttons }) => {
        cancelAnimationFrame(pulling);
        const edge = node.getBoundingClientRect().right - (sheetRef.current?.right ?? 0);
        if (!isPulled || !(buttons & 1) || edge > clientX) return;
        const goOn = () => {
          const at = editor.getTargetAtClientPoint(edge - FADE, clientY)?.position;
          const was = editor.getSelection();
          const model = editor.getModel();
          if (!at || !was || !model) return;
          editor.setSelection(new monaco.Selection(was.selectionStartLineNumber, was.selectionStartColumn, at.lineNumber, at.column), "mouse");
          if (!isPulled || at.column === model.getLineMaxColumn(at.lineNumber)) return;
          editor.setScrollLeft(editor.getScrollLeft() + Math.ceil((clientX - edge) / 10));
          pulling = requestAnimationFrame(goOn);
        };
        pulling = requestAnimationFrame(goOn);
      });

      // The gutter dot is a mouse target, so the keyboard sets or clears a
      // breakpoint on the caret's line: F9, or Ctrl+F8 as in other debuggers.
      const toggleAtCaret = () => {
        const line = editor.getPosition()?.lineNumber;
        if (line != null) onToggleBreakpointRef.current(line);
      };
      editor.addCommand(monaco.KeyCode.F9, toggleAtCaret);
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.F8, toggleAtCaret);

      // The wrapper disposes only the file on screen.
      editor.onDidDispose(() => {
        for (const model of monaco.editor.getModels()) {
          if (model.uri.path.startsWith(`/${mount}/`)) model.dispose();
        }
      });

      // Shrink the editor when the iOS keyboard opens so the textarea
      // doesn't sit behind the keyboard; Monaco's `automaticLayout` flag
      // only handles viewport changes, not keyboard-induced visual-
      // viewport changes.
      if (typeof window !== "undefined" && "visualViewport" in window) {
        const vv = window.visualViewport;
        if (vv) {
          const onVvResize = () => editor.layout();
          vv.addEventListener("resize", onVvResize);
          // The listener holds the editor alive; every remount (the
          // pitfalls catalog toggles remount the embed) stacked another.
          editor.onDidDispose(() => vv.removeEventListener("resize", onVvResize));
        }
      }

      // Monaco keeps the first mount handler it was given, so the markers and
      // the jump come from refs: a run that reported an error while the
      // editor loaded would otherwise mark and reveal nothing.
      updateDecorationsRef.current();
      applyLint();
      applySemicolonsRef.current();

      // The plain copy of the text has stood here until now. What the reader did
      // with it goes on in the editor: the scroll, the focus, the place they pressed,
      // and what they typed there.
      sheetRef.current?.takeOver(({ hadFocus, press, typed }) => {
        // Not in Monaco's own types.
        const model = editor.getModel() as { getLineCount(): number; tokenization?: { forceTokenization(line: number): void } } | null;
        if (!model) return;
        const lines = model.getLineCount();
        // Firefox has not measured it yet, and a place on an editor of no size is no place.
        editor.layout();
        editor.setScrollTop(sheetRef.current?.topRef.current ?? 0);
        if (press && typed.length > 0) editor.revealLine(Math.min(lines, Math.ceil(press.y / ROW)), monaco.editor.ScrollType.Immediate);
        // It colours what is in sight a moment after it has shown it, and the copy had its colours.
        // shortcut: that reads from the file's start, so rows past the 5,000th come without; when programs get that long
        const foot = Math.ceil((editor.getScrollTop() + editor.getLayoutInfo().height) / ROW);
        if (foot < 5000) model.tokenization?.forceTokenization(Math.min(foot, lines));
        editor.render(true);
        if (!hadFocus && typed.length === 0) return;
        const { left, top } = editor.getDomNode()!.getBoundingClientRect();
        const at = press && editor.getTargetAtClientPoint(left + press.x, top + press.y - editor.getScrollTop());
        const line = at?.position?.lineNumber ?? 0;
        if (at?.type === GUTTER_LINE_NUMBERS || at?.type === GUTTER_LINE_DECORATIONS) editor.setSelection(new monaco.Range(line, 1, line + 1, 1));
        else if (at?.position) editor.setPosition(at.position);
        if (hadFocus) editor.focus();
        for (const { id, payload } of typed) editor.trigger("keyboard", id, payload);
      });
      applyFocusRequest();
    },
    [applyLint, applyFocusRequest, tellFolds, mount]
  );

  // Another file comes with its own place on the sheet.
  useEffect(() => {
    if (editorRef.current) sheetRef.current?.onScroll(scrolledTo(editorRef.current));
  }, [path]);

  const options = useMemo<MonacoProps["options"]>(
    () => ({
      fontSize: FONT_SIZE,
      lineHeight: HOLE,
      fontFamily: resolveMonoFontFamily(),
      minimap: { enabled: false },
      glyphMargin: true,
      lineNumbersMinChars: 3,
      // The numbers' column grows with their digits, and the code stays where it is.
      lineDecorationsWidth: Math.max(0, left - HOLE - Math.round(digits * digit)),
      showFoldingControls: "never",
      foldingHighlight: false,
      renderLineHighlight: "none",
      guides: { indentation: false },
      // A long line scrolls under the drawing, and its end comes out from there.
      scrollBeyondLastColumn: Math.ceil((Math.max(right, beneath) + FADE) / digit),
      revealHorizontalRightPadding: Math.max(right, beneathCaret) + FADE,
      // The bars are ours (ScrollBar.tsx). Monaco's keeps its width, for the marks
      // that stand there, and lies under ours unseen.
      // Nor its shadow under the sheet's top line.
      scrollbar: { horizontal: "hidden", verticalScrollbarSize: BAR, useShadows: false },
      overviewRulerBorder: false,
      hideCursorInOverviewRuler: true,
      scrollBeyondLastLine: false,
      // In Firefox and Safari, Monaco takes no press on the pixel right under the last line.
      padding: { bottom: 1 },
      automaticLayout: true,
      tabSize: 4,
      wordWrap: "off",
      // Monaco's stock colour finder reads `#112` as a CSS colour and
      // drew a swatch before the immediate.
      defaultColorDecorators: "never",
      // The pinned scope header covered a line and named the label above
      // `main` (a string's `fmt:`) as its scope, and took a Tab stop
      // that showed no focus.
      stickyScroll: { enabled: false },
      // Hover cards are fixed to the window, so a frame's overflow no
      // longer cuts them: an embed clipped up to 139 px off a card's
      // right edge, and the playground's pane hid the top of an error
      // card that opened above it.
      fixedOverflowWidgets: true,
      // The block caret is the site's brand cursor, here in the one place
      // it is a real cursor. It blinks hard on/off; when the reader asks
      // for reduced motion it holds solid instead, same fallback as the
      // CSS cursor elsewhere.
      cursorStyle: "block",
      cursorBlinking: prefersReducedMotion() ? "solid" : "blink",
      accessibilitySupport: "auto",
      // Off: the site's high-contrast theme is the answer to a reader
      // who wants more contrast. On, Monaco re-checks forced colours at
      // every options update and can swap that theme for its stock one.
      autoDetectHighContrast: false,
      // The suggestion list opens on Ctrl+Space and not by itself: open,
      // it takes the Tab and arrow keys from someone who is just typing.
      quickSuggestions: false,
      suggestOnTriggerCharacters: false,
      // Enter always ends the line. With the stock setting, `mov x0, x1`
      // then Enter accepted `x1` from the open list and the next
      // instruction landed on the same line.
      acceptSuggestionOnEnter: "off",
      // What a screen reader announces on entering the editor: the way
      // out, since Tab is taken by indentation in here.
      ariaLabel: "assembly source. Tab indents; press Escape, then Tab, to leave the editor",
      readOnly,
    }),
    [digit, digits, left, right, beneath, beneathCaret, readOnly],
  );

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      // Cancel the drop FIRST: an early return before preventDefault let the
      // browser's default run, and the default for a dropped file is navigating
      // the tab to file://, which loses the whole machine state.
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (!/\.(s|asm|txt)$/i.test(file.name)) {
        toast.error(
          "only .s, .asm, and .txt files can be dropped here. rename the file, or paste its contents into the editor",
        );
        return;
      }
      // Check the declared size before reading: the import picker does the
      // same, and reading first would materialize an arbitrarily large file
      // as a string just to reject it.
      const sizeError = checkUploadSize(file.size, MAX_SOURCE_BYTES, "source file");
      if (sizeError) {
        toast.error(sizeError);
        return;
      }
      file
        .text()
        .then((text) =>
          // Committed at once, as what is typed is: the next key goes into this text.
          flushSync(() =>
            onDropFile && validateSource(text) === null ? onDropFile(text, file.name) : handleChange(text),
          ),
        )
        .catch(() => {
          toast.error("could not read the dropped file. drop it again, or paste its contents into the editor");
        });
    },
    [handleChange, onDropFile, toast],
  );

  const scrollTo = (at: number, way: "down" | "across") => {
    const editor = editorRef.current;
    if (!editor) return;
    const { height, contentWidth } = editor.getLayoutInfo();
    if (way === "down") editor.setScrollTop(at * (editor.getScrollHeight() - height));
    else editor.setScrollLeft(at * (editor.getScrollWidth() - contentWidth));
  };

  if (fallback) {
    return (
      <TouchEditor
        value={value}
        onChange={(next) => handleChange(next, true)}
        currentLine={currentLine}
        breakpoints={breakpoints}
        onToggleBreakpoint={onToggleBreakpoint}
        assemblyErrors={assemblyErrors}
        onDrop={onDrop}
        onCursorChange={onCursorChange}
        readOnly={readOnly}
        focusRequest={focusRequest}
        followCurrentLine={followCurrentLine}
        sheet={sheet}
      />
    );
  }

  return (
    <div
      className="flex h-full flex-col"
      style={{ "--right": `${right}px` } as CSSProperties}
      onDragOver={(e) => e.preventDefault()}
      onDrop={onDrop}
    >
      <style>{`
        /* Injected here rather than globals.css: Monaco owns these class names,
           so they live beside the decorations that set them. Its paper is the
           sheet's, so it has none of its own. */
        .listing .monaco-editor { --vscode-editor-background: transparent; --vscode-editorGutter-background: transparent; }
        .listing .monaco-editor .editor-scrollable {
          mask:
            linear-gradient(90deg, black calc(100% - var(--right) - ${FADE}px), transparent calc(100% - var(--right))) no-repeat,
            linear-gradient(black 0 0) 0 -${HOLE}px / calc(100% - var(--right)) ${HOLE}px no-repeat;
        }
        .listing .monaco-editor .editor-scrollable > .scrollbar { display: none; }
        .listing .monaco-editor .line-numbers { width: calc(var(--gutter) - var(--beside) - ${HOLE}px) !important; color: var(--print); font-size: 12.5px; pointer-events: none; }
        .listing .monaco-editor .line-numbers::before { position: absolute; top: 5.5px; left: -${HOLE - 6}px; width: 9px; height: 9px; border: 1px solid; border-color: var(--hole-top) var(--hole) var(--hole); border-radius: 50%; background: var(--desk); content: ""; }
        /* All of the hole's column sets a breakpoint. A number selects its line. */
        .listing .monaco-editor .line-numbers::after { position: absolute; inset: 0 100% 0 -${HOLE}px; cursor: pointer; pointer-events: auto; content: ""; }
        /* The arrows that fold, drawn, in the middle between the number and the code, and narrower from three digits on,
           where 6 px are left. Their box starts under the numbers, as Monaco takes no press on its first 4 px. */
        .listing .monaco-editor .margin-view-overlays [class*="codicon-folding"] { left: calc(var(--gutter) - 16px) !important; width: 16px !important; z-index: 1; margin: 0; color: var(--soft); }
        /* Not with :has, which has the browser work out the whole page's styles at each change on it, 9 ms a time. */
        .listing .monaco-editor .margin-view-overlays .lit-line-margin ~ [class*="codicon-folding"] { color: var(--hi-ink) !important; }
        .listing .monaco-editor .margin-view-overlays [class*="codicon-folding"]::before { position: absolute; top: 6px; right: calc(var(--beside) / 2 - 2.5px); width: 5px; height: 5px; border: solid; border-width: 0 1.3px 1.3px 0; transform: scaleX(clamp(.62, 1.76 - var(--digits) * .38, 1)) rotate(45deg); content: ""; }
        .listing .monaco-editor .margin-view-overlays [class*="collapsed"]::before { top: 7.5px; right: calc(var(--beside) / 2 - .7px); transform: rotate(-45deg); }
        .listing .monaco-editor .inline-folded::after { display: inline-block; width: 15px; height: 5px; margin: 0 0 1px 8px; color: var(--soft); background: radial-gradient(circle, currentColor 1.2px, transparent 1.6px) 0 0 / 5px 5px; vertical-align: middle; content: ""; }
        .listing .monaco-editor .current-line-words ~ .inline-folded::after { color: var(--hi-ink); }
        .listing .monaco-editor .line-numbers:hover::before { outline: 2.5px solid var(--pencil); }
        .listing .monaco-editor .line-numbers.error-line-number { color: var(--pencil); font-weight: 700; }
        .listing .monaco-editor .line-numbers.current-line-number { color: var(--hi-ink); font-weight: 700; }
        .listing .monaco-editor .line-numbers.current-line-number::before { border-color: var(--hole-lit); background: none; }
        /* Monaco gives its field a width only where lines wrap. With none it is no field to what reads the screen. */
        .listing .monaco-editor .native-edit-context { min-width: 1ch; }
        .monaco-editor .current-line-words { color: var(--hi-ink) !important; }
        /* A chosen word is not echoed on top of itself: two tints on it, and it no longer reads. */
        .view-overlays > div:has(> .selected-text) > .wordHighlightText { background-color: transparent !important; }
        .breakpoint-glyph { width: 13px !important; height: 13px !important; margin: 3.5px 0 0 4px; border: 2px solid var(--paper); border-radius: 50%; background: var(--pencil); background-clip: padding-box; outline: 1.5px solid var(--pencil); pointer-events: none; }
      `}</style>
      <div className="min-h-0 flex-1">{monacoReady && (
        <MonacoEditor
          height="100%"
          language="arm64"
          theme="arm64-dark"
          value={value}
          path={path && `${mount}/${path}`}
          // Committed at once: a render that lands a key late hands the editor
          // its older text back, which drops the keys typed since. With the caret,
          // whose own event would render the page a second time for one key.
          onChange={(v, e) =>
            flushSync(() => {
              handleChange(v ?? "", !e.isFlush, e.isUndoing);
              tellFolds();
              const at = e.isFlush ? null : (editorRef.current?.getPosition() ?? null);
              toldRef.current = at;
              if (at) {
                onCursorChangeRef.current?.({ line: at.lineNumber, column: at.column });
                sheetRef.current?.onCaret(at.lineNumber);
              }
            })
          }
          onMount={handleMount}
          loading={null}
          options={options}
        />
      )}</div>
      <ScrollBar barRef={acrossRef} isAcross onPull={(at) => scrollTo(at, "across")} />
      <ScrollBar barRef={downRef} onPull={(at) => scrollTo(at, "down")} />
    </div>
  );
}
