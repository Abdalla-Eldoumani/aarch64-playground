// Reads a number in each size scanf stores, then a word, how far the call
// has read, and the characters after it, with two scanf calls.

define(fp, x29)
define(lr, x30)

.data
fmt_sizes:  .string "%hhd %hd %zd %o %p"
fmt_text:   .string " %[a-z]%n%5c"

.bss
.align 3
size_m:     .skip 8
ptr_m:      .skip 8
octal_m:    .skip 4
count_m:    .skip 4
half_m:     .skip 2
byte_m:     .skip 1
word_m:     .skip 8
after_m:    .skip 5

.text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        // scanf("%hhd %hd %zd %o %p", &byte_m, &half_m, &size_m, &octal_m, &ptr_m)
        ldr     x0, =fmt_sizes
        ldr     x1, =byte_m
        ldr     x2, =half_m
        ldr     x3, =size_m
        ldr     x4, =octal_m
        ldr     x5, =ptr_m
        bl      scanf

        // scanf(" %[a-z]%n%5c", word_m, &count_m, after_m)
        ldr     x0, =fmt_text
        ldr     x1, =word_m
        ldr     x2, =count_m
        ldr     x3, =after_m
        bl      scanf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
