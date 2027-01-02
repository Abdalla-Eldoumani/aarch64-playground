/**
 * main.asm plus any extra files, joined into the one string the assembler
 * sees. This module owns that join and the line mapping back to each file, so
 * error markers, the current line, and breakpoints land in the right place.
 */

/** One auxiliary source file in the workspace (main.asm is implicit). */
export interface SourceFile {
  name: string;
  body: string;
}

/** The shape alone, for a list read back from storage. */
export function isSourceFiles(v: unknown): v is SourceFile[] {
  return (
    Array.isArray(v) &&
    v.every((f) => f != null && typeof f.name === "string" && typeof f.body === "string")
  );
}

/** `file` value meaning the implicit main.asm buffer. */
export const MAIN_FILE = -1;

/** A workspace as one coordinate space: the main buffer plus its helpers. */
export interface Workspace {
  main: string;
  extras: SourceFile[];
}

/** The files the machine's program was joined from. One the terminal built has
 *  files of its own, so it brings the way from a line of them to that line in
 *  the editor's files, and the way back: null where the other side has none. */
export interface ProgramFiles extends Workspace {
  toEditor?: (line: number) => number | null;
  toProgram?: (line: number) => number | null;
}

/** A combined-line location resolved back to its owning file. */
export interface FileLocation {
  /** MAIN_FILE for main.asm, otherwise the index into the extras list. */
  file: number;
  /** Display name ("main.asm" for the main buffer). */
  name: string;
  /** 1-based line within that file. */
  line: number;
}

/** cpp's line for the start of a file, which the assembler reads as one: a
 *  file starts in `.text`, on its own alignment, and ends at its `.end`. A
 *  terminal file can have any name, and a quote or a line break ends this line. */
function boundaryComment(name: string): string {
  return `# 1 "${name.replace(/[^\w.-]/g, "_")}"`;
}

/**
 * The marker line goes before each extra file, never above main.asm: the
 * editor shows main.asm as it is, so a line above it would shift every error
 * line and breakpoint by one.
 */
export function combineSources(main: string, extras: SourceFile[]): string {
  if (extras.length === 0) return main;
  const parts = [main];
  for (const f of extras) {
    parts.push(boundaryComment(f.name));
    parts.push(f.body);
  }
  return parts.join("\n");
}

/** 1-based line count of a buffer (an empty buffer is one line). Exported
 *  because the combined-line translation depends only on line COUNTS, so a
 *  caller can tell a layout-changing edit from a same-shape one. */
export function countLines(text: string): number {
  let n = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n;
}

const lineCount = countLines;

/** Names the implicit main buffer already answers to. A helper tab wearing
 *  one of them is a decoy: it still concatenates, and every diagnostic
 *  inside it is labelled main.asm by `resolveLine`. */
const MAIN_NAMES = /^main\.(asm|s)$/i;

/** Longest file name the strip accepts. */
const MAX_FILE_NAME_CHARS = 64;

/**
 * Letters, digits, dot, dash, and underscore, starting with a letter or digit.
 * A newline in a name would write its own lines into the program through the
 * `# 1 "name"` marker, and a slash would allow `../` in a fetch path.
 */
const FILE_NAME_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * The shape rule alone, without `validateFileName`'s main.asm rule, because a
 * `.json` workspace bundle carries main.asm as its first entry.
 */
export function fileNameShapeError(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "file name cannot be empty";
  if (trimmed.length > MAX_FILE_NAME_CHARS) {
    return `file name is too long (max ${MAX_FILE_NAME_CHARS} characters)`;
  }
  if (!FILE_NAME_SHAPE.test(trimmed)) {
    return "file names may use letters, digits, dot, dash, and underscore only";
  }
  return null;
}

/**
 * Why `name` cannot be used for the file at `exceptIndex` (omit for a new
 * tab), or null. Names compare case-sensitively, as on the course servers,
 * so `Q.s` and `q.s` are two files.
 */
export function validateFileName(
  name: string,
  files: SourceFile[],
  exceptIndex?: number,
): string | null {
  const trimmed = name.trim();
  const shape = fileNameShapeError(trimmed);
  if (shape) return shape;
  if (MAIN_NAMES.test(trimmed)) {
    return "main.asm is the editor's own buffer; pick another name";
  }
  const clash = files.some((f, i) => i !== exceptIndex && f.name === trimmed);
  if (clash) return `a file named ${trimmed} is already open`;
  return null;
}

/**
 * The file and local line for a 1-based combined line. A marker line counts
 * as line 1 of the file it introduces, so nothing falls between files; a line
 * past the end lands on the last line of the last file.
 */
export function resolveLine(
  combinedLine: number,
  main: string,
  extras: SourceFile[],
): FileLocation {
  let remaining = combinedLine;
  const mainLines = lineCount(main);
  if (remaining <= mainLines || extras.length === 0) {
    return {
      file: MAIN_FILE,
      name: "main.asm",
      line: Math.max(1, Math.min(remaining, mainLines)),
    };
  }
  remaining -= mainLines;
  for (let i = 0; i < extras.length; i++) {
    // The boundary comment occupies one combined line ahead of the body.
    remaining -= 1;
    const bodyLines = lineCount(extras[i].body);
    if (remaining <= bodyLines || i === extras.length - 1) {
      return {
        file: i,
        name: extras[i].name,
        line: Math.max(1, Math.min(remaining, bodyLines)),
      };
    }
    remaining -= bodyLines;
  }
  // Unreachable: the loop always returns on the last extra.
  return { file: MAIN_FILE, name: "main.asm", line: 1 };
}

/**
 * The combined-string line for a local line of one file. Inverse of
 * `resolveLine` for in-range inputs.
 */
export function combinedLineFor(
  file: number,
  line: number,
  main: string,
  extras: SourceFile[],
): number {
  if (file === MAIN_FILE) return line;
  let base = lineCount(main);
  for (let i = 0; i < extras.length && i < file; i++) {
    base += 1 + lineCount(extras[i].body);
  }
  return base + 1 + line;
}

// ---------------------------------------------------------------------------
// Per-file views. The editor shows one buffer at a time while every
// diagnostic the machine reports is numbered against the combined string, so
// each of these answers "what does THIS buffer show" for one kind of marker.
// ---------------------------------------------------------------------------

/**
 * The diagnostics that belong to `activeFile`, re-numbered to its local
 * lines. A diagnostic with no position (line 0 or less) belongs to the
 * main buffer's view and keeps its own line untouched.
 */
export function diagnosticsForFile<T extends { line: number }>(
  items: readonly T[],
  main: string,
  extras: SourceFile[],
  activeFile: number,
): T[] {
  const out: T[] = [];
  for (const item of items) {
    if (item.line <= 0) {
      if (activeFile === MAIN_FILE) out.push(item);
      continue;
    }
    const loc = resolveLine(item.line, main, extras);
    if (loc.file === activeFile) out.push({ ...item, line: loc.line });
  }
  return out;
}

/** The stored breakpoints that fall in `activeFile`, as its local lines. */
export function breakpointsForFile(
  stored: Iterable<number>,
  main: string,
  extras: SourceFile[],
  activeFile: number,
): Set<number> {
  const set = new Set<number>();
  for (const line of stored) {
    const loc = resolveLine(line, main, extras);
    if (loc.file === activeFile) set.add(loc.line);
  }
  return set;
}

/**
 * A cheap identity for the workspace's line geometry. Only the SHAPE can
 * move a stored line, so a caller watching this string re-anchors on an
 * inserted line and pays nothing for typing inside one.
 */
export function workspaceShape(main: string, extras: SourceFile[]): string {
  return `${lineCount(main)}|${extras.map((f) => lineCount(f.body)).join(",")}`;
}

/**
 * Where each stored breakpoint moves when the workspace changes shape, or
 * null when none move. A breakpoint in a closed file maps to null rather than
 * landing in whichever file took over its line numbers.
 */
export function planBreakpointRemap(
  stored: ReadonlySet<number>,
  from: Workspace,
  to: Workspace,
): Map<number, number | null> | null {
  if (stored.size === 0) return null;
  const moved = new Map<number, number | null>();
  let changed = false;
  for (const line of stored) {
    const loc = resolveLine(line, from.main, from.extras);
    const owner = loc.file === MAIN_FILE ? to.main : to.extras[loc.file]?.body;
    const target =
      owner == null
        ? null
        : combinedLineFor(
            loc.file,
            Math.min(loc.line, lineCount(owner)),
            to.main,
            to.extras,
          );
    if (target !== line) changed = true;
    moved.set(line, target);
  }
  return changed ? moved : null;
}

/** Two workspaces with the same files, names, and text. */
export function sameWorkspace(a: Workspace, b: Workspace): boolean {
  return (
    a.main === b.main &&
    a.extras.length === b.extras.length &&
    a.extras.every((f, i) => f.name === b.extras[i].name && f.body === b.extras[i].body)
  );
}

// A file saved on Windows may open with a byte order mark.
const MAIN_LABEL = /^[﻿ \t]*main[ \t]*:/m;

/** Whether a source defines the `main` label, so an import can tell which
 *  picked file is the program and which are its helpers. */
export function definesMain(body: string): boolean {
  return MAIN_LABEL.test(body);
}

/** The line its program begins at, for a text that is not built: the one with
 *  `main`, or `_start` where it has none. Null in a helper file. */
export function mainRow(body: string): number | null {
  const label = MAIN_LABEL.exec(body) ?? /^[﻿ \t]*_start[ \t]*:/m.exec(body);
  return label && countLines(body.slice(0, label.index));
}

/**
 * A machine error led by where it happened, for the one plain-text line
 * Controls shows: "line N" in a one-file program, "<file> line N" once helper
 * files are open, with combined lines turned back into the file's own. Only
 * the error `first` belongs to is located: an assemble error is its message,
 * and a run stop arrives as "line N: message" with N combined.
 */
export function errorWithLocation(
  error: string | null,
  first: { line: number; message: string } | undefined,
  main: string,
  extras: SourceFile[],
): string | null {
  if (!first || first.line <= 0) return error;
  if (error !== first.message && error !== `line ${first.line}: ${first.message}`) return error;
  return `${lineName(first.line, main, extras)}: ${first.message}`;
}

/** "line 4", or "data.asm line 4" once a program has helper files. */
function lineName(line: number, main: string, extras: SourceFile[]): string {
  const loc = resolveLine(line, main, extras);
  return extras.length === 0 ? `line ${loc.line}` : `${loc.name} line ${loc.line}`;
}

/** The other lines a refusal names ("`loop`, on line 19"), each in its own file. */
export function placeLines(text: string, workspace?: Workspace): string {
  if (!workspace?.extras.length) return text;
  return text.replace(/\bon line (\d+)/g, (_, line) => `on ${lineName(+line, workspace.main, workspace.extras)}`);
}
