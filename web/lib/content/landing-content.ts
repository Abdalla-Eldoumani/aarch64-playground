// The landing page's data (the features and the hero's program), so a new
// feature is one array entry.

export interface Feature {
  /** Short headline for the capability. */
  title: string;
  /** One-line description of what it does today. */
  description: string;
}

// Ordered roughly most-to-least headline. Every entry names something that
// ships and that a student could not learn by glancing at the screen; the
// visible chrome (themes, the args box, the embedded lesson machines) speaks
// for itself.
export const FEATURES: Feature[] = [
  {
    title: "Hand-written interpreter",
    description:
      "Readable Rust compiled to WebAssembly runs the whole machine in the tab: no server, no QEMU, no install.",
  },
  {
    title: "Visual debugger",
    description:
      "Registers, the stack, memory, and the console update as each instruction runs.",
  },
  {
    title: "Step and step back",
    description:
      "Walk forward one instruction at a time, or rewind to see exactly where a value went wrong.",
  },
  {
    title: "C library and system calls",
    description:
      "printf, scanf, malloc, argv, and Linux system calls answer the way the course servers do, so tutorial programs run unmodified.",
  },
  {
    title: "Course toolchain",
    description:
      "define aliases, sections, and =label literal loads resolve the way GNU m4 and GAS handle them on the course servers.",
  },
  {
    title: "Runaway programs stop",
    description:
      "A runaway loop or a program that allocates without limit halts cleanly with a plain explanation instead of freezing the tab.",
  },
];

// An original course-style program for the landing's demo, not copied from any
// course file: a loop and a call, so its drawing has a shape.
export const HERO_PROGRAM = `// A leaf subroutine tri(n) = n(n + 1) / 2, called from main for k = 1 to 6

define(fp, x29)
define(lr, x30)
define(k_r, w19)

.data
fmt:        .string "tri(%d) = %d\\n"

.text

// tri(w0 = n) -> w0 = n(n + 1) / 2
// Leaf: it calls nothing, so lr still holds the way back and no frame is needed
        .balign 4
        .global tri
tri:
        add     w9, w0, 1                   // w9 = n + 1
        mul     w9, w9, w0                  // w9 = n(n + 1)
        lsr     w0, w9, 1                   // halve it; n(n + 1) is always even
        ret                                 // jump to the address in lr

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     k_r, 1
        b       tri_test
tri_loop:
        mov     w0, k_r                     // the argument goes in w0
        bl      tri                         // lr = address of the next line
        mov     w2, w0                      // take the result before x0 is reused
        mov     w1, k_r
        ldr     x0, =fmt
        bl      printf
        add     k_r, k_r, 1
tri_test:
        cmp     k_r, 6
        b.le    tri_loop

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret`;

/** What the pen writes over the demo's run, from the loop's first line to its last. */
export const HERO_NOTE = { text: "round the loop six times, into tri and back", from: 31, to: 40, row: 16 };
