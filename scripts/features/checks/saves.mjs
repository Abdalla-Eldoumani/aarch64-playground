// A saved moment is of the program it was saved in, whatever was assembled since.
import { lineOf } from "../programs.mjs";
import { holds, is } from "../say.mjs";

/** Doubles 3, 2 and 1 in a function of its own, prints each, and exits with 7: 8 steps to the line after the first call, 45 in all. */
const DOUBLES = `        .data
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

export default (check) => {
  for (const [how, stored] of [["", undefined], [" without a worker", { "aarch64-playground:backend": "main" }]]) {
    check(`a saved moment runs on to its program's end after a shorter program was assembled${how}`, { since: "2.11.0", open: { source: DOUBLES }, stored }, async ({ page, where }) => {
      await where.press(page, "assemble");
      await holds(() => where.enabled(page, "step"), "built");
      const line = lineOf(DOUBLES, "mov     w1, w0");
      await where.clickMargin(page, line);
      await where.press(page, "run");
      await is(() => where.markedLine(page), line, "the breakpoint");
      await is(() => where.steps(page), 8, "the steps to it");
      await where.clickMargin(page, line);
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
  }
};
