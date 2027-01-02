// @vitest-environment node
// Validates the presentation-side field slicer against machine words the
// real assembler produces: every layout must re-concatenate to exactly the
// 32 bits it was given, and the operand fields must decode to the registers
// the source names. Expected register indices come from the source text (an
// independent statement of intent), never recomputed from the slicer.
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { decodeFields } from "@/lib/emulator/decode-fields";

const nodeRequire = createRequire(import.meta.url);
const wasmNodePath = path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js");
const { Emulator } = nodeRequire(wasmNodePath) as typeof import("@/lib/wasm-node/aarch64_emulator");

/** Assemble a program and return its machine words in program order. */
function assembleWords(source: string): number[] {
  const emu = new Emulator();
  const result = emu.assemble_and_load(source) as {
    success: boolean;
    error?: string;
    instruction_count: number;
  };
  expect(result.success, result.error).toBe(true);
  const base = emu.code_base();
  const words: number[] = [];
  for (let index = 0; index < result.instruction_count; index++) {
    const bytes = emu.get_memory_range(base + index * 4, 4) as Uint8Array;
    words.push(
      ((bytes[0] | (bytes[1] << 8) | (bytes[2] << 16) | (bytes[3] << 24)) >>> 0),
    );
  }
  emu.free();
  return words;
}

function reassembled(word: number): string {
  return decodeFields(word)
    .fields.map((field) => field.value)
    .join("");
}

function expected32(word: number): string {
  let out = "";
  for (let index = 31; index >= 0; index--) out += ((word >>> index) & 1).toString();
  return out;
}

// One instruction per mapped class, drawn from real course-style code.
// Hosted-mode header: the literal-pool `ldr xN, =label` form needs the
// section-aware pipeline, which `.global main` selects.
const PROGRAM = `        .text
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        movz    x19, 0x1234
        movk    x19, 0xbeef, lsl 16
        add     x20, x19, 8
        add     x21, x19, x20
        and     x22, x19, x20
        mul     x23, x19, x20
        udiv    x24, x19, x20
        ldr     x25, =main
        str     x19, [sp, 8]
        ldr     x26, [sp, 8]
        ldr     w27, [x19, x20, lsl 2]
        add     x28, sp, x19
        cmp     x19, 0
        b.ne    skip
        cbz     x19, skip
skip:
        bl      leaf
        b       done
leaf:
        ret
done:
        mov     x0, 0
        mov     x8, 93
        svc     0
        ldp     x29, x30, [sp], 16
`;

describe("decodeFields", () => {
  it("re-concatenates every assembled word to exactly its 32 bits", () => {
    for (const word of assembleWords(PROGRAM)) {
      expect(reassembled(word), `word 0x${word.toString(16)}`).toBe(expected32(word));
    }
  });

  it("slices movz into the move-wide layout with Rd as the destination", () => {
    // movz x19, 42 assembles to 0xd2800553 (verified against the emulator's
    // own disassembly panel): sf=1 opc=10 hw=00 imm16=42 Rd=19.
    const decoded = decodeFields(0xd2800553);
    const labels = decoded.fields.map((field) => field.label);
    expect(labels).toEqual(["sf", "opc", "100101", "hw", "imm16", "Rd"]);
    expect(decoded.fields[4].meaning).toBe("42");
    expect(decoded.fields[5].meaning).toBe("x19");
    expect(decoded.destIndex).toBe(5);
  });

  it("slices a register-offset load into Rm/option/S, never a fabricated imm9", () => {
    // Routed through the pre/post-index layout, this word shows a fabricated
    // imm9 box, a `0` box reading 1, and no index register at all.
    const [word] = assembleWords(
      "        .text\n        .global main\nmain:\n        ldr     w0, [x1, x2, lsl 2]\n        ret\n",
    );
    const decoded = decodeFields(word);
    const labels = decoded.fields.map((field) => field.label);
    expect(labels).toContain("Rm");
    expect(labels).toContain("option");
    expect(labels).toContain("S");
    expect(labels).not.toContain("imm9");
    const rm = decoded.fields.find((field) => field.label === "Rm");
    expect(rm?.meaning).toContain("x2");
    const option = decoded.fields.find((field) => field.label === "option");
    expect(option?.meaning).toBe("lsl");
  });

  it("names the register a load from a label fills", () => {
    // Words from GNU as: ldr w9, ldr x9, ldr s1, ldr d1 and ldrsw x9.
    const loads: [string, number][] = [
      ["w9", 0x18000049], ["x9", 0x58000049], ["s1", 0x1c000041], ["d1", 0x5c000041], ["x9", 0x98000049],
    ];
    for (const [name, word] of loads) {
      const decoded = decodeFields(word);
      expect(decoded.fields[decoded.destIndex!].meaning).toBe(name);
    }
  });

  it("names the register a load or a store uses, whichever width it widens to", () => {
    const lines: [string, string, boolean][] = [
      ["ldrsw x6, [sp, 8]", "x6", true], ["ldrsw x6, [sp, x1]", "x6", true], ["ldursw x6, [sp, 1]", "x6", true],
      ["ldursb x6, [sp, 1]", "x6", true], ["ldursb w6, [sp, 1]", "w6", true], ["ldrsh x6, [sp], 2", "x6", true],
      ["ldrsb w6, [sp]", "w6", true], ["ldrb w6, [sp]", "w6", true], ["ldur x6, [sp, 1]", "x6", true],
      ["ldr b6, [sp]", "b6", true], ["ldr h6, [sp]", "h6", true], ["ldr s6, [sp, x1]", "s6", true],
      ["ldr d6, [sp], 8", "d6", true], ["ldr q6, [sp]", "q6", true],
      ["str q6, [sp]", "q6", false], ["str d6, [sp]", "d6", false], ["sturh w6, [sp, 1]", "w6", false],
    ];
    const words = assembleWords(
      `.text\n.global main\nmain:\n${lines.map(([line]) => `        ${line}\n`).join("")}        ret\n`,
    );
    lines.forEach(([line, name, writes], index) => {
      const decoded = decodeFields(words[index]);
      const rt = decoded.fields.findIndex((field) => field.label === "Rt");
      expect(decoded.fields[rt].meaning, line).toBe(name);
      expect(decoded.destIndex, line).toBe(writes ? rt : null);
    });
  });

  it("marks loads but not stores as register writes", () => {
    const [strWord, ldrWord] = assembleWords(
      ".text\n.global main\nmain:\n        str x1, [sp, 8]\n        ldr x2, [sp, 8]\n        mov x0, 0\n        mov x8, 93\n        svc 0\n",
    );
    expect(decodeFields(strWord).destIndex).toBeNull();
    const ldr = decodeFields(ldrWord);
    expect(ldr.destIndex).not.toBeNull();
    expect(ldr.fields[ldr.destIndex!].meaning).toBe("x2");
  });

  it("names the condition on a conditional branch", () => {
    const words = assembleWords(
      ".text\n.global main\nmain:\n        cmp x0, 0\n        b.ne out\nout:\n        mov x0, 0\n        mov x8, 93\n        svc 0\n",
    );
    const cond = decodeFields(words[1]);
    const condField = cond.fields.find((field) => field.label === "cond");
    expect(condField?.meaning).toBe("ne");
  });

  it("names register 31 by what its place reads, the stack pointer or zero, and a signed offset in bytes", () => {
    const names = {
      "stp     x29, x30, [sp, -16]!": { imm7: "-16", Rt2: "x30", Rn: "sp", Rt: "x29" },
      "ldp     w19, w20, [sp], 24": { imm7: "24", Rn: "sp" },
      "stp     d8, d9, [sp, 16]": { imm7: "16", Rt2: "d9" },
      "str     xzr, [sp, -32]!": { imm9: "-32", Rn: "sp", Rt: "xzr" },
      "mov     x29, sp": { Rn: "sp", Rd: "x29" },
      "add     sp, sp, 16": { Rn: "sp", Rd: "sp" },
      "cmp     x0, 5": { Rn: "x0", Rd: "xzr" },
      "and     sp, x9, -16": { Rn: "x9", Rd: "sp" },
      "tst     w9, 1": { Rn: "w9", Rd: "wzr" },
      "mul     w9, w9, w0": { Ra: "wzr" },
      "mov     x0, xzr": { Rm: "xzr", Rn: "xzr" },
    };
    for (const [line, meanings] of Object.entries(names)) {
      const [word] = assembleWords(`        .text\n        .global main\nmain:\n        ${line}\n        ret\n`);
      const { fields } = decodeFields(word);
      const found = Object.fromEntries(fields.filter(({ label }) => label in meanings).map(({ label, meaning }) => [label, meaning]));
      expect(found, line).toEqual(meanings);
    }
  });

  it("names the second register of an extended add by the width its extend reads", () => {
    // uxtx and sxtx read all 64 bits; every other extend reads part of a w register.
    const names = {
      "add     x0, sp, w1": ["w1", "uxtw"],
      "sub     x0, sp, w1, lsl 2": ["w1", "uxtw"],
      "cmp     sp, w2": ["w2", "uxtw"],
      "add     x0, sp, x1": ["x1", "uxtx"],
      "add     x0, x2, w1, sxtw 3": ["w1", "sxtw"],
      "add     x0, x2, x1, sxtx": ["x1", "sxtx"],
      "add     w0, w2, w1, uxtb": ["w1", "uxtb"],
    };
    for (const [line, [register, extend]] of Object.entries(names)) {
      const [word] = assembleWords(`        .text\n        .global main\nmain:\n        ${line}\n        ret\n`);
      const { fields } = decodeFields(word);
      const meaning = (label: string) => fields.find((field) => field.label === label)?.meaning;
      expect([meaning("Rm"), meaning("option")], line).toEqual([register, extend]);
    }
  });

  it("slices adc into the with-carry layout with Rd as the destination", () => {
    // adc x0, x1, x2 assembles to 0x9a020020: sf=1 op=0 S=0 Rm=2 Rn=1 Rd=0.
    const decoded = decodeFields(0x9a020020);
    const labels = decoded.fields.map((field) => field.label);
    expect(labels).toEqual(["sf", "op", "S", "11010000", "Rm", "000000", "Rn", "Rd"]);
    expect(decoded.fields[1].meaning).toBe("adc");
    expect(decoded.fields[4].meaning).toBe("x2");
    expect(decoded.fields[6].meaning).toBe("x1");
    expect(decoded.destIndex).toBe(7);
    // sbcs w0, w1, w2 (0x7a020020) reads as the subtracting form at W width.
    const sbcs = decodeFields(0x7a020020);
    expect(sbcs.fields[1].meaning).toBe("sbc");
    expect(sbcs.fields[7].meaning).toBe("w0");
  });

  it("falls back to a single unsplit word for unmapped encodings", () => {
    // An FP data-processing word (fadd d2, d0, d1) is outside the mapped set.
    const decoded = decodeFields(0x1e612802);
    expect(decoded.fields.length).toBe(1);
    expect(decoded.fields[0].bits).toBe(32);
    expect(decoded.destIndex).toBeNull();
  });

  // Words for the six newer classes come from `as` and `objdump -d` on the
  // course server, not from this file's arithmetic.
  it("re-concatenates every word of the newly mapped classes", () => {
    for (const word of [
      0x1f420c20, 0x1f628c20, 0x1f020c20, // fmadd/fnmsub d, fmadd s
      0x1e620c20, 0x1e221c20, 0x1e62fc20, // fcsel eq, ne at S width, nv
      0xdac01020, 0x5ac00820, 0xdac00820, // clz x, rev w, rev32 x
      0xfa410000, 0x7a5f1804, 0xba41b00f, // ccmp reg, ccmp imm, ccmn
      0x1e780000, 0x9e620000, 0x1e650000, // fcvtzs, scvtf, fcvtau
      0x9e18f9e1, 0x1e58f401, 0x9e42f020, // the fixed-point forms
    ]) {
      expect(reassembled(word), `word 0x${word.toString(16)}`).toBe(expected32(word));
    }
  });

  it("names the addend of an fp 3-source word", () => {
    // fmadd d0, d1, d2, d3 = 0x1f420c20. Ra is the addend, not a source
    // of the product, which is the whole reason the strip splits it out.
    const decoded = decodeFields(0x1f420c20);
    const labels = decoded.fields.map((field) => field.label);
    expect(labels).toEqual(["000", "11111", "ftype", "o1", "Rm", "o0", "Ra", "Rn", "Rd"]);
    const at = (label: string) => decoded.fields.find((f) => f.label === label);
    expect(at("o0")?.meaning).toBe("fmadd");
    expect(at("Ra")?.meaning).toBe("d3");
    expect(at("Rm")?.meaning).toBe("d2");
    expect(decoded.fields[decoded.destIndex!].meaning).toBe("d0");
    // fnmsub s0, s1, s2, s3 reads the other o1/o0 pair at S width.
    const single = decodeFields(0x1f228c20);
    expect(single.fields.find((f) => f.label === "o0")?.meaning).toBe("fnmsub");
    expect(single.fields.find((f) => f.label === "Ra")?.meaning).toBe("s3");
  });

  it("names the condition of an fp conditional select", () => {
    // fcsel d0, d1, d2, eq = 0x1e620c20; the S-width ne form is 0x1e221c20.
    const decoded = decodeFields(0x1e620c20);
    const labels = decoded.fields.map((field) => field.label);
    expect(labels).toEqual(["000", "11110", "ftype", "1", "Rm", "cond", "11", "Rn", "Rd"]);
    expect(decoded.fields.find((f) => f.label === "cond")?.meaning).toBe("eq");
    expect(decoded.fields.find((f) => f.label === "Rn")?.meaning).toBe("d1");
    expect(decoded.fields[decoded.destIndex!].meaning).toBe("d0");
    const single = decodeFields(0x1e221c20);
    expect(single.fields.find((f) => f.label === "cond")?.meaning).toBe("ne");
    expect(single.fields.find((f) => f.label === "Rm")?.meaning).toBe("s2");
  });

  it("keys a one-source word on the opcode AND the width", () => {
    // rev w0, w1 (0x5ac00820) and rev32 x0, x1 (0xdac00820) share opcode
    // 000010: reading the opcode alone shows one as the other.
    const revW = decodeFields(0x5ac00820);
    const labels = revW.fields.map((field) => field.label);
    expect(labels).toEqual(["sf", "1", "S", "11010110", "00000", "opcode", "Rn", "Rd"]);
    expect(revW.fields.find((f) => f.label === "opcode")?.meaning).toBe("rev");
    expect(revW.fields[revW.destIndex!].meaning).toBe("w0");
    const rev32X = decodeFields(0xdac00820);
    expect(rev32X.fields.find((f) => f.label === "opcode")?.meaning).toBe("rev32");
    expect(rev32X.fields[rev32X.destIndex!].meaning).toBe("x0");
    expect(decodeFields(0xdac01020).fields.find((f) => f.label === "opcode")?.meaning).toBe("clz");
    // The 2-source group next door keeps its own layout.
    expect(decodeFields(0x9ac20820).fields.map((f) => f.label)).toContain("Rm");
  });

  it("splits a conditional compare and marks no register write", () => {
    // ccmp x0, x1, #0, eq = 0xfa410000, the register form.
    const reg = decodeFields(0xfa410000);
    const labels = reg.fields.map((field) => field.label);
    expect(labels).toEqual([
      "sf", "op", "S", "11010010", "Rm/imm5", "cond", "imm", "o2", "Rn", "o3", "nzcv",
    ]);
    expect(reg.fields.find((f) => f.label === "op")?.meaning).toBe("ccmp");
    expect(reg.fields.find((f) => f.label === "Rm/imm5")?.meaning).toBe("x1");
    expect(reg.destIndex).toBeNull();
    // ccmp w0, #31, #4, ne = 0x7a5f1804: bit 11 flips the same field to
    // an immediate, and the nzcv nibble is the flags the false path sets.
    const imm = decodeFields(0x7a5f1804);
    expect(imm.fields.find((f) => f.label === "Rm/imm5")?.meaning).toBe("31");
    expect(imm.fields.find((f) => f.label === "cond")?.meaning).toBe("ne");
    expect(imm.fields.find((f) => f.label === "nzcv")?.value).toBe("0100");
    // ccmn x0, x1, #15, lt = 0xba41b00f is the adding form.
    expect(decodeFields(0xba41b00f).fields.find((f) => f.label === "op")?.meaning).toBe("ccmn");
  });

  it("joins rmode and opcode into the conversion mnemonic", () => {
    // fcvtzs w0, d0 = 0x1e780000: rmode 11 and opcode 000 each carry half
    // the name, so neither field names the instruction on its own.
    const toInt = decodeFields(0x1e780000);
    const labels = toInt.fields.map((field) => field.label);
    expect(labels).toEqual([
      "sf", "00", "11110", "ftype", "1", "rmode", "opcode", "000000", "Rn", "Rd",
    ]);
    expect(toInt.fields.find((f) => f.label === "opcode")?.meaning).toBe("fcvtzs");
    expect(toInt.fields.find((f) => f.label === "Rn")?.meaning).toBe("d0");
    expect(toInt.fields[toInt.destIndex!].meaning).toBe("w0");
    // scvtf d0, x0 = 0x9e620000 runs the other way, so the register kinds
    // swap sides.
    const fromInt = decodeFields(0x9e620000);
    expect(fromInt.fields.find((f) => f.label === "opcode")?.meaning).toBe("scvtf");
    expect(fromInt.fields.find((f) => f.label === "Rn")?.meaning).toBe("x0");
    expect(fromInt.fields[fromInt.destIndex!].meaning).toBe("d0");
    expect(decodeFields(0x1e650000).fields.find((f) => f.label === "opcode")?.meaning).toBe("fcvtau");
  });

  // The optimized-gcc reach: fp compares, extr, ldpsw and brk. Each word is
  // the assembler's; the expected fields are read off the source line.
  const reach = assembleWords(`        .text
        .global main
main:
        fcmp    d0, d1
        fcmpe   s2, #0.0
        fccmp   d0, d1, 4, ne
        fccmpe  s1, s2, 0, ge
        extr    x0, x1, x2, 12
        ldpsw   x3, x4, [x5, 8]
        ldp     d8, d9, [sp], 16
        brk     0x3e8
        svc     0
`);
  const field = (word: number, label: string) =>
    decodeFields(word).fields.find((f) => f.label === label);

  it("re-concatenates every word of the compare, extract, pair and brk layouts", () => {
    expect(reach).toHaveLength(9);
    for (const word of reach) {
      expect(decodeFields(word).fields.length, `word 0x${word.toString(16)}`).toBeGreaterThan(1);
      expect(reassembled(word), `word 0x${word.toString(16)}`).toBe(expected32(word));
    }
  });

  it("splits an fp compare, names its form, and marks no register write", () => {
    const [fcmp, fcmpeZero] = reach;
    expect(decodeFields(fcmp).fields.map((f) => f.label)).toEqual([
      "000", "11110", "ftype", "1", "Rm", "001000", "Rn", "opc",
    ]);
    expect(field(fcmp, "Rm")?.meaning).toBe("d1");
    expect(field(fcmp, "Rn")?.meaning).toBe("d0");
    expect(field(fcmp, "opc")?.meaning).toBe("fcmp");
    expect(decodeFields(fcmp).destIndex).toBeNull();
    // The #0.0 form leaves Rm zero and unused.
    expect(field(fcmpeZero, "opc")?.meaning).toBe("fcmpe with #0.0");
    expect(field(fcmpeZero, "Rm")?.meaning).toBe("unused");
    expect(field(fcmpeZero, "Rn")?.meaning).toBe("s2");
  });

  it("splits an fp conditional compare like ccmp", () => {
    const [, , fccmp, fccmpe] = reach;
    expect(decodeFields(fccmp).fields.map((f) => f.label)).toEqual([
      "000", "11110", "ftype", "1", "Rm", "cond", "01", "Rn", "op", "nzcv",
    ]);
    expect(field(fccmp, "cond")?.meaning).toBe("ne");
    expect(field(fccmp, "op")?.meaning).toBe("fccmp");
    expect(field(fccmp, "nzcv")?.value).toBe("0100");
    expect(decodeFields(fccmp).destIndex).toBeNull();
    expect(field(fccmpe, "op")?.meaning).toBe("fccmpe");
    expect(field(fccmpe, "cond")?.meaning).toBe("ge");
    expect(field(fccmpe, "Rm")?.meaning).toBe("s2");
  });

  it("splits extr with Rd as the destination", () => {
    const extr = reach[4];
    const decoded = decodeFields(extr);
    expect(decoded.fields.map((f) => f.label)).toEqual([
      "sf", "00", "100111", "N", "0", "Rm", "imms", "Rn", "Rd",
    ]);
    expect(field(extr, "imms")?.meaning).toBe("from bit 12");
    expect(field(extr, "Rm")?.meaning).toBe("x2");
    expect(field(extr, "Rn")?.meaning).toBe("x1");
    expect(decoded.fields[decoded.destIndex!].meaning).toBe("x0");
  });

  it("names ldpsw, and the fp registers of an fp pair", () => {
    const [, , , , , ldpsw, ldpD] = reach;
    expect(field(ldpsw, "L")?.meaning).toBe("ldpsw");
    expect(field(ldpsw, "Rt")?.meaning).toBe("x3");
    expect(field(ldpsw, "Rt2")?.meaning).toBe("x4");
    // opc 01 on the fp registers is the D width, not ldpsw.
    expect(field(ldpD, "L")?.meaning).toBe("ldp");
    expect(field(ldpD, "Rt")?.meaning).toBe("d8");
    expect(field(ldpD, "Rt2")?.meaning).toBe("d9");
  });

  it("tells brk from svc in the exception layout", () => {
    const [brk, svc] = reach.slice(7);
    expect(field(brk, "opc")?.meaning).toBe("brk");
    expect(field(brk, "imm16")?.meaning).toBe("1000");
    expect(field(svc, "opc")?.meaning).toBe("svc");
  });

  it("names both sides of an fmov, a vector's high half among them", () => {
    const words = assembleWords(
      "        .text\n        .global main\nmain:   fmov    d0, x19\n        fmov    x19, d0\n        fmov    v3.d[1], x20\n        fmov    x20, v3.d[1]\n        ret\n",
    );
    const named = words.slice(0, 4).map((word) => {
      const { fields } = decodeFields(word);
      return ["Rd", "Rn"].map((label) => fields.find((field) => field.label === label)?.meaning);
    });
    expect(named).toEqual([["d0", "x19"], ["x19", "d0"], ["v3.d[1]", "x20"], ["x20", "v3.d[1]"]]);
  });

  it("reads the fixed-point scale as 64 minus the field", () => {
    // fcvtzs w1, d0, #3 = 0x1e58f401: bit 21 is 0 and the scale field
    // holds 61, which is what a reader has to invert to see the #3.
    const decoded = decodeFields(0x1e58f401);
    const labels = decoded.fields.map((field) => field.label);
    expect(labels).toEqual([
      "sf", "00", "11110", "ftype", "0", "rmode", "opcode", "scale", "Rn", "Rd",
    ]);
    const scale = decoded.fields.find((f) => f.label === "scale");
    expect(scale?.value).toBe("111101");
    expect(scale?.meaning).toBe("#3 fraction bits");
    expect(decoded.fields.find((f) => f.label === "opcode")?.meaning).toBe("fcvtzs");
    expect(decoded.fields[decoded.destIndex!].meaning).toBe("w1");
    // scvtf d0, x1, #4 = 0x9e42f020 scales the other direction.
    const from = decodeFields(0x9e42f020);
    expect(from.fields.find((f) => f.label === "scale")?.meaning).toBe("#4 fraction bits");
    expect(from.fields.find((f) => f.label === "Rn")?.meaning).toBe("x1");
    // The integer form of the same mnemonic keeps the fixed-zero field.
    expect(decodeFields(0x1e780000).fields.map((f) => f.label)).toContain("000000");
  });
});
