import { describe, expect, it } from "vitest";
import { aliasPairs, describeLine, extractAliases } from "@/lib/asm/explain-line";

/** The line with its names and its meaning, as the strip shows the three. */
function said(raw: string, aliases: Record<string, string> = {}): string | null {
  const line = describeLine(raw);
  return line && `${line.code}${aliasPairs(line.code, aliases)} ${line.meaning}`;
}

describe("describeLine", () => {
  it("describes a known mnemonic with its one-line summary", () => {
    const out = said("    mov x0, 1");
    expect(out).not.toBeNull();
    expect(out!.toLowerCase()).toContain("mov");
    expect(out!.toLowerCase()).toContain("copy register");
  });

  it("names the alias substitution without claiming the literals are aliases", () => {
    const aliases = extractAliases("define(score1_r, w19)\n");
    const out = said("    mov score1_r, 5", aliases);
    expect(out).toContain("(score1_r = w19)");
    expect(out).not.toContain(", 5)");
  });

  it("returns null for blank, comment-only, and label-only lines", () => {
    expect(describeLine("")).toBeNull();
    expect(describeLine("   ")).toBeNull();
    expect(describeLine("main:")).toBeNull();
    expect(describeLine("// just a comment")).toBeNull();
    expect(describeLine("# just a comment")).toBeNull();
  });

  it("prints code in a summary as plain text, without Markdown backticks", () => {
    // The cmp summary names the instruction it stands for in code quotes,
    // which only the Markdown hover card can render.
    const cmp = said("    cmp x0, x1");
    expect(cmp).toContain("Same as SUBS with the zero register");
    expect(cmp).not.toContain("`");
    const ldp = said("    ldp x29, x30, [sp], 16");
    expect(ldp).toContain("LDP Xt1, Xt2");
    expect(ldp).not.toContain("`");
  });

  it("describes directives even though they have no instruction doc", () => {
    const out = said("    .word 42");
    expect(out).not.toBeNull();
    expect(out).toContain(".word");
    expect(out!.toLowerCase()).toContain("emits data");
  });
});

describe("extractAliases", () => {
  it("captures define(name, value) pairs", () => {
    const aliases = extractAliases("define(fp, x29)\ndefine(score1_r, w19)\n");
    expect(aliases.fp).toBe("x29");
    expect(aliases.score1_r).toBe("w19");
  });

  it("tolerates leading whitespace and spaced arguments", () => {
    const aliases = extractAliases("  define( fp ,  x29 )  \n");
    expect(aliases.fp).toBe("x29");
  });

  it("reads a definition with a comment behind it, and m4's quotes", () => {
    const source = ["define(a_r, w19)  // first", "define(b_r, w20) dnl second", "define(`c_r', `w21')", "define(d_s, 16) /* bytes */"].join("\n");
    expect(extractAliases(source)).toEqual({ a_r: "w19", b_r: "w20", c_r: "w21", d_s: "16" });
  });

  it("does not match a define whose body spans lines", () => {
    // The emulator's m4 pass reads one line at a time; the explanation must agree.
    const aliases = extractAliases("define(fp,\nx29)\n");
    expect(aliases.fp).toBeUndefined();
  });

  it("returns quickly on an unclosed define followed by whitespace", () => {
    // An earlier regex backtracked in O(n^3) here: 4000 spaces took 21
    // seconds and froze the tab during boot. Linear matching stays well
    // under the bound even on slow CI.
    const source = `define(a,${" ".repeat(20000)}`;
    const started = performance.now();
    expect(extractAliases(source)).toEqual({});
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe("aliasPairs", () => {
  it("lists each substitution once, in operand order", () => {
    expect(aliasPairs("score1_r, score1_r, 5", { score1_r: "w19" })).toBe(" (score1_r = w19)");
  });

  it("returns nothing when no operand token has an alias", () => {
    expect(aliasPairs("x0, 5", { score1_r: "w19" })).toBe("");
  });
});
