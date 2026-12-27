import { describe, expect, it } from "vitest";
import { formatAsm } from "@/lib/asm/asm-formatter";

describe("formatAsm", () => {
  it("indents instructions and aligns operands", () => {
    const input = `main:\n  mov w0, 0\n  ret\n`;
    const expected = `main:\n        mov     w0, 0\n        ret\n`;
    expect(formatAsm(input)).toBe(expected);
  });

  it("lowercases mnemonics", () => {
    const input = `main:\n  MOV W0, #42\n  RET\n`;
    const got = formatAsm(input);
    expect(got).toContain("mov     w0, #42");
    expect(got).toContain("ret");
    expect(got).not.toContain("MOV");
  });

  it("preserves trailing comments after the code", () => {
    const input = `main:\n  mov w0, 0  // return value\n  ret\n`;
    const got = formatAsm(input);
    expect(got).toContain("// return value");
    const line = got.split("\n").find((l) => l.includes("mov"))!;
    expect(line.indexOf("//")).toBeGreaterThan(line.indexOf("mov"));
  });

  it("lays out the first statement of a line, and leaves the ones after its `;` as they are written", () => {
    expect(formatAsm("  MOV W0,1 ; ADD  W0, W0, 1 // two\n")).toBe("        mov     w0,1 ; ADD  W0, W0, 1   // two\n");
    expect(formatAsm("done: nop ; ret\n")).toContain("nop ; ret");
    const line = formatAsm("  mov w0, 1 ; one\n");
    expect(line).toContain("mov     w0, 1");
    expect(line).toContain("; one");
    expect(formatAsm(line)).toBe(line);
  });

  it("preserves blank lines", () => {
    const input = `main:\n  mov w0, 0\n\n  ret\n`;
    const got = formatAsm(input);
    const lines = got.split("\n");
    expect(lines).toContain("");
  });

  it("keeps labels and section directives at column 0", () => {
    const input = `.text\n.global main\nmain:\n  ret\n`;
    const got = formatAsm(input);
    const lines = got.split("\n");
    expect(lines[0]).toBe(".text");
    expect(lines[1]).toBe(".global main");
    expect(lines[2]).toBe("main:");
  });

  it("keeps m4 define and symbol assignments at column 0", () => {
    const input = `define(fp, x29)\nalloc = -16\nmain:\n  ret\n`;
    const got = formatAsm(input);
    expect(got.split("\n")[0]).toBe("define(fp, x29)");
    expect(got.split("\n")[1]).toBe("alloc = -16");
  });

  it("leaves its own output unchanged when run again", () => {
    const input = `define(fp, x29)\n\n.text\n.global main\nmain:\n  STP fp, lr, [sp, -16]!\n  mov fp, sp  // entry\n  mov w0, 0\n  ldp fp, lr, [sp], 16\n  ret\n`;
    const once = formatAsm(input);
    const twice = formatAsm(once);
    expect(twice).toBe(once);
  });

  it("preserves data directives following labels", () => {
    const input = `fmt:    .string "hello %d\\n"\n`;
    const got = formatAsm(input);
    expect(got).toContain("fmt:");
    expect(got).toContain(".string");
  });

  it("pads a five-letter mnemonic to the same operand column", () => {
    // The mnemonic column is 8 wide, so ldrsb still gets three spaces.
    const input = `main:\n  ldrsb w0, [x1]\n`;
    const got = formatAsm(input);
    expect(got).toContain("        ldrsb   w0, [x1]");
  });

  it("does not touch lines that are pure comments", () => {
    const input = `// just a comment\n;; another\n`;
    const got = formatAsm(input);
    expect(got).toBe(`// just a comment\n;; another\n`);
  });

  it("reads a # line as a comment, and a # after a mnemonic as a number", () => {
    expect(formatAsm("# MOV x0, 1\n  MOV x0, #1\n")).toBe("# MOV x0, 1\n        mov     x0, #1\n");
  });

  it("pads stacked labels sharing a line", () => {
    expect(formatAsm("a: b: mov x0, x1\n")).toBe("a:    b: mov     x0, x1\n");
    expect(formatAsm("a: b: c:\n")).toBe("a:    b:    c:\n");
  });

  it("peels a pasted stack of labels without recursing per label", () => {
    // Re-entering formatAsm once per label recursed as deep as the stack
    // was long: 20k labels threw RangeError after ~1.6s, out of a click
    // handler where no error boundary catches it.
    const started = performance.now();
    const got = formatAsm("a:".repeat(20_000));
    const elapsed = performance.now() - started;
    expect(got.startsWith("a:    a:    a:")).toBe(true);
    expect(got.endsWith("a:")).toBe(true);
    expect(elapsed).toBeLessThan(1_000);
  });

  it("scales linearly with the number of stacked labels", () => {
    const timeFor = (labels: number) => {
      const started = performance.now();
      formatAsm("a:".repeat(labels));
      return performance.now() - started;
    };
    timeFor(500); // warm up so the first sample is not the slowest
    const small = timeFor(2_000);
    const large = timeFor(8_000);
    // Four times the labels, four times the work at most. The recursive
    // version took sixteen: 28ms then 377ms.
    expect(large).toBeLessThan(small * 4 + 50);
  });

  it("keeps a register-shaped label at its defined case", () => {
    // `LR` is a branch target here, not the link register: lowercasing
    // the reference to `lr` would make the branch miss the label. Real
    // registers on other lines still lowercase.
    const input = `LR:\n  B LR\n  MOV X0, X1\n`;
    const got = formatAsm(input);
    expect(got).toContain("LR:");
    expect(got).toContain("b       LR");
    expect(got).toContain("mov     x0, x1");
  });
});
