// Programs run by the machine, as the drawing takes them.
import { describe, expect, it } from "vitest";
import { combineSources, MAIN_FILE, resolveLine } from "@/lib/playground/file-map";
import { drawnRun } from "@/lib/run-drawing/drawn-run";
import type { DrawnRun } from "@/lib/run-drawing/positions";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

const program = (...lines: string[]) => [".text", ".balign 4", ".global main", "main:", ...lines].join("\n");
const steps = (run: DrawnRun) => Array.from({ length: run.count }, (_, i) => `${run.rows[i]} ${run.label(i)}`.trim());

describe("a recorded run as the drawing takes it", () => {
  it("has each step's row and value, and what printed", async () => {
    const { run } = await runOf('.data\nfmt: .string "%d\\n"\n' + program("stp x29, x30, [sp, -16]!", "mov x19, 41", "add w1, w19, 1", "ldr x0, =fmt", "bl printf", "ldp x29, x30, [sp], 16", "ret"));
    const drawn = drawnRun(run);
    // The library's own instructions are one step, on the line of the call.
    expect(steps(drawn)).toEqual(["7", "8 41", "9 42", "10 fmt", "11", "12", "13"]);
    expect(drawn.prints).toEqual([4]);
    expect(drawn).toMatchObject({ count: 7, first: 0, total: 7, isStopped: false });
    expect([drawn.wrote(19, 1), drawn.wrote(19, 2)]).toEqual([true, false]);
  });

  it("has two dots on a line that is two instructions", async () => {
    const { run } = await runOf(`define(both, \`mov $1, 1\n add $1, $1, 1')\n${program("both(w9)", "both(w10)", "ret")}`);
    expect(steps(drawnRun(run))).toEqual(["7 1", "7 2", "8 1", "8 2", "9"]);
  });

  it("is one step for a fault at the first", async () => {
    const { run } = await runOf(program("brk 1"));
    expect(drawnRun(run)).toMatchObject({ count: 1, rows: [5], isStopped: true, outline: [[0, 6]] });
  });

  it("knows a fault only where it is recorded, at the end of a long run", async () => {
    const source = program("mov w19, 5000", "top: subs w19, w19, 1", "b.ne top", "brk 1");
    const [start, end] = [await runOf(source), await runOf(source, { around: 10_000 })].map(({ run }) => drawnRun(run));
    expect(start).toMatchObject({ first: 0, total: 10_002, isStopped: false });
    expect(end).toMatchObject({ first: 7_502, total: 10_002, isStopped: true });
  });

  it("ends at a read that waits, which is no mistake", async () => {
    const { run } = await runOf('.data\nfmt: .string "%d"\nn: .word 0\n' + program("stp x29, x30, [sp, -16]!", "ldr x0, =fmt", "ldr x1, =n", "bl scanf", "ret"), { isOpen: true });
    const drawn = drawnRun(run);
    expect(run.recording.end).toBe("input");
    expect(drawn.rows.at(-1)).toBe(11);
    expect(drawn.isStopped).toBe(false);
  });

  it("has rows for the file on the sheet, and the others' steps without one", async () => {
    const main = program("mov x19, x30", "bl twice", "mov x30, x19", "ret");
    const extras = [{ name: "twice.s", body: ".text\n.global twice\ntwice: mov w0, 2\nret" }];
    const { run } = await runOf(combineSources(main, extras));
    const rowsOf = (sheet: number) =>
      drawnRun(run, (line) => {
        const at = resolveLine(line, main, extras);
        return at?.file === sheet ? at.line : 0;
      });
    expect(rowsOf(MAIN_FILE).rows).toEqual([5, 6, 0, 0, 7, 8]);
    expect(rowsOf(0).rows).toEqual([0, 0, 3, 4, 0, 0]);
    // The timeline is of the whole program, whichever file is open.
    expect(rowsOf(0).outline).toEqual(rowsOf(MAIN_FILE).outline);
    expect(rowsOf(0).outline).toHaveLength(6);
  });

  it("is the part that was recorded of a run of 100,000 steps", async () => {
    const { run } = await runOf(program("mov w19, 0", "mov w9, 33333", "top: add w19, w19, 1", "cmp w19, w9", "b.lt top", "ret"), { around: 60_000 });
    const drawn = drawnRun(run);
    expect(drawn.count).toBe(2_500);
    expect(drawn.first).toBe(60_000 - 1_250);
    expect(drawn.total).toBe(2 + 3 * 33_333 + 1);
    expect(drawn.isStopped).toBe(false);
    // Only the loop's first line writes the counter.
    const wrote = drawn.rows.map((_, i) => drawn.wrote(19, i));
    expect(wrote).toEqual(drawn.rows.map((row) => row === 7));
  });

  it("is as long as it was looked at, where nobody knows its end", async () => {
    const { run } = await runOf(program("top: b top"));
    expect(drawnRun(run)).toMatchObject({ count: 2_500, total: 1_000_000 });
  });
});
