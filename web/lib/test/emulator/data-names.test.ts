// The names a program gives its data, read off the source, and what stands in
// memory under each of them.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withoutComment } from "@/lib/asm/without-comment";
import { dataNames, readData } from "@/lib/emulator/data-names";
import { EXAMPLES } from "@/lib/playground/example-catalog";
import { combineSources } from "@/lib/playground/file-map";

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import("@/lib/wasm-node/aarch64_emulator");

const SOURCE = `        .data
msg:    .string "x: %d, y\\n"        // a greeting: with a colon
table:  .word   1, 2, 3
        .word   -4
half:   .hword  -5
far:    .dword  0x100000000
ratio:  .double 1.5, 2.25
/* old: .word 9 */
one:
two:    .byte   7
        .bss
buf:    .skip   16
        .text
fmt:    .string "%d"
main:   mov     w0, 0
done:   ret
`;

describe("dataNames", () => {
  it("names each label that data follows, in order, and no label of code or of a comment", () => {
    expect(dataNames(SOURCE)).toEqual([
      { name: "msg", kind: "text", size: 0, written: ['"x: %d, y\\n"'] },
      { name: "table", kind: "numbers", size: 4, written: ["1", "2", "3", "-4"] },
      { name: "half", kind: "numbers", size: 2, written: ["-5"] },
      { name: "far", kind: "numbers", size: 8, written: ["0x100000000"] },
      { name: "ratio", kind: "floats", size: 8, written: ["1.5", "2.25"] },
      { name: "one", kind: "numbers", size: 1, written: ["7"] },
      { name: "two", kind: "numbers", size: 1, written: ["7"] },
      { name: "buf", kind: "room", size: 0, written: ["16"] },
      { name: "fmt", kind: "text", size: 0, written: ['"%d"'] },
    ]);
  });
});

describe("readData", () => {
  const memory = new Uint8Array(128);
  const view = new DataView(memory.buffer);
  const at = (addr: number, len: number) => memory.subarray(addr, addr + len);
  const read = (name: string, addr: number) => readData(dataNames(SOURCE).find((d) => d.name === name)!, addr, at);

  it("reads text to its zero byte, numbers with their sign, and says where room is", () => {
    memory.set(new TextEncoder().encode("hi\n"), 0);
    [1, 2, 3, -4].forEach((value, i) => view.setInt32(64 + 4 * i, value, true));
    view.setInt16(80, -5, true);
    view.setBigInt64(88, BigInt(0x100000000), true);
    view.setFloat64(96, 1.5, true);
    view.setFloat64(104, 2.25, true);
    expect(read("msg", 0)).toBe('"hi\\n"');
    expect(read("table", 64)).toBe("1  2  3  -4");
    expect(read("half", 80)).toBe("-5");
    expect(read("far", 88)).toBe("4294967296");
    expect(read("ratio", 96)).toBe("1.5  2.25");
    expect(read("buf", 16)).toBe("0x00000010");
  });

  it("shows nothing for numbers that memory does not hold, and says when it shows a part", () => {
    expect(read("table", 120)).toBe("");
    const long = { name: "long", kind: "numbers" as const, size: 1, written: Array<string>(20).fill("0") };
    expect(readData(long, 0, () => new Uint8Array(12)).split(" ").at(-1)).toBe("...");
  });

  /** What the names of `source` read while memory holds `bytes` from 0 on. */
  const readings = (source: string, ...bytes: number[]) =>
    dataNames(source).map((entry) => `${entry.name} ${readData(entry, 0, (addr, len) => Uint8Array.from(bytes).subarray(addr, addr + len))}`);

  it("counts a comma in quotes as a letter", () => {
    expect(readings("seps: .byte ',', 'a', '\\'', ';'", 44, 97, 39, 59, 1)).toEqual(["seps 44  97  39  59"]);
  });

  it("writes a number as the source does, with its sign or without", () => {
    expect(readings("x: .byte 200, -56, 0xff, 5, 'a'", 200, 200, 255, 251, 97)).toEqual(["x 200  -56  255  -5  97"]);
    expect(readings("x: .word 0xdeadbeef", 0xef, 0xbe, 0xad, 0xde)).toEqual(["x 3735928559"]);
  });

  it("reads a number the same way before and after a store", () => {
    expect(readings("x: .byte 5, 'a'", 250, 250)).toEqual(["x 250  250"]);
    expect(readings("x: .byte -1", 250)).toEqual(["x -6"]);
    expect(readings("x: .hword 5", 250, 255)).toEqual(["x -6"]);
  });

  it("reads the same bits as the same number along a row", () => {
    expect(readings("x: .hword 5, 65535", 255, 255, 255, 255)).toEqual(["x 65535  65535"]);
    expect(readings("x: .word 5, 0xffffffff", 254, 255, 255, 255, 255, 255, 255, 255)).toEqual(["x 4294967294  4294967295"]);
    expect(readings("x: .hword 5, -1", 255, 255, 255, 255)).toEqual(["x -1  -1"]);
  });

  it("writes a real number in the fewest digits that read back to it", () => {
    const values = [16777216, 12345678, 123456.789, -0, 0.1, 1e-45, 3.4028234663852886e38, Infinity, -Infinity, NaN];
    const row = (directive: string) => `x: ${directive} ${values.map(() => "0").join()}`;
    expect(readings(row(".single"), ...new Uint8Array(Float32Array.from(values).buffer))).toEqual([
      "x 16777216  12345678  123456.79  -0  0.1  1e-45  3.4028235e+38  inf  -inf  nan",
    ]);
    expect(readings(row(".double"), ...new Uint8Array(Float64Array.from(values).buffer))).toEqual([
      "x 16777216  12345678  123456.789  -0  0.1  1e-45  3.4028234663852886e+38  inf  -inf  nan",
    ]);
  });

  it("leaves out a label whose data is not all of one kind and size", () => {
    const zeros = Array<number>(16).fill(0);
    expect(readings("rec: .word 1\n.byte 2\n.word 3\nnext: .word 1", 1, ...zeros)).toEqual(["rec ", "next 1"]);
    expect(readings("x: .word 1\n.skip 4\n.word 2", 1, ...zeros)).toEqual(["x "]);
    expect(readings("x: .dword 1\n.double 2", 1, ...zeros)).toEqual(["x "]);
    expect(readings("x: .word 1\nx: .word 2", 1, ...zeros)).toEqual(["x "]);
  });

  it("reads no further than a .balign, and not what stands behind one", () => {
    expect(dataNames("x: .balign 8\n.dword 1")).toEqual([]);
    expect(readings("x: .word 1\n.balign 8\n.word 2", 1, 0, 0, 0, 9)).toEqual(["x 1"]);
  });

  it("reads a text of several lines to the zero byte of its last", () => {
    expect(readings('s: .ascii "a"\n.asciz "b"', 97, 98, 0, 99)).toEqual(['s "ab"']);
  });

  it("leaves out a number whose sign the source does not tell", () => {
    expect(readings("x: .byte LIMIT", 200)).toEqual(["x "]);
    expect(readings("x: .byte LIMIT", 100)).toEqual(["x 100"]);
  });

  it("leaves out what stands after a semicolon, which is a comment here", () => {
    expect(readings("x: .byte 1; y: .byte 2", 1, 2)).toEqual(["x 1"]);
  });

  it("reads text with no zero byte no further than its own letters", () => {
    const bytes = [...new TextEncoder().encode("no\tzero, next")];
    expect(readings('s: .ascii "no\\tzero"', ...bytes)).toEqual(['s "no\\tzero"']);
  });
});

const MIXED = `        .data
bytes:  .byte 200, -56, 0xff, 5, 'a', ',', '\\'', ';'
plain:  .byte 200
minus:  .byte -1
half:   .hword 5, 65535
words:  .word 1, -2, 0x80000000, 4294967295, 'A'
quads:  .quad -1, 0xffffffffffffffff, 9223372036854775808
reals:  .double 1.5, -0.25, 1e300, -0.0
small:  .single 0.1, 16777216, 12345678, 123456.789, -0.0
named:  .dword words, main
rec:    .word 1
        .byte 2
        .word 3
pair:   .dword text
        .word 4, 9
        .dword 0
gap:    .word 1
        .skip 8
        .word 2
odd:    .byte 1
late:   .balign 8
        .dword 7
rows:   .word 1, 2
        .word 3
text:   .ascii "no zero"
        .asciz ", then one"
        .text
        .global main
main:   ret
`;

describe("the values shown in a loaded program", () => {
  const folder = path.join(process.cwd(), "public/examples/cpsc355");
  const read = (file: string) => readFileSync(path.join(folder, file), "utf8");
  const programs: [name: string, files: string[]][] = [
    ...EXAMPLES.map(({ stem, files = [] }): [string, string[]] => [stem, [`${stem}.s`, ...files.map((file) => `${stem}/${file}`)].map(read)]),
    ["every kind of number, and records of mixed sizes", [MIXED]],
  ];
  const BYTES = new Map(Object.entries({ ".byte": 1, ".hword": 2, ".word": 4, ".int": 4, ".single": 4, ".float": 4, ".dword": 8, ".quad": 8, ".xword": 8, ".double": 8 }));

  /** Each label's elements up to the next label, each with the size of its own directive. */
  const elementsOf = (source: string) => {
    const all = new Map<string, { size: number; text: string }[]>();
    let open: string[] = [];
    let isWaiting = false;
    for (const line of source.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").map(withoutComment)) {
      const [, labels, directive, rest] = /^\s*((?:[\w.$]+:\s*)*)(\S*)(.*)$/.exec(line)!;
      for (const [name] of labels.matchAll(/[\w.$]+/g)) {
        open = isWaiting ? [...open, name] : [name];
        isWaiting = true;
        all.set(name, []);
      }
      if (directive === "") continue;
      isWaiting = false;
      const size = BYTES.get(directive);
      if (!size) open = [];
      else for (const [text] of rest.matchAll(/'\\?.'?|[^\s,][^,]*/g)) for (const name of open) all.get(name)!.push({ size, text: text.trim() });
    }
    return all;
  };

  it.each(programs)("%s: each is what its directive put there", (_, files) => {
    const machine = new Emulator();
    const source = combineSources(files[0], files.slice(1).map((body, i) => ({ name: `${i}.s`, body })));
    expect((machine.assemble_and_load_with_args(source, []) as { error?: string | null }).error ?? null).toBeNull();
    for (const file of files) {
      const elements = elementsOf(file);
      for (const entry of dataNames(file)) {
        if (entry.kind !== "numbers" && entry.kind !== "floats") continue;
        let at = Number(machine.resolve_label(entry.name));
        const shown = readData(entry, at, (address, length) => machine.get_memory_range(address, length));
        shown.replace(" ...", "").split("  ").filter(Boolean).forEach((value, i) => {
          const { size, text } = elements.get(entry.name)![i];
          const bytes = machine.get_memory_range(at, size);
          const where = `${entry.name}, value ${i + 1}, ${text}`;
          if (entry.kind === "floats") {
            const view = new DataView(bytes.buffer, bytes.byteOffset, size);
            expect(size === 4 ? Math.fround(Number(value)) : Number(value), where).toBe(size === 4 ? view.getFloat32(0, true) : view.getFloat64(0, true));
          } else {
            expect(BigInt.asUintN(8 * size, BigInt(value)), where).toBe(bytes.reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n));
            if (/^-?\d+$/.test(text)) expect(value, where).toBe(text);
          }
          at += size;
        });
      }
    }
    machine.free();
  });
});
