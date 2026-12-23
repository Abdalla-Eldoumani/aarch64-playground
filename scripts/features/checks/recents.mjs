// A recent program is everything the student had open, and nothing takes its place without a copy.
import { ADD2, HELPER_FILE, HELPER_MAIN } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const PAIR = { source: `// my two files\n${HELPER_MAIN}`, files: [{ name: "twice.s", body: HELPER_FILE }] };
const THIRD = "// from my computer\n        .text\n        .balign 4\n        .global main\nmain:   mov     w0, 9\n        ret\n";

export default (check) => {
  /** Opens the program called `name` in the recent list, once it is there. */
  const back = async (page, where, name) => {
    const listed = await until(() => where.recents(page), (all) => all.some((n) => n.includes(name)), "the recent list", name);
    await where.loadRecent(page, listed.find((n) => n.includes(name)));
  };
  const whole = async (page, where) => {
    await is(() => where.files(page), ["main.asm", "twice.s"], "both files");
    await has(() => where.source(page), "bl      twice", "main.asm");
  };

  check("a program of two files comes back whole after an example was opened over it", { ...NEW, open: PAIR }, async ({ page, where }) => {
    await where.setArgs(page, "3 4");
    await where.loadExample(page, "find max");
    await is(() => where.files(page), ["main.asm"], "the example's files");
    await back(page, where, "my two files");
    await whole(page, where);
    await is(() => where.args(page), "3 4", "its arguments");
    await where.press(page, "run");
    await has(() => where.consoleText(page), /40/, "the exit code of both files together");
  });

  check("a program of two files comes back whole after a link was opened over it", { ...NEW, open: PAIR }, async ({ page, site, where, open }) => {
    await page.waitForTimeout(1200);
    await page.goto(`${site}/learn`);
    await open({ source: ADD2 });
    await is(() => where.files(page), ["main.asm"], "the link's files");
    await back(page, where, "my two files");
    await whole(page, where);
  });

  check("a file dropped on the editor leaves the program it replaced in the recent list", { ...NEW, open: PAIR }, async ({ page, where }) => {
    await where.drop(page, "lab.s", THIRD);
    await has(() => where.source(page), "mov     w0, 9", "the dropped code");
    await back(page, where, "my two files");
    await whole(page, where);
  });

  check("a removed file comes back with its program from the recent list", { ...NEW, open: PAIR }, async ({ page, where }) => {
    await where.removeFile(page, "twice.s");
    await is(() => where.files(page), ["main.asm"], "after removing");
    await back(page, where, "twice.s");
    await whole(page, where);
  });

  check("Ctrl+Z never brings one file's text into another", { ...NEW, open: PAIR }, async ({ page, where }) => {
    const undo = `${await where.cmd(page)}+z`;
    await where.caretOn(page, 1);
    await page.keyboard.type(", edited");
    await where.openFile(page, "twice.s");
    await has(() => where.source(page), "add     w0, w0, w0", "the second file");
    await where.openFile(page, "main.asm");
    await has(() => where.source(page), "my two files, edited", "main.asm again");
    await where.caretOn(page, 1);
    for (let press = 0; press < 4; press++) {
      await page.keyboard.press(undo);
      await page.waitForTimeout(150);
      await holds(async () => !(await where.source(page)).includes("add     w0, w0, w0"), "nothing of the second file");
    }
    await has(() => where.source(page), "// my two files\n", "the edit undone");
  });

  check("helper files set aside by 2.10.0 are with their program in the recent list", {
    ...NEW,
    stored: {
      "aarch64-playground:auto-save:current": ADD2,
      "aarch64-playground:auto-save:recent": JSON.stringify([{ id: "1", name: "my two files", body: PAIR.source, savedAt: 1 }]),
      "aarch64-playground:multi-files-backup": JSON.stringify(PAIR.files),
    },
    open: "/playground",
  }, async ({ page, where }) => {
    await back(page, where, "twice.s");
    await whole(page, where);
  });
};
