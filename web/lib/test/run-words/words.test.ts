// What the words of a run may say and what they may not: whose name an address
// gets, when a comparison is a reason, and the steps no plain sentence fits.
import { describe, expect, it } from "vitest";
import { runOf } from "@/lib/test/run-words/helpers/run-of";
import { LONGEST_SENTENCE } from "@/lib/run-words/words";

const FRAME = `define(fp, x29)
define(lr, x30)
`;

/** A program whose main is these lines in a 64-byte frame, with some data and some functions after it. */
const program = (body: string, { head = "", data = "", after = "" } = {}) => `${FRAME}${head}
        .text
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -64]!
        mov     fp, sp
${body}
        mov     w0, 0
        ldp     fp, lr, [sp], 64
        ret
${after}
        .data
spare:  .word   0
${data}
`;

/** The sentences of the steps whose line holds `mark`, in the order they ran. */
async function said(source: string, mark: string, options: Parameters<typeof runOf>[1] = {}) {
  const lines = source.split("\n");
  const { said: all } = await runOf(source, options);
  return all.filter(({ line }) => lines[line - 1]?.includes(mark)).map(({ sentence }) => sentence);
}

describe("a register's name", () => {
  it("is the one on the line, through a comment after define, m4 quotes and .req", async () => {
    const head = "define(a_r, w19) // the first\ndefine(`b_r', `w20') dnl the second\nc_r .req w21\n";
    const source = program("        mov a_r, 4\n        add b_r, a_r, 1\n        add c_r, b_r, a_r // here", { head });
    expect(await said(source, "add b_r")).toEqual(["b_r = 4 + 1 = 5"]);
    expect(await said(source, "// here")).toEqual(["c_r = 5 + 4 = 9"]);
  });

  it("stays the plain register where the line says so, whatever else it is called", async () => {
    const head = "define(a_r, w19)\ndefine(same_r, w19)\n";
    expect(await said(program("        mov w19, 4\n        mov same_r, 5", { head }), "mov ")).toContain("w19 = 4");
    expect(await said(program("        mov w19, 4\n        mov same_r, 5", { head }), "same_r, 5")).toEqual(["same_r = 5"]);
  });

  it("is the one it has at that line, in a program that gives a name twice", async () => {
    const source = `${program("        mov n_r, 1 // one", { head: "define(n_r, w19)\n" })}
        .text
define(n_r, w20)
other:  mov n_r, 2
        ret
`.replace("// one", "// one\n        bl other");
    const { run, at } = await runOf(source);
    const other = source.split("\n").findIndex((line) => line.startsWith("other:")) + 1;
    expect(at(other)).toBe("n_r = 2");
    expect([run.nameOf(19, 32, 8), run.nameOf(20, 32, other)]).toEqual(["n_r", "n_r"]);
  });
});

describe("two names for one register", () => {
  const head = "define(n_r, w19)\ndefine(sum_r, w19)\n";
  const after = "add_up: add sum_r, w0, 1 // n_r and one\n        mov w0, sum_r\n        ret\nboth:   mov n_r, 1\n        mov sum_r, 2\n        ret";
  const source = program("        mov n_r, 4\n        mov w0, n_r\n        bl add_up\n        bl both", { head, after });
  const line = (text: string) => source.split("\n").findIndex((each) => each.includes(text)) + 1;

  it("are told apart by the function that uses one, not by a comment, and neither is said where both are used", async () => {
    const { run } = await runOf(source);
    expect(run.nameOf(19, 32, line("mov n_r, 4"))).toBe("n_r");
    expect(run.nameOf(19, 32, line("mov w0, sum_r"))).toBe("sum_r");
    expect(run.nameOf(19, 32, line("mov sum_r, 2"))).toBeNull();
  });
});

describe("a constant", () => {
  it("comes to what the assembler makes of it, whose operators do not bind as in C", async () => {
    const written = [
      "1 << 3 + 2", "8 + 12 & 4", "12 | 3 & 6", "10 - 2 | 1", "1 << 2 * 3", "7 - 3 - 2", "100 / 7 % 4", "0x1234 >> 4 ^ 0xf",
      "~5 & 0xff", "-(3 - 8) * 2", "'a' - 'A'", "SIZE * (2 + 1)", "BOTH - 1", "0b101 + 010",
    ];
    const lines = written.map((each) => `        mov x0, ${each}`).join("\n");
    const { run } = await runOf(program(lines, { head: "SIZE = 12\nBOTH = SIZE | 1 << 6\n" }));
    // main makes its frame and sets fp first.
    expect(written.map((each) => run.text.constant(each))).toEqual(written.map((_, k) => run.held(0, k + 3)));
  });
});

describe("a sum", () => {
  it("is left out when it does not come to what the register held", async () => {
    // The words know one value of a constant given twice, and the second line had the other.
    const source = program("SIZE = 10\n        mov w9, 1\n        add w10, w9, SIZE // first\nSIZE = 20\n        add w10, w9, SIZE // second");
    expect(await said(source, "// first")).toEqual(["w10 = 1 + 10 = 11"]);
    expect(await said(source, "// second")).toEqual(["w10 = 21"]);
  });

  it("takes from a shift's register only the bits the machine takes", async () => {
    const source = program("        mov w9, 5\n        mov w10, 33\n        lsl w11, w9, w10 // left");
    expect(await said(source, "// left")).toEqual(["w11 = 5 shifted left by 33, which counts as 1, = 10"]);
  });
});

describe("an address's name", () => {
  const data = "nums:   .word 3, -8, 5\nbig:    .dword 9\nrec:    .word 3\n        .balign 8\n        .dword 1024\nhello:  .string \"hello\"";

  it("follows the pointer that walks over it", async () => {
    const body = "        ldr x9, =nums\n        add x9, x9, 4\n        ldr w10, [x9], 4 // walk\n        ldr w11, [x9] // next";
    expect(await said(program(body, { data }), "// walk")).toEqual(["w10 = nums[1] = −8, and x9 moves on 4 bytes"]);
    expect(await said(program(body, { data }), "// next")).toEqual(["w11 = nums[2] = 5"]);
  });

  it("counts elements only where they are all of one size", async () => {
    const body = "        ldr x9, =rec\n        ldr x10, [x9, 8] // total\n        ldr w11, [x9] // count\n        ldr x12, =big\n        ldr x12, [x12] // one";
    expect(await said(program(body, { data }), "// total")).toEqual(["x10 = rec + 8 = 1024"]);
    expect(await said(program(body, { data }), "// count")).toEqual(["w11 = rec = 3"]);
    expect(await said(program(body, { data }), "// one")).toEqual(["x12 = big = 9"]);
  });

  it("leaves a record's part the name the student gave it", async () => {
    const head = "PAGES = 4\nSIZE = 8\n";
    const body = `        ldr x9, =books
        mov x10, 1
        mov x11, SIZE
        madd x12, x10, x11, x9 // which
        ldr w13, [x12, PAGES] // pages
        ldr w14, [x12] // year
        stp w13, w14, [x9, PAGES] // two`;
    const source = program(body, { head, data: "books:  .word 2019, 412, 2020, 250" });
    expect(await said(source, "// which")).toEqual(["x12 = the address of books + 1 \u00d7 8"]);
    expect(await said(source, "// pages")).toEqual(["w13 = [x12, PAGES] = 250"]);
    expect(await said(source, "// year")).toEqual(["w14 = books + 8 = 2020"]);
    expect(await said(source, "// two")).toEqual(["[x9, PAGES] = 250 and [x9, PAGES + 4] = 2020"]);
  });

  it("counts by the step the program takes: a row of values by element, records by bytes", async () => {
    const at = (step: string) => program(`        ldr x9, =pts\n        mov x10, 1\n        ${step}\n        ldr w12, [x11] // there`, { data: "pts:    .word 3, 4, 5, 6" });
    for (const [step, place] of [
      ["add x11, x9, x10, lsl 2", "pts[1] = 4"],
      ["add x11, x9, x10, lsl 3", "pts + 8 = 5"],
      ["mov x12, 4\n        madd x11, x10, x12, x9", "pts[1] = 4"],
      ["mov x12, 8\n        madd x11, x10, x12, x9", "pts + 8 = 5"],
      ["lsl x12, x10, 3\n        add x11, x9, x12", "pts + 8 = 5"],
      ["mov x12, 8\n        mul x12, x10, x12\n        add x11, x9, x12", "pts + 8 = 5"],
    ]) {
      expect(await said(at(step), "// there"), step).toEqual([`w12 = ${place}`]);
    }
  });

  it("counts elements where one line has a name for a place and another walks from value to value", async () => {
    const walk = "        ldr x9, =pts\n        mov x10, 2\n        ldr w11, [x9, x10, lsl 2] // by index\n        ldr w12, [x9, PICK] // by name";
    expect(await said(program(walk, { data: "pts:    .word 3, 4, 5, 6", head: "PICK = 4\n" }), "// by index")).toEqual(["w11 = pts[2] = 5"]);
  });

  it("is by its label for umaddl too, whose numbers have no sign", async () => {
    const body = "        ldr x9, =pts\n        mov w10, 2\n        mov w11, 4\n        umaddl x0, w10, w11, x9 // third";
    expect(await said(program(body, { data: "pts:    .word 3, 4, 5, 6" }), "// third")).toEqual(["x0 = the address of pts + 2 × 4"]);
  });

  it("counts elements after a loop that takes four at a time", async () => {
    const body = "        ldr x9, =pts\n        ldr q0, [x9], 16\n        ldr w11, [x9] // next";
    expect(await said(program(body, { data: "pts:    .word 3, 4, 5, 6, 7, 8, 9, 10" }), "// next")).toEqual(["w11 = pts[4] = 7"]);
  });

  it("is a record's by the byte offset its line works out, or by the step a pointer takes over it", async () => {
    const head = "PAGES = 4\nSIZE = 12\n";
    const data = "books:  .word 2019, 412, 7, 2020, 250, 9";
    const index = "        ldr x9, =books\n        mov x10, 1\n        mov x11, SIZE\n        mul x10, x10, x11\n        ldr w12, [x9, x10] // there";
    const step = "        ldr x9, =books\n        add x9, x9, SIZE\n        ldr w12, [x9] // there";
    const first = "        ldr x9, =books\n        ldr w11, [x9, PAGES]\n        ldr w12, [x9, 8] // there";
    for (const [body, place] of [[index, "books + 12 = 2020"], [step, "books + 12 = 2020"], [first, "books + 8 = 7"]]) {
      expect(await said(program(body, { head, data }), "// there"), body).toEqual([`w12 = ${place}`]);
    }
  });

  it("is a record's where a loop ends at an index that is as large as one value", async () => {
    const loop = "        ldr x9, =pts\n        mov x12, 8\n        mov x10, 0\ntop:    madd x11, x10, x12, x9\n        ldr w13, [x11] // there\n        add x10, x10, 1\n        cmp x10, 5\n        b.lt top";
    expect(await said(program(loop, { data: "pts:    .word 0, 9, 1, 9, 2, 9, 3, 9, 4, 9" }), "// there")).toEqual([
      "w13 = pts = 0", "w13 = pts + 8 = 1", "w13 = pts + 16 = 2", "w13 = pts + 24 = 3", "w13 = pts + 32 = 4",
    ]);
  });

  it("comes back with a pointer that was put away in the frame", async () => {
    const body = "        ldr x9, =nums\n        str x9, [fp, p_s] // away\n        mov x9, 0\n        ldr x10, [fp, p_s] // back\n        ldr w11, [x10, 8] // through";
    const source = program(body, { data, head: "p_s = 16\n" });
    expect(await said(source, "// away")).toEqual(["p_s = the address of nums"]);
    expect(await said(source, "// back")).toEqual(["x10 = p_s = the address of nums"]);
    expect(await said(source, "// through")).toEqual(["w11 = nums[2] = 5"]);
  });

  it("is given to both places of a pair", async () => {
    const body = "        ldr x9, =nums\n        mov w10, 1\n        mov w11, 2\n        stp w10, w11, [x9, 4] // data\n        stp w10, w11, [fp, a_s] // frame";
    const source = program(body, { data, head: "a_s = 16\n" });
    expect(await said(source, "// data")).toEqual(["nums[1] = 1 and nums[2] = 2"]);
    expect(await said(source, "// frame")).toEqual(["a_s = 1 and a_s + 4 = 2"]);
  });

  it("says whose frame a slot is in when it is another function's", async () => {
    const body = "        mov w9, 7\n        str w9, [fp, a_s] // own\n        add x0, fp, a_s\n        bl show";
    const after = "show:   ldr w1, [x0] // theirs\n        mov w2, 8\n        str w2, [x0] // changed\n        ret";
    const source = program(body, { after, head: "a_s = 16\n" });
    expect(await said(source, "// own")).toEqual(["a_s = 7"]);
    expect(await said(source, "// theirs")).toEqual(["w1 = main's a_s = 7"]);
    expect(await said(source, "// changed")).toEqual(["main's a_s = 8"]);
  });

  it("is none for a number that happens to fit one, nor for a place no line names", async () => {
    const source = program("        mov x9, 0x600000 // number\n        add x10, fp, 48 // place\n        str w9, [x10] // there", { data });
    expect(await said(source, "// number")).toEqual(["x9 = 0x600000 = 6291456"]);
    expect(await said(source, "// place")).toEqual(["x10 = fp + 48 = 0x7ffffff0"]);
    expect(await said(source, "// there")).toEqual(["[x10] = 6291456"]);
  });

  it("is made by adrp and add as by ldr", async () => {
    const source = program("        adrp x0, hello\n        add x0, x0, :lo12:hello // whole\n        ldrb w1, [x0, 1] // e", { data });
    expect(await said(source, "adrp x0")).toEqual(["x0 = the start of the 4096-byte page hello is in"]);
    expect(await said(source, "// whole")).toEqual(['x0 = the address of hello, "hello"']);
    expect(await said(source, "// e")).toEqual(["w1 = hello[1] = 'e'"]);
  });
});

describe("a reason", () => {
  it("is the comparison that set the flags, and the flags where another line did", async () => {
    const source = program(`        mov w9, 9
        cmp w9, 4
        csel w0, w9, wzr, gt // chosen
        b.lt out // not less
        adds w10, w9, w9
        b.vc out // no overflow
        nop
out:`);
    expect(await said(source, "// chosen")).toEqual(["w0 = w9, because 9 > 4, = 9"]);
    expect(await said(source, "// not less")).toEqual(["9 < 4 is false, so it carries on"]);
    expect(await said(source, "// no overflow")).toEqual(["V is 0, so it jumps to out"]);
  });

  it("is the answer where the line compared nothing", async () => {
    const after = (line: string, branch: string) =>
      said(program(`        mov w9, 3\n        mov w10, -40\n        ${line}\n        ${branch} out // asked\n        nop\nout:`), "// asked");
    expect(await after("adds w9, w9, w10", "b.lt")).toEqual(["−37 < 0, so it jumps to out"]);
    expect(await after("tst w10, w10", "b.ge")).toEqual(["−40 ≥ 0 is false, so it carries on"]);
    expect(await after("ands w9, w10, w10", "b.mi")).toEqual(["−40 < 0, so it jumps to out"]);
  });

  it("is the first comparison where a ccmp made none", async () => {
    const source = program(`        mov w9, 3
        cmp w9, 5
        ccmp w9, 7, 0, gt
        b.eq out // both
        nop
out:`);
    expect(await said(source, "// both")).toEqual(["3 ≤ 5, so it carries on"]);
  });

  it("is not taken from before a library call, which leaves flags of its own", async () => {
    const source = program('        mov w9, 3\n        cmp w9, 4\n        ldr x0, =text\n        bl printf\n        b.le out // after\nout:', {
      data: 'text:   .string "x"',
    });
    expect(await said(source, "// after")).toEqual(["printf changed the flags: Z is 1 or N differs from V, so it jumps to out"]);
  });

  it("is not a comparison from before a library call that left the same flags", async () => {
    const source = program('        mov w9, 1\n        cmp w9, 0\n        ldr x0, =text\n        bl strlen\n        b.gt out // after\n        nop\nout:', {
      data: 'text:   .string "x"',
    });
    expect((await said(source, "// after"))[0]).toMatch(/^strlen changed the flags: /);
  });

  it("is the flags when the comparison does not agree with them", async () => {
    // The least number is its own negative, so cmn finds them equal, which no two numbers here are.
    const source = program("        mov w9, 0x80000000\n        cmn w9, w9\n        b.eq out // equal\n        nop\nout:");
    expect(await said(source, "// equal")).toEqual(["Z is 1, so it jumps to out"]);
  });

  it("is not taken from before an m4 call, which may compare something itself", async () => {
    const head = "define(`look_at', `cmp $1, 5')\n";
    const source = program("        mov w9, 9\n        cmp w9, 4\n        look_at(w9)\n        b.gt out // after\n        nop\nout:    cmp w9, 9\n        look_at(w9)", { head });
    expect(await said(source, "look_at(")).toEqual(["changes nothing", "sets the flags"]);
    expect(await said(source, "// after")).toEqual(["Z is 0 and N equals V, so it jumps to out"]);
  });

  it("reads the same bits with and without a sign", async () => {
    const source = program("        mov w9, -1\n        cmp w9, 1\n        b.gt out // signed\n        b.hi out // unsigned\n        nop\nout:");
    expect(await said(source, "// signed")).toEqual(["−1 > 1 is false, so it carries on"]);
    expect(await said(source, "// unsigned")).toEqual(["4294967295 > 1, so it jumps to out"]);
  });

  it("says a loop's subs by its answer", async () => {
    const source = program("        mov w9, 2\nagain:  subs w9, w9, 1\n        b.ne again // loop");
    expect(await said(source, "// loop")).toEqual(["1 ≠ 0, so it jumps to again", "0 ≠ 0 is false, so it carries on"]);
  });

  it("names NaN, and shows every digit of two floats that look alike", async () => {
    const source = program(`        fmov d1, 1.0
        fmov d2, xzr
        fdiv d3, d2, d2
        fcmp d3, d1 // nan
        b.gt out // never
        ldr x9, =near
        ldp d4, d5, [x9]
        fcmp d4, d5 // near
        b.lt out // less
        nop
out:`, { data: "near:   .double 3.162277660168379, 3.162277665175675" });
    expect(await said(source, "// nan")).toEqual(["d3 is NaN, which compares with nothing"]);
    expect(await said(source, "// never")).toEqual(["d3 is NaN, so it carries on"]);
    expect(await said(source, "// near")).toEqual(["d4 is 3.162277660168379: less than 3.162277665175675"]);
    expect(await said(source, "// less")).toEqual(["3.162277660168379 < 3.162277665175675, so it jumps to out"]);
  });
});

describe("a value", () => {
  it("has the sign and the width of its register", async () => {
    const source = program("        mov w9, -1\n        mov x10, x9 // wide\n        mov w11, w9 // narrow\n        lsr w12, w9, 28 // shifted");
    expect(await said(source, "// wide")).toEqual(["x10 = x9 = 4294967295"]);
    expect(await said(source, "// narrow")).toEqual(["w11 = w9 = −1"]);
    expect(await said(source, "// shifted")).toEqual(["w12 = 4294967295 shifted right by 28 = 15"]);
  });

  it("is about right when a digit was cut off, and exact when none was", async () => {
    const data = "pi:     .double 3.14159265358979\nbig:    .double 1.0e300\nnone:   .double 0.0";
    const body = `        ldr x9, =pi
        ldr d1, [x9] // pi
        ldr d2, [x9, 8] // big
        ldr d3, [x9, 16]
        fmul d4, d2, d2 // over
        fneg d5, d4 // under
        fdiv d6, d3, d3 // nothing
        fneg d7, d3 // minus`;
    const source = program(body, { data });
    expect(await said(source, "// pi")).toEqual(["d1 = pi ≈ 3.14159"]);
    expect(await said(source, "// big")).toEqual(["d2 = pi + 8 = 1e300"]);
    expect(await said(source, "// over")).toEqual(["d4 = 1e300 × 1e300 = infinity"]);
    expect(await said(source, "// under")).toEqual(["d5 = −(infinity) = −infinity"]);
    expect(await said(source, "// nothing")).toEqual(["d6 = 0 ÷ 0 = NaN"]);
    expect(await said(source, "// minus")).toEqual(["d7 = −(0) = −0"]);
  });

  it("is text as the program has it, escaped, cut and never read as anything else", async () => {
    const data = 'markup: .string "<img src=x onerror=alert(1)>&amp; and more text than fits\\n"\nodd:    .byte 7, 200, 0\nfmt:    .string "%s"\n';
    const body = "        ldr x0, =markup // address\n        bl printf // markup\n        ldr x0, =fmt\n        ldr x1, =odd\n        bl printf // odd";
    const source = program(body, { data });
    expect(await said(source, "// address")).toEqual(['x0 = the address of markup, "<img src=x onerror=alert(1)>&amp; and mo…"']);
    expect(await said(source, "// markup")).toEqual(['prints "<img src=x onerror=alert(1)>&amp; and mo…"']);
    expect(await said(source, "// odd")).toEqual(['prints "\\x07\\xc8"']);
  });
});

describe("words that do not fit", () => {
  const data = "        .balign 16\nwide:   .word 2147483647, 2147483646, 2147483645, 2147483644, 2147483643, 2147483642, 2147483641, 2147483640";

  it("end before a number, never inside one", async () => {
    const [sentence] = await said(program("        ldr x9, =wide\n        ldp q0, q1, [x9] // both", { data }), "// both");
    expect(sentence).toBe("q0 = [2147483647, 2147483646, 2147483645, 2147483644] and q1 = [2147483643,\u2026");
  });

  it("leave out what the sum says again", async () => {
    const body = "        ldr x9, =0x2ceaee21bf46bc00\n        ldr x10, =0x2000000000000000\n        tst x9, x10 // bits\n        and x9, x9, x10 // answer";
    expect(await said(program(body), "// bits")).toEqual(["0x2ceaee21bf46bc00 and 0x2000000000000000 = 0x2000000000000000, not zero"]);
    expect(await said(program(body), "// answer")).toEqual(["x9 = 0x2ceaee21bf46bc00 and 0x2000000000000000 = 0x2000000000000000"]);
  });

  it("have the registers' names beside the drawing's dot", async () => {
    const source = program("        ldr x9, =3000000000000\n        ldr x10, =4000000000000\n        cmp x9, x10");
    const { said: all } = await runOf(source);
    expect(all.find(({ sentence }) => sentence.startsWith("x9 is"))).toMatchObject({
      sentence: "x9 is 3000000000000: less than 4000000000000",
      label: "x9 < x10",
    });
  });
});

describe("a call", () => {
  it("names what goes in, the line it comes back to and what comes out", async () => {
    const after = `sum3:   add w0, w0, w1
        add w0, w0, w2
        ret
half:   fmov d1, 2.0
        fdiv d0, d0, d1
        ret
show:   stp fp, lr, [sp, -16]!
        ldr x0, =text
        bl puts
        ldp fp, lr, [sp], 16
        ret`;
    const body = `        mov w0, 1
        mov w1, 2
        mov w2, 3
        bl sum3
        fmov d0, 5.0
        bl half
        bl show`;
    const source = program(body, { after, data: 'text:   .string "x"' });
    const line = (text: string) => source.split("\n").findIndex((each) => each.includes(text)) + 1;
    expect(await said(source, "bl sum3")).toEqual([`calls sum3 with w0 = 1, w1 = 2, w2 = 3; it will come back to line ${line("fmov d0, 5.0")}`]);
    expect(await said(source, "bl half")).toEqual([`calls half with d0 = 5; it will come back to line ${line("bl show")}`]);
    expect(await said(source, "bl show")).toEqual([`calls show; it will come back to line ${line("bl show") + 1}`]);
    expect(await said(source, "ret")).toEqual([
      `sum3 returns 6 to line ${line("fmov d0, 5.0")}`,
      `half returns 2.5 to line ${line("bl show")}`,
      // What puts answered is not show's own answer.
      `show returns to line ${line("bl show") + 1}`,
      "main returns 0 and the program ends",
    ]);
  });

  it("that jumps into the library says what the library printed", async () => {
    const source = program("        bl shout // calls", {
      after: "shout:  ldr x0, =text\n        b printf // jumps",
      data: 'text:   .string "hi"',
    });
    expect(await said(source, "// jumps")).toEqual(['jumps to printf, which prints "hi"']);
  });

  it("puts a register away for the caller, and back", async () => {
    const after = `work:   stp fp, lr, [sp, -32]!
        mov fp, sp
        stp x19, x20, [fp, 16] // away
        mov x19, 5
        str x19, [sp, 16] // own
        ldp x19, x20, [fp, 16] // changed
        ldp fp, lr, [sp], 32
        ret`;
    const source = program("        mov x19, 1\n        mov x20, 2\n        bl work", { after });
    expect(await said(source, "// away")).toEqual(["saves x19 and x20 in the frame"]);
    // It holds the function's own value by then, so nothing is put away and nothing comes back.
    expect(await said(source, "// own")).toEqual(["[sp, 16] = 5"]);
    expect(await said(source, "// changed")).toEqual(["x19 = 5 and x20 = 2"]);
  });

  it("leaves nothing to rely on in x9", async () => {
    const source = program('        mov x9, 5\n        ldr x0, =text\n        bl printf\n        add x10, x9, 1 // use\n        mov w1, w0 // answer', {
      data: 'text:   .string "four"',
    });
    expect(await said(source, "// use")).toEqual(["add uses x9, which was lost in the call"]);
    expect(await said(source, "// answer")).toEqual(["w1 = w0 = 4"]);
  });

  it("of scanf names a place in the frame by its brackets where no line names it, and counts what it cannot show", async () => {
    const eight = Array.from({ length: 6 }, (_, k) => `        add x${k + 2}, fp, ${20 + 4 * k}`).join("\n");
    const source = program(`        ldr x0, =two
        add x1, sp, 16
        add x2, fp, 20
        bl scanf // two
        sub sp, sp, 16
        add x9, fp, 44
        str x9, [sp]
        ldr x0, =eight
        add x1, fp, 16
${eight}
        bl scanf // eight
        add sp, sp, 16`, { data: 'two:    .string "%d %d"\neight:  .string "%d%d%d%d%d%d%d%d"' });
    const input = "5 6 1 2 3 4 5 6 7 8";
    expect(await said(source, "// two", { input })).toEqual(["scanf reads your input: [sp, 16] = 5, [fp, 20] = 6"]);
    expect(await said(source, "// eight", { input })).toEqual([
      "scanf reads your input: [fp, 16] = 1, [fp, 20] = 2, [fp, 24] = 3, and 5 more places",
    ]);
  });

  it("into the library is one step, by what it read or answered", async () => {
    const data = 'in:     .string "%d %lf %c %s"\nword:   .skip 16\ncopy:   .skip 16\nn:      .word 0\nc:      .byte 0\n        .balign 8\nx:      .double 0';
    const body = `        ldr x0, =in
        ldr x1, =n
        ldr x2, =x
        ldr x3, =c
        ldr x4, =word
        bl scanf
        ldr x0, =word
        bl strlen
        ldr x0, =copy
        ldr x1, =word
        bl strcpy
        ldr x0, =in
        ldr x1, =n
        bl scanf // empty
        bl getchar`;
    const source = program(body, { data });
    const input = { input: "-7 2.5 q word" };
    expect((await said(source, "bl scanf", input))[0]).toBe("scanf reads your input: n = −7, x = 2.5, c = 'q', word = \"word\"");
    expect(await said(source, "// empty", input)).toEqual(["scanf finds no more input and returns −1"]);
    expect(await said(source, "bl strlen", input)).toEqual(["strlen returns 4"]);
    expect(await said(source, "bl strcpy", input)).toEqual(['strcpy puts "word" in copy']);
    expect(await said(source, "bl getchar", input)).toEqual(["getchar finds no more input and returns −1"]);
  });

  it("back into the program from the library says so", async () => {
    const after = "order:  ldr w9, [x0]\n        ldr w10, [x1]\n        sub w0, w9, w10\n        ret // order";
    const body = "        ldr x0, =nums\n        mov x1, 2\n        mov x2, 4\n        ldr x3, =order\n        bl qsort";
    const source = program(body, { after, data: "nums:   .word 3, 1" });
    expect((await said(source, "bl qsort"))[0]).toBe("calls qsort, which calls order");
    expect((await said(source, "// order"))[0]).toMatch(/^order returns −?2 to /);
  });
});

describe("a step that shows nothing much", () => {
  it("still says what is so", async () => {
    const source = program(`        nop
        orr xzr, x9, x9 // thrown
        mov w9, 5
        mov w9, w9 // same
        ldr x10, =spare
        ldr w11, [x10] // zero
        sub sp, sp, 0 // still`);
    expect(await said(source, " nop")).toEqual(["does nothing"]);
    expect(await said(source, "// thrown")).toEqual(["xzr stays 0: the result is thrown away"]);
    expect(await said(source, "// same")).toEqual(["w9 = w9 = 5"]);
    expect(await said(source, "// zero")).toEqual(["w11 = spare = 0"]);
    expect(await said(source, "// still")).toEqual(["sp stays where it is"]);
  });
});

describe("how a run ends", () => {
  it("is the machine's reason, on the step that did not finish", async () => {
    const { said: all } = await runOf(program("        mov x9, 0\n        ldr x10, [x9]"));
    const { sentence, label } = all[all.length - 1];
    expect(sentence).toMatch(/^[a-z].*0x0/);
    expect(sentence).not.toMatch(/Segmentation|\.$|\n/);
    expect(label).toBe("");
  });

  it("is the read that has no input yet", async () => {
    const source = program("        ldr x0, =in\n        ldr x1, =spare\n        bl scanf", { data: 'in:     .string "%d"' });
    const { said: all } = await runOf(source, { isOpen: true });
    expect(all[all.length - 1].sentence).toBe("scanf waits for input");
  });

  it("is an exit from anywhere", async () => {
    expect(await said(program("        mov w0, 3\n        bl exit"), "bl exit")).toEqual(["exit ends the program with status 3"]);
    expect(await said(program("        mov x0, 3\n        mov x8, 93\n        svc 0"), "svc 0")).toEqual(["asks the system to end the program with status 3"]);
  });
});

describe("a program of another shape", () => {
  it("has its words without a main, a frame or a name", async () => {
    const source = "        .global _start\n_start: mov x0, 1\n        ldr x1, =msg\n        mov x2, 3\n        mov x8, 64\n        svc 0\n        mov x0, 0\n        mov x8, 93\n        svc 0\nmsg:    .ascii \"hi\\n\"\n";
    const { said: all } = await runOf(source);
    expect(all.map(({ sentence }) => sentence)).toEqual([
      "x0 = 1",
      'x1 = the address of msg, "hi\\n"',
      "x2 = 3",
      "x8 = 64",
      "asks the system to write 3 bytes to the screen",
      "x0 = 0",
      "x8 = 93",
      "asks the system to end the program with status 0",
    ]);
  });

  it("has a macro's line say what it wrote", async () => {
    const head = "define(`twice', `add $1, $1, $1')\n";
    const source = program("        mov w9, 4\n        twice(w9)", { head });
    expect(await said(source, "twice(w9)")).toEqual(["x9 = 8"]);
  });

  it("does not take what a library call left for the macro's own", async () => {
    const head = "define(`look', `bl strlen')\ndefine(`shout', `bl printf')\n";
    const source = program("        ldr x0, =text\n        look()\n        ldr x0, =text\n        shout()", { head, data: 'text:   .string "hi"' });
    expect(await said(source, "look()")).toEqual(["calls a library function"]);
    expect(await said(source, "shout()")).toEqual(['prints "hi"']);
  });

  it("has words for a window in the middle of a long run", async () => {
    const source = program("        mov w9, 0\n        mov w10, 9000\nagain:  add w9, w9, 1 // sum\n        cmp w9, w10\n        b.lt again // loop");
    const { run, said: all } = await runOf(source, { around: 9000 });
    expect(run.recording.first).toBeGreaterThan(0);
    expect(all.find(({ sentence }) => sentence.startsWith("w9 = "))!.sentence).toMatch(/^w9 = (\d+) \+ 1 = \d+$/);
    expect(all.every(({ sentence }) => sentence.length > 0 && sentence.length <= LONGEST_SENTENCE)).toBe(true);
  });
});
