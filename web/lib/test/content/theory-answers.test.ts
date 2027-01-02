import { describe, expect, it } from "vitest";
import { typedAnswerIsRight } from "@/lib/content/theory-answers";
import { loadExercise } from "@/lib/content/exercises";

describe("typedAnswerIsRight", () => {
  it("ignores case and the spaces around an answer", () => {
    expect(typedAnswerIsRight(["ldr"], "  LDR ")).toBe(true);
    expect(typedAnswerIsRight([" b.ge "], "B.GE")).toBe(true);
  });

  it("takes any of the accepted spellings and nothing else", () => {
    expect(typedAnswerIsRight(["b.ge", "bge"], "bge")).toBe(true);
    expect(typedAnswerIsRight(["b.ge", "bge"], "b.gt")).toBe(false);
    expect(typedAnswerIsRight(["ldr"], "")).toBe(false);
    expect(typedAnswerIsRight(["ldr"], "l dr")).toBe(false);
  });

  // Each right one builds under GNU as and does here what the first answer does, and each wrong one does not.
  it.each([
    ["floating-point", ".___ 0r5.0", ["float", "single"], ["double", "word"]],
    ["floating-point", "___ s0, s1", ["fcmp", "fcmpe"], ["cmp", "fsub"]],
    ["external-data", ".___ 10 * 4", ["skip", "space", "zero", "fill"], ["word", "balign"]],
    ["external-data", ".___ 0", ["dword", "quad", "xword", "8byte"], ["word", "long", "double", "skip"]],
    ["external-data", ".___ myvar_m", ["global", "globl"], ["extern", "local"]],
    ["arrays", "x20, ___ 2]", ["lsl", "sxtx"], ["sxtw", "uxtw"]],
    ["arrays", "w20, ___ 2]", ["sxtw", "uxtw"], ["lsl", "sxtx"]],
    ["frame-stack", "w21, ___]", ["sxtw", "sxtw 0"], ["uxtw", "sxtx"]],
    ["frame-stack", ".___ 4", ["balign"], ["align", "p2align"]],
    ["frame-stack", "-20 & ___", ["-16", "~15", "~0xF", "-0x10"], ["16", "15", "-15"]],
    ["strings", "sub     w10, w10, ___", ["32", "' '", "('a' - 'A')"], ["'A' - 'a'", "20"]],
    // A character GNU as reads as the digit 0, whose code is 48.
    ["strings", "cmp     w10, ___", ["0", "0b0"], ["'\\0'", "'0'"]],
    ["strings", "[x20, ___]", ["24", "3 * 8", "8*3"], ["3", "3 * 4"]],
    ["subroutines", "___ // branch back", ["ret", "ret lr", "br x30"], ["b x30", "blr x30"]],
    ["io", "%___", ["ld", "lld"], ["d", "lu"]],
  ])("grades blanks-%s, %s", (set, line, right, wrong) => {
    const exercise = loadExercise(`blanks-${set}`);
    if (exercise?.variant !== "blanks") throw new Error("expected a blanks set");
    const item = exercise.blanks.find(({ code }) => code.includes(line));
    if (!item) throw new Error(`no blank has ${line}`);
    expect(right.filter((answer) => !typedAnswerIsRight(item.blanks, answer))).toEqual([]);
    expect(wrong.filter((answer) => typedAnswerIsRight(item.blanks, answer))).toEqual([]);
  });
});
