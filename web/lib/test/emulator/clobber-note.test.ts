import { describe, expect, it } from "vitest";
import { clobberNoteTexts, isCallLeftover, placeOf, wipedFault } from "@/lib/emulator/clobber-note";
import { parseLineMap } from "@/lib/emulator/line-map";
import { combineSources, type Workspace } from "@/lib/playground/file-map";

// Line numbers below are 1-based editor lines of this source.
const MAIN = [
  "        .text", // 1
  "        .global main", // 2
  "main:", // 3
  "        stp     x29, x30, [sp, -16]!", // 4
  "        bl      printf", // 5
  "        mov     x1, x9", // 6
  "        BL      puts", // 7
  "        blr     x16", // 8
  "again:  b.eq    again", // 9
].join("\r\n");
/** The places of a program that holds one instruction a line, each at the
 *  address its line's number is, so the rows below can be read as lines. */
const byLine = (ws: Workspace) =>
  placeOf(parseLineMap(Array.from({ length: 40 }, (_, i) => [i + 1, i + 1]).flat()), ws);
const ONE_FILE = byLine({ main: MAIN, extras: [] });

describe("clobberNoteTexts", () => {
  it("names the reading line, the call from its bl, and the fix for an x register", () => {
    // [register x9, read by an instruction, call line 5, read line 6]
    expect(clobberNoteTexts([9, 0, 5, 6], ONE_FILE)).toEqual([
      "Line 6 reads x9, but the printf call on line 5 overwrote it. x9 is caller-saved: " +
        "a library function may change x0 to x18 without putting them back, so the caller " +
        "has to keep anything it still needs. Keep a value that must survive a call in " +
        "x19 to x28, or save it on the stack.",
    ]);
  });

  it("leaves a callee-saved register's row to the frames view", () => {
    // x19 is never a library call's leftover: its row comes from a ret.
    expect(clobberNoteTexts([19, 0, 5, 6, 28, 0, 5, 6], ONE_FILE)).toEqual([]);
    expect(clobberNoteTexts([19, 0, 5, 6, 9, 0, 5, 6], ONE_FILE)).toHaveLength(1);
  });

  it("words a d register with the floating-point ranges", () => {
    // d3 is 32 + 3.
    const [note] = clobberNoteTexts([35, 0, 5, 6], ONE_FILE);
    expect(note).toContain("Line 6 reads d3");
    expect(note).toContain("d0 to d7 and d16 to d31");
    expect(note).toContain("in d8 to d15");
  });

  it("names the instruction that reads the flags and asks for a fresh compare", () => {
    // The flags are 31, read by the b.eq behind the label on line 9.
    expect(clobberNoteTexts([31, 0, 7, 9], ONE_FILE)).toEqual([
      "b.eq on line 9 reads the flags, but the puts call on line 7 overwrote them. " +
        "A library call may change the condition flags (NZCV), so compare again after the call.",
    ]);
  });

  it("names a library call that reads a stale argument and asks for it to be set again", () => {
    const [note] = clobberNoteTexts([1, 1, 5, 7], ONE_FILE);
    expect(note).toMatch(/^The puts call on line 7 reads x1 as an argument, but the printf call on line 5/);
    expect(note).toContain("Set x1 again right before that call");
  });

  it("points main's garbage exit status at w0", () => {
    expect(clobberNoteTexts([0, 2, 5, 0], ONE_FILE)).toEqual([
      "main returns x0 as its exit status, but the printf call on line 5 overwrote it. " +
        "Set w0 after the last call, for example with mov w0, 0.",
    ]);
  });

  it("falls back to plain words where no bl or no line names the call", () => {
    const [unnamed, unmapped] = clobberNoteTexts([9, 0, 8, 6, 9, 0, 0, 0], ONE_FILE);
    expect(unnamed).toMatch(/^Line 6 reads x9, but the library call on line 8 overwrote it\./);
    expect(unmapped).toMatch(/^The program reads x9, but a library call overwrote it\./);
  });

  it("names the file and its own line when a line is in a helper file", () => {
    // The machine numbers the joined string: main's 9 lines, then one
    // boundary comment per helper ahead of its body.
    const theme = { name: "theme.s", body: ["th_off:", "        bl      printf"].join("\n") };
    const ui = { name: "ui.s", body: ["ui_row:", "        mov     x2, 2", "        add     x2, x3, 1"].join("\n") };
    const ws = { main: MAIN, extras: [theme, ui] };
    const joined = combineSources(ws.main, ws.extras).split("\n");
    const callLine = joined.indexOf("        bl      printf", 9) + 1;
    const readLine = joined.indexOf("        add     x2, x3, 1") + 1;
    expect([callLine, readLine]).toEqual([12, 16]);

    const [inHelpers, inMain] = clobberNoteTexts([3, 0, callLine, readLine, 9, 0, 5, 6], byLine(ws));
    expect(inHelpers).toMatch(/^ui\.s line 3 reads x3, but the printf call on theme\.s line 2 overwrote it\./);
    expect(inMain).toMatch(/^Line 6 reads x9, but the printf call on line 5 overwrote it\./);
  });

  it("tells a call's leftovers in a vector register from a program's write", () => {
    const P = "deadbeefdeadbeef";
    const Z = "0000000000000000";
    const LOW = "1234567812345678";
    // v3 is caller-saved whole: the pattern in both halves is the call's.
    expect(isCallLeftover(3, `0x${Z}${Z}`, `0x${P}${P}`)).toBe(true);
    expect(isCallLeftover(3, `0x${Z}${Z}`, `0x${P}${Z}`)).toBe(false);
    // v9 keeps its low half across a call: only the top may have moved.
    expect(isCallLeftover(9, `0x${Z}${LOW}`, `0x${P}${LOW}`)).toBe(true);
    expect(isCallLeftover(9, `0x${Z}${Z}`, `0x${P}${LOW}`)).toBe(false);
    // No vector file (an older wasm build): never a leftover.
    expect(isCallLeftover(0, undefined, undefined)).toBe(false);
  });

  it("reads four numbers per note and ignores a ragged tail", () => {
    expect(clobberNoteTexts([], ONE_FILE)).toEqual([]);
    expect(clobberNoteTexts([9, 0, 5], ONE_FILE)).toEqual([]);
    expect(clobberNoteTexts([9, 0, 5, 6, 10, 0, 7, 0], ONE_FILE)).toHaveLength(2);
  });
});

describe("wipedFault", () => {
  const GUESS = "The base register does not hold an address, usually because `ldr xN, label` lost its `=`";
  const fault = (address: string) => `memory fault: the program tried to read ${address}, which no section covers. ${GUESS}`;
  const LOADS = byLine({
    main: [
      "        bl      printf", // 1
      "        add     x9, x9, 8", // 2
      "        bl      puts", // 3
      "next:   ldr     x1, [x9]", // 4
      "        ldp     x2, x3, [x19, 16]", // 5
      "        LDRSW   x1, [x19, x10, lsl 2]", // 6
      "        STEP(x10)", // 7, a macro that compares x10, then loads through x19
      "        ld1     {v0.2d}, [x19], x10", // 8
    ].join("\n"),
    extras: [],
  });
  const said = (address: string, line: number, rows: number[]) => wipedFault(fault(address), line, rows, LOADS);
  const X9 = [9, 0, 3, 4];

  it("names the call that wiped the address the faulting line used", () => {
    const [note] = clobberNoteTexts(X9, LOADS);
    expect(note).toMatch(/^Line 4 reads x9, but the puts call on line 3 overwrote it\./);
    expect(said("0xdeadbeefdeadbeef", 4, X9)?.error).toBe(
      `memory fault: the program tried to read 0xdeadbeefdeadbeef, which no section covers. ${note}`,
    );
    expect(said("0xdeadbeefdeadbeef", 4, X9)?.card).toMatchObject({ text: note, cause: "wiped" });
  });

  it("knows a wiped index by the line that read it, wherever the address landed", () => {
    // 0x410000 + (0xdeadbeefdeadbeef << 2)
    expect(said("0x7ab6fbbf7abb7bbc", 6, [10, 0, 1, 6])?.card.text).toMatch(/^Line 6 reads x10, but the printf call on line 1/);
  });

  it("picks the faulting line's note among those of other lines", () => {
    const text = clobberNoteTexts(X9, LOADS)[0];
    expect(said("0xdeadbeefdeadbeef", 4, [10, 0, 1, 2, ...X9, 11, 0, 3, 6])?.card.text).toBe(text);
  });

  it("blames nothing on the note of another line, whatever the address looks like", () => {
    // x9's first read, on line 2, was after printf; the puts since then wiped it again.
    expect(said("0xdeadbeefdeadbeef", 4, [9, 0, 1, 2])).toBeNull();
    expect(said("0xdeadbeefdeadbef7", 4, [9, 0, 1, 2, 10, 0, 1, 6])).toBeNull();
    expect(said("0xdeadbeefdeadbeef", 4, [])).toBeNull();
    expect(said("0xdeadbeefdeadbeef", 0, [9, 0, 1, 0])).toBeNull();
  });

  it("leaves out registers that make no address: the flags, a d register, and the frames view's x19", () => {
    expect(said("0x0000000100000000", 5, [31, 0, 1, 5, 32, 0, 1, 5, 19, 0, 1, 5])).toBeNull();
  });

  // The machine numbers the statements of a line apart, so the note does too.
  describe("on a line that holds several statements", () => {
    const line = "        ldr     x0, [x9] ; cmp x10, 3 ; ldr x1, [x11] ; bl puts ; b.eq main";
    const columns = ["ldr     x0", "cmp", "ldr x1", "bl", "b.eq"].map((op) => line.indexOf(op) + 1);
    const ends = [...line.matchAll(/ ;|$/g)].map((m) => m.index + 1);
    const [LOAD_X9, CMP, LOAD_X11, PUTS, B_EQ] = [100, 104, 108, 112, 116];
    const at = placeOf(
      parseLineMap(
        [90, 1, ...[LOAD_X9, CMP, LOAD_X11, PUTS, B_EQ].flatMap((pc) => [pc, 2])],
        columns.flatMap((column, i) => [LOAD_X9 + 4 * i, column, ends[i]]),
      ),
      { main: `        bl      printf\n${line}`, extras: [] },
    );

    it("rewords the fault only by the note of the statement that met it", () => {
      const rows = [9, 0, 90, LOAD_X9, 10, 0, 90, CMP];
      expect(wipedFault(fault("0xdeadbeefdeadbeef"), LOAD_X9, rows, at)?.card.text).toMatch(/^Line 2 reads x9, but the printf call on line 1/);
      expect(wipedFault(fault("0x0000000100000000"), LOAD_X11, rows, at)).toBeNull();
      expect(wipedFault(fault("0x0000000100000000"), CMP, rows, at)).toBeNull();
    });

    it("names the call and the reader each by its own statement", () => {
      expect(clobberNoteTexts([31, 0, PUTS, B_EQ], at)[0]).toMatch(/^b\.eq on line 2 reads the flags, but the puts call on line 2/);
    });
  });

  it("takes a note only from a line that is itself a load through every register it reads", () => {
    // Every instruction of a macro is on the line that used it.
    expect(said("0x0000000100000000", 7, [10, 0, 1, 7])).toBeNull();
    // x10 only moves x19 on, for the next time round.
    expect(said("0x0000000100000000", 8, [10, 0, 1, 8])).toBeNull();
  });

  it("leaves every other fault alone, a pointer handed to printf included", () => {
    const pointer = "printf %s was handed the pointer 0xdeadbeefdeadbeef, which does not point at readable memory. Check it";
    expect(wipedFault(pointer, 1, [1, 1, 3, 1], LOADS)).toBeNull();
    expect(wipedFault("stopped after 10 million steps, which is the playground's ceiling", 4, X9, LOADS)).toBeNull();
  });
});
