// The sheet a program stands on: its run drawn beside it, the timeline over that, and the machine code of each line.
import { ADD2, lineOf } from "../programs.mjs";
import { has, holds, is } from "../say.mjs";

/** 24 steps of the page's count, and more of the machine's: printf is several of those. */
const TOTAL = 24;
/** Counts to 20,000 in w19, three steps a turn. */
const LONG = `        .text
        .balign 4
        .global main
main:   mov     w19, 0
        mov     w20, 20000
top:    add     w19, w19, 1
        cmp     w19, w20
        b.lt    top
        mov     w0, 0
        ret
`;
const LONG_TOTAL = 2 + 3 * 20000 + 2;
/** What a page may ask for only once its program is used. */
const HEAVY = /\.wasm$|monaco|editor\.worker/;

export default (check) => {
  check("a program is drawn with no press, and a library call is one step of it", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    for (let n = 0; n < TOTAL - 4; n++) await where.press(page, "step");
    await is(() => where.steps(page), TOTAL - 4, "the steps, before the call");
    await is(() => where.markedLine(page), lineOf(ADD2, "bl      printf"), "the line that runs next");
    await where.press(page, "step");
    await is(() => where.steps(page), TOTAL - 3, "the steps, after it");
    await is(() => where.markedLine(page), lineOf(ADD2, "mov     w0, 0"), "the line after the call");
    await is(() => where.atStep(page), `step ${TOTAL - 3} of ${TOTAL}, line ${lineOf(ADD2, "bl      printf")}: prints "add2(5) = 7"`, "the timeline's words");
    await is(() => where.output(page), "add2(5) = 7\n", "what it printed");
  });

  check("the timeline goes to any step with the keyboard, and back to the start", { open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    const slider = page.getByRole("slider", { name: "replay step slider" });
    for (const [key, step] of [["ArrowRight", 1], ["ArrowRight", 2], ["ArrowLeft", 1], ["End", TOTAL], ["Home", 0]]) {
      await slider.press(key);
      await has(() => where.atStep(page), `step ${step} of ${TOTAL}`, `after ${key}`);
      await is(() => where.steps(page), step, `the machine, after ${key}`);
    }
    await slider.press("End");
    await is(() => where.output(page), "add2(5) = 7\n", "what it printed by its end");
    for (let n = 1; n <= 3; n++) await where.press(page, "back");
    await is(() => where.steps(page), TOTAL - 3, "three steps back from the end");
  });

  check("a program is drawn again as it is typed, and the student stays at their step", { open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.history(page, 5);
    await where.caretOn(page, lineOf(ADD2, "mov     w1, 5"));
    await page.keyboard.press("Backspace");
    await page.keyboard.type("6");
    await has(() => where.source(page), "mov     w1, 6", "the code");
    await has(() => where.atStep(page), `step 5 of ${TOTAL}`, "the step");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(6) = 7\n", "what the changed program prints");
  });

  check("a line that is not finished leaves the run and its drawing as they were", { open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.history(page, 5);
    await where.caretOn(page, lineOf(ADD2, "mov     sum_r, w0"));
    await page.keyboard.type(", ");
    await page.waitForTimeout(900);
    await is(() => where.badLines(page), [], "the lines marked while the caret is there");
    await is(() => where.steps(page), 5, "the steps");
    await has(() => where.atStep(page), `step 5 of ${TOTAL}`, "the timeline");
    await where.press(page, "step");
    await is(() => where.steps(page), 6, "a step further, in the program that is drawn");
    await is(() => where.badLines(page), [lineOf(ADD2, "mov     sum_r, w0")], "the line marked once a button is pressed");
  });

  check("the machine code of each line is shown when asked for, and it is kept", { open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await is(() => where.machineCode(page), null, "the machine code before");
    await where.showMachineCode(page);
    // main's first instruction: stp x29, x30, [sp, -16]!
    await has(async () => (await where.machineCode(page))[lineOf(ADD2, "main:   stp") - 1], /^40[0-9a-f]{4} a9bf7bfd$/, "the first line of main");
    await is(async () => (await where.machineCode(page))[0], "", "a line with none");
    await page.reload();
    await has(async () => (await where.machineCode(page))?.[lineOf(ADD2, "main:   stp") - 1], "a9bf7bfd", "after a reload");
  });

  check("a line with no instruction at or after it takes no breakpoint, and the page says so", { at: ["wide", "phone"], open: { source: `${ADD2}// the end\n` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    const last = lineOf(`${ADD2}// the end\n`, "// the end");
    await where.toEnd(page);
    await where.clickMargin(page, last);
    await holds(() => page.getByText(`no breakpoint on main.asm line ${last}`).count(), "the page says why");
    await is(() => where.breakpoints(page), [], "the breakpoints");
  });

  check("the timeline reaches every step of a long run", { open: { source: LONG } }, async ({ page, where }) => {
    const words = (step) => `step ${step.toLocaleString("en")} of ${LONG_TOTAL.toLocaleString("en")}`;
    await has(() => where.atStep(page), words(0), "the timeline");
    for (const turn of [10000, 20000, 1]) {
      const step = 2 + 3 * turn;
      await where.history(page, step);
      await has(() => where.atStep(page), words(step), "the step asked for");
      await is(() => where.register(page, "x19"), BigInt(turn), "w19 there");
    }
  });

  check("reset goes back to the program's first line and shows it", { open: { source: `${"// a line to scroll past\n".repeat(60)}${LONG}${"// and one below\n".repeat(60)}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of", "the timeline");
    await where.press(page, "step");
    await where.caretOn(page, 1);
    await where.press(page, "reset");
    await is(() => where.steps(page), 0, "the steps");
    await is(() => where.markedLine(page), 64, "main's first line, on the screen");
    await is(() => where.bandAndWedge(page), { across: true, wedge: true }, "its mark");
  });

  check("the wheel over the drawing moves the program with it", { open: { source: `${Array.from({ length: 80 }, (_, n) => `// line ${n + 1} of 80\n`).join("")}${ADD2}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.caretOn(page, 1);
    await holds(async () => (await where.source(page)).startsWith("// line 1 of"), "the program is at its first line");
    await where.wheelOverRun(page, 400);
    await holds(async () => (await where.source(page)).startsWith("// line 21 of"), "twenty rows down");
    await where.wheelOverRun(page, -400);
    await holds(async () => (await where.source(page)).startsWith("// line 1 of"), "back at its first line");
  });

  check("the home page and a lesson come with their run drawn, and load nothing heavy until it is used", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    for (const path of ["/", "/learn/pretest-loop"]) {
      const asked = [];
      const note = (request) => void (HEAVY.test(new URL(request.url()).pathname) && asked.push(request.url()));
      page.on("request", note);
      await page.goto(`${site}${path}`);
      const box = await where.frame(page);
      await has(() => where.drawnAtRest(box), /^end, step \d+$/, `the run drawn on ${path}`);
      await page.waitForTimeout(700);
      await is(async () => asked, [], `what ${path} loads at rest`);
      page.off("request", note);
      const size = async () => (({ width, height }) => [width, height])(await box.boundingBox());
      const before = await size();
      await where.framePress(box, "run");
      await has(() => where.atStep(box), /^step (\d+) of \1, line/, "the timeline once it is used");
      await is(size, before, `the size of the program on ${path}`);
      await has(() => where.frameOutput(box), /\d/, `what it printed on ${path}`);
    }
  });
};
