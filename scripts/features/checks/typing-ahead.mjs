// A student who types faster than the computer works: the next line is sent while the program is still on the last one.
import { lineOf } from "../programs.mjs";
import { has, holds, is, named } from "../say.mjs";

/** Asks for numbers and adds them up until the input ends, or until it has read `n`. */
const sum = (n) => `        .data
ask:    .string "numbers?\\n"
in:     .string "%d"
say:    .string "the sum is %d\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -48]!
        mov     x29, sp
        stp     x19, x20, [x29, 16]
        mov     w19, 0
        mov     w20, 0
        ldr     x0, =ask
        bl      printf
next:   cmp     w20, ${n}
        b.ge    done
        ldr     x0, =in
        add     x1, x29, 40
        bl      scanf
        cmp     w0, 1
        b.ne    done
        ldr     w9, [x29, 40]
        add     w19, w19, w9
        add     w20, w20, 1
        b       next
done:   ldr     x0, =say
        mov     w1, w19
        bl      printf
        mov     w0, 0
        ldp     x19, x20, [x29, 16]
        ldp     x29, x30, [sp], 48
        ret
`;

/** Reads one number, then counts for ever. */
const THEN_COUNTS = sum(1).replace("        bl      printf\n        mov     w0, 0\n", "ever:   add     w21, w21, 1\n        b       ever\n        mov     w0, 0\n");

const RAW = `        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -96]!
        mov     x29, sp
        mov     x0, 0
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
`;

/** Turns raw mode on, then writes back each key until q. */
const KEYS = `${RAW}        mov     w19, 0
next:   mov     x0, 0
        add     x1, x29, 24
        mov     x2, 1
        mov     x8, 63
        svc     0
        mov     x0, 1
        add     x1, x29, 24
        mov     x2, 1
        mov     x8, 64
        svc     0
        ldrb    w9, [x29, 24]
        cmp     w9, 113
        b.ne    next
        mov     w0, 0
        ldp     x29, x30, [sp], 96
        ret
`;

/** The same in a call, and it waits for no key, as a game: it looks for one, and sleeps for a moment. */
const PLAYS = `${RAW}        bl      play
        mov     w0, 0
        ldp     x29, x30, [sp], 96
        ret
play:   mov     x0, 0
        mov     x1, 4
        mov     x2, 0x800
        mov     x8, 25
        svc     0
turn:   ldr     x0, =nap
        mov     x1, 0
        mov     x8, 101
        svc     0
        mov     x0, 0
        add     x1, x29, 24
        mov     x2, 1
        mov     x8, 63
        svc     0
        cmp     x0, 1
        b.ne    turn
        mov     x0, 1
        mov     x8, 64
        svc     0
        ldrb    w9, [x29, 24]
        cmp     w9, 113
        b.ne    turn
        ret
        .data
        .balign 8
nap:    .dword  0, 20000000
`;

/** A slow computer: from here on the emulator hears of everything a while after it happened. */
const hearsLate = (page) =>
  page.evaluate(() => {
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = function (...message) {
      setTimeout(() => postMessage.apply(this, message), 400);
    };
  });

export default (check) => {
  check("a line sent while the program is still on the last one is read too", { since: "2.11.0", at: ["wide", "phone"], open: { source: sum(3) } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits");
    await hearsLate(page);
    for (const n of ["20", "30", "50"]) await where.answer(page, n);
    await has(() => where.output(page), "the sum is 100\n", "all three lines read");
  });

  check("ending the input right after a line ends the program", { since: "2.11.0", at: ["wide", "phone"], open: { source: sum(99) } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits");
    await hearsLate(page);
    await where.answer(page, "42");
    // A phone has a button for it, which goes with the wait.
    const button = page.getByRole("button", named("end input"));
    if (await button.isVisible()) await button.tap();
    else await where.endInput(page);
    await has(() => where.output(page), "the sum is 42\n", "the end of the input");
  });

  check("the terminal keeps a program whose next line comes at once", { since: "2.11.0", open: { source: sum(12) } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await has(() => where.shellText(page), "numbers?", "it asks");
    for (let n = 1; n <= 12; n++) {
      await page.keyboard.type(`${n}`);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(15);
    }
    await has(() => where.shellText(page), "the sum is 78", "all twelve lines read");
  });

  check("the terminal keeps a program answered line by line without a worker", { since: "2.11.0", open: { source: sum(12) }, stored: { "aarch64-playground:backend": "main" } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await has(() => where.shellText(page), "numbers?", "it asks");
    for (let n = 1; n <= 12; n++) {
      await page.keyboard.type(`${n}`);
      await page.keyboard.press("Enter");
      await page.waitForTimeout(120);
    }
    await has(() => where.shellText(page), "the sum is 78", "all twelve lines read");
  });

  check("pause right after a line holds in the terminal", { since: "2.11.0", open: { source: THEN_COUNTS } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await has(() => where.shellText(page), "numbers?", "it asks");
    await hearsLate(page);
    await page.keyboard.type("7");
    await page.keyboard.press("Enter");
    await holds(() => where.enabled(page, "pause"), "the line sets it going");
    await where.press(page, "pause");
    await holds(async () => !(await where.enabled(page, "pause")), "it is paused");
    // Long enough for every message to come, late ones too.
    await page.waitForTimeout(2000);
    const at = await where.steps(page);
    await page.waitForTimeout(1000);
    await is(async () => [await where.enabled(page, "pause"), await where.steps(page)], [false, at], "whether it runs, and its steps");
  });

  check("a breakpoint right after raw mode holds, and run gives the program its keys", { since: "2.11.0", open: { source: KEYS } }, async ({ page, where }) => {
    const line = lineOf(KEYS, "mov     w19, 0");
    await where.clickMargin(page, line);
    await where.press(page, "run");
    await is(() => where.markedLine(page), line, "the line it stops at");
    await page.waitForTimeout(500);
    await is(() => where.markedLine(page), line, "the line it still stands at");
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits for a key");
    await page.keyboard.type("hey");
    await has(() => where.shellText(page), "hey", "the keys it wrote back");
  });

  for (const [how, stored] of [["", undefined], [" without a worker", { "aarch64-playground:backend": "main" }]]) {
    check(`a game that goes on by step over has the terminal and its keys${how}`, { since: "2.11.0", at: ["wide", "phone"], open: { source: PLAYS }, stored }, async ({ page, where }) => {
      const line = lineOf(PLAYS, "bl      play");
      await where.clickMargin(page, line);
      await is(() => where.breakpoints(page), [line], "the breakpoint");
      await where.press(page, "run");
      // Raw mode brought the terminal forward, and the program stands behind its prompt.
      await has(() => where.shellText(page), "$", "the terminal, with its prompt");
      await holds(() => where.enabled(page, "step"), "it stops at the breakpoint");
      await where.press(page, "step over");
      await holds(() => where.enabled(page, "pause"), "it plays");
      await holds(() => page.locator(".xterm textarea:focus").count(), "the terminal has the keyboard");
      await page.keyboard.type("hey");
      await is(async () => (await where.shellText(page)).trim(), "hey", "the terminal");
      await page.keyboard.type("q");
      await has(() => where.said(page), `reached line ${line + 1}`, "where the step over ends");
    });
  }
};
