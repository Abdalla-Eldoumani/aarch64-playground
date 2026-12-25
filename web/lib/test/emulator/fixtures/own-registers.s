// squares keeps its limit and its counter in x19 and x20 and saves neither.
// main keeps nothing in x19 to x28, so 1, 4 and 9 print and the program is
// right, but squares broke the rule for a caller that does (bug: both).

define(fp, x29)
define(lr, x30)

define(n_r, x19)
define(i_r, x20)

.data
fmt_out:    .string "%ld\n"

.text

// squares(x0 = n) prints the squares of 1 to n
        .balign 4
        .global squares
squares:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     n_r, x0
        mov     i_r, 1
        b       sq_test
sq_loop:
        ldr     x0, =fmt_out
        mul     x1, i_r, i_r
        bl      printf
        add     i_r, i_r, 1
sq_test:
        cmp     i_r, n_r
        b.le    sq_loop

        ldp     fp, lr, [sp], 16
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     x0, 3
        bl      squares

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
