import { afterAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { EmulatorInstance } from "@/lib/emulator/emulator";
import { runHeadless, type HeadlessMachine } from "@/lib/emulator/headless-run";
import { yieldToEventLoop } from "@/lib/emulator/run-loop";
import { codingExercise, solutionFor } from "@/lib/test/content/helpers/grade-exercise";

vi.mock("@/lib/emulator/run-loop", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/run-loop")>();
  return { ...real, yieldToEventLoop: vi.fn(real.yieldToEventLoop) };
});

// The per-call frame notes on real programs, on the node build, collected as
// the practice checker collects them. Each fixture is written to break one
// rule; the lines named are counted by hand from the fixture's text.

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");

const emu = new Emulator();
const machine = new EmulatorInstance(emu);
afterAll(() => emu.free());

// The same machine as a wasm build without the frames exports sees it: a
// run with no frame stops and no notes.
const untracked: HeadlessMachine = Object.create(machine, {
  frames: { value: () => null },
  frameLayout: { value: () => null },
});

const fixture = (name: string) =>
  fs.readFileSync(path.join(process.cwd(), "lib/test/emulator/fixtures", name), "utf8");

/** A run's outcome with the notes and the same run without them, which is what a run that asks for none gives. */
async function bothRuns(source: string, stdin?: string) {
  const noted = await runHeadless(machine, source, [], stdin, {}, true);
  const plain = await runHeadless(untracked, source, [], stdin, {}, true);
  const off = await runHeadless(machine, source, [], stdin);
  expect(off).toEqual(plain);
  return { noted, plain };
}

describe("the per-call frame notes", () => {
  it("are not collected while the switch is off", async () => {
    const off = await runHeadless(machine, fixture("call-sp-off.s"), [], undefined);
    expect(off.frameNotes).toEqual([]);
  });

  it("note a call made with sp off a multiple of 16", async () => {
    const { noted, plain } = await bothRuns(fixture("call-sp-off.s"));
    expect(noted.frameNotes).toEqual([{ kind: "sp", fn: "twice", line: 27, by: "main" }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "42\n", exitCode: 0, stackBalanced: true });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  // No function starts where these calls go, so each is named by its address,
  // as the frames view names it.
  it.each([
    ["blr-unlisted-sp-off.s", "0x00400034", 22],
    ["section-text-sp-off.s", "0x00400030", 21],
    ["numeric-label-sp-off.s", "0x00400030", 20],
  ])("note the call in %s made with sp off, by its address", async (name, fn, line) => {
    const { noted, plain } = await bothRuns(fixture(name));
    expect(noted.frameNotes).toEqual([{ kind: "sp", fn, line, by: "main" }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "42\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("note a write over main's saved fp, and the program still passes as before", async () => {
    const { noted, plain } = await bothRuns(fixture("fp-overwrite.s"));
    expect(noted.frameNotes).toEqual([{ kind: "fp", fn: "main", line: null, at: 28, by: "fill" }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "done\n", exitCode: 0, frameIntact: true });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("note a write over main's saved fp and lr, with the fault unchanged", async () => {
    const { noted, plain } = await bothRuns(fixture("lr-overwrite.s"));
    // fill's writes 4 to 7 cover main's saved fp (4, 5) and saved lr (6, 7).
    expect(noted.frameNotes).toEqual([
      { kind: "fp", fn: "main", line: null, at: 27, by: "fill" },
      { kind: "lr", fn: "main", line: null, at: 27, by: "fill" },
    ]);
    expect(noted.error).not.toBeNull();
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("name a call that comes back with fp changed by its call site", async () => {
    const { noted, plain } = await bothRuns(fixture("own-saved-fp.s"));
    expect(noted.frameNotes).toEqual([{ kind: "fpChanged", fn: "keep", line: 37 }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "7\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  // In each, main's call comes back with fp changed by a function the call
  // reached by b or by falling through: the note names main's call, not the
  // function that holds the ret.
  it.each([
    ["tail-fp-scratch.s", "hand_on", 33],
    ["tail-own-saved-fp.s", "pass_on", 42],
    ["tail-after-epilogue.s", "add_one", 48],
    ["tail-caller-fp-scratch.s", "set_up", 37],
    ["fall-through-fp-scratch.s", "set_up", 36],
  ])("note fp changed by the call main makes in %s", async (name, fn, line) => {
    const { noted, plain } = await bothRuns(fixture(name));
    expect(noted.frameNotes).toEqual([{ kind: "fpChanged", fn, line }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "7\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("name a write over a frame that a b reached by the call that made the frame", async () => {
    const { noted, plain } = await bothRuns(fixture("tail-then-callee-writes.s"));
    // main's call to tidy on line 53 holds outer's record once tidy reaches outer by b.
    expect(noted.frameNotes).toEqual([
      { kind: "fp", fn: "tidy", line: 53, at: 20, by: "clear" },
      { kind: "fpChanged", fn: "tidy", line: 53 },
    ]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "7\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("note x19 to x28 left changed by a call", async () => {
    const { noted, plain } = await bothRuns(fixture("x20-left-changed.s"));
    expect(noted.frameNotes).toEqual([{ kind: "callee", fn: "bump", line: 34, register: 20 }]);
    expect(noted.stdout).toBe("42\n");
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("make no note for a tail call, whose ret goes back to its caller's caller", async () => {
    const { noted, plain } = await bothRuns(fixture("tail-call.s"));
    expect(noted.frameNotes).toEqual([]);
    expect(noted).toEqual(plain);
    expect(noted.stdout).toBe("7\n");
  });

  // Past a return to no caller or past its own the call stack may be stale,
  // so each of these notes nothing, there or after.
  it.each([
    ["astray-then-main.s", "7\n"],
    ["astray-deep.s", "7\n"],
    ["astray-in-recursion.s", "7\n"],
    ["astray-deep-recursion.s", "7\n"],
    ["astray-fib.s", "3\n"],
    ["astray-two-step-recursion.s", "7\n"],
    ["branch-astray.s", "7\n"],
    ["skip-caller-recursion.s", "99\n"],
    ["skip-recursion-alloc-fill.s", "99\n"],
  ])("make no note for the stray or skipping ret in %s or after it", async (name, stdout) => {
    const { noted, plain } = await bothRuns(fixture(name));
    expect(noted.frameNotes).toEqual([]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout, exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it.each([2, 4])("make no note when count_down(%i), which saves x19, returns astray", async (n) => {
    const source = fixture("astray-x19-recursion.s").replace("mov     x0, 2", `mov     x0, ${n}`);
    const { noted, plain } = await bothRuns(source);
    expect(noted.frameNotes).toEqual([]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "7\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("make no note for a call made by hand with adr and b", async () => {
    const { noted, plain } = await bothRuns(fixture("call-by-hand.s"));
    expect(noted.frameNotes).toEqual([]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "3\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("make no note for a program that keeps every rule", async () => {
    const { noted, plain } = await bothRuns(solutionFor("the-forgetful-helper"), "100 20\n");
    expect(noted.frameNotes).toEqual([]);
    expect(noted).toEqual(plain);
    expect(noted.stdout).toBe("total = 140\n");
  });

  // main goes on with x19, so it reads like a shared one. What tells on
  // double_it is the total it prints, which is graded first.
  it("note the forgetful helper's starter, which leaves x19 changed", async () => {
    const { starter } = codingExercise("the-forgetful-helper");
    const { noted, plain } = await bothRuns(starter, "100 20\n");
    expect(noted.frameNotes).toEqual([{ kind: "callee", fn: "double_it", line: 42, register: 19, shared: true }]);
    expect(noted.stdout).toBe("total = 80\n");
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  // A shared register is noted once, at its first call, however many calls change it.
  it.each([
    ["a counter main sets and a helper adds to", "shared-counter.s", "6\n", "tick", 49],
    ["a count one helper sets and another reads, though a third saves x19", "shared-set-by-helper.s", "5\n9\n", "start", 62],
  ])("mark a register the whole program shares: %s", async (_, name, stdout, fn, line) => {
    const { noted, plain } = await bothRuns(fixture(name));
    expect(noted.frameNotes).toEqual([{ kind: "callee", fn, line, register: 19, shared: true }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout, exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("note x19 to x28 changed under a caller that uses none of them", async () => {
    const { noted } = await bothRuns(fixture("own-registers.s"));
    expect(noted.stdout).toBe("1\n4\n9\n");
    expect(noted.frameNotes).toEqual([
      { kind: "callee", fn: "squares", line: 45, register: 19 },
      { kind: "callee", fn: "squares", line: 45, register: 20 },
    ]);
  });

  it("share nothing for a save that is never put back, nor for a loop written above its setup", async () => {
    const { noted } = await bothRuns(fixture("saved-not-restored.s"));
    expect(noted.stdout).toBe("6\n");
    expect(noted.frameNotes).toEqual([{ kind: "callee", fn: "total", line: 50, register: 19 }]);
  });

  it("find a broken rule after more shared changes than a run keeps notes", async () => {
    // Twenty more calls change the shared x19, then spoil leaves main's x20 changed.
    const source = fixture("shared-counter.s")
      .replace("        bl      show\n", `${"        mov     x0, 0\n        bl      tick\n".repeat(20)}        mov     x20, 7\n        bl      spoil\n        bl      show\n`)
      .replace("// show() prints", "        .balign 4\n        .global spoil\nspoil:\n        mov     x20, 8\n        ret\n\n// show() prints");
    const { frameNotes } = await runHeadless(machine, source, [], undefined, {}, true);
    expect(frameNotes.filter((note) => !note.shared)).toMatchObject([{ kind: "callee", fn: "spoil", register: 20 }]);
    expect(frameNotes.filter((note) => note.shared)).toHaveLength(1);
  });

  // x19 to x28 start at 0, where these two look as if they kept the rules.
  it("note two registers put back in each other's place", async () => {
    const { noted, plain } = await bothRuns(fixture("restored-swapped.s"));
    expect(noted.frameNotes).toEqual([
      { kind: "callee", fn: "squares", line: 50, register: 19 },
      { kind: "callee", fn: "squares", line: 50, register: 20 },
    ]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "1\n4\n9\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("note a register saved past the frame, on main's saved fp", async () => {
    const { noted, plain } = await bothRuns(fixture("saved-past-frame.s"));
    expect(noted.frameNotes).toEqual([{ kind: "fp", fn: "main", line: null, at: 24, by: "triple" }]);
    expect(noted).toMatchObject({ error: null, finished: true, stdout: "21\n", exitCode: 0 });
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("make no note for registers saved and put back as w registers", async () => {
    const source = fixture("restored-swapped.s")
      .replace("stp     x19, x20, [fp, x19_s]", "stp     w19, w20, [fp, x19_s]")
      .replace("ldp     x20, x19, [fp, x19_s]", "ldp     w19, w20, [fp, x19_s]");
    const { noted } = await bothRuns(source);
    expect(noted).toMatchObject({ stdout: "1\n4\n9\n", frameNotes: [] });
  });

  it("run a program that reads an x19 nothing set as the student saw it", async () => {
    const source = [
      "        .data", 'fmt:    .string "%ld\\n"', "        .text", "        .balign 4", "        .global main",
      "main:   stp     x29, x30, [sp, -16]!", "        ldr     x0, =fmt", "        mov     x1, x19", "        bl      printf",
      "        mov     w0, 0", "        ldp     x29, x30, [sp], 16", "        ret", "",
    ].join("\n");
    const { noted, plain } = await bothRuns(source);
    expect(noted.stdout).toBe("0\n");
    expect(noted).toEqual(plain);
  });

  // lose leaves x21 at 0, as it found it: only a second run, which starts x21
  // with another value, can show it. Nothing sets x25, so a program that reads
  // it goes another way there, and is graded on the first run alone.
  const callsLose = (between: string, setup = "nop", lose = "mov x21, 0", after = "nop") =>
    [
      "        .data", 'fmt:    .string "%ld\\n"', "        .text", "        .balign 4", "        .global lose",
      `lose:   ${lose}`, "        ret", "        .balign 4", "        .global main",
      "main:   stp     x29, x30, [sp, -16]!", `        ${setup}`, "        mov     x19, 3",
      "again:  bl      lose", ...between.split("; ").map((line) => (/^\w+:/.test(line) ? line : `        ${line}`)),
      "        subs    x19, x19, 1", "        b.ne    again", `        ${after}`,
      "        mov     w0, 0", "        ldp     x29, x30, [sp], 16", "        ret", "",
    ].join("\n");
  it.each([
    ["is counted when it goes as the first did", "nop", [{ kind: "callee", fn: "lose", line: 13, register: 21 }]],
    ["is not when it prints something else", "ldr x0, =fmt; mov x1, x25; bl printf", []],
    ["is not when it is somewhere else after as many steps", "nop; stay: cbnz x25, stay", []],
    ["is not when it ends at the same place sooner", "cbnz x25, past; nop; past: nop", []],
    ["is not when it faults on the way", "ldrb w0, [x9, x25]", []],
  ])("a second run %s", async (_, between, frameNotes) => {
    const { noted, plain } = await bothRuns(callsLose(between, "ldr x9, =fmt"));
    expect(plain).toMatchObject({ error: null, finished: true, exitCode: 0 });
    expect(noted).toEqual({ ...plain, frameNotes });
  });

  it("make a second run as far as the last stop of the first, and none when the first broke a rule", async () => {
    const stepsOfRuns = async (source: string) => {
      const steps: number[] = [];
      const counted: HeadlessMachine = Object.create(machine, {
        assembleAndLoadWithArgs: {
          value: (...args: Parameters<HeadlessMachine["assembleAndLoadWithArgs"]>) => {
            steps.push(0);
            return machine.assembleAndLoadWithArgs(...args);
          },
        },
        runUntilBreak: {
          value: (...args: Parameters<HeadlessMachine["runUntilBreak"]>) => {
            const result = machine.runUntilBreak(...args);
            steps[steps.length - 1] += result.steps_executed;
            return result;
          },
        },
      });
      await runHeadless(counted, source, [], undefined, {}, true);
      return steps;
    };
    // The halt is a stop, so a short run is made again whole, whatever it does with x19 to x28.
    expect(await stepsOfRuns(callsLose("nop"))).toEqual([26, 26]);
    expect(await stepsOfRuns(callsLose("nop", "nop", "mov x9, 0"))).toEqual([26, 26]);
    // The 2,000th stop is call 667's ret: 5 steps before the calls, 12 for each of 666 and 8 of the next.
    expect(await stepsOfRuns(manyCalls(1001))).toEqual([12_009, 8_005]);
    expect(await stepsOfRuns(callsLose("nop", "nop", "mov x21, 5"))).toEqual([26]);
  });

  // The output of each is right, x19 to x28 hold the loader's 0 before and
  // after the call that breaks the rule, and only a second run shows it.
  const wipe = (register: string) =>
    [`wipe:   mov     ${register}, 8`, `again:  sub     ${register}, ${register}, 1`, `        cbnz    ${register}, again`, "        ret", ""].join("\n");
  const MAIN = "        .balign 4\n        .global main\n";
  const PROLOGUE = "        stp     fp, lr, [sp, -16]!\n        mov     fp, sp\n";
  const EPILOGUE = "        mov     w0, 0\n        ldp     fp, lr, [sp], 16\n";
  it.each<[string, string, string, [string, string][], object]>([
    [
      "main puts x19 to x21 back before its last call, which loses x19",
      "sum-to-n", "3\n",
      [
        [MAIN, `        .balign 4\n        .global wipe\n${wipe("x19")}\n${MAIN}`],
        [PROLOGUE, "        stp     fp, lr, [sp, -48]!\n        mov     fp, sp\n        stp     x19, x20, [fp, 16]\n        str     x21, [fp, 32]\n"],
        [EPILOGUE, "        ldp     x19, x20, [fp, 16]\n        ldr     x21, [fp, 32]\n        bl      wipe\n        mov     w0, 0\n        ldp     fp, lr, [sp], 48\n"],
      ],
      { kind: "callee", fn: "wipe", register: 19 },
    ],
    [
      "main pushes x19 and x24 around scanf, as if scanf lost them, and a later call loses x24",
      "sum-to-n", "3\n",
      [
        [MAIN, `        .balign 4\n        .global wipe\n${wipe("x24")}\n${MAIN}`],
        ["        bl      scanf\n", "        stp     x19, x24, [sp, -16]!\n        bl      scanf\n        ldp     x19, x24, [sp], 16\n"],
        [EPILOGUE, `        bl      wipe\n${EPILOGUE}`],
      ],
      { kind: "callee", fn: "wipe", register: 24 },
    ],
    [
      "a compare function behind main, which order reaches by blr, loses x25 and x26",
      "bubble-up-the-order", "3\n9\n4\n7\n",
      [
        [
          MAIN,
          "        .balign 4\n        .global order\norder:\n        stp     fp, lr, [sp, -32]!\n        mov     fp, sp\n        str     x0, [fp, 16]\n        blr     x1\n" +
            "        ldr     x9, [fp, 16]\n        cbnz    w0, or_done\n        ldp     w10, w11, [x9]\n        stp     w11, w10, [x9]\n" +
            `or_done:\n        ldp     fp, lr, [sp], 32\n        ret\n\n${MAIN}`,
        ],
        [
          "        ldr     a_r, [base_r, j_r, sxtw 2]\n        add     w9, j_r, 1\n        ldr     b_r, [base_r, w9, sxtw 2]\n        cmp     a_r, b_r\n" +
            "        b.le    no_swap\n        str     b_r, [base_r, j_r, sxtw 2]\n        str     a_r, [base_r, w9, sxtw 2]\nno_swap:\n",
          "        add     x0, base_r, j_r, sxtw 2\n        ldr     x1, =before\n        bl      order\n",
        ],
        [
          `${EPILOGUE}        ret\n`,
          `${EPILOGUE}        ret\nbefore:\n        ldp     w25, w26, [x0]\n        cmp     w25, w26\n        cset    w0, le\n        mov     w25, 0\n        mov     w26, 0\n        ret\n`,
        ],
      ],
      { kind: "callee", fn: "order", register: 25 },
    ],
    [
      "a function that ends the program stores x25 over main's saved fp, and no call comes back",
      "sum-to-n", "3\n",
      [
        [MAIN, `        .balign 4\n        .global leave\nleave:\n        str     x25, [sp]\n        mov     w0, 0\n        bl      exit\n\n${MAIN}`],
        [EPILOGUE, "        bl      leave\n"],
      ],
      { kind: "fp", fn: "main", by: "leave" },
    ],
    [
      "the call that loses x27 comes back at the 2,000th stop, the last",
      "sum-to-n", "3\n",
      [
        // once takes two stops, since its ret is its first instruction, and keep takes three a call.
        [MAIN, `        .balign 4\n        .global once\nonce:   ret\n\n        .balign 4\n        .global keep\nkeep:   cbnz    x0, kept\n        mov     x27, 0\nkept:   ret\n\n${MAIN}`],
        [EPILOGUE, `        bl      once\n        mov     x22, 666\nnext:   sub     x22, x22, 1\n        mov     x0, x22\n        bl      keep\n        cbnz    x22, next\n${EPILOGUE}`],
      ],
      { kind: "callee", fn: "keep", register: 27 },
    ],
    [
      "the stops run out in a loop that sleeps, long after the call that loses x24",
      "sum-to-n", "3\n",
      [
        // Six stops for the two calls, so the 2,000th is the 1,994th sleep.
        [MAIN, `        .balign 4\n        .global wipe\n${wipe("x24")}\n${MAIN}`],
        [EPILOGUE, `        bl      wipe\n        bl      wipe\n        mov     x22, 2000\nrest:   mov     x0, 1\n        bl      usleep\n        sub     x22, x22, 1\n        cbnz    x22, rest\n${EPILOGUE}`],
      ],
      { kind: "callee", fn: "wipe", register: 24 },
    ],
  ])("note a broken rule that the loader's 0 hides: %s", async (_, slug, stdin, edits, note) => {
    const source = edits.reduce((text, [from, to]) => {
      expect(text).toContain(from);
      return text.replace(from, to);
    }, solutionFor(slug));
    const { noted, plain } = await bothRuns(source, stdin);
    expect(plain).toMatchObject({ error: null, finished: true, exitCode: 0, stdout: (await runHeadless(machine, solutionFor(slug), [], stdin)).stdout });
    expect(noted.frameNotes[0]).toMatchObject(note);
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("mark a register shared that only a function further out reads", async () => {
    // main calls pass, which calls lose and has no use for x21 itself.
    const source = callsLose("mov x0, x21", "nop", "mov x21, 5")
      .replace("again:  bl      lose", "again:  bl      pass")
      .replace("        .balign 4\n        .global main", "        .balign 4\n        .global pass\npass:   stp     x29, x30, [sp, -16]!\n        bl      lose\n        ldp     x29, x30, [sp], 16\n        ret\n        .balign 4\n        .global main");
    const { frameNotes } = await runHeadless(machine, source, [], undefined, {}, true);
    expect(frameNotes).toEqual([{ kind: "callee", fn: "lose", line: 11, register: 21, shared: true }]);
  });

  it("note a register lost in a call main makes to itself", async () => {
    // argc is 1, and 0 in the second call, which sets x21.
    const { noted } = await bothRuns(
      [
        "        .text", "        .balign 4", "        .global main", "main:   stp     x29, x30, [sp, -16]!",
        "        cbz     x0, 1f", "        mov     x0, 0", "        bl      main", "        b       2f",
        "1:      mov     x21, 0", "2:      mov     w0, 0", "        ldp     x29, x30, [sp], 16", "        ret", "",
      ].join("\n"),
    );
    expect(noted).toMatchObject({ error: null, finished: true, frameNotes: [{ kind: "callee", fn: "main", line: 7, register: 21 }] });
  });

  it("note a register lost in a call that a function qsort runs makes", async () => {
    const source = callsLose("nop", "nop", "mov x21, 0", "ldr x0, =nums; mov x1, 2; mov x2, 8; ldr x3, =by_size; bl qsort".replaceAll("; ", "\n        "))
      .replace("        .text", "        .balign 8\nnums:   .dword 2, 1\n        .text")
      .replace("again:  bl      lose", "again:  nop")
      .replace("        .balign 4\n        .global main", "        .balign 4\n        .global by_size\nby_size: stp    x29, x30, [sp, -16]!\n        bl      lose\n        ldp     x29, x30, [sp], 16\n        ret\n        .balign 4\n        .global main");
    const { noted } = await bothRuns(source);
    expect(noted).toMatchObject({ error: null, finished: true, frameNotes: [{ kind: "callee", fn: "lose", line: 13, register: 21 }] });
  });

  it("find what a call broke first in a register that a later call shares", async () => {
    // lose's first call leaves x21 at 0; main reads what mark leaves in it later.
    const source = callsLose("nop", "nop", "mov x21, 0", "bl mark; mov x0, x21".replace("; ", "\n        "))
      .replace("        .balign 4\n        .global main", "        .balign 4\n        .global mark\nmark:   mov     x21, 7\n        ret\n        .balign 4\n        .global main");
    const { frameNotes } = await runHeadless(machine, source, [], undefined, {}, true);
    expect(frameNotes).toEqual([
      { kind: "callee", fn: "lose", line: 17, register: 21 },
      { kind: "callee", fn: "mark", line: 21, register: 21, shared: true },
    ]);
  });

  it("ask for the whole call stack only when a register is lost, and for the few rows at every stop", async () => {
    const asked = { frames: 0, frameRows: 0 };
    const count = (what: keyof typeof asked) => ({ value: () => ((asked[what] += 1), machine[what]()) });
    const counted: HeadlessMachine = Object.create(machine, { frames: count("frames"), frameRows: count("frameRows") });
    // Three calls take nine stops, main's ret and the halt one each, and each of the two runs looks once before it starts.
    await runHeadless(counted, callsLose("nop", "nop", "nop"), [], undefined, {}, true);
    expect(asked).toEqual({ frames: 0, frameRows: 24 });
  });

  it.each([["first", 1], ["second", 2]])("end at once when the signal aborts in the %s run, and leave the machine to the next", async (_, last) => {
    const left = new AbortController();
    let [runs, chunksAfter] = [0, 0];
    const counted: HeadlessMachine = Object.create(machine, {
      assembleAndLoadWithArgs: {
        value: (...args: Parameters<HeadlessMachine["assembleAndLoadWithArgs"]>) => {
          runs += 1;
          return machine.assembleAndLoadWithArgs(...args);
        },
      },
      runUntilBreak: {
        value: (...args: Parameters<HeadlessMachine["runUntilBreak"]>) => {
          if (left.signal.aborted) chunksAfter += 1;
          if (runs === last) left.abort();
          return machine.runUntilBreak(...args);
        },
      },
    });
    const run = runHeadless(counted, manyCalls(1001), [], undefined, {}, true, undefined, left.signal);
    await expect(run).rejects.toMatchObject({ name: "AbortError" });
    expect([runs, chunksAfter]).toEqual([last, 0]);
    machine.assembleAndLoadWithArgs(manyCalls(1001), []);
    expect(machine.runUntilBreak(1_000_000)).toMatchObject({ hit_breakpoint: false, halted: true });
  });

  // Each run takes the whole 5,000,000-step budget, about 2.5 s on this
  // machine with or without the notes, so the three need more than 5 s.
  it("still end a ret that loops back into its own function at the step budget", { timeout: 30_000 }, async () => {
    // show calls out before saving lr, so every ret it makes goes astray.
    const { noted, plain } = await bothRuns(fixture("lr-not-saved.s"));
    expect(noted.finished).toBe(false);
    expect(noted.frameNotes).toEqual([]);
    expect({ ...noted, frameNotes: [] }).toEqual(plain);
  });

  it("clear its breakpoints, so the next run on the machine goes straight through", async () => {
    await runHeadless(machine, fixture("x20-left-changed.s"), [], undefined, {}, true);
    machine.assembleAndLoadWithArgs(fixture("x20-left-changed.s"), []);
    const slice = machine.runUntilBreak(1_000_000);
    expect(slice.hit_breakpoint).toBe(false);
    expect(slice.halted).toBe(true);
  });
});

// main calls count(1) to count(1000), after `spin` turns of a three-step loop
// with no call. count leaves fp changed once its argument reaches `from`, so
// a note means call number `from` was checked.
const manyCalls = (from: number, spin = 0) => `define(fp, x29)
define(lr, x30)
define(i_r, x19)

.text

// count(x0 = i): leaves fp changed once i reaches ${from} (bug: fp is the caller's)
        .balign 4
        .global count
count:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x9, =${from}
        cmp     x0, x9
        ldp     fp, lr, [sp], 16
        b.lt    count_done
        mov     fp, x0
count_done:
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x10, =${spin}
spin:
        cbz     x10, spun
        sub     x10, x10, 1
        b       spin
spun:
        mov     i_r, 1
call_next:
        mov     x0, i_r
        bl      count
        add     i_r, i_r, 1
        cmp     i_r, 1000
        b.le    call_next

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

describe("how many calls a run checks", () => {
  // A call takes three of the run's 2,000 stops: its entry, its ret and its
  // return. fp is checked at the return, so call 666's return is stop 1,998.
  it("check the first 666 calls of a run that makes them straight away, and no later one", async () => {
    // main's call to count is line 36.
    const checked = await runHeadless(machine, manyCalls(666), [], undefined, {}, true);
    expect(checked.frameNotes).toEqual([{ kind: "fpChanged", fn: "count", line: 36 }]);
    expect((await runHeadless(machine, manyCalls(667), [], undefined, {}, true)).frameNotes).toEqual([]);
  });

  it("check the first 660 calls after 20 sleeps, which take a stop each", async () => {
    const sleeps = (from: number) => manyCalls(from).replace("spun:\n", `spun:\n${"        mov     x0, 1\n        bl      usleep\n".repeat(20)}`);
    expect((await runHeadless(machine, sleeps(660), [], undefined, {}, true)).frameNotes).toHaveLength(1);
    expect((await runHeadless(machine, sleeps(661), [], undefined, {}, true)).frameNotes).toEqual([]);
  });

  // Every 250,000 steps with no stop also take a stop. A run that finishes
  // within the 5,000,000-step budget spends at most 19 that way, leaving 660.
  it("check the first 660 calls after 4,752,000 steps with no call", { timeout: 30_000 }, async () => {
    const checked = await runHeadless(machine, manyCalls(660, 1_584_000), [], undefined, {}, true);
    expect(checked).toMatchObject({ finished: true, exitCode: 0 });
    expect(checked.frameNotes).toHaveLength(1);
    expect((await runHeadless(machine, manyCalls(661, 1_584_000), [], undefined, {}, true)).frameNotes).toEqual([]);
  });
});

describe("the page's turn", () => {
  const turnsDuring = async (work: () => Promise<unknown>) => {
    vi.mocked(yieldToEventLoop).mockClear();
    await work();
    return vi.mocked(yieldToEventLoop).mock.calls.length;
  };

  it("comes many times in one long run, and between short ones", { timeout: 30_000 }, async () => {
    // About 4,750,000 steps, which take seconds.
    expect(await turnsDuring(() => runHeadless(machine, manyCalls(1, 1_584_000), [], undefined))).toBeGreaterThan(25);
    const short = async () => {
      for (let i = 0; i < 100; i++) await runHeadless(machine, manyCalls(1).replaceAll("1000", "3"), [], undefined, {}, true);
    };
    expect(await turnsDuring(short)).toBeGreaterThan(0);
  });
});

// What a crash after a library call is blamed on. Each program's body starts on
// line 9, between main's prologue and its epilogue, and the crash is expected on
// the line given.
describe("a crash that may come from a register a library call wiped", () => {
  const program = (body: string[]) =>
    [
      "        .data",
      "nums:   .dword  5, 6, 7, 8",
      "        .text",
      'fmt:    .string "%ld\\n"',
      'bye:    .string "done\\n"',
      "        .balign 4",
      "        .global main",
      "main:   stp     x29, x30, [sp, -16]!",
      ...body,
      "        mov     w0, 0",
      "        ldp     x29, x30, [sp], 16",
      "        ret",
      "",
    ].join("\n");
  const crash = async (body: string[]) => {
    const { error, errorLine } = await runHeadless(machine, program(body), [], undefined);
    return { error, errorLine };
  };
  const PRINT = ["        ldr     x0, =fmt", "        mov     x1, 1", "        bl      printf"];

  it.each([
    ["the address itself", ["        ldr     x9, =nums", ...PRINT, "        ldr     x1, [x9]"], 13, "Line 13 reads x9, but the printf call on line 12"],
    ["an index over a good address", ["        ldr     x19, =nums", "        mov     x10, 1", ...PRINT, "        ldr     x1, [x19, x10, lsl 3]"], 14, "Line 14 reads x10, but the printf call on line 13"],
  ])("names the call and the register: %s", async (_, body, line, words) => {
    const { error, errorLine } = await crash(body);
    expect(errorLine).toBe(line);
    expect(error).toContain(`which no section covers. ${words} overwrote it.`);
    expect(error).not.toContain("lost its `=`");
  });

  it.each([
    [
      "a pointer moved on in a loop, beside a counter moved on after it",
      ["        ldr     x9, =nums", "        mov     x10, 0", "loop:   ldr     x1, [x9]", "        ldr     x0, =fmt", "        bl      printf",
       "        add     x9, x9, 8", "        add     x10, x10, 1", "        cmp     x10, 4", "        b.lt    loop"],
      11,
    ],
    [
      "a register read after printf, set again, and wiped by puts",
      ["        mov     x9, 3", ...PRINT, "        cmp     x9, 3", "        ldr     x9, =nums", "        ldr     x0, =bye", "        bl      puts", "        ldr     x1, [x9]"],
      17,
    ],
    [
      "a copy of a wiped register",
      ["        ldr     x9, =nums", ...PRINT, "        mov     x19, x9", "        ldr     x1, [x19, 8]"],
      14,
    ],
    [
      "a pointer moved on, and a number read after it",
      ["        ldr     x9, =nums", "        mov     x11, 0", ...PRINT, "        add     x9, x9, 8", "        add     x11, x11, 1", "        ldr     x2, [x9]"],
      16,
    ],
    [
      "a missing =, after a wiped number was read",
      ["        mov     x10, 3", ...PRINT, "        cmp     x10, 3", "        ldr     x19, nums", "        ldr     x1, [x19]"],
      15,
    ],
    [
      "a line that read a wiped register, went on, and met another bad address",
      ["        ldr     x19, =nums", ...PRINT, "again:  ld1     {v0.2d}, [x19], x10", "        ldr     x19, =0x7000000000", "        b       again"],
      13,
    ],
  ])("says nothing new where the notes do not prove it: %s", async (_, body, line) => {
    const { error, errorLine } = await crash(body);
    expect(errorLine).toBe(line);
    expect(error).toMatch(/lost its `=`|missing its `=`/);
    expect(error).not.toContain("overwrote it");
  });

  it("stops at the first store through one, so no later address on a line can be its doing", async () => {
    const { error, errorLine } = await crash([...PRINT, "        str     x20, [x10]", "again:  ldr     x1, [x9]", "        ldr     x9, nums", "        b       again"]);
    expect(errorLine).toBe(12);
    expect(error).toMatch(/^this store tried to write to 0xdeadbeefdeadbeef, .*\nSegmentation fault$/);
  });
});
