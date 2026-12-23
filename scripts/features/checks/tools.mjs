import { ADD2, ARGS, ASK, LOOP, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const PALETTE = [
  "Assemble", "Step", "Step back", "Step over", "Step out", "Run to cursor", "Toggle breakpoint", "Run", "Start in the terminal", "Pause",
  "Reset", "Share link", "Tutorials", "Interface walkthrough", "Base converter", "Toggle theme", "Format source", "Keyboard shortcuts",
  "Import file", "Download as .asm", "Download as .s", "Copy source to clipboard", "View source on GitHub",
];

export default (check) => {
  check("Ctrl+K lists every command, finds one by its words, and runs it", { open: { source: ADD2 } }, async ({ page, where }) => {
    await page.keyboard.press("Control+k");
    await until(() => where.commands(page), (names) => PALETTE.every((name) => names.includes(name)), "the commands", "all 23 of 2.10.0");
    await page.keyboard.type("assem", { delay: 40 });
    await is(async () => (await where.commands(page))[0], "Assemble", "the first match");
    await page.keyboard.press("Enter");
    await is(() => where.markedLine(page), lineOf(ADD2, "main:   stp"), "the program is built");
  });

  check("the commands button opens the same list, and Escape closes it", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.tool(page, "commands");
    await until(() => where.commands(page), (names) => names.length >= 23, "the commands", "23 or more");
    await page.keyboard.press("Escape");
    await is(() => where.commands(page), [], "closed");
  });

  check("a question mark shows every key, and Escape closes the list", { open: { source: ADD2 } }, async ({ page, where }) => {
    await page.keyboard.press("?");
    const box = page.getByRole("dialog").last();
    for (const key of ["F6", "Ctrl+Enter", "F10", "Shift+F10", "Ctrl+F10", "Ctrl+Shift+F10", "Ctrl+F9", "F5", "Shift+F5", "F9", "Ctrl+K", "Ctrl+Shift+F", "Ctrl+M"]) await has(() => box.innerText(), key, "the keys");
    await page.keyboard.press("Escape");
    await is(() => page.getByRole("dialog").count(), 0, "closed");
  });

  check("the share box shows a link that opens the same program, and copies it", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, context, where, copied }) => {
    const box = await where.tool(page, "share");
    const url = await box.getByRole("textbox").first().inputValue();
    await holds(async () => /\/playground#p2=/.test(url), "the link");
    await box.getByRole("button", { name: /copy link/i }).click();
    await is(copied, url, "the copy");
    const other = await context.newPage();
    await other.goto(url);
    await where.ready(other);
    await has(() => where.source(other), "define(fp, x29)", "the program");
  });

  check("a report of the run can be read and copied, with a link that opens the run again", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, context, where, copied }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the run");
    const box = await where.tool(page, "diagnostic bundle");
    await has(() => box.getByRole("textbox").first().inputValue(), "add2(5) = 7", "the report");
    await box.getByRole("button", { name: /copy (the )?(report|markdown)/i }).first().click();
    await has(copied, "add2(5) = 7", "the copied report");
    await box.getByRole("button", { name: /copy (the )?link/i }).click();
    await has(copied, "bundle=", "the copied link");
    const other = await context.newPage();
    await other.goto(await copied());
    await where.ready(other);
    await has(() => where.source(other), "define(fp, x29)", "the program");
  });

  check("the tutorials walk a program step by step and remember the place", { open: "/playground" }, async ({ page, where }) => {
    const box = await where.tool(page, "tutorials");
    await until(() => where.tutorials(page), (names) => names.length >= 3, "the tutorials", "three or more");
    const first = await box.innerText();
    await box.getByRole("button", { name: /^next/i }).click();
    await until(() => box.innerText(), (t) => t !== first, "the next step", "new words");
    const second = await where.tutorialStep(page);
    await box.getByRole("button", { name: /close/i }).first().click();
    await where.tool(page, "tutorials");
    await is(() => where.tutorialStep(page), second, "the same step");
  });

  check("Escape closes the tutorial's own list first, and the tutorial with the next press", { since: "2.11.0", open: "/playground" }, async ({ page, where }) => {
    const box = await where.tool(page, "tutorials");
    await box.getByRole("combobox").click();
    await page.keyboard.press("Escape");
    await is(() => page.getByRole("option").count(), 0, "the list");
    await holds(() => box.isVisible(), "the tutorial is still open");
    await page.keyboard.press("Escape");
    await is(() => page.getByRole("dialog").count(), 0, "and now it is closed");
  });

  check("a first visit is offered a walkthrough once, and it goes through every part", { firstVisit: true, open: "/playground" }, async ({ page, where }) => {
    const offer = page.getByRole("dialog", { name: /new to the playground/i });
    await offer.waitFor();
    await offer.getByRole("button", { name: /start the walkthrough/i }).click();
    const titles = [];
    for (let n = 0; n < 40; n++) {
      const title = (await page.getByRole("dialog").last().getByRole("heading").first().innerText()).trim();
      if (titles.at(-1) !== title) titles.push(title);
      const next = page.getByRole("dialog").last().getByRole("button", { name: /^(next|done|finish)/i }).first();
      const end = /done|finish/i.test(await next.innerText());
      await next.click();
      if (end) break;
      await page.waitForTimeout(120);
    }
    await until(async () => titles, (t) => t.length >= 12, "the parts shown", "12 or more");
    await page.reload();
    await where.ready(page);
    await page.waitForTimeout(2000);
    await is(() => offer.count(), 0, "offers on the second visit");
  });

  check("the walkthrough can be opened from its address and closed with Escape", { open: "/playground?walkthrough" }, async ({ page }) => {
    const box = page.getByRole("dialog").last();
    await has(() => box.innerText(), "The editor", "the first part");
    await box.getByRole("button", { name: /close/i }).click();
    await is(() => page.getByRole("dialog").count(), 0, "closed");
  });

  check("checks: input, arguments, output and exit code are compared, one verdict each", { open: { source: ARGS } }, async ({ page, where }) => {
    await where.addCheck(page, { name: "right", args: "seven", stdout: "2 seven\n", exit: "3" });
    await where.addCheck(page, { name: "wrong", args: "eight", stdout: "2 nine\n" });
    await where.runChecks(page);
    await has(async () => (await where.view(page, "checks")).innerText(), "1 of 2 checks pass", "the count");
    await has(async () => (await where.view(page, "checks")).innerText(), /2 nine[\s\S]*2 eight|2 eight[\s\S]*2 nine/, "both lines where they differ");
  });

  check("a check can be filled from a run, and travels with a share link", { open: { source: LOOP.replace("mov     w0, w19", "mov     w0, 4") } }, async ({ page, where, context }) => {
    await where.addCheck(page, { name: "five", exit: "4" });
    const box = await where.tool(page, "share");
    const url = await box.getByRole("textbox").first().inputValue();
    const other = await context.newPage();
    await other.goto(url);
    await where.ready(other);
    await has(async () => (await where.view(other, "checks")).innerText(), "five", "the check on the other side");
    await where.runChecks(other);
    await has(async () => (await where.view(other, "checks")).innerText(), "1 of 1 check passes", "its verdict");
  });

  check("a check's program reads the check's input", { open: { source: ASK } }, async ({ page, where }) => {
    await where.addCheck(page, { name: "twenty", stdin: "20\n", stdout: "age? next year 21\n", exit: "0" });
    await where.runChecks(page);
    await has(async () => (await where.view(page, "checks")).innerText(), "1 of 1 check passes", "its verdict");
  });

  check("the source on GitHub is one press away", { at: ["wide", "phone"], open: "/playground" }, async ({ page, where }) => {
    await is(() => where.sourceLink(page), "https://github.com/Abdalla-Eldoumani/aarch64-playground", "the link");
  });
};
