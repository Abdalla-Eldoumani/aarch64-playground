// The sheet a program stands on: its run drawn beside it, the timeline over that, and the machine code of each line.
import { ADD2, LOOP, TYPO, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

/** 24 steps of the page's count, and more of the machine's: printf is several of those. */
const TOTAL = 24;
/** Counts in w19, three steps a turn. */
const counts = (turns) => `        .text
        .balign 4
        .global main
main:   mov     w19, 0
        ldr     w20, =${turns}
top:    add     w19, w19, 1
        cmp     w19, w20
        b.lt    top
        mov     w0, 0
        ret
`;
const LONG = counts(20000);
const LONG_TOTAL = 2 + 3 * 20000 + 2;
/** The lines LOOP runs, one after the other. Each but the last one writes or compares something. */
const LOOP_RUNS = [4, ...Array.from({ length: 5 }, () => [5, 6, 7]).flat(), 8, 9];
/** So many lines that are only notes, to stand before or after a program. */
const notes = (count, words = "a line to scroll past") => Array.from({ length: count }, (_, n) => `// ${n + 1}: ${words}\n`).join("");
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

  check("beside the code each step has its mark on the line that ran, the newest one its value, and the band is on the line that runs next", { open: { source: LOOP } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    for (const step of [0, 1, 5, 12, 17]) {
      await where.history(page, step);
      // Read off the screen: the marks from left to right are the lines in the order they ran.
      await is(() => where.seenOfRun(page), { marks: LOOP_RUNS.slice(0, step), ringed: LOOP_RUNS.slice(0, step).slice(-1), band: [LOOP_RUNS[step]] }, `the picture after ${step} steps`);
    }
  });

  check("while a run is drawn the band stands on whole rows, and its ink is on no other", { open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await page.evaluate(() => {
      const places = (window.__places = []);
      const apart = (window.__apart = []);
      // What is on the screen is what stands there after the last thing a frame does, and that is this.
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.cssText = "position: fixed; height: 1px";
      const look = () => {
        const band = document.querySelector(".listing-band");
        const top = band?.getBoundingClientRect().top;
        if (band) places.push(top - band.parentElement.getBoundingClientRect().top);
        for (const words of document.querySelectorAll(".current-line-words"))
          if (band && Math.abs(words.getBoundingClientRect().top - top) > 9) apart.push(words.textContent);
      };
      new ResizeObserver(look).observe(probe);
      const turn = (n) => {
        probe.style.width = `${1 + (n % 2)}px`;
        requestAnimationFrame(() => turn(n + 1));
      };
      turn(0);
    });
    await where.press(page, "run");
    await has(() => where.atStep(page), `step ${TOTAL} of ${TOTAL}, line`, "the end");
    const places = await page.evaluate(() => window.__places);
    await holds(async () => new Set(places).size > 4, "it went along with the pen");
    await is(async () => places.filter((place) => Math.abs(place / 20 - Math.round(place / 20)) > 0.05), [], "the places between two rows");
    await is(() => page.evaluate(() => window.__apart), [], "the words in the band's ink that are not on it");
  });

  check("a run pressed while a jump is on its way goes to the end, and a step counts from where the jump goes", { open: { source: counts(300000) } }, async ({ page, where }) => {
    const words = (step) => `step ${step.toLocaleString("en")} of 900,004`;
    await has(() => where.atStep(page), words(0), "the timeline");
    for (const [key, step] of [["F5", 900004], ["F10", 880001]]) {
      await where.history(page, 880000);
      await page.waitForTimeout(100);
      await page.keyboard.press(key);
      // A jump that came after all would do so within this time.
      await page.waitForTimeout(1500);
      await has(() => where.atStep(page), words(step), `after ${key}`);
      await where.history(page, 0);
      await has(() => where.atStep(page), words(0), "back at the start");
    }
  });

  check("what is typed on the page before the editor is there goes into the code", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.pressCopy(page, ADD2, lineOf(ADD2, "mov     w0, 5"), "end");
    await page.mouse.up();
    await page.keyboard.press("Backspace");
    await page.keyboard.type("6 // six", { delay: 30 });
    await has(() => where.source(page), "mov     w0, 6 // six\n        bl      add2", "the code");
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 8\n", "what the changed program prints");
  });

  check("a breakpoint pressed before the editor is there, and let go after, is set", { open: { source: ADD2 } }, async ({ page, where }) => {
    const line = lineOf(ADD2, "add     w0, w9, 2");
    await where.pressCopy(page, ADD2, line, "hole");
    await page.waitForTimeout(4000);
    await page.mouse.up();
    await is(() => where.breakpoints(page), [line], "the breakpoint");
    await where.press(page, "run");
    await is(() => where.markedLine(page), line, "where the run stops");
  });

  check("a game has the sheet for its code alone", { open: "/playground?example=flappy&run=terminal" }, async ({ page, where }) => {
    await where.press(page, "run");
    await until(() => where.shellText(page), (text) => text.length > 200, "the terminal", "a drawn screen");
    await is(() => where.isRunDrawn(page), false, "whether a run is drawn beside a game");
    await where.press(page, "pause");
    await holds(async () => (await where.markedLine(page)) !== null, "the line it is paused at");
    await is(() => where.isRunDrawn(page), false, "the same, as it is paused");
  });

  check("the first press on a program at rest does what it says", {}, async ({ page, site, where }) => {
    for (const path of ["/", "/learn/pretest-loop"]) {
      await page.goto(`${site}${path}`);
      let box = await where.frame(page);
      const line = await where.pressHole(box);
      await is(() => where.frameBreakpoints(box), [line], `the breakpoint on ${path}`);
      await page.goto(`${site}${path}`);
      box = await where.frame(page);
      const total = Number(/\d+/.exec(await where.drawnAtRest(box))[0]);
      await where.pressRun(box, "timeline", 0.5);
      // The ends of the timeline stand for the run's.
      await until(async () => Number(/^step (\d+)/.exec(await where.atStep(box))[1]), (step) => step > total * 0.3 && step < total * 0.8, `the step on ${path}`, `one near the middle of ${total}`);
    }
  });

  check("a wheel over the home page's program scrolls the page until the program is used", {}, async ({ page, site, where }) => {
    await page.goto(site);
    const box = await where.frame(page);
    const top = await page.evaluate(() => scrollY);
    for (const part of [".listing-gutter", ".listing-glass"]) {
      const before = await page.evaluate(() => scrollY);
      const { x, width } = await box.locator(part).boundingBox();
      const sheet = await box.locator(".listing-body").boundingBox();
      await page.mouse.move(x + width / 2, sheet.y + 150);
      await page.mouse.wheel(0, 60);
      await holds(async () => (await page.evaluate(() => scrollY)) > before, `the page moved by a wheel over ${part}`);
    }
    await holds(async () => (await page.evaluate(() => scrollY)) >= top + 100, "by both turns");
  });

  check("the page opens with the line that runs first in sight, and typing does not scroll it", { at: ["wide", "tablet", "phone"], open: { source: `${notes(90)}${ADD2}` } }, async ({ page, where }) => {
    const first = 90 + lineOf(ADD2, "main:");
    const isInSight = async () => (await where.rowsInSight(page)).some(({ line }) => line === first);
    await holds(isInSight, "main's first line, as the page opens");
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await holds(isInSight, "the same, once the program is built");
    await where.caretOn(page, 1);
    await where.press(page, "assemble");
    await holds(isInSight, "the same, after Assemble");
    await where.caretOn(page, 1);
    await page.keyboard.type(" more", { delay: 40 });
    await page.waitForTimeout(900);
    // Safari's engine may move a line by some pixels for its caret.
    await holds(async () => (await where.rowsInSight(page))[0].line <= 2, "the place where someone typed, still in sight");
  });

  check("a program that opens with a mistake has it marked and in sight", { open: { source: `${notes(90)}${TYPO}` } }, async ({ page, where }) => {
    await is(() => where.badLines(page), [90 + lineOf(TYPO, "prinf")], "the line that is marked");
  });

  check("a window made lower keeps the next line in sight", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.history(page, TOTAL - 2);
    const next = lineOf(ADD2, "ldp     fp, lr, [sp], 16");
    const isInSight = async () => (await where.rowsInSight(page)).some(({ line }) => line === next);
    await holds(isInSight, "the line that runs next, in sight");
    const isPhone = await where.isPhone(page);
    const newest = isPhone ? [] : (await where.seenOfRun(page)).ringed;
    if (!isPhone) await is(() => newest.length, 1, "the lines with a ring");
    const { width, height } = page.viewportSize();
    await page.setViewportSize({ width, height: Math.round(height * 0.6) });
    // So much lower that the line was under the sheet's new foot.
    await page.waitForTimeout(600);
    await holds(isInSight, "the same line, in the lower window");
    if (!isPhone) await is(async () => (await where.seenOfRun(page)).ringed, newest, "the line that the drawing has the newest value on");
    await is(() => where.markedLine(page), next, "the line that runs next");
  });

  check("a narrower window keeps each line's newest value beside it, and the step", { open: { source: `${notes(40)}${LOOP}${notes(60)}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await where.history(page, 17);
    await where.wheelOverRun(page, 300);
    await page.setViewportSize({ width: 880, height: 900 });
    // In w19, or compared with it: the last turn's.
    await until(() => where.latestValues(page), (values) => values.length === 5, "the values", "one for each line that ran");
    await is(async () => (await where.latestValues(page)).map(([line]) => line), [4, 5, 6, 7, 8].map((line) => 40 + line), "the lines they stand beside");
    await has(() => where.atStep(page), "step 17 of 18", "the step");
    await page.setViewportSize({ width: 1440, height: 900 });
    await has(() => where.atStep(page), "step 17 of 18", "the step, wide again");
    await where.dragSplit(page, -160);
    await has(() => where.atStep(page), "step 17 of 18", "the step, after a quick drag of the pane's edge over the drawing");
  });

  check("a long line fades out before the drawing, on the last row too", { open: { source: `${ADD2}${notes(60, "a note that is so long that it goes on under the drawing beside it, and on, and on, and on, and on, and on, and on, and on")}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.wheelOverRun(page, 1000);
    const rows = async () => (await where.rowsInSight(page)).map(({ line }) => line);
    await until(rows, (lines) => lines[0] > 46, "the lines in sight", "only notes");
    // The bar for long lines takes some of the sheet's height once the first of them is in sight.
    await page.waitForTimeout(600);
    const { from, to } = await where.codeColumn(page);
    const lines = await rows();
    for (const line of [lines[0], lines.at(-1)]) {
      const whole = await where.strongest(page, line, from, from + 100);
      await until(() => where.strongest(page, line, to - 6, to), (end) => end < whole / 2, `line ${line}'s letters at the edge`, `less than half of ${whole}`);
    }
  });

  check("a long line and a long program scroll with the mouse alone, and no scrollbar lies over the code", { open: { source: `${notes(200)}${ADD2}// ${"wide ".repeat(60)}end of the wide line\n` } }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    await is(async () => (await where.rowsInSight(page))[0].line, 1, "the first line in sight");
    await page.keyboard.type(" ");
    await is(() => where.barsOverCode(page), [], "the scrollbars over the code, while someone types");
    await holds(() => where.pullBar(page, "down", 1), "there is a bar for the program");
    const end = page.locator(".monaco-editor .view-line", { hasText: "end of the wide line" }).locator("span span").last();
    await holds(() => end.isVisible(), "its last line");
    await is(() => where.barsOverCode(page), [], "the scrollbars over the code, as the sheet moves");
    // The editor measures its lines 0.2 s after they have come to rest, and only then is the bar as long as the line.
    await page.waitForTimeout(700);
    await holds(() => where.pullBar(page, "across", 1), "there is a bar for the long line");
    const { from, to } = await where.codeColumn(page);
    await until(() => end.boundingBox(), ({ x, width }) => x + width > from && x + width <= to, "where the long line ends", "inside the code's column");
    await is(() => where.barsOverCode(page), [], "the scrollbars over the code, at the end of both");
  });

  check("a long program's numbers stand clear of their holes and of the wedge", { at: ["wide", "phone"], open: { source: `${notes(1200)}${ADD2}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await is(() => where.markedLine(page), 1200 + lineOf(ADD2, "main:"), "the line that runs next");
    await holds(async () => (await where.roomBesideNumber(page)) >= 1, "its number stands clear");
  });

  check("every file of a program has its tab in sight", { at: ["wide"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.loadExample(page, "data structures visualizer");
    await until(() => where.files(page), (names) => names.length === 18, "the files", "18 of them");
    await is(async () => (await where.tabsInSight(page)).sort(), (await where.files(page)).sort(), "the tabs in sight");
  });

  check("a phone keeps the open file's tab in sight", { at: ["phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.loadExample(page, "data structures visualizer");
    await until(() => where.files(page), (names) => names.length === 18, "the files", "18 of them");
    const last = (await where.files(page)).at(-1);
    await where.openFile(page, last);
    await holds(async () => (await where.tabsInSight(page)).includes(last), "the last file's tab, once it is open");
  });

  check("the line that is written in ends where the drawing begins, and moves to show its end", { open: { source: `// ${"a note ".repeat(30)}its end\n${LOOP}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    const { to } = await where.codeColumn(page);
    const isOver = async () => (await where.strongest(page, 1, to + 1, to + 200)) > 20;
    await where.caretOn(page, 1);
    const end = page.locator(".monaco-editor .view-line", { hasText: "its end" }).locator("span span").last();
    await until(() => end.boundingBox(), ({ x, width }) => x + width <= to, "the end of the line", `left of ${to}`);
    await is(isOver, false, "letters over the drawing, with the caret at the line's end");
    await page.keyboard.press("Home");
    await until(() => end.boundingBox(), ({ x }) => x > to, "the end of the line", `right of ${to}`);
    await is(isOver, false, "letters over the drawing, with the caret at the line's start");
  });

  check("all parts of the last row end at one height, over the scrollbar", { open: { source: `// ${"a note ".repeat(30)}its end\n${LOOP}${notes(60)}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await where.showMachineCode(page);
    // Lower by a part of a row each time, so that it is cut at different heights.
    const { width, height } = page.viewportSize();
    for (const less of [0, 7, 14]) {
      await page.setViewportSize({ width, height: height - less });
      await until(() => where.besideBar(page), ({ left, right }) => left < 20 && right < 20, `beside the scrollbar, ${less} px lower`, "nothing");
    }
  });

  check("the editor has the program's colours from its first moment", { open: { source: LOOP } }, async ({ page }) => {
    await page.addInitScript(() => new MutationObserver((_, watch) => {
      if (!document.querySelector(".listing-text:not([data-waits]) .view-line")) return;
      watch.disconnect();
      window.__colours = new Set(document.querySelector(".monaco-editor .view-lines").innerHTML.match(/mtk\d+/g)).size;
    }).observe(document, { childList: true, subtree: true, attributes: true }));
    await page.reload();
    await until(() => page.evaluate(() => window.__colours), Boolean, "the editor", "there");
    await holds(async () => (await page.evaluate(() => window.__colours)) >= 3, "three colours or more");
  });

  check("on a phone the line that is written in ends before its value, and moves to show its end", { at: ["phone"], open: { source: LOOP.replace("add     w19, w19, 1", "add     w19, w19, 1                  // one more for the whole turn") } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await where.history(page, 17);
    await until(() => where.latestValues(page), (values) => values.some(([line]) => line === 5), "the values", "one beside line 5");
    await where.caretOn(page, 5);
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("End");
    await holds(async () => (await where.latestValues(page)).some(([line]) => line === 5), "the value beside the line that is written in");
    const { x } = await page.locator(".listing-values > span").nth(1).boundingBox();
    await until(() => page.locator('[data-line="5"] span').last().boundingBox(), (word) => word.x + word.width <= x, "the end of the line", `left of ${x}`);
  });

  check("on a phone a line of code ends before the value beside it", { at: ["phone"], open: { source: LOOP.replace("add     w19, w19, 1", "add     w19, w19, 1                  // one more for the whole turn") } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await where.history(page, 17);
    await until(() => where.latestValues(page), (values) => values.some(([line]) => line === 5), "the values", "one beside line 5");
    const { from } = await where.codeColumn(page);
    const { x } = await page.locator(".listing-values > span").nth(1).boundingBox();
    const whole = await where.strongest(page, 5, from, from + 100);
    await until(() => where.strongest(page, 5, x - 5, x), (end) => end < whole / 2, "the letters next to the value", `less than half of ${whole}`);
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

  check("reset goes back to the program's first line and shows it", { open: { source: `${notes(60)}${LONG}${notes(60)}` } }, async ({ page, where }) => {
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
    const first = async () => (await where.rowsInSight(page))[0].line;
    await is(first, 1, "the program is at its first line");
    await where.wheelOverRun(page, 400);
    await is(first, 21, "twenty rows down");
    await where.wheelOverRun(page, -400);
    await is(first, 1, "back at its first line");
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
  for (const [size, options] of [["768 px", { context: { viewport: { width: 768, height: 1024 } } }], ["a phone", { at: ["phone"] }]]) {
    check(`at ${size}, where values stand at the rows' ends, a line that is typed does not move the code`, { ...options, open: { source: ADD2 } }, async ({ page, where }) => {
      await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
      await where.history(page, TOTAL);
      await until(() => where.latestValues(page), (values) => values.some(([, text]) => text.length > 9), "the values", "a long one among them");
      await where.caretOn(page, lineOf(ADD2, "mov     w0, 5"));
      await page.keyboard.press("Enter");
      await page.keyboard.press("Home");
      for (const letter of "        add     x10, x10, 1") {
        await page.keyboard.type(letter);
        await is(() => where.codeSlid(page), 0, `how far the code has slid after "${letter}"`);
      }
    });
  }

  check("on a phone the caret is in sight after text that is put in whole", { at: ["phone"], open: { source: LOOP } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await where.caretOn(page, 5);
    await where.insert(page, " // a long part that is put in at once, as a paste is, to its end");
    const end = page.locator('[data-line="5"] span').last();
    const { width } = page.viewportSize();
    await until(() => end.boundingBox(), (word) => word.x + word.width <= width, "the end of the line", `left of ${width}`);
    await where.insert(page, `\n${notes(80)}// the last one`);
    await holds(async () => (await where.rowsInSight(page)).some(({ line }) => line === 86), "the row the caret came to is in sight");
  });

  check("a selection that is pulled over the drawing goes on to the line's end", { open: { source: LOOP.replace("add     w19, w19, 1", `add     w19, w19, 1     // ${"more words ".repeat(12)}its end`) } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    const { from, to } = await where.codeColumn(page);
    const { top } = (await where.rowsInSight(page)).find(({ line }) => line === 5);
    await page.mouse.move(from + 70, top + 10);
    await page.mouse.down();
    await page.mouse.move(to + 120, top + 10, { steps: 6 });
    const end = page.locator(".monaco-editor .view-line", { hasText: "its end" }).locator("span span").last();
    await until(() => end.boundingBox(), ({ x, width }) => x + width <= to, "the end of the line", `left of ${to}`);
    await page.mouse.up();
    await page.keyboard.press("Delete");
    await until(() => where.source(page), (text) => !text.includes("its end"), "the program, once the selection is deleted", "without the line's end");
  });

  check("with the editor's own boxes open every mark stays on its line", { open: { source: LOOP.replace("mov     w19, 0", "mov     w19, 0 ; none yet") } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await where.showMachineCode(page);
    await where.history(page, 5);
    const ON = { band: 0, code: 0, ruling: 0 };
    await is(() => where.apart(page), ON, "how far the marks are from their lines");
    const { marks } = await where.seenOfRun(page);
    const codes = await where.machineCode(page);
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+f`);
    await holds(() => where.findOpen(page), "the find box is open");
    await is(() => where.apart(page), ON, "the same with the find box open");
    await is(async () => (await where.seenOfRun(page)).marks, marks, "the lines of the steps' marks, with the find box open");
    await page.keyboard.press("Escape");
    await holds(async () => !(await where.findOpen(page)), "the find box is closed");
    await is(() => where.apart(page), ON, "the same once it is closed");
    await where.nextProblem(page);
    await is(() => where.apart(page), ON, "the same with the box for a problem open");
    await is(async () => (await where.seenOfRun(page)).marks, marks, "the lines of the steps' marks, with that box open");
    await until(() => where.machineCode(page), (now) => now.length > codes.length && now.join() === [...codes.slice(0, 4), ...Array(now.length - codes.length).fill(""), ...codes.slice(4)].join(), "the machine code round that box", "that of each line, and none beside the box");
    await where.closeProblem(page);
    await is(() => where.machineCode(page), codes, "the machine code once it is closed");
    await is(() => where.apart(page), ON, "the same once it is closed");
  });

  check("no shadow lies under the files once the code is scrolled", { open: { source: `${notes(200)}${LOOP}` } }, async ({ page, where }) => {
    await has(() => where.atStep(page), "step 0 of 18", "the timeline");
    await holds(async () => (await where.rowsInSight(page))[0].line > 1, "the code is scrolled");
    await is(() => where.shadows(page), 0, "the shadows over the code");
  });
};
