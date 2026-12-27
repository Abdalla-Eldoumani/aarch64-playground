// gcc and as in the terminal, on the real assembler. What each line makes, says
// and leaves was read off gcc 13 and GNU as 2.42 for AArch64 on the same files.
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { semicolonWarning } from "@/lib/emulator/semicolon-note";
import { placeLines, type Workspace } from "@/lib/playground/file-map";
import { dispatchCommand, parseCommandLine, type DispatchContext, type GdbBuild } from "@/lib/terminal/dispatch";
import type { AssembleResultPayload } from "@/lib/worker/protocol";

const { Emulator } = createRequire(import.meta.url)(
  path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
) as typeof import("@/lib/wasm-node/aarch64_emulator");
const machine = new Emulator();
afterAll(() => machine.free());

/** A home directory and the machine behind it, as the pane sees them. */
function session(seed: Record<string, string>) {
  const vfs = new Map(Object.entries(seed));
  const note: GdbBuild = { plain: null, noted: false };
  /** What was assembled last, or null when the machine holds no program. */
  let loaded: string | null = null;
  /** How often a source went through the assembler. */
  let looks = 0;
  const verdict = ({ success, error, error_line, semicolons }: AssembleResultPayload, workspace?: Workspace) => {
    looks++;
    const said = placeLines(error ?? "", workspace);
    return { success, errors: success ? [] : [error_line ? `line ${error_line}: ${said}` : said], semicolons };
  };
  const compileSource = async (source: string, workspace: Workspace) => {
    const result: AssembleResultPayload = machine.try_build(source, true);
    const { needs = [], offers = [] } = result;
    return { ...verdict(result, workspace), needs, offers };
  };
  const assembleSource = async (source: string, workspace?: Workspace): ReturnType<DispatchContext["assembleSource"]> => {
    loaded = null;
    if (!source.trim()) return { success: false, errors: ["no instructions to assemble"] };
    const result = verdict(machine.assemble_and_load(source), workspace);
    if (result.success) loaded = source;
    return result;
  };
  const ctx = {
    listVfs: () => [...vfs.keys()],
    readVfs: (name: string) => vfs.get(name),
    writeVfs: (name: string, body: string) => {
      vfs.set(name, body);
      ctx.built.delete(name);
    },
    deleteVfs: (name: string) => vfs.delete(name),
    built: new Map(),
    gdbBuild: () => note,
    compileSource,
    assembleSource,
    semicolonNote: async (...asked: Parameters<typeof semicolonWarning>) => semicolonWarning(...asked).note,
    runSource: async (source: string, _args: string[], _stdin?: string, _io?: unknown, workspace?: Workspace) => {
      await assembleSource(source, workspace);
      machine.run_until_break(10_000);
      return { stdout: machine.take_stdout(), stderr: "", exitCode: Number(machine.get_exit_code()) };
    },
  } as unknown as DispatchContext;
  /** Types the lines one after the other: what each printed. */
  const type = async (...lines: string[]) => {
    const said = [];
    for (const line of lines) said.push((await dispatchCommand(line, ctx)).lines);
    return said;
  };
  return { ctx, vfs, note, type, loaded: () => loaded, looks: () => looks };
}

const fn = (name: string, body: string) => `        .text\n        .balign 4\n        .global ${name}\n${name}:\n${body}`;
const program = (text: string, body = "") =>
  fn(
    "main",
    `        stp     x29, x30, [sp, -16]!\n        mov     x29, sp\n${body}        ldr     x0, =fmt\n` +
      `        bl      printf\n        mov     w0, 0\n        ldp     x29, x30, [sp], 16\n        ret\n` +
      `        .data\nfmt:    .string "${text}\\n"\n`,
  );
const X = program("I am x");
const Y = program("I am y");
// `bl twice` is on line 8.
const MAIN = program("twice 21 is %d", "        mov     w0, 21\n        bl      twice\n        mov     w1, w0\n");
const TWICE = fn("twice", "        add     w0, w0, w0\n        ret\n");
// `movq` is on line 5.
const BAD = fn("main", "        movq    x0, 1\n        ret\n");
const NO_MAIN = TWICE;
const PAIR = { "main.s": MAIN, "twice.s": TWICE };
const RAN = ["twice 21 is 42", "[exit 0]"];

describe("the ways to build a program of two files", () => {
  it.each([
    ["both sources", ["gcc main.s twice.s -o prog"]],
    ["the helper first", ["gcc twice.s main.s -o prog"]],
    ["gcc -c on each", ["gcc -c main.s", "gcc -c twice.s", "gcc main.o twice.o -o prog"]],
    ["gcc -c on both", ["gcc -c main.s twice.s", "gcc main.o twice.o -o prog"]],
    ["as on each", ["as main.s -o main.o", "as twice.s -o twice.o", "gcc main.o twice.o -o prog"]],
    ["as on both, which is one object file", ["as main.s twice.s -o both.o", "gcc both.o -o prog"]],
    ["a source and an object file", ["gcc -c twice.s", "gcc main.s twice.o -o prog"]],
    ["wildcards", ["gcc -c *.s", "gcc *.o -o prog"]],
    ["the output first, and joined to -o", ["gcc -oprog main.s twice.s"]],
    ["options with a word of their own", ["gcc -I . main.s twice.s -L lib -o prog -l m"]],
    ["a comment copied along", ["gcc main.s twice.s -o prog     # assemble both files and link them"]],
  ])("%s", async (_, lines) => {
    const { type } = session(PAIR);
    expect(await type(...lines, "./prog")).toEqual([...lines.map(() => []), RAN]);
  });
});

it("a program runs with its files beside it, so a fault can name one", async () => {
  const { ctx, type } = session(PAIR);
  const run = vi.spyOn(ctx, "runSource");
  await type("gcc main.s twice.s -o prog", "./prog", "gcc -c main.s", "as main.s twice.s -o one.o", "gcc one.o -o one", "./one");
  const extras = [{ name: "main.s", body: MAIN }, { name: "twice.s", body: TWICE }];
  expect(run.mock.calls.map((call) => call[4])).toEqual([{ main: "", extras }, { main: "", extras }]);
});

describe("what a command makes", () => {
  it("is listed, by its kind, beside the files", async () => {
    const { type } = session({ "x.s": X });
    await type("gcc -c x.s", "gcc x.o", "as x.s -o y.o", "gcc x.s -o ./x3");
    expect(await type("ls", "ls -l")).toEqual([
      ["a.out", "x.o", "x.s", "x3", "y.o"],
      ["  executable  a.out", "      object  x.o", `   ${X.length} bytes  x.s`, "  executable  x3", "      object  y.o"],
    ]);
    expect(await type("./x3", ".//x3")).toEqual([["I am x", "[exit 0]"], ["I am x", "[exit 0]"]]);
  });

  it("keeps the source as it read then, until it is made again", async () => {
    const { type } = session({ "x.s": X, "y.s": Y });
    await type("gcc -c x.s", "cp y.s x.s", "gcc x.o -o x");
    expect(await type("./x")).toEqual([["I am x", "[exit 0]"]]);
    await type("gcc -c x.s", "gcc x.o -o x");
    expect(await type("./x")).toEqual([["I am y", "[exit 0]"]]);
  });

  it("keeps two programs apart, and the last one linked under a name", async () => {
    const { type } = session({ "x.s": X, "y.s": Y });
    await type("gcc x.s -o x", "gcc y.s -o y");
    expect((await type("./x", "./y", "./x")).map(([first]) => first)).toEqual(["I am x", "I am y", "I am x"]);
    await type("gcc y.s -o x");
    expect((await type("./x"))[0][0]).toBe("I am y");
  });

  it("is copied, moved and removed like a file", async () => {
    const { ctx, type } = session({ "x.s": X });
    await type("gcc -c x.s", "gcc x.o -o x", "mv x z", "cp z w", "mv x.o y.o");
    expect(await type("ls", "./w", "gcc y.o -o v", "rm y.o", "gcc y.o -o v")).toEqual([
      ["w", "x.s", "y.o", "z"],
      ["I am x", "[exit 0]"],
      [],
      [],
      ["gcc: y.o: no such file in vfs"],
    ]);
    // v went with its failed link.
    expect([...ctx.built.keys()].sort()).toEqual(["w", "z"]);
  });

  it("leaves the machine as it is after gcc -c and as, and the program in it after a link", async () => {
    const { ctx, type, loaded } = session(PAIR);
    await ctx.assembleSource(X);
    await type("gcc -c main.s twice.s", "as twice.s -o t.o", "gcc -c nothing.s");
    expect(loaded()).toBe(X);
    await type("gcc main.o twice.o -o prog");
    expect(loaded()).toContain("bl      twice");
  });

  it("is built with one look at each file and one at the program, right or wrong", async () => {
    const calls = Array.from({ length: 40 }, (_, i) => `        bl      far${i}\n`).join("");
    const { type, looks } = session({
      ...PAIR,
      "calls.s": fn("main", `${calls}        ret\n`),
      "far.s": Array.from({ length: 39 }, (_, i) => fn(`far${i}`, "        ret\n")).join(""),
    });
    await type("gcc main.s twice.s -o prog");
    expect(looks()).toBe(3);
    const [[said]] = await type("gcc calls.s far.s -o all");
    expect(said).toMatch(/^calls\.s: line 44: There is no `far39` in this program/);
    expect(looks()).toBe(6);
  });

  it("is ready though the page's own program keeps the machine, and says what gdb is on", async () => {
    const { ctx, note, type } = session(PAIR);
    const { assembleSource } = ctx;
    ctx.assembleSource = async (...asked) => ({ ...(await assembleSource(...asked)), busy: true });
    expect(await type("gcc main.s twice.s -o prog")).toEqual([
      ["gcc: prog is ready. The page's own program has the machine now, so gdb is still on that one"],
    ]);
    expect(note.plain).toBeNull();
    expect(await type("./prog")).toEqual([RAN]);
  });

  it("is not made once Ctrl+C has ended the command, which then says nothing", async () => {
    for (const line of ["gcc -c main.s bad.s", "gcc bad.s main.s -o prog", "gcc twice.o -o prog"]) {
      const { ctx, type } = session({ ...PAIR, "bad.s": BAD });
      await type("gcc -c twice.s");
      let asked = 0;
      const count = <T extends unknown[], R>(ask: (...args: T) => R) => (...args: T) => {
        asked++;
        return ask(...args);
      };
      ctx.compileSource = count(ctx.compileSource);
      ctx.assembleSource = count(ctx.assembleSource);
      ctx.isStopped = () => asked > 0;
      expect(await type(line)).toEqual([[]]);
      expect(asked).toBe(1);
      expect([...ctx.built.keys()]).toEqual(["twice.o"]);
    }
  });

  it("is no text and no program to run while it is an object file", async () => {
    const { type } = session({ "x.s": X });
    await type("gcc -c x.s", "as x.s");
    expect(await type("cat x.o", "m4 x.o", "as x.o -o y.o", "./x.o", "./a.out")).toEqual([
      ["cat: x.o: is machine code, not text"],
      ["m4: x.o: is machine code, not text"],
      ["as: x.o: is machine code already, not a source file"],
      ["./x.o: is an object file, not a program. Link it first: gcc x.o -o <name>"],
      ["./a.out: is an object file, not a program. Link it first: gcc a.out -o <name>"],
    ]);
  });
});

describe("an error is told by the command that finds it on the server", () => {
  it("a mistake in a line, by gcc -c and as, in each file that has one", async () => {
    const { ctx, type } = session({ "a.s": BAD, "b.s": BAD, "twice.s": TWICE });
    for (const [line, files] of [
      ["gcc -c a.s twice.s", ["a.s"]],
      ["as a.s -o a.o", ["a.s"]],
      ["gcc a.s twice.s b.s -o prog", ["a.s", "b.s"]],
    ] as const) {
      const [said] = await type(line);
      expect(said.map((l) => l.split("`")[0])).toEqual(files.map((f) => `${f}: line 5: unknown mnemonic `));
    }
    // The good file of the first line still got its object file.
    expect([...ctx.built.keys()]).toEqual(["twice.o"]);
    // The first mistake of a file is told, and no other.
    ctx.writeVfs("a.s", BAD.replace("ret", "rte"));
    expect((await type("gcc -c a.s"))[0]).toHaveLength(1);
  });

  it("a mistake below more missing names than the assembler looks past", async () => {
    const calls = Array.from({ length: 30 }, (_, i) => `        bl      far${i}\n`).join("");
    const { type } = session({ "x.s": fn("main", `${calls}        movq    x0, 1\n        ret\n`) });
    expect((await type("gcc -c x.s"))[0][0]).toMatch(/^x\.s: line 35: unknown mnemonic/);
  });

  it("the same in a file with notes after a `;`, or a backtick in a comment", async () => {
    for (const note of ["; adds", "// `w0` doubles"]) {
      const call = MAIN.replace("bl      twice", `bl      twice ${note}`);
      const { type } = session({ "x.s": call, "y.s": call.replace("w0, 21", "w0, SIZE") });
      expect((await type("gcc -c x.s"))[0].filter((said) => !said.includes("the text after ;"))).toEqual([]);
      expect((await type("gcc x.o -o x"))[0][0]).toMatch(/^x\.s: line 8: .*`twice/);
      expect((await type("gcc -c y.s"))[0][0]).toMatch(/^y\.s: line 7: .*`?SIZE/);
    }
  });

  it("a line that needs a number, in the words for the name it lacks", async () => {
    const { ctx, type } = session({ "x.s": `SIZE = ROWS * 8\n${MAIN.replace("w0, 21", "w0, SIZE")}`, "y.s": "ROWS = 2\n" });
    const [[said]] = await type("gcc -c x.s");
    expect(said).toMatch(/^x\.s: line 1: There is no `ROWS` in this program\. Check the spelling/);
    // No other file has it for the assembler either.
    expect((await type("gcc x.s y.s -o x"))[0]).toEqual([said]);
    expect([...ctx.built.keys()]).toEqual([]);
  });

  it("a C function the playground lacks, by the link", async () => {
    const { type } = session({ "x.s": MAIN.replace("twice", "getpid") });
    const [compiled, linked] = await type("gcc -c x.s", "gcc x.o -o x");
    expect(compiled).toEqual([]);
    expect(linked[0]).toBe("x.s: line 8: `getpid` is a function of the C library that the playground does not have.");
  });

  it("a name nothing defines, by the link alone", async () => {
    const { type } = session(PAIR);
    const [compiled, linked, alone] = await type("gcc -c main.s", "gcc main.o -o prog", "gcc main.s -o prog");
    expect(compiled).toEqual([]);
    expect(linked).toHaveLength(1);
    expect(linked[0]).toMatch(/^main\.s: line 8: undefined reference to `twice'\n/);
    expect(alone).toEqual(linked);
  });

  it("a label without .global, which the joined files would hide", async () => {
    const { ctx, type, loaded } = session({ "main.s": MAIN, "twice.s": TWICE.replace(".global", "// .global") });
    const refusal = [
      "main.s: line 8: undefined reference to `twice'\n" +
        "The file that defines `twice` needs the line `.global twice`: without it no other file sees the name.",
    ];
    expect(await type("gcc main.s twice.s -o prog", "gcc -c main.s twice.s", "gcc main.o twice.o -o prog")).toEqual([
      refusal,
      [],
      refusal,
    ]);
    expect(ctx.built.has("prog")).toBe(false);
    expect(loaded()).toBeNull();
    // As in one object file the label needs none.
    expect(await type("as main.s twice.s -o both.o", "gcc both.o -o prog", "./prog")).toEqual([[], [], RAN]);
  });

  it("a name that .local keeps, and one that another file's m4 makes, with no untrue advice", async () => {
    const hidden = "        .local  twice\n        .comm   twice, 8, 8\n";
    const { type } = session({ "main.s": MAIN, "count.s": hidden, "a.s": `define(twice, double)\n${TWICE.replaceAll("twice", "double")}` });
    expect(await type("gcc main.s count.s -o prog", "gcc a.s main.s -o prog")).toEqual([
      ["main.s: line 8: undefined reference to `twice'\n`.local twice` keeps the name to its own file: write `.global twice` in its place."],
      ["main.s: line 8: undefined reference to `twice'"],
    ]);
  });

  it.each([
    [".globl twice, other", TWICE.replace(".global twice", ".globl other, twice\nother:")],
    [".global on the label's own line", TWICE.replace("        .global twice\ntwice:", "twice:  .global twice")],
    [".comm, which is global by itself", "        .comm   twice, 8, 8\n"],
    ["a comment in front of it", TWICE.replace(".global", "/* export */ .global")],
    [".GLOBAL", TWICE.replace(".global", ".GLOBAL")],
    [".global below the label", `${TWICE.replace(".global twice", "")}        .global twice\n`],
  ])("takes a name offered with %s", async (_, body) => {
    const { type } = session({ "main.s": MAIN, "b.s": body });
    expect(await type("gcc main.s b.s -o prog")).toEqual([[]]);
  });

  it.each([
    ["a block comment", TWICE.replace(".global twice", "/* .global twice */")],
    ["a block comment of its own lines", TWICE.replace(".global twice", "/*\n        .global twice\n*/")],
    ["a text", `${TWICE.replace(".global twice", "")}        .data\ns:      .string ".global twice"\n`],
  ])("takes no name from %s", async (_, body) => {
    const { type } = session({ "main.s": MAIN, "b.s": body });
    expect((await type("gcc main.s b.s -o prog"))[0][0]).toMatch(/^main\.s: line 8: undefined reference to `twice'\nThe file that defines/);
  });

  it("no main, by the link alone, and a helper on its own is an object file", async () => {
    const { type } = session({ "twice.s": NO_MAIN, "data.s": "        .data\nn:      .word 7\n", "empty.s": "" });
    expect(await type("gcc -c twice.s", "gcc -c data.s", "gcc -c empty.s")).toEqual([[], [], []]);
    const [alone, linked] = await type("gcc twice.s -o t", "gcc twice.o data.o -o t");
    expect(alone[0]).toMatch(/^twice\.s: undefined reference to `main'\n/);
    expect(linked[0]).toMatch(/^twice\.s data\.s: undefined reference to `main'\n/);
  });

  it("the same symbol in two files, with both files named", async () => {
    const { type } = session({ "x.s": X, "y.s": Y });
    const [compiled, linked] = await type("gcc -c x.s y.s", "gcc x.o y.o -o xy");
    expect(compiled).toEqual([]);
    expect(linked[0]).toMatch(/^y\.s: line 4: symbol `main' is already defined\n/);
    expect(linked[0]).toContain("on x.s line 4");
  });

  it("a program with a _start of its own needs no main", async () => {
    const start = "        .text\n        .global _start\nhere: _start:\n        bl      twice\n        mov     x8, 93\n        svc     0\n";
    const { type } = session({ "start.s": start, "twice.s": TWICE });
    expect(await type("gcc -c start.s", "gcc start.o twice.s -o s", "./s")).toEqual([[], [], ["[exit 2]"]]);
  });

  it("a constant of another file, which the joined files would hide too", async () => {
    const uses = TWICE.replace("w0, w0, w0", "w0, w0, SIZE");
    const { type } = session({ "main.s": `SIZE = 21\n${MAIN}`, "twice.s": uses });
    expect((await type("gcc main.s twice.s -o prog"))[0]).toHaveLength(1);
    expect((await type("gcc main.s twice.s -o prog"))[0][0]).toMatch(/^twice\.s: line 5: undefined symbol SIZE/);
  });

  it("each missing file, and what is no input to a link", async () => {
    const { type } = session({ "x.s": X, "t.o": X, "report.c": "int main(void) { return 0; }\n" });
    await type("gcc x.s -o x");
    expect(await type("gcc report.c -o p", "gcc x.s a.s b.o -o p", "gcc x -o z", "gcc t.o -o t", "gcc *.i -o p", 'gcc "*.s" -o p')).toEqual([
      ["gcc: report.c: there is no C compiler here. Build a program with C files on the course server"],
      ["gcc: a.s: no such file in vfs", "gcc: b.o: no such file in vfs"],
      ["gcc: cannot use executable file 'x' as input to a link"],
      ["gcc: t.o: is a text file, not an object file, which gcc -c makes from a .s file"],
      ["gcc: *.i: no such file in vfs"],
      ["gcc: *.s: no such file in vfs"],
    ]);
  });
});

describe("what a command that fails leaves", () => {
  it("the old program after a mistake in a line, and none after a failed link", async () => {
    const { ctx, type } = session({ "x.s": X, "bad.s": BAD, "none.s": NO_MAIN });
    await type("gcc x.s -o x", "gcc bad.s -o x", "gcc bad.s x.s -o x");
    expect(ctx.built.has("x")).toBe(true);
    await type("gcc none.s -o x");
    expect(ctx.built.has("x")).toBe(false);
    await type("gcc x.s -o x", "gcc -c none.s", "gcc none.o -o x");
    expect(ctx.built.has("x")).toBe(false);
    // An object file that is not there is the linker's to find missing, and a source is not.
    await type("gcc x.s -o x", "gcc x.s nope.s -o x");
    expect(ctx.built.has("x")).toBe(true);
    await type("gcc x.s nope.o -o x");
    expect(ctx.built.has("x")).toBe(false);
  });

  it("no old object file", async () => {
    const { ctx, type } = session({ "x.s": X, "bad.s": BAD });
    await type("gcc -c x.s", "gcc -c bad.s -o x.o");
    expect(ctx.built.has("x.o")).toBe(false);
  });

  it("nothing of a command line that cannot be read", async () => {
    const { ctx, type } = session(PAIR);
    expect(
      await type(
        "gcc",
        "gcc main.s -o",
        "as main.s -o",
        "gcc -c main.s twice.s -o both.o",
        "gcc main.s twice.s -o ./main.s",
        "as main.s twice.s -o ./twice.s",
        'gcc main.s -o ""',
        "gcc main.s -o .",
        "gcc main.s twice.s -o bin/prod",
        "gcc main.s twice.s -o /tmp/prod",
        "gcc -c main.o",
      ),
    ).toEqual([
      ["gcc: no input files"],
      ["gcc: missing filename after '-o'"],
      ["as: option requires an argument -- 'o'"],
      ["gcc: cannot specify '-o' with '-c', '-S' or '-E' with multiple files"],
      ["gcc: input file 'main.s' is the same as output file"],
      ["as: The input 'twice.s' and output 'twice.s' files are the same"],
      ["gcc: cannot open output file '': it names no file"],
      ["gcc: cannot open output file '.': it names no file"],
      ["gcc: cannot open output file 'bin/prod': there is no folder bin"],
      ["gcc: cannot open output file '/tmp/prod': what gcc and as make stays in the terminal's own folder here"],
      ["gcc: main.o: linker input file unused because linking not done"],
    ]);
    expect(ctx.built.size).toBe(0);
  });
});

describe("the student's own files", () => {
  it("are never written over by a build, a copy or a move", async () => {
    const { ctx, vfs, type } = session({ "x.s": X, "x.o": "my notes\n", "empty.o": "" });
    const kept = "x.o is a text file, which this would write over: rm or rename it first, or pick another name";
    expect(await type("gcc -c x.s", "gcc x.s -o x.o", "gcc x.s -o x", "cp x x.o", "mv x x.o")).toEqual([
      [`gcc: ${kept}`],
      [`gcc: ${kept}`],
      [],
      [`cp: ${kept}`],
      [`mv: ${kept}`],
    ]);
    expect(vfs.get("x.o")).toBe("my notes\n");
    expect([...ctx.built.keys()]).toEqual(["x"]);
    // An empty one holds nothing to lose.
    expect(await type("as x.s -o empty.o", "gcc empty.o -o y")).toEqual([[], []]);
  });

  it("take a built one's name back when they are written later", async () => {
    const { ctx, vfs, type } = session({ "x.s": X });
    await type("gcc -c x.s", "cp x.s x.o");
    expect((await type("cat x.o"))[0].join("\n")).toBe(X);
    await type("rm x.o", "gcc -c x.s");
    // An upload, or a program that writes a file.
    vfs.set("x.o", "uploaded\n");
    expect(await type("cat x.o")).toEqual([["uploaded", ""]]);
    expect(ctx.built.size).toBe(0);
  });

  it("may have any name", async () => {
    const long = `${"n".repeat(5000)}.s`;
    const { ctx, type } = session({ "-o": X, "-x.s": X, 'a "b`\n# 1 "c.s': MAIN, [long]: TWICE, constructor: X });
    expect(await type("gcc ./-o -o one", "gcc -c ./-x.s", "gcc constructor -o two", "./one", "./two")).toEqual([
      [],
      [],
      [],
      ["I am x", "[exit 0]"],
      ["I am x", "[exit 0]"],
    ]);
    expect(ctx.built.has("-x.o")).toBe(true);
    expect(await type(`gcc a* ${long} -o 'my prog'`, "'./my prog'")).toEqual([[], RAN]);
  });
});

it("a program can go in a folder that is there", async () => {
  const { type } = session({ ...PAIR, "bin/notes.txt": "mine\n" });
  expect(await type("gcc main.s twice.s -o bin/prod", "./bin/prod")).toEqual([[], RAN]);
});

describe("a text after a `;`", () => {
  const SAID = "the text after ; is only a comment here, but code to the server. Write the comment with //.";
  const files = {
    "main.s": MAIN.replace("w0, 21", "w0, 21 ; the number"),
    "twice.s": TWICE.replace("w0, w0, w0", "w0, w0, w0 ; twice"),
    "bad.s": BAD.replace("ret", "ret ; done"),
  };
  const [MAIN_NOTE, TWICE_NOTE] = [`main.s: line 7: ${SAID}`, `twice.s: line 5: ${SAID}`];

  it("is told by the command that reads the file, once for each, and not at the link of an object", async () => {
    const { type } = session(files);
    expect(await type("gcc -c main.s", "as twice.s -o twice.o", "gcc main.o twice.o -o prog", "./prog")).toEqual([
      [MAIN_NOTE],
      [TWICE_NOTE],
      [],
      RAN,
    ]);
    expect(await type("gcc main.s twice.s -o prog", "gcc main.s twice.o -o prog", "gcc -c main.s twice.s")).toEqual([
      [MAIN_NOTE, TWICE_NOTE],
      [MAIN_NOTE],
      [MAIN_NOTE, TWICE_NOTE],
    ]);
    // One object file of both is one source with one warning.
    expect(await type("as main.s twice.s -o both.o", "gcc both.o -o prog")).toEqual([
      [`main.s line 7 and twice.s line 5: ${SAID}`],
      [],
    ]);
  });

  it("is told under the command's own messages, the assembler's and the linker's", async () => {
    const { type } = session(files);
    const [bad, alone] = await type("gcc bad.s main.s -o prog", "gcc main.s -o prog");
    expect(bad).toEqual([expect.stringMatching(/^bad\.s: line 5: unknown mnemonic/), `bad.s: line 6: ${SAID}`, MAIN_NOTE]);
    expect(alone).toEqual([expect.stringMatching(/^main\.s: line 8: .*`twice`/), MAIN_NOTE]);
  });

  const RUNS = "the text after ; runs as another statement, here and on the server. A comment starts with //.";

  it("runs when the link finds its names, as the page's files do", async () => {
    // The call, the label and the .global of a function, each after a `;`.
    const { type } = session({
      "main.s": MAIN.replace("w0, 21\n        bl      twice", "w0, 21 ; bl twice"),
      "twice.s": ".text ; .balign 4 ; .global twice\n nop ; twice: add w0, w0, w0 ; ret\n",
    });
    const [main, twice] = [`main.s: line 7: ${RUNS}`, `twice.s: line 1 and line 2: ${RUNS}`];
    expect(await type("gcc main.s twice.s -o prog", "./prog")).toEqual([[main, twice], RAN]);
    expect(await type("gcc -c main.s", "as twice.s -o twice.o", "gcc main.o twice.o -o two", "./two")).toEqual([[main], [twice], [], RAN]);
  });

  it("is only a comment when the link finds no file with its name, and that is said once", async () => {
    const note = MAIN.replace("w0, 21", "w0, 21 ; b nowhere").replace("w0, 0\n", "w0, 0 ; mov w1, 2 ; bl away\n");
    const { type } = session({ "main.s": note, "twice.s": TWICE });
    const line = 2 + note.split("\n").findIndex((text) => text.includes("bl away")) - 1;
    const said = `main.s: line 7 and line ${line}: ${SAID} Line ${line}: ${RUNS}`;
    expect(await type("gcc twice.s main.s -o prog", "./prog")).toEqual([[said], RAN]);
    // gcc -c takes both, as on the server, and the link says what came of them.
    expect(await type("gcc -c main.s twice.s", "gcc twice.o main.o -o prog", "./prog", "gcc main.o twice.s -o prog")).toEqual([
      [`main.s: line 7 and line ${line}: ${RUNS}`],
      [`main.s: line 7 and line ${line}: ${SAID}`],
      RAN,
      [`main.s: line 7 and line ${line}: ${SAID}`],
    ]);
    // An object file of two has its own lines.
    expect(await type("as twice.s main.s -o both.o", "gcc both.o -o prog", "./prog")).toEqual([
      [`main.s line 7 and main.s line ${line}: ${RUNS}`],
      [`main.s line 7 and main.s line ${line}: ${SAID}`],
      RAN,
    ]);
  });

  it("stops the link when a file has its name and does not mark it .global, as on the server", async () => {
    const { type } = session({ "main.s": MAIN.replace("w0, 21\n        bl      twice", "w0, 21 ; bl twice"), "twice.s": TWICE.replace(".global", "//") });
    const [said] = await type("gcc main.s twice.s -o prog");
    expect(said[0]).toMatch(/^main\.s: line 7: undefined reference to `twice'\n.*needs the line `\.global twice`/);
  });

  it("is no name for the linker when it is only another name's, which ld does not ask for", async () => {
    const { type } = session({ "main.s": MAIN.replace("w0, 21", "w0, 21 ; max = a"), "twice.s": TWICE });
    expect(await type("gcc main.s twice.s -o prog", "./prog")).toEqual([[`main.s: line 7: ${RUNS}`], RAN]);
  });
});

it("a wildcard is what a shell makes of it, for gcc and as alone", () => {
  const files = ["b.s", "a.s", "a.o", "lab.s.txt", ".hidden.s", "-c.s", "sub/d.s"];
  const args = (line: string) => parseCommandLine(line, files).args;
  expect(args("gcc *.s")).toEqual(["./-c.s", "./a.s", "./b.s", "./sub/d.s"]);
  expect(args("gcc a*")).toEqual(["./a.o", "./a.s"]);
  expect(args("gcc *a*.s*")).toEqual(["./a.s", "./lab.s.txt"]);
  expect(args("gcc .*.s ./b*s")).toEqual(["./.hidden.s", "./b.s"]);
  expect(args("gcc b.s*.s \\*.s '*.o' *.c")).toEqual(["b.s*.s", "*.s", "*.o", "*.c"]);
  expect(parseCommandLine("./prog *.s # 1").args).toEqual(["*.s", "#", "1"]);
  // Many stars over a long name take no time.
  expect(parseCommandLine(`gcc ${"*a".repeat(200)}b`, ["a".repeat(20_000)]).args).toHaveLength(1);
});

it("the -g note names the line that left -g out, of the program that runs", async () => {
  const { note, type } = session(PAIR);
  await type("gcc -g -c main.s", "as twice.s -o twice.o", "gcc main.o twice.o -o prog");
  expect(note.plain).toBe("as -g twice.s -o twice.o");
  await type("as -g twice.s -o twice.o", "gcc main.o twice.o -o clean");
  expect(note.plain).toBeNull();
  await type("./prog");
  expect(note.plain).toBe("as -g twice.s -o twice.o");
});
