// A student who used 2.11.0 opens the new site and finds everything as they left it, the files and the
// whole recent programs that 2.11.0 began to keep among them.
import { readFileSync } from "node:fs";
import { has, holds, is, until } from "../say.mjs";

const { step, state } = JSON.parse(readFileSync(new URL("../student-2.11.0.json", import.meta.url), "utf8"));
const site = (process.env.SITE ?? "http://localhost:3000").replace(/\/$/, "");
const context = { storageState: { cookies: [], origins: state.origins.map((origin) => ({ ...origin, origin: site })) } };
const EVERY = ["wide", "phone"];

/** Prints how many bytes points.bin holds and their sum. */
const SUM = `        .bss
got:    .skip   64
        .text
path:   .string "points.bin"
line:   .string "%d bytes, sum %d\\n"
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, -100
        ldr     x1, =path
        mov     w2, 0
        mov     w3, 0
        mov     x8, 56
        svc     0
        ldr     x1, =got
        mov     x2, 64
        mov     x8, 63
        svc     0
        mov     w1, w0
        mov     w2, 0
        mov     w9, 0
        ldr     x10, =got
        b       test
next:   ldrb    w11, [x10, w9, uxtw]
        add     w2, w2, w11
        add     w9, w9, 1
test:   cmp     w9, w1
        b.lt    next
        ldr     x0, =line
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

export default (check) => {
  const asLeft = (what, at, look) => check(`from 2.11.0: ${what}`, { at, context }, look);

  asLeft("every page opens without an error", EVERY, async ({ page, site }) => {
    for (const address of ["/", "/learn", "/learn/pretest-loop", "/practice", "/practice/sum-to-n", "/practice/blanks-loops", "/reference", "/playground"]) {
      await page.goto(site + address);
      await page.waitForTimeout(900);
    }
  });
  asLeft("the student's program, its files and its arguments", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await is(() => where.files(page), ["main.asm", "helper.s"], "the files");
    await has(() => where.source(page), "// my lab 4", "the code");
    await where.args(page);
    await is(() => where.args(page), "3 4", "the arguments");
  });
  asLeft("a recent program comes back with its second file, its arguments and what was typed in it", ["wide"], async ({ page, open, where }) => {
    await open("/playground");
    const listed = await until(() => where.recents(page), (all) => all.some((name) => name.includes("my lab 5")), "the recent list", "my lab 5");
    await where.loadRecent(page, listed.find((name) => name.includes("my lab 5")));
    await is(() => where.files(page), ["main.asm", "twice.s"], "both files");
    await has(() => where.source(page), "// typed on Monday", "what was typed");
    await is(() => where.args(page), "9 10", "its arguments");
    await where.press(page, "run");
    await has(() => where.consoleText(page), /40/, "the exit code of both files together");
    await until(() => where.recents(page), (all) => all.some((name) => name.includes("my lab 4")), "the recent list", "my lab 4");
  });
  asLeft("a file a program wrote is there for the next program", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await where.shell(page, "cat notes.txt");
    await has(() => where.shellText(page), /kept/, "the file");
  });
  asLeft("an uploaded file has the bytes it had", EVERY, async ({ page, open, where }) => {
    await open({ source: SUM });
    await where.press(page, "run");
    await has(() => where.output(page), "4 bytes, sum 432", "what a program reads from it");
  });
  asLeft("a bookmark goes back to its place", EVERY, async ({ page, open, where }) => {
    await open("/playground");
    await where.openState(page, "before the bug");
    await where.view(page, "registers");
    await until(() => where.register(page, "x19"), (value) => value === 7n, "sum_r", "7");
    if (await where.isPhone(page)) return;
    await where.caretOn(page, 1);
    await has(() => where.source(page), "// my lab 4", "its program");
  });
  asLeft("the theme", EVERY, async ({ page, open }) => {
    await open("/playground");
    await is(() => page.evaluate(() => document.documentElement.dataset.theme), "dusk", "the theme");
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
    await is(() => where.tutorialStep(page), step, "the step");
  });
  asLeft("no welcome, no walkthrough and no tip that was put away", EVERY, async ({ page, open }) => {
    await open("/playground");
    await page.waitForTimeout(2500);
    await is(() => page.getByRole("dialog").count(), 0, "boxes that opened by themselves");
  });
};
