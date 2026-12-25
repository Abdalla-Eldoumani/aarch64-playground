import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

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
interface Side {
  built: boolean;
  stdout?: string;
  exit?: number | null;
  compile?: string;
  vfs?: Record<string, string>;
  files?: Record<string, string>;
}
const nodeRequire = createRequire(import.meta.url);
const { compare, markdownCell, nextRecord, readmeEntries, recordProblems } = nodeRequire(
  path.join(process.cwd(), "..", "scripts", "parity-sweep.js"),
) as {
  compare: (p: { id: string }, playground: Side, server: Side | null) => { verdict: string; entry?: string; note: string };
  markdownCell: (text: string) => string;
  nextRecord: (
    previous: ServerRecord,
    programs: Program[],
    rows: { p: Program; verdict: string; entry?: string }[] | null,
    machine?: string,
  ) => ServerRecord;
  readmeEntries: (readme: string) => string[];
  recordProblems: (programs: Program[], record: ServerRecord, entries: string[], version: string) => string[];
};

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
  program: "main: ret\n",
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

  it("fails a difference the README does not list", () => {
    expect(problems(shipped, withRead({ verdict: "differs" }))).toEqual([expect.stringMatching(/^b-same: .*does not name it/)]);
  });

  it("fails a difference whose entry left the README", () => {
    expect(problems(shipped, record, [])).toEqual([expect.stringMatching(/^a-listed: .*no entry "The math functions"/)]);
  });

  it("lets only a pre-release ship a program not yet read", () => {
    const unread = withRead({ verdict: "not yet read" });
    expect(problems(shipped, unread)).toEqual([expect.stringMatching(/^b-same: not yet read.*2\.11\.0/)]);
    expect(problems(shipped, unread, ENTRIES, "2.11.0-rc.1")).toEqual([]);
  });

  it("still fails the other ways in a pre-release", () => {
    expect(problems([program("b-same", { args: [] })], record, ENTRIES, "2.11.0-rc.1")).toHaveLength(1);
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

describe("a listed difference", () => {
  const here: Side = { built: true, stdout: "14\n", exit: 0, vfs: {} };
  const refused = (compile: string, run: Partial<Side> = {}): Side => ({
    built: false, compile, stdout: "14\n", exit: 0, files: {}, ...run,
  });
  const POW = "undefined reference to `pow'";

  it("carries its entry when it is the listed one and the README's build runs the same", () => {
    expect(compare({ id: "example-calc" }, here, refused(POW))).toMatchObject({ verdict: "differs", entry: "The math functions" });
  });

  it("carries none for another refusal, or when that build runs differently or not at all", () => {
    for (const server of [refused("unknown mnemonic"), refused(POW, { stdout: "15\n" }), refused(POW, { exit: null })]) {
      const row = compare({ id: "example-calc" }, here, server);
      expect([row.verdict, row.entry], row.note).toEqual(["differs", undefined]);
    }
  });

  it("is no excuse for a program that is not in the list", () => {
    expect(compare({ id: "example-hello" }, here, refused(POW)).entry).toBeUndefined();
  });
});
