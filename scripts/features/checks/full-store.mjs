// A browser whose storage for the site is full does not take what is typed, and the page says so.
import { ADD2 } from "../programs.mjs";
import { until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const NOT_SAVED = "so what you type is not saved. Export the program to keep it.";

/** Fills what is left of the browser's storage for the site. */
const fill = (page) =>
  page.evaluate(() => {
    for (let n = 1 << 21; n > 0; ) {
      try {
        localStorage.setItem(`fill ${n} ${Math.random()}`, "x".repeat(n));
      } catch {
        n >>= 1;
      }
    }
  });

/** Looks once: a notice goes by itself after some seconds, so waiting until none is there always ends well. */
const silent = async (page, when) => {
  if (await page.getByText(NOT_SAVED).count()) throw new Error(`the notice came ${when}`);
};

export default (check) => {
  check("a full store that does not take what is typed says so once", { ...NEW, open: { source: ADD2 } }, async ({ page, where }) => {
    await page.waitForTimeout(800);
    await fill(page);
    const said = page.getByText(NOT_SAVED);
    await where.caretOn(page, 1);
    await where.insert(page, `// ${"typed ".repeat(20)}\n`);
    await until(() => said.count(), (n) => n === 1, "the notice", "one");
    await page.waitForTimeout(6000);
    await where.insert(page, "// more\n");
    await page.waitForTimeout(1500);
    await silent(page, "again after more typing");
  });

  check("a program opened into a full store says so once it is typed in, and not before", { ...NEW, open: { source: ADD2 } }, async ({ page, open, where }) => {
    await page.waitForTimeout(800);
    await fill(page);
    page.on("dialog", (asked) => asked.accept());
    await open({ source: `${ADD2}// ${"opened ".repeat(60)}\n` });
    const said = page.getByText(NOT_SAVED);
    await page.waitForTimeout(1500);
    await silent(page, "before any typing");
    await where.caretOn(page, 1);
    await where.insert(page, `// ${"typed ".repeat(20)}\n`);
    await until(() => said.count(), (n) => n === 1, "the notice", "one");
  });

  check("an undo that brings a program back into a full store does not say that typing is not saved", { ...NEW, open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    // Longer than the example, so what the example leaves free is too little for it.
    await where.insert(page, `// ${"typed ".repeat(4000)}\n`);
    await page.waitForTimeout(900);
    await where.loadExample(page, "find max");
    await until(() => where.source(page), (text) => !text.includes("typed typed"), "the example", "open");
    await page.waitForTimeout(900);
    await fill(page);
    await where.caretOn(page, 1);
    const undo = `${await where.cmd(page)}+z`;
    await until(async () => {
      await page.keyboard.press(undo);
      return where.source(page);
    }, (text) => text.includes("typed typed"), "Ctrl+Z", "the program back");
    await page.waitForTimeout(1500);
    await silent(page, "with nothing typed");
  });
};
