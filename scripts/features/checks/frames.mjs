import { readFileSync } from "node:fs";
import path from "node:path";
import { ADD2, lineOf } from "../programs.mjs";
import { has, holds, is, named, slowScripts, until } from "../say.mjs";

const web = process.env.WEB ?? path.join(import.meta.dirname, "..", "..", "..", "web");
/** An exercise as the repository has it, to answer it with. */
const exercise = (slug) => JSON.parse(readFileSync(path.join(web, "content", "exercises", `${slug}.json`), "utf8"));

const SUM = `        b       test
loop:   add     sum_r, sum_r, i_r
        add     i_r, i_r, 1
test:   cmp     i_r, n_r
        b.le    loop
`;

export default (check) => {
  check("a lesson's program runs where it is, and its registers and output follow", { at: ["wide", "tablet", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    const box = await where.frame(page);
    await where.framePress(box, "run");
    await until(() => where.frameOutput(box), (t) => t.length > 0, "its output", "something printed");
    await where.framePress(box, "reset");
    await is(() => where.frameOutput(box), "", "after reset");
  });

  check("a press on run before the page is ready is kept, and done when it is", { since: "2.11.0", at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await slowScripts(page);
    await page.goto(`${site}/learn/subroutines`, { waitUntil: "commit" });
    const box = where.frameBox(page);
    await box.getByRole("button", named("run")).click();
    await until(() => where.frameOutput(box), (t) => t.length > 0, "its output", "something printed");
  });

  check("a lesson's program steps, goes back, steps over and out, and runs to the caret", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/subroutines`);
    const box = await where.frame(page);
    await where.framePress(box, "step");
    await holds(() => box.getByRole("button", named("back")).isEnabled(), "back can be pressed");
    await where.framePress(box, "back");
    await where.framePress(box, "step");
    for (const name of ["step over", "step out", "run to cursor"]) await holds(async () => {
      if (!(await box.getByRole("button", named(name)).first().isVisible())) await box.getByRole("button", { name: "more ways to step" }).click();
      return box.getByRole("button", named(name)).first().isVisible();
    }, name);
  });

  check("what printf just did is explained under a lesson's program too", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/printing-defined-variables`);
    const box = await where.frame(page);
    for (let n = 0; n < 12 && !(await where.frameOutput(box)); n++) {
      await where.framePress(box, "step over");
      await page.waitForTimeout(250);
    }
    await has(() => where.frameCallNote(box), /%d/, "the note");
  });

  check("a lesson's code can be changed, and the change runs", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    const box = await where.frame(page);
    await where.framePress(box, "run");
    await until(() => where.frameOutput(box), (t) => t.length > 0, "before", "something printed");
    await where.frameType(box, 1, "\n        this is not code");
    await where.framePress(box, "run");
    await has(async () => (await box.getByRole("alert").allInnerTexts()).join(" "), "unknown mnemonic `this'", "the changed line's error");
  });

  check("registers or stack: picked in one frame, every frame follows, and it is kept", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    await where.frameSide(await where.frame(page, 0), "stack");
    await is(async () => where.frameSideShown(await where.frame(page, 1)), "stack", "the second frame");
    await page.reload();
    await is(async () => where.frameSideShown(await where.frame(page, 0)), "stack", "after a reload");
  });

  check("a lesson's program opens in the playground with its input", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    const link = page.getByRole("link", { name: /open in playground/i }).first();
    await holds(async () => /\/playground#p2=/.test(await link.getAttribute("href")), "the link");
    await link.click();
    await where.ready(page);
    await until(() => where.source(page), (t) => t.length > 60, "the code", "the lesson's program");
  });

  check("the playground fits in another site's frame", { at: ["wide", "phone"] }, async ({ page, link, where }) => {
    await page.goto(link({ source: ADD2 }, "?embed=1"));
    const box = await where.frame(page);
    await is(() => page.getByRole("navigation").count(), 0, "site menus");
    await where.framePress(box, "run");
    await is(() => where.frameOutput(box), "add2(5) = 7\n", "the output");
  });

  check("a coding exercise is checked on its input and on inputs the student does not see", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/practice/sum-to-n`);
    const box = await where.frame(page);
    await where.framePress(box, "check");
    await until(() => where.verdict(page), (t) => /\d+ of \d+ checks/i.test(t) && !/(\d+) of \1 checks/i.test(t), "the untouched starter", "not every check passing");
    await where.frameType(box, lineOf(exercise("sum-to-n").starter, "TODO: loop"), `\n${SUM}`);
    await where.framePress(box, "check");
    await until(() => where.verdict(page), (t) => /8 of 8 checks/i.test(t), "the solved exercise", "8 of 8 checks");
  });

  check("an exercise's code is kept, its solved mark shows on the list, and the starter can be put back", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/practice/sum-to-n`);
    const box = await where.frame(page);
    await where.frameType(box, lineOf(exercise("sum-to-n").starter, "TODO: loop"), `\n${SUM}`);
    await where.framePress(box, "check");
    await until(() => where.verdict(page), (t) => /8 of 8 checks/i.test(t), "solved", "8 of 8 checks");
    await page.waitForTimeout(600);
    await page.goto(`${site}/practice`);
    await holds(() => where.solved(page, "sum-to-n"), "the solved mark");
    await page.goto(`${site}/practice/sum-to-n`);
    await has(async () => where.frameSource(await where.frame(page)), "add     sum_r, sum_r, i_r", "the kept code");
    await page.getByRole("button", { name: /restore starter/i }).click();
    await until(async () => where.frameSource(await where.frame(page)), (t) => !t.includes("add     sum_r, sum_r, i_r"), "after restoring", "the starter");
  });

  check("an answer typed just before the page closes is kept", { since: "2.11.0" }, async ({ page, site, where }) => {
    await page.goto(`${site}/practice/sum-to-n`);
    await where.frameType(await where.frame(page), 1, " kept");
    await page.reload();
    await has(async () => where.frameSource(await where.frame(page)), "print the total kept", "the first line");
  });

  check("fill in the blank: a wrong answer gets a hint, the right one its reason, and answers are kept", { at: ["wide", "phone"] }, async ({ page, site }) => {
    const { blanks } = exercise("blanks-loops");
    await page.goto(`${site}/practice/blanks-loops`);
    const boxes = page.locator("main").getByRole("textbox");
    const tell = page.getByRole("button", { name: /check answer/i });
    await boxes.first().fill("nonsense");
    await tell.first().click();
    await has(() => page.locator("main").innerText(), blanks[0].hint, "the hint");
    const again = page.getByRole("button", { name: /try again/i });
    if (await again.count()) await again.first().click();
    await boxes.first().fill(blanks[0].blanks[0]);
    await tell.first().click();
    await has(() => page.locator("main").innerText(), blanks[0].explanation.slice(0, 40), "the reason");
    await has(() => page.locator("main").innerText(), /1 of 5 correct/i, "the count");
    await page.reload();
    await has(() => page.locator("main").innerText(), /1 of 5 correct/i, "after a reload");
  });

  check("predict the result: the right number is taken in any common form", {}, async ({ page, site }) => {
    const { predictions } = exercise("predict-loops");
    await page.goto(`${site}/practice/predict-loops`);
    await page.locator("main").getByRole("textbox").first().fill(` ${predictions[0].answer} `);
    await page.getByRole("button", { name: /check answer/i }).first().click();
    await has(() => page.locator("main").innerText(), predictions[0].explanation.slice(0, 40), "the reason");
    await has(() => page.locator("main").innerText(), new RegExp(`1 of ${predictions.length} correct`, "i"), "the count");
  });

  check("multiple choice: pick, check, read why, try again", { at: ["wide", "phone"] }, async ({ page, site }) => {
    const { questions } = exercise("quiz-basic-loops");
    const q = questions[0];
    const right = q.options[q.correctAnswer ?? q.answer];
    const wrong = q.options.find((o) => o !== right);
    await page.goto(`${site}/practice/quiz-basic-loops`);
    await page.getByRole("button", { name: wrong, exact: true }).first().click();
    await page.getByRole("button", { name: /check answer/i }).first().click();
    await page.getByRole("button", { name: /try again/i }).first().click();
    await page.getByRole("button", { name: right, exact: true }).first().click();
    await page.getByRole("button", { name: /check answer/i }).first().click();
    await has(() => page.locator("main").innerText(), q.explanation.slice(0, 40), "the reason");
    await has(() => page.locator("main").innerText(), /1 of \d+ correct/i, "the count");
  });

  check("draw the frame: numbers are checked against the machine's own frame", { at: ["wide", "phone"] }, async ({ page, site }) => {
    await page.goto(`${site}/practice/draw-frame-locals`);
    const boxes = page.locator("main").getByRole("textbox");
    const names = await boxes.evaluateAll((all) => all.map((el) => (el.getAttribute("aria-label") ?? el.labels?.[0]?.textContent ?? "").toLowerCase()));
    const answers = { "frame size": 48, count_s: 16, sum_s: 24, last_s: 32, "saved lr": 8, "saved fp": 0 };
    for (const [i, name] of names.entries()) await boxes.nth(i).fill(String(answers[Object.keys(answers).find((k) => name.includes(k))]));
    await page.getByRole("button", named("check")).click();
    await has(() => page.locator("main").innerText(), /all 6 right/i, "the verdict");
  });
};
