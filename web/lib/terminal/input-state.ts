/**
 * xterm turns every pasted line break into a bare \r, so splitting on \n
 * alone never fires on a real paste; all three line endings count.
 */
export function splitPasteLines(data: string): string[] {
  return data.split(/\r\n|\r|\n/);
}

const ESCAPE_SEQUENCES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|O[@-~]|[@-Z\\-_])/g;
const CONTROL_BYTES = /[\x00-\x1f\x7f\x80-\x9f]/g;

/** Remove whole ANSI escape sequences and keep everything else, newlines
 *  included: for plain-text surfaces showing a terminal program's output. */
export function stripEscapeSequences(text: string): string {
  return text.replace(ESCAPE_SEQUENCES, "");
}

/**
 * An ESC[A left in the line is invisible but corrupts the command and
 * scrambles the screen on repaint, so escape sequences and control bytes go.
 * Tabs become spaces so pasted words stay apart.
 */
export function sanitizeInput(text: string): string {
  return stripEscapeSequences(text)
    .replace(/\t/g, " ")
    .replace(CONTROL_BYTES, "");
}

/**
 * In-memory state for a single terminal input line: buffer + cursor +
 * history navigation + tab completion. Pure logic so it can be unit
 * tested without xterm or the DOM.
 */
export class TerminalInputState {
  buffer = "";
  cursor = 0;
  history: string[] = [];
  /** -1 means "user is editing the current line" (`pending`). */
  private historyIndex = -1;
  /** Snapshot of the in-progress edit before history navigation begins. */
  private pending = "";

  handlePrintable(ch: string): void {
    const clean = sanitizeInput(ch);
    if (!clean) return;
    this.buffer = this.buffer.slice(0, this.cursor) + clean + this.buffer.slice(this.cursor);
    this.cursor += clean.length;
    this.historyIndex = -1;
  }

  /** Takes away the letter before the cursor, with its accents, and returns it. */
  handleBackspace(): string {
    const [letter] = /\P{M}?\p{M}*$/u.exec(this.buffer.slice(0, this.cursor)) ?? [""];
    if (!letter) return "";
    this.buffer = this.buffer.slice(0, this.cursor - letter.length) + this.buffer.slice(this.cursor);
    this.cursor -= letter.length;
    this.historyIndex = -1;
    return letter;
  }

  handleUp(): void {
    if (this.history.length === 0) return;
    if (this.historyIndex === -1) {
      this.pending = this.buffer;
      this.historyIndex = this.history.length - 1;
    } else if (this.historyIndex > 0) {
      this.historyIndex -= 1;
    }
    this.buffer = this.history[this.historyIndex];
    this.cursor = this.buffer.length;
  }

  handleDown(): void {
    if (this.historyIndex === -1) return;
    if (this.historyIndex < this.history.length - 1) {
      this.historyIndex += 1;
      this.buffer = this.history[this.historyIndex];
    } else {
      this.historyIndex = -1;
      this.buffer = this.pending;
    }
    this.cursor = this.buffer.length;
  }

  /**
   * Tab completion against a candidate list (typically VFS file names).
   * Looks at the last space-separated word of the buffer; if exactly
   * one candidate has that prefix it expands the buffer; if multiple
   * match it returns them so the caller can print the list.
   */
  handleTab(candidates: string[]): string[] {
    const lastSpace = this.buffer.lastIndexOf(" ");
    const prefix = lastSpace === -1 ? this.buffer : this.buffer.slice(lastSpace + 1);
    if (!prefix) return [];
    const matches = candidates.filter((c) => c.startsWith(prefix));
    if (matches.length === 0) return [];
    if (matches.length === 1) {
      // A program can choose a file's name.
      const completion = sanitizeInput(matches[0]);
      const head = lastSpace === -1 ? "" : this.buffer.slice(0, lastSpace + 1);
      this.buffer = head + completion;
      this.cursor = this.buffer.length;
      return [completion];
    }
    return matches;
  }

  /** Clear the buffer and return what was in it. */
  takeLine(): string {
    const line = this.buffer;
    this.buffer = "";
    this.cursor = 0;
    this.historyIndex = -1;
    this.pending = "";
    return line;
  }

  /**
   * Push the current line onto history (deduping consecutive copies),
   * clear the buffer, and return what was submitted, or `null` for an empty
   * submission.
   */
  takeSubmission(): string | null {
    const submitted = this.takeLine();
    if (!submitted.trim()) return null;
    this.commit(submitted);
    return submitted;
  }

  /** Push a line onto history without otherwise touching state: one that was
   *  typed ahead is a command only once the shell comes to it. */
  commit(line: string): void {
    if (this.history[this.history.length - 1] === line) return;
    this.history.push(line);
  }
}
