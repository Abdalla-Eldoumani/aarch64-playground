// A student who types faster than the computer works: the next line is sent while the program is still on the last one.
import { has, holds, named } from "../say.mjs";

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
};
