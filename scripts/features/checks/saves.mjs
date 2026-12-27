// A saved moment is of the program it was saved in, whatever was assembled since.
import { HELPER_FILE, HELPER_MAIN, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

/** Doubles 3, 2 and 1 in a function of its own, prints each, and exits with 7: 8 steps to the line after the first call, 45 in all. */
const DOUBLES = `// doubles
        .data
fmt:    .string "%d "
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [sp, 16]
        mov     w19, 3
next:   mov     w0, w19
        bl      twice
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        sub     w19, w19, 1
        cbnz    w19, next
        mov     w0, 7
        ldr     x19, [sp, 16]
        ldp     x29, x30, [sp], 32
        ret

twice:  add     w0, w0, w0
        ret
`;

const AFTER = lineOf(DOUBLES, "mov     w1, w0");
/** The same before m4, as the course's files are. */
const MACROS = `// before m4\ndefine(count_r, w19)\n${DOUBLES.replaceAll("w19", "count_r")}`;

/** Ends where the loop of DOUBLES has its call. */
const SHORT = `        .text
        .balign 4
        .global main
main:   mov     w19, 5
        mov     w20, 4
        add     w19, w19, w20
        mov     w0, w19
        ret
`;

/** Asks for a number, and prints more at once than DOUBLES does in all. */
const ASKS = `        .data
ask:    .string "how many of them do you want? "
in:     .string "%d"
        .bss
        .balign 4
n:      .skip   4
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =ask
        bl      printf
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        ldp     x29, x30, [sp], 16
        ret
`;

/** All that says which program the page is about, and where that program stands. */
const moment = async (page, where) => ({
  line: await where.markedLine(page),
  dots: await where.breakpoints(page),
  steps: await where.steps(page),
  code: await where.markedCode(page).catch(() => null),
  next: await (await where.view(page, "next instruction")).innerText(),
  frames: (await where.frames(page)).map((frame) => [frame.name, frame.from]),
  printed: await where.output(page),
  args: await where.args(page),
  source: await where.source(page),
});
/** What is not on the page as it was then. */
const changed = async (page, where, then) => {
  const now = await moment(page, where);
  return Object.entries(now).filter(([part, value]) => JSON.stringify(value) !== JSON.stringify(then[part]));
};
/** Until two looks in a row are the same. */
const settled = async (page, where) => {
  let last;
  return until(() => moment(page, where), (now) => {
    const same = JSON.stringify(now) === JSON.stringify(last);
    last = now;
    return same;
  }, "a page at rest", "the same twice");
};
const replace = async (page, where, text) => {
  await where.caretOn(page, 1);
  await page.keyboard.press(`${await where.cmd(page)}+a`);
  await where.insert(page, text);
};
/** A click beside a line's number, once it is there: the editor draws its numbers anew when a mark moves. */
const margin = async (page, line) => {
  const number = page.locator(".monaco-editor .line-numbers", { hasText: new RegExp(`^${line}$`) }).first();
  const box = await until(() => number.boundingBox(), (place) => place !== null, `the number of line ${line}`, "in its place");
  await page.mouse.click(box.x - 8, box.y + box.height / 2);
};
const build = async (page, where) => {
  await where.press(page, "assemble");
  await holds(() => where.enabled(page, "step"), "built");
};

export default (check) => {
  for (const [how, stored] of [["", undefined], [" without a worker", { "aarch64-playground:backend": "main" }]]) {
    check(`a saved moment runs on to its program's end after a shorter program was assembled${how}`, { since: "2.11.0", open: { source: DOUBLES }, stored }, async ({ page, where }) => {
      await where.press(page, "assemble");
      await holds(() => where.enabled(page, "step"), "built");
      await margin(page, AFTER);
      await where.press(page, "run");
      await is(() => where.markedLine(page), AFTER, "the breakpoint");
      await is(() => where.steps(page), 8, "the steps to it");
      await margin(page, AFTER);
      await where.saveState(page, "first double");
      await where.press(page, "run");
      await is(() => where.output(page), "6 4 2 ", "what the program prints");

      await where.caretOn(page, 1);
      await page.keyboard.press(`${await where.cmd(page)}+a`);
      await where.insert(page, SHORT);
      await where.press(page, "assemble");
      await holds(() => where.enabled(page, "step"), "the other program, built");
      await where.press(page, "run");
      await is(() => where.register(page, "x0"), 9n, "what the other program returns");

      await where.openState(page, "first double");
      await is(() => where.steps(page), 8, "the steps of the saved moment");
      await where.press(page, "run");
      await is(() => where.steps(page), 45, "the steps to the end");
      await is(() => where.output(page), "6 4 2 ", "what the saved program prints");
      await is(() => where.register(page, "x0"), 7n, "what it returns");
      await is(() => where.problem(page), "", "a problem");
    });

    // A window high enough for the whole of each program.
    check(`saves of three programs in turn each bring their own page back${how}`, { since: "2.11.0", open: { source: DOUBLES, args: '"two words" 3' }, stored, context: { viewport: { width: 1440, height: 1400 } } }, async ({ page, where }) => {
      const saves = {};
      const save = async (name) => {
        await where.saveState(page, name);
        saves[name] = await settled(page, where);
      };
      await build(page, where);
      await margin(page, AFTER);
      await where.press(page, "run");
      await is(() => where.markedLine(page), AFTER, "the breakpoint");
      await save("first");
      // The same program two lines longer, with its breakpoint in another place.
      await margin(page, AFTER);
      const longer = DOUBLES.replace("        str     x19", "        mov     w20, 1\n        mov     w21, 2\n        str     x19");
      await replace(page, where, longer);
      await where.setArgs(page, "");
      await build(page, where);
      await margin(page, lineOf(longer, "sub     w19"));
      await where.press(page, "run");
      await is(() => where.output(page), "6 ", "what the longer one printed");
      await save("longer");
      await replace(page, where, ASKS);
      await build(page, where);
      await where.press(page, "run");
      await holds(() => where.waiting(page), "it waits for a number");
      await save("asked");

      for (const name of ["first", "asked", "longer", "first", "longer", "asked"]) {
        await where.openState(page, name);
        await is(() => changed(page, where, saves[name]), [], `what is another way on the page than at "${name}"`);
        await is(() => where.problem(page), "", "a problem");
      }
      await holds(() => where.waiting(page), "it waits for its number again");
    });
  }

  check("the code a save took the place of comes back with an undo and from the recent list", { since: "2.11.0", open: { source: `// my two files\n${HELPER_MAIN}`, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await build(page, where);
    await where.openFile(page, "twice.s");
    await where.saveState(page, "both files");
    await where.removeFile(page, "twice.s");
    await replace(page, where, `// the short one\n${SHORT}`);
    await build(page, where);
    await where.caretOn(page, 1);
    await page.keyboard.type(" and MINE");
    let asked = null;
    page.on("dialog", (dialog) => ((asked = dialog.message()), dialog.accept()));
    await where.openState(page, "both files");
    await is(() => where.files(page), ["main.asm", "twice.s"], "both files");
    await is(async () => (await where.source(page)).trimEnd(), HELPER_FILE.trimEnd(), "the tab the save was made on");
    await has(async () => (await where.recents(page)).join(), "the short one", "the recent list");
    await where.openFile(page, "main.asm");
    await has(() => where.source(page), "// my two files", "main.asm");
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+z`);
    await has(() => where.source(page), "// the short one and MINE", "the code after an undo, with the last thing typed");
    await is(async () => asked, null, "a question");
  });

  check("going back to a save of the program on screen leaves the editor alone", { since: "2.11.0", open: { source: DOUBLES } }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    await page.keyboard.press("Home");
    await page.keyboard.type("// mine");
    await page.keyboard.press("Enter");
    await build(page, where);
    await margin(page, AFTER + 1);
    await where.press(page, "run");
    await is(() => where.markedLine(page), AFTER + 1, "the breakpoint");
    await where.saveState(page, "first double");
    await where.press(page, "run");
    await is(() => where.output(page), "6 ", "what it printed later");
    await where.caretOn(page, AFTER + 3);
    const listed = await where.recents(page);
    const caret = () => page.evaluate(() => {
      const { left, top } = document.querySelector(".monaco-editor .cursor").getBoundingClientRect();
      return [left, top, document.querySelector(".monaco-editor .lines-content").style.top];
    });
    const at = await caret();
    await where.openState(page, "first double");
    await is(() => where.output(page), "", "what it had printed");
    await is(() => where.markedLine(page), AFTER + 1, "the marked line");
    await is(caret, at, "the caret");
    await is(() => where.recents(page), listed, "the recent list");
    // One undo takes back the last thing typed, the Enter, and not the save.
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+z`);
    await has(() => where.source(page), "// mine// doubles", "the code after an undo");
  });

  check("with the browser's storage full, a save asks before it takes the only copy's place", { since: "2.11.0", open: { source: DOUBLES } }, async ({ page, where }) => {
    await build(page, where);
    await where.saveState(page, "start");
    const long = `// the long one\n${"// a comment to fill the page\n".repeat(300)}`;
    await replace(page, where, `${long}${SHORT}`);
    await page.evaluate(() => {
      for (let size = 1 << 21; size > 0; ) {
        try {
          localStorage.setItem(`full ${localStorage.length}`, "x".repeat(size));
        } catch {
          size >>= 1;
        }
      }
    });
    const asked = [];
    let agree = false;
    page.on("dialog", (dialog) => (asked.push(dialog.message()), agree ? dialog.accept() : dialog.dismiss()));
    await where.openState(page, "start");
    await has(async () => asked.join(), /^Load start\? .*storage for this site is full/, "the question");
    await has(() => where.source(page), "// a comment to fill the page", "the code after a no");
    agree = true;
    await where.openState(page, "start");
    await has(() => where.source(page), 'fmt:    .string "%d "', "the code after a yes");
    if (await page.getByText("the code that was here is under").count()) throw new Error("it speaks of a copy that there was no room for");
  });

  check("load pressed twice in a row ends in the same page as once", { since: "2.11.0", open: { source: DOUBLES } }, async ({ page, where }) => {
    await build(page, where);
    await margin(page, AFTER);
    await where.press(page, "run");
    await is(() => where.markedLine(page), AFTER, "the breakpoint");
    await where.saveState(page, "first double");
    await replace(page, where, SHORT);
    await build(page, where);
    await (await where.view(page, "saves")).getByRole("button", { name: "load", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(15);
    await page.keyboard.press("Enter");
    await is(() => where.markedLine(page), AFTER, "the marked line");
    await is(() => where.breakpoints(page), [AFTER], "its breakpoint");
    await where.press(page, "run");
    await is(() => where.output(page), "6 ", "the output at the next stop");
  });

  check("a save of what m4 and gcc made in the terminal brings back the code in the editor, and the program beside it", { since: "2.11.0", open: { source: MACROS } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "lab.asm", mimeType: "text/plain", buffer: Buffer.from(MACROS) });
    for (const line of ["m4 lab.asm > lab.s", "gcc lab.s -o lab", "gdb b twice", "gdb c"]) await where.shell(page, line);
    await is(() => where.steps(page), 6, "the steps to twice");
    await where.saveState(page, "in twice");
    const listed = await where.recents(page);
    await where.openState(page, "in twice");
    await is(() => where.steps(page), 6, "the steps after a load over the same code");
    await is(() => where.recents(page), listed, "the recent list after it");
    await where.loadExample(page, "find max");
    await build(page, where);
    await where.openState(page, "in twice");
    await has(() => where.source(page), "sub     count_r, count_r, 1", "the code with its macros");
    await is(() => where.files(page), ["main.asm"], "the files");
    await is(() => where.steps(page), 6, "the steps");
    await where.shell(page, "gdb p $x0");
    await has(() => where.shellText(page), /= 0x0+3\b/, "the value that twice was given");
    await where.press(page, "run");
    await is(() => where.output(page), "6 4 2 ", "what the program prints to its end");
  });

  check("going back to a save works under a finger too", { since: "2.11.0", at: ["phone", "sideways", "tablet"], open: { source: DOUBLES } }, async ({ page, where }) => {
    await build(page, where);
    for (let n = 1; n <= 8; n++) {
      await where.press(page, "step");
      await is(() => where.steps(page), n, "the steps");
    }
    await where.saveState(page, "first double");
    // Upright, a phone shows the code or the saves.
    const code = async () => (await page.locator("#phone-tab-code").count()) && page.locator("#phone-tab-code").click();
    await where.loadExample(page, "find max");
    await code();
    await until(() => where.source(page), (text) => text && !text.includes("// doubles"), "the code", "the example's");
    await build(page, where);
    await where.openState(page, "first double");
    await code();
    await is(() => where.source(page), DOUBLES, "the saved program's code");
    await is(() => where.steps(page), 8, "its steps");
    await is(() => where.markedLine(page), AFTER, "the marked line");
    await where.press(page, "run");
    await is(() => where.output(page), "6 4 2 ", "what it prints to its end");
    // Upright, a phone has the args in its menu, which looks for them only when it opens.
    const inMenu = await where.isPhone(page);
    if (inMenu) await where.openMenu(page);
    await page.getByRole("textbox", { name: /^args/ }).fill("two");
    await page.waitForTimeout(400);
    if (inMenu) await page.keyboard.press("Escape");
    await where.openState(page, "first double");
    // The first look opens the menu, and what it finds then shows at the second.
    await where.args(page);
    await is(() => where.args(page), "", "the args of the save");
  });
};
