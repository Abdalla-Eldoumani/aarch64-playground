"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import {
  dispatchCommand,
  fitTable,
  isProgram,
  parseCommandLine,
  type DispatchContext,
  type TerminalForegroundProgram,
  type TerminalProgramIO,
} from "@/lib/terminal/dispatch";
import { TerminalInputState, splitPasteLines } from "@/lib/terminal/input-state";
import { kept } from "@/lib/playground/use-terminal-drive";
import { isThemeId } from "@/lib/theme/themes";
import { xtermTheme } from "@/lib/theme/editor-themes";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";

// With no known data-theme the page paints dark, so the terminal does too.
function currentXtermTheme(): ITheme {
  const t = document.documentElement.getAttribute("data-theme");
  return xtermTheme(isThemeId(t) ? t : "dark");
}

// xterm sizes its cells on a canvas, which cannot read a CSS variable: given
// `var(--font-listing)` it measured 10px Arial, and padded every glyph out to that
// width, so a laptop pane held 62 columns where 75 fit. The variable (set in
// app/layout.tsx) is resolved here first, as the editor does. Measured by
// name, a row is the font's own height, which already clears descenders.
function monoFontFamily(): string {
  const mono = getComputedStyle(document.documentElement).getPropertyValue("--font-listing").trim();
  return `${mono ? `${mono}, ` : ""}ui-monospace, Menlo, Consolas, monospace`;
}

// xterm loops once per unit of these counts (REP allocates its cells first),
// and a program can print a count of 2^31, so each stops at what the screen shows.
const COUNT_LIMITS: Record<string, (t: Terminal) => number> = {
  S: (t) => t.rows, // SU, scroll up
  T: (t) => t.rows, // SD, scroll down
  L: (t) => t.rows, // IL, insert lines
  M: (t) => t.rows, // DL, delete lines
  I: (t) => t.cols, // CHT, tab forward
  Z: (t) => t.cols, // CBT, tab back
  b: (t) => t.rows * t.cols, // REP, repeat the last character
};

type CsiCore = {
  registerCsiHandler(id: { final: string }, handler: (p: { params: Int32Array }) => boolean): void;
};

// term.parser hands handlers a copy of the counts; the core's hook hands the
// parser's own, and returning false runs xterm's handler on the lowered count.
// shortcut: reads xterm's private _core, as the fit addon does; recheck on an xterm upgrade.
function clampCounts(term: Terminal): void {
  const core = (term as unknown as { _core: CsiCore })._core;
  for (const [final, limit] of Object.entries(COUNT_LIMITS)) {
    core.registerCsiHandler({ final }, ({ params }) => {
      params[0] = Math.min(params[0], limit(term));
      return false;
    });
  }
}

/** Keeps what was written to it since it was last emptied. */
class KeptTerminal extends Terminal {
  written = "";
  override write(text: string, then?: () => void): void {
    this.written = kept(this.written + text);
    super.write(text, then);
  }
}

export interface TerminalPaneProps {
  /** Build a fresh DispatchContext on demand (each command may snapshot state). */
  buildContext: () => DispatchContext;
  /** Optional handler for the "upload" pseudo-command (host file picker). */
  onUploadRequest?: () => void;
  /** Hands the pane's interactive-program I/O surface to the host so a
   *  raw-mode program started from the run button can self-attach; the
   *  pane deregisters it (null) on unmount. */
  onRegisterIO?: (io: TerminalProgramIO | null) => void;
}

const PROMPT = "$ ";

// The playground's run keys pass through to the page, which runs them: no
// terminal example reads F5, F6, F9 or F10, and Ctrl+Enter only repeats Enter.
function isPlaygroundKey(e: KeyboardEvent): boolean {
  if (e.key === "F5" || e.key === "F6" || e.key === "F9" || e.key === "F10") return true;
  return (e.ctrlKey || e.metaKey) && (e.key === "Enter" || e.key === "F8");
}

// Ctrl+M leaves the terminal, so the keyboard is never trapped in it. A
// program reads it as the same byte as Enter, which it still gets from Enter.
function isLeaveKey(e: KeyboardEvent): boolean {
  return e.ctrlKey && !e.altKey && !e.metaKey && e.key.toLowerCase() === "m";
}

// The text size is a scale of the 13px default, kept per viewer in the
// panels' zoom family: 60% to 180% in tenths, anything else read as 100%.
const ZOOM_KEY = "aarch64-playground:zoom:terminal";
function parseZoom(raw: string | null): number {
  const scale = Number(raw);
  return scale >= 0.6 && scale <= 1.8 ? scale : 1;
}

// The bottom line's controls stay one 16px line on a mouse, so full screen
// keeps the rows a game needs; a touch screen gets 44px targets.
const CONTROL =
  "touch-target h-4 rounded-sm px-1 text-soft hover:bg-hover hover:text-ink";

/**
 * The xterm.js shell pane. lazy-panels.tsx loads it on demand so the xterm
 * bundle ships only when the student opens the terminal tab.
 */
export function TerminalPane({ buildContext, onUploadRequest, onRegisterIO }: TerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const leaveHintId = useId();
  const termRef = useRef<KeptTerminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const stateRef = useRef<TerminalInputState>(new TerminalInputState());
  // The running interactive program, when one owns the pane's input.
  // While set, keystrokes bypass the shell's line editing and stream to
  // the program's stdin verbatim (arrow-key CSI sequences included).
  const foregroundRef = useRef<TerminalForegroundProgram | null>(null);
  // One command runs at a time, as in a shell. What is typed meanwhile waits in
  // `lines`: the program that `running` started reads from there when it asks for
  // input, and the shell takes the rest as its next commands. `isTyped` is
  // whether half such a line is on the cursor's row, and `isKeyed` whether a
  // program was given a key since the last command came back.
  const shellRef = useRef({
    lines: [] as string[],
    running: null as string | null,
    isStopped: false,
    isTyped: false,
    isKeyed: false,
  });
  /** Whether the foreground program is one typed here, and not the page's Run. */
  const isOwn = () => isProgram(parseCommandLine(shellRef.current.running ?? "").cmd);
  /** The program that reads what is typed now. One typed here has to ask, and
   *  reads first what was typed before: it may end without reading any more. */
  const reader = useCallback(() => {
    const fg = foregroundRef.current;
    if (!fg || !isOwn()) return fg;
    const isNext = shellRef.current.lines.length === 0 && stateRef.current.buffer === "";
    return isNext && fg.isAsking() ? fg : null;
  }, []);
  // Full screen, read by the key handlers the terminal was built with, and
  // where the focus goes back when it ends.
  const fullRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  // The text size the next fit uses, and that fit, once the terminal exists.
  const scaleRef = useRef(1);
  const refitRef = useRef<(() => void) | null>(null);
  // One stable I/O surface handed to dispatch for `./name` runs; writes
  // land in this pane's xterm and survive context-builder churn.
  const terminalIORef = useRef<TerminalProgramIO>({
    write: (text: string) => termRef.current?.write(text),
    setForeground: (fg: TerminalForegroundProgram | null) => {
      foregroundRef.current = fg;
      const t = termRef.current;
      if (!fg || !t) return;
      // A program taking the pane over should also take the keyboard:
      // without focus its first frames render but keys go nowhere.
      t.focus();
      // And it learns the pane's size now; onResize below sends each change.
      fg.resize(t.cols, t.rows);
      if (shellRef.current.isStopped && isOwn()) fg.cancel();
    },
    typedAhead: () => {
      if (!isOwn()) return "";
      const line = shellRef.current.lines.shift();
      return line === undefined ? stateRef.current.takeLine() : `${line}\r`;
    },
    clear: () => {
      // RIS wipes scrollback and terminal state (SGR included), which is
      // exactly what a raw-mode takeover wants. Written, and not xterm's
      // reset(), which overtakes what is written but not drawn yet: the last
      // program's exit line and prompt then stood on the clean screen.
      const t = termRef.current;
      if (!t) return;
      t.written = "";
      t.write("\x1bc");
    },
    again: (questions: RegExp) => {
      const t = termRef.current;
      if (!t) return;
      const text = t.written.replace(questions, "");
      t.written = "";
      // In one piece, or a frame can show the pane empty.
      t.write(`\x1bc${text}`);
    },
    focus: () => termRef.current?.focus(),
    altScreen: () => termRef.current?.buffer.active.type === "alternate",
    sessionEnded: (exitCode: number | null) => {
      const t = termRef.current;
      if (!t) return;
      t.write(
        exitCode != null
          ? `\r\n[exit ${exitCode}]\r\n`
          : "\r\n[program stopped]\r\n",
      );
      if (shellRef.current.running === null) t.write(PROMPT + stateRef.current.buffer);
    },
  });

  // buildContext is a new function after every step and run. Refs keep these
  // props out of the init effect's dependencies, which would otherwise rebuild
  // the terminal on each step and wipe its scrollback mid-session.
  const buildContextRef = useRef(buildContext);
  const onUploadRequestRef = useRef(onUploadRequest);
  const onRegisterIORef = useRef(onRegisterIO);
  useEffect(() => {
    buildContextRef.current = buildContext;
    onUploadRequestRef.current = onUploadRequest;
    onRegisterIORef.current = onRegisterIO;
  });

  // Draws the prompt and the typed line over the ones on screen, which can
  // take several rows. In mode 45 a backspace goes back over a wrap and stops
  // where the line begins, so a screenful of them always ends there.
  const repaintInput = useCallback(() => {
    const t = termRef.current;
    if (!t) return;
    const toStart = `\x1b[?45h${"\b".repeat(t.cols * t.rows)}\x1b[?45l`;
    t.write(`${toStart}\x1b[J${PROMPT}${stateRef.current.buffer}`);
  }, []);

  const writeLines = useCallback((lines: string[]) => {
    const t = termRef.current;
    if (!t) return;
    for (const line of lines) t.write(line + "\r\n");
  }, []);

  const runLine = useCallback(
    async (line: string) => {
      const t = termRef.current;
      if (!t) return;
      t.write("\r\n");
      if (!line.trim()) return;
      if (line.trim() === "upload") {
        onUploadRequestRef.current?.();
        t.write("upload: choose a file in the window that opened\r\n");
        return;
      }
      const shell = shellRef.current;
      /** Waits until the row the cursor is on is free for this command's words. */
      const freeRow = async () => {
        shell.isKeyed = false;
        while (foregroundRef.current) await new Promise((r) => setTimeout(r, 16));
        if (shell.isTyped) termRef.current?.write("\r\n");
        shell.isTyped = false;
      };
      // An unhandled rejection would leave the command echoed and nothing
      // else: no output, no error, no prompt. Whatever happens, the student
      // gets a line and their prompt back; the raw detail (often internal
      // wording) goes to the console only.
      try {
        // xterm sends the enter of this line as data too, once this task is
        // done with the key: a program set going now would read it.
        await null;
        const ctx = {
          ...buildContextRef.current(),
          terminalIO: terminalIORef.current,
          isStopped: () => shell.isStopped,
        };
        const result = await dispatchCommand(line, ctx);
        await freeRow();
        // With a key, a full-screen program that gdb set going goes on from
        // where gdb's words left it.
        if (shell.isKeyed && parseCommandLine(line).cmd === "gdb") return;
        if (result.control === "clear") {
          // Written, so it comes after the line's own end, which the terminal
          // may still have to draw: cursor home, screen and scrollback empty.
          t.write("\x1b[H\x1b[2J\x1b[3J");
          return;
        }
        writeLines(result.table ? fitTable(result.lines, t.cols) : result.lines);
      } catch (err) {
        console.warn("terminal command failed:", err);
        const name = line.split(/\s+/)[0] ?? line;
        await freeRow();
        writeLines([
          `${name}: the command failed. run it again, or press reset to start over`,
        ]);
      }
    },
    [writeLines],
  );

  /** Runs a line, now or once the ones before it are done. */
  const submit = useCallback(
    async (typed: string) => {
      const shell = shellRef.current;
      if (shell.running !== null) {
        shell.lines.push(typed);
        return;
      }
      shell.running = typed;
      while (shell.running !== null) {
        if (!shell.isStopped) {
          if (shell.running.trim()) stateRef.current.commit(shell.running);
          await runLine(shell.running);
        }
        shell.isStopped = false;
        const next = shell.lines.shift();
        termRef.current?.write(PROMPT + (next ?? stateRef.current.buffer));
        shell.isTyped = false;
        shell.running = next ?? null;
        // A turn for the page, so the next command finds the files this one left.
        if (next !== undefined) await new Promise((r) => setTimeout(r, 16));
      }
    },
    [runLine],
  );

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new KeptTerminal({
      convertEol: true,
      // A reader who asks for reduced motion gets a steady caret, as the
      // editor's does.
      cursorBlink: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      cursorStyle: "block",
      fontFamily: monoFontFamily(),
      fontSize: 13,
      // Rows of 16px, as far apart as they were in the face before this one.
      lineHeight: 1.25,
      theme: currentXtermTheme(),
    });
    clampCounts(term);
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    // Full-screen programs draw for an 80-column terminal. At the default
    // size a pane too narrow for 80 columns at 13px drops to 12px, the
    // smallest text the site uses; a size the student picked holds.
    const fitColumns = () => {
      const size = Math.round(13 * scaleRef.current);
      term.options.fontSize = size;
      const at = fit.proposeDimensions();
      if (size === 13 && at && at.cols < 80) term.options.fontSize = 12;
      fit.fit();
    };
    // Screen readers hear the way out on entering, as they do in the editor.
    term.textarea?.setAttribute("aria-describedby", leaveHintId);
    term.attachCustomKeyEventHandler((e) => {
      // Full screen without the browser's own takes Esc as the browser's
      // does: the page hears it and leaves, the program does not.
      if (e.key === "Escape" && fullRef.current && !document.fullscreenElement) return false;
      if (isLeaveKey(e)) {
        if (e.type === "keydown") {
          e.preventDefault();
          term.blur();
        }
        return false;
      }
      // false: xterm leaves the key alone, so it reaches the page's handler.
      return !isPlaygroundKey(e);
    });

    // Follow the site theme live: the switcher writes data-theme on <html>,
    // so a mutation observer keeps the terminal palette in step without a
    // React re-render (the terminal instance survives theme flips).
    const themeObserver = new MutationObserver(() => {
      term.options.theme = currentXtermTheme();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    termRef.current = term;
    fitRef.current = fit;
    onRegisterIORef.current?.(terminalIORef.current);

    term.write("AArch64 Playground terminal. type 'help' for commands.\r\n");
    term.write(PROMPT);

    // Keep the cursor's visible position in sync with the input state.
    const handleKey = ({ domEvent }: { domEvent: KeyboardEvent }) => {
      // A foreground program owns input; onData forwards it raw.
      if (reader()) return;
      const s = stateRef.current;
      const shell = shellRef.current;
      if (shell.running !== null) {
        // No prompt to edit at: a line for later shows as it is typed.
        if (domEvent.key === "Enter") {
          void submit(s.takeLine());
          term.write("\r\n");
          shell.isTyped = false;
        }
        return;
      }
      if (domEvent.key === "Enter") {
        void submit(s.takeSubmission() ?? "");
        return;
      }
      if (domEvent.key === "ArrowUp") {
        s.handleUp();
        repaintInput();
        return;
      }
      if (domEvent.key === "ArrowDown") {
        s.handleDown();
        repaintInput();
        return;
      }
      if (domEvent.key === "Tab") {
        domEvent.preventDefault();
        const ctx = buildContextRef.current();
        const matches = s.handleTab([...ctx.listVfs(), ...ctx.built.keys()]);
        if (matches.length === 1) {
          repaintInput();
        } else if (matches.length > 1) {
          term.write("\r\n");
          writeLines(matches);
          term.write(PROMPT + s.buffer);
        }
      }
    };
    const sub = term.onKey(handleKey);
    const resizeSub = term.onResize(({ cols, rows }) => {
      foregroundRef.current?.resize(cols, rows);
      // xterm cuts the rows of the cursor's own line, and leaves the rest to us.
      const isAtPrompt = !foregroundRef.current && shellRef.current.running === null;
      if (isAtPrompt && stateRef.current.buffer) repaintInput();
    });

    // What is typed, also on a phone's keyboard, which can send text without a
    // key, and what is pasted.
    const pasteSub = term.onData((data) => {
      const fg = foregroundRef.current;
      const shell = shellRef.current;
      const s = stateRef.current;
      // Ctrl+C ends the program or the command at work, and as in a terminal
      // what was typed for later goes with it.
      if (data === "\x03" && (fg || shell.running !== null)) {
        term.write("^C\r\n");
        shell.lines = [];
        stateRef.current.takeLine();
        shell.isTyped = false;
        shell.isStopped = shell.running !== null;
        if (fg) fg.cancel();
        // gdb's steps and c run the program of the page.
        else if (parseCommandLine(shell.running ?? "").cmd === "gdb") buildContextRef.current().pause?.();
        return;
      }
      if (data === "\x03") {
        s.takeLine();
        term.write(`^C\r\n${PROMPT}`);
        return;
      }
      // Foreground program: every byte belongs to the program, escape
      // sequences included (a game reads the arrow keys as raw CSI).
      const program = reader();
      if (program) {
        shell.isKeyed = true;
        program.pushInput(data);
        return;
      }
      if (/^\x1b?[\x7f\b]$/.test(data)) {
        const letter = s.handleBackspace();
        if (!letter) return;
        // A wider letter can have left a gap at the end of the row before.
        if (shell.running === null && letter > "\x7f") return repaintInput();
        term.write("\x1b[?45h\b\x1b[X\x1b[?45l", () => {
          // In a low pane the line can begin above the screen, where no backspace goes.
          const { active } = term.buffer;
          const isCut = active.cursorX + active.cursorY === 0 && active.getLine(active.baseY)?.isWrapped;
          if (isCut && shell.running === null) repaintInput();
        });
        return;
      }
      // xterm fires both onKey and onData for the same keypress with the same
      // string, and special keys (arrows, Home, Delete, F-keys) arrive as
      // multi-character escape sequences. Those belong to onKey alone, as
      // Enter and Tab do: fed into the buffer they are invisible on screen but
      // corrupt the submitted command and scramble the scrollback on repaint.
      if (data.charCodeAt(0) === 0x1b || (data.length === 1 && data < " ")) return;
      // xterm delivers pasted line breaks as bare \r, never \n, so the
      // split must accept every convention or a multi-line paste lands
      // as one joined command line.
      const lines = splitPasteLines(data);
      // First chunk extends the current line; subsequent chunks each
      // submit a separate command, which waits for the one before it: the
      // course toolchain paste (m4 > prog.s, gcc prog.s, ./prog) needs that.
      const isBusy = shell.running !== null;
      if (shell.isTyped && lines.length > 1) term.write("\r\n");
      const before = s.buffer.length;
      s.handlePrintable(lines[0]);
      // At the end, where the cursor stands: the terminal wraps it.
      if (!isBusy || lines.length === 1) term.write(s.buffer.slice(before));
      for (const line of lines.slice(1)) {
        void submit(s.takeLine());
        s.handlePrintable(line);
      }
      if (lines.length > 1) term.write(s.buffer);
      shell.isTyped = shell.running !== null && s.buffer !== "";
    });

    // Refit on container resize, which the parent panel does when it
    // resizes (PanelGroup drag, mobile keyboard show/hide), and on a new
    // text size.
    let hasSize = false;
    const refit = () => {
      // A hidden pane (the tab strip keeps a live session mounted behind
      // `display:none`) reports no layout box, and the fit addon would
      // read the computed "100%" as 100px and resize the live buffer to
      // a few columns, reflowing the running program's screen. Only fit
      // a pane that is actually on screen: one that opened behind another
      // tab keeps xterm's 80 by 24 until then.
      const el = containerRef.current;
      if (!el || el.clientWidth === 0 || el.clientHeight === 0) return;
      // In Safari one that opened there learns how big its letters are only in
      // the frame that shows it.
      if (!fit.proposeDimensions()) return void requestAnimationFrame(refit);
      const { rows, buffer: { active: { viewportY, baseY } } } = term;
      try { fitColumns(); } catch { /* xterm may be torn down */ }
      // While it is hidden the terminal counts its scroll by the height it had
      // on screen, so in a lower pane its end stays out of view. A line up,
      // once it is drawn, has it count anew.
      if (term.rows < rows && viewportY === baseY) {
        const drawn = term.onRender(() => {
          drawn.dispose();
          term.scrollLines(-1);
          term.scrollToBottom();
        });
      }
      if (!hasSize) foregroundRef.current?.redraw?.();
      hasSize = true;
    };
    refitRef.current = refit;
    refit();
    const ro = new ResizeObserver(refit);
    ro.observe(containerRef.current);

    return () => {
      sub.dispose();
      resizeSub.dispose();
      pasteSub.dispose();
      ro.disconnect();
      themeObserver.disconnect();
      onRegisterIORef.current?.(null);
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
      refitRef.current = null;
    };
    // Every dependency here is a stable useCallback, so the terminal is
    // allocated exactly once per mount and survives machine re-renders.
  }, [repaintInput, submit, reader, writeLines, leaveHintId]);

  const [zoom, saveZoom] = useStoredSetting(ZOOM_KEY, parseZoom);
  const stepZoom = (by: number) =>
    saveZoom(String(Math.min(1.8, Math.max(0.6, Math.round((zoom + by) * 10) / 10))));
  useEffect(() => {
    scaleRef.current = zoom;
    refitRef.current?.();
  }, [zoom]);

  const [full, setFull] = useState(false);
  // Leaving puts the pane back in its slot (the refit hands a running program
  // its old size) and the focus back where it was before full screen.
  const leaveFull = useCallback(() => {
    if (!fullRef.current) return;
    fullRef.current = false;
    setFull(false);
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    returnFocusRef.current?.focus({ preventScroll: true });
    returnFocusRef.current = null;
  }, []);
  const toggleFull = () => {
    if (fullRef.current) return leaveFull();
    fullRef.current = true;
    returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFull(true);
    // The page's full screen with the pane drawn over it, not the pane's
    // own: a layout crossing moves the pane's node, which ends an element's
    // full screen. Without the API (iPhone Safari) the pane fills the window.
    void document.documentElement.requestFullscreen?.().catch(() => {});
    termRef.current?.focus();
  };
  useEffect(() => {
    // The browser's own way out (Esc) ends the page's full screen.
    const follow = () => {
      if (!document.fullscreenElement) leaveFull();
    };
    document.addEventListener("fullscreenchange", follow);
    return () => {
      document.removeEventListener("fullscreenchange", follow);
      // A pane unmounted in full screen (a crossing into the phone layout)
      // hands the screen back.
      if (fullRef.current && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [leaveFull]);
  useEffect(() => {
    if (!full) return;
    // Ctrl+M leaves xterm for the page's body, behind the pane, where Tab
    // would walk the covered page: Tab lands on the pane's first control,
    // Shift+Tab on its last. Any other focus (an open dialog traps Tab
    // itself) and a pane hidden behind another tab leave Tab alone.
    const back = (e: KeyboardEvent) => {
      const root = rootRef.current;
      const onBody = !document.activeElement || document.activeElement === document.body;
      if (e.key !== "Tab" || !root || !onBody || root.clientWidth === 0) return;
      const controls = root.querySelectorAll<HTMLElement>("button");
      e.preventDefault();
      controls[e.shiftKey ? controls.length - 1 : 0]?.focus();
    };
    document.addEventListener("keydown", back);
    return () => document.removeEventListener("keydown", back);
  }, [full]);
  const pct = Math.round(zoom * 100);

  // The padding sits on a wrapper: the fit addon sizes the grid from the
  // terminal's parent box, which would count padding of its own as columns.
  // The hint stays put rather than showing on focus, since a pane that
  // changed height on focus would reflow the running program's screen.
  // In full screen the pane is drawn over the page's chrome (z-10) and under
  // its dialogs (z-50), so one a shortcut opens still shows.
  return (
    <div
      ref={rootRef}
      className={`flex h-full w-full flex-col bg-paper${full ? " fixed inset-0" : ""}`}
      style={full ? { zIndex: 45 } : undefined}
      onKeyDown={(e) => {
        if (e.key === "Escape" && fullRef.current && !document.fullscreenElement) leaveFull();
      }}
    >
      <div className="min-h-0 flex-1 overflow-hidden pl-3.5 pt-1 min-[1181px]:pl-[22px]">
        {/* As wide as a line is still easy to follow; full screen has the rest. */}
        <div
          className={`h-full w-full overflow-hidden${full ? "" : " max-w-[880px]"}`}
          ref={containerRef}
          aria-label="shell terminal"
          role="application"
        />
      </div>
      <div className="flex shrink-0 items-center gap-2 border-t border-line px-3.5 py-0.5 text-value leading-4 min-[1181px]:px-[22px]">
        <p id={leaveHintId} className="text-soft [@media(pointer:coarse)]:hidden">
          <kbd className="font-controls font-semibold">Ctrl+M</kbd>, then Tab, leaves the terminal
        </p>
        <div className="ml-auto flex items-center">
          <button type="button" aria-pressed={full} onClick={toggleFull} className={CONTROL}>
            full screen
          </button>
          <div role="group" aria-label="zoom" className="flex items-center">
            <button type="button" aria-label="zoom out" onClick={() => stepZoom(-0.1)} className={CONTROL}>
              -
            </button>
            <button
              type="button"
              aria-label={`reset zoom (currently ${pct} percent)`}
              onClick={() => saveZoom("1")}
              className={CONTROL}
            >
              {pct}%
            </button>
            <button
              type="button"
              aria-label="zoom in"
              onClick={() => stepZoom(0.1)}
              // Full screen covers the page, so Tab off the last control goes
              // back to the terminal instead of to a control no one can see.
              onKeyDown={(e) => {
                if (full && e.key === "Tab" && !e.shiftKey) {
                  e.preventDefault();
                  termRef.current?.focus();
                }
              }}
              className={CONTROL}
            >
              +
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
