// A program that reads its keys one by one and a program that sleeps, as games do, under the debugger.
import { lineOf } from "../programs.mjs";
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
      await where.view(page, "stack");
      await where.press(page, "run");
      await holds(() => where.waiting(page), "it waits for the next key");
      await is(() => where.inFront(page), "stack", "the view in front");
    }
    await where.view(page, "registers");
    await is(() => where.register(page, "x19"), 3n, "the keys it read");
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
