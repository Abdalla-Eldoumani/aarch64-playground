"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { reads, runs, type Activity, type Move } from "@/lib/emulator/activity";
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
const isRun = (activity: Activity) =>
  activity === "running" || activity === "waiting" || activity === "answered";

/** A session that no `./name` waits for: the pane says itself how it ended. */
type SessionOptions = {
  /** The student asked for the terminal: a clean screen at once. */
  clearAtStart?: boolean;
  /** A run that the session takes over and does not start, since another `run`
   *  would drop its goal (a step over). One that is `on` is found at its work
   *  or at a read. One that `begins` may be done in a moment: the pane stays as
   *  it is until the program writes, waits for a key or has run `STAYS_MS`. */
  takes?: "on" | "begins";
};
const STAYS_MS = 250;
/** How long the page may take to give a program that has the terminal more height. */
const GROWS_MS = 1000;

export type TerminalDrive = {
  /** Where in the console's stdout a terminal-owned session began, or null
   *  when no session has taken this program over (every classic run). */
  terminalOwnedFrom: number | null;
  /** For a loaded save, whose console comes back with the mark it had. */
  setTerminalOwnedFrom: (from: number | null) => void;
  /** A foreground session owns the pane right now. */
  foregroundLive: boolean;
  /** Drop the console's watermark: assemble, a program handoff, and both
   *  console-emptying actions all leave it describing bytes that are gone. */
  dropTerminalWatermark: () => void;
  /** Reset the machine, watermark included. */
  resetMachine: () => void;
  /** Clear the console, watermark included. */
  clearConsoleAll: () => void;
  /** Ask for a terminal-pane run; honoured once the pane registers its io. */
  requestTerminalRun: () => void;
  /** The pane registers its io surface here, and deregisters with null. */
  registerTermIO: (io: TerminalProgramIO | null) => void;
  /** The shared drive itself, for the `./name` path that owns its own exit. */
  driveForeground: (
    io: TerminalProgramIO,
    opts?: SessionOptions,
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

/** How much of a picture is kept: full screens of the last while. */
const PICTURE_CHARS = 256 * 1024;
/** The end of a picture that has grown too long, from a control sequence on. */
export function kept(picture: string): string {
  if (picture.length <= 2 * PICTURE_CHARS) return picture;
  const end = picture.slice(-PICTURE_CHARS);
  return end.slice(Math.max(0, end.indexOf("\x1b")));
}
/** What a program asks the terminal (where the cursor is, what it is, its modes,
 *  its colours, its settings): asked again, the answer would come to it as keys. */
const QUESTIONS = /\x1b(?:\[[?>=]?[\d;]*(?:[cn]|\$p)|\][\d;?]*\?(?:\x07|\x1b\\)|P\$q[^\x1b]*\x1b\\)/g;

/**
 * One foreground drive for every way a program takes over the terminal pane:
 * `./name`, a raw-mode program's self-attach, and a terminal-mode run press.
 * The console is plain text and would print a full-screen program's escape
 * codes as garbage, so it shows output only up to a watermark pinned at the
 * earliest sign the terminal owns the run, then one note.
 */
export function useTerminalDrive(opts: {
  machine: RefObject<TerminalDriveMachine>;
  /** Render-time hub facts the two rising edges and the self-attach key on. */
  wantsTerminal: boolean;
  activity: Activity;
  stdout: string;
  /** Tells its listener of each move of the activity, of a run before the
   *  machine hears of it. */
  onMove: (listener: ((by: Move) => void) | null) => void;
  /** The launch mode as a ref: the blocked jump must not re-subscribe. */
  launchModeRef: RefObject<LaunchMode>;
  /** The terminal pane is the visible one (a hidden pane has no keyboard). */
  terminalTabActive: boolean;
  /** The program was built with the typing, and nobody has asked for a pane. */
  isUnsaid?: boolean;
  /** Bring a pane forward, on desktop tabs and the phone switcher alike. */
  requestPane: (pane: "term" | "console") => void;
}): TerminalDrive {
  const {
    machine,
    wantsTerminal,
    activity,
    stdout,
    onMove,
    launchModeRef,
    terminalTabActive,
    isUnsaid = false,
    requestPane,
  } = opts;
  const blocked = reads(activity);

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
  // The student left the program at its read with Ctrl+C, so the terminal
  // does not take that read again.
  const leftReadRef = useRef(false);
  // Mirrored as state so the console can render "this program reads from
  // the terminal" and disable its own stdin box while a session owns it.
  const [foregroundLive, setForegroundLive] = useState(false);
  const [terminalOwnedFrom, setTerminalOwnedFrom] = useState<number | null>(null);

  // What the program has written in raw mode that went to this pane. A pane
  // that had its prompt since then gets the whole of it again, for a program
  // may draw its picture once and then wait for a key. Null when the pane has
  // shown nothing of it: another program, or a save's moment, took its place.
  const pictureRef = useRef<string | null>(null);

  const registerTermIO = useCallback((io: TerminalProgramIO | null) => {
    // Keep the ref in lockstep so a live drive sees a pane teardown
    // immediately, not one render later.
    termIORef.current = io;
    if (!io) pictureRef.current = null;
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
    if (isUnsaid) return;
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
  }, [blocked, isUnsaid, wantsTerminal, launchModeRef, requestPane]);

  // Hiding the pane blurs its textarea, so coming back to a live session needs
  // the keyboard handed over again, or the student types into nothing while the
  // console says "type in the terminal".
  useEffect(() => {
    // A step over can be done before the render that says it is on.
    if (!terminalTabActive || !foregroundLive || !foregroundActiveRef.current) return;
    termIORef.current?.focus?.();
  }, [terminalTabActive, foregroundLive]);

  // What a self-attach replays: the console after the text it held before the
  // chunk that turned raw mode on, which carries the program's terminal setup.
  // Marked on that edge only when no session already drives the program, and
  // taken by the first attach, so a pane remounted mid-session gets nothing
  // and no other run's text (a terminal build keeps the editor's as history)
  // is ever replayed. The mark is that text, not its length: a full console
  // drops as much off its head as a chunk adds, so its length stops moving.
  // A session's end marks it again: what single steps write goes there.
  const notRawStdoutRef = useRef("");
  const replayAfterRef = useRef<string | null>(null);

  // A program that switches the terminal to raw mode is a terminal
  // program: hand it the terminal pane on the false->true edge, the same
  // way blocked hands scanf programs the console.
  const lastWantsTermRef = useRef(false);
  useEffect(() => {
    if (wantsTerminal && !isUnsaid && !lastWantsTermRef.current) {
      lastWantsTermRef.current = true;
      replayAfterRef.current = foregroundActiveRef.current ? null : notRawStdoutRef.current;
      // For a raw-mode program this edge is the session start, and it paints
      // frames through the renders the tab switch and pane mount take.
      // Pinning the watermark here keeps those frames out of the console;
      // the earliest pin wins, so the attach leaves it alone.
      setTerminalOwnedFrom((prev) => prev ?? stdout.length);
      // A session had its pane asked for when it began, or asks for it itself,
      // and the student may have gone to another tab since.
      if (!foregroundActiveRef.current) queueMicrotask(() => requestPane("term"));
    } else if (!wantsTerminal) {
      lastWantsTermRef.current = false;
      notRawStdoutRef.current = stdout;
      replayAfterRef.current = null;
    }
  }, [wantsTerminal, isUnsaid, stdout, requestPane]);

  // When the program took the terminal, or the tab of one that has it or is set
  // to run there came to the front: the page gives the pane more height then.
  const takenAtRef = useRef(-Infinity);
  useEffect(() => {
    if (terminalTabActive && (wantsTerminal || launchModeRef.current === "terminal")) takenAtRef.current = Date.now();
  }, [terminalTabActive, wantsTerminal, launchModeRef]);

  const driveForeground = useCallback(
    async (io: TerminalProgramIO, driveOpts?: SessionOptions): Promise<number | null> => {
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
      const isWiped = driveOpts?.clearAtStart || machine.current.wantsTerminal;
      // A program of the terminal's that stood stopped and goes on. The page
      // may be debugging it, so it keeps its way back and the student's focus.
      const isOnward = driveOpts?.takes !== undefined && !isWiped;
      let isTaken = false;
      const take = () => {
        if (isTaken) return;
        isTaken = true;
        // A self-attached program set its terminal up (alternate screen, mouse
        // reporting, palette) in the chunk that turned raw mode on, so those
        // bytes reached the console before the pane could attach.
        const mark = replayAfterRef.current;
        replayAfterRef.current = null;
        const missed = mark == null ? "" : heldAfter(machine.current.stdout, mark);
        const picture = pictureRef.current ?? "";
        pictureRef.current = picture + missed;
        // Over the prompt that the stop left.
        if (isOnward) io.write("\r\x1b[2K");
        if (!isWiped) return;
        io.clear?.();
        const replay = picture.replace(QUESTIONS, "") + missed;
        if (replay && machine.current.wantsTerminal) io.write(replay);
      };
      if (driveOpts?.takes !== "begins") take();
      let isHeld = false;
      const hold = () => {
        if (isHeld || (isOnward && !machine.current.wantsTerminal)) return;
        isHeld = true;
        // Live sessions skip the step-back ring: stepping back mid-session
        // has no meaning.
        machine.current.setSnapshotsPaused(true);
        // The pane waits out every sleep in real time, so a paced program gets
        // four hours of refunds. Only inside the paused ring: Back never
        // crosses a sleep credited under it.
        machine.current.setRealTime(true);
      };
      hold();
      machine.current.setOutputTap((t) => {
        take();
        if (pictureRef.current != null) pictureRef.current = kept(pictureRef.current + t);
        io.write(t);
      });
      // Cooked-mode input works like a canonical tty: the line buffers
      // locally with echo (so typed digits are visible) and backspace
      // editing, and reaches the program as one line ending in \n on
      // enter. Raw-mode programs (termios) get every byte untouched and
      // draw their own screens.
      let lineBuf = "";
      let isAnswered = false;
      const isAsking = () => {
        const e = machine.current;
        return e.wantsTerminal || (e.activity === "waiting" && !isAnswered);
      };
      const give = (d: string, show: (text: string) => void) => {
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
            show("\r\n");
            e.pushStdin(`${lineBuf}\n`);
            lineBuf = "";
            isAnswered = true;
          } else if (ch === "\x7f" || ch === "\b") {
            if (lineBuf.length > 0) {
              lineBuf = lineBuf.slice(0, -1);
              show("\b \b");
            }
          } else if (ch === "\x1b") {
            // Swallow the rest of an escape sequence (arrow keys):
            // canonical reads have no use for it.
            return;
          } else if (ch >= " ") {
            lineBuf += ch;
            show(ch);
          }
        }
      };
      const focusBefore = document.activeElement;
      let height = Infinity;
      io.setForeground({
        pushInput: (d) => give(d, io.write),
        isAsking,
        cancel: () => {
          cancelled = true;
          leftReadRef.current = true;
          machine.current.pause();
        },
        // The pane calls this inside setForeground, so the size lands after
        // the ring paused above, where the machine answers it.
        resize: (cols, rows) => {
          machine.current.setWindowSize(cols, rows);
          // The lower pane has lost what the program drew below its last row.
          if (rows > height && Date.now() - takenAtRef.current < GROWS_MS) io.again?.(QUESTIONS);
          height = rows;
        },
        // All it wrote again: a program may draw its picture once, and wait.
        redraw: () => {
          io.clear?.();
          io.write((pictureRef.current ?? "").replace(QUESTIONS, ""));
        },
      });
      const focusHeld = document.activeElement;
      try {
        const { activity, stepCount, isHalted, run } = machine.current;
        // A read that a step came to belongs to no run yet: that one starts here.
        const isTheirs = driveOpts?.takes === "begins" || (driveOpts?.takes === "on" && isRun(activity));
        if (!isTheirs && !cancelled && !runs(activity) && !isHalted) run();
        // The hub's activity arrives through React state, so the first
        // polls after run() can still read the one from before the run.
        // Ending the session there printed "[program stopped]" over a
        // program that was only just starting, and handed its blocked
        // read to the console. Wait for real evidence it began: a run seen
        // under way, or its steps on the counter, since one that comes to a
        // breakpoint at once is over before the first poll.
        let started = isRun(activity);
        let isCalled = false;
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
          if (e.activity !== "waiting") isAnswered = false;
          // What was typed before the program asked goes to it a line at a time,
          // so what it leaves is still there for the shell.
          const ahead = isAsking() ? io.typedAhead?.() : "";
          if (ahead) give(ahead, () => {});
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
          if (isRun(e.activity)) {
            started = true;
            hold();
            if (reads(e.activity) || Date.now() - openedAt >= STAYS_MS) take();
            // It is answered or drawn here, whichever tab the page went on from.
            if (isOnward && !isCalled && (reads(e.activity) || e.wantsTerminal)) {
              isCalled = true;
              requestPane("term");
            }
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
        if (isTaken) io.write(`${io.altScreen?.() ? "\x1b[?1049l" : ""}\x1b[!p\x1b[?1000l\x1b[?1006l\x1b]104\x07`);
        io.setForeground(null);
        if (isTaken && pictureRef.current != null) replayAfterRef.current = machine.current.stdout;
        foregroundActiveRef.current = false;
        setForegroundLive(false);
      }
      const { isHalted, exitCode } = machine.current;
      const code = isHalted ? exitCode : null;
      const isShown = isTaken || isHalted || cancelled;
      if (isShown && driveOpts) io.sessionEnded?.(code);
      if ((!isShown || isOnward) && document.activeElement === focusHeld && focusBefore instanceof HTMLElement) {
        // The pane shows nothing of this run, so the keyboard goes back too.
        focusBefore.focus({ preventScroll: true });
      }
      return code;
    },
    [machine, requestPane],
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
    void driveForeground(termIO, { clearAtStart: true });
    // foregroundLive is a dependency so that a request held back above
    // gets another chance the moment the running session stands down.
    // Without it the request was preserved and then never honoured.
  }, [termRunRequest, termIO, driveForeground, foregroundLive]);

  // Self-attach: the pane takes a raw-mode program whenever it runs or stands
  // at a read, since the key it waits for is typed there. The hub's activity
  // says so and no button does, so a new way to go on needs no word here. A
  // program that stands anywhere else, where a step, a breakpoint, a save or a
  // bookmark left it, stays there until the student has it go on. One of the
  // terminal's own that has stopped goes on here in the same way, since the
  // console shows nothing of it; a read that a step came to is the console's.
  const takeOver = useCallback(
    (takes: SessionOptions["takes"]) => {
      const io = termIORef.current;
      if (io && (machine.current.wantsTerminal || pictureRef.current != null)) void driveForeground(io, { takes });
    },
    [machine, driveForeground],
  );
  useEffect(() => {
    onMove((by) => {
      if (by === "run") takeOver("begins");
      if (by === "replace" && pictureRef.current != null) pictureRef.current = replayAfterRef.current = null;
      // What is written now, and not here, is the console's to show.
      const isConsoles = !foregroundActiveRef.current && !machine.current.wantsTerminal;
      if (isConsoles && (by === "run" || by === "step")) setTerminalOwnedFrom(null);
    });
    return () => onMove(null);
  }, [machine, onMove, takeOver]);
  // And where no run begins: raw mode or the pane came while one was on, or a
  // step, a save or a bookmark came to a read, maybe while the session before
  // still held the pane.
  useEffect(() => {
    if (!reads(activity)) leftReadRef.current = false;
    if (isUnsaid) return;
    if (isRun(activity) || (activity === "asking" && wantsTerminal && !leftReadRef.current)) takeOver("on");
  }, [wantsTerminal, activity, isUnsaid, termIO, foregroundLive, takeOver]);

  return {
    terminalOwnedFrom,
    setTerminalOwnedFrom,
    foregroundLive,
    dropTerminalWatermark,
    resetMachine,
    clearConsoleAll,
    requestTerminalRun,
    registerTermIO,
    driveForeground,
  };
}
