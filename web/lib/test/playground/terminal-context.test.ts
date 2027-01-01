// The terminal's `./program`, `gcc`, and gdb-lite drive the same emulator as
// the editor, so these cases pin the rules for sharing it: argv[0], the home
// directory, output, stdin, and waiting for a run to stop.
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it, vi } from "vitest";
import { makeHub } from "@/components/test/playground/helpers/emulator-hub";
import { Presses } from "@/lib/emulator/newest-press";
import type { EmulatorState } from "@/lib/emulator/use-emulator";
import { combinedLineFor, combineSources, type Workspace } from "@/lib/playground/file-map";
import {
  createTerminalContext,
  type TerminalContextDeps,
} from "@/lib/playground/terminal-context";
import { MAX_STDIN_BYTES } from "@/lib/playground/upload-guard";
import type { WrittenFiles } from "@/lib/playground/use-working-set";
import { dispatchCommand } from "@/lib/terminal/dispatch";

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(
  path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
) as typeof import("@/lib/wasm-node/aarch64_emulator");

const SOURCE = "        mov x0, 1\n        ret\n";

function setup(
  hubOverrides: Partial<EmulatorState> = {},
  depOverrides: Partial<TerminalContextDeps> = {},
) {
  const hub = makeHub(hubOverrides);
  const deps: TerminalContextDeps = {
    // A new object at every look, as the hub is after every render.
    machine: {
      get current() {
        return { ...hub };
      },
    },
    presses: new Presses(),
    workspace: () => ({ main: SOURCE, extras: [] }),
    pinLayout: vi.fn(),
    applySeeds: vi.fn(),
    workingFiles: () => ({}),
    stageVfsFile: vi.fn(),
    copyVfsFile: vi.fn(),
    removeVfsFile: vi.fn(async () => true),
    writtenRef: { current: null },
    driveForeground: vi.fn(async () => 0),
    built: new Map(),
    ...depOverrides,
  };
  return { hub, deps, ctx: createTerminalContext(deps) };
}

/** Give the hub a run that starts, then stops one macrotask later with the
 *  output a real program would have produced. The wait loop sleeps before it
 *  reads, so the stop always lands inside the first poll. */
function haltsWith(
  hub: EmulatorState,
  after: { stdout?: string; stderr?: string; exitCode?: number | null },
): void {
  hub.run = vi.fn(async () => {
    hub.isRunning = true;
    setTimeout(() => {
      hub.isRunning = false;
      hub.isHalted = true;
      if (after.stdout !== undefined) hub.stdout = after.stdout;
      if (after.stderr !== undefined) hub.stderr = after.stderr;
      if (after.exitCode !== undefined) hub.exitCode = after.exitCode;
    }, 0);
    return null;
  });
}

/** A machine on a slow computer: the run is over before the page has drawn
 *  that it began, and what it left is drawn later still. */
function drawnLate(after: Partial<EmulatorState>): { current: EmulatorState } {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const machine = { current: makeHub() };
  machine.current.run = vi.fn(async () => {
    await wait(40);
    void wait(40).then(() => {
      machine.current = { ...machine.current, ...after };
    });
    return null;
  });
  return machine;
}

function failedAssemble(error: string | null, errorLine: number | null) {
  return vi.fn(async () => ({ success: false, error, errorLine }));
}

describe("running a program", () => {
  it("assembles the live workspace and hands the emulator argv[1..] only", async () => {
    const { hub, deps, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    await ctx.runProgram(["./program", "5", "7"]);
    // The emulator owns argv[0]; passing the whole array doubled the name.
    expect(hub.assembleForTool).toHaveBeenCalledWith(SOURCE, ["5", "7"], {
      main: SOURCE,
      extras: [],
    });
    expect(deps.applySeeds).toHaveBeenCalledTimes(1);
    expect(hub.run).toHaveBeenCalledTimes(1);
  });

  it("joins the extra files and hands their layout over, so notes can name a file", async () => {
    const workspace = { main: SOURCE, extras: [{ name: "util.s", body: "        ret\n" }] };
    const { hub, ctx } = setup({}, { workspace: () => workspace });
    haltsWith(hub, { exitCode: 0 });
    await ctx.runProgram(["./program"]);
    expect(hub.assembleForTool).toHaveBeenCalledWith(
      combineSources(SOURCE, workspace.extras),
      [],
      workspace,
    );
  });

  it("reports only this program's output, as the delta over the editor's scrollback", async () => {
    const { hub, ctx } = setup({ stdout: "editor session\n", stderr: "old warning\n" });
    haltsWith(hub, {
      stdout: "editor session\nsum = 12\n",
      stderr: "old warning\nnew warning\n",
      exitCode: 0,
    });
    const result = await ctx.runProgram(["./program"]);
    expect(result.stdout).toBe("sum = 12\n");
    expect(result.stderr).toBe("new warning\n");
    expect(result.exitCode).toBe(0);
  });

  it("reports the whole buffer when the scrollback no longer prefixes it", async () => {
    // A clear (or a trim of the 256 KB console cap) mid-run means the new
    // buffer is not an extension of the old one; the delta cannot be a slice.
    const { hub, ctx } = setup({ stdout: "before\n" });
    haltsWith(hub, { stdout: "fresh output\n", exitCode: 0 });
    expect((await ctx.runProgram(["./program"])).stdout).toBe("fresh output\n");
  });

  it("says a program never exited rather than inventing an exit 0", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: null });
    expect((await ctx.runProgram(["./program"])).exitCode).toBeNull();
  });

  it("names the editor's breakpoint that stopped it, and no other stop", async () => {
    const editor = { main: SOURCE, extras: [{ name: "util.s", body: "util:   nop\n        ret\n" }] };
    const dot = combinedLineFor(0, 2, editor.main, editor.extras);
    const stopped = async (hubOverrides: Partial<EmulatorState>) => {
      const { hub, ctx } = setup(
        { breakpoints: new Set([1, dot]), resolveBreakpointAddr: (line) => (line === dot ? 0x400010 : 0x400000), pc: 0x400010 },
        { workspace: () => editor },
      );
      hub.run = vi.fn(async () => void Object.assign(hub, { activity: "stopped", ...hubOverrides }) as never);
      return (await dispatchCommand("./program", ctx)).lines;
    };
    const NO_EXIT = "[no exit: the program did not finish]";
    expect(await stopped({})).toEqual([
      "stopped at the editor's breakpoint on util.s line 2. go on with gdb c, or remove it",
      NO_EXIT,
    ]);
    // One of `gdb b`'s, a fault on the dot's line, a pause there.
    for (const other of [{ pc: 0x400020 }, { error: "Bus error" }, { activity: "paused" }] as const) {
      const lines = await stopped(other);
      expect(lines.at(-1)).toBe(NO_EXIT);
      expect(lines.join()).not.toContain("breakpoint");
    }
  });

  it("waits for the run to stop before reading the result", async () => {
    const { hub, ctx } = setup();
    // Three polls' worth of running: the pre-run isRunning=false must not be
    // read as "already finished".
    hub.run = vi.fn(async () => {
      hub.isRunning = true;
      setTimeout(() => {
        hub.isRunning = false;
        hub.stdout = "done\n";
        hub.exitCode = 0;
      }, 60);
      return null;
    });
    const result = await ctx.runProgram(["./program"]);
    expect(result.stdout).toBe("done\n");
    expect(result.exitCode).toBe(0);
  });

  it("waits for output that a slow page draws after the run is over", async () => {
    const { ctx } = setup({}, { machine: drawnLate({ stdout: "late\n", exitCode: 0 }) });
    const result = await ctx.runProgram(["./program"]);
    expect(result.stdout).toBe("late\n");
    expect(result.exitCode).toBe(0);
  });

  it("starts in the pane once the page shows the new program, not the end of the one before", async () => {
    const machine = { current: makeHub({ isHalted: true }) };
    const driveForeground = vi.fn(async () => (machine.current.isHalted ? null : 0));
    const { ctx } = setup({}, { machine, driveForeground });
    setTimeout(() => (machine.current = makeHub()), 40);
    const io = { write: vi.fn(), setForeground: vi.fn() };
    expect((await ctx.runSource(SOURCE, ["./x"], undefined, io)).exitCode).toBe(0);
  });

  it("runs the text it is given, not the editor's buffer, through runSource", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    await ctx.runSource("        mov x0, 9\n", ["./other"]);
    expect(hub.assembleForTool).toHaveBeenCalledWith(
      "        mov x0, 9\n",
      [],
      expect.objectContaining({ main: "        mov x0, 9\n", extras: [] }),
    );
  });
});

describe("a failed tool assemble", () => {
  it("carries the verdict's error out with its line, and never runs", async () => {
    const { hub, deps, ctx } = setup();
    hub.assembleForTool = failedAssemble("unknown mnemonic `mvo`", 3);
    const result = await ctx.runProgram(["./program"]);
    expect(result.stderr).toBe("line 3: unknown mnemonic `mvo`");
    expect(result.exitCode).toBeNull();
    expect(hub.run).not.toHaveBeenCalled();
    // The assemble wiped the machine, home directory included: it goes back
    // whatever the outcome, or `ls` right after a failed build is empty.
    expect(deps.applySeeds).toHaveBeenCalledTimes(1);
  });

  it("drops the line prefix when the verdict has no line", async () => {
    const { hub, ctx } = setup();
    hub.assembleForTool = failedAssemble("no main symbol", null);
    expect((await ctx.runProgram(["./program"])).stderr).toBe("no main symbol");
  });

  it("keeps the machine's own stderr delta when the verdict carries no message", async () => {
    const { hub, ctx } = setup({ stderr: "old\n" });
    hub.assembleForTool = vi.fn(async () => {
      hub.stderr = "old\nassembler said something\n";
      return { success: false, error: null, errorLine: null };
    });
    expect((await ctx.runProgram(["./program"])).stderr).toBe(
      "assembler said something\n",
    );
  });
});

describe("a `< file` redirect", () => {
  it("pushes the input and closes stdin behind it", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    await ctx.runProgram(["./program"], "12 34\n");
    expect(hub.pushStdin).toHaveBeenCalledWith("12 34\n");
    // Closing is what lets a read-until-EOF loop finish, exactly like
    // `./prog < file` on the course shell.
    expect(hub.closeStdin).toHaveBeenCalledTimes(1);
  });

  it("leaves stdin open when the command has no redirect", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    await ctx.runProgram(["./program"]);
    expect(hub.pushStdin).not.toHaveBeenCalled();
    expect(hub.closeStdin).not.toHaveBeenCalled();
  });

  it("refuses an over-cap redirect instead of handing the machine the whole file", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    const result = await ctx.runProgram(["./program"], "x".repeat(MAX_STDIN_BYTES + 1));
    expect(result).toEqual({
      stdout: "",
      stderr: "stdin too large: the limit is 100 KiB",
      exitCode: null,
    });
    expect(hub.pushStdin).not.toHaveBeenCalled();
    expect(hub.run).not.toHaveBeenCalled();
  });

  it("accepts a redirect exactly at the cap", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    const atCap = "x".repeat(MAX_STDIN_BYTES);
    const result = await ctx.runProgram(["./program"], atCap);
    expect(result.stderr).toBe("");
    expect(hub.pushStdin).toHaveBeenCalledWith(atCap);
  });
});

describe("an interactive `./name` run", () => {
  it("hands the session to the shared foreground drive and prints nothing itself", async () => {
    const io = { write: vi.fn(), setForeground: vi.fn() };
    const drive = vi.fn(async () => 3);
    const { hub, ctx } = setup({ stderr: "before\n" }, { driveForeground: drive });
    hub.assembleForTool = vi.fn(async () => {
      hub.stderr = "before\nlate warning\n";
      return { success: true, error: null, errorLine: null };
    });
    const result = await ctx.runProgram(["./program"], undefined, io as never);
    expect(drive).toHaveBeenCalledWith(io);
    // The drive streams output through the tap; nothing is left to print.
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("late warning\n");
    expect(result.exitCode).toBe(3);
    // The drive owns the run; the wait loop never starts one of its own.
    expect(hub.run).not.toHaveBeenCalled();
  });
});

describe("the VFS surface", () => {
  it("lists the machine's files sorted, without reordering the hub's array", async () => {
    const { hub, ctx } = setup({ vfsFiles: ["notes.txt", "a.s", "m.dat"] });
    expect(ctx.listVfs()).toEqual(["a.s", "m.dat", "notes.txt"]);
    expect(hub.vfsFiles).toEqual(["notes.txt", "a.s", "m.dat"]);
  });

  it("hands over a file's bytes as they are", async () => {
    const { hub, ctx } = setup({ vfsFiles: ["data.bin"] });
    hub.readVfsFile = vi.fn(async () => new Uint8Array([0xff, 0x00, 0x99]));
    expect(await ctx.readVfs("data.bin")).toEqual(new Uint8Array([0xff, 0x00, 0x99]));
  });

  it("tells an empty file apart from a missing one", async () => {
    const { hub, ctx } = setup({ vfsFiles: ["empty.txt"] });
    hub.readVfsFile = vi.fn(async () => new Uint8Array());
    expect(await ctx.readVfs("empty.txt")).toEqual(new Uint8Array());
    expect(await ctx.readVfs("gone.txt")).toBeUndefined();
  });

  // An assemble of the page's and a reset leave the machine's folder empty.
  it("has the student's files while no program is loaded, and the program's once one is", async () => {
    const removeVfsFile = vi.fn(async () => false);
    const source = new TextEncoder().encode(SOURCE);
    const workingFiles = () => ({ "f1.s": source });
    const { hub, ctx } = setup({ programLoaded: false, vfsFiles: [] }, { workingFiles, removeVfsFile });
    expect(ctx.listVfs()).toEqual(["f1.s"]);
    expect(await ctx.readVfs("f1.s")).toBe(source);
    expect(await ctx.deleteVfs("f1.s")).toBe(true);
    expect(removeVfsFile).toHaveBeenCalledWith("f1.s", false);
    hub.programLoaded = true;
    hub.vfsFiles = ["out.txt"];
    expect(ctx.listVfs()).toEqual(["out.txt"]);
    expect(await ctx.readVfs("f1.s")).toBeUndefined();
  });

  it("routes writes and deletes through the playground's staged paths", async () => {
    const remove = vi.fn(async () => false);
    const { deps, ctx } = setup({}, { removeVfsFile: remove });
    ctx.writeVfs("lab5.s", "mov x0, 0\n");
    expect(deps.stageVfsFile).toHaveBeenCalledWith("lab5.s", "mov x0, 0\n");
    expect(await ctx.deleteVfs("lab5.s")).toBe(false);
    expect(remove).toHaveBeenCalledWith("lab5.s", false);
    // What gcc makes takes an empty file's name, and not the one another tab has filled.
    await ctx.deleteVfs("lab5.o", true);
    expect(remove).toHaveBeenLastCalledWith("lab5.o", true);
  });
});

describe("gdb-lite's reads", () => {
  it("steps and reports where the machine stopped", async () => {
    const { hub, ctx } = setup({ currentLine: 12 });
    hub.step = vi.fn(() => {
      hub.isHalted = true;
      hub.currentLine = 13;
    });
    expect(await ctx.step()).toEqual({ halted: true, line: 13 });
  });

  it("continues until the machine stops running", async () => {
    const { hub, ctx } = setup();
    haltsWith(hub, { exitCode: 0 });
    expect(await ctx.runUntilBreak()).toEqual({ halted: true, hit_breakpoint: false });
  });

  it("continues until a slow page has drawn where the machine stopped", async () => {
    const { ctx } = setup({}, { machine: drawnLate({ isHalted: true }) });
    expect(await ctx.runUntilBreak()).toEqual({ halted: true, hit_breakpoint: false });
  });

  it("reads sp, pc, and a numbered register", () => {
    const registers = Array(31).fill("0x0000000000000000");
    registers[3] = "0x123456789abcdef0";
    const { ctx } = setup({ registers, sp: "0x0000000080000000", pc: 0x400010 });
    expect(ctx.readRegister("sp")).toBe(0x80000000n);
    expect(ctx.readRegister("pc")).toBe(0x400010n);
    expect(ctx.readRegister("x3")).toBe(0x123456789abcdef0n);
    // A `wN` name is the low 32 bits of the same register, not a register of
    // its own.
    expect(ctx.readRegister("w3")).toBe(0x9abcdef0n);
    expect(ctx.readRegister("X3")).toBe(0x123456789abcdef0n);
  });

  it("refuses a name that is not a register", () => {
    const { ctx } = setup();
    expect(ctx.readRegister("x31")).toBeNull();
    expect(ctx.readRegister("x99")).toBeNull();
    expect(ctx.readRegister("fp")).toBeNull();
    expect(ctx.readRegister("banana")).toBeNull();
  });

  it("dumps every register plus sp and pc", () => {
    const registers = Array(31).fill("0x0000000000000000");
    registers[0] = "0x2a";
    const { ctx } = setup({ registers, pc: 0x400000 });
    const all = ctx.readRegisters();
    expect(all.x0).toBe(42n);
    expect(all.x30).toBe(0n);
    expect(all.x31).toBeUndefined();
    expect(all.sp).toBe(0x80000000n);
    expect(all.pc).toBe(0x400000n);
  });

  it("delegates the machine reads it does not interpret", async () => {
    const { hub, ctx } = setup({ pc: 0x400020 });
    // The machine's own read: the panels' cache answers zeros until it lands.
    hub.readMemory = vi.fn(async () => new Uint8Array([1, 2]));
    hub.resolveLabel = vi.fn(async () => 0x420000);
    // gdb b's numbers and labels stay in the terminal; the hub sets and clears addresses.
    expect(await ctx.setBreakpoint(0x400010, "loop")).toBe(1);
    expect(ctx.breakpoints()).toEqual([[1, "loop"]]);
    expect(await ctx.deleteBreakpoints(1)).toBe(true);
    expect(ctx.breakpoints()).toEqual([]);
    await ctx.reset();
    expect(hub.setBreakpointAddress).toHaveBeenCalledWith(0x400010);
    // The instruction it was set on, not where the label reads now.
    expect(hub.clearBreakpointAddress).toHaveBeenCalledWith(0x400010);
    expect(hub.reset).toHaveBeenCalledTimes(1);
    expect(await ctx.resolveLabel("main")).toBe(0x420000);
    expect(await ctx.readMemory(0x400000, 2)).toEqual(new Uint8Array([1, 2]));
    expect(ctx.pcAddress()).toBe(0x400020);
    await ctx.m4Expand("define(`N', 4)");
    expect(hub.m4Expand).toHaveBeenCalledWith("define(`N', 4)");
  });

  it("drops gdb b's breakpoints on a cleared instruction and names each one an assemble could not set, once", async () => {
    const { hub, ctx } = setup();
    await ctx.setBreakpoint(0x400000, "quit");
    await ctx.setBreakpoint(0x400010, "main");
    const labels = hub.gdbLabels.current;
    if (!labels) throw new Error("gdb b left nothing on the hub");
    // gdb's clear: the last gutter dot on quit's instruction went.
    labels.cleared(0x400000);
    expect(ctx.breakpoints()).toEqual([[2, "main"]]);
    hub.resolveLabel = vi.fn(async () => null);
    await labels.assembled();
    expect(ctx.unsetBreakpoints()).toEqual([[2, "main"]]);
    expect(ctx.unsetBreakpoints()).toEqual([]);
    // Nor twice when another assemble comes before the first is through.
    await Promise.all([labels.assembled(), labels.assembled()]);
    expect(ctx.unsetBreakpoints()).toEqual([[2, "main"]]);
    labels.cleared();
    expect(ctx.breakpoints()).toEqual([]);
  });
});

describe("gcc's assemble channel", () => {
  it("reports success with no errors and re-seeds the home directory", async () => {
    const { deps, ctx } = setup();
    expect(await ctx.assembleSource(SOURCE)).toEqual({ success: true, errors: [] });
    expect(deps.applySeeds).toHaveBeenCalledTimes(1);
  });

  it("reports a failure with its line, and still re-seeds", async () => {
    const { hub, deps, ctx } = setup();
    hub.assembleForTool = failedAssemble("expected register", 7);
    expect(await ctx.assembleSource("bad")).toEqual({
      success: false,
      errors: ["line 7: expected register"],
    });
    expect(deps.applySeeds).toHaveBeenCalledTimes(1);
  });

  it("puts nothing on a machine that another assemble or a reset has by now", async () => {
    const { hub, deps, ctx } = setup();
    hub.assembleForTool = failedAssemble(null, null);
    await ctx.runProgram(["./program"]);
    expect(deps.applySeeds).not.toHaveBeenCalled();
  });

  it("hands on the warning for a text after a `;`, whether it builds or not", async () => {
    const { hub, ctx } = setup();
    const files = { main: "", extras: [{ name: "a.s", body: "nop\nnop ; one\n" }] };
    const source = combineSources(files.main, files.extras);
    const note = "A.s line 2: the text after ; is only a comment here";
    hub.tryBuild = vi.fn(async () => ({ success: true, instruction_count: 0, semicolons: [4] }));
    expect((await ctx.compileSource(source, files)).note?.toLowerCase()).toContain(note.toLowerCase());
    hub.tryBuild = vi.fn(async () => ({ success: false, error: "no", instruction_count: 0, semicolons: [4] }));
    expect((await ctx.compileSource(source, files)).note?.toLowerCase()).toContain(note.toLowerCase());
  });

  it("asks for an object file beside the machine, and words its lines by file", async () => {
    const { hub, deps, ctx } = setup({ activity: "running", isRunning: true });
    const files = { main: "", extras: [{ name: "a.s", body: "bl far" }, { name: "b.s", body: "a:" }] };
    hub.tryBuild = vi.fn(async () => ({ success: true, instruction_count: 0, needs: [["far", 3] as [string, number]], offers: ["a"] }));
    expect(await ctx.compileSource("text", files)).toEqual({ success: true, errors: [], needs: [["far", 3]], offers: ["a"] });
    expect(hub.tryBuild).toHaveBeenCalledWith("text", true);
    hub.tryBuild = vi.fn(async () => ({ success: false, error: "`a` first appears on line 5", error_line: 3, instruction_count: 0 }));
    expect((await ctx.compileSource("text", files)).errors).toEqual(["line 3: `a` first appears on b.s line 1"]);
    expect(hub.assembleForTool).not.toHaveBeenCalled();
    expect(deps.applySeeds).not.toHaveBeenCalled();
  });

  it("hands the files over, so an error can name one", async () => {
    const { hub, ctx } = setup();
    const files = { main: "", extras: [{ name: "a.s", body: "nop" }, { name: "b.s", body: "nop" }] };
    await ctx.assembleSource("joined", files);
    expect(hub.assembleForTool).toHaveBeenCalledWith("joined", [], expect.objectContaining(files));
  });

  describe("and says where its lines are in the editor", () => {
    const MAIN = "        .text\nmain:   mov     w0, 4\n        bl      twice\n        ret\n";
    const HELP = "twice:  add     w0, w0, w0\n        ret\n";
    const m4 = (text: string) => new Emulator().m4_expand(text) as { success: boolean; text: string };
    /** The ways between a program's joined lines and the editor's, and what the page was told to count in. */
    const between = async (program: Workspace, editor: Workspace) => {
      const { hub, deps, ctx } = setup({ m4Expand: async (text) => m4(text) }, { workspace: () => editor });
      await ctx.assembleSource(combineSources(program.main, program.extras), program);
      expect(deps.pinLayout).toHaveBeenCalledWith(editor.main, editor.extras);
      const files = vi.mocked(hub.assembleForTool).mock.calls[0][2]!;
      return { to: files.toEditor!, from: files.toProgram! };
    };
    const several = (...bodies: string[]) => ({ main: "", extras: bodies.map((body, i) => ({ name: `f${i}.s`, body })) });

    it("in whichever tab holds the file, and nowhere for one it does not hold", async () => {
      // Whether a file ends with a line break or without one.
      const editor = { main: MAIN, extras: [{ name: "other.s", body: "        nop\n" }, { name: "twice.s", body: HELP.trimEnd() }] };
      // An empty main.asm, a line with the name and then the file: main.asm's line 2 is the program's 4.
      const { to, from } = await between(several(MAIN, HELP), editor);
      expect([to(4), from(2)]).toEqual([2, 4]);
      const inHelp = combinedLineFor(1, 1, editor.main, editor.extras);
      expect([to(9), from(inHelp)]).toEqual([inHelp, 9]);
      expect(from(combinedLineFor(0, 1, editor.main, editor.extras))).toBeNull();
      const other = await between(several(MAIN.replace("mov ", "add "), HELP), editor);
      expect([other.to(4), other.from(2), other.to(9)]).toEqual([null, null, inHelp]);
    });

    it("for what m4 made of the code there, and for a file from windows", async () => {
      const macros = `/* the lab\n   mov is in a comment */\ndefine(count_r, w19) // counts\n${MAIN.replace("w0, 4", "count_r, 4  // four")}`;
      const { to, from } = await between({ main: `\n\n  \r\n${MAIN.replace("w0, 4", "w19, 4").replace(/\n/g, "\r\n")}`, extras: [] }, { main: macros, extras: [] });
      expect([to(5), from(5)]).toEqual([5, 5]);
      // A `dnl` takes its line with it, so the lines after are others.
      const shorter = await between({ main: MAIN, extras: [] }, { main: `define(count_r, w19)dnl\n${MAIN}`, extras: [] });
      expect(shorter.to(2)).toBeNull();
    });

    describe("with the parts of an assignment open", () => {
      const part = (reg: string, n: number) =>
        `// part ${n}\ndefine(n_r, ${reg}) // the counter\n        .text\nmain:   mov     n_r, ${n}\n        ret\n`;
      const [A, B, C] = [part("w19", 30), part("w19", 200), part("w20", 200)];

      it("in the one that was built, in whatever order the tabs stand", async () => {
        for (const tabs of [[A, B, C], [A, C, B], [B, A, C], [B, C, A], [C, A, B], [C, B, A]]) {
          const editor = { main: tabs[0], extras: [{ name: "x.asm", body: tabs[1] }, { name: "y.asm", body: tabs[2] }] };
          for (const [i, built] of tabs.entries()) {
            const lines = tabs.map((_, at) => combinedLineFor(at - 1, 4, editor.main, editor.extras));
            for (const main of [built, m4(built).text]) {
              const { to, from } = await between({ main, extras: [] }, editor);
              expect(to(4)).toBe(lines[i]);
              expect(lines.map(from)).toEqual(lines.map((_, at) => (at === i ? 4 : null)));
            }
          }
        }
      });

      it("and in none when the one that was built is not there, or is there twice", async () => {
        const built = { main: m4(B).text, extras: [] };
        for (const other of [A, C, B.replace("n_r, 200", "n_r, 201"), B.replace("n_r, 200", "w1, 200"), B.replace("mov ", "add "), B.replace("main:", "mine:")]) {
          const { to, from } = await between(built, { main: other, extras: [] });
          // Its dots count by their number, as for any one file that the editor does not hold.
          expect([to(4), from(4)]).toEqual([null, 4]);
        }
        const twice = await between(built, { main: B, extras: [{ name: "copy.asm", body: B }] });
        expect(twice.to(4)).toBeNull();
        // Of the code and what m4 made of it, the file that was built.
        const both = { main: B, extras: [{ name: "b.s", body: built.main }] };
        expect((await between(built, both)).to(4)).toBe(combinedLineFor(0, 4, both.main, both.extras));
      });

      it("and in none for another text, though the comments and the blanks may differ", async () => {
        const text = '        .data\nsaid:   .string "a // b"\n';
        const program = { main: text, extras: [] };
        const at = async (main: string) => (await between(program, { main, extras: [] })).to(2);
        expect(await at(text.replace("a // b", "a // c"))).toBeNull();
        expect(await at(text.replace("a // b", "a  // b"))).toBeNull();
        expect(await at(`/* data */${text.replace(".string ", ".string\t\t")}`)).toBe(2);
        for (const mark of ["//", ";"]) expect(await at(text.replace("\nsaid", ` ${mark} the data\nsaid`))).toBe(2);
      });
    });

    it("and takes a breakpoint by its number for a program of one file that it does not hold", async () => {
      const { to, from } = await between({ main: HELP, extras: [] }, { main: MAIN, extras: [] });
      expect([to(1), from(2)]).toEqual([null, 2]);
      // In the tab beside main.asm it is held, and main.asm is no part of it.
      const editor = { main: MAIN, extras: [{ name: "twice.s", body: HELP }] };
      const beside = await between({ main: HELP, extras: [] }, editor);
      const inHelp = combinedLineFor(0, 1, editor.main, editor.extras);
      expect([beside.to(1), beside.from(inHelp), beside.from(2)]).toEqual([inHelp, 1, null]);
    });
  });

  it.each([
    ["runs", { activity: "running", isRunning: true }],
    ["waits for input", { activity: "waiting", blocked: true }],
    ["is being assembled", { isAssembling: true }],
  ] as const)("leaves the machine to a program of the page that %s, and still has a verdict", async (_, page) => {
    const { hub, deps, ctx } = setup(page);
    hub.tryBuild = vi.fn(async () => ({ success: false, error: "expected register", error_line: 7, instruction_count: 0 }));
    expect(await ctx.assembleSource("bad")).toEqual({ success: false, errors: ["line 7: expected register"], busy: true });
    expect(hub.tryBuild).toHaveBeenCalledWith("bad", false);
    expect(hub.assembleForTool).not.toHaveBeenCalled();
    expect(deps.applySeeds).not.toHaveBeenCalled();
  });

  it("leaves the machine to a run that began while it looked the program up in the editor", async () => {
    let made = () => {};
    const m4Expand = () => new Promise<null>((done) => (made = () => done(null)));
    const { hub, ctx } = setup({ m4Expand });
    const build = ctx.assembleSource(SOURCE.replace("1", "2"));
    await vi.waitFor(() => expect(made).not.toThrow());
    hub.activity = "running";
    made();
    expect((await build).busy).toBe(true);
    expect(hub.assembleForTool).not.toHaveBeenCalled();
  });

  it("takes a program that is paused, stopped or over out of the machine", async () => {
    for (const activity of ["idle", "asking", "paused", "stopped", "ended"] as const) {
      const { hub, ctx } = setup({ activity });
      expect(await ctx.assembleSource(SOURCE)).toEqual({ success: true, errors: [] });
      expect(hub.assembleForTool).toHaveBeenCalledTimes(1);
    }
  });

  it("has a verdict when the page's Run takes the machine before or during its assemble", async () => {
    let acts = 0;
    const watchMachine = () => {
      const before = acts;
      return () => acts !== before;
    };
    const { hub, deps, ctx } = setup({ watchMachine });
    hub.assembleForTool = vi.fn(async () => {
      // Its own act, and then the page's.
      acts++;
      await Promise.resolve();
      acts++;
      return { success: false, error: null, errorLine: null };
    });
    expect(await ctx.assembleSource(SOURCE)).toEqual({ success: true, errors: [], busy: true });
    expect(deps.applySeeds).not.toHaveBeenCalled();
    // The page had it before the next one.
    expect(await ctx.assembleSource(SOURCE)).toEqual({ success: true, errors: [], busy: true });
    expect(hub.assembleForTool).toHaveBeenCalledTimes(1);
    // The next command starts from what is there now, and may assemble twice.
    const next = createTerminalContext(deps);
    hub.assembleForTool = vi.fn(async () => {
      acts++;
      return { success: true, error: null, errorLine: null };
    });
    expect(await next.assembleSource(SOURCE)).toEqual({ success: true, errors: [] });
    expect(await next.assembleSource("")).toEqual({ success: true, errors: [] });
    expect(hub.assembleForTool).toHaveBeenCalledTimes(2);
  });

  it("reads the student's own files once the page's Run has emptied the machine's folder", async () => {
    let programs = 0;
    const watchMachine = () => {
      const before = programs;
      return () => programs !== before;
    };
    const readVfsFile = vi.fn(async () => new Uint8Array());
    const notes = new TextEncoder().encode("due friday\n");
    const workingFiles = () => ({ "notes.txt": notes });
    const { ctx } = setup({ programLoaded: true, watchMachine, readVfsFile, vfsFiles: ["notes.txt"] }, { workingFiles });
    // A program may have emptied it.
    expect(await ctx.readVfs("notes.txt")).toEqual(new Uint8Array());
    // The hub shows the program before for a render more.
    programs++;
    expect(await ctx.readVfs("notes.txt")).toBe(notes);
  });

  it("returns an empty error list when the verdict carries no message", async () => {
    const { hub, ctx } = setup();
    hub.assembleForTool = failedAssemble(null, null);
    expect(await ctx.assembleSource("bad")).toEqual({ success: false, errors: [] });
  });
});

it("a text file written under a built one's name takes its place at once", () => {
  const program = { files: [{ name: "prog.s", body: SOURCE }], plain: null };
  const built = new Map([["prog", program], ["other", program]]);
  const { deps, ctx } = setup({}, { built });
  ctx.writeVfs("prog", "a list\n");
  expect(deps.stageVfsFile).toHaveBeenCalledWith("prog", "a list\n");
  expect([...built.keys()]).toEqual(["other"]);
});

describe("the context itself", () => {
  it("starts with an empty scratch vfs and shares the caller's executables map", () => {
    const built = new Map([["prog", { files: [{ name: "prog.s", body: SOURCE }], plain: null }]]);
    const { deps, ctx } = setup({}, { built });
    expect(ctx.vfs.size).toBe(0);
    // `gcc -o name` writes this registry and `./name` reads it, so it has to
    // outlive every per-snapshot context rebuild.
    expect(ctx.built).toBe(built);
    expect(createTerminalContext(deps).built).toBe(built);
  });

  it("copies a program's file byte for byte, and moves it", async () => {
    const bytes = new Uint8Array([0, 255, 128, 10]);
    const { deps, ctx } = setup({ programLoaded: true, vfsFiles: ["best.sav"], readVfsFile: vi.fn(async () => bytes) });
    expect(await ctx.copyVfs("best.sav", "old.sav", false)).toBeNull();
    expect(deps.copyVfsFile).toHaveBeenLastCalledWith("best.sav", "old.sav", bytes, false);
    expect(deps.removeVfsFile).not.toHaveBeenCalled();
    expect(await ctx.copyVfs("best.sav", "old.sav", true)).toBeNull();
    expect(deps.copyVfsFile).toHaveBeenLastCalledWith("best.sav", "old.sav", bytes, true);
    expect(deps.removeVfsFile).toHaveBeenCalledWith("best.sav", true);
    expect(await setup({ programLoaded: true, vfsFiles: [] }).ctx.copyVfs("gone.sav", "old.sav", true)).toBe("no such file in vfs");
  });

  it("says when the machine has no room for the copy", async () => {
    const readVfsFile = vi.fn(async (name: string) => new Uint8Array(name === "mine.txt" ? 3 : 0));
    const { deps, ctx } = setup({ programLoaded: true, vfsFiles: ["mine.txt"], readVfsFile });
    expect(await ctx.copyVfs("mine.txt", "b.txt", false)).toMatch(/^b\.txt is in your folder now, but not there for this run/);
    expect(deps.copyVfsFile).toHaveBeenCalledTimes(1);
  });

  it("copies nothing of a loaded save, and of the student's own files the one in the folder", async () => {
    const enc = (text: string) => new TextEncoder().encode(text);
    let isOlder = true;
    const whyNot = vi.fn(() => (isOlder ? "from the save" : null));
    const { deps, ctx } = setup(
      {
        programLoaded: true,
        vfsFiles: ["log.txt", "mine.txt"],
        readVfsFile: vi.fn(async (name: string) => enc(name === "b.txt" && isOlder ? "as it is now" : "x")),
      },
      {
        workingFiles: () => ({ "mine.txt": enc("as it is now") }),
        writtenRef: { current: { isOlder: () => isOlder, whyNot } as unknown as WrittenFiles },
      },
    );
    expect([await ctx.copyVfs("log.txt", "b.txt", true), ctx.whyNot("log.txt", true)]).toEqual(["from the save", "from the save"]);
    expect([deps.copyVfsFile, deps.stageVfsFile, deps.removeVfsFile].map((call) => vi.mocked(call).mock.calls)).toEqual([[], [], []]);
    expect(await ctx.readVfs("log.txt")).toEqual(enc("x"));
    expect([await ctx.readVfs("mine.txt"), ctx.whyNot("mine.txt")]).toEqual([enc("as it is now"), null]);
    expect(await ctx.copyVfs("mine.txt", "b.txt", false)).toBeNull();
    expect(deps.copyVfsFile).toHaveBeenLastCalledWith("mine.txt", "b.txt", enc("as it is now"), false);
    isOlder = false;
    expect(await ctx.readVfs("mine.txt")).toEqual(enc("x"));
    expect(await ctx.copyVfs("log.txt", "b.txt", false)).toBeNull();
    expect(deps.copyVfsFile).toHaveBeenCalledTimes(2);
  });

  it("reads through the ref, so a rebuilt hub is visible to an old context", async () => {
    const hub = makeHub({ pc: 0x400000 });
    const machine = { current: hub };
    const ctx = createTerminalContext({
      machine,
      presses: new Presses(),
      workspace: () => ({ main: SOURCE, extras: [] }),
      pinLayout: vi.fn(),
      applySeeds: vi.fn(),
      workingFiles: () => ({}),
      stageVfsFile: vi.fn(),
      copyVfsFile: vi.fn(),
      removeVfsFile: vi.fn(async () => true),
      writtenRef: { current: null },
      driveForeground: vi.fn(async () => null),
      built: new Map(),
    });
    machine.current = makeHub({ pc: 0x400040 });
    expect(ctx.pcAddress()).toBe(0x400040);
  });
});

// On the course server, gdb's n and s step a source line only in a program
// built with gcc -g; without it they run to the end of the function.
describe("gdb-lite's -g note", () => {
  const NOTE = [
    "note: on the course server, n and s need a build with -g: gcc -g prog.s -o prog",
    "note: without -g, n and s run to the end of the function",
  ];

  // The pane builds a context for every command, so the note has to outlast each one.
  function session(hubOverrides: Partial<EmulatorState> = {}) {
    const { hub, deps } = setup({
      vfsFiles: ["prog.s"],
      readVfsFile: vi.fn(async () => new TextEncoder().encode(SOURCE)),
      ...hubOverrides,
    });
    const say = async (line: string) => (await dispatchCommand(line, createTerminalContext(deps))).lines;
    return { hub, say };
  }

  it("is said once, at the first n or s after a gcc line without -g", async () => {
    const { say } = session();
    expect(await say("gcc prog.s -o prog")).toEqual([]);
    expect(await say("gdb n")).toEqual(NOTE);
    expect(await say("gdb s")).toEqual([]);
    expect(await say("gcc prog.s -o prog")).toEqual([]);
    expect(await say("gdb s 2")).toEqual([]);
  });

  it("is not said after a build with -g, the last build being the one that counts", async () => {
    const { say } = session();
    expect(await say("gcc -g prog.s -o prog")).toEqual([]);
    expect(await say("gdb n")).toEqual([]);
    await say("gcc prog.s -o prog");
    await say("gcc -g prog.s -o prog");
    expect(await say("gdb s")).toEqual([]);
  });

  it("is not said for a program from the editor, which has no build line", async () => {
    const { hub, say } = session();
    expect(await say("gdb n")).toEqual([]);
    await say("gcc prog.s -o prog");
    // The editor's assemble, which a Run makes too.
    await hub.gdbLabels.current?.assembled();
    expect(await say("gdb n")).toEqual([]);
  });

  it("waits for a build that worked and an n or s that runs", async () => {
    const { hub, say } = session({ assembleForTool: failedAssemble("expected register", 1) });
    await say("gcc prog.s -o prog");
    expect(await say("gdb n")).toEqual([]);
    hub.assembleForTool = vi.fn(async () => ({ success: true, error: null, errorLine: null }));
    await say("gcc prog.s -o prog");
    expect(await say("gdb n abc")).toEqual(["gdb: n takes a number of lines, such as n 3, not 'abc'"]);
    expect(await say("gdb n")).toEqual(NOTE);
  });
});
