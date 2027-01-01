// What six short programs say, the first time each of their lines runs. These are
// the sentences the design was drawn with, so a change here is a change of it.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8").replaceAll("\r\n", "\n");

const TRI = String.raw`define(fp, x29)
define(lr, x30)
define(k_r, w19)

.data
fmt:        .string "tri(%d) = %d\n"

.text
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
        ret
`;

const DISTANCE = String.raw`define(fp, x29)
define(lr, x30)
define(base_r, x19)
define(i_r, w20)
define(num_r, w21)
define(total_r, w22)

define(COUNT, 6)

.data
nums:       .word   3, -8, 5, -2, 7, -1
fmt_dist:   .string "%2d is %d from zero\n"
fmt_total:  .string "total distance is %d\n"

.text
        .balign 4
        .global abs_val
abs_val:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        cmp     w0, 0
        b.ge    abs_done                    // already a distance
        neg     w0, w0                      // drop the minus sign
abs_done:
        ldp     fp, lr, [sp], 16
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     base_r, =nums
        mov     total_r, 0
        mov     i_r, 0
        b       dist_test
dist_loop:
        ldr     num_r, [base_r, i_r, SXTW 2]    // num_r = nums[i]
        mov     w0, num_r
        bl      abs_val
        add     total_r, total_r, w0

        mov     w2, w0                      // copy before x0 gets the format
        mov     w1, num_r
        ldr     x0, =fmt_dist
        bl      printf

        add     i_r, i_r, 1
dist_test:
        cmp     i_r, COUNT
        b.lt    dist_loop

        ldr     x0, =fmt_total
        mov     w1, total_r
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

const LOOP = String.raw`define(fp, x29)
define(lr, x30)
define(i_r, w19)

.data
fmt_head:       .string "Pre-test loop implementation\n"
fmt_i:          .string "%d\n"
fmt_done:       .string "Loop finished\n"

.text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =fmt_head
        bl      printf

        mov     i_r, 1                          // i = 1
        b       loopcond                        // test before the first pass

loopbody:
        ldr     x0, =fmt_i
        mov     w1, i_r                         // pass i to printf
        bl      printf
        add     i_r, i_r, 1                     // i = i + 1

loopcond:
        cmp     i_r, 5
        b.le    loopbody                        // go again while i <= 5

        ldr     x0, =fmt_done
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

/** Each line's sentence as it first runs, with its label after a bar, and `line N` for the lines it names. */
async function firsts(source: string, input = ""): Promise<string[]> {
  const { said } = await runOf(source, { input });
  const seen = new Set<number>();
  return said
    .filter(({ line }) => !seen.has(line) && seen.add(line))
    .map(({ sentence, label }) => `${sentence}${label && ` | ${label}`}`.replace(/\bline \d+/g, "line N"));
}
const lines = (text: string) => text.trim().split(/\n\s*/);

describe("the sentences the design was drawn with", () => {
  it("of triangular numbers", async () => {
    expect(await firsts(TRI)).toEqual(
      lines(String.raw`
        makes main's frame, 16 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        k_r = 1 | 1
        jumps to tri_test
        k_r is 1: less than 6 | 1 < 6
        1 ≤ 6, so it jumps to tri_loop | yes
        w0 = k_r = 1 | 1
        calls tri with w0 = 1; it will come back to line N
        w9 = 1 + 1 = 2 | 2
        w9 = 2 × 1 = 2 | 2
        w0 = 2 shifted right by 1 = 1 | 1
        tri returns 1 to line N
        w2 = w0 = 1 | 1
        w1 = k_r = 1 | 1
        x0 = the address of fmt, "tri(%d) = %d\n" | fmt
        prints "tri(1) = 1"
        k_r = 1 + 1 = 2 | 2
        w0 = 0 | 0
        puts fp and lr back and gives the frame up
        main returns 0 and the program ends
      `),
    );
  });

  it("of distances from zero", async () => {
    expect(await firsts(DISTANCE)).toEqual(
      lines(String.raw`
        makes main's frame, 16 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        base_r = the address of nums | nums
        total_r = 0 | 0
        i_r = 0 | 0
        jumps to dist_test
        i_r is 0: less than 6 | 0 < 6
        0 < 6, so it jumps to dist_loop | yes
        num_r = nums[0] = 3 | 3
        w0 = num_r = 3 | 3
        calls abs_val with w0 = 3; it will come back to line N
        makes abs_val's frame, 16 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        w0 is 3: more than 0 | 3 > 0
        3 ≥ 0, so it jumps to abs_done | yes
        puts fp and lr back and gives the frame up
        abs_val returns 3 to line N
        total_r = 0 + 3 = 3 | 3
        w2 = w0 = 3 | 3
        w1 = num_r = 3 | 3
        x0 = the address of fmt_dist, "%2d is %d from zero\n" | fmt_dist
        prints " 3 is 3 from zero"
        i_r = 0 + 1 = 1 | 1
        w0 = −(−8) = 8 | 8
        x0 = the address of fmt_total, "total distance is %d\n" | fmt_total
        w1 = total_r = 26 | 26
        prints "total distance is 26"
        w0 = 0 | 0
        puts fp and lr back and gives the frame up
        main returns 0 and the program ends
      `),
    );
  });

  it("of a loop that tests first", async () => {
    expect(await firsts(LOOP)).toEqual(
      lines(String.raw`
        makes main's frame, 16 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        x0 = the address of fmt_head, "Pre-test loop implementation\n" | fmt_head
        prints "Pre-test loop implementation"
        i_r = 1 | 1
        jumps to loopcond
        i_r is 1: less than 5 | 1 < 5
        1 ≤ 5, so it jumps to loopbody | yes
        x0 = the address of fmt_i, "%d\n" | fmt_i
        w1 = i_r = 1 | 1
        prints "1"
        i_r = 1 + 1 = 2 | 2
        x0 = the address of fmt_done, "Loop finished\n" | fmt_done
        prints "Loop finished"
        w0 = 0 | 0
        puts fp and lr back and gives the frame up
        main returns 0 and the program ends
      `),
    );
  });

  it("of two integers in the frame", async () => {
    expect(await firsts(read("public/examples/cpsc355/locals.s"), "6 7\n")).toEqual(
      lines(String.raw`
        makes main's frame, 32 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        x0 = the address of prompt, "Enter two integers: " | prompt
        prints "Enter two integers: "
        x0 = the address of fmt_in, "%d %d" | fmt_in
        x1 = the address of a_s | a_s
        x2 = the address of b_s | b_s
        scanf reads your input: a_s = 6, b_s = 7
        a_r = a_s = 6 | 6
        b_r = b_s = 7 | 7
        sum_r = 6 + 7 = 13 | 13
        prod_r = 6 × 7 = 42 | 42
        x0 = the address of fmt_out, "Sum = %d, Product = %d\n" | fmt_out
        w1 = sum_r = 13 | 13
        w2 = prod_r = 42 | 42
        prints "Sum = 13, Product = 42"
        w0 = 0 | 0
        puts fp and lr back and gives the frame up
        main returns 0 and the program ends
      `),
    );
  });

  it("of the primes up to 30", async () => {
    expect(await firsts(read("public/examples/cpsc355/is-prime.s"))).toEqual(
      lines(String.raw`
        makes main's frame, 32 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        saves x19 in the frame | 0
        x0 = the address of fmt_head, "primes up to 30:" | fmt_head
        prints "primes up to 30:"
        n_r = 1 | 1
        jumps to main_test
        n_r is 1: less than 30 | 1 < 30
        1 ≤ 30, so it jumps to main_loop | yes
        w0 = n_r = 1 | 1
        calls is_prime with w0 = 1; it will come back to line N
        makes is_prime's frame, 16 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        w0 is 1: less than 2 | 1 < 2
        1 < 2, so it jumps to not_prime | yes
        w0 = 0 | 0
        puts fp and lr back and gives the frame up
        is_prime returns 0 to line N
        w0 is 0, so it jumps to main_next | yes
        n_r = 1 + 1 = 2 | 2
        w0 is 2: equal to 2 | 2 = 2
        2 = 2, so it jumps to yes_prime | yes
        w0 = 1 | 1
        jumps to prime_done
        x0 = the address of fmt_num, " %d" | fmt_num
        w1 = n_r = 2 | 2
        prints " 2"
        w0 is 3: 3 and 1 = 1, not zero | ≠ 0
        3 and 1 = 0 is false, so it carries on | no
        w9 = w0 = 3 | 3
        w10 = 3 | 3
        jumps to prime_test
        w11 = 3 × 3 = 9 | 9
        w11 is 9: more than 3 | 9 > 3
        9 ≤ 3 is false, so it carries on | no
        w11 = 9 ÷ 3 = 3 | 3
        w11 = 9 − 3 × 3 = 0 | 0
        w11 is 0, so it jumps to not_prime | yes
        w10 = 3 + 2 = 5 | 5
        x0 = the address of fmt_end, "\n" | fmt_end
        prints "\n"
        w0 = 0 | 0
        puts x19 back | 0
        puts fp and lr back and gives the frame up
        main returns 0 and the program ends
      `),
    );
  });

  it("of a sum from 1 to n", async () => {
    expect(await firsts(read("lib/test/content/exercise-solutions/sum-to-n.s"), "10\n")).toEqual(
      lines(String.raw`
        makes main's frame, 16 bytes, and saves fp and lr in it
        fp now marks the start of this frame
        x0 = the address of fmt_in, "%lld" | fmt_in
        x1 = the address of n_m | n_m
        scanf reads your input: n_m = 10
        x9 = the address of n_m | n_m
        n_r = n_m = 10 | 10
        sum_r = 0 | 0
        i_r = 1 | 1
        jumps to sum_test
        i_r is 1: less than 10 | 1 < 10
        1 ≤ 10, so it jumps to sum_loop | yes
        sum_r = 0 + 1 = 1 | 1
        i_r = 1 + 1 = 2 | 2
        x0 = the address of fmt_out, "sum = %lld\n" | fmt_out
        x1 = sum_r = 55 | 55
        prints "sum = 55"
        w0 = 0 | 0
        puts fp and lr back and gives the frame up
        main returns 0 and the program ends
      `),
    );
  });

  it("of the same sum before its loop is written", async () => {
    const { starter } = JSON.parse(read("content/exercises/sum-to-n.json")) as { starter: string };
    const said = await firsts(starter, "10\n");
    expect(said.slice(-5)).toEqual(["x1 = sum_r = 0 | 0", 'prints "sum = 0"', "w0 = 0 | 0", "puts fp and lr back and gives the frame up", "main returns 0 and the program ends"]);
  });
});
