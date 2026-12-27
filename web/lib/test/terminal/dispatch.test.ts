import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dispatchCommand, fitTable, parseCommandLine, type DispatchContext, type GdbBuild } from "@/lib/terminal/dispatch";
import { copyVfs } from "@/lib/test/terminal/helpers/copy-vfs";

const { Emulator } = createRequire(import.meta.url)(
  path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
) as typeof import("@/lib/wasm-node/aarch64_emulator");

describe("parseCommandLine", () => {
  it("splits cmd and args on whitespace", () => {
    const r = parseCommandLine("ls /tmp");
    expect(r.cmd).toBe("ls");
    expect(r.args).toEqual(["/tmp"]);
    expect(r.stdinFrom).toBeUndefined();
    expect(r.stdoutTo).toBeUndefined();
  });

  it("respects double quotes in arguments", () => {
    const r = parseCommandLine('echo "hello world"');
    expect(r.cmd).toBe("echo");
    expect(r.args).toEqual(["hello world"]);
  });

  it("captures `< file` as stdinFrom", () => {
    const r = parseCommandLine("./prog arg1 < input.txt");
    expect(r.cmd).toBe("./prog");
    expect(r.args).toEqual(["arg1"]);
    expect(r.stdinFrom).toBe("input.txt");
  });

  it("captures `> file` as stdoutTo", () => {
    const r = parseCommandLine("./prog > output.txt");
    expect(r.cmd).toBe("./prog");
    expect(r.args).toEqual([]);
    expect(r.stdoutTo).toBe("output.txt");
  });

  it("captures both redirections in either order", () => {
    const r1 = parseCommandLine("./p < in.txt > out.txt");
    expect(r1.stdinFrom).toBe("in.txt");
    expect(r1.stdoutTo).toBe("out.txt");
    const r2 = parseCommandLine("./p > out.txt < in.txt");
    expect(r2.stdinFrom).toBe("in.txt");
    expect(r2.stdoutTo).toBe("out.txt");
  });

  it("returns empty cmd for whitespace-only input", () => {
    expect(parseCommandLine("").cmd).toBe("");
    expect(parseCommandLine("   ").cmd).toBe("");
  });
});

afterEach(() => vi.restoreAllMocks());

function makeCtx(over: Partial<DispatchContext> = {}): DispatchContext {
  const ctx: DispatchContext = {
    copyVfs: copyVfs(() => ctx),
    whyNot: () => null,
    m4Expand: async (source: string) => ({ success: true, text: source }),
    compileSource: async () => ({ success: true, errors: [], needs: [], offers: [] }),
    assembleSource: async () => ({ success: true, errors: [] }),
    runSource: async () => ({ stdout: "", stderr: "", exitCode: 0 }),
    built: new Map(),
    vfs: new Map<string, string>(),
    listVfs: () => [],
    readVfs: (_p: string) => undefined,
    writeVfs: (_p: string, _b: string) => {},
    deleteVfs: (_p: string) => false,
    runProgram: async (_args, _stdin) => ({ stdout: "", stderr: "", exitCode: 0 }),
    step: async () => ({ halted: false, line: null }),
    runUntilBreak: async () => ({ halted: true, hit_breakpoint: false }),
    runUntil: async () => null,
    frameStack: async () => null,
    lineLabel: () => null,
    setBreakpoint: async (_addr) => 1,
    deleteBreakpoints: async () => true,
    breakpoints: () => [],
    unsetBreakpoints: () => [],
    resolveLabel: (_label) => null,
    readRegister: (_name) => null,
    readRegisters: () => ({}),
    readMemory: async (_addr, _len) => new Uint8Array(),
    pcAddress: () => 0x400000,
    exitCode: () => null,
    reset: async () => {},
    ...over,
  };
  return ctx;
}

describe("dispatchCommand", () => {
  it("clear emits a special CLEAR control marker", async () => {
    const r = await dispatchCommand("clear", makeCtx());
    expect(r.status).toBe("ok");
    expect(r.control).toBe("clear");
  });

  it("ls lists VFS files alphabetically", async () => {
    const ctx = makeCtx({ listVfs: () => ["b.txt", "a.txt"] });
    const r = await dispatchCommand("ls", ctx);
    expect(r.status).toBe("ok");
    expect(r.lines).toEqual(["a.txt", "b.txt"]);
  });

  it("ls -l reports each file with a byte count", async () => {
    const ctx = makeCtx({
      listVfs: () => ["a.txt", "b.txt"],
      readVfs: (p) => (p === "a.txt" ? "hello" : "hi"),
    });
    const r = await dispatchCommand("ls -l", ctx);
    expect(r.status).toBe("ok");
    expect(r.lines.join("\n")).toContain("5 bytes  a.txt");
    expect(r.lines.join("\n")).toContain("2 bytes  b.txt");
  });

  it("cat prints the file body", async () => {
    const ctx = makeCtx({ readVfs: (p) => (p === "a.txt" ? "hello\nworld" : undefined) });
    const r = await dispatchCommand("cat a.txt", ctx);
    expect(r.status).toBe("ok");
    expect(r.lines.join("\n")).toBe("hello\nworld");
  });

  it("cat reports a missing file as an error", async () => {
    const r = await dispatchCommand("cat nope.txt", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines.join("\n").toLowerCase()).toContain("no such file");
  });

  it("cp copies a file in the VFS", async () => {
    let dst: string | Uint8Array = "";
    const ctx = makeCtx({
      readVfs: (p) => (p === "src.txt" ? "payload" : undefined),
      writeVfs: (p, body) => {
        if (p === "dst.txt") dst = body;
      },
    });
    const r = await dispatchCommand("cp src.txt dst.txt", ctx);
    expect(r.status).toBe("ok");
    expect(dst).toBe("payload");
  });

  it("rm removes a file", async () => {
    const removed: string[] = [];
    const ctx = makeCtx({
      deleteVfs: (p) => {
        removed.push(p);
        return true;
      },
    });
    const r = await dispatchCommand("rm a.txt", ctx);
    expect(r.status).toBe("ok");
    expect(removed).toEqual(["a.txt"]);
  });

  it("mv renames a file by copy + delete", async () => {
    const writes: Array<[string, string | Uint8Array]> = [];
    const removed: string[] = [];
    const ctx = makeCtx({
      readVfs: (p) => (p === "old.txt" ? "body" : undefined),
      writeVfs: (p, b) => writes.push([p, b]),
      deleteVfs: (p) => {
        removed.push(p);
        return true;
      },
    });
    const r = await dispatchCommand("mv old.txt new.txt", ctx);
    expect(r.status).toBe("ok");
    expect(writes).toEqual([["new.txt", "body"]]);
    expect(removed).toEqual(["old.txt"]);
  });

  it("copies nothing the machine has of a loaded save, by cp, mv or a redirect, and says why", async () => {
    const writes: string[] = [];
    const ran = vi.fn(async () => ({ stdout: "out", stderr: "", exitCode: 0 }));
    const why = "this one is from the save";
    const ctx = makeCtx({
      listVfs: () => ["log.txt", "mine.txt"],
      readVfs: () => "text",
      writeVfs: (name) => void writes.push(name),
      whyNot: (name) => (name === "log.txt" ? why : null),
      copyVfs: async (from) => (from === "log.txt" ? why : null),
      runProgram: ran,
    });
    for (const line of ["cp log.txt b.txt", "mv log.txt b.txt", "m4 log.txt > b.txt"]) {
      expect(await dispatchCommand(line, ctx)).toMatchObject({ status: "err", lines: [`${line.split(" ")[0]}: log.txt: ${why}`] });
    }
    expect((await dispatchCommand("./program < log.txt > b.txt", ctx)).lines).toEqual([`./program: log.txt: ${why}`]);
    expect([writes, ran.mock.calls]).toEqual([[], []]);
    // Looking is no copy, and the student's own go on as ever.
    for (const line of ["cat log.txt", "m4 log.txt", "./program < log.txt", "m4 mine.txt > b.txt"]) {
      expect((await dispatchCommand(line, ctx)).status).toBe("ok");
    }
    expect(writes).toEqual(["b.txt"]);
  });

  it("./program runs the loaded program with args", async () => {
    let received: string[] = [];
    const ctx = makeCtx({
      runProgram: async (args) => {
        received = args;
        return { stdout: "out", stderr: "", exitCode: 0 };
      },
    });
    const r = await dispatchCommand("./program hello world", ctx);
    expect(r.status).toBe("ok");
    expect(received).toEqual(["./program", "hello", "world"]);
    expect(r.lines.join("\n")).toContain("out");
  });

  it("./program < file reads stdin from the VFS file", async () => {
    let stdinSeen = "";
    const ctx = makeCtx({
      readVfs: (p) => (p === "input.txt" ? "abc\n" : undefined),
      runProgram: async (_args, stdin) => {
        stdinSeen = stdin ?? "";
        return { stdout: "ok", stderr: "", exitCode: 0 };
      },
    });
    const r = await dispatchCommand("./program < input.txt", ctx);
    expect(r.status).toBe("ok");
    expect(stdinSeen).toBe("abc\n");
  });

  it("./program > file writes stdout to the VFS file", async () => {
    let written: [string, string | Uint8Array] | null = null;
    const ctx = makeCtx({
      writeVfs: (p, b) => {
        written = [p, b];
      },
      runProgram: async () => ({ stdout: "captured", stderr: "", exitCode: 0 }),
    });
    const r = await dispatchCommand("./program > out.txt", ctx);
    expect(r.status).toBe("ok");
    expect(written).toEqual(["out.txt", "captured"]);
  });

  it("help returns the command list", async () => {
    const r = await dispatchCommand("help", makeCtx());
    expect(r.status).toBe("ok");
    const text = r.lines.join("\n").toLowerCase();
    expect(text).toContain("ls");
    expect(text).toContain("cat");
    expect(text).toContain("./program");
    expect(r.table).toBe(true);
  });

  // A phone's terminal is about 30 columns; the help rows wrapped mid-word.
  it("fits a help table to a narrow terminal at word breaks", () => {
    const rows = [
      "available commands:",
      "  ls -l                             list files with their sizes in bytes",
      "  ls                                list files",
    ];
    expect(fitTable(rows, 30)).toEqual([
      "available commands:",
      "  ls -l",
      "      list files with their",
      "      sizes in bytes",
      "  ls",
      "      list files",
    ]);
    // A terminal wide enough for a row leaves it alone.
    expect(fitTable(rows, 80)).toEqual(rows);
    for (const line of fitTable(rows, 30)) expect(line.length).toBeLessThanOrEqual(30);
  });

  it("unknown commands report 'command not found'", async () => {
    const r = await dispatchCommand("xyz", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines.join("\n").toLowerCase()).toContain("not found");
  });

  it("reset calls the reset hook", async () => {
    let called = false;
    const ctx = makeCtx({ reset: async () => { called = true; } });
    const r = await dispatchCommand("reset", ctx);
    expect(r.status).toBe("ok");
    expect(called).toBe(true);
  });

  it("gdb b <label> sets a breakpoint at the resolved address", async () => {
    const set: number[] = [];
    const ctx = makeCtx({
      resolveLabel: (l) => (l === "main" ? 0x400044 : null),
      setBreakpoint: async (addr) => { set.push(addr); return 1; },
    });
    const r = await dispatchCommand("gdb b main", ctx);
    expect(r.status).toBe("ok");
    expect(set).toEqual([0x400044]);
  });

  it("gdb p $x0 prints the register value in hex", async () => {
    const ctx = makeCtx({ readRegister: (n) => (n === "x0" ? 42n : null) });
    const r = await dispatchCommand("gdb p $x0", ctx);
    expect(r.status).toBe("ok");
    expect(r.lines.join("\n")).toContain("0x000000000000002a");
  });

  it("gdb info registers prints the x registers, sp, and pc", async () => {
    const ctx = makeCtx({
      readRegisters: () => ({
        x0: 0x1n,
        x1: 0x2n,
        sp: 0x80000000n,
        pc: 0x400000n,
      }),
    });
    const r = await dispatchCommand("gdb info registers", ctx);
    expect(r.status).toBe("ok");
    const text = r.lines.join("\n");
    expect(text).toContain("x0");
    expect(text).toContain("0x0000000000000001");
    expect(text).toContain("sp");
    expect(text).toContain("pc");
  });

  it("gdb si steps once", async () => {
    let steps = 0;
    const ctx = makeCtx({
      step: async () => { steps += 1; return { halted: false, line: 42 }; },
    });
    await dispatchCommand("gdb si", ctx);
    await dispatchCommand("gdb si", ctx);
    expect(steps).toBe(2);
  });

  it("gdb c continues until halt", async () => {
    let ran = false;
    const ctx = makeCtx({
      runUntilBreak: async () => { ran = true; return { halted: true, hit_breakpoint: false }; },
    });
    const r = await dispatchCommand("gdb c", ctx);
    expect(r.status).toBe("ok");
    expect(ran).toBe(true);
  });
});

describe("the course toolchain", () => {
  it("m4 expands a vfs file to stdout, or into a redirect target", async () => {
    const files = new Map([["calc.asm", "define(a, x19)\nmov a, 4\n"]]);
    const writes: Array<[string, string | Uint8Array]> = [];
    const ctx = makeCtx({
      readVfs: (p) => files.get(p),
      writeVfs: (p, b) => void writes.push([p, b]),
      m4Expand: async () => ({ success: true, text: "\nmov x19, 4\n" }),
    });
    const printed = await dispatchCommand("m4 calc.asm", ctx);
    expect(printed.status).toBe("ok");
    expect(printed.lines).toContain("mov x19, 4");

    const redirected = await dispatchCommand("m4 calc.asm > calc.s", ctx);
    expect(redirected.status).toBe("ok");
    expect(redirected.lines).toEqual([]);
    expect(writes).toEqual([["calc.s", "\nmov x19, 4\n"]]);
  });

  it("m4 asks for a WASM rebuild when the emulator build has no m4", async () => {
    const ctx = makeCtx({
      readVfs: () => "define(a, x19)\n",
      m4Expand: async () => null,
    });
    const r = await dispatchCommand("m4 calc.asm", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[0]).toMatch(/rebuild the WASM/);
  });

  it("m4 reports expansion errors with the file and line", async () => {
    const ctx = makeCtx({
      readVfs: () => "include(evil)\n",
      m4Expand: async () => ({ success: false, error: "unsupported m4 construct: include", error_line: 1 }),
    });
    const r = await dispatchCommand("m4 calc.asm", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("m4: calc.asm:1: unsupported m4 construct: include");
  });

  it("gcc assembles a .s file into a named executable that ./name runs", async () => {
    const files = new Map([["calc.s", "mov x0, 7\nsvc 0\n"]]);
    const built: DispatchContext["built"] = new Map();
    const ran: string[] = [];
    const ctx = makeCtx({
      readVfs: (p) => files.get(p),
      built,
      assembleSource: async () => ({ success: true, errors: [] }),
      runSource: async (source, args) => {
        ran.push(`${args.join(" ")}::${source}`);
        return { stdout: "7\n", stderr: "", exitCode: 0 };
      },
    });
    const build = await dispatchCommand("gcc calc.s -o calc", ctx);
    expect(build.status).toBe("ok");
    expect(build.lines).toEqual([]);
    expect(built.get("calc")?.files).toEqual([{ name: "calc.s", body: "mov x0, 7\nsvc 0\n" }]);

    const run = await dispatchCommand("./calc 1 2", ctx);
    expect(run.status).toBe("ok");
    expect(run.lines).toContain("7");
    expect(ran[0].startsWith("./calc 1 2::")).toBe(true);
  });

  it("gcc points a .asm file at the m4 step first, like the course flow", async () => {
    const ctx = makeCtx({ readVfs: () => "define(a, x19)\n" });
    const r = await dispatchCommand("gcc calc.asm -o calc", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[1]).toBe("  m4 calc.asm > calc.s");
  });

  it("gcc surfaces assembler errors gcc-style and registers nothing", async () => {
    const built: DispatchContext["built"] = new Map();
    const ctx = makeCtx({
      readVfs: () => "movq x0, 7\n",
      built,
      assembleSource: async () => ({ success: false, errors: ["line 1: unknown mnemonic `MOVQ`: check the spelling, or look it up in the instruction reference to see whether the playground implements it"] }),
    });
    const r = await dispatchCommand("gcc bad.s -o bad", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("bad.s: line 1: unknown mnemonic `MOVQ`: check the spelling, or look it up in the instruction reference to see whether the playground implements it");
    expect(built.size).toBe(0);
  });

  it("gcc prints the warning for a text after a `;` under its own messages", async () => {
    const note = "Line 1: the text after ; is only a comment here";
    const said = "p.s: line 1: the text after ; is only a comment here";
    for (const [errors, status, lines] of [[[], "ok", [said]], [["line 2: no"], "err", ["p.s: line 2: no", said]]] as const) {
      const ctx = makeCtx({
        readVfs: () => "nop ; one\n",
        compileSource: async () => ({ success: errors.length === 0, errors: [...errors], note, needs: [], offers: [] }),
      });
      expect(await dispatchCommand("gcc p.s", ctx)).toMatchObject({ status, lines });
    }
  });

  it.each(["&&", "||", "|", ";", "&"])("gcc says that a line holds one command when it meets a `%s`", async (joint) => {
    const built: DispatchContext["built"] = new Map();
    const ctx = makeCtx({ readVfs: () => "mov x0, 7\n", built });
    const said = `gcc: one command goes on a line here, without \`${joint}\`: type what comes after it on the next line`;
    expect(await dispatchCommand(`gcc a.s -o prod ${joint} ./prod`, ctx)).toEqual({ status: "err", lines: [said] });
    if (joint === ";") expect((await dispatchCommand("gcc a.s -o prod; ./prod", ctx)).lines).toEqual([said]);
    expect(built.size).toBe(0);
    // Quoted it is a name.
    await dispatchCommand(`gcc a.s -o "${joint}"`, ctx);
    expect([...built.keys()]).toEqual([joint]);
  });

  it("gcc defaults the output name to a.out", async () => {
    const built: DispatchContext["built"] = new Map();
    const ctx = makeCtx({
      readVfs: () => "mov x0, 0\n",
      built,
      assembleSource: async () => ({ success: true, errors: [] }),
    });
    await dispatchCommand("gcc prog.s", ctx);
    expect(built.has("a.out")).toBe(true);
  });

  it("running an unbuilt executable explains the gcc step", async () => {
    const r = await dispatchCommand("./ghost", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines[0]).toMatch(/gcc <file\.s> -o ghost/);
  });
});

// A Map-backed VFS context so multi-command chains observe each other's
// writes, the way the real pane does across a session.
function vfsCtx(seed: Record<string, string | Uint8Array>, over: Partial<DispatchContext> = {}) {
  const files = new Map(Object.entries(seed));
  const ctx = makeCtx({
    listVfs: () => [...files.keys()],
    readVfs: (p) => files.get(p),
    writeVfs: (p, b) => void files.set(p, b),
    deleteVfs: (p) => files.delete(p),
    ...over,
  });
  return { ctx, files };
}

describe("file command chains over one VFS", () => {
  it("cp, mv, rm compose: the copy survives, the original and intermediate do not", async () => {
    const { ctx, files } = vfsCtx({ "a.txt": "payload" });
    expect((await dispatchCommand("cp a.txt b.txt", ctx)).status).toBe("ok");
    expect((await dispatchCommand("mv b.txt c.txt", ctx)).status).toBe("ok");
    expect((await dispatchCommand("rm a.txt", ctx)).status).toBe("ok");
    const ls = await dispatchCommand("ls", ctx);
    expect(ls.lines).toEqual(["c.txt"]);
    expect(files.get("c.txt")).toBe("payload");
    const cat = await dispatchCommand("cat c.txt", ctx);
    expect(cat.lines).toEqual(["payload"]);
  });

  it("cp onto an existing name overwrites it", async () => {
    const { ctx, files } = vfsCtx({ "a.txt": "new", "b.txt": "old" });
    await dispatchCommand("cp a.txt b.txt", ctx);
    expect(files.get("b.txt")).toBe("new");
  });

  it("mv to the same name refuses like the real tool and keeps the file", async () => {
    const { ctx, files } = vfsCtx({ "a.txt": "body" });
    const r = await dispatchCommand("mv a.txt a.txt", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("mv: 'a.txt' and 'a.txt' are the same file");
    expect(files.get("a.txt")).toBe("body");
  });

  it("./out.txt is out.txt, the name a program's ./out.txt is kept under", async () => {
    const { ctx, files } = vfsCtx({ "out.txt": "3 rows", "./old.txt": "kept" });
    expect((await dispatchCommand("cat ./out.txt", ctx)).lines).toEqual(["3 rows"]);
    expect((await dispatchCommand("mv ./out.txt out.txt", ctx)).status).toBe("err");
    expect((await dispatchCommand("cp ./out.txt ./old.txt", ctx)).status).toBe("ok");
    expect(files.get("./old.txt")).toBe("3 rows");
    const run = vi.fn(async () => ({ stdout: "4 rows", stderr: "", exitCode: 0 }));
    await dispatchCommand("./program ./out.txt < ./out.txt > ./out.txt", { ...ctx, runProgram: run });
    expect(run).toHaveBeenCalledWith(["./program", "./out.txt"], "3 rows", undefined);
    expect(files.get("out.txt")).toBe("4 rows");
    expect((await dispatchCommand("rm ./out.txt", ctx)).status).toBe("ok");
    expect([...files.keys()]).toEqual(["./old.txt"]);
  });

  it("a file made as ./a.txt is a.txt to every later command", async () => {
    const { ctx, files } = vfsCtx({}, { runProgram: async () => ({ stdout: "4 rows", stderr: "", exitCode: 0 }) });
    await dispatchCommand("./program > ./a.txt", ctx);
    expect((await dispatchCommand("cat a.txt", ctx)).lines).toEqual(["4 rows"]);
    expect((await dispatchCommand("ls", ctx)).lines).toEqual(["a.txt"]);
    await dispatchCommand("mv a.txt ./b.txt", ctx);
    expect([...files.keys()]).toEqual(["b.txt"]);
  });

  it("cat a.txt reads what a program wrote to a.txt after cp x.txt ./a.txt", async () => {
    const machine = new Emulator();
    const staged = new Map<string, string | Uint8Array>();
    const upload = (body: string | Uint8Array, name: string) =>
      machine.upload_vfs_file(name, typeof body === "string" ? new TextEncoder().encode(body) : body);
    const ctx = makeCtx({
      listVfs: () => machine.list_vfs_files(),
      readVfs: (p) => (machine.list_vfs_files().includes(p) ? machine.read_vfs_file(p) : undefined),
      writeVfs: (p, b) => {
        staged.set(p, b);
        upload(b, p);
      },
      // As the pane does, a run starts the machine again and puts the pane's files back.
      runProgram: async () => {
        machine.assemble_and_load(`        .data
name:   .string "a.txt"
text:   .ascii  "new"
        .text
        .balign 4
        .global main
main:   mov     w0, -100
        ldr     x1, =name
        mov     w2, 01101               // O_WRONLY | O_CREAT | O_TRUNC
        mov     w3, 0644
        mov     x8, 56
        svc     0
        ldr     x1, =text
        mov     x2, 3
        mov     x8, 64
        svc     0
        mov     w0, 0
        mov     x8, 93
        svc     0
`);
        staged.forEach(upload);
        machine.run_until_break(1000);
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    });
    ctx.writeVfs("x.txt", "old");
    await dispatchCommand("cp x.txt ./a.txt", ctx);
    await dispatchCommand("./program", ctx);
    expect((await dispatchCommand("cat a.txt", ctx)).lines).toEqual(["new"]);
    expect((await dispatchCommand("cat ./a.txt", ctx)).lines).toEqual(["new"]);
  });

  // A double, whose bytes no text gives back.
  const DOUBLE = new Uint8Array([0x9a, 0x99, 0x99, 0x99, 0x99, 0x99, 0xb9, 0x3f]);

  it("cp and mv hand on the bytes of a file that is not text, and ls -l counts them", async () => {
    const { ctx, files } = vfsCtx({ "data.bin": DOUBLE });
    await dispatchCommand("cp data.bin two.bin", ctx);
    await dispatchCommand("mv two.bin three.bin", ctx);
    expect(files.get("three.bin")).toEqual(DOUBLE);
    expect((await dispatchCommand("ls -l", ctx)).lines).toEqual(["     8 bytes  data.bin", "     8 bytes  three.bin"]);
  });

  it("cat, m4 and gcc read a file's bytes as text, and gcc takes no empty file for one it would write over", async () => {
    const source = "\ufeffmain:   ret\n";
    const { ctx, files } = vfsCtx({ "a.s": new TextEncoder().encode(source), "a.out": new Uint8Array() });
    expect((await dispatchCommand("cat a.s", ctx)).lines).toEqual(["main:   ret", ""]);
    expect((await dispatchCommand("m4 a.s", ctx)).lines).toEqual(["main:   ret", ""]);
    expect(await dispatchCommand("gcc a.s", ctx)).toEqual({ status: "ok", lines: [] });
    expect(ctx.built.get("a.out")?.files).toEqual([{ name: "a.s", body: "main:   ret\n" }]);
    expect(files.has("a.out")).toBe(false);
  });

  it("says so when bytes that are not text go through < or >", async () => {
    const run = vi.fn(async () => ({ stdout: "\ufffd", stderr: "", exitCode: 0 }));
    const { ctx } = vfsCtx({ "data.bin": DOUBLE, "bom.txt": new Uint8Array([0xef, 0xbb, 0xbf, 0x37]) }, { runProgram: run });
    expect((await dispatchCommand("./program < data.bin", ctx)).lines[0]).toMatch(/^note: data\.bin is not text/);
    expect((await dispatchCommand("./program < bom.txt > out.bin", ctx)).lines).toEqual([
      expect.stringMatching(/^note: the program printed bytes that are not text.*out\.bin/),
      "[exit 0]",
    ]);
    // The mark is text, and one of the file's bytes.
    expect(run).toHaveBeenLastCalledWith(["./program"], "\ufeff7", undefined);
  });

  it("rm on a missing file reports an error", async () => {
    const { ctx } = vfsCtx({});
    const r = await dispatchCommand("rm ghost.txt", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("rm: ghost.txt: no such file in vfs");
  });

  it("rm removes each name it is given, and says which are not there", async () => {
    const { ctx, files } = vfsCtx({ "a.txt": "1", "b.txt": "2", "c.txt": "3", "-x": "4", "keep.txt": "5" });
    ctx.built.set("prog", { files: [], plain: null });
    expect(await dispatchCommand("rm a.txt nope b.txt prog ./gone c.txt ./-x", ctx)).toEqual({
      status: "err",
      lines: ["rm: nope: no such file in vfs", "rm: gone: no such file in vfs"],
    });
    expect([[...files.keys()], ctx.built.size]).toEqual([["keep.txt"], 0]);
    expect(await dispatchCommand("rm -f nope keep.txt", ctx)).toEqual({ status: "ok", lines: [] });
    expect(files.size).toBe(0);
    expect(await dispatchCommand("rm -f", ctx)).toEqual({ status: "ok", lines: [] });
  });

  it("a * in a name stands for the files that fit it, for rm, cat and ls too", async () => {
    const { ctx, files } = vfsCtx({ "a.o": "1", "b.o": "2", "b.s": "3" });
    expect((await dispatchCommand("ls *.o", ctx)).lines).toEqual(["a.o", "b.o"]);
    expect((await dispatchCommand("cat b.*", ctx)).lines).toEqual(["23"]);
    expect((await dispatchCommand("rm *.o", ctx)).status).toBe("ok");
    expect([...files.keys()]).toEqual(["b.s"]);
    expect((await dispatchCommand("rm *.o", ctx)).lines).toEqual(["rm: *.o: no such file in vfs"]);
  });

  it("a * takes nothing out of a folder that the name does not name", async () => {
    const { ctx, files } = vfsCtx({ "lab.s": "1", "backup/lab.s": "2", "backup/old/lab.s": "3", "out/a.txt": "4" });
    await dispatchCommand("rm *.s", ctx);
    expect([...files.keys()]).toEqual(["backup/lab.s", "backup/old/lab.s", "out/a.txt"]);
    await dispatchCommand("rm *", ctx);
    expect(files.size).toBe(3);
    files.set("backup/.keep.s", "5");
    await dispatchCommand("rm backup/*", ctx);
    expect([...files.keys()]).toEqual(["backup/old/lab.s", "out/a.txt", "backup/.keep.s"]);
    expect((await dispatchCommand("ls backup/.*", ctx)).lines).toEqual(["backup/.keep.s"]);
  });

  it("cat prints its files one after the other, and goes on after one that is not there", async () => {
    const { ctx } = vfsCtx({ "a.txt": "1\n2\n", "b.txt": "3" });
    ctx.built.set("prog", { files: [], plain: null });
    expect((await dispatchCommand("cat a.txt b.txt", ctx)).lines).toEqual(["1", "2", "3"]);
    expect(await dispatchCommand("cat a.txt nope prog b.txt", ctx)).toEqual({
      status: "err",
      lines: ["1", "2", "cat: nope: no such file in vfs", "cat: prog: is machine code, not text", "3"],
    });
  });

  it("ls takes names, folders and -a, and says what is not there", async () => {
    const { ctx } = vfsCtx({ "a.txt": "1", "b.txt": "22", "out/c.txt": "333" });
    expect(await dispatchCommand("ls b.txt nope", ctx)).toEqual({ status: "err", lines: ["ls: nope: no such file in vfs", "b.txt"] });
    for (const folder of ["out", "out/", "./out"]) expect((await dispatchCommand(`ls ${folder}`, ctx)).lines).toEqual(["out/c.txt"]);
    for (const all of ["ls .", "ls ./", "ls -a"]) expect((await dispatchCommand(all, ctx)).lines).toHaveLength(3);
    for (const long of ["-la", "-lh"]) expect((await dispatchCommand(`ls ${long} b.txt`, ctx)).lines).toEqual(["     2 bytes  b.txt"]);
    expect((await dispatchCommand("ls -1", ctx)).lines).toHaveLength(3);
  });

  // Each of these did a part of its line and dropped the rest without a word.
  it.each([
    ["cp a b c", "cp: one file at a time here: cp <src> <dst>"],
    ["mv a b c", "mv: one file at a time here: mv <old> <new>"],
    ["m4 a b > c", "m4: one file at a time here: m4 <file> [> out.s]"],
    ["cp -r a c", "cp: there is no option -r here"],
    ["rm -r a", "rm: there is no option -r here"],
    ["cat -n a", "cat: there is no option -n here"],
    ["ls -t", "ls: there is no option -t here"],
    ["rm a && cat b", "rm: one command goes on a line here, without `&&`: type what comes after it on the next line"],
    ["m4 a > c && gcc c", "m4: one command goes on a line here, without `&&`: type what comes after it on the next line"],
    ["cat a; rm b", "cat: one command goes on a line here, without `;`: type what comes after it on the next line"],
    ["m4 a > c; gcc c", "m4: one command goes on a line here, without `;`: type what comes after it on the next line"],
    ["cat a > c", "cat: > keeps what a program or m4 prints, and nothing else here. c is not written"],
    ["upload a", "upload: does not take 'a'"],
    ["clear a", "clear: does not take 'a'"],
    ["reset a", "reset: does not take 'a'"],
    ["gdb finish 2", "gdb: finish does not take '2' here"],
    ["gdb c 2", "gdb: c does not take '2' here"],
    ["gdb b main top", "gdb: b main does not take 'top' here"],
    ["gdb p $x0 $x1", "gdb: p $x0 does not take '$x1' here"],
    ["gdb info registers x0", "gdb: info registers does not take 'x0' here"],
    ["gdb x/2gx $sp 4", "gdb: x/2gx $sp does not take '4' here"],
  ])("%s says what is not done, and does nothing", async (line, said) => {
    const { ctx, files } = vfsCtx({ a: "1", b: "2" }, { reset: vi.fn(), step: vi.fn(), runUntilBreak: vi.fn() });
    expect(await dispatchCommand(line, ctx)).toEqual({ status: "err", lines: [said] });
    expect(Object.fromEntries(files)).toEqual({ a: "1", b: "2" });
    for (const act of [ctx.reset, ctx.step, ctx.runUntilBreak]) expect(act).not.toHaveBeenCalled();
  });

  it("cp, mv, rm, and cat report missing operands as usage errors", async () => {
    const { ctx } = vfsCtx({});
    expect((await dispatchCommand("cp only-src", ctx)).lines[0]).toBe("cp: usage: cp <src> <dst>");
    expect((await dispatchCommand("mv only-old", ctx)).lines[0]).toBe("mv: usage: mv <old> <new>");
    expect((await dispatchCommand("rm", ctx)).lines[0]).toBe("rm: missing operand");
    expect((await dispatchCommand("cat", ctx)).lines[0]).toBe("cat: missing operand");
  });

  it("quoted names carry spaces through the tokenizer", async () => {
    const { ctx, files } = vfsCtx({ "my notes.txt": "spaced" });
    const cat = await dispatchCommand('cat "my notes.txt"', ctx);
    expect(cat.status).toBe("ok");
    expect(cat.lines).toEqual(["spaced"]);
    await dispatchCommand('cp "my notes.txt" "my copy.txt"', ctx);
    expect(files.get("my copy.txt")).toBe("spaced");
  });
});

describe("redirection semantics", () => {
  it("takes the name in one word with the sign, as a shell does", () => {
    expect(parseCommandLine("m4 a.asm >b.s")).toMatchObject({ args: ["a.asm"], stdoutTo: "b.s" });
    expect(parseCommandLine("./prog x <in.txt >out.txt")).toMatchObject({ args: ["x"], stdinFrom: "in.txt", stdoutTo: "out.txt" });
    const words = ["a>b", ">>", "d", ">&2", "<-", ">|o"];
    expect(parseCommandLine(`./prog '>b' \\>c ${words.join(" ")}`)).toMatchObject({ args: [">b", ">c", ...words], stdoutTo: undefined });
  });

  it("reading and writing the same file overwrites it after the run", async () => {
    const { ctx, files } = vfsCtx(
      { "notes.txt": "before" },
      {
        runProgram: async (_args, stdin) => ({
          stdout: `got:${stdin}`,
          stderr: "",
          exitCode: 0,
        }),
      },
    );
    const r = await dispatchCommand("./program < notes.txt > notes.txt", ctx);
    expect(r.status).toBe("ok");
    // stdin was read before the run, then stdout replaced the file.
    expect(files.get("notes.txt")).toBe("got:before");
    expect(r.lines).toEqual(["[exit 0]"]);
  });

  it("a slash in the target is just a flat VFS name, not a directory", async () => {
    const { ctx, files } = vfsCtx(
      {},
      { runProgram: async () => ({ stdout: "x", stderr: "", exitCode: 0 }) },
    );
    const r = await dispatchCommand("./program > out/run.txt", ctx);
    expect(r.status).toBe("ok");
    expect(files.get("out/run.txt")).toBe("x");
  });

  it("a quoted > stays a literal argument, like a real shell", () => {
    const r = parseCommandLine('cat ">" out.txt');
    expect(r.cmd).toBe("cat");
    expect(r.args).toEqual([">", "out.txt"]);
    expect(r.stdoutTo).toBeUndefined();
  });

  it("an escaped \\> stays literal while a bare > still redirects", () => {
    const r = parseCommandLine("./prog \\> literal > out.txt");
    expect(r.args).toEqual([">", "literal"]);
    expect(r.stdoutTo).toBe("out.txt");
  });

  it("a trailing < or > with no operand stays a positional token", () => {
    const r = parseCommandLine("./prog <");
    expect(r.stdinFrom).toBeUndefined();
    expect(r.args).toEqual(["<"]);
    const r2 = parseCommandLine("./prog >");
    expect(r2.stdoutTo).toBeUndefined();
    expect(r2.args).toEqual([">"]);
  });

  it("stdin redirect from a missing file fails before the program runs", async () => {
    let ran = false;
    const { ctx } = vfsCtx(
      {},
      {
        runProgram: async () => {
          ran = true;
          return { stdout: "", stderr: "", exitCode: 0 };
        },
      },
    );
    const r = await dispatchCommand("./program < ghost.txt", ctx);
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("./program: ghost.txt: no such file in vfs");
    expect(ran).toBe(false);
  });
});

describe("run result surfacing", () => {
  it("a nonzero exit marks the command failed and prints the exit line", async () => {
    const ctx = makeCtx({
      runProgram: async () => ({ stdout: "partial\n", stderr: "", exitCode: 3 }),
    });
    const r = await dispatchCommand("./program", ctx);
    expect(r.status).toBe("err");
    expect(r.exitCode).toBe(3);
    expect(r.lines[r.lines.length - 1]).toBe("[exit 3]");
  });

  it("stderr lines are prefixed so they read apart from stdout", async () => {
    const ctx = makeCtx({
      runProgram: async () => ({ stdout: "out\n", stderr: "boom", exitCode: 1 }),
    });
    const r = await dispatchCommand("./program", ctx);
    expect(r.lines).toContain("stderr: boom");
  });

  it("an empty command line dispatches to a silent ok", async () => {
    const r = await dispatchCommand("   ", makeCtx());
    expect(r).toEqual({ status: "ok", lines: [] });
  });

  it("upload asks the pane to open the host file picker", async () => {
    const r = await dispatchCommand("upload", makeCtx());
    expect(r.status).toBe("ok");
    expect(r.lines[0]).toBe("upload: launching host file picker...");
  });
});

describe("gdb-lite edges", () => {
  it("gdb p reads $sp and $pc through the register hook", async () => {
    const ctx = makeCtx({
      readRegister: (n) => (n === "sp" ? 0x7ffffff0n : n === "pc" ? 0x400008n : null),
    });
    const sp = await dispatchCommand("gdb p $sp", ctx);
    expect(sp.status).toBe("ok");
    expect(sp.lines).toEqual(["$sp = 0x000000007ffffff0"]);
    const pc = await dispatchCommand("gdb p $pc", ctx);
    expect(pc.lines).toEqual(["$pc = 0x0000000000400008"]);
  });

  it("gdb p normalizes an uppercase operand to the lowercase register", async () => {
    const ctx = makeCtx({ readRegister: (n) => (n === "x0" ? 1n : null) });
    const r = await dispatchCommand("gdb p $X0", ctx);
    expect(r.status).toBe("ok");
    expect(r.lines).toEqual(["$x0 = 0x0000000000000001"]);
  });

  it("gdb p without a $ operand explains the syntax", async () => {
    const r = await dispatchCommand("gdb p x0", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("gdb: p needs $reg, e.g. p $x0");
  });

  it("gdb p on an unknown register names it", async () => {
    const r = await dispatchCommand("gdb p $q9", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("gdb: unknown register $q9");
  });

  it("gdb b without a label, and with an unresolvable label, both fail clearly", async () => {
    const noLabel = await dispatchCommand("gdb b", makeCtx());
    expect(noLabel.status).toBe("err");
    expect(noLabel.lines[0]).toBe("gdb: b needs a label");
    const unknown = await dispatchCommand("gdb b nowhere", makeCtx());
    expect(unknown.status).toBe("err");
    expect(unknown.lines[0]).toBe("gdb: unknown label 'nowhere'");
  });

  it("gdb b echoes the breakpoint's number, the resolved address and the label", async () => {
    // gdb: "Breakpoint 2 at 0x4007b8".
    const ctx = makeCtx({ resolveLabel: (l) => (l === "loop" ? 0x400014 : null), setBreakpoint: async () => 2 });
    const r = await dispatchCommand("gdb b loop", ctx);
    expect(r.lines).toEqual(["breakpoint 2 at 0x0000000000400014 (loop)"]);
  });

  it("gdb delete N deletes that breakpoint and prints nothing, as gdb does", async () => {
    const deleteBreakpoints = vi.fn(async () => true);
    expect(await dispatchCommand("gdb delete 2", makeCtx({ deleteBreakpoints }))).toEqual({ status: "ok", lines: [] });
    expect(deleteBreakpoints).toHaveBeenCalledWith(2);
  });

  it("gdb delete with no number deletes every breakpoint", async () => {
    const deleteBreakpoints = vi.fn(async () => true);
    expect(await dispatchCommand("gdb delete", makeCtx({ deleteBreakpoints }))).toEqual({ status: "ok", lines: [] });
    expect(deleteBreakpoints).toHaveBeenCalledWith();
  });

  it("gdb delete says gdb's words for a number it does not have", async () => {
    // gdb: "No breakpoint number 7."
    const r = await dispatchCommand("gdb delete 7", makeCtx({ deleteBreakpoints: async () => false }));
    expect(r).toEqual({ status: "err", lines: ["gdb: no breakpoint number 7"] });
  });

  it("gdb delete takes every number it is given and names the ones it cannot delete", async () => {
    // gdb: "delete 1 2" deletes both.
    const deleteBreakpoints = vi.fn(async (n?: number) => n !== 7);
    const r = await dispatchCommand("gdb delete 1 7 0 2", makeCtx({ deleteBreakpoints }));
    expect(r).toEqual({ status: "err", lines: ["gdb: no breakpoint number 7", "gdb: bad breakpoint number '0'"] });
    expect(deleteBreakpoints.mock.calls).toEqual([[1], [7], [2]]);
  });

  it("gdb delete takes plain decimal numbers left to right and stops at any other token", async () => {
    // Each row: the tokens, what gdb-lite says, and the numbers it asks to delete
    // (breakpoint 7 does not exist).
    const rows: [string, string, number[]][] = [
      ["4 abc", "gdb: bad breakpoint number 'abc'", [4]],
      ["4 abc 2", "gdb: bad breakpoint number 'abc'", [4]],
      ["abc 4", "gdb: bad breakpoint number 'abc'", []],
      ["-1 2", "gdb: bad breakpoint number '-1'", []],
      ["2 -1", "gdb: bad breakpoint number '-1'", [2]],
      ["1 -3", "gdb: bad breakpoint number '-3'", [1]],
      ["1-3", "gdb: bad breakpoint number '1-3'", []],
      ["02 3", "gdb: bad breakpoint number '02'", []],
      ["0x2 3", "gdb: bad breakpoint number '0x2'", []],
      ["2abc 3", "gdb: bad breakpoint number '2abc'", []],
      ["00 2", "gdb: bad breakpoint number '00'", []],
      ["0 2", "gdb: bad breakpoint number '0'", [2]],
      ["7 2", "gdb: no breakpoint number 7", [7, 2]],
    ];
    for (const [tokens, said, asked] of rows) {
      const deleteBreakpoints = vi.fn(async (n?: number) => n !== 7);
      expect(await dispatchCommand(`gdb delete ${tokens}`, makeCtx({ deleteBreakpoints }))).toEqual({
        status: "err",
        lines: [said],
      });
      expect(deleteBreakpoints.mock.calls.map(([n]) => n)).toEqual(asked);
    }
  });

  it("the first gdb command after an assemble names the breakpoints it could not set again", async () => {
    // gdb: 'Error in re-setting breakpoint 1: Function "quit" not defined.'
    const unsetBreakpoints = (): [number, string][] => [[1, "quit"]];
    const r = await dispatchCommand("gdb info breakpoints", makeCtx({ unsetBreakpoints }));
    expect(r.lines).toEqual(["gdb: error in re-setting breakpoint 1: unknown label 'quit'", "no breakpoints"]);
  });

  it("gdb delete refuses what is not a breakpoint number before deleting anything", async () => {
    // gdb: "warning: bad breakpoint number at or near '0'".
    const deleteBreakpoints = vi.fn(async () => true);
    for (const n of ["0", "-1", "abc", "1.5"]) {
      expect(await dispatchCommand(`gdb delete ${n}`, makeCtx({ deleteBreakpoints }))).toEqual({
        status: "err",
        lines: [`gdb: bad breakpoint number '${n}'`],
      });
    }
    expect(deleteBreakpoints).not.toHaveBeenCalled();
  });

  it("gdb info breakpoints lists each number, its address and label, pending where the label is gone", async () => {
    const ctx = makeCtx({
      breakpoints: () => [
        [1, "quit"],
        [3, "gone"],
      ],
      resolveLabel: (l) => (l === "quit" ? 0x400000 : null),
    });
    expect((await dispatchCommand("gdb info breakpoints", ctx)).lines).toEqual([
      "Num  Address             What",
      "1    0x0000000000400000  quit",
      "3    pending             gone",
    ]);
  });

  it("gdb info breakpoints says when there are none", async () => {
    expect(await dispatchCommand("gdb info breakpoints", makeCtx())).toEqual({ status: "ok", lines: ["no breakpoints"] });
  });

  it("gdb x/2i $pc prints two little-endian words from memory", async () => {
    // Bytes seeded little-endian: word0 = 0xd2800020, word1 = 0xd65f03c0.
    const ctx = makeCtx({
      pcAddress: () => 0x400000,
      readMemory: async (addr, len) => {
        expect(addr).toBe(0x400000);
        expect(len).toBe(8);
        return new Uint8Array([0x20, 0x00, 0x80, 0xd2, 0xc0, 0x03, 0x5f, 0xd6]);
      },
    });
    const r = await dispatchCommand("gdb x/2i $pc", ctx);
    expect(r.status).toBe("ok");
    expect(r.lines).toEqual([
      "0x0000000000400000  0xd2800020",
      "0x0000000000400004  0xd65f03c0",
    ]);
  });

  it("gdb x without an address operand explains the syntax", async () => {
    const r = await dispatchCommand("gdb x/4i pc", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("gdb: x needs an address, e.g. x/8i $pc");
  });

  // bt prints the real call stack now (gdb-frames.test.ts); with no
  // program there is none to print.
  it("gdb bt and info frame ask for a program when there is none", async () => {
    expect(await dispatchCommand("gdb bt", makeCtx())).toEqual({
      status: "err",
      lines: ["gdb: bt needs an assembled program"],
    });
    expect((await dispatchCommand("gdb info frame", makeCtx())).lines).toEqual([
      "gdb: info frame needs an assembled program",
    ]);
  });

  it("gdb rejects an unknown subcommand by name", async () => {
    const r = await dispatchCommand("gdb frobnicate", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("gdb: unknown subcommand 'frobnicate'");
  });
});

describe("toolchain edges", () => {
  it("as is an alias for gcc, sharing its diagnostics", async () => {
    const r = await dispatchCommand("as", makeCtx());
    expect(r.status).toBe("err");
    expect(r.lines[0]).toBe("as: no input files");
  });

  it.each([
    ["gcc x.s -o ./x3", "x3", "./x3"],
    ["gcc x.s -o ././x3", "x3", "./x3"],
    ["gcc x.s -o ./x3", "x3", "././x3"],
    ["gcc x.s -o x3", "x3", ".//x3"],
    ["gcc -o ./x3 ./x.s", "x3", "./x3"],
    ["gcc x.s -o x3", "x3", "./x3"],
    ["gcc x.s -ox3", "x3", "./x3"],
    ["gcc x.s", "a.out", "./a.out"],
    ["gcc x.s -o ../x3", "../x3", "./../x3"],
  ])("%s builds %s, which %s runs", async (line, name, run) => {
    const { ctx, files } = vfsCtx({ "x.s": "ret\n" }, { runSource: async (source) => ({ stdout: source, stderr: "", exitCode: 0 }) });
    expect(await dispatchCommand(line, ctx)).toEqual({ status: "ok", lines: [] });
    expect([...ctx.built.keys()]).toEqual([name]);
    expect((await dispatchCommand(run, ctx)).lines).toEqual(["ret", "[exit 0]"]);
    expect([...files]).toEqual([["x.s", "ret\n"]]);
  });

  it("gcc -o ./x3 builds x3 beside a file saved earlier as ./x3", async () => {
    const { ctx, files } = vfsCtx({ "x.s": "ret\n", "./x3": "kept" });
    await dispatchCommand("gcc x.s -o ./x3", ctx);
    expect((await dispatchCommand("./x3", ctx)).lines).toEqual(["[exit 0]"]);
    expect(files.get("./x3")).toBe("kept");
  });

  it("././program is ./program, the editor's program", async () => {
    const runProgram = vi.fn(async () => ({ stdout: "", stderr: "", exitCode: 0 }));
    expect((await dispatchCommand("././program 5", makeCtx({ runProgram }))).status).toBe("ok");
    expect(runProgram).toHaveBeenCalledWith(["./program", "5"], undefined, undefined);
  });

  it("m4 without an operand and with a missing file both fail clearly", async () => {
    const noOperand = await dispatchCommand("m4", makeCtx());
    expect(noOperand.status).toBe("err");
    expect(noOperand.lines[0]).toBe("m4: usage: m4 <file> [> out.s]");
    const missing = await dispatchCommand("m4 ghost.asm", makeCtx());
    expect(missing.status).toBe("err");
    expect(missing.lines[0]).toBe("m4: ghost.asm: no such file in vfs");
  });
});

// gdb's next and step on a -g build: one source line, over a call or into it,
// with gdb's repeat count. The hub runs the lines and says why it stopped.
describe("gdb n and s", () => {
  const stepper = (said: string | null = null) => {
    const runUntil = vi.fn(async () => said);
    const step = vi.fn(async () => ({ halted: false, line: null }));
    const ctx = makeCtx({ runUntil, step, lineLabel: (addr) => (addr === 0x400008 ? "line 26" : null), pcAddress: () => 0x400008 });
    return { ctx, runUntil, step };
  };

  it("ask the hub for one line, n over a call and s into one, and leave si one instruction", async () => {
    const { ctx, runUntil, step } = stepper();
    for (const command of ["gdb n", "gdb s", "gdb si"]) {
      expect(await dispatchCommand(command, ctx)).toEqual({ status: "ok", lines: [] });
    }
    expect(runUntil.mock.calls).toEqual([["next", 1], ["step", 1]]);
    expect(step).toHaveBeenCalledTimes(1);
  });

  it("pass a count of lines on to the hub", async () => {
    const { ctx, runUntil } = stepper();
    for (const command of ["gdb n 3", "gdb s 6", "gdb n 007"]) await dispatchCommand(command, ctx);
    expect(runUntil.mock.calls).toEqual([["next", 3], ["step", 6], ["next", 7]]);
  });

  it("print where the hub stopped, an exit or a breakpoint included", async () => {
    for (const said of ["reached line 27", "the program exited with code 0", "stopped at the breakpoint on line 18"]) {
      expect(await dispatchCommand("gdb n 5", stepper(said).ctx)).toEqual({ status: "ok", lines: [said] });
    }
    // A card marks its code with backticks, which the pane would show as they are.
    const card = stepper("show called out with `bl print_n` on line 28 before saving lr").ctx;
    expect((await dispatchCommand("gdb s", card)).lines).toEqual([
      "show called out with bl print_n on line 28 before saving lr",
    ]);
  });

  it("stay put on a count of 0 or less and say where, as gdb does", async () => {
    const { ctx, runUntil, step } = stepper();
    for (const command of ["gdb n 0", "gdb s 0", "gdb n -1"]) {
      expect(await dispatchCommand(command, ctx)).toEqual({ status: "ok", lines: ["at line 26"] });
    }
    expect(runUntil).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
  });

  it("refuse a count that is not a whole number, and do not move", async () => {
    const { ctx, runUntil, step } = stepper();
    expect(await dispatchCommand("gdb n abc", ctx)).toEqual({
      status: "err",
      lines: ["gdb: n takes a number of lines, such as n 3, not 'abc'"],
    });
    expect((await dispatchCommand("gdb n 1+1", ctx)).lines).toEqual([
      "gdb: n takes a number of lines, such as n 3, not '1+1'",
    ]);
    expect((await dispatchCommand("gdb s 1 2", ctx)).lines).toEqual([
      "gdb: s takes a number of lines, such as s 3, not '1 2'",
    ]);
    expect(runUntil).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
  });

  // Without a count si and ni are the Step and Step over buttons.
  it("give si and ni a count of instructions too, and answer a bad one", async () => {
    const { ctx, runUntil, step } = stepper("reached line 27");
    for (const command of ["gdb si 5", "gdb ni 3", "gdb si 1"]) {
      expect(await dispatchCommand(command, ctx)).toEqual({ status: "ok", lines: ["reached line 27"] });
    }
    expect(runUntil.mock.calls).toEqual([["instruction", 5], ["over", 3], ["instruction", 1]]);
    for (const command of ["gdb si 0", "gdb si -2", "gdb ni 0"]) {
      expect(await dispatchCommand(command, ctx)).toEqual({ status: "ok", lines: ["at line 26"] });
    }
    for (const [command, count] of [["si", "x"], ["si", "5 6"], ["ni", "1.5"]]) {
      expect(await dispatchCommand(`gdb ${command} ${count}`, ctx)).toEqual({
        status: "err",
        lines: [`gdb: ${command} takes a number of instructions, such as ${command} 3, not '${count}'`],
      });
    }
    expect(runUntil).toHaveBeenCalledTimes(3);
    expect(step).not.toHaveBeenCalled();
  });

  it("keep the -g note's build line for gcc alone, and drop it for the editor's program", async () => {
    const build: GdbBuild = { plain: null, noted: false };
    const ctx = makeCtx({ gdbBuild: () => build, readVfs: () => "ret\n" });
    await dispatchCommand("as prog.s -o prog", ctx);
    expect(build.plain).toBeNull();
    await dispatchCommand("gcc -ggdb prog.s -o prog", ctx);
    expect(build.plain).toBeNull();
    // The line to type on the server: their own, with -g in place of any -g flag.
    await dispatchCommand("gcc -g -g0 prog.s -o prog", ctx);
    expect(build.plain).toBe("gcc -g prog.s -o prog");
    await dispatchCommand("./program", ctx);
    expect(build.plain).toBeNull();
    expect((await dispatchCommand("gdb n", ctx)).lines).toEqual([]);
    expect(build.noted).toBe(false);
  });
});
