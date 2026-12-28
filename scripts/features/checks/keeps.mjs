// A student who used 2.10.0 all term opens the new site and finds everything as they left it.
import { readFileSync } from "node:fs";
import { has, holds, is, until } from "../say.mjs";

const EVERY = ["wide", "phone"];

export default (check) => {
  const asLeft = (what, at, look) => check(what, { at, student: true }, look);

  check("every page opens without an error for a student who made the text bigger", { since: "2.11.0", student: true, at: EVERY }, async ({ page, site }) => {
    for (const address of ["/", "/learn", "/learn/pretest-loop", "/practice", "/practice/sum-to-n", "/practice/blanks-loops", "/reference", "/playground"]) {
      await page.goto(site + address);
      await page.waitForTimeout(900);
    }
  });
  asLeft("the student's program, its files and its arguments", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await is(() => where.files(page), ["main.asm", "helper.s"], "the files");
    await has(() => where.source(page), "// my lab 4", "the code");
  });
  asLeft("the student's theme", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await is(() => page.evaluate(() => document.documentElement.dataset.theme), "dusk", "the theme");
  });
  asLeft("the recent programs", ["wide"], async ({ page, open, where }) => {
    await open("/playground");
    await until(() => where.recents(page), (r) => r.length >= 2, "the list", "two or more");
  });
  asLeft("the bookmarks", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await has(async () => (await where.view(page, "saves")).innerText(), "before the bug", "the list");
  });
  asLeft("the watched expressions and stretches of memory", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await holds(async () => (await where.watches(page)).includes("x19"), "x19");
    await has(async () => (await where.view(page, "memory watches")).innerText(), "my array", "the stretch");
  });
  asLeft("how the registers are read, and the size of their text", ["wide"], async ({ page, open, where }) => {
    await open("/playground");
    await is(() => where.registerText(page, "x19"), "0", "decimal");
    await is(() => where.zoom(page, "registers"), 120, "the size");
  });
  asLeft("the stack as bytes", ["wide"], async ({ page, open, where }) => {
    await open("/playground");
    await is(() => where.stackShown(page), "bytes", "what it opens on");
  });
  asLeft("the solved exercises and the saved answers", EVERY, async ({ page, site, where }) => {
    await page.goto(`${site}/practice`);
    await holds(() => where.solved(page, "sum-to-n"), "the solved mark");
    await page.goto(`${site}/practice/sum-to-n`);
    await has(async () => where.frameSource(await where.frame(page)), "my own loop", "the saved answer");
    await page.goto(`${site}/practice/blanks-loops`);
    await has(() => page.locator("main").innerText(), /1 of 5 correct/i, "the answered blank");
  });
  asLeft("the place in a tutorial", ["wide"], async ({ page, open, where }) => {
    await open("/playground");
    await where.tool(page, "tutorials");
    const { step } = JSON.parse(readFileSync(new URL("../student-2.10.0.json", import.meta.url), "utf8"));
    await is(() => where.tutorialStep(page), step, "the step");
  });
  asLeft("no welcome, no walkthrough and no tip that was put away", EVERY, async ({ page, open }) => {
    await open("/playground");
    await page.waitForTimeout(2500);
    await is(() => page.getByRole("dialog").count(), 0, "boxes that opened by themselves");
  });
  asLeft("the files kept by the terminal", ["wide"], async ({ page, open, where }) => {
    await open("/playground");
    await where.shell(page, "cat kept.txt");
    await has(() => where.shellText(page), "add2(5) = 7", "the file");
  });
};
