// A program that reads its keys one by one and a program that sleeps, as games do, under the debugger.
import { HELPER_FILE, HELPER_MAIN, lineOf } from "../programs.mjs";
import { has, holds, is } from "../say.mjs";

/** Turns raw mode on, then writes back each key until q. */
const KEYS = `        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -96]!
        mov     x29, sp
        bl      raw
        mov     w19, 0
next:   mov     x0, 0
        add     x1, x29, 24
        mov     x2, 1
        mov     x8, 63
        svc     0
        mov     x0, 1
        mov     x8, 64
        svc     0
        add     w19, w19, 1
        ldrb    w9, [x29, 24]
        cmp     w9, 113
        b.ne    next
        mov     w0, 0
        ldp     x29, x30, [sp], 96
        ret
raw:    mov     x0, 0
        mov     x1, 0x5401
        add     x2, x29, 32
        mov     x8, 29
        svc     0
        ldr     w9, [x29, 44]
        mov     w10, 10
        bic     w9, w9, w10
        str     w9, [x29, 44]
        mov     x0, 0
        mov     x1, 0x5402
        add     x2, x29, 32
        mov     x8, 29
        svc     0
        ret
`;
/** The steps to raw mode, the call that turns it on among them. */
const RAW = 17;

/** The same, after a second in which a student may go to another tab. */
const LATE = KEYS.replace("        .text\n", `        .data
nap:    .dword  1, 0
        .text
`).replace("        bl      raw\n", `        ldr     x0, =nap
        mov     x1, 0
        mov     x8, 101
        svc     0
        bl      raw
`);

/** Draws 30 numbered rows, each in its place, and then waits for a key: a menu, which no game draws twice. */
const MENU = KEYS.replace("        .text\n", `        .data
row:    .string "\\033[%d;1H%02d ${"=".repeat(70)}|"
clear:  .string "\\033[2J"
        .text
`).replace("        bl      raw\n", `        ldr     x0, =clear
        bl      printf
        mov     w20, 1
draw:   ldr     x0, =row
        mov     w1, w20
        mov     w2, w20
        bl      printf
        add     w20, w20, 1
        cmp     w20, 30
        b.le    draw
        mov     x0, 0
        bl      fflush
        bl      raw
`);

/** Prints 700 lines and ends. In raw mode, so it runs in the terminal by itself. */
const MUCH = KEYS.replace("        .text\n", `        .data
line:   .string "line %d of a program that prints much\\n"
        .text
`).replace(/next: [^]*?b\.ne    next\n/, `next:   add     w19, w19, 1
        ldr     x0, =line
        mov     w1, w19
        bl      printf
        cmp     w19, 700
        b.lt    next
`);

/** One part of an assignment: the parts differ in a register and in a number. */
const part = (name, reg, count) => `// part ${name}
define(count_r, ${reg})
        .text
        .balign 4
        .global main
main:   mov     count_r, ${count}
        add     count_r, count_r, 1
        mov     w0, 0
        ret
`;

/** Sleeps and counts, five times. */
const NAPS = `        .data
nap:    .dword  0, 20000000
        .text
        .balign 4
        .global main
main:   mov     w19, 0
again:  ldr     x0, =nap
        mov     x1, 0
        mov     x8, 101
        svc     0
        add     w19, w19, 1
        cmp     w19, 5
        b.lt    again
        mov     w0, 0
        ret
`;

export default (check) => {
  check("run at a breakpoint of a game leaves the student's view, and the terminal has its keys", { since: "2.11.0", at: ["wide", "tablet", "phone"], open: { source: KEYS } }, async ({ page, where }) => {
    const line = lineOf(KEYS, "add     w19, w19, 1");
    await where.clickMargin(page, line);
    await where.view(page, "terminal");
    await has(() => where.shellText(page), "$", "the terminal is there");
    await where.press(page, "run");
    await holds(async () => (await where.waiting(page)) && !(await where.shellText(page)).includes("$"), "it has the terminal, and waits for a key");
    for (const key of ["h", "e", "y"]) {
      if (!/^term/.test(await where.inFront(page))) await where.view(page, "terminal");
      await holds(() => page.locator(".xterm textarea:focus").count(), "the terminal has the keyboard");
      await page.keyboard.type(key);
      await holds(() => where.enabled(page, "run"), `it stops after ${key}`);
      await where.view(page, "watches");
      await where.press(page, "run");
      await holds(() => where.waiting(page), "it waits for the next key");
      await is(() => where.inFront(page), "watches", "the view in front");
    }
    await where.view(page, "registers");
    await is(() => where.register(page, "x19"), 3n, "the keys it read");
  });

  check("a tab pressed while a game starts stays in front", { since: "2.11.0", at: ["wide", "tablet", "phone"], open: "/playground?example=snake&run=terminal" }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+a`);
    await where.insert(page, LATE);
    // Safari's engine can take seconds over a press while a terminal starts.
    page.setDefaultTimeout(15_000);
    await where.press(page, "run");
    await has(() => where.inFront(page), "term", "the view that run brings");
    await where.view(page, "watches");
    await holds(() => where.waiting(page), "it waits for a key");
    // Longer than the page takes to bring another view.
    await page.waitForTimeout(500);
    await is(() => where.inFront(page), "watches", "the view in front");
    await where.view(page, "terminal");
    await holds(() => page.locator(".xterm textarea:focus").count(), "the terminal has the keyboard");
    await page.keyboard.type("hey");
    await has(() => where.shellText(page), "hey", "the keys it wrote back");
  });

  check("a game that goes on from a breakpoint before it draws brings the terminal", { since: "2.11.0", open: { source: LATE } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "late.s", mimeType: "text/plain", buffer: Buffer.from(LATE) });
    await where.clickMargin(page, lineOf(LATE, "bl      raw"));
    for (const line of ["gcc late.s -o late", "./late"]) await where.shell(page, line);
    await has(() => where.shellText(page), "did not finish", "it stands at the breakpoint");
    // Without their spaces: where the terminal's rows end is the terminal's to say.
    const squeezed = (text) => text.replace(/\s/g, "");
    await has(async () => squeezed(await where.shellText(page)), squeezed(`stopped at the editor's breakpoint on line ${lineOf(LATE, "bl      raw")}. go on with gdb c`), "the words for it");
    await where.view(page, "watches");
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits for a key");
    await has(() => where.inFront(page), "term", "the view in front");
  });

  check("what is typed in main.asm stays there while gdb stands in another file", { since: "2.11.0", open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    // One listener that stays: asked anew for each file, Firefox on Linux now and then brings no picker for the next.
    page.on("filechooser", () => {});
    for (const [name, text] of [["m.s", HELPER_MAIN], ["t.s", HELPER_FILE]]) await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(text) });
    for (const line of ["gcc -g m.s t.s -o two", "gdb b twice", "gdb c"]) await where.shell(page, line);
    await has(() => where.source(page), "twice:", "the file it stopped in");
    await where.openFile(page, "main.asm");
    await where.caretOn(page, 1);
    await page.keyboard.type(" // mine", { delay: 60 });
    const text = async () => (await where.source(page)).trimEnd();
    await is(text, HELPER_MAIN.replace(".text", ".text // mine").trimEnd(), "main.asm");
    await where.openFile(page, "twice.s");
    await is(text, HELPER_FILE.trimEnd(), "the other file");
  });

  // High enough for all of it.
  check("a menu drawn while the terminal was behind another tab is whole when the student comes back", { since: "2.11.0", context: { viewport: { width: 1440, height: 1400 } }, open: "/playground?example=snake&run=terminal" }, async ({ page, where }) => {
    // The terminal's own code comes late, so the pane opens behind the tab that was pressed meanwhile.
    let isLate = false;
    await page.route(/\/terminal[.-][^/]*\.js/, async (route) => {
      isLate = true;
      await new Promise((done) => setTimeout(done, 900));
      await route.continue();
    });
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+a`);
    await where.insert(page, MENU);
    await where.press(page, "run");
    await has(() => where.inFront(page), "term", "the view that run brings");
    await where.view(page, "watches");
    await holds(async () => isLate && where.waiting(page), "it waits for a key behind the watches");
    await where.view(page, "terminal");
    const rows = Array.from({ length: 30 }, (_, n) => `${String(n + 1).padStart(2, "0")} ${"=".repeat(70)}|`);
    await is(async () => (await where.shellText(page)).split("\n").map((row) => row.trimEnd()).slice(0, 30), rows, "its thirty rows");
    await page.keyboard.type("hey");
    await has(() => where.shellText(page), "hey", "the keys it wrote back");
  });

  check("a program of two files is marked on its line in the tab that has the file, and in no other code", { since: "2.11.0", open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    const main = lineOf(HELPER_MAIN, "main:");
    const twice = lineOf(HELPER_FILE, "twice:");
    page.on("filechooser", () => {});
    const upload = async () => {
      for (const [name, text] of [["m.s", HELPER_MAIN], ["t.s", HELPER_FILE]]) await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(text) });
      await where.shell(page, "gcc -g m.s t.s -o two");
    };
    await upload();
    await is(() => where.markedLine(page), main, "the marked line of main.asm");
    for (const line of ["gdb b twice", "gdb c"]) await where.shell(page, line);
    await has(() => where.source(page), "twice:", "the tab with the other file");
    await is(() => where.markedLine(page), twice, "the marked line there");
    // A breakpoint of the editor's own, on the line after the call.
    await where.openFile(page, "main.asm");
    await where.clickMargin(page, main + 4);
    await where.press(page, "run");
    await is(() => where.markedLine(page), main + 4, "the line it stops at");
    // Other code of as many lines.
    await where.removeFile(page, "twice.s");
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+a`);
    await where.insert(page, `${"        nop\n".repeat(20)}`);
    await where.shell(page, "gcc -g m.s t.s -o two");
    await has(() => where.shellText(page), /two\s+\$\s*$/, "it is built again");
    const steps = await where.steps(page);
    await where.press(page, "step");
    await is(() => where.steps(page), steps + 1, "its step");
    await is(() => where.markedLine(page), null, "a marked line in the other code");
  });

  check("of three parts of an assignment the one that was built is marked, and none once it is closed", { since: "2.11.0", open: { source: part("a", "w19", 30), files: [{ name: "b.asm", body: part("b", "w19", 200) }, { name: "c.asm", body: part("c", "w20", 200) }] } }, async ({ page, where }) => {
    const main = lineOf(part("a", "w19", 30), "main:");
    page.on("filechooser", () => {});
    for (const [name, text] of [["b.asm", part("b", "w19", 200)], ["c.asm", part("c", "w20", 200)]]) {
      await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(text) });
      for (const line of [`m4 ${name} > part.s`, "gcc part.s -o part"]) await where.shell(page, line);
      await has(() => where.shellText(page), /-o part\s+\$\s*$/, `part ${name} is built`);
      await where.press(page, "step");
      await has(() => where.source(page), `// part ${name[0]}\n`, "the tab in front");
      await is(() => where.markedLine(page), main + 1, "the marked line there");
      await where.openFile(page, "main.asm");
      await is(() => where.markedLine(page), null, "a marked line in part a");
    }
    await where.removeFile(page, "c.asm");
    await where.shell(page, "gcc part.s -o again");
    await has(() => where.shellText(page), /-o again\s+\$\s*$/, "part c is built again");
    const steps = await where.steps(page);
    await where.press(page, "step");
    await is(() => where.steps(page), steps + 1, "its step");
    for (const name of ["main.asm", "b.asm"]) {
      await where.openFile(page, name);
      await is(() => where.markedLine(page), null, `a marked line in ${name}, which is another part`);
    }
  });

  check("the end of a program that printed much is in view when the student comes back to a low terminal", { since: "2.11.0", context: { viewport: { width: 1440, height: 700 } }, open: "/playground?example=snake&run=terminal" }, async ({ page, where }) => {
    let isLate = false;
    await page.route(/\/terminal[.-][^/]*\.js/, async (route) => {
      isLate = true;
      await new Promise((done) => setTimeout(done, 900));
      await route.continue();
    });
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+a`);
    await where.insert(page, MUCH);
    await where.press(page, "run");
    await has(() => where.inFront(page), "term", "the view that run brings");
    await where.view(page, "watches");
    await holds(async () => isLate && (await where.steps(page)) > 4000 && (await where.enabled(page, "run")), "it has ended behind the watches");
    await where.view(page, "terminal");
    await has(() => where.shellText(page), /line 700 of a program that prints much\s+\[exit 0\]\s+\$\s*$/, "the last rows");
  });

  check("a step across raw mode, and a saved moment after it, start nothing", { since: "2.11.0", open: { source: KEYS } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= RAW; n++) {
      await where.press(page, "step");
      await is(() => where.steps(page), n, "the steps");
    }
    await where.saveState(page, "raw");
    // Longer than the terminal takes to pick a program up.
    await page.waitForTimeout(700);
    await is(() => where.steps(page), RAW, "the steps a while later");
    await where.press(page, "assemble");
    await is(() => where.steps(page), 0, "the steps after an assemble");
    await where.openState(page, "raw");
    await page.waitForTimeout(700);
    await is(async () => [await where.enabled(page, "run"), await where.steps(page)], [true, RAW], "whether it stands, and its steps");
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits for a key");
    await page.keyboard.type("hey");
    await has(() => where.shellText(page), "hey", "the keys it wrote back");
  });

  check("a breakpoint right after a sleep stops the program each time", { since: "2.11.0", open: { source: NAPS } }, async ({ page, where }) => {
    const line = lineOf(NAPS, "add     w19, w19, 1");
    await where.clickMargin(page, line);
    for (let n = 0n; n < 3n; n++) {
      await where.press(page, "run");
      await is(async () => [await where.markedLine(page), await where.register(page, "x19")], [line, n], "the line it stops at, and x19");
    }
  });

  const waits = `        .data
in:     .string "%d"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        ldr     x0, =in
        add     x1, x29, 24
        bl      scanf
        ldr     w19, [x29, 24]
        mov     w0, 0
        ldp     x29, x30, [sp], 32
        ret
`;
  check("a step back keeps a line that was just sent", { since: "2.11.0", open: { source: waits } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; !(await where.waiting(page)); n++) {
      await where.press(page, "step");
      await is(() => where.steps(page), n, "the steps");
    }
    await where.answer(page, "42");
    await holds(() => where.enabled(page, "back"), "the line is there");
    await where.press(page, "back");
    await where.press(page, "run");
    await is(() => where.register(page, "x19"), 42n, "the number it read");
  });
};
