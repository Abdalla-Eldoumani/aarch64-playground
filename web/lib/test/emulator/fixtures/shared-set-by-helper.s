// start sets the program's count for main and show to read, and begin, which
// saves its caller's x19, runs a count of its own through the same two
// helpers. Every call keeps the rules or means to change x19. 5 then 9 print.

define(fp, x29)
define(lr, x30)

define(count_r, x19)

alloc = -(16 + 8) & -16
dealloc = -alloc
x19_s = 16

.data
fmt_out:    .string "%ld\n"

.text

// start(x0 = n) sets the count
        .balign 4
        .global start
start:
        mov     count_r, x0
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

// begin(x0 = n) prints a count of its own and hands the caller's back
        .balign 4
        .global begin
begin:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        str     x19, [fp, x19_s]

        bl      start
        bl      show

        ldr     x19, [fp, x19_s]
        ldp     fp, lr, [sp], dealloc
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     x0, 9
        bl      start
        mov     x0, 5
        bl      begin
        bl      show

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
