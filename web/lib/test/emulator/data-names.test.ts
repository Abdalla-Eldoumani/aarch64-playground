// The names a program gives its data, read off the source, and what stands in
// memory under each of them.
import { describe, expect, it } from "vitest";
import { dataNames, readData } from "@/lib/emulator/data-names";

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
      { name: "msg", kind: "text", size: 0, count: 2 },
      { name: "table", kind: "numbers", size: 4, count: 4 },
      { name: "half", kind: "numbers", size: 2, count: 1 },
      { name: "far", kind: "numbers", size: 8, count: 1 },
      { name: "ratio", kind: "floats", size: 8, count: 2 },
      { name: "one", kind: "numbers", size: 1, count: 1 },
      { name: "two", kind: "numbers", size: 1, count: 1 },
      { name: "buf", kind: "room", size: 0, count: 1 },
      { name: "fmt", kind: "text", size: 0, count: 1 },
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
    const long = { name: "long", kind: "numbers", size: 1, count: 20 } as const;
    expect(readData(long, 0, () => new Uint8Array(12)).split(" ").at(-1)).toBe("...");
  });
});
