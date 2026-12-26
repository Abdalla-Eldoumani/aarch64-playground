// A coding exercise counts what each call did to the registers its caller keeps, and never takes a solved mark back.
import { readFileSync } from "node:fs";
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const SOLVED = "aarch64-playground:practice:solved";
const ANSWER = "aarch64-playground:practice:answer:sum-to-n";
const { starter } = JSON.parse(readFileSync(new URL("../../../web/content/exercises/sum-to-n.json", import.meta.url), "utf8"));

/** The exercise answered with a loop that calls `add_next`, whose body is `lines`. Every sum it prints is right. */
const withHelper = (lines) =>
  starter
    .replace("        .text\n", `        .text\n        .balign 4\n        .global add_next\nadd_next:\n${lines.map((line) => `        ${line}\n`).join("")}        ret\n\n`)
    .replace(/ {8}\/\/ TODO: loop.*\n/, "        b       test\nloop:\n        bl      add_next\ntest:\n        cmp     i_r, n_r\n        b.le    loop\n");
/** x22 is the caller's to keep, and main keeps its own values in the registers beside it. */
const SPOILS = withHelper(["mov     x22, i_r", "add     sum_r, sum_r, x22", "add     i_r, i_r, 1"]);
/** The sum and the counter are one variable each, for main and for the helper. */
const SHARES = withHelper(["add     sum_r, sum_r, i_r", "add     i_r, i_r, 1"]);
const callLine = (source) => source.split("\n").findIndex((line) => line.includes("bl      add_next")) + 1;

const stored = (source, solved = []) => ({
  [ANSWER]: JSON.stringify({ kind: "write", source, version: 1, updatedAt: 1766000000000 }),
  [SOLVED]: JSON.stringify(solved),
});
const BROKEN = `a call in it breaks a stack rule: add_next, called on line ${callLine(SPOILS)}, changed x22 and did not put it back. x19 to x28 are callee-saved`;

export default (check) => {
  const press = async (page, where) => {
    await where.framePress(await where.frame(page), "check");
    return until(() => where.verdict(page), (t) => /\d+ of 8 checks/i.test(t), "the results", "8 checks");
  };

  check("an exercise whose helper leaves a register changed is not solved, and the results name the function and the line", { ...NEW, at: ["wide", "phone"], stored: stored(SPOILS) }, async ({ page, site, where }) => {
    await page.goto(`${site}/practice/sum-to-n`);
    await press(page, where);
    await has(() => where.verdict(page), BROKEN, "what is wrong");
    await has(() => where.verdict(page), /[1-7] of 8 checks/i, "the count");
    // Several hidden inputs fail on the one call: the rule is said for the first.
    await is(async () => (await where.verdict(page)).split("x19 to x28 are callee-saved").length - 1, 1, "times the rule is said");
    await has(() => where.verdict(page), /it breaks the same rule as hidden input \d/, "the next input");
    await page.goto(`${site}/practice`);
    await page.waitForTimeout(600);
    await is(() => where.solved(page, "sum-to-n"), false, "the solved mark");
  });

  check("a register the whole program shares is told as a note, and the exercise is solved", { ...NEW, at: ["wide", "phone"], stored: stored(SHARES) }, async ({ page, site, where }) => {
    await page.goto(`${site}/practice/sum-to-n`);
    await press(page, where);
    await has(() => where.verdict(page), /8 of 8 checks/i, "the count");
    for (const register of ["x19", "x20"]) {
      const note = `note: add_next, called on line ${callLine(SHARES)}, changed ${register} and did not put it back. That is not counted: the whole program uses ${register} as one shared variable.`;
      await is(async () => (await where.verdict(page)).split(note).length - 1, 1, `the note on ${register}`);
    }
    // The console, which cannot know that, does not call the same registers broken beside it.
    const box = await where.frame(page);
    await has(() => where.frameOutput(box), "sum = ", "the output");
    await is(async () => /reads x\d+, but/.exec(await box.innerText()), null, "what the console says of a register");
    await page.goto(`${site}/practice`);
    await holds(() => where.solved(page, "sum-to-n"), "the solved mark");
  });

  check("an exercise solved before stays solved though its old answer fails a check today", { ...NEW, at: ["wide", "phone"], stored: stored(SPOILS, ["fizzbuzz-by-hand", "sum-to-n"]) }, async ({ page, context, site, where }) => {
    const kept = async (at, when) => {
      await at.goto(`${site}/practice`);
      await holds(() => where.solved(at, "sum-to-n"), `the solved mark ${when}`);
      await is(() => at.evaluate((key) => JSON.parse(localStorage.getItem(key)), SOLVED), ["fizzbuzz-by-hand", "sum-to-n"], `the solved list ${when}`);
    };
    const checkAgain = async (at, when) => {
      await at.goto(`${site}/practice/sum-to-n`);
      await press(at, where);
      await has(() => where.verdict(at), BROKEN, `what is wrong ${when}`);
    };
    await kept(page, "on opening the list");
    await checkAgain(page, "with the old answer");
    // Before the second window, whose first page puts the stored values in again.
    await kept(page, "after a check");
    const other = await context.newPage();
    other.setDefaultTimeout(4000);
    await kept(other, "in a second window");
    await checkAgain(other, "in the second window");
    await other.close();
    await kept(page, "after a check in the second window");
    // A store with no room left for one more character.
    await page.evaluate(() => {
      for (let size = 1 << 21; size > 0; ) {
        try {
          localStorage.setItem(`full ${localStorage.length}`, "x".repeat(size));
        } catch {
          size >>= 1;
        }
      }
    });
    await checkAgain(page, "with a full store");
    await has(async () => where.frameSource(await where.frame(page)), "bl      add_next", "the old answer");
    await kept(page, "with a full store");
  });
};
