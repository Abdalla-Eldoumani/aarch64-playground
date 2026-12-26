// triple saves x19 one slot past its own frame, over main's saved fp. It
// takes x19 back from there, so 21 prints and only main's frame shows it.

define(fp, x29)
define(lr, x30)

define(n_r, x19)

alloc = -(16 + 8) & -16
dealloc = -alloc
x19_s = 32

.data
fmt_out:    .string "%ld\n"

.text

// triple(x0 = n) -> x0 = 3 * n (bug: x19_s is past the frame's 32 bytes)
        .balign 4
        .global triple
triple:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        str     x19, [fp, x19_s]

        mov     n_r, x0
        add     x0, n_r, n_r
        add     x0, x0, n_r

        ldr     x19, [fp, x19_s]
        ldp     fp, lr, [sp], dealloc
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     x0, 7
        bl      triple

        mov     x1, x0
        ldr     x0, =fmt_out
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
