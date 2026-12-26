import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

// scripts/parity-sweep.js is CommonJS and sits one level above web/ (vitest's
// cwd), so it is loaded by path; loading it starts no sweep.
interface Program {
  id: string;
  program: string;
  args: string[];
  stdin: string;
  vfs: Record<string, string>;
  keys?: string;
  how?: string;
}
interface Read {
  text: string;
  verdict: string;
  entry?: string;
  how?: string;
}
interface ServerRecord {
  date?: string;
  tools?: Record<string, string>;
  programs: Record<string, Read>;
}
interface Here {
  built: boolean;
  error?: string;
  stdout?: string;
  exit?: number | null;
  fault?: string | null;
  blocked?: boolean;
  capped?: boolean;
  vfs?: Record<string, string>;
}
interface There {
  built: boolean;
  compile?: string;
  m4err?: string;
  stdout?: string | null;
  exit?: number | null;
  files?: Record<string, string>;
}
const nodeRequire = createRequire(import.meta.url);
const sweep = nodeRequire(
  path.join(process.cwd(), "..", "scripts", "parity-sweep.js"),
) as {
  check: (programs: Program[], read: (file: string) => string) => void;
  compare: (p: { id: string }, playground: Here, server: There | null) => { verdict: string; entry?: string; note: string };
  droppedPrograms: (previous: ServerRecord, next: ServerRecord) => string[];
  enumerate: (mods: unknown) => (Program & { source: string; note: string })[];
  listOf: (groups: [string, Program[]][]) => Program[];
  loadWebModules: () => unknown;
  markdownCell: (text: string) => string;
  nextRecord: (
    previous: ServerRecord,
    programs: Program[],
    rows: { p: Program; verdict: string; entry?: string }[] | null,
    machine?: string,
  ) => ServerRecord;
  readServerResults: (programs: { id: string }[], root: string) => Record<string, There | null>;
  readmeEntries: (readme: string) => string[];
  recordBefore: (read: (file: string) => string) => ServerRecord | null;
  recordProblems: (programs: Program[], record: ServerRecord, entries: string[], version: string) => string[];
};
const {
  check, compare, droppedPrograms, listOf, markdownCell, nextRecord, readServerResults, readmeEntries, recordBefore, recordProblems,
} = sweep;

/** The programs of the tree, without the count the script prints of them. */
function site() {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const programs = sweep.enumerate(sweep.loadWebModules());
  log.mockRestore();
  return programs;
}

describe("the parity report's table cells", () => {
  it("keeps a pipe from splitting the row", () => {
    expect(markdownCell("a | b")).toBe("a \\| b");
  });

  it("keeps a backslash in the text from cancelling the pipe's escape", () => {
    // Input a\|b. Doubling the backslash first gives a\\ then \| for the
    // pipe; escaping the pipe alone would leave a\\|, a literal backslash
    // followed by a bare pipe that ends the cell.
    expect(markdownCell("a\\|b")).toBe("a\\\\\\|b");
    expect(markdownCell("C:\\tmp\\x")).toBe("C:\\\\tmp\\\\x");
  });

  it("keeps a note that spans lines on one row", () => {
    expect(markdownCell("first\nsecond\r\nthird\rfourth")).toBe("first second third fourth");
  });
});

const program = (id: string, change: Partial<Program> = {}): Program => ({
  id,
  program: `main: ret // ${id}\n`,
  args: ["7"],
  stdin: "1\n",
  vfs: { "in.txt": "a" },
  ...change,
});
const MACHINE = "date: 2026-12-25\ngcc: gcc (GCC) 16.2.1\nglibc: ldd (GNU libc) 2.43\n";
const shipped = [program("b-same"), program("a-listed", { how: "a typed session" })];
const record = nextRecord(
  { programs: {} },
  shipped,
  [
    { p: shipped[0], verdict: "same" },
    { p: shipped[1], verdict: "differs", entry: "The math functions" },
  ],
  MACHINE,
);
const ENTRIES = ["The math functions"];

describe("the server record", () => {
  it("keeps the day, the tools, and one sorted entry a program", () => {
    expect(record.date).toBe("2026-12-25");
    expect(record.tools).toEqual({ gcc: "gcc (GCC) 16.2.1", glibc: "ldd (GNU libc) 2.43" });
    expect(Object.keys(record.programs)).toEqual(["a-listed", "b-same"]);
    expect(record.programs["a-listed"]).toMatchObject({
      verdict: "differs",
      entry: "The math functions",
      how: "a typed session",
    });
  });

  it("without an answer from the server keeps what is unchanged and marks the rest", () => {
    const changed = program("b-same", { stdin: "2\n" });
    const next = nextRecord(record, [changed, shipped[1], program("c-new")], null);
    expect(next.date, "still the day of the last reading").toBe("2026-12-25");
    expect(next.tools).toEqual(record.tools);
    expect(next.programs["a-listed"]).toEqual(record.programs["a-listed"]);
    expect(next.programs["b-same"].verdict).toBe("not yet read");
    expect(next.programs["c-new"].verdict).toBe("not yet read");
  });

  it("drops a program that is gone, with or without the server, and keeps the other lines", () => {
    const next = nextRecord(record, [shipped[1]], null);
    expect(next.programs).toEqual({ "a-listed": record.programs["a-listed"] });
    expect(droppedPrograms(record, next)).toEqual(["b-same"]);
  });

  it("without an answer from the server keeps the line of every unchanged program when one is taken out or put in", () => {
    const programs = site();
    const all = nextRecord({ programs: {} }, programs, programs.map((p) => ({ p, verdict: "same" })), MACHINE);
    // The ids of the reference programs and the pitfalls, and of a lesson's
    // second program, are places in a list.
    for (const [kind, id] of [["reference", /^ref-100-/], ["pitfalls", /^pitfall-8-/], ["lessons", /^lesson-floating-point$/]] as const) {
      const list = programs.filter((p) => p.source === kind);
      const out = list.filter((p) => id.test(p.id));
      expect(out, `the ${kind} taken out`).not.toEqual([]);
      // Those after it move up a place.
      const stay = list.filter((p) => !out.includes(p));
      const moved = programs.filter((p) => p.source !== kind).concat(stay.map((p, i) => ({ ...p, id: list[i].id })));
      const without = nextRecord(all, moved, null);
      expect(Object.values(without.programs).filter((read) => read.verdict !== "same"), `${kind}, one out`).toEqual([]);
      expect(droppedPrograms(all, without), `the ${kind} that left`).toEqual(out.map((p) => p.id).sort());
      const back = nextRecord(without, programs, null);
      const unread = Object.keys(back.programs).filter((name) => back.programs[name].verdict === "not yet read");
      expect(unread, `${kind}, one put in`).toEqual(out.map((p) => p.id).sort());
    }
  });

  it("does not call a program gone because its text changed", () => {
    expect(droppedPrograms(record, nextRecord(record, [program("b-same", { args: [] }), shipped[1]], null))).toEqual([]);
  });

  it("starts from the record there is, or from none", () => {
    expect(recordBefore(() => JSON.stringify(record))).toEqual(record);
    const missing = () => { throw Object.assign(new Error("no such file"), { code: "ENOENT" }); };
    expect(recordBefore(missing)).toBeNull();
  });

  it.each([
    ["holds the marks of a merge", `<<<<<<< HEAD\n${JSON.stringify(record)}\n=======\n${JSON.stringify(record)}\n>>>>>>> main\n`],
    ["is empty", ""],
    ["is without programs", '{ "programs": {} }'],
    ["has a line without a text", '{ "programs": { "a": { "verdict": "same" } } }'],
    ["has a line that is null", '{ "programs": { "a": null } }'],
  ])("is not written over when it %s", (_what, text) => {
    expect(() => recordBefore(() => text)).toThrow(/^scripts\/server-record\.json is broken or empty, .*restore the last good one from git/);
  });
});

describe("the check of a pull request into main", () => {
  const problems = (programs: Program[], from = record, entries = ENTRIES, version = "2.11.0") =>
    recordProblems(programs, from, entries, version);
  const withRead = (change: Partial<Read>): ServerRecord => ({
    ...record,
    programs: { ...record.programs, "b-same": { ...record.programs["b-same"], ...change } },
  });

  it("passes when every program was read in its text and is the same or listed", () => {
    expect(problems(shipped)).toEqual([]);
  });

  it("fails a program with no record", () => {
    expect(problems([...shipped, program("c-new")])).toEqual([expect.stringMatching(/^c-new: no record/)]);
  });

  it.each([
    ["its text or a helper file", { program: "main: ret\n# 1 \"helper.s\"\n" }],
    ["its args", { args: ["8"] }],
    ["its input", { stdin: "2\n" }],
    ["a file it reads", { vfs: { "in.txt": "b" } }],
    ["the keys typed into it", { keys: "q" }],
  ])("fails a program when %s changed", (_what, change) => {
    expect(problems([program("b-same", change), shipped[1]])).toEqual([expect.stringMatching(/^b-same: its text changed/)]);
  });

  it("fails a line whose program is gone, so a list that lost programs never passes", () => {
    expect(problems([shipped[0]])).toEqual([expect.stringMatching(/^a-listed: the record names it, and the site no longer has it/)]);
    expect(problems([])).toHaveLength(2);
  });

  it("fails a difference the README does not list", () => {
    expect(problems(shipped, withRead({ verdict: "differs" }))).toEqual([expect.stringMatching(/^b-same: .*does not name it/)]);
  });

  it("fails a verdict the sweep never writes, also with an entry the README lists", () => {
    const cut = withRead({ verdict: "cut", entry: "The math functions" });
    expect(problems(shipped, cut)).toEqual([expect.stringMatching(/^b-same: .*"cut"/)]);
    expect(problems(shipped, withRead({ verdict: undefined }))).toHaveLength(1);
  });

  it("fails a difference whose entry left the README", () => {
    expect(problems(shipped, record, [])).toEqual([expect.stringMatching(/^a-listed: .*no entry "The math functions"/)]);
  });

  it("lets only a pre-release ship a program not yet read", () => {
    const unread = withRead({ verdict: "not yet read" });
    expect(problems(shipped, unread)).toEqual([expect.stringMatching(/^b-same: not yet read.*2\.11\.0/)]);
    expect(problems(shipped, unread, ENTRIES, "2.11.0-rc.1")).toEqual([]);
    expect(problems(shipped, unread, ENTRIES, "2.11.0+build-1"), "build data is no pre-release").toHaveLength(1);
  });

  it("still fails the other ways in a pre-release", () => {
    expect(problems([program("b-same", { args: [] }), shipped[1]], record, ENTRIES, "2.11.0-rc.1")).toHaveLength(1);
  });

  it("reads the README's entries from its list of differences alone", () => {
    const readme =
      "## What it does not do\n\n- **Not this.** a\n\n" +
      "## Known differences from the course server\n\n### Builds here\n\n" +
      "- **A program with its own `_start`.** Here\n- **A name defined\n  twice**, such as\n\n" +
      "## Next\n\n- **Nor this.** b\n";
    expect(readmeEntries(readme)).toEqual(["A program with its own `_start`", "A name defined twice"]);
  });
});

describe("the check's exit code", () => {
  afterEach(() => {
    process.exitCode = 0;
    vi.restoreAllMocks();
  });

  /** The exit code and the words of the check over a tree with these files. */
  const run = (text: string | undefined, programs = shipped) => {
    process.exitCode = 0;
    vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const files: Record<string, string | undefined> = {
      "scripts/server-record.json": text,
      "README.md": "## Known differences from the course server\n\n- **The math functions.** `pow`\n",
      "package.json": '{ "version": "2.11.0" }',
    };
    check(programs, (file) => {
      const found = files[file];
      if (found === undefined) throw new Error(`ENOENT: ${file}`);
      return found;
    });
    return { code: process.exitCode, said: error.mock.calls.flat().join("\n") };
  };

  it("is 0 when the record holds", () => {
    expect(run(JSON.stringify(record))).toEqual({ code: 0, said: "" });
  });

  it("is 1 with the program and the command when it does not", () => {
    const { code, said } = run(JSON.stringify(record), [...shipped, program("c-new")]);
    expect(code).toBe(1);
    expect(said).toMatch(/c-new: no record/);
    expect(said).toMatch(/node scripts\/parity-sweep\.js --record/);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["cut in half", JSON.stringify(record).slice(0, 80)],
    ["without programs", "{}"],
    ["with an empty list of programs", '{ "programs": {} }'],
  ])("is 1 for a record that is %s, in one line with the command", (_what, text) => {
    // No program in the tree either: two empty lists agree, and still fail.
    const { code, said } = run(text, []);
    expect(code).toBe(1);
    expect(said).toMatch(/^scripts\/server-record\.json is missing, broken or empty: .*--record$/);
  });
});

describe("the list of programs", () => {
  it("holds every kind the site ships", () => {
    const sources = new Set(site().map((p) => p.source));
    expect([...sources].sort()).toEqual(
      ["answers", "docs", "examples", "exercises", "guide", "hero", "lessons", "pitfalls", "reference"],
    );
  });

  it("stops at a kind with no program", () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    expect(() => listOf([["examples", [program("a")]], ["lessons", []]])).toThrow(/no lessons found/);
    vi.restoreAllMocks();
  });
});

// Two runs of one program. `here` and `there` finish with the same output.
const here = (change: Partial<Here> = {}): Here => ({
  built: true, stdout: "14\n", exit: 0, fault: null, blocked: false, capped: false, vfs: {}, ...change,
});
const there = (change: Partial<There> = {}): There => ({
  built: true, compile: "", m4err: "", stdout: "14\n", exit: 0, files: {}, ...change,
});
const verdictOf = (a: Here, b: There | null, p = { id: "example-hello" }) => compare(p, a, b).verdict;

describe("the comparison", () => {
  it("is the same for the same output, exit code and files", () => {
    expect(verdictOf(here({ exit: 256 + 3, vfs: { a: "1" } }), there({ exit: 3, files: { a: "1" } }))).toBe("same");
  });

  it("is not yet read without a result, or with a run that left no exit code", () => {
    expect(verdictOf(here(), null)).toBe("not yet read");
    expect(verdictOf(here(), there({ exit: null, stdout: null }))).toBe("not yet read");
  });

  it.each([
    ["another output", here(), there({ stdout: "15\n" })],
    ["another line ending", here({ stdout: "14\r\n" }), there()],
    ["another exit code", here(), there({ exit: 1 })],
    ["another file", here({ vfs: { a: "1" } }), there({ files: { a: "2" } })],
    ["a file on one side, though it is empty", here(), there({ files: { a: "" } })],
    ["a fault here alone", here({ fault: "Segmentation fault", exit: null }), there()],
    ["a fault there alone", here(), there({ exit: 139 })],
    ["a refusal here alone", { built: false, error: "unknown mnemonic `mod'" }, there()],
    ["a refusal there alone", here(), there({ built: false, compile: "undefined reference to `x'", exit: null })],
  ])("differs for %s", (_what, a, b) => {
    expect(verdictOf(a, b)).toBe("differs");
  });

  it("takes two refusals as one only in the same words", () => {
    const refused = { built: false, error: "unknown mnemonic `mod' -- `mod x0,x1'\nThere is no mod." };
    const gas = "program.m4.s: Assembler messages:\nprogram.m4.s:3: Error: unknown mnemonic `mod' -- `mod x0,x1'\n";
    expect(verdictOf(refused, there({ built: false, compile: gas, exit: null }))).toBe("same");
    expect(verdictOf(refused, there({ built: false, compile: "ld: cannot find -lm", exit: null }))).toBe("differs");
  });
});

describe("the files a run leaves on the server", () => {
  /** The result of a program whose folder holds these files. */
  const left = (files: Record<string, string>) => {
    const root = mkdtempSync(path.join(tmpdir(), "parity-results-"));
    try {
      mkdirSync(path.join(root, "a"));
      for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, "a", name), text);
      return readServerResults([{ id: "a" }], root).a;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };
  const ran = { "m4.exit": "0\n", "compile.exit": "0\n", compile: "", exit: "0\n", stdout: "14\n" };

  it("are a result when every step wrote its exit code", () => {
    expect(verdictOf(here(), left(ran))).toBe("same");
    expect(left({ ...ran, exit: "139\n" })).toMatchObject({ built: true, exit: 139 });
    expect(left({ "m4.exit": "0\n", "compile.exit": "1\n", compile: "ld: no" })).toMatchObject({ built: false, compile: "ld: no", exit: null });
    expect(left({ "m4.exit": "124\n" })).toMatchObject({ built: false, m4err: expect.stringMatching(/^m4 never terminated/) });
  });

  // What a full disk leaves: the file is made, and nothing fits in it.
  it.each(["m4.exit", "compile.exit", "exit"])("are no result when %s is empty", (name) => {
    expect(left({ ...ran, [name]: "" })).toBeNull();
    expect(verdictOf(here(), left({ ...ran, [name]: "" }))).toBe("not yet read");
  });

  it("are no result when they stop short", () => {
    expect(left({})).toBeNull();
    expect(left({ "m4.exit": "0\n" })).toBeNull();
    expect(verdictOf(here(), left({ "m4.exit": "0\n", "compile.exit": "0\n" }))).toBe("not yet read");
  });
});

describe("two runs that both end badly", () => {
  const endless = site().find((p) => p.note === "A function that calls another must save lr first (broken)")!;
  const fault = (words: string) => here({ fault: words, exit: null });
  const ENDLESS = "stopped after 10 million steps, which is the playground's ceiling";

  it.each([
    ["Segmentation fault\nthe program jumped to 0x0", 139],
    ["memory fault: the program tried to read 0x8", 139],
    ["stack overflow: sp has moved", 139],
    ["stopped: tried to read from address 0x0", 139],
    ["Bus error\nsp is 0x7", 135],
    ["Illegal instruction\nthis `ldp`", 132],
    ["unknown instruction 0x00000000", 132],
    ["Trace/breakpoint trap\n`brk #1`", 133],
  ])("are the same for %j and exit %i, with both reasons in the note", (words, exit) => {
    const row = compare({ id: "example-hello" }, fault(words), there({ exit }));
    expect(row.verdict).toBe("same");
    expect(row.note).toMatch(/the same fault -- here: .+; there: signal \d+$/);
  });

  it.each([
    ["a segmentation fault here, the time limit there", fault("Segmentation fault"), 124],
    ["a wait for input here, a segmentation fault there", here({ blocked: true, exit: null }), 139],
    ["a wait for input here, the time limit there", here({ blocked: true, exit: null }), 124],
    ["no end here, a bus error there", here({ capped: true, exit: null }), 135],
    ["a bus error here, a segmentation fault there", fault("Bus error"), 139],
    ["a stop the server has no signal for", fault("stopped: the program printed more than 4 MiB of output"), 153],
  ])("differ for %s", (_what, a, exit) => {
    expect(verdictOf(a, there({ exit }))).toBe("differs");
    expect(verdictOf(a, there({ exit }), endless), "the endless program too").toBe("differs");
  });

  it("never end, here or there, only for the text that is endless by design, under any id", () => {
    for (const a of [fault(ENDLESS), here({ capped: true, exit: null })]) {
      const row = compare({ ...endless, id: "pitfall-19-broken" }, a, there({ exit: 124 }));
      expect([row.verdict, row.note]).toEqual(["same", expect.stringMatching(/^never ends, here or there/)]);
      expect(verdictOf(a, there({ exit: 124 }))).toBe("differs");
      expect(verdictOf(a, there({ exit: 124 }), program(endless.id)), "another text under its id").toBe("differs");
    }
  });
});

describe("a listed difference", () => {
  const refused = (compile: string, run: Partial<There> = {}) => there({ built: false, compile, ...run });
  const POW = "undefined reference to `pow'";

  it("carries its entry when it is the listed one and the README's build runs the same", () => {
    expect(compare({ id: "example-calc" }, here(), refused(POW))).toMatchObject({ verdict: "differs", entry: "The math functions" });
  });

  it("carries none for another refusal, or when that build runs differently or not at all", () => {
    for (const server of [refused("unknown mnemonic"), refused(POW, { stdout: "15\n" }), refused(POW, { exit: null })]) {
      const row = compare({ id: "example-calc" }, here(), server);
      expect([row.verdict, row.entry], row.note).toEqual(["differs", undefined]);
    }
  });

  it("is no excuse for a program that is not in the list", () => {
    expect(compare({ id: "example-hello" }, here(), refused(POW)).entry).toBeUndefined();
  });
});
