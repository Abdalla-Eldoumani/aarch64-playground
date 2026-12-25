// squares saves x19 and x20 and puts each back in the other's place. main
// keeps nothing there, so 1, 4 and 9 print and only the two registers show it.

define(fp, x29)
define(lr, x30)

define(n_r, x19)
define(i_r, x20)

alloc = -(16 + 16) & -16
dealloc = -alloc
x19_s = 16

.data
fmt_out:    .string "%ld\n"

.text

// squares(x0 = n) prints the squares of 1 to n (bug: x19 and x20 trade places)
        .balign 4
        .global squares
squares:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        stp     x19, x20, [fp, x19_s]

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

        ldp     x20, x19, [fp, x19_s]
        ldp     fp, lr, [sp], dealloc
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
