// Reads numbers the way a student's program does and prints what came back.
//   ./program s FORMAT   one scanf: its result, the 8 bytes stored (0x55 each
//                        before the call), and the input left for the next read
//   ./program t FORMAT   the same scanf twice, then the input left
//   ./program a TEXT     atof(TEXT), as the bits of the double
//   ./program i TEXT     atoi(TEXT)
define(fp, x29)
define(lr, x30)
define(mode_r, w19)
define(text_r, x20)
define(value_r, x21)
define(calls_r, w22)

        .data
        .balign 8
value:  .dword  0
unread: .dword  0x5555555555555555
scanned: .string "ret=%d bits=%016lx "
rest:   .string "rest=["
close:  .string "]\n"
real:   .string "bits=%016lx\n"
whole:  .string "%d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -48]!
        mov     fp, sp
        stp     x19, x20, [fp, 16]
        stp     x21, x22, [fp, 32]

        ldr     x9, [x1, 8]             // argv[1], the mode letter
        ldrb    mode_r, [x9]
        ldr     text_r, [x1, 16]        // argv[2], the format or the text
        ldr     value_r, =value

        cmp     mode_r, 'a'
        b.eq    read_real
        cmp     mode_r, 'i'
        b.eq    read_whole

        mov     calls_r, 1
        cmp     mode_r, 't'
        b.ne    scan
        mov     calls_r, 2

scan:   ldr     x9, =unread
        ldr     x9, [x9]
        str     x9, [value_r]
        mov     x0, text_r
        mov     x1, value_r
        add     x2, value_r, 4          // where a second conversion stores
        bl      scanf

        mov     w1, w0
        ldr     x2, [value_r]
        ldr     x0, =scanned
        bl      printf
        sub     calls_r, calls_r, 1
        cbnz    calls_r, scan

        ldr     x0, =rest
        bl      printf
left:   bl      getchar
        cmp     w0, -1
        b.eq    end
        bl      putchar
        b       left
end:    ldr     x0, =close
        bl      printf
        b       done

read_real:
        mov     x0, text_r
        bl      atof
        fmov    x1, d0
        ldr     x0, =real
        bl      printf
        b       done

read_whole:
        mov     x0, text_r
        bl      atoi
        mov     w1, w0
        ldr     x0, =whole
        bl      printf

done:   mov     w0, 0
        ldp     x21, x22, [fp, 32]
        ldp     x19, x20, [fp, 16]
        ldp     fp, lr, [sp], 48
        ret
