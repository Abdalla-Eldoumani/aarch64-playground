// Sorts COUNT elements of SIZE bytes with qsort and prints each call of the
// comparator, as the slots of the two elements it was handed, then the array.
//   ./program s SIZE COUNT   returns a number below 0, 0 or a number above 0
//   ./program g SIZE COUNT   returns 1 or 0, by cset w0, gt
//   ./program t SIZE COUNT   as s, on keys of which many are the same
//   ./program o SIZE COUNT   always returns 1
//   ./program a SIZE COUNT   as s, and prints the array at each call
// An element's first word is the slot it began in, and key makes its key of it.
define(fp, x29)
define(lr, x30)
define(i_r, x19)
define(i_w, w19)
define(argv_r, x20)
define(left_r, x19)
define(right_r, x20)

        .data
call_m: .string "%ld-%ld "
open_m: .string "["
slot_m: .string " %d"
shut_m: .string " ] "
end_m:  .string "\n"

        .bss
        .balign 8
mode_m:  .skip  8                       // in memory: qsort has x19 to x28
size_m:  .skip  8                       // in use when it calls compare
count_m: .skip  8
array_m: .skip  8192

        .text
// main(w0 = argc, x1 = argv: the mode, the size and the count)
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        stp     x19, x20, [fp, 16]

        mov     argv_r, x1
        ldr     x9, [argv_r, 8]
        ldrb    w9, [x9]
        ldr     x10, =mode_m
        str     x9, [x10]
        ldr     x0, [argv_r, 16]
        bl      atoi
        ldr     x10, =size_m
        str     x0, [x10]
        ldr     x0, [argv_r, 24]
        bl      atoi
        ldr     x10, =count_m
        str     x0, [x10]

        ldr     x9, =array_m
        ldr     x10, =size_m
        ldr     x10, [x10]
        mov     i_r, 0
        b       fill_test
fill:   str     i_w, [x9]
        add     x9, x9, x10
        add     i_r, i_r, 1
fill_test:
        cmp     i_r, x0
        b.lt    fill

        mov     x1, x0
        ldr     x0, =array_m
        mov     x2, x10
        ldr     x3, =compare
        bl      qsort
        bl      show
        ldr     x0, =end_m
        bl      printf

        mov     w0, 0
        ldp     x19, x20, [fp, 16]
        ldp     fp, lr, [sp], 32
        ret

// compare(x0 = &a, x1 = &b) prints the two slots and returns the mode's answer
        .balign 4
compare:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        stp     left_r, right_r, [fp, 16]
        mov     left_r, x0
        mov     right_r, x1

        ldr     x9, =array_m
        ldr     x10, =size_m
        ldr     x10, [x10]
        sub     x1, left_r, x9
        udiv    x1, x1, x10             // 0 for a size of 0
        sub     x2, right_r, x9
        udiv    x2, x2, x10
        ldr     x0, =call_m
        bl      printf
        ldr     x9, =mode_m
        ldr     x9, [x9]
        cmp     x9, 'a'
        b.ne    keys
        bl      show

keys:   ldr     w0, [left_r]
        bl      key
        mov     w9, w0                  // key leaves w9 alone
        ldr     w0, [right_r]
        bl      key
        sub     w0, w9, w0

        ldr     x9, =mode_m
        ldr     x9, [x9]
        cmp     x9, 'g'
        b.eq    greater
        cmp     x9, 'o'
        b.ne    compared
        mov     w0, 1
        b       compared
greater:
        cmp     w0, 0
        cset    w0, gt
compared:
        ldp     left_r, right_r, [fp, 16]
        ldp     fp, lr, [sp], 32
        ret

// key(w0 = slot) -> w0 = the slot's key: no two alike, or 0 to 4 in mode t
        .balign 4
key:
        mov     w10, 37
        mov     w11, 101
        mul     w0, w0, w10
        add     w0, w0, 11
        udiv    w10, w0, w11
        msub    w0, w10, w11, w0        // (slot * 37 + 11) % 101
        ldr     x10, =mode_m
        ldr     x10, [x10]
        cmp     x10, 't'
        b.ne    keyed
        mov     w11, 5
        udiv    w10, w0, w11
        msub    w0, w10, w11, w0
keyed:  ret

// show() prints the slot each element began in, in the array's order
        .balign 4
show:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        str     i_r, [fp, 16]
        ldr     x0, =open_m
        bl      printf

        mov     i_r, 0
        b       show_test
show_one:
        ldr     x9, =size_m
        ldr     x9, [x9]
        mul     x9, i_r, x9
        ldr     x10, =array_m
        ldr     w1, [x10, x9]
        ldr     x0, =slot_m
        bl      printf
        add     i_r, i_r, 1
show_test:
        ldr     x9, =count_m
        ldr     x9, [x9]
        cmp     i_r, x9
        b.lt    show_one

        ldr     x0, =shut_m
        bl      printf
        ldr     i_r, [fp, 16]
        ldp     fp, lr, [sp], 32
        ret
