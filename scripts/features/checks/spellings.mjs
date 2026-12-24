// The other ways the course server's assembler lets a student write an instruction. The output is what the same
// program prints built with gcc and run under qemu.
import { has, holds } from "../say.mjs";

const NEW = { since: "2.11.0" };
const SPELLINGS = `SIZE = 8
        .data
fmt:    .string "bic %d, bfc %d, shift %d, half %.2f, sum %d\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w9, 0xff
        bic     w1, w9, 0xf                     // a number after bic
        bfc     w9, 4, 4                        // clears bits 4 to 7
        mov     w2, w9
        mov     w9, 5
        mov     w3, w9, lsl SIZE - 5            // mov with a shift, its amount a sum
        fmov    d0, .5
        fcvt    h1, d0                          // to 16 bits and back
        fcvt    d0, h1
        mov     w4, 1 << 3 + 4                  // the shift binds first
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
const REFUSED = "        .text\n        .balign 4\n        .global main\nmain:   mov     w9, 0xff\n        bic     w1, w9, 5\n        ret\n";
const NAMES = ["bfc", "bics", "ngc", "ngcs", "lslv", "lsrv", "asrv", "rorv", "ldurb", "sturb", "ldurh", "sturh", "ldursb", "ldursh", "ldursw"];

export default (check) => {
  check("a program with the server's other spellings prints what it prints there", { ...NEW, at: ["wide", "phone"], open: { source: SPELLINGS } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "bic 240, bfc 15, shift 40, half 0.50, sum 12", "the output");
  });

  check("a number no logical instruction holds is refused in the server's words, with what to write", { ...NEW, open: { source: REFUSED } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "immediate out of range at operand 3 -- `bic w1,w9,5'", "the server's words");
    await has(() => where.problem(page), "ldr w10, =5", "what to write");
  });

  check("the reference has a page for each of the server's other names", NEW, async ({ page, site, where }) => {
    await page.goto(`${site}/reference?show=all`);
    await holds(async () => { const all = await where.instructions(page); return NAMES.every((name) => all.includes(name)); }, "all of them listed");
    for (const name of ["bfc", "ldurb"]) {
      await page.goto(`${site}/practice`);
      await page.goto(`${site}/reference#${name}`);
      await has(() => where.instructionText(page), new RegExp(`\\b${name}\\b`, "i"), name);
    }
  });
};
