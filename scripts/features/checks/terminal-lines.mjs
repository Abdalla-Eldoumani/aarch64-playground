// A command line wider than the terminal, which on a phone is every gcc line of several files, and what the commands
// do with every name on their line.
import { ADD2 } from "../programs.mjs";
import { has, is, until } from "../say.mjs";

const NEW = { since: "2.11.0", open: { source: ADD2 } };
const PLACES = ["wide", "tablet", "phone"];
/** Half as wide again as the widest terminal here. */
const LONG = `gcc ${Array.from({ length: 28 }, (_, i) => `part_${i + 10}.s`).join(" ")} -o sensors`;
const squeezed = (text) => text.replace(/\s/g, "");
const twoBlinks = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

export default (check) => {
  const clear = async ({ page, where }) => {
    await where.shell(page, "clear");
    await until(() => where.shellText(page), (t) => t.trim() === "$", "the screen", "empty");
  };
  /** The screen without its spaces: a row's last one is not in the page, and where the rows end is the terminal's to say. */
  const screen = async ({ page, where }) => squeezed(await where.shellText(page));
  const rows = async ({ page, where }) => (await where.shellText(page)).trimEnd().split("\n").length;
  /** Types a line on an empty screen and waits for its prompt: what it printed. */
  const said = async (at, line) => {
    await clear(at);
    await at.where.shell(at.page, line);
    await until(() => screen(at), (t) => t.length > 1 && t.endsWith("$"), line, "done");
    return (await at.where.shellText(at.page)).replace(/\n/g, " ").replace(/\s+/g, " ").trim().replace(/ \$$/, "");
  };
  const files = async ({ page, where }, names) => {
    for (const name of names) {
      await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(`${name}\n`) });
      await has(() => where.consoleText(page), name, "the file's name in the console");
    }
  };

  check("a line wider than the terminal wraps as it is typed, taken back and typed on", { ...NEW, at: PLACES }, async (at) => {
    const { page, where } = at;
    await clear(at);
    await page.keyboard.type(LONG, { delay: 4 });
    await is(() => screen(at), squeezed(`$ ${LONG}`), "the line, once");
    const full = await rows(at);
    if (full < 2) throw new Error("the line did not wrap");
    for (let n = 0; n < 200; n++) await page.keyboard.press("Backspace");
    await is(() => screen(at), squeezed(`$ ${LONG.slice(0, -200)}`), "the line, 200 letters shorter");
    await page.keyboard.type(LONG.slice(-200), { delay: 4 });
    await is(() => screen(at), squeezed(`$ ${LONG}`), "the line, whole again");
    await is(() => rows(at), full, "its rows");
    await page.keyboard.press("Enter");
    await has(() => where.shellText(page).then(squeezed), squeezed("part_37.s: no such file in vfs"), "all of it is run");
  });

  check("of a line longer than the whole terminal the end shows, however far it is taken back", { ...NEW, at: ["sideways"] }, async (at) => {
    const { page, where } = at;
    await clear(at);
    const ends = async (line, what) => {
      await until(() => screen(at), (t) => t !== "" && squeezed(`$ ${line}`).endsWith(t), what, "its end");
    };
    await page.keyboard.type(LONG, { delay: 4 });
    await ends(LONG, "the line");
    let left = LONG.length;
    // So many that none of them leaves a space at the end, which would not show.
    for (const taken of [43, 40, 40, 40, 40, 40, 40]) {
      for (let n = 0; n < taken; n++) await page.keyboard.press("Backspace");
      left -= taken;
      await ends(LONG.slice(0, left), `its first ${left} letters`);
    }
    await page.keyboard.type(LONG.slice(left), { delay: 4 });
    await ends(LONG, "the line, whole again");
    await page.keyboard.press("Enter");
    await until(() => screen(at), (t) => t.endsWith("$"), "it is run", "the prompt");
  });

  check("the arrow keys, Tab, a paste and Ctrl+C keep a line wider than the terminal one line", { ...NEW, at: PLACES }, async (at) => {
    const { page, where } = at;
    await files(at, ["a_file_with_a_long_name.txt"]);
    await clear(at);
    await where.shell(page, `cat ${"x".repeat(150)}`);
    await has(() => screen(at), /nosuchfileinvfs\$$/, "the first line is done");
    await clear(at);
    await page.keyboard.press("ArrowUp");
    await is(() => screen(at), "$clear", "the last command");
    await page.keyboard.press("ArrowUp");
    await is(() => screen(at), `$cat${"x".repeat(150)}`, "the long one before it");
    await page.keyboard.press("ArrowDown");
    await is(() => screen(at), "$clear", "the last command again");
    await page.keyboard.press("ArrowDown");
    await is(() => screen(at), "$", "and the empty line");
    await page.keyboard.type(`cat ${"y".repeat(130)} a_f`, { delay: 4 });
    await page.keyboard.press("Tab");
    await is(() => screen(at), `$cat${"y".repeat(130)}a_file_with_a_long_name.txt`, "the name, completed");
    await where.insert(page, ` ${LONG}`);
    await is(() => screen(at), squeezed(`$ cat ${"y".repeat(130)} a_file_with_a_long_name.txt ${LONG}`), "with the paste");
    await page.keyboard.press("Control+c");
    await has(() => screen(at), /sensors\^C\$$/, "a new prompt after Ctrl+C");
    await clear(at);
    await has(() => said(at, "ls"), /ls a_file_with_a_long_name\.txt$/, "the dropped line is not run");
  });

  check("a line stays one line when the terminal's size changes under it", { ...NEW, at: ["wide", "phone"] }, async (at) => {
    const { page, where } = at;
    await clear(at);
    await page.keyboard.type(LONG, { delay: 4 });
    await is(() => screen(at), squeezed(`$ ${LONG}`), "the line");
    const one = async (what) => {
      await twoBlinks(page);
      await is(() => screen(at), squeezed(`$ ${LONG}`), what);
      await page.keyboard.press("Backspace");
      await page.keyboard.type("s");
      await is(() => screen(at), squeezed(`$ ${LONG}`), `${what}, typed at`);
    };
    const small = await rows(at);
    if (await where.isPhone(page)) {
      const { width, height } = page.viewportSize();
      await page.setViewportSize({ width: 320, height });
      await until(() => rows(at), (n) => n > small, "the rows on a narrower phone", `more than ${small}`);
      await one("on a narrower phone");
      await page.setViewportSize({ width, height });
      await until(() => rows(at), (n) => n === small, "the rows on the phone", `${small}`);
      await one("on the phone again");
    } else {
      await where.fullTerminal(page);
      await until(() => rows(at), (n) => n < small, "the rows in full screen", `fewer than ${small}`);
      await one("in full screen");
      await where.fullTerminal(page);
      await until(() => rows(at), (n) => n === small, "the rows beside the code", `${small}`);
      await page.locator(".xterm").click();
      await one("beside the code again");
    }
  });

  check("a letter that comes without a key is typed, a wide one and an accent too", { ...NEW, at: ["wide", "phone"] }, async (at) => {
    const { page, where } = at;
    await clear(at);
    // As a phone's keyboard sends them, and one that writes Chinese.
    for (const letter of `cat ${"\u6570\u636e".repeat(40)}\u00e9.txt`) await page.keyboard.insertText(letter);
    await is(() => screen(at), `$cat${"\u6570\u636e".repeat(40)}\u00e9.txt`, "the line");
    for (let n = 0; n < 45; n++) await page.keyboard.press("Backspace");
    await is(() => screen(at), `$cat${"\u6570\u636e".repeat(20)}`, "forty-five letters shorter");
    await page.keyboard.press("Enter");
    await has(() => screen(at), `cat:${"\u6570\u636e".repeat(20)}:nosuchfileinvfs`, "it is run as it stands");
    await has(async () => (await where.shellText(page)).trimEnd(), /\$$/, "the prompt");
  });

  check("rm removes each name on its line, and says which are not there", { ...NEW, at: ["wide", "phone"] }, async (at) => {
    await files(at, ["a.txt", "b.txt", "c.txt", "keep.txt", "one.o", "two.o"]);
    await has(() => said(at, "rm a.txt nope.txt b.txt c.txt"), /c\.txt rm: nope\.txt: no such file in vfs$/, "rm");
    await has(() => said(at, "rm *.o && cat keep.txt"), "one command goes on a line here, without `&&`", "a second command behind it");
    await has(() => said(at, "ls"), /ls keep\.txt one\.o two\.o$/, "what is left");
    await has(() => said(at, "rm *.o"), /rm \*\.o$/, "a pattern");
    await has(() => said(at, "ls"), /ls keep\.txt$/, "what is left then");
  });

  check("cat and ls take several names, and cp, mv and the others say what they do not take", NEW, async (at) => {
    await files(at, ["a.txt", "b.txt", "c.txt"]);
    await has(() => said(at, "cat a.txt nope.txt c.txt"), /a\.txt cat: nope\.txt: no such file in vfs c\.txt$/, "cat");
    await has(() => said(at, "ls a.txt c.txt"), /ls a\.txt c\.txt a\.txt c\.txt$/, "ls");
    for (const line of ["cp a.txt b.txt c.txt", "mv a.txt b.txt c.txt", "m4 a.txt b.txt"]) await has(() => said(at, line), "one file at a time here", line);
    await has(() => said(at, "cat a.txt > d.txt"), "d.txt is not written", "a > behind cat");
    await has(() => said(at, "rm -r a.txt"), "there is no option -r here", "an option it does not have");
    await has(() => said(at, "gdb si 5"), "gdb: si does not take '5' here", "gdb");
    await has(() => said(at, "ls"), /ls a\.txt b\.txt c\.txt$/, "every file is as it was");
  });
};
