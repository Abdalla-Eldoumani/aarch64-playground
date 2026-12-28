import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { REFERENCE_INSTRUCTIONS } from "@/lib/content/reference-data";
import { decodeFields } from "@/lib/emulator/decode-fields";
import { registerUse } from "@/lib/emulator/shared-registers";

// registerUse, and the registers the decode strip names, against the machine:
// every operand shape the assembler takes is run with each of its registers
// changed in turn. A register is read when something else comes out for it,
// and set when it holds another value afterwards.

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");
const emu = new Emulator();
afterAll(() => emu.free());

/** The places the examples name; each program here has one, `lab`. */
const PLACE = /\b(label|msg|loop|done|even|odd)\b/g;
/** The conditions and their other names: one of them stands for all. */
const CONDITION = /\b(eq|ne|cs|hs|cc|lo|mi|pl|vs|vc|hi|ls|ge|lt|gt|le)\b/g;

/**
 * One line for each shape of each instruction, its general registers renamed
 * x19, x20, x21 and so on in the order they are written, so that no two
 * operands are one register. Left out is what no run can show: a zero
 * register, the second choice of a condition that always holds, and a sum of
 * sp and a small number of which only the flags are kept. A bit field of the
 * whole register keeps nothing of it either: a shape's last line has a part.
 */
function shapes(): string[] {
  const file = fs.readFileSync(path.join(process.cwd(), "../emulator/tests/operand-shapes.txt"), "utf8").replaceAll("\r\n", "\n");
  const start = file.indexOf("\n[builds]\n") + 1;
  const builds = file.slice(start, file.indexOf("\n[", start)).split("\n");
  const examples = REFERENCE_INSTRUCTIONS.flatMap((entry) => entry.example.split("\n"));
  const byShape = new Map<string, string>();
  for (const line of [...builds, ...examples]) {
    let next = 19;
    const renamed = line
      .replace(/\/\/.*$/, "")
      .trim()
      .toLowerCase()
      .replace(PLACE, "lab")
      .replace(/\b(?:([xw])(?:[0-9]|[12][0-9]|30)|fp|lr)\b/g, (_, width = "x") => `${width}${next++}`);
    const shape = renamed
      .replace(/(?<![\w.])(0x[0-9a-f]+|\d*\.?\d+(e-?\d+)?)\.?/g, "1")
      .replace(CONDITION, "eq")
      .replace(/[\s#+-]+/g, " ");
    if (/^[a-z][\w.]*(\s|$)/.test(renamed) && !/\b[xw]zr\b|\b(al|nv)$|^cmn\s+w?sp\b/.test(renamed)) byShape.set(shape, renamed);
  }
  return [...byShape.values()];
}

const QUADS = Array.from({ length: 64 }, (_, i) => `0x${(0x3ff0123456789abcn + BigInt(i) * 0x0001111122223333n).toString(16)}`).join(", ");
/** The 32 vector registers hold the first 512 bytes of data, and so does the stack where the line reads it: main starts with none. */
const vectors = (name: string) =>
  Array.from({ length: 8 }, (_, i) => `        ${name}     {v${i * 4}.2d, v${i * 4 + 1}.2d, v${i * 4 + 2}.2d, v${i * 4 + 3}.2d}, [x9], 64`).join("\n");
const programFor = (line: string, flags: string) => `        .data
        .balign 16
data:   .dword ${QUADS}
        .skip 4096
        .text
        .balign 4
        .global main
main:   ldr     x9, =data
${vectors("ld1")}
${line.includes("[sp") ? `        sub     sp, sp, 512\n        mov     x9, sp\n${vectors("st1")}` : ""}
        mov     x9, 1
        mov     x10, 0x8000000000000000
        ${flags}
here:   ${line}
        nop
lab:    nop
        mov     w0, 0
        ret
`;

type Values = Map<number, bigint>;
const ALL_ONES = 0xffff_ffff_ffff_ffffn;

/**
 * What the registers start from, and the compare that sets the flags, round
 * by round: between them every condition holds once and fails once, two equal
 * numbers are compared, and two are added that carry.
 */
const ROUNDS = [
  { flags: "cmp     xzr, xzr", numbers: [0x1234_5678_9abc_def1n, 0x65n, 0x6n, 0x5n, 0x7n] },
  { flags: "cmp     xzr, x9", numbers: [0x65n, 0x65n, 0x65n, 0x65n, 0x65n] },
  { flags: "cmp     x9, xzr", numbers: [ALL_ONES, 1n, 1n, 1n, 1n] },
  { flags: "cmp     x10, x9", numbers: [0x1234_5678_9abc_def1n, 0x65n, 0x6n, 0x5n, 0x7n] },
];

interface Seen {
  word: number;
  reads: Set<number>;
  sets: Set<number>;
}

/** What the machine reads and sets of `registers` when it runs `line`; null when the line does not build or run here. */
function watch(line: string, registers: number[]): Seen | null {
  const seen: Seen = { word: 0, reads: new Set(), sets: new Set() };
  for (const { flags, numbers } of ROUNDS) {
    const loaded = emu.assemble_and_load(programFor(line, flags)) as { success: boolean };
    if (!loaded.success) return null;
    const at = (name: string) => Number(emu.resolve_label(name));
    const [here, data] = [at("here"), at("data")];
    emu.set_breakpoint(here);
    emu.run_until_break(1000);
    emu.clear_all_breakpoints();
    const read = (from: number, length: number) => Buffer.from(emu.get_memory_range(from, length)).toString("base64");
    seen.word = Buffer.from(emu.get_memory_range(here, 4)).readInt32LE();
    emu.save_state("here");

    const run = (values: Values) => {
      emu.load_state("here");
      for (const [register, value] of values) emu.set_register(register, value);
      const before = Array.from({ length: 29 }, (_, i) => emu.get_register(i));
      const { error } = emu.step() as { error?: string };
      const sp = emu.get_sp();
      return {
        before,
        registers: before.map((_, i) => emu.get_register(i)),
        rest: [error, sp, emu.get_pc(), emu.get_nzcv(), ...emu.get_vector_registers(), read(data, 768), read(Number(sp) - 64, 256)].join(),
        faulted: error !== undefined,
      };
    };
    // Which registers have to hold an address, or a small number beside one, is found by trying.
    let start: Values | undefined;
    for (const from of [numbers, numbers.slice(1)]) {
      for (let pick = 0; pick < 1 << registers.length && !start; pick++) {
        const values: Values = new Map(registers.map((r, i) => [r, (pick >> i) & 1 ? BigInt(data + 128 + i * 64) : from[i]]));
        if (!run(values).faulted) start = values;
      }
    }
    if (!start) return null;
    const base = run(start);
    base.before.forEach((value, register) => base.registers[register] !== value && seen.sets.add(register));
    for (const [register, value] of start) {
      for (const other of [0n, value ^ ALL_ONES, BigInt.asUintN(64, value + 8n), value ^ 1n]) {
        const now = run(new Map(start).set(register, other));
        const result = now.registers[register];
        if (result !== other) seen.sets.add(register);
        const elsewhere = now.registers.some((held, i) => i !== register && held !== base.registers[i]);
        if (elsewhere || now.rest !== base.rest || (result !== other && result !== base.registers[register])) seen.reads.add(register);
      }
    }
  }
  return seen;
}

describe("the registers each instruction reads and sets", () => {
  it("are those the machine reads and sets, in every operand shape, and the decode strip names them so", { timeout: 120_000 }, () => {
    const wrong: string[] = [];
    const leftOut: string[] = [];
    const compared = new Set<string>();
    for (const line of shapes()) {
      const registers = [...line.matchAll(/\b[xw](19|2[0-8])\b/g)].map((m) => Number(m[1]));
      const machine = watch(line, registers);
      if (!machine) {
        leftOut.push(line);
        continue;
      }
      compared.add(line.split(/\s/)[0].replace(/^b\..*/, "b.cond"));
      const { word, reads, sets } = machine;
      // Any register the table names beside the line's own is wrong too, but for sp, the zero register and lr.
      const list = (all: Iterable<number>) => [...new Set(all)].filter((r) => r < 30).sort((a, b) => a - b).map((r) => `x${r}`).join(" ") || "none";
      const table = registerUse(word);
      if (list(table.reads) !== list(reads)) wrong.push(`${line}: reads ${list(reads)}, not ${list(table.reads)}`);
      if (list(table.sets) !== list(sets)) wrong.push(`${line}: sets ${list(sets)}, not ${list(table.sets)}`);
      const { fields, destIndex } = decodeFields(word);
      fields.forEach((field, i) => {
        const named = field.kind === "register" && /^[xw](\d+)$/.exec(field.meaning ?? "")?.[1];
        if (!named || line === "ret") return; // ret names no register: its x30 is implied
        const set = i === destIndex || (field.label === "Rt2" && destIndex !== null);
        if (!(set ? sets : reads).has(Number(named))) wrong.push(`${line}: the strip gives ${field.label} as ${field.meaning}`);
      });
    }
    expect(wrong).toEqual([]);
    // brk stops the program, so it has no register to compare. Every other shape has to run.
    expect(leftOut).toEqual(["brk 'a'", "brk #1000", "brk lab"]);
    const names = new Set(REFERENCE_INSTRUCTIONS.map((entry) => entry.mnemonic));
    expect([...names].filter((name) => !compared.has(name))).toEqual(["brk"]);
  });
});
