// count_r is one variable for the whole program: main sets it, tick adds to
// it, show prints it. Nothing saves it, because every change is meant to
// stay. main prints 6.

define(fp, x29)
define(lr, x30)

define(count_r, x19)

.data
fmt_out:    .string "%ld\n"

.text

// tick(x0 = n) adds n to the program's count
        .balign 4
        .global tick
tick:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        add     count_r, count_r, x0

        ldp     fp, lr, [sp], 16
        ret

// show() prints the count
        .balign 4
        .global show
show:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =fmt_out
        mov     x1, count_r
        bl      printf

        ldp     fp, lr, [sp], 16
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     count_r, 1
        mov     x0, 2
        bl      tick
        mov     x0, 3
        bl      tick
        bl      show

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
