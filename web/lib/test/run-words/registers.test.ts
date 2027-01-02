// The register list beside a run: which registers, in which group and order,
// and what each held after the step a page stands at.
import { describe, expect, it } from "vitest";
import { listRoom, registerGroups } from "@/lib/run-words/registers";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

const SOURCE = `define(fp, x29)
define(lr, x30)
define(k_r, w19)
define(base_r, x20)
define(step_r, d8)

        .data
nums:   .word   3, -8
fmt:    .string "%d\\n"

        .text
        .balign 4
        .global tri
tri:    add     w9, w0, 1
        mul     w9, w9, w0
        lsr     w0, w9, 1
        ret

        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     k_r, 3
        ldr     base_r, =nums
        fmov    step_r, 0.5
        mov     x21, 7
        mov     w0, k_r
        bl      tri
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        fmov    d0, step_r
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;
const lineOf = (text: string) => SOURCE.split("\n").findIndex((line) => line.includes(text)) + 1;

/** The list after the step on the line with `text`, a row as `w19 k_r = 3`, with ! for one that just changed. */
async function after(text: string, file?: "x" | "d") {
  const { run, said } = await runOf(SOURCE);
  const step = text ? said.findIndex(({ line }) => line === lineOf(text)) : -1;
  return Object.fromEntries(
    registerGroups(run, step, file).map(({ title, rows }) => [
      title,
      rows.map(({ plain, name, value, hasChanged }) => `${plain}${name && name !== plain ? ` ${name}` : ""} = ${value}${hasChanged ? " !" : ""}`),
    ]),
  );
}

describe("the register list", () => {
  it("has the named registers and the frame before the first step", async () => {
    const groups = await after("");
    expect(Object.keys(groups)).toEqual(["Your variables", "Frame"]);
    expect(groups["Your variables"]).toEqual(["w19 k_r = 0", "x20 base_r = 0"]);
    expect(groups.Frame).toEqual(["x29 fp = 0", "x30 lr = exit", expect.stringMatching(/^sp = 0x8/)]);
  });

  it("takes in a register once it is written, and keeps the order", async () => {
    expect(await after("mul     w9")).toEqual({
      "Your variables": ["w19 k_r = 3", "x20 base_r = nums", "x21 = 7"],
      "Arguments and results": ["x0 = 3"],
      Scratch: ["w9 = 12 !"],
      Frame: ["x29 fp = 0x7ffffff0", `x30 lr = line ${lineOf("mov     w1, w0")}`, "sp = 0x7ffffff0"],
    });
  });

  it("says which registers a library call lost, and shows its own address registers by name", async () => {
    const groups = await after("bl      printf");
    expect(groups["Arguments and results"]).toEqual(["x0 = 2 !", "w1 = lost in the call !"]);
    expect(groups.Scratch).toEqual(["w9 = lost in the call !"]);
    expect((await after("ldr     x0, =fmt"))["Arguments and results"]).toEqual(["x0 = fmt !", "w1 = 6"]);
  });

  it("lists the float registers by themselves, without a frame", async () => {
    expect(await after("fmov    d0", "d")).toEqual({
      "Your variables": ["d8 step_r = 0.5"],
      "Arguments and results": ["d0 = 0.5 !"],
    });
  });

  it("has what a register held before, and all its bits", async () => {
    const { run, said } = await runOf(SOURCE);
    const step = said.findIndex(({ line }) => line === lineOf("lsr     w0"));
    const [row] = registerGroups(run, step).find(({ title }) => title === "Arguments and results")!.rows;
    expect(row).toMatchObject({ register: 0, value: "6", was: "3", hasChanged: true, bits: 6n });
  });

  it("tells an address by where it came from, not by what it looks like", async () => {
    const { run } = await runOf(`        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        add     x1, x29, 16
        add     x2, x29, 24
        mov     w19, 0x7fffffff
        mov     x20, 0x7ffffff0
        ldp     x29, x30, [sp], 32
        ret
`);
    const rows = registerGroups(run, 5).flatMap((group) => group.rows);
    expect(rows.filter(({ isAddress }) => isAddress).map(({ plain }) => plain)).toEqual(["x1", "x2", "x29", "x30", "sp"]);
  });
});

describe("the room a list takes", () => {
  it("is what it has at the end of the run, with the pc's row", async () => {
    const { run } = await runOf(SOURCE);
    const groups = registerGroups(run, run.count - 1);
    const rows = groups.flatMap((group) => group.rows).length;
    expect(listRoom(run)).toEqual({ rows: rows + 1, titles: groups.length });
    expect(listRoom(run)).toBe(listRoom(run));
  });

  it("counts what the whole text mentions while the run waits for input", async () => {
    const asks = `        .data
fmt:    .string "%d"
n_m:    .word   0
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =fmt
        ldr     x1, =n_m
        bl      scanf
        mov     w19, 1
        mov     w9, w19
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
    const { run } = await runOf(asks, { isOpen: true });
    expect(run.recording.end).toBe("input");
    // x0, x1, w9, w19, x29, x30, sp and the pc.
    expect(listRoom(run)).toEqual({ rows: 8, titles: 4 });
  });
});
