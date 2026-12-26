"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { runs, type Activity } from "@/lib/emulator/activity";
import type { TerminalProgramIO } from "@/lib/terminal/dispatch";
import type { LaunchMode } from "@/lib/playground/playground-handoff";
import { validateStdin } from "@/lib/playground/upload-guard";

/** The slice of the emulator hub a foreground session drives. */
export type TerminalDriveMachine = {
  stdout: string;
  activity: Activity;
  stepCount: number;
  isHalted: boolean;
  wantsTerminal: boolean;
  error: string | null;
  exitCode: number | null;
  run: () => void;
  pause: () => void;
  reset: () => void;
  clearConsole: () => void;
  pushStdin: (text: string) => void;
  resumeAfterInput: () => void;
  setOutputTap: (tap: ((text: string) => void) | null) => void;
  setSnapshotsPaused: (paused: boolean) => void;
  setRealTime: (on: boolean) => void;
  setWindowSize: (cols: number, rows: number) => void;
};

/** A run is on, one that stands at a read too. */
const isRun = ({ activity }: TerminalDriveMachine) =>
  activity === "running" || activity === "waiting" || activity === "answered";

export type TerminalDrive = {
  /** Where in the console's stdout a terminal-owned session began, or null
   *  when no session has taken this program over (every classic run). */
  terminalOwnedFrom: number | null;
  /** A foreground session owns the pane right now. */
  foregroundLive: boolean;
  /** Drop the console's watermark: assemble, a program handoff, and both
   *  console-emptying actions all leave it describing bytes that are gone. */
  dropTerminalWatermark: () => void;
  /** Reset the machine, watermark included. */
  resetMachine: () => void;
  /** Clear the console, watermark included. */
  clearConsoleAll: () => void;
  /** The pane is mounted, in front or behind another tab. */
  terminalOpen: boolean;
  /** Ask for a terminal-pane run; honoured once the pane registers its io. */
  requestTerminalRun: () => void;
  /** The pane registers its io surface here, and deregisters with null. */
  registerTermIO: (io: TerminalProgramIO | null) => void;
  /** The shared drive itself, for the `./name` path that owns its own exit. */
  driveForeground: (
    io: TerminalProgramIO,
    opts?: { clearAtStart?: boolean; replayAfter?: string },
  ) => Promise<number | null>;
};

/** How much of a mark's end is looked up once the console has dropped its head. */
const MARK_TAIL = 256;

/**
 * The console's text after `mark`, text it held earlier in the run. The
 * console only appends until it is full, then drops its head: there the
 * mark's end is found at its first match, so a repeated line replays more,
 * never less, and a mark dropped whole leaves all the console holds.
 */
function heldAfter(held: string, mark: string): string {
  if (held.startsWith(mark)) return held.slice(mark.length);
  const tail = mark.slice(-MARK_TAIL);
  const at = held.indexOf(tail);
  return at < 0 ? held : held.slice(at + tail.length);
}

/**
 * One foreground drive for every way a program takes over the terminal pane:
 * `./name`, a raw-mode program's self-attach, and a terminal-mode run press.
 * The console is plain text and would print a full-screen program's escape
 * codes as garbage, so it shows output only up to a watermark pinned at the
 * earliest sign the terminal owns the run, then one note.
 */
export function useTerminalDrive(opts: {
  machine: RefObject<TerminalDriveMachine>;
  /** Render-time hub facts the two rising edges key on. */
  wantsTerminal: boolean;
  blocked: boolean;
  stdout: string;
  /** The launch mode as a ref: the blocked jump must not re-subscribe. */
  launchModeRef: RefObject<LaunchMode>;
  /** The terminal pane is the visible one (a hidden pane has no keyboard). */
  terminalTabActive: boolean;
  /** Bring a pane forward, on desktop tabs and the phone switcher alike. */
  requestPane: (pane: "term" | "console") => void;
}): TerminalDrive {
  const {
    machine,
    wantsTerminal,
    blocked,
    stdout,
    launchModeRef,
    terminalTabActive,
    requestPane,
  } = opts;

  // Nonce asking the attach effect to start a terminal-pane run once the
  // pane's io registration lands (the pane mounts lazily on tab switch).
  const [termRunRequest, setTermRunRequest] = useState<number | null>(null);
  // Live only while the host surface is mounted: a foreground drive polls
  // on a timer and must not outlive the surface it drives.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Mirrors termIO for the poll loop, which must notice a pane that went
  // away without waiting for a re-render.
  const termIORef = useRef<TerminalProgramIO | null>(null);
  // The pane's io surface. State, not a ref: the pane mounts lazily on first
  // tab activation, which happens AFTER a raw-mode program's rising edge
  // switches the tab, so the self-attach effect must re-fire when the
  // registration lands.
  const [termIO, setTermIO] = useState<TerminalProgramIO | null>(null);
  const foregroundActiveRef = useRef(false);
  // Mirrored as state so the console can render "this program reads from
  // the terminal" and disable its own stdin box while a session owns it.
  const [foregroundLive, setForegroundLive] = useState(false);
  const [terminalOwnedFrom, setTerminalOwnedFrom] = useState<number | null>(null);

  const registerTermIO = useCallback((io: TerminalProgramIO | null) => {
    // Keep the ref in lockstep so a live drive sees a pane teardown
    // immediately, not one render later.
    termIORef.current = io;
    setTermIO(io);
  }, []);

  const dropTerminalWatermark = useCallback(() => setTerminalOwnedFrom(null), []);

  // Reset and clear both empty the console, so the watermark they leave behind
  // describes bytes that no longer exist: it goes with them, and the next
  // console run renders with no watermark.
  const resetMachine = useCallback(() => {
    setTerminalOwnedFrom(null);
    machine.current.reset();
  }, [machine]);
  const clearConsoleAll = useCallback(() => {
    setTerminalOwnedFrom(null);
    machine.current.clearConsole();
  }, [machine]);

  const requestTerminalRun = useCallback(() => setTermRunRequest(Date.now()), []);

  // Auto-switch to the console on the false->true edge of `blocked` so the
  // student sees the scanf prompt. queueMicrotask defers the flip out of the
  // synchronous render phase. Terminal programs (raw mode) keep their
  // input in the terminal pane, so the console jump stands down for them.
  const lastBlockedRef = useRef(false);
  useEffect(() => {
    if (blocked && !lastBlockedRef.current) {
      lastBlockedRef.current = true;
      if (wantsTerminal) return;
      // A foreground terminal session owns the program's input even without raw
      // mode: a menu program run as `./program` reads its scanf lines from the
      // term pane, so the console jump stands down. A terminal-mode program
      // keeps that ownership for its whole life, including the gap before its
      // drive attaches: the console must never steal a read it cannot answer.
      if (foregroundActiveRef.current || launchModeRef.current === "terminal") return;
      queueMicrotask(() => {
        // Phones route panes through the pane switcher, not the tab state.
        requestPane("console");
      });
    } else if (!blocked) {
      lastBlockedRef.current = false;
    }
  }, [blocked, wantsTerminal, launchModeRef, requestPane]);

  // Hiding the pane blurs its textarea, so coming back to a live session needs
  // the keyboard handed over again, or the student types into nothing while the
  // console says "type in the terminal".
  useEffect(() => {
    if (!terminalTabActive || !foregroundLive) return;
    termIORef.current?.focus?.();
  }, [terminalTabActive, foregroundLive]);

  // What a self-attach replays: the console after the text it held before the
  // chunk that turned raw mode on, which carries the program's terminal setup.
  // Marked on that edge only when no session already drives the program, and
  // taken by the first attach, so a pane remounted mid-session gets nothing
  // and no other run's text (a terminal build keeps the editor's as history)
  // is ever replayed. The mark is that text, not its length: a full console
  // drops as much off its head as a chunk adds, so its length stops moving.
  const notRawStdoutRef = useRef("");
  const replayAfterRef = useRef<string | null>(null);
  const takeReplay = useCallback(() => {
    const replayAfter = replayAfterRef.current ?? undefined;
    replayAfterRef.current = null;
    return replayAfter;
  }, []);

  // A program that switches the terminal to raw mode is a terminal
  // program: hand it the terminal pane on the false->true edge, the same
  // way blocked hands scanf programs the console.
  const lastWantsTermRef = useRef(false);
  useEffect(() => {
    if (wantsTerminal && !lastWantsTermRef.current) {
      lastWantsTermRef.current = true;
      replayAfterRef.current = foregroundActiveRef.current ? null : notRawStdoutRef.current;
      // For a raw-mode program this edge is the session start, and it paints
      // frames through the renders the tab switch and pane mount take.
      // Pinning the watermark here keeps those frames out of the console;
      // the earliest pin wins, so the attach leaves it alone.
      setTerminalOwnedFrom((prev) => prev ?? stdout.length);
      queueMicrotask(() => {
        requestPane("term");
      });
    } else if (!wantsTerminal) {
      lastWantsTermRef.current = false;
      notRawStdoutRef.current = stdout;
      replayAfterRef.current = null;
    }
  }, [wantsTerminal, stdout, requestPane]);

  const driveForeground = useCallback(
    async (
      io: TerminalProgramIO,
      driveOpts?: { clearAtStart?: boolean; replayAfter?: string },
    ): Promise<number | null> => {
      if (foregroundActiveRef.current) return null;
      foregroundActiveRef.current = true;
      setForegroundLive(true);
      // Output now goes to the pane. Pin where the console stops, unless a
      // raw-mode program already pinned it at its rising edge.
      setTerminalOwnedFrom((prev) => prev ?? machine.current.stdout.length);
      let cancelled = false;
      // Set once the pane we are driving has registered itself; after that,
      // losing the registration means the pane went away.
      let sawPane = false;
      // Wipe the pane as the program takes it, before its first byte here, so
      // the takeover starts on a clean screen. A ./name program that turns raw
      // mid-run is left alone, as a real terminal leaves it: a wipe then came
      // after its first chunk and took what it drew and the mouse reporting it
      // had turned on, which it sends only once.
      if (driveOpts?.clearAtStart || machine.current.wantsTerminal) {
        io.clear?.();
        // A self-attached program set its terminal up (alternate screen, mouse
        // reporting, palette) in the chunk that turned raw mode on, so those
        // bytes reached the console before the pane could attach.
        const replay = driveOpts?.replayAfter == null ? "" : heldAfter(machine.current.stdout, driveOpts.replayAfter);
        if (replay) io.write(replay);
      }
      // Live sessions skip the step-back ring: stepping back mid-session
      // has no meaning.
      machine.current.setSnapshotsPaused(true);
      // The pane waits out every sleep in real time, so a paced program gets
      // four hours of refunds. Only inside the paused ring: Back never
      // crosses a sleep credited under it.
      machine.current.setRealTime(true);
      machine.current.setOutputTap((t) => io.write(t));
      // Cooked-mode input works like a canonical tty: the line buffers
      // locally with echo (so typed digits are visible) and backspace
      // editing, and reaches the program as one line ending in \n on
      // enter. Raw-mode programs (termios) get every byte untouched and
      // draw their own screens.
      let lineBuf = "";
      io.setForeground({
        pushInput: (d) => {
          const e = machine.current;
          // Keystrokes arrive one at a time, but a clipboard paste arrives
          // whole and the pane forwards it verbatim. Bound it here, where
          // both tty modes converge, so a pasted megabyte cannot land in
          // the machine's stdin queue in one gesture.
          const oversize = validateStdin(d);
          if (oversize) {
            io.write(`\r\n[${oversize}]\r\n`);
            return;
          }
          if (e.wantsTerminal) {
            e.pushStdin(d);
            return;
          }
          for (let i = 0; i < d.length; i++) {
            const ch = d[i];
            if (ch === "\r" || ch === "\n") {
              io.write("\r\n");
              e.pushStdin(`${lineBuf}\n`);
              lineBuf = "";
            } else if (ch === "\x7f" || ch === "\b") {
              if (lineBuf.length > 0) {
                lineBuf = lineBuf.slice(0, -1);
                io.write("\b \b");
              }
            } else if (ch === "\x1b") {
              // Swallow the rest of an escape sequence (arrow keys):
              // canonical reads have no use for it.
              return;
            } else if (ch >= " ") {
              lineBuf += ch;
              io.write(ch);
            }
          }
        },
        cancel: () => {
          cancelled = true;
          machine.current.pause();
        },
        // The pane calls this inside setForeground, so the size lands after
        // the ring paused above, where the machine answers it.
        resize: (cols, rows) => machine.current.setWindowSize(cols, rows),
      });
      try {
        const { activity, stepCount, isHalted, run } = machine.current;
        if (!runs(activity) && !isHalted) run();
        // The hub's activity arrives through React state, so the first
        // polls after run() can still read the one from before the run.
        // Ending the session there printed "[program stopped]" over a
        // program that was only just starting, and handed its blocked
        // read to the console. Wait for real evidence it began: a run seen
        // under way, or its steps on the counter, since one that comes to a
        // breakpoint at once is over before the first poll.
        let started = false;
        const openedAt = Date.now();
        for (;;) {
          // 32ms: two frames, slow enough not to starve the machine and fast
          // enough that a keystroke echoes.
          await new Promise<void>((r) => setTimeout(r, 32));
          // Stand down if the host surface unmounted (a route change) or
          // the pane we are driving went away (a switch between the phone,
          // tablet and laptop layouts remounts it). Without this the loop
          // spins forever on a blocked program, holding the console's stdin
          // disabled and the snapshot ring paused with no way back.
          if (!mountedRef.current) break;
          const e = machine.current;
          // The pane has answered the read the program stood at, so it goes
          // on, also when the pane went away right after. The hub looks again:
          // a pause since then holds.
          if (e.activity === "answered") e.resumeAfterInput();
          // A pane that unmounts deregisters by writing null, so "not this io"
          // has to include null. The earlier `!== null` clause let through the
          // one case this guard exists for. It stays tolerant only until the
          // pane first registers, since a drive can start a frame before that
          // lands.
          if (termIORef.current === io) sawPane = true;
          else if (sawPane || termIORef.current !== null) break;
          if (cancelled || e.isHalted || e.error) break;
          // Anything else is no run of this session: the student paused it, it
          // stopped, or an assemble, a reset or a bookmark took its place.
          if (isRun(e)) {
            started = true;
            continue;
          }
          // Nothing observed yet: give the machine a moment to commit
          // its first state before deciding the session is over.
          if (!started && e.stepCount === stepCount && Date.now() - openedAt < 4000) continue;
          break;
        }
      } finally {
        machine.current.setRealTime(false);
        machine.current.setWindowSize(0, 0);
        machine.current.setSnapshotsPaused(false);
        machine.current.setOutputTap(null);
        // Whatever ended the session, the pane gets back what a stopped
        // program may have left set: its alternate screen (left only while it
        // is still up, since leaving it moves the cursor), then a soft reset
        // (cursor shown, wrapping on, plain text), mouse reporting off, and
        // the theme's palette (OSC 104).
        io.write(`${io.altScreen?.() ? "\x1b[?1049l" : ""}\x1b[!p\x1b[?1000l\x1b[?1006l\x1b]104\x07`);
        io.setForeground(null);
        foregroundActiveRef.current = false;
        setForegroundLive(false);
      }
      const e = machine.current;
      // A save or a bookmark that took this program's place stands at a read
      // of its own, and came to it while this session still held the pane. The
      // terminal draws in a task of its own, so its exit line goes first.
      if (!cancelled && e.wantsTerminal && e.activity === "asking") setTimeout(requestTerminalRun);
      return e.isHalted ? e.exitCode : null;
    },
    [machine, requestTerminalRun],
  );

  // Attach a requested terminal-pane run: clear the pane (a previous
  // program's screen must not linger) and drive the workspace live,
  // with the pane printing the exit line when the session ends.
  useEffect(() => {
    if (termRunRequest == null || !termIO) return;
    // Check busy BEFORE consuming the nonce: dropping the request while
    // a session owns the pane silently swallowed the student's Run.
    if (foregroundActiveRef.current) return;
    setTermRunRequest(null);
    const io = termIO;
    void driveForeground(io, { clearAtStart: true, replayAfter: takeReplay() }).then((exitCode) => {
      io.sessionEnded?.(exitCode);
    });
    // foregroundLive is a dependency so that a request held back above
    // gets another chance the moment the running session stands down.
    // Without it the request was preserved and then never honoured.
  }, [termRunRequest, termIO, driveForeground, foregroundLive, takeReplay]);

  // Self-attach: a raw-mode program started from the run button (not `./name`)
  // still needs live terminal I/O. When the flag rises and no session owns the
  // pane, the pane takes the program over and prints the exit line itself when
  // the session ends.
  useEffect(() => {
    if (!wantsTerminal) return;
    if (!termIO || foregroundActiveRef.current) return;
    // One that stands, where a step, a breakpoint, a save or a bookmark left
    // it, stays there until the student runs it. At a read it does so in the
    // pane, since the key it waits for is typed there.
    if (!isRun(machine.current) && !blocked) return;
    const io = termIO;
    // The first attach takes the replay; a remount later in the run finds none.
    void driveForeground(io, { replayAfter: takeReplay() }).then((exitCode) => {
      io.sessionEnded?.(exitCode);
    });
  }, [wantsTerminal, blocked, termIO, driveForeground, takeReplay, machine]);

  return {
    terminalOwnedFrom,
    foregroundLive,
    dropTerminalWatermark,
    resetMachine,
    clearConsoleAll,
    terminalOpen: termIO !== null,
    requestTerminalRun,
    registerTermIO,
    driveForeground,
  };
}
