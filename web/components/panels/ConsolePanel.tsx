"use client";

import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { useToast } from "@/components/ui/Toast";
import { MAX_VFS_BYTES, checkUploadSize, validateStdin } from "@/lib/playground/upload-guard";
import { stripEscapeSequences } from "@/lib/terminal/input-state";
import { useTypedBeforeHydration } from "@/lib/hooks/use-typed-before-hydration";

interface ConsolePanelProps {
  stdout: string;
  stderr: string;
  /** The machine's plain-language notes about the run, under the output. */
  notes?: string[];
  /** What the printf or scanf call the last step ran did, last in the box. */
  call?: ReactNode;
  blocked: boolean;
  /** A terminal program owns the pane's input: its reads are answered by
   *  keystrokes in the terminal, so this console's stdin box would send
   *  into a session it cannot see. Disabled, with a pointer to the tab. */
  ownedByTerminal?: boolean;
  /** Where in `stdout` a terminal session took the program over, or null.
   *  This scrollback is plain text, where a full-screen program's escape
   *  sequences print as garbage, so later output becomes one note naming the tab. */
  terminalOwnedFrom?: number | null;
  exitCode: number | null;
  vfsFiles: string[];
  /** How a file is removed, after their names. */
  filesNote?: string;
  /** Queue stdin. The second argument marks a line typed at a prompt, which
   *  the machine echoes into the transcript as a read consumes it. */
  pushStdin: (s: string, interactive?: boolean) => void;
  /** Called after a line or an end-of-input is sent, so a run parked on the
   *  read picks up again instead of waiting for another run press. */
  onInputSent?: () => void;
  /** Whether a typed line is echoed into the transcript. The checker
   *  chrome turns this off: its fast path grades the live stdout, and an
   *  echoed byte there would fail a correct program's `equals` check. */
  echoStdin?: boolean;
  /** Whether the empty state names F10 and F5. Only the playground page binds
   *  them, so the embeds point at their buttons instead. */
  keyHints?: boolean;
  /** Whether the frame has a step button, so the empty state names only the
   *  buttons a reader can find. The landing demo has none. */
  stepButton?: boolean;
  /** The program was built with the typing, so its read takes no focus. */
  isQuiet?: boolean;
  /** Signal end-of-input (wired to ctrl-d in the stdin box). */
  closeStdin: () => void;
  uploadVfsFile: (path: string, data: Uint8Array) => void;
  clearConsole: () => void;
  /** On the playground's desk the tab above names this panel, and the call
   *  stands beside the output, which is a few lines high. A wide one has the
   *  actions at the end of the tabs, a narrow one beside the input. */
  desk?: "wide" | "narrow";
}

const NO_NOTES: string[] = [];

/** What a student does to the console itself: hand the program a file, and
 *  empty the output. */
export function ConsoleActions({ uploadVfsFile, clearConsole }: Pick<ConsolePanelProps, "uploadVfsFile" | "clearConsole">) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement | null>(null);

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const sizeError = checkUploadSize(file.size, MAX_VFS_BYTES, "file");
    if (sizeError) {
      toast.error(sizeError);
      e.target.value = "";
      return;
    }
    const buf = await file.arrayBuffer();
    uploadVfsFile(file.name, new Uint8Array(buf));
    // Clear the input so the same file can be re-uploaded.
    e.target.value = "";
  };

  return (
    <div className="flex flex-none items-center gap-px">
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        onChange={handleFile}
        aria-label="upload a file for the program to read"
      />
      <button type="button" onClick={() => fileRef.current?.click()} className="tab">
        Upload file
      </button>
      <button type="button" onClick={clearConsole} className="tab">
        Clear
      </button>
    </div>
  );
}

/**
 * Console pane: what the program printed, and the row that answers what it
 * reads. Auto-scrolls to the bottom when new output arrives, but stops
 * auto-scrolling once the user has scrolled up on their own.
 */
export function ConsolePanel({
  ownedByTerminal = false,
  terminalOwnedFrom = null,
  stdout,
  stderr,
  notes = NO_NOTES,
  call,
  blocked,
  exitCode,
  vfsFiles,
  filesNote,
  pushStdin,
  onInputSent,
  echoStdin = true,
  keyHints = true,
  stepButton = true,
  isQuiet = false,
  closeStdin,
  uploadVfsFile,
  clearConsole,
  desk,
}: ConsolePanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const autoScrollRef = useRef(true);
  const callRef = useRef<HTMLDivElement | null>(null);
  const stdinRef = useRef<HTMLInputElement | null>(null);

  // The machine just stalled in scanf/read: put the caret where the answer
  // goes. Focus only on the false->true edge so the student can still click
  // away while the program stays blocked.
  const wantsFocus = blocked && !isQuiet;
  const lastBlockedRef = useRef(false);
  useEffect(() => {
    if (wantsFocus && !lastBlockedRef.current) {
      stdinRef.current?.focus();
    }
    lastBlockedRef.current = wantsFocus;
  }, [wantsFocus]);
  const [stdinValue, setStdinValue] = useState("");
  useTypedBeforeHydration(stdinRef, stdinValue, setStdinValue);
  const toast = useToast();

  // Pointer-aware, not viewport-aware: a laptop with a touchscreen still has
  // keys, and a phone with a bluetooth keyboard is still a phone. The server
  // renders the keyboard copy and the effect swaps it after mount.
  const [coarsePointer, setCoarsePointer] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(pointer: coarse)");
    const sync = () => setCoarsePointer(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  // Auto-scroll on new output unless the user has scrolled up.
  const follow = useEffectEvent(() => {
    const el = scrollRef.current;
    if (el && autoScrollRef.current) el.scrollTop = followTo(el, callRef.current);
  });
  useEffect(() => follow(), [stdout, stderr, notes]);

  // A call card coming or going moves where the output ends, with no new
  // output when scanf only stored.
  useEffect(() => {
    const call = callRef.current;
    if (!call || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => follow());
    observer.observe(call);
    return () => observer.disconnect();
  }, []);

  // While a desk's window changes its size, the split makes this box higher for
  // a moment and then lower again, which leaves the output short of its end.
  // That scroll is not the reader's: it comes just after the window's resize, or
  // with a box of another size than was last seen.
  const isDesk = desk !== undefined;
  const isResizingRef = useRef(false);
  const seenSizeRef = useRef<string | null>(null);
  useEffect(() => {
    const box = scrollRef.current;
    if (!isDesk || !box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      seenSizeRef.current = sizeOf(box);
      follow();
    });
    observer.observe(box);
    let timer = 0;
    const onResize = () => {
      isResizingRef.current = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        isResizingRef.current = false;
        follow();
      }, 200);
    };
    window.addEventListener("resize", onResize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", onResize);
      window.clearTimeout(timer);
      isResizingRef.current = false;
      seenSizeRef.current = null;
    };
  }, [isDesk]);

  // Still following at or past where following would scroll to.
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el || isResizingRef.current || sizeOf(el) !== (seenSizeRef.current ?? sizeOf(el))) return;
    autoScrollRef.current = el.scrollTop > followTo(el, callRef.current) - 4;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // A terminal session owns the program's input. The box is disabled; this
    // guard catches a submit that reaches the handler anyway.
    if (ownedByTerminal) return;
    // Validate the stdin ingress before it reaches the emulator as data.
    const error = validateStdin(stdinValue);
    if (error) {
      toast.error(error);
      // The toast can be missed; the console line is the record of a
      // rejected over-cap input.
      console.warn(`rejected over-cap stdin: ${error}`);
      return;
    }
    // Always terminate with a newline so scanf / read block releases. Typed
    // at a prompt, so the machine echoes it back into the transcript: the
    // console then reads "Enter score 1: 10", like the terminal pane and
    // like a real cooked-mode tty. The checker chrome opts out.
    pushStdin(stdinValue + "\n", echoStdin);
    onInputSent?.();
    setStdinValue("");
  };

  // Output from before a terminal session took over; the session's own
  // bytes belong to the pane. stderr is never routed there, so it renders
  // whole: this scrollback is the only surface that ever shows it. A
  // full-screen program often clears the screen before it claims the
  // terminal, so its escape sequences are dropped rather than printed raw.
  const shownStdout =
    terminalOwnedFrom == null
      ? stdout
      : stripEscapeSequences(stdout.slice(0, terminalOwnedFrom));
  const buttons = stepButton ? "step or run" : "run";
  const place = desk ? "above" : "under";
  // The read waits on this box. Its placeholder has room for a few words,
  // so the whole instruction goes under the output instead.
  const reading = blocked && !ownedByTerminal;

  // End of input, as Ctrl+D gives in a shell: a read-until-end loop sees
  // read return 0 and finishes. A phone keyboard has no Ctrl key, so under a
  // finger the same thing is a button while a read waits, and the desk has the
  // button always; in a frame with a keyboard the box keeps its width.
  const endInput = () => {
    closeStdin();
    onInputSent?.();
  };

  const inputId = useId();
  const actions = <ConsoleActions uploadVfsFile={uploadVfsFile} clearConsole={clearConsole} />;
  const pad = desk ? "px-3.5 min-[1181px]:px-[22px]" : "px-3.5";
  const state = reading ? (
    <span role="status" className="font-controls text-label text-soft">
      waiting for input
    </span>
  ) : ownedByTerminal ? (
    <span role="status" className="font-controls text-label text-soft">
      running in the terminal
    </span>
  ) : null;
  const ended = exitCode != null && <span className="font-controls text-label text-soft">exit {exitCode}</span>;

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper text-ink [container-type:inline-size]">
      {!desk && (
        <div className="flex flex-none items-center justify-between gap-2 pl-3.5 pr-1.5 pt-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2">
            <span className="text-label font-semibold text-soft">Console</span>
            {state}
            {ended}
          </div>
          {actions}
        </div>
      )}
      <div className={`flex min-h-0 flex-1 gap-7 pt-2 ${pad}`}>
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          // `relative` keeps the card's unseen words inside this box.
          className="inner-scroll relative min-w-0 flex-1 overflow-auto whitespace-pre-wrap font-mono text-code leading-[21px] focus-visible:-outline-offset-2"
        >
          {shownStdout && <span>{shownStdout}</span>}
          {terminalOwnedFrom != null && (
            <p className="font-controls text-label text-soft">this run happened in the terminal tab</p>
          )}
          {stderr && <span className="text-pencil">{stderr}</span>}
          {notes.map((note, i) => (
            <p key={i} role="note" className="mt-1 whitespace-normal font-controls text-label">
              <b className="font-semibold">note: </b>
              {note}
            </p>
          ))}
          {desk && state && <p className="mt-1">{state}</p>}
          {reading && (
            <p className="mt-1 whitespace-normal font-controls text-label">
              {coarsePointer
                ? "Your program is reading input. Type a line and tap send, or tap end input when there is nothing more to send."
                : "Your program is reading input. Type a line and press Enter, or press Ctrl+D with the box empty to end the input."}
            </p>
          )}
          {!reading && !shownStdout && !stderr && notes.length === 0 && terminalOwnedFrom == null && (
            <div className="whitespace-normal font-controls text-button text-soft">
              <p>Output prints here as your program runs.</p>
              <p>
                {coarsePointer
                  ? `Tap ${buttons} ${place} the editor, or feed stdin from the box below.`
                  : keyHints
                    ? "Step with F10, run with F5, or feed stdin from the box below."
                    : `Press ${buttons} ${place} the editor, or feed stdin from the box below.`}
              </p>
            </div>
          )}
          {desk && ended && <p>{ended}</p>}
          <div ref={callRef}>{!desk && call}</div>
        </div>
        {desk && call}
      </div>
      {/* Many files scroll in a line or two of a short window, where the output needs the room. */}
      {vfsFiles.length > 0 && (
        <div className={`max-h-[20%] flex-none overflow-y-auto pt-1 text-label text-soft ${pad}`}>
          vfs: {vfsFiles.join(", ")}
          {filesNote}
        </div>
      )}
      <form onSubmit={handleSubmit} className={`flex flex-none items-center gap-1.5 pb-3 pt-2 ${pad}`}>
        <label htmlFor={inputId} className={desk ? "flex-none text-code text-soft [@container(width<600px)]:sr-only" : "sr-only"}>
          Standard input
        </label>
        <input
          ref={stdinRef}
          id={inputId}
          type="text"
          value={stdinValue}
          onChange={(e) => setStdinValue(e.target.value)}
          onKeyDown={(e) => {
            // Ctrl-D on an empty line ends input, exactly like a shell:
            // getchar sees EOF and read-until-EOF loops can finish.
            if (e.ctrlKey && (e.key === "d" || e.key === "D") && stdinValue === "") {
              e.preventDefault();
              endInput();
            }
          }}
          placeholder={
            ownedByTerminal
              ? "this program reads from the terminal tab; type there"
              : blocked
                ? coarsePointer
                  ? "type a line"
                  : "type a line, or Ctrl+D to end"
                : "type here, then Send"
          }
          disabled={ownedByTerminal}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          className="field field-code field-low min-w-0 max-w-[420px] flex-1 text-button"
        />
        <button type="submit" aria-label="send" disabled={ownedByTerminal} className="btn btn-paper">
          Send
        </button>
        {(desk || (reading && coarsePointer)) && (
          <button
            type="button"
            aria-label={coarsePointer ? "end input" : "end input (Ctrl+D)"}
            onClick={endInput}
            disabled={ownedByTerminal}
            className="btn btn-paper whitespace-nowrap"
          >
            End input
          </button>
        )}
        {desk === "narrow" && <div className="ml-auto">{actions}</div>}
      </form>
    </div>
  );
}

const sizeOf = (box: HTMLElement) => `${box.clientWidth}x${box.clientHeight}`;

/**
 * Where following the output scrolls the box to: its end, or the top of a
 * call card taller than the box, so the card is read from its title.
 */
function followTo(box: HTMLElement, call: HTMLElement | null): number {
  const end = box.scrollHeight - box.clientHeight;
  if (!call || call.offsetHeight <= box.clientHeight) return end;
  return Math.min(end, box.scrollTop + call.getBoundingClientRect().top - box.getBoundingClientRect().top);
}
