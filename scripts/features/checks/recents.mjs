// A recent program is everything the student had open, and nothing takes its place without a copy.
import { ADD2, HELPER_FILE, HELPER_MAIN } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const PAIR = { source: `// my two files\n${HELPER_MAIN}`, files: [{ name: "twice.s", body: HELPER_FILE }] };
const THIRD = "// from my computer\n        .text\n        .balign 4\n        .global main\nmain:   mov     w0, 9\n        ret\n";

/** Fills the browser's storage and leaves room for `chars` more characters. */
const leaveRoom = (page, chars) =>
  page.evaluate((spare) => {
    localStorage.setItem("spare", "x".repeat(spare));
    for (let size = 1 << 21; size > 0; ) {
      try {
        localStorage.setItem(`full ${localStorage.length}`, "x".repeat(size));
      } catch {
        size >>= 1;
      }
    }
    localStorage.removeItem("spare");
  }, chars);

const long = (name) => `// ${name}\n${ADD2}${"// a comment to fill the page\n".repeat(2000)}`;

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

  check("a program opened from a link is still open after a visit to another page, though nobody typed in it", { ...NEW, open: PAIR }, async ({ page, site, link, oldLink, where, open }) => {
    await page.waitForTimeout(1200);
    for (const [url, words] of [[link({ source: ADD2, files: PAIR.files }), "define(fp, x29)"], [oldLink(THIRD), "mov     w0, 9"]]) {
      await page.goto(`${site}/learn`);
      await page.goto(url);
      await where.ready(page);
      const files = await where.files(page);
      await page.waitForTimeout(1200);
      await page.goto(`${site}/learn`);
      await open("/playground");
      await has(() => where.source(page), words, "the link's program after the other page");
      await is(() => where.files(page), files, "its files");
    }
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

  check("a file removed after an assemble is still in the recent list after the next one", { ...NEW, open: PAIR }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await until(() => where.recents(page), (all) => all.length === 1, "the recent list", "the assembled program");
    await where.removeFile(page, "twice.s");
    await is(() => where.files(page), ["main.asm"], "after removing");
    await where.press(page, "assemble");
    await until(() => where.recents(page), (all) => all.length === 2, "the recent list", "both versions");
    await back(page, where, "twice.s");
    await whole(page, where);
  });

  check("two programs with the same main.asm come back each with its own arguments", { ...NEW, open: PAIR }, async ({ page, where, open }) => {
    await where.setArgs(page, "3 4");
    await page.waitForTimeout(600);
    await open({ source: PAIR.source, files: [{ name: "thrice.s", body: HELPER_FILE.replace("w0, w0, w0", "w0, w0, w0, lsl 1") }], args: "5" });
    await is(() => where.args(page), "5", "the second one's arguments");
    await page.waitForTimeout(600);
    await back(page, where, "twice.s");
    await is(() => where.args(page), "3 4", "the first one's arguments");
    await back(page, where, "thrice.s");
    await is(() => where.args(page), "5", "the second one's arguments again");
  });

  check("with the browser's storage full, opening a recent program keeps the one it replaced", {
    ...NEW,
    stored: {
      "aarch64-playground:auto-save:current": long("my open program"),
      "aarch64-playground:multi-files": "[]",
      "aarch64-playground:auto-save:recent": JSON.stringify([{ id: "1", name: "my older program", body: long("my older program"), savedAt: 1 }]),
    },
    open: "/playground",
  }, async ({ page, where }) => {
    // Room for a few words more, and nowhere near enough for both programs in the list.
    await leaveRoom(page, 2000);
    await back(page, where, "my older program");
    await has(() => where.source(page), "// my older program", "the program from the list");
    await page.waitForTimeout(1200);
    await page.reload();
    await has(() => where.source(page), "// my older program", "the open program after a reload");
    await back(page, where, "my open program");
    await has(() => where.source(page), "// my open program", "the one it had replaced");
  });

  check("small programs stay in the recent list while a big example is opened, changed and opened again", {
    ...NEW,
    stored: {
      "aarch64-playground:auto-save:current": ADD2,
      "aarch64-playground:multi-files": "[]",
      "aarch64-playground:auto-save:recent": JSON.stringify(
        Array.from({ length: 20 }, (_, n) => ({ id: `${n}`, name: `lab ${20 - n}`, body: `// lab ${20 - n}\n${ADD2}`, savedAt: 20 - n, kept: true })),
      ),
    },
    open: "/playground",
  }, async ({ page, where }) => {
    // Room for the example's files as the open program and once in the list, and not three times.
    await leaveRoom(page, 2_800_000);
    for (const n of [1, 2, 3, 4, 5]) {
      await where.loadExample(page, "data structures visualizer");
      await until(() => where.files(page), (all) => all.length === 18, "the example's files", "all of them");
      await where.caretOn(page, 1);
      await page.keyboard.press("Home");
      await page.keyboard.insertText(`// try ${n}\n`);
      await page.waitForTimeout(800);
    }
    const labs = Array.from({ length: 20 }, (_, n) => `lab ${n + 1}`);
    await until(() => where.recents(page), (all) => labs.every((lab) => all.includes(lab)), "the recent list", "all twenty programs");
    page.once("dialog", (dialog) => dialog.accept());
    await back(page, where, "try 1");
    await until(() => where.files(page), (all) => all.length === 18, "the first try's files", "all of them");
    await has(() => where.source(page), "// try 1\n", "main.asm");
    await where.openFile(page, "heap.s");
    await has(() => where.source(page), "heap", "a file of the example");
  });

  check("what is typed while an example is on its way stays with the program it was typed into", { ...NEW, open: PAIR }, async ({ page, where }) => {
    await page.route("**/examples/**", async (route) => {
      await new Promise((done) => setTimeout(done, 900));
      await route.continue();
    });
    await where.loadExample(page, "data structures visualizer");
    await where.caretOn(page, 1);
    const typed = Array.from({ length: 60 }, (_, n) => `k${n}`).join("_");
    await page.keyboard.type(typed, { delay: 25 });
    await is(async () => (await where.files(page)).length, 18, "the example's files");
    const texts = () => page.evaluate(() => [
      ...JSON.parse(localStorage.getItem("aarch64-playground:auto-save:recent") ?? "[]").map((entry) => entry.body),
      localStorage.getItem("aarch64-playground:auto-save:current") ?? "",
    ]);
    // Cut in two at the load: the first part with the old program, the rest in the new one.
    const parts = async () => {
      const [old, now] = [(await texts()).find((body) => body.includes("my two files")) ?? "", (await texts()).at(-1)];
      const cut = Array.from(typed).findLastIndex((_, n) => old.includes(typed.slice(0, n + 1))) + 1;
      return [cut > 0, now.includes(typed.slice(cut)), now.includes("dsav.s - the home screen"), now.includes("my two files")];
    };
    await is(parts, [true, true, true, false], "the first letters with the old program, the others and the example's code in the editor, the old code there");
  });

  check("what is typed while a file is read stays in the file it was typed into", { ...NEW, open: PAIR }, async ({ page, where }) => {
    // As from a stick or a cloud folder.
    await page.evaluate(() => {
      const { text } = File.prototype;
      File.prototype.text = async function () {
        await new Promise((done) => setTimeout(done, 900));
        return text.call(this);
      };
    });
    const typed = Array.from({ length: 60 }, (_, n) => `k${n}`).join("_");
    await where.openFile(page, "twice.s");
    await where.importFiles(page, [{ name: "third.s", mimeType: "text/plain", buffer: Buffer.from(THIRD.replace("main:", "third:")) }]);
    await where.caretOn(page, 1);
    await page.keyboard.type(`// ${typed}`, { delay: 25 });
    await is(() => where.files(page), ["main.asm", "twice.s", "third.s"], "the files");
    await has(() => where.source(page), `.text// ${typed}`, "the letters in the tab they were typed in");
    // One that takes main.asm's place: the first letters go with the old code, the others are in the new.
    await where.openFile(page, "main.asm");
    await where.importFiles(page, [{ name: "lab.s", mimeType: "text/plain", buffer: Buffer.from(THIRD) }]);
    page.on("dialog", (dialog) => dialog.accept());
    await where.caretOn(page, 1);
    await page.keyboard.type(typed, { delay: 25 });
    await has(() => where.source(page), "// from my computer", "the file in main.asm");
    const now = await where.source(page);
    await holds(async () => {
      const old = await page.evaluate(() => JSON.parse(localStorage.getItem("aarch64-playground:auto-save:recent") ?? "[]").map((entry) => entry.body).find((body) => body.includes("my two files")) ?? "");
      const cut = Array.from(typed).findLastIndex((_, n) => old.includes(typed.slice(0, n + 1))) + 1;
      // The question the page asks takes the key that is pressed while it stands.
      return cut > 0 && !now.includes("my two files") && [0, 1, 2].some((gone) => now.includes(typed.slice(cut + gone)));
    }, "the first letters with the old code, the others in the new");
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
