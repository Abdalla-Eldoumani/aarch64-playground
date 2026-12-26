// gcc and as in the terminal, on the real assembler. What each line makes, says
// and leaves was read off gcc 13 and GNU as 2.42 for AArch64 on the same files.
import { createRequire } from "node:module";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { placeLines, type Workspace } from "@/lib/playground/file-map";
import { dispatchCommand, parseCommandLine, type DispatchContext, type GdbBuild } from "@/lib/terminal/dispatch";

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
  const assembleSource = async (source: string, workspace?: Workspace) => {
    loaded = null;
    if (!source.trim()) return { success: false, errors: ["no instructions to assemble"] };
    const { success, error, error_line } = machine.assemble_and_load(source);
    if (success) loaded = source;
    const said = placeLines(error ?? "", workspace);
    return { success, errors: success ? [] : [error_line ? `line ${error_line}: ${said}` : said] };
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
    assembleSource,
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
  return { ctx, vfs, note, type, loaded: () => loaded };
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
    ["a comment copied along", ["gcc main.s twice.s -o prog     # assemble both files and link them"]],
  ])("%s", async (_, lines) => {
    const { type } = session(PAIR);
    expect(await type(...lines, "./prog")).toEqual([...lines.map(() => []), RAN]);
  });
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

  it("is there for the commands typed while gcc still works", async () => {
    const { ctx } = session(PAIR);
    const { assembleSource } = ctx;
    // Each assemble goes to the worker and back, and a second one meanwhile ends the first.
    let busy = false;
    ctx.assembleSource = async (...asked) => {
      expect(busy).toBe(false);
      busy = true;
      await new Promise((done) => setTimeout(done, 1));
      busy = false;
      return assembleSource(...asked);
    };
    const typed = ["gcc -c main.s", "gcc -c twice.s", "gcc main.o twice.o -o prog", "./prog"];
    const said = await Promise.all(typed.map((line) => dispatchCommand(line, ctx)));
    expect(said.map((r) => r.lines)).toEqual([[], [], [], RAN]);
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
    expect([...ctx.built.keys()].sort()).toEqual(["v", "w", "z"]);
  });

  it("leaves no program in the machine after gcc -c, and the linked one after a link", async () => {
    const { type, loaded } = session(PAIR);
    await type("gcc -c main.s twice.s");
    expect(loaded()).toBeNull();
    await type("gcc main.o twice.o -o prog");
    expect(loaded()).toContain("bl      twice");
    expect(loaded()).not.toContain("gaps");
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
      expect(await type("gcc -c x.s")).toEqual([[]]);
      expect((await type("gcc x.o -o x"))[0][0]).toMatch(/^x\.s: line 8: .*`twice/);
      expect((await type("gcc -c y.s"))[0][0]).toMatch(/^y\.s: line 7: .*`?SIZE/);
    }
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
        "The file that has `twice:` needs the line `.global twice`: without it no other file sees the label.",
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

  it.each([
    [".globl twice, other", TWICE.replace(".global twice", ".globl other, twice\nother:")],
    [".global on the label's own line", TWICE.replace("        .global twice\ntwice:", "twice:  .global twice")],
    [".comm, which is global by itself", "        .comm   twice, 8, 8\n"],
  ])("takes a name offered with %s", async (_, body) => {
    const { type } = session({ "main.s": MAIN, "b.s": body });
    expect(await type("gcc main.s b.s -o prog")).toEqual([[]]);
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
    const { type } = session({ "x.s": X, "t.o": X });
    await type("gcc x.s -o x");
    expect(await type("gcc x.s a.s b.o -o p", "gcc x -o z", "gcc t.o -o t", "gcc *.c -o p", 'gcc "*.s" -o p')).toEqual([
      ["gcc: a.s: no such file in vfs", "gcc: b.o: no such file in vfs"],
      ["gcc: cannot use executable file 'x' as input to a link"],
      ["gcc: t.o: is a text file, not an object file, which gcc -c makes from a .s file"],
      ["gcc: *.c: no such file in vfs"],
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
        'gcc main.s -o ""',
        "gcc main.s -o .",
        "gcc -c main.o",
      ),
    ).toEqual([
      ["gcc: no input files"],
      ["gcc: missing filename after '-o'"],
      ["as: missing filename after '-o'"],
      ["gcc: cannot specify '-o' with '-c' and several files"],
      ["gcc: input file 'main.s' is the same as output file"],
      ["gcc: cannot open output file '': it names no file"],
      ["gcc: cannot open output file '.': it names no file"],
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
