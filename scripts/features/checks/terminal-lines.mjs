// A command line wider than the terminal, which on a phone is every gcc line of several files, and what the commands
// do with every name on their line.
import { ADD2, ASK, FOREVER, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0", open: { source: ADD2 } };
const PLACES = ["wide", "tablet", "phone"];
/** Counts in w19, twenty to the second, for ever. */
const PACED = `        .data
        .balign 8
nap:    .dword  0, 50000000
        .text
        .balign 4
        .global main
main:   mov     w19, 0
top:    add     w19, w19, 1
        ldr     x0, =nap
        mov     x1, 0
        mov     x8, 101
        svc     0
        b       top
`;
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
  /** Types a line on an empty screen and waits for its prompt: what it printed, without its spaces. */
  const said = async (at, line) => {
    await clear(at);
    await at.where.shell(at.page, line);
    await until(() => screen(at), (t) => t.length > 1 && t.endsWith("$"), line, "done");
    return (await screen(at)).slice(0, -1);
  };
  /** The words are in what a line printed, or are the end of it, wherever the terminal's rows end. */
  const prints = (at, line, words, what) => has(() => said(at, line), squeezed(words), what);
  const ends = (at, line, words, what) => until(() => said(at, line), (t) => t.endsWith(squeezed(words)), what, words);
  const files = async ({ page, where }, names) => {
    // One listener that stays: asked anew for each file, Firefox on Linux now and then brings no picker for the next.
    page.on("filechooser", () => {});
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
    await ends(at, "ls", "ls a_file_with_a_long_name.txt", "the dropped line is not run");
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
    await ends(at, "rm a.txt nope.txt b.txt c.txt", "c.txt rm: nope.txt: no such file in vfs", "rm");
    await prints(at, "rm *.o && cat keep.txt", "one command goes on a line here, without `&&`", "a second command behind it");
    await ends(at, "ls", "ls keep.txt one.o two.o", "what is left");
    await ends(at, "rm *.o", "rm *.o", "a pattern");
    await ends(at, "ls", "ls keep.txt", "what is left then");
  });

  check("cat and ls take several names, and cp, mv and the others say what they do not take", NEW, async (at) => {
    await files(at, ["a.txt", "b.txt", "c.txt"]);
    await ends(at, "cat a.txt nope.txt c.txt", "a.txt cat: nope.txt: no such file in vfs c.txt", "cat");
    await ends(at, "ls a.txt c.txt", "ls a.txt c.txt a.txt c.txt", "ls");
    for (const line of ["cp a.txt b.txt c.txt", "mv a.txt b.txt c.txt", "m4 a.txt b.txt"]) await prints(at, line, "one file at a time here", line);
    await prints(at, "cat a.txt > d.txt", "d.txt is not written", "a > behind cat");
    await prints(at, "rm -r a.txt", "there is no option -r here", "an option it does not have");
    await prints(at, "gdb p $x0 $x1", "gdb: p $x0 does not take '$x1' here", "gdb");
    await ends(at, "ls", "ls a.txt b.txt c.txt", "every file is as it was");
  });

  const built = async ({ page, where }) => {
    await where.press(page, "assemble");
    await holds(() => where.enabled(page, "step"), "built");
  };

  check("gdb si and ni step as many instructions as they are told, and back takes them back one by one", { ...NEW, at: ["wide", "phone"] }, async (at) => {
    const { page, where } = at;
    await built(at);
    // main's first three and its bl, then add2's first.
    const second = lineOf(ADD2, "add2:") + 1;
    await ends(at, "gdb si 5", `si 5 reached line ${second}`, "si 5");
    for (let steps = 5; steps > 0; steps--) {
      await is(() => where.steps(page), steps, "the steps");
      await where.press(page, "back");
    }
    await is(() => where.steps(page), 0, "the steps");
    // The same four and the line after the call, with add2's seven inside it.
    await ends(at, "gdb ni 5", `ni 5 reached line ${lineOf(ADD2, "bl      add2") + 2}`, "ni 5");
    await is(() => where.steps(page), 12, "the steps with the call's");
    await ends(at, "gdb si 0", `si 0 at line ${lineOf(ADD2, "bl      add2") + 2}`, "none");
    await prints(at, "gdb si -1", "at line", "fewer than none");
    await prints(at, "gdb si many", "gdb: si takes a number of instructions, such as si 3, not 'many'", "no number");
    await is(() => where.steps(page), 12, "the steps after those");
    await built(at);
    await prints(at, "gdb b add2", "breakpoint 1", "a breakpoint");
    await prints(at, "gdb si 100", `stopped at the breakpoint on line ${second - 1}`, "a count that meets it");
    await said(at, "gdb delete");
    await prints(at, "gdb si 100000", "the program exited with code 0", "a count past the end");
  });

  check("a count of steps stops at a question and goes on with the answer", { ...NEW, open: { source: ASK } }, async (at) => {
    const { page, where } = at;
    await built(at);
    await prints(at, "gdb si 1000", "waiting for input", "the count");
    await where.view(page, "console");
    await where.answer(page, "30");
    await has(() => where.output(page), "next year 31", "the answer used");
    await has(() => where.said(page), "the program exited with code 0", "the end");
  });

  check("a count of steps no program ends pauses as a run does", { ...NEW, open: { source: FOREVER } }, async (at) => {
    const { page, where } = at;
    await built(at);
    await prints(at, "gdb si 999999999999", "paused after 1,000,000 steps", "the count");
    await is(() => where.steps(page), 1_000_000, "the steps");
    await prints(at, "gdb si 3", "reached line", "a small one after it");
    await is(() => where.steps(page), 1_000_003, "the steps then");
  });

  check("Ctrl+C ends a long count of steps, and gdb c", { ...NEW, open: { source: PACED } }, async (at) => {
    const { page, where } = at;
    await built(at);
    for (const line of ["gdb si 100000", "gdb n 100000", "gdb c"]) {
      await clear(at);
      const before = await where.steps(page);
      await where.shell(page, line);
      await holds(() => where.enabled(page, "pause"), `${line} at work`);
      await page.waitForTimeout(300);
      await page.keyboard.press("Control+c");
      await until(() => screen(at), (t) => /\^C.*\$$/.test(t), line, "ended");
      const steps = await until(() => where.steps(page), (n) => n > before, "the steps", "more than before");
      await page.waitForTimeout(300);
      await is(() => where.steps(page), steps, "the steps, once it stands");
    }
  });
};
