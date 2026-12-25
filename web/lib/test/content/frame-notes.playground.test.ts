import { afterAll, describe, expect, it } from "vitest";
import path from "node:path";
import { createRequire } from "node:module";
import type { HiddenRunOutcome } from "@/lib/content/exercise-checker";
import type { HiddenCase, WriteExercise } from "@/lib/content/exercise-schema";
import { loadAllExercises } from "@/lib/content/exercises";
import { checkHiddenCase } from "@/lib/content/hidden-checker";
import { EmulatorInstance } from "@/lib/emulator/emulator";
import { runHeadless } from "@/lib/emulator/headless-run";
import { parseArgs } from "@/lib/playground/args";
import { codingExercise, solutionFor } from "@/lib/test/content/helpers/grade-exercise";

// The frame notes on the shipped exercises, collected as the practice checker
// collects them, and what they change in a grade.

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");

const emu = new Emulator();
const machine = new EmulatorInstance(emu);
afterAll(() => emu.free());

const coding = loadAllExercises().filter(
  (exercise): exercise is WriteExercise => exercise.variant === "write" || exercise.variant === "identify-bug",
);

/** The exercise's own input first (graded on screen, not here), then its hidden cases. */
const runsOf = (exercise: WriteExercise): HiddenCase[] => [
  { args: exercise.args, stdin: exercise.stdin, stdout: "", exitCode: 0 },
  ...(exercise.hiddenCases ?? []),
];

const run = (source: string, testCase: HiddenCase, notes?: boolean): Promise<HiddenRunOutcome> =>
  runHeadless(machine, source, parseArgs(testCase.args ?? ""), testCase.stdin, {}, notes);

// The starter with x20 in place of x19 as the helper's scratch register: a
// fix the visible checks and every hidden case pass today.
function forgetfulWithX20(): string {
  const fixed = codingExercise("the-forgetful-helper")
    .starter.replace("mov     x19, x0", "mov     x20, x0")
    .replace("add     x19, x19, x19", "add     x20, x20, x20")
    .replace("mov     x0, x19", "mov     x0, x20");
  expect(fixed).toContain("add     x20, x20, x20");
  return fixed;
}

describe("the frame notes on the shipped exercises", () => {
  it("note nothing on any reference solution, on its own input or any hidden case", { timeout: 120_000 }, async () => {
    const noted: string[] = [];
    for (const exercise of coding) {
      for (const testCase of runsOf(exercise)) {
        const outcome = await run(solutionFor(exercise.slug), testCase, true);
        if (outcome.frameNotes.length > 0) noted.push(`${exercise.slug}: ${JSON.stringify(outcome.frameNotes)}`);
      }
    }
    expect(noted).toEqual([]);
  });

  it("change nothing else about a run and no grade, solutions and starters alike", { timeout: 240_000 }, async () => {
    const changed: string[] = [];
    for (const exercise of coding) {
      for (const [who, source] of [["solution", solutionFor(exercise.slug)], ["starter", exercise.starter]]) {
        for (const testCase of exercise.hiddenCases ?? []) {
          const off = await run(source, testCase);
          const noted = await run(source, testCase, true);
          if (
            JSON.stringify({ ...noted, frameNotes: [] }) !== JSON.stringify(off) ||
            JSON.stringify(checkHiddenCase(testCase, noted)) !== JSON.stringify(checkHiddenCase(testCase, off))
          ) {
            changed.push(`${exercise.slug} ${who}`);
          }
        }
      }
    }
    expect(changed).toEqual([]);
  });

  it("fail the forgetful helper fixed with x20 as scratch on every hidden case once switched on", async () => {
    const exercise = codingExercise("the-forgetful-helper");
    const source = forgetfulWithX20();
    const note = { kind: "callee", fn: "double_it", line: 42, register: 20 };
    // Its own input is noted too, and "0 0", which leaves the 0 a run starts x20 with.
    expect((await run(source, runsOf(exercise)[0], true)).frameNotes).toEqual([note]);
    const checks = [];
    for (const testCase of exercise.hiddenCases ?? []) {
      expect(checkHiddenCase(testCase, await run(source, testCase)).pass).toBe(true);
      checks.push(checkHiddenCase(testCase, await run(source, testCase, true)));
    }
    expect(checks.map((check) => check.miss)).toEqual(["calls", "calls", "calls", "calls"]);
    expect(checks[0].detail).toMatch(/^double_it, called on line 42, changed x20 and did not put it back\. /);
  });

  // Each starter fails on an earlier cause, which the notes leave first, case
  // by case. The leaky frame's call with sp off is to scanf, a
  // library call, which stops the run with a bus error, so nothing is noted.
  it.each([
    ["the-forgetful-helper", { kind: "callee", fn: "double_it", line: 42, register: 19, shared: true }, 4, [null, "stdout", "stdout", "stdout"]],
    ["the-leaky-frame", null, 0, ["fault", "fault", "fault", "fault"]],
  ] as const)("note %s's starter and grade it as today", async (slug, note, noted, misses) => {
    const exercise = codingExercise(slug);
    let count = 0;
    for (const testCase of runsOf(exercise)) {
      const { frameNotes } = await run(exercise.starter, testCase, true);
      if (frameNotes.length === 0) continue;
      expect(frameNotes).toEqual([note]);
      count += 1;
    }
    expect(count).toBe(noted);
    const on = [];
    for (const testCase of exercise.hiddenCases ?? []) {
      const { miss } = checkHiddenCase(testCase, await run(exercise.starter, testCase, true));
      expect(miss).toBe(checkHiddenCase(testCase, await run(exercise.starter, testCase)).miss);
      on.push(miss);
    }
    expect(on).toEqual(misses);
  });
});
