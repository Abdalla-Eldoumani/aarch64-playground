import type { RefObject } from "react";
import { withoutComment } from "@/lib/asm/without-comment";
import { runs } from "@/lib/emulator/activity";
import type { Presses } from "@/lib/emulator/newest-press";
import type { GdbLabels } from "@/lib/emulator/use-breakpoints";
import { semicolonWarning, type EmulatorState } from "@/lib/emulator/use-emulator";
import type { Built } from "@/lib/terminal/build";
import type { DispatchContext, GdbBuild, TerminalProgramIO } from "@/lib/terminal/dispatch";
import {
  combinedLineFor,
  combineSources,
  placeLines,
  resolveLine,
  sameWorkspace,
  type ProgramFiles,
  type SourceFile,
  type Workspace,
} from "@/lib/playground/file-map";
import { validateStdin } from "@/lib/playground/upload-guard";
import type { WrittenFiles } from "@/lib/playground/use-working-set";
import type { AssembleResultPayload } from "@/lib/worker/protocol";

/**
 * `gdb b`'s breakpoints by gdb's numbers, which are never given twice: each
 * one's label and the instruction it was last set on. They hang on the hub's
 * gdbLabels, so every per-command context shares them, and they stay out of
 * the hub the landing page loads. The -g note's build rides along, for the
 * same reasons and because the editor's assemble clears it here.
 */
class GdbBreakpoints implements GdbLabels, GdbBuild {
  next = 1;
  byNumber = new Map<number, { label: string; addr: number | null }>();
  unset: [number, string][] = [];
  plain: string | null = null;
  noted = false;
  machine: RefObject<EmulatorState>;

  constructor(machine: RefObject<EmulatorState>) {
    this.machine = machine;
  }

  // Each label is looked up in the program as it reads now; one it no longer
  // has stays unarmed until it comes back, and the next gdb command says so.
  // The editor's program has no gcc line, so no -g to miss.
  async assembled() {
    const hub = this.machine.current;
    this.plain = null;
    // A newer assemble has a list of its own, so none is named twice.
    const unset = (this.unset = [] as [number, string][]);
    for (const [n, b] of this.byNumber) {
      b.addr = await hub.resolveLabel(b.label);
      if (b.addr == null) unset.push([n, b.label]);
      else await hub.setBreakpointAddress(b.addr);
    }
  }

  cleared(addr?: number) {
    for (const [n, b] of this.byNumber) if (addr == null || b.addr === addr) this.byNumber.delete(n);
  }
}

export type TerminalContextDeps = {
  /** The hub as a ref, never the render's object: the hub is new after every
   *  snapshot, so a closure over it freezes mid-command state: the wait loop
   *  below would poll an isRunning that can never change and report the pre-run
   *  stdout and exit code. */
  machine: RefObject<EmulatorState>;
  /** The student's presses on the page (newest-press.ts). */
  presses: Presses;
  /** The editor's live workspace: main plus any extra files. */
  workspace: () => Workspace;
  /** Has the page count the machine's lines in these files of the editor. */
  pinLayout: (main: string, extras: SourceFile[]) => void;
  /** Put the home directory back after a tool assemble wipes the machine. */
  applySeeds: () => void;
  /** The home directory's files as they are kept beside the machine. */
  workingFiles: () => Record<string, Uint8Array>;
  /** The playground's working-set write paths, so a terminal redirect or an
   *  `rm` lands in the same persisted map an upload does. */
  stageVfsFile: (path: string, body: string | Uint8Array) => void;
  copyVfsFile: (from: string, to: string, data: Uint8Array, isMoved?: boolean) => void;
  removeVfsFile: (path: string, isMoved?: boolean) => Promise<boolean>;
  /** The files programs wrote, and the rule for them. */
  writtenRef: RefObject<WrittenFiles | null>;
  /** The shared foreground drive, for an interactive `./name` run. */
  driveForeground: (io: TerminalProgramIO) => Promise<number | null>;
  /** `gcc -o name` writes this registry and `./name` reads it; it outlives
   *  every per-snapshot context rebuild. */
  built: Map<string, Built>;
};

/** An assembler's error, after its line when it has one. */
const listed = (error: string | null | undefined, line: number | null | undefined) =>
  error ? [line ? `line ${line}: ${error}` : error] : [];

/** A file's lines without their comments, which m4 leaves out as well. */
const codeOf = (text: string): string =>
  text
    .replace(/\r/g, "")
    .replace(/("(?:\\.|[^"\\\n])*")|\/\*[^]*?\*\/|\/\/.*/g, (found, text) => text ?? found.replace(/.+/g, ""))
    .replace(/.+/g, (line) => withoutComment(line))
    .trimEnd();
/** The first word of each line, which m4 leaves where it is. Its own lines are
 *  blank, as in what it writes. */
const shapeOf = (code: string): string =>
  code.replace(/^[ \t]*(?:(?:un)?define\(.*|([\w.$]*).*)$/gm, "$1").trimEnd();
/** Every blank but a line break and those of a text. */
const BLANKS = /("(?:\\.|[^"\\\n])*")|[^\S\n]+/g;
const isSame = (a: string, b: string) => a.replace(BLANKS, "$1") === b.replace(BLANKS, "$1");

/**
 * A program of the terminal's with the ways between its lines and the editor's.
 * It has a file of the editor's when their code is the same, or is what m4
 * makes of that file, line for line. So a number or a register that differs
 * makes it another file, and of two that are alike neither is taken. One file
 * that the editor does not hold still takes a breakpoint by its number.
 */
async function besideEditor(
  program: Workspace,
  editor: Workspace,
  m4Expand: EmulatorState["m4Expand"],
): Promise<ProgramFiles> {
  const files = (all: Workspace) => [all.main, ...all.extras.map((file) => file.body)];
  const own = files(program).map(codeOf);
  const bodies = files(editor);
  const there = bodies.map(codeOf);
  const only = (found: boolean[]) =>
    found.indexOf(true) === found.lastIndexOf(true) ? found.indexOf(true) : -1;
  const places = await Promise.all(
    own.map(async (code) => {
      const held = there.map((other) => isSame(other, code));
      if (held.includes(true)) return only(held);
      return only(
        await Promise.all(
          there.map(
            async (other, i) =>
              shapeOf(other) === shapeOf(code) && isSame(codeOf((await m4Expand(bodies[i]))?.text ?? ""), code),
          ),
        ),
      );
    }),
  );
  const between = (from: Workspace, places: number[], to: Workspace) => (line: number) => {
    const at = resolveLine(line, from.main, from.extras);
    const place = places[at.file + 1];
    return place < 0 ? null : combinedLineFor(place - 1, at.line, to.main, to.extras);
  };
  const isOneUnheld = own.length === 1 && places[0] < 0;
  return {
    ...program,
    toEditor: between(program, places, editor),
    toProgram: isOneUnheld ? (line) => line : between(editor, there.map((_, i) => places.indexOf(i)), program),
  };
}

/** What the machine said of a source it did not load. */
const tried = ({ success, error, error_line }: AssembleResultPayload, workspace: Workspace) => ({
  success,
  errors: listed(error && placeLines(error, workspace), error_line),
});

/**
 * The terminal's view of the machine. Every read goes through the deps' refs,
 * so the context holds no program state, can be rebuilt on demand, and never resets
 * the terminal pane under an open session.
 */
export function createTerminalContext(deps: TerminalContextDeps): DispatchContext {
  const { machine, presses, applySeeds, driveForeground } = deps;
  // Whether the page has put another program in the machine since this command
  // began: each one gets a context of its own.
  let isTaken = machine.current.watchMachine();
  let isPressed = presses.watchAll();
  // Made on the first gdb b, delete, list, gcc, n or s; until then the hub has none.
  const gdbBreakpoints = () => {
    const ref = machine.current.gdbLabels;
    const set = ref.current instanceof GdbBreakpoints ? ref.current : new GdbBreakpoints(machine);
    ref.current = set;
    return set;
  };
  // An assemble of the page's and a reset empty the machine's folder, before the
  // hub says so. While no program is in it, or another than the one this command
  // found, the files are the kept ones: a student's must not read as empty. Nor
  // as they were at a loaded save.
  const whyNot = (path: string, isMoved = false) => deps.writtenRef.current?.whyNot(path, isMoved) ?? null;
  const kept = () =>
    machine.current.programLoaded && !isTaken() && !deps.writtenRef.current?.isOlder() ? {} : deps.workingFiles();
  const read = async (path: string) => {
    const bytes = await machine.current.readVfsFile(path);
    // An empty file is there, and one that is not reads as empty.
    return bytes.length === 0 && !machine.current.vfsFiles.includes(path) ? undefined : bytes;
  };
  // The hub is a render behind the machine, and further behind on a slow
  // computer, so what a run printed is in the first hub made after its end.
  const runToHalt = async () => {
    const run = machine.current.run();
    if (!run) return;
    const startedAt = Date.now();
    let end: { hub: EmulatorState; at: number } | null = null;
    void run.then(() => {
      end = { hub: machine.current, at: Date.now() };
    });
    const behind = () =>
      !end || machine.current.isRunning || (machine.current === end.hub && Date.now() - end.at < 1_000);
    do {
      await new Promise<void>((r) => setTimeout(r, 16));
    } while (behind() && Date.now() - startedAt < 10_000);
  };
  // The editor may hold other code than at the page's last assemble. What it
  // has of the program is looked up before the machine is taken.
  const assembler = async (text: string, program: Workspace = { main: text, extras: [] }) => {
    const editor = deps.workspace();
    const files = sameWorkspace(program, editor)
      ? program
      : await besideEditor(program, editor, (body) => machine.current.m4Expand(body));
    return (args: string[]) => {
      // The terminal's line is the newest press from here.
      presses.clear();
      deps.pinLayout(editor.main, editor.extras);
      return machine.current.assembleForTool(text, args, files);
    };
  };
  /** The dot of the editor's that stopped the run, by its line there. */
  const dotAtStop = () => {
    const { activity, error, breakpoints, pc, resolveBreakpointAddr } = machine.current;
    if (activity !== "stopped" || error) return undefined;
    const line = [...breakpoints].find((dot) => resolveBreakpointAddr(dot) === pc);
    return line ? placeLines(`on line ${line}`, deps.workspace()) : undefined;
  };
  const runText = async (
    text: string,
    args: string[],
    stdin?: string,
    io?: TerminalProgramIO,
    workspace?: Workspace,
  ) => {
    const assemble = await assembler(text, workspace);
    // The tool assemble deliberately leaves the editor's console
    // scrollback alone, so the hub's stdout/stderr still hold whatever the
    // student was reading. Report this program's output as the DELTA over
    // that, or the terminal would replay the editor's session back at them.
    const priorOut = machine.current.stdout;
    const priorErr = machine.current.stderr;
    const since = (now: string, before: string) =>
      now.startsWith(before) ? now.slice(before.length) : now;
    // The tool assemble keeps the editor's error markers clean and returns
    // the verdict directly, but wipes the home directory, so the working set
    // goes back whatever the outcome, unless another assemble or a reset came
    // between (a failure with nothing to say): the machine is that one's then.
    // The emulator adds argv[0] itself, so passing args[0] too would double the
    // program name.
    const verdict = await assemble(args.slice(1));
    if (verdict.success || verdict.error) applySeeds();
    if (!verdict.success) {
      // The verdict is the only carrier of the assemble error here;
      // dropping it left the student with a bare "[no exit]" line.
      const e = machine.current;
      const detail = verdict.error
        ? verdict.errorLine != null
          ? `line ${verdict.errorLine}: ${verdict.error}`
          : verdict.error
        : "";
      return {
        stdout: since(e.stdout, priorOut),
        stderr: [since(e.stderr, priorErr), detail].filter(Boolean).join("\n"),
        exitCode: null,
      };
    }
    // Any `< file` stdin goes on top of the reseeded working set. A
    // redirect IS the whole input, so close stdin behind it: that is
    // what lets a read-until-EOF loop finish, exactly like
    // `./prog < file` on the course shell.
    if (stdin !== undefined) {
      // `./prog < bigfile` is one command that can hand the machine the
      // whole 4 MiB VFS cap in a single push; the redirect gets the same
      // bound as every other stdin ingress.
      const oversize = validateStdin(stdin);
      if (oversize) {
        return { stdout: "", stderr: oversize, exitCode: null };
      }
      machine.current.pushStdin(stdin);
      machine.current.closeStdin();
    }
    if (io) {
      // The hub is a render behind the machine: one that still shows the end of
      // the program before would end this one as it starts.
      for (let i = 0; machine.current.isHalted && i < 60; i++) await new Promise((r) => setTimeout(r, 16));
      // Interactive run: output streams into the pane as it is produced,
      // keystrokes reach stdin while the program lives, and there is no
      // wall-clock cap: the machine's own step/output walls bound a runaway,
      // and the player owns the exit.
      const exitCode = await driveForeground(io);
      return {
        // Already streamed through the tap; nothing left to print.
        stdout: "",
        stderr: since(machine.current.stderr, priorErr),
        exitCode,
        dot: dotAtStop(),
      };
    }
    await runToHalt();
    const e = machine.current;
    return {
      stdout: since(e.stdout, priorOut),
      stderr: since(e.stderr, priorErr),
      // null means "never exited" (blocked or timed out); the terminal
      // says so instead of inventing an exit 0.
      exitCode: e.exitCode,
      dot: dotAtStop(),
    };
  };
  return {
    vfs: new Map<string, string>(),
    listVfs: () => [...new Set([...machine.current.vfsFiles, ...Object.keys(kept())])].sort(),
    readVfs: async (path: string) => {
      const files = kept();
      return Object.hasOwn(files, path) ? files[path] : read(path);
    },
    whyNot: (path, isMoved) => (Object.hasOwn(kept(), path) ? null : whyNot(path, isMoved)),
    copyVfs: async (from, to, isMoved) => {
      const files = kept();
      const isTheirs = Object.hasOwn(files, from);
      const bytes = isTheirs ? files[from] : await read(from);
      if (!bytes) return "no such file in vfs";
      // Asked with the bytes at hand: a save may have been loaded meanwhile.
      const why = isTheirs ? null : whyNot(from, isMoved);
      if (why) return why;
      deps.copyVfsFile(from, to, bytes, isMoved);
      deps.built.delete(to);
      if (isMoved) await deps.removeVfsFile(from, true);
      if ((await machine.current.readVfsFile(to)).length === bytes.length) return null;
      return `${to} is in your folder now, but not there for this run: a program has room for 32 files, 4 MiB together`;
    },
    writeVfs: (path: string, body: string | Uint8Array) => {
      deps.stageVfsFile(path, body);
      // Here and not at the next command: the file list is a render behind.
      deps.built.delete(path);
    },
    deleteVfs: async (path: string, isMoved = false) => {
      const isKept = Object.hasOwn(kept(), path);
      return (await deps.removeVfsFile(path, isMoved)) || isKept;
    },
    // The editor's program: the same run shape as a compiled executable,
    // over the live workspace (main plus any extra files, exactly what
    // the assemble button builds).
    runProgram: async (args: string[], stdin?: string, io?: TerminalProgramIO) => {
      const ws = deps.workspace();
      return runText(combineSources(ws.main, ws.extras), args, stdin, io, ws);
    },
    step: async () => {
      machine.current.step();
      const e = machine.current;
      return { halted: e.isHalted, line: e.currentLine };
    },
    runUntilBreak: async () => {
      await runToHalt();
      return { halted: machine.current.isHalted, hit_breakpoint: false };
    },
    runUntil: (target, lines) => machine.current.runUntil(target, lines),
    gdbBuild: () => gdbBreakpoints(),
    frameStack: async () => {
      const e = machine.current;
      // The frames view's drawing, loaded only when bt or info frame asks.
      const { decodeFrameLayout, decodeFrames, drawFrames, rangesToRead } = await import(
        "@/lib/emulator/stack-frames"
      );
      const snapshot = e.programLoaded && e.frames ? decodeFrames(e.frames) : null;
      if (!snapshot) return null;
      const memory = await Promise.all(
        rangesToRead(snapshot).map(async ([addr, len]) => ({ addr, bytes: await e.readMemory(addr, len) })),
      );
      const stack = drawFrames({
        snapshot,
        layout: e.frameLayout && decodeFrameLayout(e.frameLayout),
        sp: Number(BigInt(e.sp)),
        fp: Number(BigInt(e.registers[29] ?? "0")),
        pc: e.pc,
        memory,
        written: [],
        regions: e.memoryRegions,
        lineLabel: e.lineLabel,
      });
      return { snapshot, stack, memory };
    },
    lineLabel: (addr: number) => machine.current.lineLabel(addr),
    setBreakpoint: async (addr: number, label: string) => {
      const set = gdbBreakpoints();
      const n = set.next++;
      set.byNumber.set(n, { label, addr });
      await machine.current.setBreakpointAddress(addr);
      return n;
    },
    deleteBreakpoints: async (n?: number) => {
      const { byNumber } = gdbBreakpoints();
      const gone = [...byNumber].filter(([k]) => n == null || k === n);
      if (n != null && gone.length === 0) return false;
      for (const [k] of gone) byNumber.delete(k);
      // An instruction another gdb b still names keeps its stop (the hub
      // keeps a gutter dot's).
      const kept = new Set([...byNumber.values()].map((b) => b.addr));
      for (const [, b] of gone) {
        if (b.addr != null && !kept.has(b.addr)) await machine.current.clearBreakpointAddress(b.addr);
      }
      return true;
    },
    breakpoints: () => [...gdbBreakpoints().byNumber].map(([n, b]): [number, string] => [n, b.label]),
    unsetBreakpoints: () => {
      const set = gdbBreakpoints();
      const unset = set.unset;
      set.unset = [];
      return unset;
    },
    resolveLabel: async (name: string) => machine.current.resolveLabel(name),
    m4Expand: async (text: string) => machine.current.m4Expand(text),
    compileSource: async (text: string, workspace: Workspace) => {
      const { semicolons, needs = [], offers = [], ...result } = await machine.current.tryBuild(text, true);
      const warning = semicolons && (await semicolonWarning(semicolons, text, workspace));
      return { ...tried(result, workspace), note: warning?.note, needs, offers };
    },
    assembleSource: async (text: string, workspace: Workspace = { main: text, extras: [] }) => {
      const assemble = await assembler(text, workspace);
      const { activity, isAssembling } = machine.current;
      if (!isTaken() && !isPressed() && !isAssembling && !runs(activity) && activity !== "waiting") {
        const assembling = assemble([]);
        // This assemble puts another program there itself.
        [isTaken, isPressed] = [machine.current.watchMachine(), presses.watchAll()];
        const { success, error, errorLine } = await assembling;
        if (!isTaken()) {
          // The gcc assemble wiped the home directory with the rest of the
          // machine; reseed it either way so `ls` right after a build (or
          // a failed one) still shows the student's files.
          applySeeds();
          return { success, errors: listed(error, errorLine) };
        }
      }
      // The page runs a program, or had a press while this command worked, and
      // keeps the machine: the verdict comes from beside it.
      return { ...tried(await machine.current.tryBuild(text, false), workspace), busy: true };
    },
    runSource: runText,
    built: deps.built,
    readRegister: (name: string) => {
      const e = machine.current;
      const lower = name.toLowerCase();
      if (lower === "sp") return BigInt(e.sp);
      if (lower === "pc") return BigInt(e.pc);
      const m = lower.match(/^([xw])(\d+)$/);
      if (!m) return null;
      const idx = Number(m[2]);
      if (idx < 0 || idx > 30) return null;
      const raw = e.registers[idx];
      if (!raw) return null;
      // A `wN` name reads the low 32 bits, not the full 64-bit x register.
      const val = BigInt(raw);
      return m[1] === "w" ? val & 0xffff_ffffn : val;
    },
    readRegisters: () => {
      const e = machine.current;
      const out: Record<string, bigint> = {};
      e.registers.forEach((v, i) => {
        out[`x${i}`] = BigInt(v);
      });
      out.sp = BigInt(e.sp);
      out.pc = BigInt(e.pc);
      return out;
    },
    // From the machine itself: the panels' cache answers zeros until a read lands.
    readMemory: (addr: number, len: number) => machine.current.readMemory(addr, len),
    pcAddress: () => machine.current.pc,
    exitCode: () => machine.current.exitCode,
    reset: async () => machine.current.reset(),
    pause: () => machine.current.pause(),
  };
}
