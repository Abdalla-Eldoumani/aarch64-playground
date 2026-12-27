import { describe, expect, it } from "vitest";
import {
  evaluateWatch,
  labelElementSize,
  watchLabelName,
  type EvalContext,
  type EvalOk,
  type EvalOutcome,
  type MemRead,
} from "@/lib/emulator/watch-expr";

// A seeded read returns "unmapped" on a miss, matching production: the mapped
// verdict gates the bytes, so a missing address is a definite fault, never a
// zero-filled success.
function memory(seed: Record<string, bigint>): (addr: bigint, size: number) => MemRead {
  return (addr) => {
    const key = `0x${addr.toString(16)}`;
    return seed[key] ?? "unmapped";
  };
}

function ok(r: EvalOutcome): EvalOk {
  if ("error" in r) throw new Error(r.error);
  if ("pending" in r) throw new Error("unexpected pending");
  return r;
}

const baseCtx: EvalContext = {
  readRegister: (name) => {
    const map: Record<string, bigint> = {
      x0: 0x0070_0000n,
      x1: 0x1234n,
      w0: 0xFFFF_FFFF_0000_00ABn,
      fp: 0x8000_0000n,
      sp: 0x8000_0000n,
      lr: 0x0040_1234n,
    };
    return map[name] ?? null;
  },
  readMemory: memory({
    "0x700000": 0xDEAD_BEEFn,
    "0x80000010": 0x42n,
    "0x700008": 99n,
    "0x700010": 199n,
    "0x700018": 299n,
  }),
  resolveSlotOffset: (name) => (name === "score1_s" ? 16n : null),
  resolveLabelAddress: (name) => (name === "arr" ? 0x0070_0000n : null),
  labelElementSize: () => ({ size: 8 }),
};

describe("watch expressions", () => {
  it("reads a full X register", () => {
    const r = ok(evaluateWatch("x0", baseCtx));
    expect(r.display).toBe("0x0000000000700000");
    expect(r.size).toBe(8);
  });

  it("masks a W register to 32 bits", () => {
    const r = ok(evaluateWatch("w0", baseCtx));
    expect(r.display).toBe("0x000000ab");
    expect(r.size).toBe(4);
  });

  it("dereferences a pointer register", () => {
    const r = ok(evaluateWatch("*x0", baseCtx));
    expect(r.display).toBe("0x00000000deadbeef");
  });

  it("reads [reg, literal] memory", () => {
    const r = ok(evaluateWatch("[fp, 16]", baseCtx));
    expect(r.display).toBe("0x0000000000000042");
  });

  it("reads [reg, alias]", () => {
    const r = ok(evaluateWatch("[fp, score1_s]", baseCtx));
    expect(r.display).toBe("0x0000000000000042");
  });

  it("reads array index", () => {
    const r = ok(evaluateWatch("arr[2]", baseCtx));
    expect(r.display).toBe("0x00000000000000c7");
  });

  it("resolves a frame-slot array against fp, never as an absolute address", () => {
    // score1_s = 16 is an OFFSET from fp. Dereferenced as an address it reads
    // absolute 0x10, which zero-fills.
    const r = ok(evaluateWatch("score1_s[0]", baseCtx));
    expect(r.display).toBe("0x0000000000000042"); // fp + 16 + 0*8
  });

  it("reports unknown register clearly", () => {
    const r = evaluateWatch("[x99, 0]", baseCtx);
    expect("error" in r).toBe(true);
  });

  it("reports unknown symbol clearly", () => {
    const r = evaluateWatch("nothere[0]", baseCtx);
    expect("error" in r).toBe(true);
  });
});

// Edge cases: the parser promises a descriptive error for anything outside
// the narrow grammar, and faults surface as errors rather than throws.

describe("watch expression edge cases", () => {
  it("reports empty and whitespace-only expressions", () => {
    expect(evaluateWatch("", baseCtx)).toEqual({ error: "empty expression" });
    expect(evaluateWatch("   ", baseCtx)).toEqual({ error: "empty expression" });
  });

  it("rejects unsupported syntax with a calm error, never a throw", () => {
    for (const expr of ["x0 + x1", "(x0)", "arr[", "1234", "score1_s"]) {
      expect(evaluateWatch(expr, baseCtx)).toEqual({ error: "unsupported expression" });
    }
  });

  it("rejects bracket forms that are not exactly [reg, offset]", () => {
    expect(evaluateWatch("[fp]", baseCtx)).toEqual({ error: "expected [reg, offset]" });
    expect(evaluateWatch("[fp, 1, 2]", baseCtx)).toEqual({ error: "expected [reg, offset]" });
  });

  it("a bare * recurses into an empty inner expression", () => {
    expect(evaluateWatch("*", baseCtx)).toEqual({ error: "empty expression" });
  });

  it("reports an unknown bare register by name", () => {
    expect(evaluateWatch("x99", baseCtx)).toEqual({ error: "unknown register x99" });
  });

  it("*deref of a null pointer reports the faulting address", () => {
    const ctx: EvalContext = {
      readRegister: (name) => (name === "x1" ? 0n : null),
      readMemory: () => "unmapped",
      resolveSlotOffset: () => null,
      resolveLabelAddress: () => null,
    };
    expect(evaluateWatch("*x1", ctx)).toEqual({ error: "fault reading 0x0000000000000000" });
  });

  it("a pending memory verdict surfaces as pending, not a value", () => {
    const ctx: EvalContext = {
      readRegister: (name) => (name === "x1" ? 0x700000n : null),
      readMemory: () => "pending",
      resolveSlotOffset: () => null,
      resolveLabelAddress: () => null,
    };
    expect(evaluateWatch("*x1", ctx)).toEqual({ pending: true });
  });

  it("[fp, name] against a missing frame label reports the unknown offset", () => {
    expect(evaluateWatch("[fp, nothere_s]", baseCtx)).toEqual({
      error: "unknown offset nothere_s",
    });
  });

  it("arr[i] past the seeded memory reports a fault at base + i*8", () => {
    // arr resolves to 0x700000; index 5 lands at 0x700028, which the seeded
    // memory does not cover.
    expect(evaluateWatch("arr[5]", baseCtx)).toEqual({
      error: "fault reading 0x0000000000700028",
    });
  });

  it("arr[reg] reads the index from a register", () => {
    const ctx: EvalContext = {
      readRegister: (name) => (name === "w2" ? 2n : null),
      readMemory: (addr) => (addr === 0x700010n ? 77n : "unmapped"),
      resolveSlotOffset: () => null,
      resolveLabelAddress: (name) => (name === "arr" ? 0x700000n : null),
      labelElementSize: () => ({ size: 8 }),
    };
    const r = ok(evaluateWatch("arr[w2]", ctx));
    expect(r.display).toBe("0x000000000000004d");
  });

  it("accepts a negative literal offset in [reg, offset]", () => {
    const ctx: EvalContext = {
      readRegister: (name) => (name === "sp" ? 0x8000_0000n : null),
      readMemory: (addr) => (addr === 0x7fff_fff0n ? 7n : "unmapped"),
      resolveSlotOffset: () => null,
      resolveLabelAddress: () => null,
    };
    const r = ok(evaluateWatch("[sp, -16]", ctx));
    expect(r.display).toBe("0x0000000000000007");
  });

  it("accepts a hex literal offset in [reg, offset]", () => {
    const r = ok(evaluateWatch("[fp, 0x10]", baseCtx));
    expect(r.display).toBe("0x0000000000000042");
  });

  it("tolerates surrounding whitespace and uppercase register names", () => {
    const r = ok(evaluateWatch("  X1  ", baseCtx));
    expect(r.display).toBe("0x0000000000001234");
  });

  it("reads lr like any named register", () => {
    const r = ok(evaluateWatch("lr", baseCtx));
    expect(r.display).toBe("0x0000000000401234");
    expect(r.size).toBe(8);
  });

  it("*w0 dereferences the 32-bit-masked address and reads 4 bytes", () => {
    // w0's raw backing is 0xffffffff000000ab; the W read masks the address
    // to 0xab, and the deref width follows the register: a w deref reads
    // a 4-byte word, the view students want for .word data.
    const ctx: EvalContext = {
      readRegister: (name) => (name === "w0" ? 0xffff_ffff_0000_00abn : null),
      readMemory: (addr, size) => (addr === 0xabn && size === 4 ? 5n : "unmapped"),
      resolveSlotOffset: () => null,
      resolveLabelAddress: () => null,
    };
    const r = ok(evaluateWatch("*w0", ctx));
    expect(r.value).toBe(5n);
    expect(r.size).toBe(4);
  });

  it("supports nested dereference **reg", () => {
    const ctx: EvalContext = {
      readRegister: (name) => (name === "x0" ? 0x700000n : null),
      readMemory: (addr) => {
        if (addr === 0x700000n) return 0x700008n;
        if (addr === 0x700008n) return 99n;
        return "unmapped";
      },
      resolveSlotOffset: () => null,
      resolveLabelAddress: () => null,
    };
    const r = ok(evaluateWatch("**x0", ctx));
    expect(r.value).toBe(99n);
  });
  it("returns an error, never throws, on a malformed hex offset", () => {
    // BigInt("0xZZ") throws; an unguarded throw here white-screened the
    // whole playground (WatchPanel renders evaluateWatch results directly).
    expect(() => evaluateWatch("[fp, 0xZZ]", baseCtx)).not.toThrow();
    const r = evaluateWatch("[fp, 0xZZ]", baseCtx);
    expect("error" in r).toBe(true);
  });
});

describe("label element size", () => {
  const SPELLINGS: Array<[string, number]> = [
    [".byte", 1], [".1byte", 1],
    [".hword", 2], [".short", 2], [".2byte", 2],
    [".word", 4], [".int", 4], [".long", 4], [".4byte", 4], [".single", 4], [".float", 4],
    [".dword", 8], [".quad", 8], [".xword", 8], [".8byte", 8], [".double", 8],
  ];

  it.each(SPELLINGS)("reads %s as %i bytes", (directive, size) => {
    expect(labelElementSize(`.data\narr: ${directive} 1, 2, 3\n`, "arr")).toEqual({ size });
  });

  it("reads the directive on the line after a bare label", () => {
    const source = "\t.data\narr:\n\t// three counts\n\t.hword 1, 2\n\t.hword 3\n\t.text\nmain:\n";
    expect(labelElementSize(source, "arr")).toEqual({ size: 2 });
  });

  it("reads a label and its directive after a `;`", () => {
    expect(labelElementSize("msg: .string \"hi\" ; arr: .hword 1, 2\n", "arr")).toEqual({ size: 2 });
    expect(labelElementSize(".data ; arr: .byte 1, 2 ; the counts\n", "arr")).toEqual({ size: 1 });
  });

  it("stops at the next label, so a neighbour's directive does not count", () => {
    const source = "arr: .word 1, 2\nmsg: .string \"hi\"\nbig: .dword 5\n";
    expect(labelElementSize(source, "arr")).toEqual({ size: 4 });
  });

  it("ignores comments and a CRLF file's carriage returns", () => {
    const source = "/* .byte here is a comment */\r\narr: .word 7 // .byte too\r\n.balign 8\r\n";
    expect(labelElementSize(source, "arr")).toEqual({ size: 4 });
  });

  it("ignores a # line, and reads the size a .fill gives", () => {
    expect(labelElementSize("arr:\n# .byte once\n .word 7\n", "arr")).toEqual({ size: 4 });
    expect(labelElementSize("arr: .fill 10, 4, 1\n", "arr")).toEqual({ size: 4 });
    expect(labelElementSize('arr: .string ".fill 10, 4"\n', "arr")).toHaveProperty("error");
    // One operand means one byte each, as `.skip` does, which names no size.
    expect(labelElementSize("arr: .fill 10\n", "arr")).toEqual({
      error: "no .byte, .hword, .word or .dword after its label",
    });
  });

  it("says of a .comm name, which has no label, that there is no such line", () => {
    for (const line of [".comm arr, 40, 4", "\t.lcomm arr,40 // ten"]) {
      expect(labelElementSize(`${line}\n`, "arr"), line).toEqual({ error: "no arr: line in the source" });
    }
  });

  it("reads through a second label that shares the address", () => {
    expect(labelElementSize("arr:\nfirst: .dword 1, 2\n", "arr")).toEqual({ size: 8 });
  });

  it("refuses a label that mixes sizes", () => {
    const source = "arr: .word 1, 2\n     .byte 3\nnext: .word 0\n";
    expect(labelElementSize(source, "arr")).toEqual({ error: "its label mixes data sizes" });
  });

  it("refuses sized data followed by reserved space under one label", () => {
    expect(labelElementSize("arr: .word 1\n.skip 12\n", "arr")).toEqual({
      error: "its label mixes data sizes",
    });
  });

  it("refuses a label m4 defines", () => {
    const source = "define(arr, x19)\n.data\narr: .word 1, 2\n";
    expect(labelElementSize(source, "arr")).toEqual({ error: "m4 defines it" });
    expect(labelElementSize("define(`arr', `data')\n", "arr")).toEqual({ error: "m4 defines it" });
  });

  it("refuses a directive spelled through an m4 macro", () => {
    const source = "define(WORD, `.word')\narr: WORD 1, 2\n";
    expect(labelElementSize(source, "arr")).toEqual({
      error: "no .byte, .hword, .word or .dword after its label",
    });
  });

  it("refuses a label an m4 macro writes", () => {
    const source = "define(table, `$1: .word 0')\ntable(arr)\n";
    expect(labelElementSize(source, "arr")).toEqual({ error: "no arr: line in the source" });
  });

  it("refuses a label with no size directive after it", () => {
    for (const source of ["arr: .skip 40\n", "arr:\n.balign 8\n.dword 1\n", "arr:\n\tmov x0, 1\n", "arr:\n"]) {
      expect(labelElementSize(source, "arr"), source).toEqual({
        error: "no .byte, .hword, .word or .dword after its label",
      });
    }
  });

  it("refuses a label written twice and one that is missing", () => {
    expect(labelElementSize("arr: .word 1\narr: .byte 2\n", "arr")).toEqual({
      error: "its label appears twice",
    });
    expect(labelElementSize("array: .word 1\n", "arr")).toEqual({
      error: "no arr: line in the source",
    });
  });
});

describe("label arrays step by the element size", () => {
  // A .word array at 0x700000 holding 10, 20, 30, and a .byte array at
  // 0x700100 holding 1, 2, 3, 4.
  const source = ".data\nwords: .word 10, 20, 30\nbytes: .byte 1, 2, 3, 4\n";
  const cells: Record<string, number> = {
    "0x700000:4": 10, "0x700004:4": 20, "0x700008:4": 30,
    "0x700103:1": 4,
  };
  const ctx: EvalContext = {
    readRegister: (name) => (name === "w1" ? 1n : null),
    readMemory: (addr, size) => {
      const v = cells[`0x${addr.toString(16)}:${size}`];
      return v === undefined ? "unmapped" : BigInt(v);
    },
    resolveSlotOffset: () => null,
    resolveLabelAddress: (name) =>
      name === "words" ? 0x700000n : name === "bytes" ? 0x700100n : name === "later" ? "pending" : null,
    labelElementSize: (name) => labelElementSize(source, name),
  };

  it("reads words[1] as the second 4-byte word", () => {
    const r = ok(evaluateWatch("words[1]", ctx));
    expect(r.value).toBe(20n);
    expect(r.size).toBe(4);
    expect(r.display).toBe("0x00000014");
    expect(ok(evaluateWatch("words[w1]", ctx)).value).toBe(20n);
  });

  it("reads bytes[3] as one byte", () => {
    const r = ok(evaluateWatch("bytes[3]", ctx));
    expect(r.display).toBe("0x04");
    expect(r.size).toBe(1);
  });

  it("refuses with the reason when the size is uncertain", () => {
    const mixed: EvalContext = {
      ...ctx,
      labelElementSize: () => ({ error: "its label mixes data sizes" }),
    };
    expect(evaluateWatch("words[1]", mixed)).toEqual({
      error: "can't tell the element size of words: its label mixes data sizes",
    });
  });

  it("refuses a label array when no size reader is given", () => {
    const { labelElementSize: _unused, ...bare } = ctx;
    expect(evaluateWatch("words[1]", bare)).toHaveProperty("error");
  });

  it("waits while the label lookup is in flight", () => {
    expect(evaluateWatch("later[0]", ctx)).toEqual({ pending: true });
  });

  it("names the label an array watch reads", () => {
    expect(watchLabelName(" words[w1] ")).toBe("words");
    expect(watchLabelName("[fp, 16]")).toBeNull();
    expect(watchLabelName("x0")).toBeNull();
  });
});

describe("frame-slot arrays named by an = line", () => {
  // The loaded program's symbol table holds every `=` name, so the label
  // lookup answers `sum_s` with its value, 16, as if it were an address.
  const source = "sum_s = 16\n.text\nmain:\n";
  const ctx: EvalContext = {
    readRegister: (name) => (name === "fp" ? 0x8000_0000n : name === "w1" ? 1n : null),
    readMemory: (addr, size) => (addr === 0x8000_0018n && size === 8 ? 7n : "unmapped"),
    resolveSlotOffset: (name) => (name === "sum_s" ? 16n : null),
    resolveLabelAddress: (name) => (name === "sum_s" ? 16n : null),
    labelElementSize: (name) => labelElementSize(source, name),
  };

  it("reads sum_s[1] as the 8 bytes at fp + 16 + 8", () => {
    const r = ok(evaluateWatch("sum_s[1]", ctx));
    expect(r.value).toBe(7n);
    expect(r.size).toBe(8);
    expect(ok(evaluateWatch("sum_s[w1]", ctx)).value).toBe(7n);
  });

  it("waits while the label lookup is still in flight", () => {
    const waiting: EvalContext = { ...ctx, resolveLabelAddress: () => "pending" };
    expect(evaluateWatch("sum_s[1]", waiting)).toEqual({ pending: true });
  });

  // The panel's slots come from the editor's text line by line, so an
  // `arr = 16` inside a block comment names a slot the assembler never saw.
  it("reads a sized data label before a frame slot of the same name", () => {
    const both: EvalContext = {
      ...ctx,
      readMemory: (addr, size) =>
        addr === 0x70_0004n && size === 4 ? 20n : addr === 0x8000_0018n && size === 8 ? 99n : "unmapped",
      resolveSlotOffset: (name) => (name === "arr" ? 16n : null),
      resolveLabelAddress: (name) => (name === "arr" ? 0x70_0000n : null),
      labelElementSize: (name) => labelElementSize("/*\narr = 16\n*/\n.data\narr: .word 10, 20\n", name),
    };
    const r = ok(evaluateWatch("arr[1]", both));
    expect(r.value).toBe(20n);
    expect(r.size).toBe(4);
  });

  // A label resolves to an address, an `=` name to its own value, so only a
  // value equal to the slot's offset is the `=` line the slot came from.
  it("refuses an unsized data label beside a commented-out = line of the same name", () => {
    const unsized: EvalContext = {
      ...ctx,
      readMemory: (addr, size) => (addr === 0x8000_0010n && size === 8 ? 0x77n : "unmapped"),
      resolveSlotOffset: (name) => (name === "buf" ? 16n : null),
      resolveLabelAddress: (name) => (name === "buf" ? 0x60_0000n : null),
      labelElementSize: (name) => labelElementSize("/*\nbuf = 16\n*/\n.data\nbuf: .skip 16\n", name),
    };
    expect(evaluateWatch("buf[0]", unsized)).toEqual({
      error: "can't tell the element size of buf: no .byte, .hword, .word or .dword after its label",
    });
  });
});
