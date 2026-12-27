import { describe, expect, it } from "vitest";
import {
  emptyLineMap,
  isEmptyLineMap,
  lineRange,
  lineToAddrFromMap,
  parseLineMap,
  pcToSourceLineFromMap,
  sharedSpan,
  textOf,
} from "@/lib/emulator/line-map";

const CODE_BASE = 0x400000;

// A synthetic map mirroring the complex program's shape: three .text
// instructions whose editor lines (14, 15, 34) skip the intervening
// data/define/label lines. No wasm involved.
const COMPLEX_FLAT = [
  CODE_BASE, 14,
  CODE_BASE + 4, 15,
  CODE_BASE + 0x40, 34,
];

describe("parseLineMap", () => {
  it("parses a well-formed flat array into both directions", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    expect(isEmptyLineMap(map)).toBe(false);
    expect(map.addrToLine.get(CODE_BASE)).toBe(14);
    expect(map.addrToLine.get(CODE_BASE + 0x40)).toBe(34);
    expect(map.lineToAddr.get(34)).toBe(CODE_BASE + 0x40);
  });

  it("treats an empty array as an empty map (callers fall back to line counting)", () => {
    const map = parseLineMap([]);
    expect(isEmptyLineMap(map)).toBe(true);
  });

  it("treats null/undefined as an empty map", () => {
    expect(isEmptyLineMap(parseLineMap(null))).toBe(true);
    expect(isEmptyLineMap(parseLineMap(undefined))).toBe(true);
  });

  it("rejects an odd-length array defensively", () => {
    const map = parseLineMap([CODE_BASE, 14, CODE_BASE + 4]);
    expect(isEmptyLineMap(map)).toBe(true);
  });

  it("rejects non-finite values defensively", () => {
    expect(isEmptyLineMap(parseLineMap([CODE_BASE, Number.NaN]))).toBe(true);
    expect(isEmptyLineMap(parseLineMap([Number.POSITIVE_INFINITY, 14]))).toBe(true);
  });

  it("keeps the first address seen for a repeated editor line", () => {
    const map = parseLineMap([CODE_BASE, 14, CODE_BASE + 4, 14]);
    expect(map.lineToAddr.get(14)).toBe(CODE_BASE);
  });
});

describe("pcToSourceLineFromMap", () => {
  it("returns the editor line for a mapped pc", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    expect(pcToSourceLineFromMap(CODE_BASE, map)).toBe(14);
    // A high editor line resolves correctly with the data/define lines
    // skipped.
    expect(pcToSourceLineFromMap(CODE_BASE + 0x40, map)).toBe(34);
  });

  it("returns null for an unmapped pc", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    expect(pcToSourceLineFromMap(CODE_BASE + 8, map)).toBeNull();
  });

  it("returns null for an empty map (signals fall back)", () => {
    expect(pcToSourceLineFromMap(CODE_BASE, emptyLineMap())).toBeNull();
  });
});

describe("lineToAddrFromMap", () => {
  it("returns the instruction address at an exact editor line", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    expect(lineToAddrFromMap(15, map)).toBe(CODE_BASE + 4);
  });

  it("returns the next instruction at/after a line with no instruction", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    // Line 20 (e.g. a `loop:` label) has no instruction; a breakpoint
    // there resolves to the next real instruction, line 34's address.
    expect(lineToAddrFromMap(20, map)).toBe(CODE_BASE + 0x40);
  });

  it("returns null when no instruction is at or after the line", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    expect(lineToAddrFromMap(99, map)).toBeNull();
  });

  it("returns null for an empty map (signals fall back)", () => {
    expect(lineToAddrFromMap(14, emptyLineMap())).toBeNull();
  });
});

// The maps must stay deterministic so the current-line marker and breakpoints
// cannot flap between candidates.

describe("lineRange", () => {
  // Line 14 is one word, line 15 two (an m4 macro or `ldr x0, label`), and
  // line 34 one, past a gap.
  const map = parseLineMap([CODE_BASE, 14, CODE_BASE + 4, 15, CODE_BASE + 8, 15, CODE_BASE + 0x40, 34]);

  it("is the one instruction of a one-word line", () => {
    expect(lineRange(CODE_BASE, map)).toEqual([CODE_BASE, CODE_BASE + 4]);
    expect(lineRange(CODE_BASE + 0x40, map)).toEqual([CODE_BASE + 0x40, CODE_BASE + 0x44]);
  });

  it("covers every word of the line from either of them", () => {
    expect(lineRange(CODE_BASE + 4, map)).toEqual([CODE_BASE + 4, CODE_BASE + 12]);
    expect(lineRange(CODE_BASE + 8, map)).toEqual([CODE_BASE + 4, CODE_BASE + 12]);
  });

  it("is the one word at a pc no line holds, as in a library call", () => {
    expect(lineRange(0xffff0000, map)).toEqual([0xffff0000, 0xffff0004]);
    expect(lineRange(CODE_BASE, emptyLineMap())).toEqual([CODE_BASE, CODE_BASE + 4]);
  });
});

describe("line map duplicate and gap handling", () => {
  it("keeps the last line seen for a repeated instruction address", () => {
    // The same address mapped twice (14 then 22): addrToLine takes the later
    // pair, while both editor lines still resolve back to the address.
    const map = parseLineMap([CODE_BASE, 14, CODE_BASE, 22]);
    expect(map.addrToLine.get(CODE_BASE)).toBe(22);
    expect(map.lineToAddr.get(14)).toBe(CODE_BASE);
    expect(map.lineToAddr.get(22)).toBe(CODE_BASE);
  });

  it("resolves a gap line to the nearest following mapped line, not just any later one", () => {
    const map = parseLineMap([
      CODE_BASE, 5,
      CODE_BASE + 4, 9,
      CODE_BASE + 8, 14,
    ]);
    expect(lineToAddrFromMap(6, map)).toBe(CODE_BASE + 4);
    expect(lineToAddrFromMap(10, map)).toBe(CODE_BASE + 8);
  });

  it("resolves a line before the first mapped line to the first instruction", () => {
    const map = parseLineMap(COMPLEX_FLAT);
    expect(lineToAddrFromMap(0, map)).toBe(CODE_BASE);
    expect(lineToAddrFromMap(1, map)).toBe(CODE_BASE);
  });
});

describe("a line that holds several statements", () => {
  // Line 3 is `mov x0, 1 ; ldr x1, val ; ret`, whose load is two words, and
  // line 4 is `ldr x2, val ;` alone, so nothing there needs telling apart.
  const LINE = "mov x0, 1 ; ldr x1, val ; ret";
  const at = (i: number) => CODE_BASE + 4 * i;
  const map = parseLineMap(
    [at(0), 3, at(1), 3, at(2), 3, at(3), 3, at(4), 4, at(5), 4],
    [at(0), 1, 10, at(1), 13, 24, at(2), 13, 24, at(3), 27, 30, at(4), 1, 12, at(5), 1, 12],
  );

  it("tells which of them an instruction is", () => {
    const next = [0, 1, 2, 3, 4, 5].map((i) => sharedSpan(at(i), map));
    expect(next.slice(0, 4).map((span) => textOf(LINE, span))).toEqual(["mov x0, 1", "ldr x1, val", "ldr x1, val", "ret"]);
    expect(next.slice(4)).toEqual([null, null]);
    expect(sharedSpan(at(9), map)).toBeNull();
    expect(textOf(LINE)).toBe(LINE);
  });

  it("puts a breakpoint on the first, and steps past them all as one line", () => {
    expect(lineToAddrFromMap(3, map)).toBe(at(0));
    expect(lineRange(at(1), map)).toEqual([at(0), at(4)]);
  });
});
