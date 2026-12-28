// The small programs the checks run. Each one's result is known by hand, not read from the site.

/** A call with one local, a printf, a double, a vector. main's first line is 29. */
export const ADD2 = `define(fp, x29)
define(lr, x30)
define(sum_r, w19)

        .data
fmt:    .string "add2(%d) = %d\\n"
nums:   .word 3, 5, 8, 13

        .text
a_s = 16
alloc = -(16 + 16) & -16

        .balign 4
add2:   stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        str     w0, [fp, a_s]
        ldr     w9, [fp, a_s]
        add     w0, w9, 2
        ldp     fp, lr, [sp], -alloc
        ret

        .balign 4
        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     w0, 5
        bl      add2
        mov     sum_r, w0
        cmp     sum_r, 7
        fmov    d0, 2.5
        fadd    d1, d0, d0
        ldr     x9, =nums
        ld1     {v2.4s}, [x9]
        ldr     x0, =fmt
        mov     w1, 5
        mov     w2, sum_r
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

/** The number of the line that holds some text, counted from 1. */
export function lineOf(source, text) {
  const at = source.split("\n").findIndex((line) => line.includes(text));
  if (at < 0) throw new Error(`no line holds ${text}`);
  return at + 1;
}

export const LOOP = `        .text
        .balign 4
        .global main
main:   mov     w19, 0
top:    add     w19, w19, 1
        cmp     w19, 5
        b.lt    top
        mov     w0, w19
        ret
`;

export const FOREVER = `        .text
        .balign 4
        .global main
main:   mov     w19, 0
top:    add     w19, w19, 1
        b       top
`;

export const ASK = `        .data
ask:    .string "age? "
in:     .string "%d"
say:    .string "next year %d\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        ldr     x0, =ask
        bl      printf
        ldr     x0, =in
        add     x1, x29, 16
        bl      scanf
        ldr     w1, [x29, 16]
        add     w1, w1, 1
        ldr     x0, =say
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 32
        ret
`;

export const COUNT_INPUT = `        .data
say:    .string "%d characters\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [x29, 16]
        mov     w19, 0
next:   bl      getchar
        cmn     w0, 1
        b.eq    done
        add     w19, w19, 1
        b       next
done:   ldr     x0, =say
        mov     w1, w19
        bl      printf
        mov     w0, 0
        ldr     x19, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;

export const ARGS = `        .data
one:    .string "%d %s\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        ldr     x2, [x1, 8]
        mov     w1, w0
        ldr     x0, =one
        bl      printf
        mov     w0, 3
        ldp     x29, x30, [sp], 16
        ret
`;

export const NULL_LOAD = `        .text
        .balign 4
        .global main
main:   mov     x9, 0
        ldr     x0, [x9]
        ret
`;

export const TYPO = ADD2.replace("bl      printf", "bl      prinf");

/** One frame of three ints, the last of them pushed onto the saved lr. */
export const OVERLAP = `define(fp, x29)
define(lr, x30)
        .text
a_s = 16
b_s = 18
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -32]!
        mov     fp, sp
        mov     w9, 1
        str     w9, [fp, a_s]
        str     w9, [fp, b_s]
        mov     w0, 0
        ldp     fp, lr, [sp], 32
        ret
`;

/** helper never saves lr, so its own call loses the way back. */
export const LOST_LR = `        .text
        .balign 4
leaf:   ret
        .balign 4
helper: bl      leaf
        ret
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        bl      helper
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

/** Reads w9 after a printf, which any library call may change. */
export const LEFTOVER = `        .data
hi:     .string "hi\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w9, 7
        ldr     x0, =hi
        bl      printf
        add     w10, w9, 1
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

/** Keeps an address in x9 across a call, then loads through it. */
export const WIPED_ADDRESS = `        .data
nums:   .dword  5, 6, 7
hi:     .string "hi\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        ldr     x9, =nums
        ldr     x0, =hi
        bl      printf
        ldr     x1, [x9]
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

/** spoil changes its caller's w19 and never puts it back. */
export const SPOILS_X19 = `        .text
        .balign 4
spoil:  mov     w19, 99
        ret
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [x29, 16]
        mov     w19, 1
        bl      spoil
        mov     w0, w19
        ldr     x19, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;

/** fact(4) by calling itself: five frames deep, then back up to 24. */
export const FACT = `        .text
        .balign 4
fact:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [x29, 16]
        mov     w19, w0
        cmp     w0, 1
        b.le    base
        sub     w0, w0, 1
        bl      fact
        mul     w0, w0, w19
        b       done
base:   mov     w0, 1
done:   ldr     x19, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, 4
        bl      fact
        ldp     x29, x30, [sp], 16
        ret
`;

/** One call that takes about six million steps. */
export const LONG_CALL = `        .text
        .balign 4
spin:   ldr     w9, =2000000
round:  sub     w9, w9, 1
        cmp     w9, 0
        b.gt    round
        ret
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        bl      spin
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

export const HELPER_MAIN = `        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, 20
        bl      twice
        ldp     x29, x30, [sp], 16
        ret
`;
export const HELPER_FILE = `        .text
        .balign 4
        .global twice
twice:  add     w0, w0, w0
        ret
`;

export const WRITES_FILE = `        .data
name:   .string "notes.txt"
text:   .string "kept\\n"
        .text
        .balign 4
        .global main
main:   mov     x0, -100
        ldr     x1, =name
        mov     x2, 0101
        mov     x3, 0600
        mov     x8, 56
        svc     0
        mov     w19, w0
        ldr     x1, =text
        mov     x2, 5
        mov     x8, 64
        svc     0
        mov     w0, w19
        mov     x8, 57
        svc     0
        mov     w0, 0
        ret
`;

export const READS_FILE = `        .data
name:   .string "input.txt"
        .bss
buf:    .skip 16
        .text
        .balign 4
        .global main
main:   mov     x0, -100
        ldr     x1, =name
        mov     x2, 0
        mov     x3, 0
        mov     x8, 56
        svc     0
        ldr     x1, =buf
        mov     x2, 16
        mov     x8, 63
        svc     0
        mov     x2, x0
        mov     x0, 1
        ldr     x1, =buf
        mov     x8, 64
        svc     0
        mov     w0, 0
        ret
`;

export const MESSY = "MOV X0, X1\nadd x2,x3,x4\n";
