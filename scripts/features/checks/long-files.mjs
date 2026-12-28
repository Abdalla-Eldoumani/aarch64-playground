// A long program scrolled to its end, then a shorter text in its place: the phone's editor draws the new one.
import { ADD2, HELPER_FILE, LOOP } from "../programs.mjs";
import { has, holds, is } from "../say.mjs";

const SMALL = { since: "2.11.0", at: ["phone", "tablet"] };
const PAST = "// a line to scroll past\n".repeat(600);
const LONG = `${ADD2}${PAST}// the last line`;

export default (check) => {
  const toItsEnd = async (page, where) => {
    await where.toEnd(page);
    await has(() => where.drawn(page), "// the last line", "the end of the long program, on screen");
  };
  const isDrawn = async (page, where, text) => {
    await has(() => where.source(page), text, "the new text");
    await holds(async () => {
      const drawn = await where.drawn(page);
      return drawn.trim() !== "" && (await where.source(page)).includes(drawn);
    }, "the lines on screen are the new text's");
  };

  check("a shorter program opened at the end of a long one is drawn", { ...SMALL, open: { source: LONG } }, async ({ page, where }) => {
    await toItsEnd(page, where);
    await where.loadExample(page, "hello (write)");
    await isDrawn(page, where, "write");
  });

  check("a shorter file opened at the end of a long one is drawn", { ...SMALL, open: { source: LONG, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await toItsEnd(page, where);
    await where.openFile(page, "twice.s");
    await isDrawn(page, where, "twice:");
  });

  check("a long program can be cleared from its end and another typed", { ...SMALL, open: { source: LONG } }, async ({ page, where }) => {
    await toItsEnd(page, where);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await is(() => where.source(page), "", "the cleared text");
    await page.keyboard.type("        ret");
    await isDrawn(page, where, "        ret");
  });

  check("a step after the code was cut short leaves what is left on screen", { ...SMALL, open: { source: PAST + LOOP } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.press(page, "step");
    await is(() => where.steps(page), 1, "one step");
    await where.caretOn(page, 1);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("one\ntwo");
    await isDrawn(page, where, "one\ntwo");
    await where.press(page, "step");
    await is(() => where.steps(page), 2, "a second step");
    await isDrawn(page, where, "one\ntwo");
  });
};
