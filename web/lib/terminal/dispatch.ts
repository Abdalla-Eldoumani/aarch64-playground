import { formatWord32, formatWord64 } from "@/lib/emulator/format-hex";
import { parseAddress } from "@/lib/emulator/parse-address";
import type { DrawnStack, FramesSnapshot, StackBytes } from "@/lib/emulator/stack-frames";
import { parseArgsDetailed } from "@/lib/playground/args";
import { combineSources, type Workspace } from "@/lib/playground/file-map";
import { asWorkspace, bare, build, refuseName, textOf, type Built } from "@/lib/terminal/build";

/**
 * Result of running a single command line. `lines` is the printable
 * payload (terminal will write each line followed by `\r\n`); `status` lets
 * callers style the prompt. `control` lets a command ask the terminal pane to
 * clear the screen.
 */
export interface DispatchResult {
  status: "ok" | "err";
  lines: string[];
  control?: "clear";
  exitCode?: number;
  /** The lines are a command-and-description table, which a terminal too
   *  narrow for a row reflows with fitTable. */
  table?: boolean;
}

/**
 * A help table for a terminal `cols` wide. A row that fits is left alone; a
 * row too wide puts its command on one line and its description, wrapped at
 * spaces, on the lines under it. On a phone the rows had wrapped mid-word.
 */
export function fitTable(lines: string[], cols: number): string[] {
  const out: string[] = [];
  for (const line of lines) {
    const row = /^(\s*)(\S.*?)\s{2,}(\S.*)$/.exec(line);
    if (line.length <= cols || !row) {
      out.push(line);
      continue;
    }
    const [, indent, command, description] = row;
    out.push(indent + command);
    const pad = `${indent}    `;
    let current = pad;
    for (const word of description.split(" ")) {
      if (current !== pad && current.length + 1 + word.length > cols) {
        out.push(current);
        current = pad;
      }
      current += current === pad ? word : ` ${word}`;
    }
    out.push(current);
  }
  return out;
}

export interface ParsedCommandLine {
  cmd: string;
  args: string[];
  stdinFrom?: string;
  stdoutTo?: string;
  joint?: string;
}

/**
 * Tokenize a shell-style command line into command + args + optional
 * `<file` and `>file` redirections. Re-uses the shared tokenizer for
 * quoting so the terminal honors the same rules as the args input above
 * the editor. Like a real shell, only a BARE `<` or `>` redirects: a
 * quoted `">"` or escaped `\>` stays a literal argument.
 *
 * With `files`, a bare word with a `*` becomes the names it fits, a bare `#`
 * ends the line, and a `&&`, `|` or `;` that would join two commands is
 * `joint`. A program's own arguments are left as typed.
 */
export function parseCommandLine(line: string, files?: string[]): ParsedCommandLine {
  const trimmed = line.trim();
  if (!trimmed) return { cmd: "", args: [] };
  const tokens = parseArgsDetailed(trimmed);
  let stdinFrom: string | undefined;
  let stdoutTo: string | undefined;
  let joint: string | undefined;
  const remaining: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    // `> out.txt`, or `>out.txt` in one word.
    const [, sign, close] = t.quoted ? [] : (/^([<>])([^<>&|-].*)?$/.exec(t.text) ?? []);
    const target = close ? t : tokens[i + 1];
    if (sign && target) {
      const name = close ?? target.text;
      if (files && !target.quoted) joint ??= /;$/.exec(name)?.[0];
      if (sign === "<") stdinFrom = name;
      else stdoutTo = name;
      if (!close) i += 1;
      continue;
    }
    if (files && !t.quoted) {
      if (t.text.startsWith("#")) break;
      joint ??= /^(?:&&?|\|\|?)$|;$/.exec(t.text)?.[0];
      const fitting = t.text.includes("*") ? files.filter((name) => fits(name, bare(t.text))).sort() : [];
      if (fitting.length > 0) {
        // Behind a ./ a name that starts with a dash is no option.
        remaining.push(...fitting.map((name) => `./${name}`));
        continue;
      }
    }
    remaining.push(t.text);
  }
  const [cmd = "", ...args] = remaining;
  return { cmd, args, stdinFrom, stdoutTo, joint };
}

/** Whether a command is a program of the student's, and none of the terminal's. */
export const isProgram = (cmd: string) => cmd === "program" || cmd.startsWith("./");

/** Whether a file's name fits a pattern, folder by folder: a `*` reaches into
 *  none, so `rm *.s` leaves what is in one. */
function fits(name: string, pattern: string): boolean {
  const [parts, asked] = [name.split("/"), pattern.split("/")];
  return parts.length === asked.length && parts.every((part, i) => fitsWord(part, asked[i]));
}

/** The same without a `/`. The `*` stands for any text, but as in a shell a
 *  name that starts with a dot has to be asked for with one. */
function fitsWord(name: string, pattern: string): boolean {
  if (name.startsWith(".") && !pattern.startsWith(".")) return false;
  const [first, ...rest] = pattern.split("*");
  const last = rest.pop() ?? "";
  let at = first.length;
  for (const part of rest) {
    const found = name.indexOf(part, at);
    if (found === -1) return false;
    at = found + part.length;
  }
  return name.startsWith(first) && name.endsWith(last) && name.length - last.length >= at;
}

/** A running foreground program's input surface: the pane forwards raw
 *  keystrokes here, Ctrl+C cancels, and the pane's size in columns and rows
 *  arrives as the program takes the pane over and on every resize. */
export interface TerminalForegroundProgram {
  pushInput(data: string): void;
  /** Whether it stands at a read, or takes keys as they come (raw mode). */
  isAsking(): boolean;
  cancel(): void;
  resize(cols: number, rows: number): void;
  /** The pane has its first size only now, and what the program drew before
   *  was cut to one that no student saw. */
  redraw?(): void;
}

/** The terminal pane's I/O surface for interactive program runs: output
 *  streams into xterm as it is produced, and the pane routes keystrokes
 *  to whichever program is registered as foreground. */
export interface TerminalProgramIO {
  write(text: string): void;
  setForeground(fg: TerminalForegroundProgram | null): void;
  /** Wipe the pane (scrollback included) the moment a program takes it
   *  over, so the program starts on a clean screen instead of layering
   *  onto whatever the shell ran before. */
  clear?(): void;
  /** Write all that stands in the pane again, the shell's lines too, without
   *  what `questions` matches. */
  again?(questions: RegExp): void;
  /** Called only by self-attached sessions (a raw-mode program started
   *  from the run button): the pane prints the exit line and a fresh
   *  prompt. `./name` runs skip it; dispatch prints those lines. */
  sessionEnded?(exitCode: number | null): void;
  /** Put the keyboard back on the pane (returning to the terminal tab
   *  mid-session; hiding the pane blurs its textarea). */
  focus?(): void;
  /** The next line typed before the program asked for one, with its Enter. The
   *  pane has shown it; "" when there is none. */
  typedAhead?(): string;
  /** Whether a program left the pane on its alternate screen, which the
   *  session's end leaves only then: leaving it moves the cursor. */
  altScreen?(): boolean;
}

interface ProgramRun {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  /** Where the editor's breakpoint is that stopped it, such as "on line 4". */
  dot?: string;
}

/**
 * Hooks the terminal needs from the surrounding playground: VFS, the
 * emulator backend, register reads, and a label resolver. Tests pass in
 * stubbed implementations; production builds it in createTerminalContext.
 */
export interface DispatchContext {
  /** Lower-level VFS handle (rare; helpers below are usually enough). */
  vfs: Map<string, string>;
  listVfs(): string[];
  /** A file's bytes, or its text. Async because production reads round-trip
   *  through the worker; tests can return a resolved Promise. */
  readVfs(path: string): Promise<string | Uint8Array | undefined> | string | Uint8Array | undefined;
  writeVfs(path: string, body: string | Uint8Array): void;
  /** With `isMoved` only the file this page knows, and not one that another
   *  tab has written under the name since. */
  deleteVfs(path: string, isMoved?: boolean): Promise<boolean> | boolean;
  /** `cp`, and `mv` when `isMoved`, byte for byte. Resolves to why not, or null. */
  copyVfs(from: string, to: string, isMoved: boolean): Promise<string | null>;
  /** Why nothing made of the machine's file may go into the folder, or null;
   *  with `isMoved`, why the folder's own may not be taken away. */
  whyNot(path: string, isMoved?: boolean): string | null;
  /** Run the currently-loaded program with argv and optional stdin.
   *  With `io`, the run is interactive: output streams to the pane and
   *  keystrokes reach stdin while the program lives. */
  runProgram(
    args: string[],
    stdin?: string,
    io?: TerminalProgramIO,
  ): Promise<ProgramRun>;
  step(): Promise<{ halted: boolean; line: number | null }>;
  runUntilBreak(): Promise<{ halted: boolean; hit_breakpoint: boolean }>;
  /** `ni` (over the call on this line), `finish` (out of this function), and
   *  `lines` of `n` ("next"), `s` ("step"), `ni` or `si` ("instruction"), at
   *  run speed: why it stopped, or null after one instruction of `ni`. */
  runUntil(target: "over" | "out" | "next" | "step" | "instruction", lines?: number): Promise<string | null>;
  /** What the -g note reads, kept for the pane's life; absent where no pane
   *  keeps one, which then never notes. */
  gdbBuild?(): GdbBuild;
  /** The call stack as the frames view draws it, with the stack bytes it
   *  read; null with no program loaded. */
  frameStack(): Promise<FrameStack | null>;
  /** "line 12", or "ui.s line 12" in a program of several files. */
  lineLabel(addr: number): string | null;
  /** `gdb b label`: arms `addr` now, and the label again after the editor's
   *  next assemble; resolves to the breakpoint's number. */
  setBreakpoint(addr: number, label: string): Promise<number>;
  /** `gdb delete [n]`: false when n names no breakpoint. */
  deleteBreakpoints(n?: number): Promise<boolean>;
  /** `gdb b`'s breakpoints as [number, label], lowest number first. */
  breakpoints(): [number, string][];
  /** The ones the editor's last assemble could not set again because their
   *  label is gone, as [number, label]; each is handed over once. */
  unsetBreakpoints(): [number, string][];
  /** Look up a label's runtime address. Returns null when unresolved. */
  resolveLabel(label: string): Promise<number | null> | number | null;
  /** Standalone m4 pass over source text; null when the emulator build
   *  predates the export (the command explains instead of crashing). */
  m4Expand(
    source: string,
  ): Promise<{ success: boolean; text?: string; error?: string; error_line?: number } | null>;
  /** What `gcc -c` makes of source text, with the machine left as it is: the
   *  assembler's verdict, the warning for the texts after a `;`, each name the
   *  linker has to find with the line that asks for it, and the global names it
   *  has for other files. `workspace` is the files `source` joins. */
  compileSource(source: string, workspace: Workspace): Promise<{
    success: boolean;
    errors: string[];
    note?: string;
    needs: [string, number][];
    offers: string[];
  }>;
  /** Assemble source text into the machine (gcc's link). Resolves with
   *  the assembler's verdict; errors carry the student-facing message, after
   *  its `line N: ` when it has one. `busy` when the page runs a program, which
   *  then keeps the machine. */
  assembleSource(
    source: string,
    workspace?: Workspace,
  ): Promise<{ success: boolean; errors: string[]; busy?: boolean }>;
  /** Run previously-compiled source (a `gcc` output) with argv and stdin. */
  runSource(
    source: string,
    args: string[],
    stdin?: string,
    io?: TerminalProgramIO,
    workspace?: Workspace,
  ): Promise<ProgramRun>;
  /** The programs and object files gcc and as made, by name, for the pane's
   *  life. They are no files of the VFS, so nothing saves or shares them. */
  built: Map<string, Built>;
  /** Read a single register by name (`x0`..`x30`, `sp`, `pc`). */
  readRegister(name: string): bigint | null;
  /** Read every register the gdb `info registers` block should print. */
  readRegisters(): Record<string, bigint>;
  readMemory(addr: number, len: number): Promise<Uint8Array>;
  pcAddress(): number;
  /** The code the program exited with; null while it can still run (a
   *  fault stops it without one) and with nothing loaded. */
  exitCode(): number | null;
  reset(): Promise<void>;
  /** Stops the run a gdb command began, for Ctrl+C. */
  pause?(): void;
  /** Present when the pane can host interactive programs; dispatch hands
   *  it to runProgram/runSource for `./name` runs without a `>` capture. */
  terminalIO?: TerminalProgramIO;
  /** Whether Ctrl+C has ended this command. */
  isStopped?(): boolean;
}

/** What the terminal keeps for the -g note: on the course server, n and s
 *  step a source line only in a program built with gcc -g. */
export interface GdbBuild {
  /** The last gcc line, spelled with -g, when it left -g out; null after a
   *  build with -g or the editor's assemble, which has no build line. */
  plain: string | null;
  /** Whether the note has been said, once a session. */
  noted: boolean;
}

/** What `bt` and `info frame` read. */
export interface FrameStack {
  snapshot: FramesSnapshot;
  stack: DrawnStack;
  memory: StackBytes[];
}

const HELP_LINES = [
  "available commands:",
  "  m4 prog.asm > prog.s              expand m4 macros, exactly like the course toolchain",
  "  gcc prog.s -o prog                assemble a .s file into an executable",
  "  gcc -c prog.s                     assemble it into an object file, prog.o",
  "  gcc a.s b.o -o prog               link .s and .o files into one executable",
  "  ./prog [args]                     run an executable built with gcc",
  "  ./program [args]                  run the program in the editor",
  "  ./program < file                  read stdin from a file",
  "  ./program > file                  save stdout to a file",
  "  cat <file>...                     print one or more files",
  "  ls                                list files",
  "  ls -l                             list files with their sizes in bytes",
  "  cp <src> <dst>                    copy a file",
  "  rm <file>...                      remove one or more files",
  "  mv <old> <new>                    rename a file",
  "  upload                            add a file from your computer",
  "  clear                             clear the terminal",
  "  reset                             reset the machine (your files stay)",
  "  gdb help                          list the gdb-lite commands",
];

const GDB_HELP_LINES = [
  "gdb-lite commands:",
  "  gdb n [N]                         step one line, or N; a call on the line runs whole",
  "  gdb s [N]                         step one line, or N; a call to your own code stops inside it",
  "  gdb si [N]                        step one instruction, or N",
  "  gdb ni [N]                        step over, or N times: run the call on this line in one go",
  "  gdb finish                        step out: run until this function returns to its caller",
  "  gdb c                             continue until the program ends or hits a breakpoint",
  "  gdb b <label>                     set a breakpoint at a label and print its number",
  "  gdb delete [N...]                 delete breakpoints N..., or every breakpoint",
  "  gdb info breakpoints              list the breakpoints gdb b set",
  "  gdb p $xN                         print register N's value in hex",
  "  gdb info registers                print every register",
  "  gdb x/Ni $pc                      show N instruction words in hex from the current PC",
  "  gdb x/Ngx $sp                     show N 8-byte words in hex from $sp, $fp or an address",
  "  gdb bt                            the call stack: this function, then each caller",
  "  gdb info frame                    this function's frame: its bytes, saved fp and lr, locals",
];

// gdb's "No stack." The machine drops the last frame only when the outermost
// function returns; an exit() deeper down, or a `_start` that exits through
// svc, leaves frames behind, so an exit code means finished too.
const NO_FRAMES = "gdb: no frames: the program has finished";

/** The options that the commands on files know. */
const OPTIONS: Record<string, RegExp | null> = { ls: /^-[1Aahl]+$/, rm: /^-f+$/, cat: null, cp: null, mv: null, m4: null };

/** How many words gdb-lite's commands take, where it is a fixed number. */
const GDB_TAKES: Record<string, number> = { finish: 0, c: 0, bt: 0, b: 1, p: 1, x: 1, info: 1 };

// gdb's steps that take a count, by the hub's names.
const STEPS = new Map<string, Parameters<DispatchContext["runUntil"]>[0]>([
  ["n", "next"], ["s", "step"], ["si", "instruction"], ["ni", "over"],
]);

// The commands that run or step the program.
const RESUMES = new Set(["n", "s", "si", "ni", "finish", "c"]);

// More recorded frames than this fold into one line, with main still shown last.
const BT_SHOWN = 20;

// The count is untrusted free text; an absurd one freezes the worker
// building megabytes of hex lines.
const MAX_EXAMINE_COUNT = 1024;

// As in stack-frames.ts, whose import would load what draws the frames with the terminal.
const plural = (count: number, word: string) => `${count.toLocaleString("en-US")} ${word}${count === 1 ? "" : "s"}`;

export async function dispatchCommand(
  line: string,
  ctx: DispatchContext,
): Promise<DispatchResult> {
  const parsed = parseCommandLine(line);
  if (!parsed.cmd) return { status: "ok", lines: [] };

  const { cmd } = parsed;
  // ./out.txt is out.txt, the name a program's ./out.txt is kept under, unless a file saved earlier is ./out.txt.
  const files = ctx.listVfs();
  const named = (path: string) => (files.includes(path) ? path : bare(path));
  // A file that an upload or a program wrote under a built one's name took its place.
  for (const name of files) ctx.built.delete(name);
  const unreadable = (name: string) =>
    `${name}: ${ctx.built.has(name) ? "is machine code, not text" : "no such file in vfs"}`;
  // The words as a shell hands them over: ./-o is a file, and -o is not. A
  // program gets its arguments as typed.
  const { args: words, joint } = isProgram(cmd) ? parsed : parseCommandLine(line, [...files, ...ctx.built.keys()]);
  const args = isProgram(cmd) ? words : words.map(named);
  const stdinFrom = parsed.stdinFrom && named(parsed.stdinFrom);
  const stdoutTo = parsed.stdoutTo && named(parsed.stdoutTo);

  // Whatever a command here does not do with the rest of its line, it says.
  const refused = (why: string): DispatchResult => ({ status: "err", lines: [`${cmd}: ${why}`] });
  if (joint) return refused(`one command goes on a line here, without \`${joint}\`: type what comes after it on the next line`);
  if (stdoutTo && /^(ls|cat|cp|mv|rm|gdb|help|clear|reset|upload)$/.test(cmd)) {
    return refused(`> keeps what a program or m4 prints, and nothing else here. ${stdoutTo} is not written`);
  }
  if (/^(clear|reset|upload)$/.test(cmd) && args.length > 0) return refused(`does not take '${args[0]}'`);
  const names = words.filter((word) => !word.startsWith("-")).map(named);
  if (Object.hasOwn(OPTIONS, cmd)) {
    const option = words.find((word) => word.startsWith("-") && !OPTIONS[cmd]?.test(word));
    if (option) return refused(`there is no option ${option} here`);
  }

  if (cmd === "clear") return { status: "ok", lines: [], control: "clear" };
  if (cmd === "help") return { status: "ok", lines: HELP_LINES, table: true };
  if (cmd === "ls") {
    const long = words.some((word) => /^-\w*l/.test(word));
    const all = [...files, ...ctx.built.keys()].sort();
    // A folder is there for the files in it, and `.` is the one they are all in.
    const isOf = (asked: string) => (n: string) =>
      n === asked || /^\.?$/.test(asked) || n.startsWith(`${asked.replace(/\/+$/, "")}/`);
    const lines = names.filter((asked) => !all.some(isOf(asked))).map((asked) => `ls: ${asked}: no such file in vfs`);
    const status = lines.length > 0 ? "err" : "ok";
    const listed = names.length > 0 ? all.filter((n) => names.some((asked) => isOf(asked)(n))) : all;
    if (!long) return { status, lines: [...lines, ...listed] };
    const enc = new TextEncoder();
    for (const n of listed) {
      const made = ctx.built.get(n);
      if (made) {
        lines.push(`${(made.object ? "object" : "executable").padStart(12)}  ${n}`);
        continue;
      }
      const body = (await ctx.readVfs(n)) ?? "";
      // Byte count, not string.length: a multi-byte UTF-8 file would
      // otherwise report its UTF-16 code-unit count.
      lines.push(`${String((typeof body === "string" ? enc.encode(body) : body).length).padStart(6)} bytes  ${n}`);
    }
    return { status, lines };
  }
  if (cmd === "cat") {
    if (names.length === 0) return refused("missing operand");
    const lines: string[] = [];
    // One after the other, with no line end between them that is not in a file.
    let text = "";
    let status: DispatchResult["status"] = "ok";
    for (const target of names) {
      const body = await ctx.readVfs(target);
      if (body !== undefined) {
        text += textOf(body);
        continue;
      }
      if (text) lines.push(...text.replace(/\n$/, "").split("\n"));
      text = "";
      lines.push(`cat: ${unreadable(target)}`);
      status = "err";
    }
    if (text || status === "ok") lines.push(...text.split("\n"));
    return { status, lines };
  }
  if (cmd === "cp") {
    const [src, dst] = names;
    if (!src || !dst) return { status: "err", lines: ["cp: usage: cp <src> <dst>"] };
    if (names.length > 2) return refused("one file at a time here: cp <src> <dst>");
    const made = ctx.built.get(src);
    if (made) return keepBuilt("cp", dst, made, ctx);
    const why = await ctx.copyVfs(src, dst, false);
    return why ? { status: "err", lines: [`cp: ${src}: ${why}`] } : { status: "ok", lines: [] };
  }
  if (cmd === "rm") {
    const isForced = words.length > names.length;
    if (names.length === 0 && !isForced) return refused("missing operand");
    const lines: string[] = [];
    for (const target of names) {
      if (ctx.built.delete(target) || (await ctx.deleteVfs(target)) || isForced) continue;
      lines.push(`rm: ${target}: no such file in vfs`);
    }
    return { status: lines.length > 0 ? "err" : "ok", lines };
  }
  if (cmd === "mv") {
    const [src, dst] = names;
    if (!src || !dst) return { status: "err", lines: ["mv: usage: mv <old> <new>"] };
    if (names.length > 2) return refused("one file at a time here: mv <old> <new>");
    if (src === dst) {
      // Real mv refuses a self-move; copy-then-delete would delete the file.
      return { status: "err", lines: [`mv: '${src}' and '${dst}' are the same file`] };
    }
    const made = ctx.built.get(src);
    if (made) {
      const moved = await keepBuilt("mv", dst, made, ctx);
      if (moved.status === "ok") ctx.built.delete(src);
      return moved;
    }
    const why = await ctx.copyVfs(src, dst, true);
    return why ? { status: "err", lines: [`mv: ${src}: ${why}`] } : { status: "ok", lines: [] };
  }
  if (cmd === "reset") {
    await ctx.reset();
    return { status: "ok", lines: ["reset complete"] };
  }
  if (cmd === "upload") {
    return { status: "ok", lines: ["upload: launching host file picker..."], control: undefined };
  }
  if (cmd === "m4") {
    const target = names[0];
    if (!target) return { status: "err", lines: ["m4: usage: m4 <file> [> out.s]"] };
    if (names.length > 1) return refused("one file at a time here: m4 <file> [> out.s]");
    const body = await ctx.readVfs(target);
    if (body === undefined) return { status: "err", lines: [`m4: ${unreadable(target)}`] };
    const why = stdoutTo && ctx.whyNot(target);
    if (why) return { status: "err", lines: [`m4: ${target}: ${why}`] };
    const result = await ctx.m4Expand(textOf(body));
    if (result === null) {
      return {
        status: "err",
        lines: ["m4: this emulator build predates the standalone m4 pass; rebuild the WASM to enable it"],
      };
    }
    if (!result.success) {
      const where = result.error_line != null ? `${target}:${result.error_line}: ` : "";
      return { status: "err", lines: [`m4: ${where}${result.error ?? "expansion failed"}`] };
    }
    const text = result.text ?? "";
    if (stdoutTo) {
      ctx.writeVfs(stdoutTo, text);
      return { status: "ok", lines: [] };
    }
    return { status: "ok", lines: text.split("\n") };
  }

  if (cmd === "gcc" || cmd === "as") {
    return build(cmd, words, named, ctx);
  }

  if (isProgram(cmd)) {
    const name = bare(cmd);
    // A compiled artifact always wins: otherwise `gcc x.s -o program` is
    // silently shadowed by the editor buffer.
    const compiled = ctx.built.get(name);
    if (compiled?.object) {
      return {
        status: "err",
        lines: [`./${name}: is an object file, not a program. Link it first: gcc ${name} -o <name>`],
      };
    }
    const isEditorProgram = name === "program" && compiled === undefined;
    if (!isEditorProgram && compiled === undefined) {
      return {
        status: "err",
        lines: [`./${name}: no such executable. Build one first: gcc <file.s> -o ${name}`],
      };
    }
    let stdin: string | undefined;
    const lines: string[] = [];
    if (stdinFrom) {
      const body = await ctx.readVfs(stdinFrom);
      if (body === undefined) return { status: "err", lines: [`./${name}: ${unreadable(stdinFrom)}`] };
      const why = stdoutTo && ctx.whyNot(stdinFrom);
      if (why) return { status: "err", lines: [`./${name}: ${stdinFrom}: ${why}`] };
      try {
        stdin = typeof body === "string" ? body : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(body);
      } catch {
        stdin = textOf(body);
        lines.push(`note: ${stdinFrom} is not text, and < hands over only text here: the program read other bytes in some places. Let it open the file by name`);
      }
    }
    // The editor's program has no gcc line, so no -g to miss.
    const note = ctx.gdbBuild?.();
    if (note) note.plain = compiled?.plain ?? null;
    const argv = [`./${name}`, ...args];
    // A `> file` capture stays a batch run; everything else streams
    // through the pane when it offers interactive I/O.
    const io = stdoutTo ? undefined : ctx.terminalIO;
    const ws = compiled && asWorkspace(compiled.files);
    const result = ws
      ? await ctx.runSource(combineSources(ws.main, ws.extras), argv, stdin, io, ws)
      : await ctx.runProgram(argv, stdin, io);
    if (stdoutTo) ctx.writeVfs(stdoutTo, result.stdout);
    // What stands for bytes that are not text.
    if (stdoutTo && result.stdout.includes("\ufffd")) {
      lines.push(`note: the program printed bytes that are not text, and > keeps only text here: ${stdoutTo} has others in their place. Let the program write the file itself`);
    }
    // Strip a single trailing newline before splitting: a normal
    // `printf("...\n")` otherwise renders a spurious blank line.
    if (!stdoutTo && result.stdout) {
      lines.push(...result.stdout.replace(/\n$/, "").split("\n"));
    }
    if (result.stderr) lines.push(...result.stderr.split("\n").map((l) => `stderr: ${l}`));
    if (result.dot) lines.push(`stopped at the editor's breakpoint ${result.dot}. go on with gdb c, or remove it`);
    if (result.exitCode != null) lines.push(`[exit ${result.exitCode}]`);
    else lines.push("[no exit: the program did not finish]");
    return {
      status: result.exitCode === 0 ? "ok" : "err",
      lines,
      exitCode: result.exitCode ?? undefined,
    };
  }

  if (cmd === "gdb") {
    // gdb says "Error in re-setting breakpoint N" as the program restarts;
    // here the first gdb command after the editor's assemble says it.
    const unset = ctx
      .unsetBreakpoints()
      .map(([n, label]) => `gdb: error in re-setting breakpoint ${n}: unknown label '${label}'`);
    const result = await runGdb(args, ctx);
    return unset.length === 0 ? result : { ...result, lines: [...unset, ...result.lines] };
  }

  return { status: "err", lines: [`${cmd}: command not found. Type 'help' for the list.`] };
}

/** cp and mv of what gcc or as made. */
async function keepBuilt(cmd: string, dst: string, made: Built, ctx: DispatchContext): Promise<DispatchResult> {
  const refusal = await refuseName(dst, ctx);
  if (refusal) return { status: "err", lines: [`${cmd}: ${refusal}`] };
  ctx.built.set(dst, made);
  return { status: "ok", lines: [] };
}

async function runGdb(args: string[], ctx: DispatchContext): Promise<DispatchResult> {
  const sub = args[0];
  if (!sub || sub === "help") return { status: "ok", lines: GDB_HELP_LINES, table: true };
  // `x/4gx` is x.
  const taken = 1 + (GDB_TAKES[sub.replace(/\/.*/, "")] ?? args.length);
  if (args.length > taken) {
    return { status: "err", lines: [`gdb: ${args.slice(0, taken).join(" ")} does not take '${args[taken]}' here`] };
  }
  // gdb's "The program is not being run.": after the exit these would do
  // nothing and say nothing.
  if (RESUMES.has(sub) && ctx.exitCode() != null) return { status: "err", lines: ["gdb: the program has finished"] };
  const target = STEPS.get(sub);
  const isLine = sub === "n" || sub === "s";
  if (target && (isLine || args.length > 1)) {
    // gdb's repeat count, in digits: 0 or less stays put and says where.
    const count = args.slice(1).join(" ") || "1";
    if (!/^-?\d+$/.test(count)) {
      return { status: "err", lines: [`gdb: ${sub} takes a number of ${isLine ? "lines" : "instructions"}, such as ${sub} 3, not '${count}'`] };
    }
    const lines = isLine ? debugNote(ctx) : [];
    if (Number(count) < 1) {
      // By address where no line holds the pc, as the stop words name it.
      const pc = ctx.pcAddress();
      return { status: "ok", lines: [...lines, `at ${ctx.lineLabel(pc) ?? `0x${pc.toString(16)}`}`] };
    }
    const said = await ctx.runUntil(target, Number(count));
    // A card marks its code with backticks, which the pane would show as they are.
    return { status: "ok", lines: said ? [...lines, said.replaceAll("`", "")] : lines };
  }
  if (sub === "si") {
    await ctx.step();
    return { status: "ok", lines: [] };
  }
  if (sub === "ni" || sub === "finish") {
    const said = await ctx.runUntil(sub === "ni" ? "over" : "out");
    // A card marks its code with backticks, which the pane would show as they are.
    return { status: "ok", lines: said ? [said.replaceAll("`", "")] : [] };
  }
  if (sub === "c") {
    await ctx.runUntilBreak();
    return { status: "ok", lines: [] };
  }
  if (sub === "b") {
    const label = args[1];
    if (!label) return { status: "err", lines: ["gdb: b needs a label"] };
    const addr = await ctx.resolveLabel(label);
    if (addr == null) return { status: "err", lines: [`gdb: unknown label '${label}'`] };
    const n = await ctx.setBreakpoint(addr, label);
    return { status: "ok", lines: [`breakpoint ${n} at ${formatWord64(addr)} (${label})`] };
  }
  if (sub === "delete") {
    if (args.length === 1) {
      await ctx.deleteBreakpoints();
      return { status: "ok", lines: [] };
    }
    // Plain decimal numbers, left to right: a 0 or a missing number says so
    // and goes on; any other token says so and stops there, deleting nothing
    // after it.
    const lines: string[] = [];
    for (const n of args.slice(1)) {
      if (n !== "0" && !/^[1-9]\d*$/.test(n)) {
        lines.push(`gdb: bad breakpoint number '${n}'`);
        break;
      }
      if (n === "0") lines.push("gdb: bad breakpoint number '0'");
      else if (!(await ctx.deleteBreakpoints(Number(n)))) lines.push(`gdb: no breakpoint number ${n}`);
    }
    return { status: lines.length > 0 ? "err" : "ok", lines };
  }
  if (sub === "info" && args[1] === "breakpoints") {
    const set = ctx.breakpoints();
    if (set.length === 0) return { status: "ok", lines: ["no breakpoints"] };
    const lines = ["Num  Address             What"];
    for (const [n, label] of set) {
      // A label the program in the machine no longer has waits, as gdb's pending ones do.
      const addr = await ctx.resolveLabel(label);
      lines.push(`${String(n).padEnd(5)}${addr == null ? "pending".padEnd(18) : formatWord64(addr)}  ${label}`);
    }
    return { status: "ok", lines };
  }
  if (sub === "p") {
    const operand = args[1];
    if (!operand?.startsWith("$")) return { status: "err", lines: ["gdb: p needs $reg, e.g. p $x0"] };
    const name = operand.slice(1).toLowerCase();
    const v = ctx.readRegister(name);
    if (v == null) return { status: "err", lines: [`gdb: unknown register ${operand}`] };
    return { status: "ok", lines: [`$${name} = ${formatWord64(v)}`] };
  }
  if (sub === "info" && args[1] === "frame") {
    const view = await ctx.frameStack();
    if (!view) return { status: "err", lines: ["gdb: info frame needs an assembled program"] };
    if (view.snapshot.frames.length === 0 || ctx.exitCode() != null) return { status: "err", lines: [NO_FRAMES] };
    return { status: "ok", lines: frameLines(view) };
  }
  if (sub === "info" && args[1] === "registers") {
    const regs = ctx.readRegisters();
    const lines = Object.entries(regs).map(
      ([name, v]) => `${name.padEnd(4)} ${formatWord64(v)}`,
    );
    return { status: "ok", lines };
  }
  if (sub === "x" || sub.startsWith("x/")) {
    return runGdbExamine(args, ctx);
  }
  if (sub === "bt") {
    const view = await ctx.frameStack();
    if (!view) return { status: "err", lines: ["gdb: bt needs an assembled program"] };
    if (view.snapshot.frames.length === 0 || ctx.exitCode() != null) return { status: "err", lines: [NO_FRAMES] };
    return { status: "ok", lines: backtrace(view, ctx) };
  }
  return { status: "err", lines: [`gdb: unknown subcommand '${sub}'`] };
}

/** Once a session, at the first n or s after a gcc line that left out -g:
 *  what the course server's gdb needs to step by line. */
function debugNote(ctx: DispatchContext): string[] {
  const build = ctx.gdbBuild?.();
  if (!build?.plain || build.noted) return [];
  build.noted = true;
  return [
    `note: on the course server, n and s need a build with -g: ${build.plain}`,
    "note: without -g, n and s run to the end of the function",
  ];
}

/**
 * Innermost first, as gdb prints it: #0 the function the pc is in and its
 * line, then each caller at the line of its call. Frames deeper than the
 * record share one line first; past BT_SHOWN recorded frames, the rest fold
 * into one line with main last.
 */
function backtrace({ snapshot, stack }: FrameStack, ctx: DispatchContext): string[] {
  const rows = snapshot.frames;
  const entries = stack.frames.map((frame, k) => {
    const deeper = rows[k + 1];
    // A caller's line is the call it made; main's is unknown when the calls
    // just above it are folded out of the snapshot.
    const line =
      k === rows.length - 1
        ? snapshot.uncounted > 0
          ? null
          : ctx.lineLabel(ctx.pcAddress())
        : deeper.index === rows[k].index + 1
          ? ctx.lineLabel(deeper.callPc)
          : null;
    return { n: stack.depth - 1 - rows[k].index, text: `${frame.name}${line ? ` at ${line}` : ""}` };
  });
  const lines: string[] = [];
  if (snapshot.uncounted > 0) {
    lines.push(`(#0 to #${snapshot.uncounted - 1}: ${plural(snapshot.uncounted, "deeper frame")}, not recorded)`);
  }
  // #0 to #uncounted - 1 are all on the first line.
  const shown = snapshot.uncounted + BT_SHOWN;
  for (const { n, text } of entries.reverse()) {
    if (n < shown || n === stack.depth - 1) {
      if (n === stack.depth - 1 && stack.depth > shown + 1) {
        lines.push(`... ${plural(stack.depth - shown - 1, "more call")} ...`);
      }
      lines.push(`#${n}  ${text}`);
    }
  }
  return lines;
}

/** The innermost frame's bounds and every box in it, high addresses first. */
function frameLines({ snapshot, stack, memory }: FrameStack): string[] {
  const row = snapshot.frames[snapshot.frames.length - 1];
  const frame = stack.frames[stack.frames.length - 1];
  const word = (addr: number): bigint | null => {
    const span = memory.find((m) => addr >= m.addr && addr + 8 <= m.addr + m.bytes.length);
    if (!span) return null;
    const view = new DataView(span.bytes.buffer, span.bytes.byteOffset + addr - span.addr, 8);
    return view.getBigUint64(0, true);
  };
  const lines = [
    `${frame.name}: ${frame.bytes} bytes, ${formatWord64(row.lo)} up to ${formatWord64(row.spEntry)}` +
      (frame.from ? `, ${frame.from}` : ""),
  ];
  if (frame.state) lines.push(`  ${frame.state}`);
  for (const box of frame.boxes) {
    const value = box.kind === "saved" ? word(box.addr) : null;
    const detail = value != null && !box.detail.startsWith("0x") ? `${formatWord64(value)}, ${box.detail}` : box.detail;
    lines.push(`  ${box.offset.padEnd(10)}${box.title.padEnd(20)}${detail}`);
  }
  return lines;
}

async function runGdbExamine(args: string[], ctx: DispatchContext): Promise<DispatchResult> {
  const fmt = args[0];
  const target = args[1];
  const giant = fmt.match(/^x\/(\d+)gx$/);
  if (giant) return examineWords(Number(giant[1]), target, ctx);
  // Accepts `x/Ni $pc` (N words at PC). An unrecognized format falls back to 4.
  if (!target || !target.startsWith("$")) {
    return { status: "err", lines: ["gdb: x needs an address, e.g. x/8i $pc"] };
  }
  const m = fmt.match(/^x\/(\d+)i$/);
  const count = m ? Number(m[1]) : 4;
  if (!Number.isFinite(count) || count > MAX_EXAMINE_COUNT) {
    return {
      status: "err",
      lines: [`gdb: x/Ni shows at most ${MAX_EXAMINE_COUNT} instructions at a time`],
    };
  }
  const name = target.slice(1).toLowerCase();
  const base = name === "pc" ? ctx.pcAddress() : Number(ctx.readRegister(name) ?? 0n);
  const bytes = await ctx.readMemory(base, count * 4);
  const lines: string[] = [];
  for (let i = 0; i < count; i++) {
    const off = i * 4;
    const word =
      (bytes[off] ?? 0) |
      ((bytes[off + 1] ?? 0) << 8) |
      ((bytes[off + 2] ?? 0) << 16) |
      ((bytes[off + 3] ?? 0) << 24);
    const hex = formatWord32(word);
    lines.push(`${formatWord64(base + off)}  ${hex}`);
  }
  return { status: "ok", lines };
}

/** `x/Ngx`: N 8-byte words in hex, two a line, from $sp, $fp, any register
 *  or an address. */
async function examineWords(
  count: number,
  target: string | undefined,
  ctx: DispatchContext,
): Promise<DispatchResult> {
  if (count > MAX_EXAMINE_COUNT) {
    return { status: "err", lines: [`gdb: x/Ngx shows at most ${MAX_EXAMINE_COUNT} words at a time`] };
  }
  const name = target?.startsWith("$") ? target.slice(1).toLowerCase() : null;
  const register = name === "fp" ? "x29" : name === "lr" ? "x30" : name;
  const at =
    register === null
      ? parseAddress(target ?? "")
      : register === "pc"
        ? ctx.pcAddress()
        : ctx.readRegister(register);
  if (at == null) {
    return { status: "err", lines: ["gdb: x/Ngx needs $sp, $fp, a register or an address, e.g. x/4gx $sp"] };
  }
  const base = Number(at);
  const bytes = await ctx.readMemory(base, count * 8);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (i: number) => formatWord64(i * 8 + 8 <= bytes.length ? view.getBigUint64(i * 8, true) : 0n);
  const lines: string[] = [];
  for (let i = 0; i < count; i += 2) {
    lines.push(`${formatWord64(base + i * 8)}:  ${word(i)}${i + 1 < count ? `  ${word(i + 1)}` : ""}`);
  }
  return { status: "ok", lines };
}
