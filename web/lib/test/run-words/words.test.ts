// What the words of a run may say and what they may not: whose name an address
// gets, when a comparison is a reason, and the steps no plain sentence fits.
import { describe, expect, it } from "vitest";
import { runOf } from "@/lib/test/run-words/helpers/run-of";
import { registerGroups } from "@/lib/run-words/registers";
import { LONGEST_SENTENCE, stepWords } from "@/lib/run-words/words";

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

describe("an operand that is", () => {
  it("a .req name is a register too where a define() is given twice", async () => {
    const source = program("        mov c_r, SIZE // one\n        add c_r, c_r, 4 // two\ndefine(n_r, w20)\n        mov n_r, 5", {
      head: "SIZE = 12\ndefine(n_r, w19)\nc_r .req w21\n",
    });
    expect(await said(source, "// one")).toEqual(["c_r = SIZE = 12"]);
    expect(await said(source, "// two")).toEqual(["c_r = 12 + 4 = 16"]);
  });

  it("an m4 call is what the machine made of it, never 0", async () => {
    const source = program(`        mov reg(9), 5 // number
        add reg(9), reg(9), 1 // sum
        ldr reg(10), =spare // address
        cmp reg(9), 6 // flags
        str reg(9), [reg(10)] // store
        ldr reg(12), [reg(10)] // load
        csel reg(11), x9, x10, eq // choice
        scvtf freg(1), w9 // float
        adrp x9, spare
        add reg(9), x9, :lo12:spare // low`, { head: "define(`reg', `x$1')\ndefine(`freg', `d$1')\n" });
    expect(await said(source, "// number")).toEqual(["x9 = 5"]);
    expect(await said(source, "// sum")).toEqual(["x9 = 6"]);
    expect(await said(source, "// address")).toEqual(["x10 = the address of spare"]);
    expect(await said(source, "// flags")).toEqual(["sets the flags"]);
    expect((await said(source, "// store"))[0]).toMatch(/^writes 8 bytes at 0x[\da-f]+$/);
    expect(await said(source, "// load")).toEqual(["x12 = 6"]);
    expect(await said(source, "// choice")).toEqual(["x11 = 6"]);
    expect((await said(source, "// float"))[0]).toMatch(/^v1 = /);
    expect(await said(source, "// low")).toEqual(["x9 = the address of spare"]);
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

describe("a load that has a name and no =", () => {
  const data = "n:      .word 7, 8\n        .balign 8\nhalf:   .double 2.5\nat:     .dword half";
  const body = "        ldr w9, n\n        ldrsw x10, n\n        ldr d0, half\n        ldr x11, at\n        ldr w12, n + 4";

  it("is two steps: the address of the name, and then the value there", async () => {
    const { said: all } = await runOf(program(body, { data }));
    expect(all.slice(2, 12).map(({ sentence, label }) => [sentence, label])).toEqual([
      ["x9 = the address of n, which the next step loads from", "n"],
      ["w9 = n = 7", "7"],
      ["x10 = the address of n, which the next step loads from", "n"],
      ["x10 = n = 7", "7"],
      ["x16 = the address of half, which the next step loads from", "half"],
      ["d0 = half = 2.5", "2.5"],
      ["x11 = the address of at, which the next step loads from", "at"],
      ["x11 = at = the address of half", "half"],
      ["x12 = the address of n + 4, which the next step loads from", "n + 4"],
      ["w12 = n + 4 = 8", "8"],
    ]);
  });

  it("is one step where the machine takes one", async () => {
    const { said: all } = await runOf(program("        ldr x9, =n\n        ldr x10, =0x123456789\n        adr x11, main", { data }));
    expect(all.slice(2, 5).map(({ sentence }) => sentence)).toEqual(["x9 = the address of n", "x10 = 4886718345", "x11 = the address of main"]);
  });
});

describe("a float instruction", () => {
  const data = "n:      .dword 15\nx:      .double 2.5\nk:      .word 15\ntiny:   .double 5e-324";

  it("says the bits it read, also those of a whole number that nothing has converted", async () => {
    const body = `        ldr x9, =n
        ldr d0, [x9] // load
        ldr d1, [x9, 8]
        fadd d2, d0, d1 // add
        fmul d3, d0, d1 // times
        fneg d4, d0 // minus
        fmadd d5, d0, d1, d1 // both
        fcvtzs w1, d0 // whole
        fcvt s6, d0 // short
        bl show // call
        ldr x9, =n
        ldr d0, [x9]
        ldr d1, [x9, 8]
        fcmp d0, d1 // compare
        b.lt 1f // less
        nop
1:      fcsel d7, d0, d1, lt // choose
        ldr s8, [x9, 16]
        fadd s9, s8, s8 // small
        scvtf d0, d0 // now
        fadd d2, d0, d1 // right`;
    const source = program(body, { data, after: "show:   fmov d1, d0\n        ret" });
    expect(await said(source, "// load")).toEqual(["d0 = n = 15"]);
    expect(await said(source, "// add")).toEqual(["d2 = 7.4e\u2212323 + 2.5 = 2.5"]);
    expect(await said(source, "// times")).toEqual(["d3 = 7.4e\u2212323 \u00d7 2.5 = 1.9e\u2212322"]);
    expect(await said(source, "// minus")).toEqual(["d4 = \u2212(7.4e\u2212323) = \u22127.4e\u2212323"]);
    expect(await said(source, "// both")).toEqual(["d5 = 2.5 + 7.4e\u2212323 \u00d7 2.5 = 2.5"]);
    expect(await said(source, "// whole")).toEqual(["w1 = 7.4e\u2212323 without its fraction = 0"]);
    expect(await said(source, "// short")).toEqual(["s6 = d0 in 32 bits = 0"]);
    expect((await said(source, "// call"))[0]).toMatch(/^calls show with d0 = 7.4e\u2212323; /);
    expect(await said(source, "// compare")).toEqual(["d0 is 7.4e\u2212323: less than 2.5"]);
    expect(await said(source, "// less")).toEqual([expect.stringMatching(/^7.4e\u2212323 < 2.5, so it jumps to line \d+$/)]);
    expect(await said(source, "// choose")).toEqual(["d7 = d0, because 7.4e\u2212323 < 2.5, = 7.4e\u2212323"]);
    expect(await said(source, "// small")).toEqual(["s9 = 2.10195e\u221244 + 2.10195e\u221244 = 4.2039e\u221244"]);
    expect(await said(source, "// now")).toEqual(["d0 = d0 as a float = 15"]);
    expect(await said(source, "// right")).toEqual(["d2 = 15 + 2.5 = 17.5"]);
  });

  it("is loaded as the float its directive says, however small", async () => {
    expect(await said(program("        ldr x9, =tiny\n        ldr d0, [x9] // load", { data }), "// load")).toEqual(["d0 = tiny = 5e\u2212324"]);
  });

  it("rounds once where it multiplies and adds", async () => {
    const source = program("        ldr x9, =tenth\n        ldp d1, d2, [x9]\n        fmadd d0, d1, d1, d2 // rest", { data: "        .balign 8\ntenth:  .double 0.1, -0.01" });
    expect((await said(source, "// rest"))[0]).toMatch(/^d0 = \u22120.01 \+ 0.1 \u00d7 0.1 \u2248 /);
  });

  it("rounds a tie to the even number, and reads w9 as its first letter says", async () => {
    const source = program("        fmov d1, 1.5\n        fmov d2, 2.5\n        fcvtns w0, d1 // up\n        fcvtns w1, d2 // down\n        mov w9, -1\n        ucvtf d3, w9 // unsigned\n        scvtf d4, w9 // signed");
    expect(await said(source, "// up")).toEqual(["w0 = 1.5 rounded to the nearest, a tie to even = 2"]);
    expect(await said(source, "// down")).toEqual(["w1 = 2.5 rounded to the nearest, a tie to even = 2"]);
    expect(await said(source, "// unsigned")).toEqual(["d3 = w9 as a float \u2248 4294970000"]);
    expect(await said(source, "// signed")).toEqual(["d4 = w9 as a float = \u22121"]);
  });

  it("shows every digit of numbers that six of make a wrong sum", async () => {
    const source = program("        ldr x9, =near\n        ldp d1, d2, [x9]\n        fsub d0, d1, d2 // less", { data: "        .balign 8\nnear:   .double 1000000.5, 1000000.25" });
    expect(await said(source, "// less")).toEqual(["d0 = 1000000.5 \u2212 1000000.25 = 0.25"]);
  });

  it("shows every digit of a number that six of round to another whole one", async () => {
    const source = program("        ldr x9, =near\n        ldp d1, d2, [x9]\n        fcvtzs w0, d1 // under\n        fcvtzs w1, d2 // over", { data: "        .balign 8\nnear:   .double 2.99999999, 3.00000001" });
    expect(await said(source, "// under")).toEqual(["w0 = 2.99999999 without its fraction = 2"]);
    expect(await said(source, "// over")).toEqual(["w1 = about 3 without its fraction = 3"]);
  });

  it("is not said to give what its register has no room for", async () => {
    const source = program(`        ldr x9, =far
        ldp d1, d2, [x9]
        fcvtzs w0, d1 // held
        fcvtzu w1, d2 // big
        fcvtzu w2, d1 // much
        fmov d3, -1.5
        fcvtzu w3, d3 // none
        fsub d4, d1, d1
        fdiv d4, d4, d4
        fcvtzs w4, d4 // nan
        fcvtms w5, d3 // down
        fcvtps w6, d3 // up
        ldr d5, [x9, 16]
        fcvtzu w7, d5 // under
        fcvtzs w8, d5 // least`, { data: "        .balign 8\nfar:    .double 1e300, 3e9, -4294967296" });
    expect(await said(source, "// held")).toEqual(["w0 = 2147483647"]);
    expect(await said(source, "// big")).toEqual(["w1 = 3000000000 without its fraction = 3000000000"]);
    expect(await said(source, "// much")).toEqual(["w2 = 4294967295"]);
    // As far below 0 as the register has numbers, so the low bits of both are 0.
    expect(await said(source, "// under")).toEqual(["w7 = 0"]);
    expect(await said(source, "// least")).toEqual(["w8 = \u22122147483648"]);
    expect(await said(source, "// none")).toEqual(["w3 = 0"]);
    expect(await said(source, "// nan")).toEqual(["w4 = 0"]);
    expect(await said(source, "// down")).toEqual(["w5 = \u22121.5 rounded down = \u22122"]);
    expect(await said(source, "// up")).toEqual(["w6 = \u22121.5 rounded up = \u22121"]);
  });
});

/** The words of a run whose registers (`values`, by step) or flags the machine is made to have had other ones for. */
async function changed(source: string, mark: string, change: (run: Awaited<ReturnType<typeof runOf>>["run"], i: number) => void) {
  const { run } = await runOf(source);
  const line = source.split("\n").findIndex((each) => each.includes(mark)) + 1;
  const i = run.recording.lines.indexOf(line);
  change(run, i);
  return stepWords(run, i).sentence;
}

describe("what a sentence works out", () => {
  // One bit of what the step wrote is turned round, so no true sum gives it.
  const otherAnswer = (body: string, more = {}) =>
    changed(program(`${body} // here`, more), "// here", ({ recording: { values, ends } }, i) => {
      values[(ends.registers[i] - 1) * 4 + 2] ^= 1n << 20n;
    });
  it.each<[string, { data: string }?]>([
    ["mov w9, 6\n mov w10, 7\n add w0, w9, w10"],
    ["mov w9, 6\n mov w10, 7\n mul w0, w9, w10"],
    ["mov w9, 6\n mov w0, w9"],
    ["mov w0, 6"],
    ["mov w0, SIZE", { data: "SIZE = 12" }],
    ["ldr x0, =SIZE", { data: "SIZE = 12" }],
    ["mov w9, 6\n sxtw x0, w9"],
    ["mov w0, 6\n movk w0, 1, lsl 16"],
    ["mov w9, 6\n mov w0, 0\n bfi w0, w9, 18, 4"],
    ["mov w9, 6\n rbit w0, w9"],
    ["mov w9, 6\n rev w0, w9"],
    ["mov w9, 6\n clz w0, w9"],
    ["mov w9, 6\n mov w10, 7\n cmp w9, w10\n csel w0, w9, w10, lt"],
    ["mov w9, 6\n mov w10, 7\n cmp w9, w10\n csinc w0, w9, w10, gt"],
    ["mov w9, 6\n mov w10, 7\n cmp w9, w10\n cset w0, lt"],
    ["fmov d1, 2.5\n fmov d2, 4.0\n fadd d0, d1, d2"],
    ["fmov d1, 2.5\n fmov d2, 4.0\n fdiv d0, d1, d2"],
    ["fmov s1, 2.5\n fmov s2, 4.0\n fmul s0, s1, s2"],
    ["fmov d1, 2.5\n fneg d0, d1"],
    ["fmov d1, 4.0\n fsqrt d0, d1"],
    ["fmov d1, 2.5\n fmov d2, 4.0\n fmadd d0, d1, d2, d2"],
    ["fmov d1, 2.5\n fcvtzs w0, d1"],
    ["fmov d1, 2.5\n fcvt s0, d1"],
    ["fmov d1, 2.5\n fmov x0, d1"],
    ["fmov d1, 2.5\n fmov d0, d1"],
    ["mov w9, 6\n scvtf d0, w9"],
    ["ldr x9, =four\n ld1 {v1.4s}, [x9]\n addv s0, v1.4s", { data: "four:   .word 1, 2, 3, 4" }],
    ["ldr x9, =four\n ld1 {v1.4s}, [x9]\n smaxv s0, v1.4s", { data: "four:   .word 1, 2, 3, 4" }],
  ])("is left out when it does not give the register: %s", async (body, more) => {
    expect(await otherAnswer(body, more)).toMatch(/^(?:x|w|d|s|v)0 (?:=|\u2248) \S+$/);
  });

  it.each([
    ["mov w9, 6\n cmp w9, 7"],
    ["mov w9, 6\n cmn w9, 7"],
    ["mov w9, 6\n tst w9, 7"],
    ["mov w9, 6\n cmp w9, 6\n ccmp w9, 7, 0, eq"],
    ["mov w9, 6\n cmp w9, 6\n ccmp w9, 7, 1, ne"],
    ["fmov d1, 2.5\n fcmp d1, 0.0"],
    ["movi d1, 0\n fdiv d1, d1, d1\n fcmp d1, d1"],
  ])("is left out when it does not give the flags: %s", async (body) => {
    const [n, z] = [8, 4];
    const source = program(`${body} // here`);
    expect(await changed(source, "// here", () => {})).toMatch(/: |NaN|instead$/);
    const words = await changed(source, "// here", ({ recording: { flags } }, i) => {
      flags[i] ^= flags[i] & z ? z : n;
    });
    // The other flags may be the ones it found.
    expect(words).toMatch(/^(?:sets the flags|changes nothing)$/);
  });

  it.each(["adds w10, w9, 1", "tst w9, 6"])("gives way to the flags as a reason when they say otherwise: %s", async (setter) => {
    const source = program(`        mov w9, 6\n        ${setter} // here\n        b.lt out\n        nop\nout:`);
    const { run } = await runOf(source);
    const i = run.recording.lines.indexOf(source.split("\n").findIndex((each) => each.includes("// here")) + 1);
    expect(stepWords(run, i + 1).sentence).toBe(`${setter.startsWith("adds") ? 7 : 6} < 0 is false, so it carries on`);
    run.recording.flags[i] ^= 8;
    expect(stepWords(run, i + 1).sentence).toBe("N differs from V, so it jumps to out");
  });
});

describe("a second number that is changed before it is used", () => {
  const sum = async (value: string, change: string) =>
    (await said(program(`        mov x9, 100\n        mov w10, ${value}\n        add x11, x9, w10, ${change} // here`), "// here"))[0];

  it("is said as it goes into the sum, with what it was multiplied by", async () => {
    expect(await sum("-1", "uxtw 2")).toBe("x11 = 100 + 4294967295 (w10 read as unsigned) \u00d7 4 = 17179869280");
    expect(await sum("-1", "uxtw")).toBe("x11 = 100 + 4294967295 (w10 read as unsigned) = 4294967395");
    expect(await sum("-1", "sxtw 2")).toBe("x11 = 100 + (\u22121) \u00d7 4 = 96");
    expect(await sum("0x1ff", "uxtb 2")).toBe("x11 = 100 + 255 (w10's low byte) \u00d7 4 = 1120");
    expect(await sum("0x1fe", "sxtb 2")).toBe("x11 = 100 + (\u22122) (w10's low byte) \u00d7 4 = 92");
    expect(await sum("3", "uxtb 2")).toBe("x11 = 100 + 3 \u00d7 4 = 112");
  });

  it("is said with it in a comparison too", async () => {
    const source = program("        mov x9, 100\n        mov w10, 0x1ff\n        cmp x9, w10, uxtb 2 // byte\n        mov w10, 5\n        cmp x9, w10, sxtw 2 // word");
    expect(await said(source, "// byte")).toEqual(["x9 is 100: less than 1020 (w10's low byte \u00d7 4)"]);
    expect(await said(source, "// word")).toEqual(["x9 is 100: more than 20 (w10 \u00d7 4)"]);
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

  it("has one way of saying a base's parts: by bytes where the run shows no row, there and in the function it goes to", async () => {
    const source = program(`        ldr x9, =three // base
        ldp x10, x11, [x9]
        stp x10, x11, [fp, copy_s] // two
        ldr x10, [x9, 16] // third
        str x10, [fp, copy_s + 16]
        add x0, fp, copy_s
        bl last
        add x9, fp, row_s
        mov x10, 1
        str w10, [x9, x10, lsl 2] // index
        stp w10, w10, [fp, row_s] // pair`, {
      head: "copy_s = 16\nrow_s = 40\n",
      data: "        .balign 8\nthree:  .dword 100, 20, 3",
      after: "last:   ldr x0, [x0, 16] // given\n        ret",
    });
    expect(await said(source, "// two")).toEqual(["copy_s = 100 and copy_s + 8 = 20"]);
    expect(await said(source, "// third")).toEqual(["x10 = three + 16 = 3"]);
    expect(await said(source, "// given")).toEqual(["x0 = main's copy_s + 16 = 3"]);
    expect(await said(source, "// index")).toEqual(["row_s[1] = 1"]);
    expect(await said(source, "// pair")).toEqual(["row_s = 1 and row_s[1] = 1"]);
  });

  it("is an element's in a slot that only the function it goes to walks along", async () => {
    const source = program("        add x0, fp, row_s\n        mov w1, 1\n        bl walk", {
      head: "row_s = 40\n",
      after: "walk:   str w1, [x0, w1, sxtw 2]\n        str w1, [x0]\n        ldr w2, [x0] // first\n        ret",
    });
    expect(await said(source, "// first")).toEqual(["w2 = main's row_s[0] = 1"]);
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

  it("is the base's alone where the offset moves the base first, whatever name the offset has", async () => {
    const source = program(`        mov x9, 5
        str x9, [sp, SMALL]! // store
        str x19, [sp, SMALL]! // save
        stp x9, x9, [sp, SMALL]! // two
        add sp, sp, 48`, { head: "SMALL = -16\n" });
    expect(await said(source, "// store")).toEqual(["sp moves down 16 bytes, and [sp] = 5"]);
    expect(await said(source, "// save")).toEqual(["sp moves down 16 bytes, and saves x19 in the frame"]);
    expect(await said(source, "// two")).toEqual(["sp moves down 16 bytes, and [sp] = 5 and [sp, 8] = 5"]);
  });

  it("is the one on the line where m4 has a register under the same name", async () => {
    const source = program("        ldr x9, =total // address\n        ldr w10, [x9] // value", { head: "define(total, w19)\n", data: "total:  .word 7" });
    expect(await said(source, "// address")).toEqual(["x9 = the address of total"]);
    expect(await said(source, "// value")).toEqual(["w10 = total = 7"]);
  });

  it("is in hex for what the C library keeps of its own", async () => {
    const source = program("        ldr x9, =stdin\n        ldr x10, [x9] // stream\n        mov x11, x10 // copy");
    expect(await said(source, "// stream")).toEqual([expect.stringMatching(/^x10 = stdin = 0xffff[\da-f]{4}$/)]);
    expect(await said(source, "// copy")).toEqual([expect.stringMatching(/^x11 = x10 = 0xffff[\da-f]{4}$/)]);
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

  it("of a byte has its character, a space or later, also outside a string", async () => {
    const source = program("        ldr x9, =odd\n        ldrb w10, [x9] // digit\n        ldrb w11, [x9, 1] // space\n        ldrb w12, [x9, 2] // small\n        ldr x9, =text\n        ldrb w13, [x9, 1] // line", {
      data: 'odd:    .byte 48, 32, 10\ntext:   .string "7\\n"',
    });
    expect(await said(source, "// digit")).toEqual(["w10 = odd[0] = 48 '0'"]);
    expect(await said(source, "// space")).toEqual(["w11 = odd[1] = 32 ' '"]);
    expect(await said(source, "// small")).toEqual(["w12 = odd[2] = 10"]);
    expect(await said(source, "// line")).toEqual(["w13 = text[1] = '\\n'"]);
  });

  it("in a d or s register is whole where its data is whole numbers of that size, and NaN where a compiler wrote it as two words", async () => {
    const source = program("        ldr x9, =less\n        ldr d1, [x9] // less\n        ldr x9, =nan\n        ldr d2, [x9] // nan\n        ldr x9, =small\n        ldr s3, [x9] // small", {
      data: "        .balign 8\nless:   .dword -5\nnan:    .word 0, 2146959360\nsmall:  .word -5",
    });
    expect((await said(source, "// less"))[0]).toMatch(/ = −5$/);
    expect((await said(source, "// nan"))[0]).toMatch(/ = NaN$/);
    expect((await said(source, "// small"))[0]).toMatch(/ = −5$/);
  });

  it("in an s register is a float where the data has no directive that says so", async () => {
    const source = program("        fmov s0, 1.25\n        ldr x9, =room\n        str s0, [x9]\n        ldr s1, [x9] // back", { data: "room:   .skip 8" });
    expect((await said(source, "// back"))[0]).toMatch(/ = 1\.25$/);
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
        fneg d7, d3 // minus
        fsub d16, d1, d1 // none
        fsub d17, d1, d3 // whole`;
    const source = program(body, { data });
    expect(await said(source, "// pi")).toEqual(["d1 = pi ≈ 3.14159"]);
    expect(await said(source, "// big")).toEqual(["d2 = pi + 8 = 1e300"]);
    expect(await said(source, "// over")).toEqual(["d4 = 1e300 × 1e300 = infinity"]);
    expect(await said(source, "// under")).toEqual(["d5 = −(infinity) = −infinity"]);
    expect(await said(source, "// nothing")).toEqual(["d6 = 0 ÷ 0 = NaN"]);
    expect(await said(source, "// minus")).toEqual(["d7 = −(0) = −0"]);
    expect(await said(source, "// none")).toEqual(["d16 = 3.14159 − 3.14159 = 0"]);
    expect(await said(source, "// whole")).toEqual(["d17 = 3.14159 − 0 ≈ 3.14159"]);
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
        mov w19, w0
        fmov d0, 5.0
        bl half
        fmov d8, d0
        bl show`;
    const source = program(body, { after, data: 'text:   .string "x"' });
    const line = (text: string) => source.split("\n").findIndex((each) => each.includes(text)) + 1;
    expect(await said(source, "bl sum3")).toEqual([`calls sum3 with w0 = 1, w1 = 2, w2 = 3; it will come back to line ${line("mov w19, w0")}`]);
    expect(await said(source, "bl half")).toEqual([`calls half with d0 = 5; it will come back to line ${line("fmov d8, d0")}`]);
    expect(await said(source, "bl show")).toEqual([`calls show; it will come back to line ${line("bl show") + 1}`]);
    expect(await said(source, "ret")).toEqual([
      `sum3 returns 6 to line ${line("mov w19, w0")}`,
      `half returns 2.5 to line ${line("fmov d8, d0")}`,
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

  it("is by the function's name where a register has it too", async () => {
    const source = program("        bl b1 // byte\n        bl w3 // word\n        ldr x9, =b1\n        blr x9 // pointer", {
      after: "b1:     mov w0, 2\n        ret\nw3:     mov w0, 6\n        ret",
    });
    expect(await said(source, "// byte")).toEqual(["calls b1; it will come back to line 10"]);
    expect(await said(source, "// word")).toEqual(["calls w3; it will come back to line 11"]);
    expect(await said(source, "// pointer")).toEqual(["calls b1; it will come back to line 13"]);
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

  it("leaves nothing in a copy of x9 either", async () => {
    const source = program(`        ldr x0, =text
        bl printf
        mov x19, x9 // copy
        cmp x19, 3 // compare
        str x19, [fp, 16]
        ldr x20, [fp, 16] // back
        mov w21, w9
        add w22, w21, 1 // half
        fmov d1, d2 // float
        fadd d3, d1, d1 // sum
        mov x10, 2
        stp x10, x9, [fp, 16]
        ldp x11, x12, [fp, 16]
        mov x13, x12 // second`, { data: 'text:   .string "four"' });
    expect(await said(source, "// copy")).toEqual(["mov uses x9, which was lost in the call"]);
    expect(await said(source, "// compare")).toEqual(["cmp uses x19, which holds what a call left"]);
    expect(await said(source, "// back")).toEqual(["x20 = [fp, 16] = what a call left"]);
    expect(await said(source, "// half")).toEqual(["add uses w21, which holds what a call left"]);
    expect(await said(source, "// float")).toEqual(["fmov uses d2, which was lost in the call"]);
    expect(await said(source, "// sum")).toEqual(["fadd uses d1, which holds what a call left"]);
    expect(await said(source, "// second")).toEqual(["mov uses x12, which holds what a call left"]);
    const { run } = await runOf(source);
    const rows = registerGroups(run, run.count - 1).flatMap((group) => group.rows);
    expect([9, 19].map((n) => rows.find(({ register }) => register === n)?.value)).toEqual(["lost in the call", "what a call left"]);
  });

  it("gives an answer only when a line after it reads one", async () => {
    const after = `five:   mov w0, 5
        ret // five
save:   mov w0, 45
        ldr x9, =spare
        str w0, [x9]
        ret // save
down:   stp fp, lr, [sp, -16]!
        cbz w0, 1f
        sub w0, w0, 1
        bl down
1:      ldp fp, lr, [sp], 16
        ret // down
hand:   stp fp, lr, [sp, -16]!
        bl five
        ldp fp, lr, [sp], 16
        ret // hand
real:   fmov d0, 2.5
        ret // real
six:    mov w0, 6
        ret // six
next:   add w0, w0, 1
        ret
shout:  stp fp, lr, [sp, -16]!
        ldr x0, =text
        bl printf
        ldp fp, lr, [sp], 16
        ret // shout`;
    const body = `        bl save
        mov w0, 1
        bl down
        bl getchar
        bl hand
        b 2f
        nop
2:      mov w19, w0
        bl real
        fadd d8, d0, d0
        bl six
        bl next
        bl shout
        mov w20, w0`;
    const source = program(body, { after, data: 'text:   .string "four"' });
    const answers = async (mark: string) => (await said(source, mark)).map((sentence) => sentence.replace(/ to .*/, ""));
    expect(await answers("// save")).toEqual(["save returns"]);
    expect(await answers("// down")).toEqual(["down returns", "down returns"]);
    expect(await answers("// five")).toEqual(["five returns 5"]);
    expect(await answers("// hand")).toEqual(["hand returns 5"]);
    expect(await answers("// real")).toEqual(["real returns 2.5"]);
    expect(await answers("// six")).toEqual(["six returns 6"]);
    // What printf counted is not shout's own answer.
    expect(await answers("// shout")).toEqual(["shout returns"]);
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
    expect(all[all.length - 1].sentence).toBe("scanf is waiting. Type its input below.");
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

  it("takes a number for one in a window that has not seen it made", async () => {
    const source = program(`        ldr x19, =5000000
        ldr x20, =spare
        add x21, fp, 16
        mov x22, sp
        mov x0, 9001
        bl malloc
        mov x23, x0
        mov x25, x0
        mov w9, 0
        ldr w10, =9000
again:  add x19, x19, 1 // sum
        ldr w11, [x20] // data
        str w11, [x21] // frame
        mov x1, x22 // stack
        mov x24, x23 // copy
        ldr w12, [x24]
        add x25, x25, 1 // walk
        ldrb w12, [x25]
        add w9, w9, 1
        cmp w9, w10
        b.lt again`);
    const { run, said: all } = await runOf(source, { around: 20000 });
    expect(run.recording.first).toBeGreaterThan(0);
    const on = (mark: string) => all.find(({ line }) => source.split("\n")[line - 1].includes(mark))!.sentence;
    expect(on("// sum")).toMatch(/^x19 = 500\d{4} \+ 1 = 500\d{4}$/);
    expect(on("// data")).toBe("w11 = spare = 0");
    expect(on("// frame")).toBe("[x21] = 0");
    expect(on("// stack")).toMatch(/^x1 = x22 = 0x7f/);
    expect(on("// copy")).toMatch(/^x24 = x23 = 0x90/);
    expect(on("// walk")).toMatch(/^x25 = 0x90\w+ \+ 1 = 0x90/);
    expect(registerGroups(run, 0).flatMap(({ rows }) => rows).filter(({ register }) => register === 21)[0].value).toMatch(/^0x7ff/);
  });

  it("has words for a window in the middle of a long run", async () => {
    const source = program("        mov w9, 0\n        mov w10, 9000\nagain:  add w9, w9, 1 // sum\n        cmp w9, w10\n        b.lt again // loop");
    const { run, said: all } = await runOf(source, { around: 9000 });
    expect(run.recording.first).toBeGreaterThan(0);
    expect(all.find(({ sentence }) => sentence.startsWith("w9 = "))!.sentence).toMatch(/^w9 = (\d+) \+ 1 = \d+$/);
    expect(all.every(({ sentence }) => sentence.length > 0 && sentence.length <= LONGEST_SENTENCE)).toBe(true);
  });
});
