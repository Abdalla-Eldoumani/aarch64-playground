// @vitest-environment node
import { describe, expect, it } from "vitest";
import { checkExercise } from "@/lib/content/exercise-checker";
import { parseArgs } from "@/lib/playground/args";
import {
  codingExercise,
  grade,
  runToSnapshot,
  solutionFor,
} from "@/lib/test/content/helpers/grade-exercise";

// Wrong programs that used to pass a coding exercise's checks. Each is the
// reference solution (or the starter) with one realistic mistake made in it,
// and each must now fail. A hole reopening shows up here by name. The last
// group is the other way round: right programs that a rule used to turn down.

/** `text` with `from` replaced once; throws when `from` is missing, so an edit to the source cannot turn a test into a no-op. */
function edit(text: string, from: string, to: string): string {
  if (!text.includes(from)) throw new Error(`edit target not found: ${JSON.stringify(from)}`);
  return text.replace(from, to);
}

describe("the leaky frame", () => {
  const exercise = codingExercise("the-leaky-frame");
  const fixed = solutionFor("the-leaky-frame");

  it("rejects a frame that takes 32 bytes and gives back 24", async () => {
    const unbalanced = edit(fixed, "ldp     fp, lr, [sp], 32", "ldp     fp, lr, [sp], 24");
    const result = await grade(exercise, unbalanced);
    expect(result.pass).toBe(false);
    expect(result.hiddenMiss).toBe("stack");
  });

  it("rejects a 16-byte frame that stores its local above itself", async () => {
    const tooSmall = edit(
      edit(fixed, "stp     fp, lr, [sp, -32]!", "stp     fp, lr, [sp, -16]!"),
      "ldp     fp, lr, [sp], 32",
      "ldp     fp, lr, [sp], 16",
    );
    const result = await grade(exercise, tooSmall);
    expect(result.pass).toBe(false);
    expect(result.hiddenMiss).toBe("frame");
  });
});

describe("required instructions are checked where they belong", () => {
  it("call-yourself rejects a loop in fact, even with a frame and a bl in main", async () => {
    const exercise = codingExercise("call-yourself");
    const start = solutionFor("call-yourself");
    const body = start.slice(start.indexOf("fact:\n"), start.indexOf("        .balign 4\n        .global main"));
    const iterative = edit(
      start,
      body,
      [
        "fact:",
        "        stp     fp, lr, [sp, -16]!",
        "        mov     fp, sp",
        "        mov     x9, x0",
        "        mov     x0, 1",
        "fact_loop:",
        "        cmp     x9, 1",
        "        b.le    fact_out",
        "        mul     x0, x0, x9",
        "        sub     x9, x9, 1",
        "        b       fact_loop",
        "fact_out:",
        "        ldp     fp, lr, [sp], 16",
        "        ret",
        "",
        "",
      ].join("\n"),
    );
    const result = await grade(exercise, iterative);
    expect(result.pass).toBe(false);
    expect(result.why).toMatch(/visible run/);
  });

  it("stack-of-plates rejects keeping the plates in registers instead of the frame", async () => {
    const exercise = codingExercise("stack-of-plates");
    let inRegisters = exercise.starter;
    inRegisters = edit(inRegisters, "        // TODO: store plate_r in its slot, [fp, p1_s]\n", "        mov     x20, plate_r\n");
    inRegisters = edit(inRegisters, "        // TODO: store plate_r in [fp, p2_s]\n", "        mov     x21, plate_r\n");
    inRegisters = edit(inRegisters, "        // TODO: store plate_r in [fp, p3_s]\n", "        mov     x22, plate_r\n");
    inRegisters = edit(
      inRegisters,
      "        // TODO: store plate_r in [fp, p4_s]\n",
      "        mov     x23, plate_r\n",
    );
    inRegisters = edit(
      inRegisters,
      "        // TODO: load the plates back top-first, from [fp, p4_s] down to\n        // [fp, p1_s], and print each one with fmt_out.\n",
      ["x23", "x22", "x21", "x20"]
        .map((reg) => `        ldr     x0, =fmt_out\n        mov     x1, ${reg}\n        bl      printf\n`)
        .join(""),
    );
    const result = await grade(exercise, inRegisters);
    expect(result.pass).toBe(false);
  });

  it("stack-of-plates rejects printing the sample plates with one dummy store", async () => {
    const exercise = codingExercise("stack-of-plates");
    const printed = edit(
      exercise.starter,
      "        // TODO: load the plates back top-first, from [fp, p4_s] down to\n        // [fp, p1_s], and print each one with fmt_out.\n",
      "        str     plate_r, [fp, p1_s]\n" +
        [89, 55, 34, 21]
          .map((n) => `        ldr     x0, =fmt_out\n        mov     x1, ${n}\n        bl      printf\n`)
          .join(""),
    );
    const result = await grade(exercise, printed);
    expect(result.pass).toBe(false);
    expect(result.hiddenMiss).toBe("stdout");
  });

  it("the-forgetful-helper rejects protecting x19 in main while the helper still tramples it", async () => {
    const exercise = codingExercise("the-forgetful-helper");
    const fixedMain = edit(
      exercise.starter,
      "        bl      double_it                   // x0 = the doubled bonus\n        add     total_r, total_r, x0\n",
      "        mov     x20, total_r\n        bl      double_it\n        mov     total_r, x20\n        add     total_r, total_r, x0\n",
    );
    const snapshot = runToSnapshot(fixedMain, [], exercise.stdin);
    const result = checkExercise(exercise.acceptance, snapshot, fixedMain);
    expect(result.results.every((check) => check.pass)).toBe(true);
    expect(result.pass).toBe(false);
  });
});

describe("shortcuts around the point of an exercise", () => {
  it("double-trouble rejects madd standing in for mul", () => {
    const exercise = codingExercise("double-trouble");
    const withMadd = edit(
      solutionFor("double-trouble"),
      "        lsl     total_r, total_r, 3         // times eight is three shifts left\n",
      "        mov     x9, 8\n        madd    total_r, total_r, x9, xzr\n        lsl     x10, x10, 0\n",
    );
    const snapshot = runToSnapshot(withMadd, [], exercise.stdin);
    const result = checkExercise(exercise.acceptance, snapshot, withMadd);
    expect(result.results.every((check) => check.pass)).toBe(true);
    const forbid = result.structural.find((check) => check.assertion.kind === "forbids-instruction");
    expect(forbid?.pass).toBe(false);
    expect(forbid?.found).toBe("madd");
  });

  it("argv-arithmetic rejects a loop that starts at the program's own name", () => {
    const exercise = codingExercise("argv-arithmetic");
    const fromZero = edit(solutionFor("argv-arithmetic"), "mov     i_r, 1", "mov     i_r, 0");
    const snapshot = runToSnapshot(fromZero, parseArgs(exercise.args ?? ""));
    expect(checkExercise(exercise.acceptance, snapshot, fromZero).pass).toBe(false);
  });

  it("the-absolute-truth rejects flipping every sign", async () => {
    const alwaysNeg = edit(
      solutionFor("the-absolute-truth"),
      "        b.ge    positive                    // already non-negative\n",
      "",
    );
    const result = await grade(codingExercise("the-absolute-truth"), alwaysNeg);
    expect(result.pass).toBe(false);
    expect(result.hiddenMiss).toBe("stdout");
  });

  it("pick-the-bigger-one rejects always picking the first", async () => {
    const first = edit(
      solutionFor("pick-the-bigger-one"),
      "        mov     winner_r, b_r               // b is bigger after all\n",
      "",
    );
    const result = await grade(codingExercise("pick-the-bigger-one"), first);
    expect(result.pass).toBe(false);
    expect(result.hiddenMiss).toBe("stdout");
  });

  it("the-vanishing-value rejects swapping the printf arguments instead of the registers", () => {
    const exercise = codingExercise("the-vanishing-value");
    const reordered = edit(
      edit(exercise.starter, "        // the swap\n        mov     a_r, b_r\n        mov     b_r, a_r\n", ""),
      "        mov     x1, a_r\n        mov     x2, b_r\n",
      "        mov     x1, b_r\n        mov     x2, a_r\n",
    );
    const snapshot = runToSnapshot(reordered, [], exercise.stdin);
    const result = checkExercise(exercise.acceptance, snapshot, reordered);
    expect(result.results.find((check) => check.assertion.kind === "stdout")?.pass).toBe(true);
    expect(result.pass).toBe(false);
  });

  it("count-by-sevens rejects a counter in x9, which printf may overwrite", async () => {
    // The broken loop prints until the 4 MiB output cap stops it, about 1.8
    // million steps; the reference needs about 100. Both get the same short
    // budget, so the reference passing proves the budget is not the reason.
    const budget = 100_000;
    const exercise = codingExercise("count-by-sevens");
    const reference = solutionFor("count-by-sevens");
    expect((await grade(exercise, reference, budget)).pass).toBe(true);
    const inScratch = edit(reference, "define(i_r, x19)", "define(i_r, x9)");
    expect((await grade(exercise, inScratch, budget)).pass).toBe(false);
  });

  it("bubble-up-the-order rejects printing the values in order while the array stays as it was", () => {
    // For each value the loop prints the smallest one left. The stp saves two registers, and no store reaches the array.
    const exercise = codingExercise("bubble-up-the-order");
    const printed = edit(
      edit(exercise.starter, "        ldr     a_r, [base_r, i_r, sxtw 2]\n", PICK_NEXT),
      "        mov     fp, sp\n",
      "        mov     fp, sp\n        stp     x25, x26, [sp, -16]!\n",
    ).replace("finished:\n", "finished:\n        ldp     x25, x26, [sp], 16\n");
    const result = checkExercise(exercise.acceptance, runToSnapshot(printed, [], exercise.stdin), printed);
    expect(result.results.map((check) => check.pass)).toEqual([true, true]);
    expect(result.structural.map((check) => check.pass)).toEqual([false, true]);
  });
});

/** a_r = the smallest value of the array above w25, the one printed before; w25 starts at 0, below every sample value. */
const PICK_NEXT = `        mov     a_r, 0x7fffffff
        mov     j_r, 0
pick_loop:
        ldr     b_r, [base_r, j_r, sxtw 2]
        cmp     b_r, w25
        ccmp    b_r, a_r, 0, gt
        csel    a_r, b_r, a_r, lt
        add     j_r, j_r, 1
        cmp     j_r, n_r
        b.lt    pick_loop
        mov     w25, a_r
`;

describe("right programs that use another instruction for the same work", () => {
  // Each edit of the reference solution, and the instruction it no longer has.
  it.each([
    [
      "bubble-up-the-order", "str",
      [["        str     b_r, [base_r, j_r, sxtw 2]\n        str     a_r, [base_r, w9, sxtw 2]\n",
        "        add     x10, base_r, j_r, sxtw 2\n        stp     b_r, a_r, [x10]\n"]],
    ],
    [
      "mirror-mirror", "str",
      [["        str     b_r, [left_r], 4            // store, then step toward the middle\n        str     a_r, [right_r], -4\n",
        "        add     x9, left_r, 4\n        cmp     x9, right_r\n        b.eq    last_two\n" +
        "        ldr     w10, [left_r, 4]\n        ldr     w11, [right_r, -4]\n        stp     b_r, w10, [left_r], 4\n        stp     w11, a_r, [right_r, -4]!\n" +
        "        b       swap_test\nlast_two:\n        stp     b_r, a_r, [left_r]\n        b       swapped\n"],
       ["        b.lo    swap_loop                   // stop once the pointers meet or cross\n", "        b.lo    swap_loop\nswapped:\n"]],
    ],
    [
      "rotate-by-k", "str",
      [["        ldr     first_r, [base_r]           // one turn: the first element steps out,\n",
        "        ldp     w1, w2, [base_r]\n        ldp     w3, w4, [base_r, 8]\n        ldp     w5, w6, [base_r, 16]\n        ldp     w7, w10, [base_r, 24]\n" +
        "        stp     w2, w3, [base_r]\n        stp     w4, w5, [base_r, 8]\n        stp     w6, w7, [base_r, 16]\n        stp     w10, w1, [base_r, 24]\n        b       turned\n"],
       ["        str     w10, [base_r, w11, sxtw 2]\n", ""],
       ["        str     first_r, [base_r, w11, sxtw 2] // and the first one re-enters at the end\n", "turned:\n"]],
    ],
    [
      "vending-machine-brain", "str",
      [["        ldr     x10, =sold\n        ldr     w11, [x10]\n        add     w11, w11, 1\n        str     w11, [x10]\n",
        "        ldr     x9, =credit\n        ldr     w11, [x9, 4]                // sold, the word behind credit\n        add     w11, w11, 1\n        stp     credit_r, w11, [x9]\n        b       c_done\n"],
       ["        str     credit_r, [x9]\n", "        ldr     w11, [x9, 4]\n        stp     credit_r, w11, [x9]\n"]],
    ],
    ["count-by-sevens", "cmp", [["cmp     i_r, limit_r\n        b.le", "subs    x9, limit_r, i_r\n        b.ge"]]],
    [
      "count-by-sevens", "cmp",
      [["        mov     i_r, 7                      // first multiple\n", "        mov     i_r, 7\n        sdiv    limit_r, limit_r, i_r\n        cbz     limit_r, sevens_done\n"],
       ["        b       sevens_test\n", ""],
       ["sevens_test:\n        cmp     i_r, limit_r\n        b.le    sevens_loop\n", "        sub     limit_r, limit_r, 1\n        cbnz    limit_r, sevens_loop\nsevens_done:\n"]],
    ],
    [
      "the-multiplication-table", "cmp",
      [["        mov     row_r, 1\n        b       row_test\n", "        cbz     n_r, all_done\n        mov     row_r, 1\n        mov     x24, n_r\n"],
       ["        b       col_test\n", "        mov     x25, n_r\n"],
       ["col_test:\n        cmp     col_r, n_r\n        b.le    col_loop\n", "        sub     x25, x25, 1\n        cbnz    x25, col_loop\n"],
       ["row_test:\n        cmp     row_r, n_r\n        b.le    row_loop\n", "        sub     x24, x24, 1\n        cbnz    x24, row_loop\nall_done:\n"]],
    ],
    [
      "the-multiplication-table", "cmp",
      [["cmp     col_r, n_r\n        b.le", "subs    x9, n_r, col_r\n        b.ge"], ["cmp     row_r, n_r\n        b.le", "subs    x9, n_r, row_r\n        b.ge"]],
    ],
    ["pick-the-bigger-one", "cmp", [["cmp     b_r, a_r", "subs    x9, b_r, a_r"]]],
    ["the-overeager-counter", "sub", [["sub     i_r, i_r, 1", "subs    i_r, i_r, 1"]]],
    ["warm-up-the-registers", "sub", [["sub     result_r, result_r, c_r", "subs    result_r, result_r, c_r"]]],
    ["warm-up-the-registers", "sub", [["sub     result_r, result_r, c_r", "neg     c_r, c_r\n        add     result_r, result_r, c_r"]]],
    [
      "fizzbuzz-by-hand", "udiv",
      [["mov     x9, 3\n        udiv", "mov     x9, 3\n        sdiv"], ["mov     x9, 5\n        udiv", "mov     x9, 5\n        sdiv"]],
    ],
    ["fibonacci-goes-large", "add", [["add     next_r", "adds    next_r"], ["add     i_r", "adds    i_r"]]],
  ])("%s takes one without %s", async (slug, gone, edits) => {
    const source = edits.reduce((text, [from, to]) => edit(text, from, to), solutionFor(slug));
    expect(source).not.toMatch(new RegExp(`^\\s+${gone}\\s`, "m"));
    expect(await grade(codingExercise(slug), source)).toEqual({ pass: true, why: "" });
  });

  it.each(["bubble-up-the-order", "mirror-mirror", "rotate-by-k", "vending-machine-brain"])("%s still asks for a store: its starter has none", (slug) => {
    const { acceptance, starter, stdin } = codingExercise(slug);
    expect(checkExercise(acceptance, runToSnapshot(starter, [], stdin), starter).structural[0]).toMatchObject({ pass: false });
  });
});
