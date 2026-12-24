// The directives, comments and calls the course server takes beside the ones the lessons use. The output is what the
// same program prints built with gcc and run under qemu.
import { has, holds } from "../say.mjs";

const NEW = { since: "2.11.0" };
const DIRECTIVES = `# A line that starts with a # is a comment.
        .extern printf
        .comm   total, 8, 8
        .lcomm  seen, 4
        .section ".rodata"
fmt:    .string "sum %d, big %d, seen %c, then %d\\n"
        .data
ones:   .fill   10, 4, 1                // ten 4-byte ones
big:    .long   70000
        .int    -5
made:   .ascii  "svc 1 writes\\n"
        .text
        .balign 4
        .global main, add_up
main:   # keeps the link register
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        bl      add_up
        ldr     x0, =stdin
        ldr     x0, [x0]
        bl      fgetc                   // one character
        ldr     x9, =seen
        str     w0, [x9]
rest:   ldr     x0, =stdin
        ldr     x0, [x0]
        bl      fgetc                   // -1 at the end of the input
        cmp     w0, -1
        b.ne    rest
        mov     w4, w0
        ldr     x9, =seen
        ldr     w3, [x9]
        ldr     x9, =big
        ldp     w2, w10, [x9]
        add     w2, w2, w10
        ldr     x9, =total
        ldr     x1, [x9]
        ldr     x0, =fmt
        bl      printf
        mov     x0, 0
        bl      fflush
        mov     x8, 64                  // write
        mov     x0, 1
        ldr     x1, =made
        mov     x2, 13
        svc     1
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret

add_up: ldr     x9, =ones
        mov     x10, 10
        mov     x11, 0
next:   ldr     w12, [x9], 4
        add     x11, x11, x12
        subs    x10, x10, 1
        b.ne    next
        ldr     x9, =total
        str     x11, [x9]
        ret
        .end
Nothing below .end is read, so "these words are no error.
`;
const ALWAYS = "        .text\n        .balign 4\n        .global main\nmain:   bal     main\n";
// The first file ends off a multiple of 4, in .data and with an .end, and none of that reaches the second one.
const TWO_FILES = `        .section .rodata
fmt:    .string "%d\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        bl      last
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
        .data
name:   .string "abcd"
        .end
notes below it
`;
const RECORDS = `        .global last
last:   ldr     x9, =copies
        mov     w10, 77
        str     w10, [x9, rec_size + 4]
        ldr     w0, [x9, rec_size + 4]
        adrp    x9, after
        ldr     x10, [x9, :lo12:after]
        add     x0, x10, w0, uxtw
        ret
        .data
rec:    .hword  1
        .balign 4
        .word   2
rec_size = . - rec
        .balign 8
copies: .skip   2 * rec_size
after:  .dword  1000
`;
// The helper has no .text line, and the file before it ends in .data.
const CALLER = `        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, 5
        bl      twice
        ldp     x29, x30, [sp], 16
        ret
        .data
count:  .word   1
`;
const HELPER = `        .global twice
a_s = 16
twice:  stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     w0, [x29, a_s]
        ldr     w9, [x29, a_s]
        add     w0, w9, w9
        ldp     x29, x30, [sp], 32
        ret
`;

export default (check) => {
  check("a program with the server's other directives and calls prints what it prints there", { ...NEW, at: ["wide", "phone"], open: { source: DIRECTIVES } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.waiting(page), "waiting for the character");
    await where.answer(page, "A");
    await holds(() => where.waiting(page), "waiting for the rest");
    await where.endInput(page);
    await has(() => where.output(page), "sum 10, big 69995, seen A, then -1", "the output");
    await has(() => where.output(page), "svc 1 writes", "what the system call wrote");
  });

  check("a program's second file starts as a file does on the server", { ...NEW, open: { source: TWO_FILES, files: [{ name: "records.s", body: RECORDS }] } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "1077", "the output");
  });

  check("a function in a second file has its name and its local in the stack, with no .text line there", { ...NEW, open: { source: CALLER, files: [{ name: "twice.s", body: HELPER }] } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let i = 0; i < 7; i++) await where.press(page, "step");
    await has(async () => (await where.frames(page)).map((frame) => `${frame.name}: ${frame.slots.map((slot) => slot.words).join(", ")}`).join("; "), /twice: .*a_s = 5/, "the frame of the second file's function");
  });

  check("a # note after a directive says to write it with //", { ...NEW, open: { source: `${CALLER}five:   .word   5 # it's five\n` } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "write the note with `//`", "what to write");
  });

  check("bal is refused, as the server refuses it", { ...NEW, open: { source: ALWAYS } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "unknown mnemonic `bal'", "the server's words");
  });
};
