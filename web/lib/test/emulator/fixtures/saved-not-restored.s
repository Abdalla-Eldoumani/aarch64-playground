// total saves main's x19 in its frame and never puts it back. The store is a
// save, no use of the value in x19, so x19 is no shared variable: main's own
// 10 is lost. 6 prints where 16 should.

define(fp, x29)
define(lr, x30)

define(base_r, x19)

alloc = -(16 + 8) & -16
dealloc = -alloc
x19_s = 16

.data
fmt_out:    .string "%ld\n"

.text

// total(x0 = n) -> x0 = 1 + 2 + ... + n (bug: x19 is not put back)
        .balign 4
        .global total
total:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        str     x19, [fp, x19_s]

        b       tt_start
tt_loop:
        add     x19, x19, x0                // above its setup in the text, after it in the run
        subs    x0, x0, 1
        b.gt    tt_loop
        b       tt_done
tt_start:
        mov     x19, 0
        b       tt_loop
tt_done:
        mov     x0, x19

        ldp     fp, lr, [sp], dealloc
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     base_r, 10
        mov     x0, 3
        bl      total
        mov     x1, x0
        cmp     base_r, 10
        b.ne    print
        add     x1, x1, base_r
print:
        ldr     x0, =fmt_out
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
