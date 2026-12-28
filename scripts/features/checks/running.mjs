import { ADD2, ASK, FOREVER, HELPER_FILE, HELPER_MAIN, LONG_CALL, LOOP, NULL_LOAD, TYPO, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const at = (text) => lineOf(ADD2, text);
const EVERY = ["wide", "tablet", "phone", "sideways"];

export default (check) => {
  check("assemble builds the program and marks its first line without running it", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.markedLine(page), at("main:   stp"), "the marked line");
    await is(() => where.steps(page), 0, "steps");
    await is(() => where.output(page), "", "the output");
  });

  check("run builds an unbuilt program first, runs it to the end, and says how it ended", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await has(() => where.consoleText(page), /exit(ed)?.*0/i, "the end of the run");
  });

  check("run after the program has finished starts it again from the top", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the first run");
    const first = await where.steps(page);
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the second run's output, alone");
    await is(() => where.steps(page), first, "steps");
  });

  check("run after an edit builds the edited code", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "before the edit");
    await where.caretOn(page, at("add     w0, w9, 2"));
    await page.keyboard.type("0");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 25\n", "after the edit");
  });

  check("step runs one instruction, moves the mark, and writes the registers", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 3; n++) {
      await holds(() => where.enabled(page, "step"), "step can be pressed");
      await where.press(page, "step");
      await is(() => where.steps(page), n, "steps");
    }
    await is(() => where.markedLine(page), at("bl      add2"), "the marked line");
    await where.view(page, "registers");
    await is(() => where.register(page, "x0"), 5n, "x0");
  });

  check("back undoes the last step: the mark, the registers and the output", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the whole run");
    const end = await where.steps(page);
    for (let n = 1; n <= 3; n++) {
      await where.press(page, "back");
      await is(() => where.steps(page), end - n, "steps");
    }
    // A library call may count as one step or as several.
    for (let n = 0; n < 6 && (await where.output(page)); n++) {
      const before = await where.steps(page);
      await where.press(page, "back");
      await until(() => where.steps(page), (now) => now < before, "steps", "one fewer");
    }
    await is(() => where.output(page), "", "the output before printf printed");
    if (!(await where.isPhone(page))) await is(() => where.markedLine(page), at("bl      printf"), "the marked line");
    await where.view(page, "registers");
    await is(() => where.register(page, "x2"), 7n, "x2");
  });

  check("step over runs the call on this line in one go", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 3; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await where.press(page, "step over");
    await is(() => where.markedLine(page), at("mov     sum_r, w0"), "the marked line");
    await where.view(page, "registers");
    await is(() => where.register(page, "x0"), 7n, "x0");
  });

  check("step over still stops at a breakpoint inside the call", { open: { source: ADD2 } }, async ({ page, where }) => {
    const inside = at("add     w0, w9, 2");
    await where.clickMargin(page, inside);
    await where.press(page, "assemble");
    for (let n = 1; n <= 3; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await where.press(page, "step over");
    await is(() => where.markedLine(page), inside, "the marked line");
  });

  check("a very long call can be stepped over: it pauses on the way, and the next press goes on", { open: { source: LONG_CALL } }, async ({ page, where }) => {
    const [call, after] = [lineOf(LONG_CALL, "bl      spin"), lineOf(LONG_CALL, "mov     w0, 0")];
    await where.press(page, "assemble");
    for (let n = 1; n <= 2; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await is(() => where.markedLine(page), call, "at the call");
    for (let n = 0; n < 12 && (await where.markedLine(page)) !== after; n++) {
      const before = await where.steps(page);
      await where.press(page, "step over");
      await until(() => where.steps(page), (now) => now > before, "steps", "more than before");
      await holds(() => where.enabled(page, "step"), "it has stopped");
      await page.waitForTimeout(200); // the mark moves a moment after the count
    }
    await is(() => where.markedLine(page), after, "the marked line");
  });

  check("step out runs until the function returns", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 6; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await is(() => where.markedLine(page), at("str     w0"), "inside add2");
    await where.press(page, "step out");
    await is(() => where.markedLine(page), at("mov     sum_r, w0"), "the marked line");
  });

  check("run to cursor stops on the caret's line", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.markedLine(page), at("main:   stp"), "built");
    await where.caretOn(page, at("fadd    d1"));
    await where.press(page, "run to cursor");
    await is(() => where.markedLine(page), at("fadd    d1"), "the marked line");
  });

  check("run to a line that never runs again says why it stopped", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.markedLine(page), at("main:   stp"), "built");
    await where.caretOn(page, at("nums:   .word"));
    await where.press(page, "run to cursor");
    await has(() => where.said(page), /line|instruction/i, "the reason");
  });

  check("a program that never ends can be paused, carried on, and reset", { at: EVERY, open: { source: FOREVER } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.enabled(page, "pause"), "pause can be pressed");
    await where.press(page, "pause");
    await holds(() => where.enabled(page, "step"), "the program is paused");
    await is(() => page.evaluate(() => 1 + 1), 2, "the page still answers");
    await where.press(page, "run");
    await holds(() => where.enabled(page, "pause"), "it runs again");
    await where.press(page, "pause");
    await holds(() => where.enabled(page, "step"), "paused again");
    await where.press(page, "reset");
    await is(() => where.steps(page), 0, "steps");
  });

  check("reset puts the program back to its start and clears the output", { at: EVERY, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the run");
    await where.press(page, "reset");
    await is(() => where.steps(page), 0, "steps");
    await is(() => where.output(page), "", "the output");
    if (await where.isPhone(page)) return;
    await is(() => where.register(page, "x19"), 0n, "x19");
  });

  check("every run control has its key", { open: { source: ADD2 } }, async ({ page, where }) => {
    await page.keyboard.press("F6");
    await is(() => where.markedLine(page), at("main:   stp"), "F6 assembles");
    await page.keyboard.press("F10");
    await is(() => where.steps(page), 1, "F10 steps");
    await page.keyboard.press("Shift+F10");
    await is(() => where.steps(page), 0, "Shift+F10 steps back");
    for (let n = 1; n <= 3; n++) { await page.keyboard.press("F10"); await is(() => where.steps(page), n, "F10"); }
    await page.keyboard.press("Control+F10");
    await is(() => where.markedLine(page), at("mov     sum_r, w0"), "Ctrl+F10 steps over");
    await page.keyboard.press("Shift+F5");
    await is(() => where.steps(page), 0, "Shift+F5 resets");
    for (let n = 1; n <= 5; n++) { await page.keyboard.press("F10"); await is(() => where.steps(page), n, "F10"); }
    await page.keyboard.press("Control+Shift+F10");
    await is(() => where.markedLine(page), at("mov     sum_r, w0"), "Ctrl+Shift+F10 steps out");
    await where.caretOn(page, at("fadd    d1"));
    await page.keyboard.press("Control+F9");
    await is(() => where.markedLine(page), at("fadd    d1"), "Ctrl+F9 runs to the caret");
    await page.keyboard.press("F9");
    await is(() => where.breakpoints(page), [at("fadd    d1")], "F9 sets a breakpoint");
    await page.keyboard.press("F9");
    await is(() => where.breakpoints(page), [], "F9 clears it");
    await page.keyboard.press("F5");
    await is(() => where.output(page), "add2(5) = 7\n", "F5 runs");
  });

  check("Ctrl+Enter assembles and runs from inside the editor", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("mov     w0, 5"));
    await page.keyboard.press("Control+Enter");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await has(() => where.source(page), "mov     w0, 5\n        bl      add2", "the code, with no line added");
  });

  check("a click beside a line sets a breakpoint, a run stops there, and run carries on", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    const line = at("ldp     fp, lr, [sp], -alloc");
    await where.clickMargin(page, line);
    await is(() => where.breakpoints(page), [line], "the breakpoint");
    await where.press(page, "run");
    await is(() => where.markedLine(page), line, "where the run stopped");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the rest of the run");
    if (await where.isPhone(page)) return;
    await where.clickMargin(page, line);
    await is(() => where.breakpoints(page), [], "a second click clears it");
  });

  check("a breakpoint in a loop stops every time round", { open: { source: LOOP } }, async ({ page, where }) => {
    await where.clickMargin(page, lineOf(LOOP, "cmp     w19, 5"));
    for (const turn of [1n, 2n, 3n]) {
      await where.press(page, "run");
      await is(() => where.register(page, "x19"), turn, "w19");
    }
  });

  check("a line that does not build is named, marked, and explained", { at: ["wide", "phone"], open: { source: ADD2.replace("add     w0, w9, 2", "add     w0, w9") } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), new RegExp(`${at("add     w0, w9, 2")}`), "the line number");
    if (await where.isPhone(page)) return;
    await is(() => where.badLines(page), [at("add     w0, w9, 2")], "the marked line");
  });

  check("a call to a name nothing defines is refused as the linker words it", { open: { source: TYPO } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.problem(page), "undefined reference to `prinf'", "the message");
  });

  check("a crash stops the run and says which line and why", { at: ["wide", "phone"], open: { source: NULL_LOAD } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.problem(page), /segmentation fault|0x0|null/i, "the message");
    await has(() => where.problem(page), new RegExp(`line ${lineOf(NULL_LOAD, "ldr     x0")}`), "the line");
  });

  check("a step at printf names the call, and a few steps are enough to be past it", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.markedLine(page), at("main:   stp"), "built");
    await where.caretOn(page, at("bl      printf"));
    await where.press(page, "run to cursor");
    await is(() => where.markedLine(page), at("bl      printf"), "at the call");
    await has(async () => (await where.view(page, "next instruction")).innerText(), "printf", "the call's name");
    for (let n = 0; n < 8 && (await where.markedLine(page)) === at("bl      printf"); n++) {
      const before = await where.steps(page);
      await where.press(page, "step");
      await until(() => where.steps(page), (now) => now > before, "steps", "one more");
      await page.waitForTimeout(200); // the mark moves a moment after the count
    }
    await is(() => where.output(page), "add2(5) = 7\n", "after the call");
    await is(() => where.markedLine(page), at("bl      printf") + 1, "the marked line");
  });

  check("the history shows any earlier step, comes back, and plays on from there", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 9; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await is(() => where.register(page, "x0"), 7n, "x0 after nine steps");
    await where.history(page, 3);
    await is(() => where.register(page, "x0"), 5n, "x0 after three");
    await where.history(page, 9);
    await is(() => where.register(page, "x0"), 7n, "x0 after nine again");
    await where.history(page, 3);
    await is(() => where.register(page, "x9"), 0n, "x9 after three");
    await where.replay(page);
    await until(() => where.register(page, "x9"), (x) => x !== 0n, "x9, played on", "add2 has loaded it");
  });

  check("a program in two files builds and runs as one", { open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await is(() => where.files(page), ["main.asm", "twice.s"], "the files");
    await where.press(page, "run");
    await has(() => where.consoleText(page), /40/, "the exit code");
  });

  check("a program that asks for input waits, takes the answer, and carries on", { at: EVERY, open: { source: ASK } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "age? ", "the question");
    await holds(() => where.waiting(page), "the page says it is waiting");
    await where.answer(page, "20");
    await has(() => where.output(page), "next year 21\n", "the answer used");
  });
};
