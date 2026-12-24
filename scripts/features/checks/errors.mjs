// What a student gets for a mistake: the word that is wrong marked, what was meant, and a fix that mends it.
import { ADD2, HELPER_FILE, HELPER_MAIN, LOOP, TYPO, lineOf } from "../programs.mjs";
import { has, holds, is } from "../say.mjs";

const NEW = { since: "2.11.0" };
const EVERY = ["wide", "tablet", "phone", "sideways"];

/** Types `text` over the end of a line, from the first letter of `old` on. */
async function retype(page, where, line, old, text) {
  await where.caretOn(page, line);
  for (let n = 0; n < old.length; n++) await page.keyboard.press("Backspace");
  await page.keyboard.type(text, { delay: 40 });
}

export default (check) => {
  check("a misspelt name is the word that is marked, and the message says what was meant", { ...NEW, at: EVERY, open: { source: TYPO } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "There is no prinf in this program or in the C library. Did you mean printf?", "what was meant");
    await has(() => where.problem(page), `line ${lineOf(TYPO, "bl      prinf")}`, "the line");
    await is(() => where.wrongWord(page), "prinf", "the word under the wavy line");
  });

  check("the fix the message names, typed in, builds and takes the marks away", { ...NEW, at: ["wide", "phone"], open: { source: TYPO } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "Did you mean printf?", "the message");
    await retype(page, where, lineOf(TYPO, "bl      prinf"), "prinf", "printf");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await is(() => where.problem(page), "", "no message");
    await is(() => where.wrongWord(page), null, "no wavy line");
  });

  const missing = ADD2.replace("mov     w0, 5", "mov     w0 5");
  check("a missing comma is marked where it goes, with the line as it should be", { ...NEW, open: { source: missing } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "A comma is missing after w0: write mov w0, 5.", "what to write");
    await is(() => where.wrongWord(page), "w0", "the word");
  });

  const slip = LOOP.replace(/\bcmp\b/, "cpm");
  check("what is wrong comes first and the server's words last", { ...NEW, open: { source: slip } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "Did you mean cmp?", "what was meant");
    await holds(async () => {
      const text = await where.problem(page);
      return text.indexOf("There is no instruction called cpm") < text.indexOf("unknown mnemonic `cpm'");
    }, "the server's words after ours");
  });

  const wrongCall = HELPER_MAIN.replace(/\bbl(\s+)(\w+)/, (_, gap, name) => `bl${gap}${name}s`);
  check("a name another file of the program has is offered with that file and its line", { ...NEW, open: { source: wrongCall, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), /Did you mean twice, on twice\.s line \d+\?/, "the file and the line");
  });
};
