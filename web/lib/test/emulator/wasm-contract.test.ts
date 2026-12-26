// @vitest-environment node
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LintWarning } from "@/lib/emulator/emulator-state";
import { putFilesBack } from "@/lib/emulator/file-data";
import { wordLint } from "@/lib/emulator/frame-check";
import { FRAME_ROW, FRAMES_HEADER, readFrameLayout, readFrames } from "@/lib/emulator/frame-data";
import { decodeFrameLayout, decodeFrames, FRAME_STATE } from "@/lib/emulator/stack-frames";

// Pins the emulator calls the web layer relies on, against the real node
// build. Every expected value is worked out by hand in the comments, never by
// running the code under test.
const nodeRequire = createRequire(import.meta.url);
const wasmNodePath = path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js");
const { Emulator, memoryMap } = nodeRequire(
  wasmNodePath,
) as typeof import("@/lib/wasm-node/aarch64_emulator");

type EmulatorInstance = InstanceType<typeof Emulator>;

interface RawAssemble {
  success: boolean;
  error?: string | null;
  instruction_count: number;
}

interface RawRun {
  pc: bigint | number;
  halted: boolean;
  steps_executed: number;
  hit_breakpoint: boolean;
  error?: string | null;
}

function withEmulator<T>(fn: (emu: EmulatorInstance) => T): T {
  const emu = new Emulator();
  try {
    return fn(emu);
  } finally {
    emu.free();
  }
}

function assemble(emu: EmulatorInstance, source: string): RawAssemble {
  const result = emu.assemble_and_load(source) as RawAssemble;
  expect(result.error ?? null, "program failed to assemble").toBeNull();
  expect(result.success).toBe(true);
  return result;
}

/** Read one 64-bit little-endian value from machine memory. */
function readU64(emu: EmulatorInstance, addr: number): bigint {
  const bytes = emu.get_memory_range(addr, 8);
  expect(bytes.length).toBe(8);
  let value = 0n;
  for (let i = 7; i >= 0; i--) value = (value << 8n) | BigInt(bytes[i]);
  return value;
}

/** Read a NUL-terminated string from machine memory. */
function readCString(emu: EmulatorInstance, addr: number, max = 64): string {
  const bytes = emu.get_memory_range(addr, max);
  const end = bytes.indexOf(0);
  return new TextDecoder().decode(bytes.slice(0, end < 0 ? max : end));
}

// Editor lines (1-based): 4=stp 5=mov x29 6=mov 111 7=str 8=mov 222,
// 9 is the `after:` label, 10=second str, 11=mov w0 12=ldp 13=ret.
// The two str instructions write the same frame slot so stepping back over
// the second one must expose the first one's value again.
const STORE_TWICE = `        .text
        .global main
main:
        stp     x29, x30, [sp, -32]!
        mov     x29, sp
        mov     x19, 111
        str     x19, [x29, 16]
        mov     x19, 222
after:
        str     x19, [x29, 16]
        mov     w0, 0
        ldp     x29, x30, [sp], 32
        ret
`;

const SHARED_BYTES = `// Two locals that share bytes in main's frame.
define(fp, x29)
define(lr, x30)

a_s = 16
b_s = 18
alloc = -(16 + 12) & -16
dealloc = -alloc

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        mov     w9, 7
        str     w9, [fp, a_s]
        mov     x10, 4
        str     x10, [fp, b_s]
        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
`;

describe("lint_source over the real build", () => {
  it("warns on the missing-prologue shape and stays quiet on clean code", () => {
    withEmulator((emu) => {
      const lintSource = (emu as unknown as { lint_source: (s: string) => unknown }).lint_source.bind(emu);
      const warn = lintSource(
        ".text\n.global main\nmain:\nmov x0, 0\nldp x29, x30, [sp], 16\nret\n",
      ) as Array<{ line: number; message: string }>;
      expect(warn).toHaveLength(1);
      expect(warn[0].line).toBe(5);
      expect(warn[0].message).toContain("never pushed");

      const clean = lintSource(
        ".text\n.global main\nmain:\nstp x29, x30, [sp, -16]!\nmov x0, 0\nldp x29, x30, [sp], 16\nret\n",
      ) as Array<{ line: number; message: string }>;
      expect(clean).toHaveLength(0);
    });
  });

  it("adds the frame check's findings as numbers and the program's names, which the editor words", () => {
    withEmulator((emu) => {
      const lintSource = (emu as unknown as { lint_source: (s: string) => unknown }).lint_source.bind(emu);
      // alloc = -(16 + 12) & -16 = -32. a_s holds bytes 16 to 19 and b_s
      // bytes 18 to 25: they overlap, and b_s's 8 bytes start at 18, not a
      // multiple of 8. Both marks sit on b_s's store, line 19.
      const rows = lintSource(SHARED_BYTES) as LintWarning[];
      expect(rows).toEqual([
        { line: 19, check: [0, 32, 16, 4, 18, 8], names: ["main", "a_s", "b_s"] },
        { line: 19, check: [3, 32, 18, 8, 0, 0], names: ["main", "b_s", ""] },
      ]);
      expect(wordLint(rows)[0].message).toContain(
        "a_s (4 bytes at 16 to 19) and b_s (8 bytes at 18 to 25) overlap in main's frame",
      );
    });
  });
});

describe("step_back restores registers and memory", () => {
  it("undoes a str's memory write and a mov's register write, one frame at a time", () => {
    withEmulator((emu) => {
      assemble(emu, STORE_TWICE);
      const base = emu.code_base();
      // sp starts at the machine's stack top; stp allocates 32 bytes, so
      // fp = initial sp - 32 and the slot sits at fp + 16.
      const initialSp = Number(emu.get_sp());
      const slot = initialSp - 32 + 16;
      for (let i = 0; i < 6; i++) emu.step();
      // After 6 steps (stp, mov, mov, str, mov, str): x19 = 222, slot = 222.
      expect(emu.get_register(19)).toBe(222n);
      expect(readU64(emu, slot)).toBe(222n);
      expect(Number(emu.get_pc())).toBe(base + 24);
      expect(emu.can_step_back()).toBe(true);

      // Undo the second str: the slot shows 111 again, x19 still 222.
      emu.step_back();
      expect(Number(emu.get_pc())).toBe(base + 20);
      expect(emu.get_register(19)).toBe(222n);
      expect(readU64(emu, slot)).toBe(111n);

      // Undo `mov x19, 222`: the register write is restored too.
      emu.step_back();
      expect(Number(emu.get_pc())).toBe(base + 16);
      expect(emu.get_register(19)).toBe(111n);
      expect(readU64(emu, slot)).toBe(111n);
    });
  });
});

describe("breakpoints and the line map", () => {
  it("run_until_break stops on the exact breakpoint pc and the map names its editor line", () => {
    withEmulator((emu) => {
      assemble(emu, STORE_TWICE);
      const base = emu.code_base();
      // `after:` labels the sixth instruction: base + 5 * 4.
      expect(emu.resolve_label("after")).toBe(BigInt(base + 20));
      expect(emu.resolve_label("nowhere")).toBeUndefined();

      emu.set_breakpoint(base + 20);
      const run = emu.run_until_break(1000) as RawRun;
      expect(run.hit_breakpoint).toBe(true);
      expect(run.error ?? null).toBeNull();
      // Five instructions execute before the breakpoint address.
      expect(run.steps_executed).toBe(5);
      expect(Number(emu.get_pc())).toBe(base + 20);
      expect(emu.is_halted()).toBe(false);

      // The flat [addr, line, ...] map pairs the stopped pc with editor
      // line 10; the label line 9 carries no instruction.
      const flat = Array.from(emu.get_line_map());
      const index = flat.indexOf(base + 20);
      expect(index % 2).toBe(0);
      expect(flat[index + 1]).toBe(10);

      // Continuing runs to the ret and exits with main's w0 = 0.
      const rest = emu.run_until_break(1000) as RawRun;
      expect(rest.error ?? null).toBeNull();
      expect(emu.is_halted()).toBe(true);
      expect(emu.get_exit_code()).toBe(0n);
    });
  });

  it("maps every instruction to its hand-counted editor line, skipping label and directive lines", () => {
    withEmulator((emu) => {
      const result = assemble(emu, STORE_TWICE);
      expect(result.instruction_count).toBe(9);
      const base = emu.code_base();
      const lines = [4, 5, 6, 7, 8, 10, 11, 12, 13];
      const expected = lines.flatMap((line, i) => [base + i * 4, line]);
      expect(Array.from(emu.get_line_map())).toEqual(expected);
    });
  });
});

describe("save_state / load_state / delete_state", () => {
  it("round-trips registers, memory, and the VFS; delete removes the save", () => {
    withEmulator((emu) => {
      assemble(emu, STORE_TWICE);
      const base = emu.code_base();
      const slot = Number(emu.get_sp()) - 32 + 16;
      emu.upload_vfs_file("keep.txt", new TextEncoder().encode("kept"));
      for (let i = 0; i < 4; i++) emu.step();
      // Checkpoint after the first str: x19 = 111, slot = 111, pc = base+16.
      emu.save_state("checkpoint");
      expect(emu.list_states()).toEqual(["checkpoint"]);

      // Mutate everything the save should shield: registers, memory, VFS.
      emu.step();
      emu.step();
      expect(emu.get_register(19)).toBe(222n);
      expect(readU64(emu, slot)).toBe(222n);
      emu.delete_vfs_file("keep.txt");
      emu.upload_vfs_file("new.txt", new TextEncoder().encode("new"));

      expect(emu.load_state("checkpoint")).toBe(true);
      expect(emu.get_register(19)).toBe(111n);
      expect(readU64(emu, slot)).toBe(111n);
      expect(Number(emu.get_pc())).toBe(base + 16);
      expect(emu.list_vfs_files()).toEqual(["keep.txt"]);
      expect(new TextDecoder().decode(emu.read_vfs_file("keep.txt"))).toBe("kept");

      expect(emu.delete_state("checkpoint")).toBe(true);
      expect(emu.list_states()).toEqual([]);
      expect(emu.load_state("checkpoint")).toBe(false);
      expect(emu.delete_state("checkpoint")).toBe(false);
    });
  });
});

// scanf parks the machine on stdin: blocked but not halted, and the run
// resumes once bytes arrive. 21 doubled prints 42.
const SCANF_DOUBLE = `define(fp, x29)
define(lr, x30)

val_s = 16
alloc = -(16 + 16) & -16
dealloc = -alloc

        .text
fmt_in: .string "%d"
fmt_out: .string "twice %d\\n"

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp

        ldr     x0, =fmt_in
        add     x1, fp, val_s
        bl      scanf

        ldr     w1, [fp, val_s]
        add     w1, w1, w1
        ldr     x0, =fmt_out
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
`;

describe("blocked stdin", () => {
  it("a scanf program blocks without halting, then completes after push_stdin", () => {
    withEmulator((emu) => {
      assemble(emu, SCANF_DOUBLE);
      const first = emu.run_until_break(100_000) as RawRun;
      expect(first.error ?? null).toBeNull();
      expect(first.hit_breakpoint).toBe(false);
      expect(emu.is_blocked()).toBe(true);
      expect(emu.is_halted()).toBe(false);

      emu.push_stdin("21\n");
      expect(emu.is_blocked()).toBe(false);

      const second = emu.run_until_break(100_000) as RawRun;
      expect(second.error ?? null).toBeNull();
      expect(emu.is_halted()).toBe(true);
      expect(emu.get_exit_code()).toBe(0n);
      // 21 + 21 = 42, printed through the fmt_out format string.
      expect(emu.take_stdout()).toBe("twice 42\n");
      // take_stdout drains: a second read is empty.
      expect(emu.take_stdout()).toBe("");
    });
  });
});

// The same read behind a prompt, so the echo has something to sit after.
// "Enter n: " prints, scanf parks, and the answer arrives from the console
// box rather than from a redirect.
const PROMPTED_DOUBLE = `define(fp, x29)
define(lr, x30)

val_s = 16
alloc = -(16 + 16) & -16
dealloc = -alloc

        .text
prompt: .string "Enter n: "
fmt_in: .string "%d"
fmt_out: .string "twice %d\\n"

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp

        ldr     x0, =prompt
        bl      printf

        ldr     x0, =fmt_in
        add     x1, fp, val_s
        bl      scanf

        ldr     w1, [fp, val_s]
        add     w1, w1, w1
        ldr     x0, =fmt_out
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
`;

// "hi\n" is three bytes, which is the whole of what this program prints.
const PRINT_HI = `        .text
msg:    .string "hi\\n"

        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        ldr     x0, =msg
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

describe("interactive stdin", () => {
  it("push_stdin_interactive echoes the consumed line into stdout; push_stdin stays silent", () => {
    withEmulator((emu) => {
      assemble(emu, PROMPTED_DOUBLE);
      emu.run_until_break(100_000);
      expect(emu.is_blocked()).toBe(true);

      emu.push_stdin_interactive("21\n");
      emu.run_until_break(100_000);
      expect(emu.is_halted()).toBe(true);
      // The echo is real machine stdout and lands where a cooked tty would
      // have put it: the whole typed line, after the prompt, before the
      // program's own answer.
      expect(emu.take_stdout()).toBe("Enter n: 21\ntwice 42\n");
    });

    withEmulator((emu) => {
      assemble(emu, PROMPTED_DOUBLE);
      emu.run_until_break(100_000);
      emu.push_stdin("21\n");
      emu.run_until_break(100_000);
      expect(emu.is_halted()).toBe(true);
      // A redirect prints nothing of its own.
      expect(emu.take_stdout()).toBe("Enter n: twice 42\n");
    });
  });
});

describe("display counters", () => {
  it("stdout_seen counts every printed byte and step_back rolls it back", () => {
    withEmulator((emu) => {
      assemble(emu, PRINT_HI);
      expect(emu.stdout_seen()).toBe(0);
      expect(emu.stderr_seen()).toBe(0);
      // `bl printf` costs three steps on addresses the student never wrote
      // (two trampoline words and the synthetic stub), so step until the
      // print lands rather than pinning that count here.
      let steps = 0;
      while (emu.stdout_seen() === 0 && steps < 32) {
        emu.step();
        steps++;
      }
      expect(emu.stdout_seen()).toBe(3);
      expect(emu.can_step_back()).toBe(true);

      emu.step_back();
      // The frame before the print never saw those bytes, so the counter
      // is the frame's, not a high-water mark: this is what lets the web
      // unprint the line the undone step wrote.
      expect(emu.stdout_seen()).toBe(0);
    });
  });

  it("the counter survives a drain and counts the echo, and a named restore rolls it back", () => {
    withEmulator((emu) => {
      assemble(emu, PROMPTED_DOUBLE);
      emu.run_until_break(100_000);
      // "Enter n: " is nine bytes; draining the buffer does not un-see them.
      expect(emu.stdout_seen()).toBe(9);
      expect(emu.take_stdout()).toBe("Enter n: ");
      expect(emu.stdout_seen()).toBe(9);

      emu.save_state("at the prompt");
      emu.push_stdin_interactive("21\n");
      emu.run_until_break(100_000);
      // Nine printed, plus the three-byte echo of "21\n", plus "twice 42\n".
      expect(emu.stdout_seen()).toBe(9 + 3 + 9);

      expect(emu.load_state("at the prompt")).toBe(true);
      expect(emu.stdout_seen()).toBe(9);
    });
  });
});

const MINIMAL_MAIN = `        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

describe("argv layout", () => {
  it("assemble_and_load_with_args puts argc in w0 and readable argv strings behind x1", () => {
    withEmulator((emu) => {
      // The wasm surface takes argv[1..]; the loader prepends ./program
      // itself, so argc comes back one higher than the array's length.
      const result = emu.assemble_and_load_with_args(MINIMAL_MAIN, [
        "alpha",
        "beta",
      ]) as RawAssemble;
      expect(result.error ?? null).toBeNull();

      // The loader seeds main's incoming registers before the first step:
      // w0 = argc = 3, x1 = &argv[0].
      expect(emu.get_register(0)).toBe(3n);
      const argvBase = Number(emu.get_register(1));
      expect(argvBase).toBeGreaterThan(0);

      const expected = ["./program", "alpha", "beta"];
      for (let i = 0; i < expected.length; i++) {
        const ptr = readU64(emu, argvBase + i * 8);
        expect(ptr, `argv[${i}] pointer`).not.toBe(0n);
        expect(readCString(emu, Number(ptr))).toBe(expected[i]);
      }
      // argv[argc] is the NULL terminator main's loops rely on.
      expect(readU64(emu, argvBase + expected.length * 8)).toBe(0n);
    });
  });
});

describe("fp registers", () => {
  it("an fmov d0 immediate shows in get_fp_registers and get_changed_fp_registers", () => {
    // 1.5 = 1.1 binary * 2^0: sign 0, biased exponent 1023 = 0x3ff, top
    // fraction bit set, so the IEEE-754 pattern is 0x3ff8000000000000.
    const source = `        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        fmov    d0, 1.5
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
    withEmulator((emu) => {
      assemble(emu, source);
      const before = emu.get_fp_registers();
      expect(before).toHaveLength(32);
      expect(before[0]).toBe("0x0000000000000000");

      emu.step();
      emu.step();
      expect(Array.from(emu.get_changed_fp_registers())).toEqual([]);

      emu.step(); // fmov d0, 1.5
      const after = emu.get_fp_registers();
      expect(after[0]).toBe("0x3ff8000000000000");
      expect(after[1]).toBe("0x0000000000000000");
      expect(Array.from(emu.get_changed_fp_registers())).toEqual([0]);
    });
  });
});

describe("dirty addresses", () => {
  it("a str reports exactly its written range in take_dirty_addrs, then the buffer is drained", () => {
    withEmulator((emu) => {
      assemble(emu, STORE_TWICE);
      const slot = Number(emu.get_sp()) - 32 + 16;
      for (let i = 0; i < 3; i++) emu.step();
      emu.take_dirty_addrs(); // drop the stp/load-time writes

      emu.step(); // str x19, [x29, 16]: one 8-byte write at the slot
      expect(Array.from(emu.take_dirty_addrs())).toEqual([slot, 8]);
      expect(Array.from(emu.take_dirty_addrs())).toEqual([]);
    });
  });
});

// Course-shaped file reader: openat(AT_FDCWD, "notes.txt", O_RDONLY), read
// into a stack buffer, NUL-terminate, printf("%s"), close, exit 0; exits 1
// when the open fails. The syscall numbers are linux aarch64: 56 openat,
// 63 read, 57 close.
const READ_NOTES = `define(fp, x29)
define(lr, x30)
define(fd_r, w19)

buf_size = 64
alloc = -(16 + buf_size) & -16
dealloc = -alloc
buf_s = 16

        .text
fname:  .string "notes.txt"
fmt:    .string "%s"

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp

        mov     w0, -100
        ldr     x1, =fname
        mov     w2, 0
        mov     w3, 0
        mov     x8, 56
        svc     0

        cmp     w0, 0
        b.lt    fail
        mov     fd_r, w0

        mov     w0, fd_r
        add     x1, fp, buf_s
        mov     x2, buf_size - 1
        mov     x8, 63
        svc     0

        add     x9, fp, buf_s
        strb    wzr, [x9, x0]
        ldr     x0, =fmt
        add     x1, fp, buf_s
        bl      printf

        mov     w0, fd_r
        mov     x8, 57
        svc     0

        mov     w0, 0
        b       out

fail:
        mov     w0, 1

out:
        ldp     fp, lr, [sp], dealloc
        ret
`;

// openat(AT_FDCWD, "log.txt", O_WRONLY|O_CREAT|O_APPEND, 0644), then one write.
const WRITE_LOG = `
        .text
path:   .string "log.txt"
text:   .string "one,"
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     w0, -100
        ldr     x1, =path
        mov     w2, 02101
        mov     w3, 0644
        mov     x8, 56
        svc     0
        ldr     x1, =text
        mov     x2, 4
        mov     x8, 64
        svc     0
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

describe("VFS roundtrip through the machine", () => {
  it("upload, list, read, and delete round-trip a file", () => {
    withEmulator((emu) => {
      expect(emu.list_vfs_files()).toEqual([]);
      // A missing path reads as an empty byte array by contract.
      expect(emu.read_vfs_file("missing.txt").length).toBe(0);

      emu.upload_vfs_file("notes.txt", new TextEncoder().encode("from the vfs\n"));
      expect(emu.list_vfs_files()).toEqual(["notes.txt"]);
      expect(new TextDecoder().decode(emu.read_vfs_file("notes.txt"))).toBe("from the vfs\n");

      expect(emu.delete_vfs_file("notes.txt")).toBe(true);
      expect(emu.delete_vfs_file("notes.txt")).toBe(false);
      expect(emu.list_vfs_files()).toEqual([]);
    });
  });

  it("assemble_and_load clears the VFS, so uploads must follow the assemble", () => {
    // This ordering is the reason the web layer re-seeds the VFS after
    // every assemble; pinned so a change in load semantics is caught.
    withEmulator((emu) => {
      emu.upload_vfs_file("early.txt", new TextEncoder().encode("early"));
      assemble(emu, MINIMAL_MAIN);
      expect(emu.list_vfs_files()).toEqual([]);
    });
  });

  it("a program opens and prints a VFS file through the hosted openat/read path", () => {
    withEmulator((emu) => {
      assemble(emu, READ_NOTES);
      emu.upload_vfs_file("notes.txt", new TextEncoder().encode("from the vfs\n"));
      const run = emu.run_until_break(100_000) as RawRun;
      expect(run.error ?? null).toBeNull();
      expect(emu.is_halted()).toBe(true);
      expect(emu.get_exit_code()).toBe(0n);
      expect(emu.take_stdout()).toBe("from the vfs\n");
    });
  });

  it("names each file the program changes once, and none it only reads, uploads or steps back over", () => {
    withEmulator((emu) => {
      assemble(emu, WRITE_LOG);
      emu.upload_vfs_file("notes.txt", new TextEncoder().encode("from the vfs\n"));
      expect(emu.take_changed_files()).toEqual([]);
      while (!emu.is_halted()) emu.step();
      expect(emu.take_changed_files()).toEqual(["log.txt"]);
      expect(emu.take_changed_files()).toEqual([]);
      expect(new TextDecoder().decode(emu.read_vfs_file("log.txt"))).toBe("one,");
      while (emu.can_step_back()) emu.step_back();
      expect(emu.list_vfs_files()).toEqual(["notes.txt"]);
      expect(emu.take_changed_files()).toEqual([]);

      emu.run_until_break(100_000);
      emu.reset();
      emu.upload_vfs_file("log.txt", new Uint8Array());
      expect(emu.take_changed_files()).toEqual([]);
    });
  });

  it("takes a copy the page held until the program's first step, and the student's upload at any time", () => {
    withEmulator((emu) => {
      const copy = new TextEncoder().encode("a copy");
      const held = () => new TextDecoder().decode(emu.read_vfs_file("log.txt"));
      assemble(emu, WRITE_LOG);
      putFilesBack(emu, [["log.txt", copy]]);
      expect(held()).toBe("a copy");
      emu.step();
      putFilesBack(emu, [["log.txt", new Uint8Array()], ["other.txt", copy]]);
      expect([held(), emu.list_vfs_files()]).toEqual(["a copy", ["log.txt"]]);
      emu.upload_vfs_file("log.txt", new TextEncoder().encode("theirs"));
      expect(held()).toBe("theirs");
      emu.reset();
      putFilesBack(emu, [["log.txt", copy], ["other.txt", copy]]);
      expect([held(), emu.list_vfs_files()]).toEqual(["a copy", ["log.txt", "other.txt"]]);
    });
  });

  it("names what it had no room for once, holds none of it in part, and keeps what was there", () => {
    withEmulator((emu) => {
      assemble(emu, WRITE_LOG);
      const four = 4 * 1024 * 1024;
      putFilesBack(emu, [["mine.txt", new Uint8Array(four - 3)], ["log.txt", new Uint8Array(4)], ["a.txt", new Uint8Array(3)]]);
      expect([emu.list_vfs_files(), emu.take_refused_files()]).toEqual([["a.txt", "mine.txt"], ["log.txt"]]);
      expect(emu.upload_vfs_file("a.txt", new Uint8Array(4))).toBe(false);
      expect([emu.read_vfs_file("a.txt").length, emu.take_refused_files(), emu.take_refused_files()]).toEqual([3, ["a.txt"], []]);
      // A run under way takes no copy, which is no lack of room.
      emu.step();
      putFilesBack(emu, [["late.txt", new Uint8Array(1)]]);
      expect(emu.take_refused_files()).toEqual([]);

      emu.reset();
      putFilesBack(emu, Array.from({ length: 33 }, (_, i) => [`${i}`, new Uint8Array()]));
      expect([emu.list_vfs_files().length, emu.take_refused_files()]).toEqual([32, ["32"]]);
    });
  });

  it("the same program exits through its error path when the file is absent", () => {
    withEmulator((emu) => {
      assemble(emu, READ_NOTES);
      const run = emu.run_until_break(100_000) as RawRun;
      expect(run.error ?? null).toBeNull();
      expect(emu.is_halted()).toBe(true);
      expect(emu.get_exit_code()).toBe(1n);
      expect(emu.take_stdout()).toBe("");
    });
  });
});

describe("the exported memory map", () => {
  // The bands the memory panel labels from, transcribed by hand from the
  // loader constants: four 1 MiB sections from CODE_BASE, one page of argv,
  // a 16 MiB heap window, the 8 MiB stack band under STACK_BASE, and 256
  // 16-byte host-stub slots at the top of the space.
  it("hands over eight bands in address order at the loader's constants", () => {
    expect(memoryMap()).toEqual([
      { name: ".text", start: 0x00400000, end: 0x00500000 },
      { name: ".rodata", start: 0x00500000, end: 0x00600000 },
      { name: ".data", start: 0x00600000, end: 0x00700000 },
      { name: ".bss", start: 0x00700000, end: 0x00800000 },
      { name: "argv", start: 0x00800000, end: 0x00801000 },
      { name: "heap", start: 0x00900000, end: 0x01900000 },
      { name: "stack", start: 0x7f800000, end: 0x80000000 },
      { name: "host stubs", start: 0xffff0000, end: 0xffff1000 },
    ]);
  });
});

describe("external-call context", () => {
  // Two printf sites, on editor lines 16 and 18 (count the lines: two
  // defines, a blank, the four .rodata lines, a blank, .text, .global, the
  // main label, then the body). Both route through the one shared
  // __tramp_printf, so a static answer could only ever name one of them.
  const TWO_PRINTF = `define(fp, x29)
define(lr, x30)

        .section .rodata
first_m:
        .string "first\\n"
second_m:
        .string "second\\n"

        .text
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x0, =first_m
        bl      printf
        ldr     x0, =second_m
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

  // A scanf with nothing on stdin parks on the stub address itself; `bl
  // scanf` is editor line 19 (the .bss block adds three lines over the
  // program above, and there are two address loads before the call).
  const BLOCKING_SCANF = `define(fp, x29)
define(lr, x30)

        .section .rodata
fmt_m:
        .string "%d"

        .bss
value_m:
        .skip   4

        .text
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x0, =fmt_m
        ldr     x1, =value_m
        bl      scanf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

  interface RawCallContext {
    name: string;
    call_site_pc: number;
    call_site_line?: number | null;
  }

  function context(emu: EmulatorInstance): RawCallContext | null {
    return (emu.hostCallContext() as RawCallContext | null | undefined) ?? null;
  }

  /** Editor line the assemble's line map gives an address, or null. */
  function lineOf(emu: EmulatorInstance, addr: number): number | null {
    const flat = Array.from(emu.get_line_map());
    for (let i = 0; i + 1 < flat.length; i += 2) {
      if (flat[i] === addr) return flat[i + 1];
    }
    return null;
  }

  it("names each printf's own call site at all three in-call steps", () => {
    withEmulator((emu) => {
      assemble(emu, TWO_PRINTF);
      // assemble_and_load resets the machine, so the pc is main's first
      // instruction: a line the student wrote, not a call.
      expect(context(emu)).toBeNull();

      const seen: Array<{ pc: number; name: string; site: number | null; line: number | null }> =
        [];
      for (let i = 0; i < 500; i++) {
        const ctx = context(emu);
        if (ctx) {
          seen.push({
            pc: Number(emu.get_pc()),
            name: ctx.name,
            site: ctx.call_site_pc,
            line: ctx.call_site_line ?? null,
          });
        }
        if (emu.is_halted()) break;
        const step = emu.step() as { error?: string | null };
        expect(step.error ?? null).toBeNull();
      }

      expect(emu.take_stdout()).toBe("first\nsecond\n");
      // Three in-call pcs per call (two trampoline words, then the stub),
      // each resolving to the line its own `bl` sits on.
      expect(seen.map((o) => `${o.name}:${o.line}`)).toEqual([
        "printf:16",
        "printf:16",
        "printf:16",
        "printf:18",
        "printf:18",
        "printf:18",
      ]);
      expect(seen[1].pc - seen[0].pc).toBe(4);
      expect(seen[4].pc).toBe(seen[1].pc);
      // The third pc of each call is a synthetic stub address, inside the
      // band the exported map calls "host stubs".
      const stubs = (memoryMap() as Array<{ name: string; start: number; end: number }>).find(
        (r) => r.name === "host stubs",
      )!;
      for (const index of [2, 5]) {
        expect(seen[index].pc >= stubs.start && seen[index].pc < stubs.end).toBe(true);
      }
      // The reported call site is the `bl` instruction itself.
      expect(lineOf(emu, seen[0].site!)).toBe(16);
      expect(lineOf(emu, seen[3].site!)).toBe(18);
    });
  });

  it("names the call a blocked scanf is parked in", () => {
    withEmulator((emu) => {
      assemble(emu, BLOCKING_SCANF);
      for (let i = 0; i < 200 && !emu.is_blocked(); i++) emu.step();
      expect(emu.is_blocked()).toBe(true);

      const ctx = context(emu);
      expect(ctx?.name).toBe("scanf");
      expect(ctx?.call_site_line).toBe(19);
      expect(lineOf(emu, ctx!.call_site_pc)).toBe(19);
    });
  });

  it("answers null for a program that calls nothing hosted", () => {
    withEmulator((emu) => {
      assemble(emu, MINIMAL_MAIN);
      for (let i = 0; i < 50; i++) {
        expect(context(emu)).toBeNull();
        if (emu.is_halted()) break;
        emu.step();
      }
      expect(emu.is_halted()).toBe(true);
    });
  });
});

describe("error lines inside a library call", () => {
  interface RawRunWithLine extends RawRun {
    error_line?: number | null;
  }

  it("puts a fault in a tail-called printf on the bl that entered its caller", () => {
    // say leaves 5 in x0 and branches to printf, which faults reading its
    // format there. lr still holds main's way back from `bl say` (line 18),
    // and the error line is the word before it.
    const TAIL_CALL_FAULT = `define(fp, x29)
define(lr, x30)

        .text
        .balign 4
say:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     x0, 5
        ldp     fp, lr, [sp], 16
        b       printf

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        bl      say
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;
    withEmulator((emu) => {
      assemble(emu, TAIL_CALL_FAULT);
      const run = emu.run_until_break(1000) as RawRunWithLine;
      expect(run.error).toMatch(/^Segmentation fault/);
      expect(run.error_line).toBe(18);
    });
  });

  it("puts the step ceiling on `bl __main_return` when the run stops at __main_return", () => {
    // The ldr is one step and each pass of the loop two, so `bl
    // __main_return` (line 8) starts with 1 + 2 * 4999998 = 9999997 steps
    // spent. It and the two trampoline words make 10 million as the pc
    // reaches __main_return, where the ceiling stops the run.
    const CEILING_AT_MAIN_RETURN = `        .text
        .global main
main:
        ldr     x19, =4999998
spin:
        subs    x19, x19, 1
        b.ne    spin
        bl      __main_return
`;
    withEmulator((emu) => {
      assemble(emu, CEILING_AT_MAIN_RETURN);
      // Back plays no part here, and with the ring paused the run takes half the time.
      emu.set_snapshots_paused(true);
      const run = emu.run_until_break(20_000_000) as RawRunWithLine;
      expect(run.error).toMatch(/^stopped after 10 million steps/);
      const stubs = (memoryMap() as Array<{ name: string; start: number; end: number }>).find(
        (r) => r.name === "host stubs",
      )!;
      const pc = Number(run.pc);
      expect(pc >= stubs.start && pc < stubs.end).toBe(true);
      expect(run.error_line).toBe(8);
    });
  }, 60_000);
});

describe("m4 expansion", () => {
  // define(total, x19) collapses to a blank line (line numbers must hold)
  // and every later `total` token becomes x19. Lines join with \n and no
  // trailing newline, so the expected text is "" + "\n" + "    mov x19, 5".
  it("substitutes define() aliases and blanks the define line", () => {
    withEmulator((emu) => {
      const result = emu.m4_expand("define(total, x19)\n    mov total, 5") as {
        success: boolean;
        text?: string;
      };
      expect(result.success).toBe(true);
      expect(result.text).toBe("\n    mov x19, 5");
    });
  });

  // aa -> bb -> aa never settles; the expander gives up after its recursion
  // ceiling and blames line 3, the line that uses the cyclic alias.
  it("reports a cyclic define as an error on the line that uses it", () => {
    withEmulator((emu) => {
      const result = emu.m4_expand("define(aa, bb)\ndefine(bb, aa)\n    mov aa, 5") as {
        success: boolean;
        error?: string;
        error_line?: number;
      };
      expect(result.success).toBe(false);
      expect(result.error).toContain("recursion");
      expect(result.error_line).toBe(3);
    });
  });
});

describe("clobber notes", () => {
  // The printf on line 10 overwrites x9 and line 12 reads it: one row of
  // [register 9, read by an instruction (0), call line 10, read line 12],
  // drained by the first take. The second printf prints what the call
  // left, 0xdeadbeefdeadbeef, as a signed long.
  it("drains one row naming the register, the reader, and both lines", () => {
    withEmulator((emu) => {
      assemble(
        emu,
        [
          "        .data",
          'fmt:    .string "%ld\\n"',
          "        .text",
          "        .global main",
          "main:",
          "        stp     x29, x30, [sp, -16]!",
          "        mov     x9, 42",
          "        ldr     x0, =fmt",
          "        mov     x1, x9",
          "        bl      printf",
          "        ldr     x0, =fmt",
          "        mov     x1, x9",
          "        bl      printf",
          "        ldp     x29, x30, [sp], 16",
          "        mov     w0, 0",
          "        ret",
        ].join("\n"),
      );
      emu.run_until_break(10_000);
      expect(emu.is_halted()).toBe(true);
      expect(emu.take_stdout()).toBe("42\n-2401053088876216593\n");
      expect(Array.from(emu.take_clobber_notes())).toEqual([9, 0, 10, 12]);
      expect(Array.from(emu.take_clobber_notes())).toEqual([]);
    });
  });
});

describe("frames", () => {
  /** The address the line map gives 1-based editor `line`. */
  function pcOfLine(emu: EmulatorInstance, line: number): number {
    const map = Array.from(emu.get_line_map());
    for (let i = 0; i + 1 < map.length; i += 2) {
      if (map[i + 1] === line) return map[i];
    }
    throw new Error(`no instruction on line ${line}`);
  }

  // The shipped locals example with its fixture input "7 4", stopped on
  // line 38 (`ldr a_r, [fp, a_s]`), once scanf has stored both. The slides
  // draw this frame: 32 bytes, the saved fp at fp + 0 (0, main has no
  // caller frame) and the saved lr at fp + 8, a_s = 7 at fp + 16 and
  // b_s = 4 at fp + 20.
  it("decodes the locals frame the slides draw", () => {
    withEmulator((emu) => {
      const source = readFileSync(path.join(process.cwd(), "public/examples/cpsc355/locals.s"), "utf8");
      assemble(emu, source);
      emu.push_stdin("7 4\n");
      emu.set_breakpoint(pcOfLine(emu, 38));
      emu.run_until_break(10_000);
      const snap = decodeFrames(emu.frames());
      const layout = decodeFrameLayout({ numbers: Array.from(emu.frame_layout()), names: emu.frame_names() });
      expect(snap?.frames).toHaveLength(1);
      const main = snap!.frames[0];
      const fp = Number(emu.get_register(29));
      expect(main.state).toBe(FRAME_STATE.complete);
      expect(main.record).toBe(fp);
      expect(main.spEntry - main.lo).toBe(32);
      expect(readU64(emu, fp)).toBe(0n);
      const view = new DataView(emu.get_memory_range(fp + 16, 8).buffer);
      expect([view.getInt32(0, true), view.getInt32(4, true)]).toEqual([7, 4]);
      const fn = layout!.functions.find((f) => f.entry === main.entry);
      expect(fn?.name).toBe("main");
      expect(fn?.frameBytes).toBe(32);
      expect(fn?.slots.map((s) => [s.offset, s.width, s.name])).toEqual([
        [16, 4, "a_s"],
        [20, 4, "b_s"],
      ]);
      expect(snap!.chainOk).toBe(true);
    });
  });

  const OVERFLOW = `// fill_marks writes eight marks into a four-int local array: the last
// four land on main's saved fp and lr.

define(fp, x29)
define(lr, x30)

marks_s = 16                            // int marks[4]: fp + 16 to fp + 31
alloc = -(16 + 16) & -16                // 16 bytes of locals: -32
dealloc = -alloc

        .text
// fill_marks() sets marks[i] = i + 1 for i = 0 to 7 (bug: marks holds 4)
        .balign 4
        .global fill_marks
fill_marks:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        add     x9, fp, marks_s         // x9 = &marks[0]
        mov     w10, 0                  // i = 0
        b       fm_test
fm_loop:
        add     w11, w10, 1
        str     w11, [x9, w10, sxtw 2]  // marks[i] = i + 1
        add     w10, w10, 1
fm_test:
        cmp     w10, 8                  // bug: should be 4
        b.lt    fm_loop
        ldp     fp, lr, [sp], dealloc
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        bl      fill_marks
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

  // fill_marks's 32-byte frame ends at main's frame record, with marks at
  // fp + 16, so marks[4] and marks[5] land on main's saved fp and marks[6]
  // and marks[7] on its saved lr: 7 | 8 << 32. main's ret then jumps to
  // 0x800000007. Line 23 is the store, line 39 main's ret.
  it("reports the writes over main's record and the return they break", () => {
    withEmulator((emu) => {
      assemble(emu, OVERFLOW);
      emu.run_until_break(10_000);
      expect(emu.is_halted()).toBe(true);
      const snap = decodeFrames(emu.frames())!;
      const main = snap.frames[0];
      expect(main.fpHit).toMatchObject({ pc: pcOfLine(emu, 23), element: 5 });
      expect(main.lrHit).toMatchObject({ pc: pcOfLine(emu, 23), element: 7 });
      expect(emu.frame_names()[main.lrHit!.arrayName!]).toBe("marks_s");
      expect(snap.badReturn).toMatchObject({ pc: pcOfLine(emu, 39), target: 0x8_0000_0007 });
    });
  });

  // fill_words writes four 8-byte words into a two-word array: words[3] is
  // main's saved lr, so main's ret jumps to 0x4141414141414141, eight 'A's,
  // what a %s overrun leaves; far above 2^53, past an exact f64.
  const WORDS = `// fill_words writes past its array onto main's saved fp and lr.

define(fp, x29)
define(lr, x30)

words_s = 16                            // long words[2]: fp + 16 to fp + 31
alloc = -(16 + 16) & -16
dealloc = -alloc

        .text
// fill_words() sets words[i] for i = 0 to 3 (bug: words holds 2)
        .balign 4
        .global fill_words
fill_words:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        add     x9, fp, words_s         // x9 = &words[0]
        ldr     x11, =0x4141414141414141
        mov     w10, 0
        b       fw_test
fw_loop:
        str     x11, [x9, w10, sxtw 3]  // words[i] = "AAAAAAAA"
        add     w10, w10, 1
fw_test:
        cmp     w10, 4
        b.lt    fw_loop
        ldp     fp, lr, [sp], dealloc
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        bl      fill_words
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

  it("hands back a garbage return address from run_to as a number", () => {
    withEmulator((emu) => {
      assemble(emu, WORDS);
      // Step out of main: depth 0.
      const r = emu.run_to(10_000, 0, -1) as RawRun & { bad_return: boolean; reached: boolean };
      expect(r).toMatchObject({ bad_return: true, reached: false, halted: false });
      expect(r.pc).toBe(Number(0x4141_4141_4141_4141n));
    });
  });

  // Steps 1 to 32 run to main's ret (run_to's count above); step 33 fetches
  // at 0x4141414141414141, which is not a multiple of 4: the bus error
  // errors.rs words for a jump there.
  const WORDS_FAULT =
    "Bus error\nthe program jumped to 0x4141414141414141, which is not a multiple of 4, so no " +
    "instruction starts there. Usually a `ret` read a return address that a store overwrote on " +
    "the stack, or a `br`/`blr` went through a register holding a number instead of a code " +
    "address: keep each store inside its own variable, and load a function's address with " +
    "`ldr xN, =label`";

  it("ends a run through a garbage return with the bus error, not a trap", () => {
    withEmulator((emu) => {
      assemble(emu, WORDS);
      const r = emu.run_until_break(10_000) as RawRun;
      expect(r).toMatchObject({ halted: true, steps_executed: 33, error: WORDS_FAULT });
      expect(r.pc).toBe(Number(0x4141_4141_4141_4141n));
    });
  });

  it("steps onto a garbage return and back off it without a trap", () => {
    withEmulator((emu) => {
      assemble(emu, WORDS);
      for (let i = 0; i < 31; i++) emu.step();
      const ret = emu.step() as RawRun;
      expect(ret.halted).toBe(false);
      expect(ret.error ?? null).toBeNull();
      expect(ret.pc).toBe(Number(0x4141_4141_4141_4141n));
      const fault = emu.step() as RawRun;
      expect(fault).toMatchObject({ halted: true, error: WORDS_FAULT });
      const back = emu.step_back() as RawRun;
      expect(back.pc).toBe(Number(0x4141_4141_4141_4141n));
    });
  });

  // tick and tock in turn: main and the first 199 calls fill the call
  // tree's 200 nodes, and the 200th call, the 100th tock, drops the
  // returned calls 1 to 99 to make room.
  const TICK_TOCK = `        .text
        .global tick
tick:
        mov     w0, 1
        ret
        .global tock
tock:
        mov     w0, 2
        ret
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w19, 0
loop:
        bl      tick
        bl      tock
        add     w19, w19, 1
        cmp     w19, 150
        b.lt    loop
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

  it("steps back over the call that drops the earliest calls and forward again to the same numbers", () => {
    withEmulator((emu) => {
      assemble(emu, TICK_TOCK);
      const tock = Number(emu.resolve_label("tock"));
      emu.set_breakpoint(tock);
      for (let i = 0; i < 100; i++) {
        emu.step();
        emu.run_until_break(10_000_000);
      }
      emu.clear_breakpoint(tock);
      // The tree's header: nodes, current, outside, dropped, earlier, and
      // the width of x0's last write (tick's mov w0).
      const head = (n: number[]) => {
        const at = FRAMES_HEADER + n[8] * FRAME_ROW + n[9] * 2;
        return n.slice(at, at + 6);
      };
      const dropped = Array.from(emu.frames());
      expect(head(dropped)).toEqual([102, 102, 0, 99, 99, 4]);
      emu.step_back();
      const full = Array.from(emu.frames());
      expect(head(full)).toEqual([200, 1, 0, 0, 0, 4]);
      emu.step();
      expect(Array.from(emu.frames())).toEqual(dropped);
      emu.step_back();
      expect(Array.from(emu.frames())).toEqual(full);
    });
  });

  it("reads as absent from a wasm build that predates the frames", () => {
    expect(readFrames({})).toBeNull();
    expect(readFrameLayout({})).toBeNull();
    expect(decodeFrames([])).toBeNull();
  });
});

describe("set_real_time", () => {
  it("is on the build under the name the worker and the wrapper probe for", () => {
    // Both feature-detect it, so a rename here would quietly give the
    // terminal pane today's refund caps instead of failing.
    withEmulator((emu) => {
      expect(typeof (emu as { set_real_time?: unknown }).set_real_time).toBe("function");
      emu.set_real_time(true);
      emu.set_real_time(false);
    });
  });
});

describe("set_window_size", () => {
  it("is on the build under the name the worker and the wrapper probe for, columns first", () => {
    // Both feature-detect it, so a rename here would quietly leave a program
    // in the terminal pane guessing its size. 48 columns by 43 rows reads
    // back from TIOCGWINSZ (0x5413) as ws_row 0x2b, then ws_col 0x30. The
    // machine answers a size only while the step-back ring is paused, as
    // the pane pauses it.
    withEmulator((emu) => {
      const set = (emu as { set_window_size?: (cols: number, rows: number) => void })
        .set_window_size;
      expect(typeof set).toBe("function");
      assemble(
        emu,
        `
        .data
        .balign 8
ws:     .quad   0
fmt:    .string "%ld %016lx\\n"
        .text
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     x0, 1
        mov     x1, 0x5413
        ldr     x2, =ws
        mov     x8, 29
        svc     0
        mov     x1, x0
        ldr     x9, =ws
        ldr     x2, [x9]
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`,
      );
      emu.set_snapshots_paused(true);
      set?.call(emu, 48, 43);
      const run = emu.run_until_break(100_000) as RawRun;
      expect(run.halted).toBe(true);
      expect(emu.take_stdout()).toBe("0 000000000030002b\n");
    });
  });
});
