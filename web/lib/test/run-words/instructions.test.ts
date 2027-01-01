// What a step says for each instruction the course uses, on runs the machine
// recorded: every one has a pattern of its own and a case here, and the list
// is held to the programs the site carries.
import { describe, expect, it } from "vitest";
import { courseMnemonics } from "@/lib/content/course-instructions";
import { REFERENCE_INSTRUCTIONS } from "@/lib/content/reference-data";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

const HEAD = `define(fp, x29)
define(lr, x30)
define(a_r, w19)
define(b_r, w20)
define(k_r, w21)
define(n_r, w22)
define(num_r, w23)
define(total_r, w24)
define(base_r, x25)
define(i_r, w26)
SIZE = 100
a_s = 16
b_s = 20
x_s = 24
name_s = 32

        .data
fmt:    .string "tri(%d) = %d\\n"
word:   .string "hello"
        .balign 16
nums:   .word   3, -8, 5, 7
twos:   .word   1, 2, 3, 4
halfs:  .double 0.5, 2.5
bytes:  .byte   250, 7, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 9
small:  .hword  -2, 40000
out:    .skip 32

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -64]!
        mov     fp, sp
`;
const TAIL = `
done:   mov     w0, 0
        ldp     fp, lr, [sp], 64
        ret
        .global tri
tri:    ret
`;

/** The words of the last of some lines, separated by a bar, in the course's frame. */
async function last(body: string, input = "") {
  const lines = body.split("|").map((line) => `        ${line.trim()}`);
  const { said } = await runOf(HEAD + lines.join("\n") + TAIL, { input });
  const line = HEAD.split("\n").length - 1 + lines.length;
  const { sentence, label } = said.find((step) => step.line === line)!;
  return [sentence, label];
}

// The lines, the sentence of the last one, and what the drawing writes beside its dot.
const CASES: Record<string, Array<[string, string, string]>> = {
  mov: [
    ["mov k_r, 3 | mov w1, k_r", "w1 = k_r = 3", "3"],
    ["mov w0, -5", "w0 = −5", "−5"],
    ["mov w0, SIZE", "w0 = SIZE = 100", "100"],
    ["mov w0, 'A'", "w0 = 'A' = 65", "65"],
    ["mov w0, 0xff", "w0 = 0xff = 255", "255"],
    ["mov w0, SIZE * 2 - 1", "w0 = SIZE × 2 − 1 = 199", "199"],
    ["mov w0, (1 << 3 + 2)", "w0 = (1 << 3 + 2) = 10", "10"],
    ["mov x9, sp", "x9 = sp = 0x7fffffc0", "0x7fffffc0"],
    ["ldr x0, =nums | mov base_r, x0", "base_r = x0 = the address of nums", "nums"],
    ["mov w0, wzr", "w0 = 0", "0"],
  ],
  movz: [["movz w0, 0x12, lsl 16", "w0 = 0x12 shifted left by 16 = 0x120000", "0x120000"]],
  movk: [["mov w0, 0x5678 | movk w0, 0x1234, lsl 16", "w0 = 0x12345678, with 0x1234 put in bits 16 to 31", "0x12345678"]],
  add: [
    ["mov a_r, 11 | add total_r, a_r, 5", "total_r = 11 + 5 = 16", "16"],
    ["mov w9, -3 | add w0, w9, w9", "w0 = −3 + (−3) = −6", "−6"],
    ["mov x9, 5 | mov x10, 3 | add x0, x9, x10, lsl 2", "x0 = 5 + 3 × 4 = 17", "17"],
    ["mov w9, 0x7fffffff | add w0, w9, 1", "w0 = 2147483647 + 1, which wraps to −2147483648", "−2147483648"],
    ["mov w9, 7 | add w0, w9, '0'", "w0 = 7 + '0' = '7'", "'7'"],
    ["add sp, sp, 16", "sp moves up 16 bytes", "0x7fffffd0"],
    ["mov w9, 5 | mov w10, 13 | add w0, w9, w10, lsr 2", "w0 = 5 + 3 (13 shifted right by 2) = 8", "8"],
    ["mov w9, 5 | mov w10, -13 | add w0, w9, w10, asr 2", "w0 = 5 + (−4) (−13 shifted right by 2) = 1", "1"],
    ["mov x9, 500 | mov w10, 0x105 | add x0, x9, w10, uxtb", "x0 = 500 + 5 (w10's low byte) = 505", "505"],
    ["mov w9, 14 | add w0, w9, ('A' - 10)", "w0 = 14 + 55 = 69", "69"],
    ["add x1, fp, a_s", "x1 = the address of a_s", "a_s"],
    ["ldr base_r, =nums | add x9, base_r, 8", "x9 = the address of nums[2]", "nums[2]"],
    ["add x9, fp, 40", "x9 = fp + 40 = 0x7fffffe8", "0x7fffffe8"],
  ],
  adds: [["mov w9, 5 | adds w0, w9, 7", "w0 = 5 + 7 = 12", "12"]],
  sub: [
    ["mov w9, 3 | sub w0, w9, 5", "w0 = 3 − 5 = −2", "−2"],
    ["mov w9, '7' | sub w0, w9, '0'", "w0 = '7' − '0' = 7", "7"],
    ["mov w9, 'e' | sub w0, w9, 'a' - 'A'", "w0 = 101 − 32 = 69", "69"],
    ["sub sp, sp, 32", "sp moves down 32 bytes", "0x7fffffa0"],
    ["ldr x9, =nums | add x10, x9, 12 | sub x0, x10, x9", "x0 = x10 − x9 = 12", "12"],
  ],
  subs: [["mov w9, 5 | subs w9, w9, 1", "w9 = 5 − 1 = 4", "4"]],
  adc: [["mov w9, -1 | adds w9, w9, 1 | mov x1, 2 | adc x0, x1, xzr", "x0 = 2 + 0 + a carry of 1 = 3", "3"]],
  mul: [["mov w9, 6 | mov w10, -7 | mul w0, w9, w10", "w0 = 6 × (−7) = −42", "−42"]],
  madd: [["mov w1, 3 | mov w2, 4 | mov w3, 7 | madd w0, w1, w2, w3", "w0 = 7 + 3 × 4 = 19", "19"]],
  msub: [["mov w1, 3 | mov w2, 4 | mov w3, 17 | msub w0, w1, w2, w3", "w0 = 17 − 3 × 4 = 5", "5"]],
  umulh: [["mov x1, -1 | mov x2, 16 | umulh x0, x1, x2", "x0 = the high 64 bits of 18446744073709551615 × 16 = 15", "15"]],
  udiv: [
    ["mov w9, 17 | mov w10, 5 | udiv w0, w9, w10", "w0 = 17 ÷ 5 = 3", "3"],
    ["mov w9, -1 | mov w10, 2 | udiv w0, w9, w10", "w0 = 4294967295 ÷ 2 = 2147483647", "2147483647"],
    ["mov w9, 17 | udiv w0, w9, wzr", "w0 = 17 ÷ 0, which gives 0", "0"],
  ],
  sdiv: [["mov w9, -17 | mov w10, 5 | sdiv w0, w9, w10", "w0 = −17 ÷ 5 = −3", "−3"]],
  neg: [
    ["mov w0, -8 | neg w0, w0", "w0 = −(−8) = 8", "8"],
    ["mov w9, 13 | neg w0, w9, lsr 2", "w0 = −(13 shifted right by 2) = −3", "−3"],
  ],
  and: [
    ["mov x9, 0xff00 | and x9, x9, 0x0ff0", "x9 = 0xff00 and 0x0ff0 = 0xf00", "0xf00"],
    ["mov w9, 13 | and w0, w9, 0xc", "w0 = 13 and 12 = 12", "12"],
    ["mov w9, 13 | mov w10, 3 | and w0, w9, w10, lsl 2", "w0 = 13 and 12 (3 shifted left by 2) = 12", "12"],
  ],
  orr: [["mov w9, 1 | mov w10, 6 | orr w0, w9, w10", "w0 = 1 or 6 = 7", "7"]],
  eor: [["mov w9, 5 | mov w10, 3 | eor w0, w9, w10", "w0 = 5 xor 3 = 6", "6"]],
  mvn: [
    ["mov w9, 5 | mvn w0, w9", "w0 = not 0x5 = 0xfffffffa", "0xfffffffa"],
    ["mov w9, 5 | mvn w0, w9, lsl 4", "w0 = not 0x50 (0x5 shifted left by 4) = 0xffffffaf", "0xffffffaf"],
  ],
  bic: [["mov w9, 15 | mov w10, 6 | bic w0, w9, w10", "w0 = 15 and not 6 = 9", "9"]],
  clz: [["mov w9, 8 | clz w0, w9", "w0 = the zero bits in front of 8 = 28", "28"]],
  rbit: [["mov w9, 1 | rbit w0, w9", "w0 = 0x1 with its bits in reverse = 0x80000000", "0x80000000"]],
  lsl: [["mov w9, 3 | lsl w0, w9, 4", "w0 = 3 shifted left by 4 = 48", "48"]],
  lsr: [
    ["mov w9, 12 | lsr w0, w9, 1", "w0 = 12 shifted right by 1 = 6", "6"],
    ["mov w9, -16 | lsr w0, w9, 28", "w0 = 4294967280 shifted right by 28 = 15", "15"],
  ],
  asr: [["mov w9, -16 | asr w0, w9, 2", "w0 = −16 shifted right by 2 = −4", "−4"]],
  ror: [["mov w9, 0x1f | ror w0, w9, 4", "w0 = 0x1f rotated right by 4 = 0xf0000001", "0xf0000001"]],
  sxtb: [["mov w0, 0x1f8 | sxtb w9, w0", "w9 = w0's low byte widened, keeping its sign = −8", "−8"]],
  sxth: [["mov w0, 0xfff8 | sxth w9, w0", "w9 = w0's low 16 bits widened, keeping its sign = −8", "−8"]],
  sxtw: [["mov w0, -8 | sxtw x9, w0", "x9 = w0 widened, keeping its sign = −8", "−8"]],
  uxtb: [["mov w0, 0x1f8 | uxtb w9, w0", "w9 = w0's low byte widened with zeros = 248", "248"]],
  uxth: [["mov w0, -8 | uxth w9, w0", "w9 = w0's low 16 bits widened with zeros = 65528", "65528"]],
  uxtw: [["mov w0, -8 | uxtw x9, w0", "x9 = w0 widened with zeros = 4294967288", "4294967288"]],
  ubfx: [["mov w0, 0x3a5 | ubfx w9, w0, 8, 4", "w9 = 4 bits of w0 from bit 8 = 3", "3"]],
  bfi: [["mov w9, 0x00f | mov w0, 3 | bfi w9, w0, 8, 4", "w9 = 4 bits of w0 put in at bit 8 = 0x30f", "0x30f"]],
  cmp: [
    ["mov w9, 5 | mov w10, 3 | cmp w9, w10, lsl 2", "w9 is 5: less than 12 (3 shifted left by 2)", "5 < 12"],
    ["mov k_r, 4 | cmp k_r, 6", "k_r is 4: less than 6", "4 < 6"],
    ["mov w9, 'b' | cmp w9, 'a'", "w9 is 'b': more than 'a'", "'b' > 'a'"],
    ["ldr x9, =nums | add x10, x9, 8 | cmp x9, x10", "x9 is the address of nums: less than x10", "nums < nums[2]"],
  ],
  cmn: [["mov w9, -1 | cmn w9, 1", "w9 is −1: equal to −1", "−1 = −1"]],
  tst: [
    ["mov w9, 5 | tst w9, 1", "w9 is 5: 5 and 1 = 1, not zero", "≠ 0"],
    ["mov w9, 4 | tst w9, 1", "w9 is 4: 4 and 1 = 0", "= 0"],
    ["mov w9, 4 | tst w9, w9", "w9 is 4: not zero", "≠ 0"],
  ],
  ccmp: [
    ["mov w1, 2 | mov w2, 9 | cmp w1, 2 | ccmp w2, 5, 0, eq", "2 = 2, so it compares: 9 > 5", "9 > 5"],
    ["mov w1, 2 | mov w2, 9 | cmp w1, 3 | ccmp w2, 5, 4, eq", "2 = 3 is false, so it sets N Z C V to 0 1 0 0 instead", "no"],
  ],
  csel: [
    ["mov a_r, 9 | mov b_r, 4 | cmp a_r, b_r | csel w0, a_r, b_r, gt", "w0 = a_r, because 9 > 4, = 9", "9"],
    ["mov a_r, 3 | mov b_r, 4 | cmp a_r, b_r | csel w0, a_r, b_r, gt", "w0 = b_r, because 3 > 4 is false, = 4", "4"],
  ],
  csinc: [["mov a_r, 3 | mov b_r, 4 | cmp a_r, b_r | csinc w0, a_r, b_r, gt", "w0 = b_r + 1, because 3 > 4 is false, = 5", "5"]],
  cset: [
    ["mov a_r, 9 | cmp a_r, 4 | cset w0, gt", "w0 = 1, because 9 > 4", "1"],
    ["mov a_r, 9 | cmp a_r, 4 | cset w0, le", "w0 = 0, because 9 ≤ 4 is false", "0"],
  ],
  cinc: [["mov a_r, 9 | cmp a_r, 4 | cinc w0, a_r, gt", "w0 = a_r + 1, because 9 > 4, = 10", "10"]],
  cneg: [["mov a_r, -9 | cmp a_r, 0 | cneg w0, a_r, lt", "w0 = −a_r, because −9 < 0, = 9", "9"]],
  ldr: [
    ["ldr x0, =fmt", 'x0 = the address of fmt, "tri(%d) = %d\\n"', "fmt"],
    ["ldr base_r, =nums | mov i_r, 1 | ldr num_r, [base_r, i_r, sxtw 2]", "num_r = nums[1] = −8", "−8"],
    ["ldr x9, =nums | ldr w0, [x9], 4", "w0 = nums[0] = 3, and x9 moves on 4 bytes", "3"],
    ["ldr x9, =nums | ldr w0, [x9, 4]!", "x9 moves on 4 bytes, and w0 = nums[1] = −8", "−8"],
    ["ldr x9, =halfs | ldr d0, [x9, 8]", "d0 = halfs[1] = 2.5", "2.5"],
    ["ldr x9, =twos | ldr q0, [x9]", "q0 = [1, 2, 3, 4]", "[1, 2, 3, 4]"],
    ["ldr x0, =1000000000", "x0 = 1000000000", "1000000000"],
  ],
  str: [
    ["mov w9, 6 | str w9, [fp, a_s]", "a_s = 6", "6"],
    ["mov w9, 6 | str w9, [fp, 16]", "[fp, 16] = 6", "6"],
    ["ldr x9, =word | str x9, [fp, x_s]", "x_s = the address of word", "word"],
    ["str x19, [fp, 40]", "saves x19 in the frame", "0"],
  ],
  ldrb: [
    ["ldr x9, =word | ldrb w0, [x9, 1]", "w0 = word[1] = 'e'", "'e'"],
    ["ldr x9, =bytes | ldrb w0, [x9]", "w0 = bytes[0] = 250", "250"],
  ],
  strb: [["ldr x9, =out | mov w10, 'h' | strb w10, [x9]", "out[0] = 104 'h'", "'h'"]],
  ldrh: [["ldr x9, =small | ldrh w0, [x9, 2]", "w0 = small[1] = 40000", "40000"]],
  strh: [["mov w10, 7 | ldr x9, =small | strh w10, [x9]", "small[0] = 7", "7"]],
  ldrsb: [["ldr x9, =bytes | ldrsb w0, [x9]", "w0 = bytes[0] = −6", "−6"]],
  ldrsh: [["ldr x9, =small | ldrsh w0, [x9]", "w0 = small[0] = −2", "−2"]],
  ldrsw: [["ldr x9, =nums | ldrsw x0, [x9, 4]", "x0 = nums[1] = −8", "−8"]],
  ldp: [["ldr x9, =twos | ldp w1, w2, [x9]", "w1 = 1 and w2 = 2", "1, 2"]],
  stp: [
    ["mov w1, 6 | mov w2, 7 | stp w1, w2, [fp, a_s]", "a_s = 6 and a_s + 4 = 7", "6, 7"],
    ["stp x19, x20, [fp, 40]", "saves x19 and x20 in the frame", "0, 0"],
  ],
  adrp: [["adrp x0, fmt", "x0 = the start of the 4096-byte page fmt is in", "0x600000"]],
  b: [["b done", "jumps to done", ""]],
  bl: [
    ["mov w0, 3 | mov w1, 6 | mov w2, 14 | ldr x0, =fmt | bl printf", 'prints "tri(6) = 14"', ""],
    ["ldr x0, =word | bl strlen", "strlen returns 5", ""],
  ],
  ret: [],
  "b.cond": [
    ["mov w9, 4 | cmp w9, 6 | b.le done", "4 ≤ 6, so it jumps to done", "yes"],
    ["mov w9, 7 | cmp w9, 6 | b.le done", "7 ≤ 6 is false, so it carries on", "no"],
    ["mov w9, 2 | subs w9, w9, 1 | b.ne done", "1 ≠ 0, so it jumps to done", "yes"],
    ["mov w9, -1 | cmp w9, 6 | b.hi done", "4294967295 > 6, so it jumps to done", "yes"],
    ["mov w9, 7 | tst w9, 1 | b.eq done", "7 and 1 = 0 is false, so it carries on", "no"],
    ["fmov d0, 2.5 | fcmp d0, 0.0 | b.gt done", "2.5 > 0, so it jumps to done", "yes"],
  ],
  cbz: [["mov n_r, 0 | cbz n_r, done", "n_r is 0, so it jumps to done", "yes"]],
  cbnz: [["mov n_r, 0 | cbnz n_r, done", "n_r is 0, so it carries on", "no"]],
  tbz: [
    ["mov w9, 5 | tbz w9, 0, done", "bit 0 of w9 is 1, so it carries on", "no"],
    ["mov w9, 5 | tbz w9, 1, done", "bit 1 of w9 is 0, so it jumps to done", "yes"],
  ],
  tbnz: [
    ["mov w9, 5 | tbnz w9, 0, done", "bit 0 of w9 is 1, so it jumps to done", "yes"],
    ["mov w9, 6 | tbnz w9, 2, done", "bit 2 of w9 is 1, so it jumps to done", "yes"],
  ],
  svc: [
    ["mov x0, 1 | ldr x1, =fmt | mov x2, 14 | mov x8, 64 | svc 0", "asks the system to write 14 bytes to the screen", ""],
    ["mov x0, 3 | mov x8, 93 | svc 0", "asks the system to end the program with status 3", ""],
  ],
  fmov: [
    ["fmov d0, 2.5", "d0 = 2.5", "2.5"],
    ["fmov d0, 1.0 | fmov x0, d0", "x0 = the bits of d0 = 0x3ff0000000000000", "0x3ff0000000000000"],
  ],
  fadd: [["fmov d1, 2.5 | fmov d2, 4.0 | fadd d0, d1, d2", "d0 = 2.5 + 4 = 6.5", "6.5"]],
  fsub: [["fmov d1, 2.5 | fmov d2, 4.0 | fsub d0, d1, d2", "d0 = 2.5 − 4 = −1.5", "−1.5"]],
  fmul: [["fmov d1, 2.5 | fmov d2, 4.0 | fmul d0, d1, d2", "d0 = 2.5 × 4 = 10", "10"]],
  fdiv: [
    ["fmov d1, 10.0 | fmov d2, 3.0 | fdiv d0, d1, d2", "d0 = 10 ÷ 3 ≈ 3.33333", "≈3.33333"],
    ["fmov d1, 10.0 | movi d2, 0 | fdiv d0, d1, d2", "d0 = 10 ÷ 0 = infinity", "infinity"],
  ],
  fneg: [["fmov d1, 2.5 | fneg d0, d1", "d0 = −(2.5) = −2.5", "−2.5"]],
  fabs: [["fmov d1, -2.5 | fabs d0, d1", "d0 = −2.5 without its sign = 2.5", "2.5"]],
  fcmp: [
    ["fmov d1, 2.5 | fmov d2, 4.0 | fcmp d1, d2", "d1 is 2.5: less than 4", "2.5 < 4"],
    ["movi d1, 0 | fdiv d1, d1, d1 | fcmp d1, d1", "d1 is NaN, which compares with nothing", "NaN"],
  ],
  fcvt: [["fmov s1, 2.5 | fcvt d0, s1", "d0 = s1 in 64 bits = 2.5", "2.5"]],
  scvtf: [["mov w9, -5 | scvtf d0, w9", "d0 = w9 as a float = −5", "−5"]],
  fcvtzs: [["fmov d1, -2.5 | fcvtzs w0, d1", "w0 = −2.5 without its fraction = −2", "−2"]],
  fcvtns: [["fmov d1, 2.5 | fcvtns w0, d1", "w0 = 2.5 rounded to the nearest, a tie to even = 2", "2"]],
  fcvtas: [["fmov d1, 2.5 | fcvtas w0, d1", "w0 = 2.5 rounded to the nearest, a tie away from 0 = 3", "3"]],
  fmadd: [["fmov d1, 2.5 | fmov d2, 4.0 | fmov d3, 1.0 | fmadd d0, d1, d2, d3", "d0 = 1 + 2.5 × 4 = 11", "11"]],
  movi: [["movi v0.4s, 7", "v0 = [7, 7, 7, 7]", "[7, 7, 7, 7]"]],
  dup: [["mov w9, -2 | dup v0.2s, w9", "v0 = [−2, −2]", "[−2, −2]"]],
  mla: [["ldr x9, =twos | ld1 {v1.4s}, [x9] | movi v0.4s, 10 | mla v0.4s, v1.4s, v1.4s", "v0 = [11, 14, 19, 26]", "[11, 14, 19, 26]"]],
  bif: [["movi v0.8b, 1 | movi v1.8b, 2 | movi v2.8b, 0 | bif v0.8b, v1.8b, v2.8b", "v0 = [2, 2, 2, 2, 2, 2, 2, 2]", "[2, 2, 2, 2, 2, 2, 2, 2]"]],
  cmeq: [["ldr x9, =twos | ld1 {v1.4s}, [x9] | movi v2.4s, 3 | cmeq v0.4s, v1.4s, v2.4s", "v0 = [0, 0, −1, 0]", "[0, 0, −1, 0]"]],
  cmge: [["ldr x9, =twos | ld1 {v1.4s}, [x9] | movi v2.4s, 3 | cmge v0.4s, v1.4s, v2.4s", "v0 = [0, 0, −1, −1]", "[0, 0, −1, −1]"]],
  uqadd: [
    ["ldr x9, =bytes | ld1 {v1.16b}, [x9] | movi v2.16b, 9 | uqadd v0.16b, v1.16b, v2.16b", "v0 = [255, 16, 9, 9, …, 18]", "[255, 16, 9, 9, …, 18]"],
  ],
  addv: [
    ["ldr x9, =twos | ld1 {v1.4s}, [x9] | addv s0, v1.4s", "s0 = the sum of v1's lanes = 10", "10"],
    ["mov w9, -2 | dup v1.4s, w9 | addv s0, v1.4s", "s0 = the sum of v1's lanes = −8", "−8"],
    ["movi v1.8b, 25 | addv b0, v1.8b", "b0 = the sum of v1's lanes = 200", "200"],
    ["movi v1.16b, 250 | addv b0, v1.16b", "b0 = the sum of v1's lanes, which wraps to 160", "160"],
  ],
  umaxv: [["ldr x9, =bytes | ld1 {v1.16b}, [x9] | umaxv b0, v1.16b", "b0 = the largest of v1's lanes = 250", "250"]],
  faddp: [["ldr x9, =halfs | ld1 {v1.2d}, [x9] | faddp d0, v1.2d", "d0 = the sum of v1's lanes = 3", "3"]],
  ld1: [["ldr x9, =twos | ld1 {v0.4s}, [x9]", "v0 = [1, 2, 3, 4]", "[1, 2, 3, 4]"]],
  st1: [["movi v0.4s, 6 | ldr x9, =nums | st1 {v0.4s}, [x9]", "nums[0] to nums[3] = [6, 6, 6, 6]", "[6, 6, 6, 6]"]],
};

describe("each instruction of the course", () => {
  it("has a case, and nothing else does", () => {
    const course = courseMnemonics(REFERENCE_INSTRUCTIONS.map(({ mnemonic }) => mnemonic));
    expect(Object.keys(CASES).sort()).toEqual([...course].sort());
  });

  it.each(Object.entries(CASES).flatMap(([op, cases]) => cases.map(([body, ...words]) => [op, body, words] as const)))(
    "%s: %s",
    async (_, body, words) => {
      expect(await last(body)).toEqual(words);
    },
  );

  it("ret: gives the answer and the line it goes to, or ends the program", async () => {
    const { said } = await runOf(`${HEAD}        mov     w0, 3\n        bl      tri\n        mov     w9, w0${TAIL}`);
    const [first, second] = said.filter(({ sentence }) => sentence.includes("returns")).map(({ sentence }) => sentence);
    // tri has no line that sets w0, so it hands back nothing of its own.
    expect([first, second]).toEqual([`tri returns to line ${HEAD.split("\n").length + 2}`, "main returns 0 and the program ends"]);
  });
});
