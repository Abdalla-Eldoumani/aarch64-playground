import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkExercise,
  type CheckerSnapshot,
  type HiddenRunOutcome,
} from "@/lib/content/exercise-checker";
import type { Acceptance, HiddenCase } from "@/lib/content/exercise-schema";
import { checkHiddenCase, frameNoteText } from "@/lib/content/hidden-checker";

// Plain mock snapshots: no React, and no wasm but where a test says so. Every register defaults to zero and
// each case overrides only what it exercises.
const ZERO = `0x${"0".repeat(16)}`;

function regs(over: Record<number, string>): string[] {
  const list = Array<string>(31).fill(ZERO);
  for (const [index, value] of Object.entries(over)) list[Number(index)] = value;
  return list;
}

function snap(over: Partial<CheckerSnapshot> = {}): CheckerSnapshot {
  return { registers: regs({}), sp: ZERO, exitCode: 0, stdout: "", ...over };
}

/** Encode a value as the emulator's 64-bit hex register string. */
function hex(value: number | bigint): string {
  return `0x${BigInt.asUintN(64, BigInt(value)).toString(16).padStart(16, "0")}`;
}

describe("checkExercise result assertions", () => {
  it("passes a register that equals the expectation and reports expected/actual", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "x0", equals: 120 }] };
    const result = checkExercise(acc, snap({ registers: regs({ 0: hex(120) }) }), "");
    expect(result.pass).toBe(true);
    expect(result.results[0].pass).toBe(true);
    expect(result.results[0].expected).toBe("120");
    expect(result.results[0].actual).toBe("120");
  });

  it("fails a register that does not equal the expectation, showing the observed value", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "x0", equals: 120 }] };
    const result = checkExercise(acc, snap(), "");
    expect(result.pass).toBe(false);
    expect(result.results[0].pass).toBe(false);
    expect(result.results[0].expected).toBe("120");
    expect(result.results[0].actual).toBe("0");
  });

  it("matches a negative expectation against the two's-complement register value", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "x0", equals: -1 }] };
    const result = checkExercise(acc, snap({ registers: regs({ 0: hex(-1) }) }), "");
    expect(result.results[0].pass).toBe(true);
    expect(result.results[0].actual).toBe("-1");
  });

  it("reads the stack pointer for an sp register assertion", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "sp", equals: 120 }] };
    expect(checkExercise(acc, snap({ sp: hex(120) }), "").results[0].pass).toBe(true);
  });

  it("reports a register that cannot be read as unavailable", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "x0", equals: 1 }] };
    const result = checkExercise(acc, snap({ registers: [] }), "");
    expect(result.results[0].pass).toBe(false);
    expect(result.results[0].actual).toBe("unavailable");
  });

  it("checks the exit code, passing on a match and failing otherwise", () => {
    const acc: Acceptance = { results: [{ kind: "exit", equals: 0 }] };
    expect(checkExercise(acc, snap({ exitCode: 0 }), "").results[0].pass).toBe(true);
    const fail = checkExercise(acc, snap({ exitCode: 1 }), "");
    expect(fail.results[0].pass).toBe(false);
    expect(fail.results[0].actual).toBe("1");
    expect(checkExercise(acc, snap({ exitCode: null }), "").results[0].actual).toBe(
      "none (the program did not finish)",
    );
  });

  it("checks stdout for an exact match", () => {
    const acc: Acceptance = { results: [{ kind: "stdout", equals: "120\n" }] };
    expect(checkExercise(acc, snap({ stdout: "120\n" }), "").results[0].pass).toBe(true);
    expect(checkExercise(acc, snap({ stdout: "121\n" }), "").results[0].pass).toBe(false);
  });

  it("checks stdout against a declared pattern", () => {
    const acc: Acceptance = { results: [{ kind: "stdout", matches: "result = \\d+" }] };
    expect(checkExercise(acc, snap({ stdout: "result = 120\n" }), "").results[0].pass).toBe(true);
    expect(checkExercise(acc, snap({ stdout: "no number here\n" }), "").results[0].pass).toBe(false);
  });
});

describe("checkExercise structural assertions", () => {
  const usesBlt: Acceptance = {
    results: [{ kind: "exit", equals: 0 }],
    structural: [{ kind: "uses-instruction", mnemonic: "b.lt" }],
  };

  it("passes uses-instruction when the mnemonic is present in real code", () => {
    expect(checkExercise(usesBlt, snap(), "    b.lt loop\n").structural[0].pass).toBe(true);
  });

  it("fails uses-instruction when the mnemonic is absent", () => {
    expect(checkExercise(usesBlt, snap(), "    add x0, x0, 1\n").structural[0].pass).toBe(false);
  });

  it("does not count a mnemonic that appears only inside a comment", () => {
    const source = "    add x0, x0, 1   // could use b.lt here\n";
    expect(checkExercise(usesBlt, snap(), source).structural[0].pass).toBe(false);
  });

  it("matches the mnemonic as a standalone token, not a substring", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "uses-instruction", mnemonic: "sub" }],
    };
    expect(checkExercise(acc, snap(), "    subs x0, x0, 1\n").structural[0].pass).toBe(false);
  });

  const uses = (mnemonic: string, source: string) =>
    checkExercise({ results: [{ kind: "exit", equals: 0 }], structural: [{ kind: "uses-instruction", mnemonic }] }, snap(), source)
      .structural[0].pass;

  it("takes any one of the instructions a rule names", () => {
    expect(uses("sub or subs", "    sub x0, x0, 1\n")).toBe(true);
    expect(uses("sub or subs", "    subs x0, x0, 1\n")).toBe(true);
    expect(uses("sub or subs", "    add x0, x0, 1\n")).toBe(false);
  });

  it.each([
    ["two values through a pointer", "stp     w11, w10, [x9]", true],
    ["two through a name for one", "stp b_r, a_r, [base_r], 8", true],
    ["the frame's record", "stp     fp, lr, [sp, -16]!", false],
    ["registers saved in the frame", "stp x19, x20, [ fp, 16]", false],
    ["... by its number", "stp\tx19, x20, [x29, 16]", false],
    ["... by another name", "define(frame, x29)\n    stp x19, x20, [frame, 16]", false],
    ["... by a name for that name", "define(`frame', `fp')\ndefine(mine, frame)\n    stp x19, x20, [mine, 16]", false],
    ["... by a name the assembler knows", "frame .req x29\n    stp x19, x20, [frame, 16]", false],
    ["two through a pointer beside another name for fp", "define(frame, x29)\ndefine(base_r, x19)\n    stp w9, w10, [base_r]", true],
  ])("counts a stp beside str when it stores %s: %s", (_, line, expected) => {
    expect(uses("str or stp", `    ${line}\n    ret\n`)).toBe(expected);
    // Asked for alone, any stp will do: that is how an exercise asks for a frame.
    expect(uses("stp", `    ${line}\n    ret\n`)).toBe(true);
  });

  it("knows a name given above the function a rule looks in", () => {
    const acceptance: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "uses-instruction", mnemonic: "str or stp", in: "fill" }],
    };
    const fill = (base: string) => `define(frame, x29)\nfill:\n    stp x19, x20, [${base}, 16]\n    ret\n`;
    expect(checkExercise(acceptance, snap(), fill("frame")).structural[0].pass).toBe(false);
    expect(checkExercise(acceptance, snap(), fill("x9")).structural[0].pass).toBe(true);
  });

  it("fails forbids-literal when the number is used in real code", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: 120 }],
    };
    expect(checkExercise(acc, snap(), "    mov x0, 120\n").structural[0].pass).toBe(false);
  });

  it("passes forbids-literal when the number appears only inside a comment", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: 120 }],
    };
    expect(checkExercise(acc, snap(), "    mov x0, 5   // not 120\n").structural[0].pass).toBe(true);
  });

  it("passes forbids-literal for a longer number that merely contains the digits", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: 120 }],
    };
    expect(checkExercise(acc, snap(), "    mov x0, 1200\n").structural[0].pass).toBe(true);
  });

  it("forbids a string literal as a plain substring", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: "printf" }],
    };
    expect(checkExercise(acc, snap(), "    bl printf\n").structural[0].pass).toBe(false);
    expect(checkExercise(acc, snap(), "    bl puts\n").structural[0].pass).toBe(true);
  });
});

describe("checkExercise aggregation", () => {
  const multi: Acceptance = {
    results: [
      { kind: "register", reg: "x0", equals: 120 },
      { kind: "exit", equals: 0 },
    ],
    structural: [{ kind: "uses-instruction", mnemonic: "b.lt" }],
  };

  it("passes overall only when every result and structural check passes", () => {
    const result = checkExercise(
      multi,
      snap({ registers: regs({ 0: hex(120) }), exitCode: 0 }),
      "    b.lt loop\n",
    );
    expect(result.pass).toBe(true);
    expect(result.summary).toMatch(/all checks passed/i);
  });

  it("fails overall and names the failed count when checks fail", () => {
    const result = checkExercise(
      multi,
      snap({ registers: regs({ 0: hex(5) }), exitCode: 1 }),
      "    add x0, x0, 1\n",
    );
    expect(result.pass).toBe(false);
    expect(result.summary).toBe("0 of 3 checks passing");
    expect(result.results[0].expected).toBe("120");
    expect(result.results[0].actual).toBe("5");
  });

  it("fills a failing result only from the declared checks and the student's own run", () => {
    const acc: Acceptance = {
      results: [
        { kind: "register", reg: "x0", equals: 55 },
        { kind: "stdout", equals: "sum = 55\n" },
      ],
      structural: [{ kind: "forbids-instruction", mnemonics: ["mul", "madd"] }],
    };
    const result = checkExercise(
      acc,
      snap({ registers: regs({ 0: hex(42) }), stdout: "sum = 42\n" }),
      "    madd x0, x1, x2, x3\n",
    );
    // Every value outside the echoed assertions, listed by hand: the spec's
    // own numbers and text, and what this run and this source produced.
    const values = [
      ...result.results.flatMap((r) => [r.expected, r.actual]),
      ...result.structural.map((s) => s.found),
      result.summary,
    ];
    expect(values).toEqual([
      "55",
      "42",
      '"sum = 55\\n"',
      '"sum = 42\\n"',
      "madd",
      "0 of 3 checks passing",
    ]);
    expect(Object.keys(result).sort()).toEqual(["pass", "results", "structural", "summary"]);
  });
});

describe("checkExercise comment stripping and token edges", () => {
  const usesBlt: Acceptance = {
    results: [{ kind: "exit", equals: 0 }],
    structural: [{ kind: "uses-instruction", mnemonic: "b.lt" }],
  };

  it("does not count a mnemonic inside a block comment", () => {
    const source = "    add x0, x0, 1\n/* the fix would be\n   b.lt loop */\n";
    expect(checkExercise(usesBlt, snap(), source).structural[0].pass).toBe(false);
  });

  it("strips a // sequence that only exists inside a block comment", () => {
    const source = "/* see // b.lt note */    add x0, x0, 1\n";
    expect(checkExercise(usesBlt, snap(), source).structural[0].pass).toBe(false);
  });

  it("counts a mnemonic at the very start of the source (string-edge boundary)", () => {
    expect(checkExercise(usesBlt, snap(), "b.lt loop\n").structural[0].pass).toBe(true);
  });

  it("matches mnemonics case-insensitively", () => {
    expect(checkExercise(usesBlt, snap(), "    B.LT loop\n").structural[0].pass).toBe(true);
  });

  it("forbidding 12 does not trip the hex literal 0x12", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: 12 }],
    };
    expect(checkExercise(acc, snap(), "    mov x0, 0x12\n").structural[0].pass).toBe(true);
    expect(checkExercise(acc, snap(), "    mov x0, 12\n").structural[0].pass).toBe(false);
  });

  it("does not count a mnemonic inside a string or a label as the instruction", () => {
    const usesMul: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "uses-instruction", mnemonic: "mul" }],
    };
    const inString = 'fmt:    .string "mul x0, x1, x2"\n        add x0, x1, x2\n';
    expect(checkExercise(usesMul, snap(), inString).structural[0].pass).toBe(false);
    const asLabel = "mul:    add x0, x1, x2\n        ret\n";
    expect(checkExercise(usesMul, snap(), asLabel).structural[0].pass).toBe(false);
    const real = "top:    mul x0, x1, x2\n";
    expect(checkExercise(usesMul, snap(), real).structural[0].pass).toBe(true);
  });

  it("does not trip a forbidden instruction the program only prints", () => {
    const noMul: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-instruction", mnemonics: ["mul"] }],
    };
    const prints = 'msg:    .string "no mul here"\n        add x0, x0, x0\n';
    expect(checkExercise(noMul, snap(), prints).structural[0].pass).toBe(true);
  });

  it("keeps a // inside a string as text rather than a comment", () => {
    const noExample: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: "example" }],
    };
    // The text after the // is still the string, so the forbidden word is there.
    const source = 'url:    .string "http://example"\n';
    expect(checkExercise(noExample, snap(), source).structural[0].pass).toBe(false);
    const commentOnly = "        ret // see http://example\n";
    expect(checkExercise(noExample, snap(), commentOnly).structural[0].pass).toBe(true);
  });

  it("reads a # line as a comment, and a # after a mnemonic as a number", () => {
    const no7: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: 7 }],
    };
    expect(checkExercise(no7, snap(), "# 7 rows\nmain: # 7 more\n    ret\n").structural[0].pass).toBe(true);
    expect(checkExercise(no7, snap(), "main: mov x0, #7\n").structural[0].pass).toBe(false);
  });

  it("reads a note after a ; as a comment, and a statement after one as code", () => {
    const uses = (source: string) => checkExercise(usesBlt, snap(), source).structural[0].pass;
    expect(uses("    cmp x0, 9 ; then b.lt goes back\n")).toBe(false);
    expect(uses("    cmp x0, 9 ; b.lt loop\n")).toBe(true);
    const inFact: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-instruction", mnemonics: ["mul"], in: "fact" }],
    };
    const fact = (line: string) => checkExercise(inFact, snap(), `    ret ; fact: nop ; ${line}\n`).structural[0].pass;
    expect(fact("add x0, x0, x0 ; in place of a mul")).toBe(true);
    // Behind a note there is nothing else.
    expect(fact("add x0, x0, x0 ; twice ; mul x0, x0, x0")).toBe(true);
    expect(fact("mul x0, x0, x0")).toBe(false);
  });

  it.each([
    ["nop ; `mul w0, w1, w2'"],
    ["k = 1 ; define(m, mul)", "m w0, w1, w2"],
    ["k = 1 ; define(sq, `mul w0, w1, w2')", "sq"],
    ["define(first, nop)", "nop ; first ; mul w0, w1, w2"],
    ["define(first, `here:')", "nop ; first mul w0, w1, w2"],
    ["define(pass, `$1, $2, $3')", "nop ; pass(mul w0, w1, w2)"],
    ["nop ; changecom mul w0, w1, w2"],
  ])("finds what m4 writes after a ;: %s", (...lines) => {
    const noMul: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-instruction", mnemonics: ["mul"] }],
    };
    const source = [".text", ".global main", "main: mov w1, 6", "mov w2, 7", ...lines, "ret", ""].join("\n");
    const { Emulator } = createRequire(import.meta.url)(
      path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
    ) as typeof import("@/lib/wasm-node/aarch64_emulator");
    const machine = new Emulator();
    machine.assemble_and_load(source);
    machine.run_until_break(100);
    expect(Number(machine.get_register(0))).toBe(42);
    machine.free();
    expect(checkExercise(noMul, snap(), source).structural[0]).toMatchObject({ pass: false, found: "mul" });
  });

  it("catches a forbidden number written in hex", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: 120 }],
    };
    // 120 is 0x78; spelling it in hex is still hardcoding it.
    expect(checkExercise(acc, snap(), "    mov x0, 0x78\n").structural[0].pass).toBe(false);
    expect(checkExercise(acc, snap(), "    mov x0, #0X0078\n").structural[0].pass).toBe(false);
    expect(checkExercise(acc, snap(), "    mov x0, 0x780\n").structural[0].pass).toBe(true);
  });

  it("passes a forbidden string that appears only inside a comment", () => {
    const acc: Acceptance = {
      results: [{ kind: "exit", equals: 0 }],
      structural: [{ kind: "forbids-literal", value: "printf" }],
    };
    expect(checkExercise(acc, snap(), "    bl puts   // not printf\n").structural[0].pass).toBe(true);
  });

  it("evaluates zero structural checks when the acceptance declares none", () => {
    const acc: Acceptance = { results: [{ kind: "exit", equals: 0 }] };
    const result = checkExercise(acc, snap({ exitCode: 0 }), "anything");
    expect(result.structural).toEqual([]);
    expect(result.pass).toBe(true);
    expect(result.summary).toBe("all checks passed");
  });
});

describe("checkExercise defensive result evaluation", () => {
  it("reports an un-compilable stdout pattern as a failing check, never a throw", () => {
    const acc: Acceptance = { results: [{ kind: "stdout", matches: "(" }] };
    const result = checkExercise(acc, snap({ stdout: "(" }), "");
    expect(result.results[0].pass).toBe(false);
    expect(result.results[0].expected).toBe("/(/");
    expect(result.results[0].actual).toBe("(invalid pattern)");
  });

  it("clips a long observed stdout to 200 characters plus an ellipsis", () => {
    const acc: Acceptance = { results: [{ kind: "stdout", equals: "short\n" }] };
    const observed = "y".repeat(450);
    const result = checkExercise(acc, snap({ stdout: observed }), "");
    expect(result.results[0].pass).toBe(false);
    // display() JSON-quotes the clipped value: 200 kept chars + "..." inside quotes.
    expect(result.results[0].actual).toBe(`"${"y".repeat(200)}..."`);
  });

  it("never passes a register check whose expectation is not an integer", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "x0", equals: 0.5 }] };
    const result = checkExercise(acc, snap(), "");
    expect(result.results[0].pass).toBe(false);
    expect(result.results[0].expected).toBe("0.5");
  });

  it("reports x31 as unavailable (only x0-x30 and sp exist)", () => {
    const acc: Acceptance = { results: [{ kind: "register", reg: "x31", equals: 0 }] };
    const result = checkExercise(acc, snap(), "");
    expect(result.results[0].pass).toBe(false);
    expect(result.results[0].actual).toBe("unavailable");
  });
});

describe("checkExercise scoped and forbidden instructions", () => {
  const program = [
    "fact:",
    "        stp     x29, x30, [sp, -16]!",
    "        cmp     x0, 1",
    "        b.le    fact_base",
    "fact_base:",
    "        ret",
    "        .global main",
    "main:",
    "        bl      fact",
    "        madd    x0, x1, x2, xzr",
  ].join("\n");

  it("counts an instruction only inside the function an `in` names", () => {
    const acc: Acceptance = {
      results: [],
      structural: [
        { kind: "uses-instruction", mnemonic: "bl fact", in: "fact" },
        { kind: "uses-instruction", mnemonic: "bl fact", in: "main" },
        { kind: "uses-instruction", mnemonic: "stp", in: "fact" },
      ],
    };
    const passes = checkExercise(acc, snap(), program).structural.map((check) => check.pass);
    expect(passes).toEqual([false, true, true]);
  });

  it("keeps a loop label inside its function, since nothing calls it", () => {
    const acc: Acceptance = {
      results: [],
      structural: [{ kind: "uses-instruction", mnemonic: "ret", in: "fact" }],
    };
    expect(checkExercise(acc, snap(), program).structural[0].pass).toBe(true);
  });

  it("matches a mnemonic with its operand across column padding", () => {
    const acc: Acceptance = {
      results: [],
      structural: [{ kind: "uses-instruction", mnemonic: "bl fact" }],
    };
    expect(checkExercise(acc, snap(), "        bl\t\tfact\n").structural[0].pass).toBe(true);
  });

  it("fails a check scoped to a function the program never defines", () => {
    const acc: Acceptance = {
      results: [],
      structural: [{ kind: "uses-instruction", mnemonic: "ret", in: "double_it" }],
    };
    const check = checkExercise(acc, snap(), program).structural[0];
    expect(check.pass).toBe(false);
    expect(check.scopeMissing).toBe(true);
  });

  it("names the first forbidden instruction a program uses", () => {
    const acc: Acceptance = {
      results: [],
      structural: [{ kind: "forbids-instruction", mnemonics: ["mul", "madd"] }],
    };
    const check = checkExercise(acc, snap(), program).structural[0];
    expect(check.pass).toBe(false);
    expect(check.found).toBe("madd");
    const clean = checkExercise(acc, snap(), "        lsl x0, x0, 3\n").structural[0];
    expect(clean.pass).toBe(true);
    expect(clean.found).toBeUndefined();
  });

  it("scopes a forbidden register to one function", () => {
    const helper = [
      "double_it:",
      "        add     x9, x0, x0",
      "        ret",
      "        .global main",
      "main:",
      "        mov     x19, 100",
    ].join("\n");
    const acc: Acceptance = {
      results: [],
      structural: [{ kind: "forbids-instruction", mnemonics: ["x19", "w19"], in: "double_it" }],
    };
    expect(checkExercise(acc, snap(), helper).structural[0].pass).toBe(true);
    const trampling = helper.replace("add     x9, x0, x0", "add     x19, x0, x0");
    expect(checkExercise(acc, snap(), trampling).structural[0].pass).toBe(false);
  });
});

describe("checkHiddenCase", () => {
  const testCase: HiddenCase = { stdin: "5\n", stdout: "25\n", exitCode: 0 };
  function run(over: Partial<HiddenRunOutcome> = {}): HiddenRunOutcome {
    return {
      assembleError: null,
      error: null,
      errorLine: null,
      finished: true,
      stdout: "25\n",
      exitCode: 0,
      stackBalanced: true,
      frameIntact: true,
      frameNotes: [],
      ...over,
    };
  }

  it("passes a run that matches on output, status, and both stack rules", () => {
    expect(checkHiddenCase(testCase, run())).toEqual({ pass: true, miss: null, detail: "" });
  });

  it("does not judge sp when the program ended without returning from main", () => {
    expect(checkHiddenCase(testCase, run({ stackBalanced: null })).pass).toBe(true);
  });

  it("reports the first cause, and only the student's own side of it", () => {
    expect(checkHiddenCase(testCase, run({ assembleError: "bad line" })).miss).toBe("assemble");
    expect(checkHiddenCase(testCase, run({ error: "bus error", stdout: "" })).miss).toBe("fault");
    expect(checkHiddenCase(testCase, run({ finished: false, exitCode: null })).miss).toBe("unfinished");
    const wrong = checkHiddenCase(testCase, run({ stdout: "24\n", exitCode: 3 }));
    expect(wrong.miss).toBe("stdout");
    expect(wrong.detail).toBe(JSON.stringify("24\n"));
    expect(wrong.detail).not.toContain("25");
    expect(checkHiddenCase(testCase, run({ exitCode: 3 })).detail).toBe("3");
    expect(checkHiddenCase(testCase, run({ stackBalanced: false })).miss).toBe("stack");
    expect(checkHiddenCase(testCase, run({ frameIntact: false })).miss).toBe("frame");
  });

  // A call made with sp off a multiple of 16, the note the run makes for it.
  const misaligned = { kind: "sp", fn: "bump", line: 24, by: "main" } as const;
  // x19 changed by a call, in a program that shares it.
  const shared = { kind: "callee", fn: "tick", line: 30, register: 19, shared: true } as const;

  it("fails a case for a stack rule a call broke, after every other cause, in the first note's words", () => {
    const noted = run({ frameNotes: [misaligned, { ...misaligned, line: 40 }] });
    expect(checkHiddenCase(testCase, noted)).toEqual({
      pass: false,
      miss: "calls",
      detail: "line 24 in main calls bump with sp not a multiple of 16",
    });
    expect(checkHiddenCase(testCase, { ...noted, frameIntact: false }).miss).toBe("frame");
    expect(checkHiddenCase(testCase, { ...noted, stdout: "24\n" }).miss).toBe("stdout");
  });

  it("passes a case whose only notes are of shared registers, and still finds a broken rule behind one", () => {
    expect(checkHiddenCase(testCase, run({ frameNotes: [shared] }))).toEqual({ pass: true, miss: null, detail: "" });
    expect(checkHiddenCase(testCase, run({ frameNotes: [shared, misaligned] })).detail).toContain("calls bump");
  });
});

describe("frameNoteText", () => {
  it("names each call by its line and the function it entered", () => {
    expect(frameNoteText({ kind: "sp", fn: "0x00400034", line: 22, by: "main" })).toBe(
      "line 22 in main calls 0x00400034 with sp not a multiple of 16",
    );
    expect(frameNoteText({ kind: "fp", fn: "main", line: null, at: 28, by: "fill" })).toBe(
      "line 28 in fill wrote over main's saved fp",
    );
    expect(frameNoteText({ kind: "lr", fn: "tidy", line: 53, at: 20, by: "clear" })).toBe(
      "line 20 in clear wrote over the saved lr of tidy, called on line 53",
    );
    expect(frameNoteText({ kind: "fpChanged", fn: "set_up", line: 36 })).toBe(
      "set_up, called on line 36, changed fp and did not put it back",
    );
    expect(frameNoteText({ kind: "callee", fn: "double_it", line: 42, register: 20 })).toBe(
      "double_it, called on line 42, changed x20 and did not put it back. " +
        "x19 to x28 are callee-saved: a function that uses one must save it first and put it back before it returns.",
    );
  });

  it("says a shared register does not count, in place of the rule", () => {
    expect(frameNoteText({ kind: "callee", fn: "tick", line: 49, register: 19, shared: true })).toBe(
      "tick, called on line 49, changed x19 and did not put it back. " +
        "That is not counted: the whole program uses x19 as one shared variable.",
    );
  });
});
