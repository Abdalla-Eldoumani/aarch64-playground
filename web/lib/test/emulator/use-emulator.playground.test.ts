import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickBackend } from "@/lib/emulator/backend";
import { normalizeMemoryMap } from "@/lib/emulator/memory-map";
import { useEmulator } from "@/lib/emulator/use-emulator";
import type { StepTarget } from "@/lib/emulator/emulator-state";
import { combineSources } from "@/lib/playground/file-map";
import { createTerminalContext } from "@/lib/playground/terminal-context";
import { dispatchCommand } from "@/lib/terminal/dispatch";

// Step over and step out past the run's 1,000,000-step chunk, on the hub over
// the main-thread backend and the real node build: the hub, the backend and
// the run loop are the shipped ones. Step counts are worked out by hand.
const nodeRequire = createRequire(import.meta.url);
const wasm = nodeRequire(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
type Machine = InstanceType<typeof wasm.Emulator>;
const machines: Machine[] = [];

// The web build of the wasm cannot load under node, so each hub's machine is
// a node one.
vi.mock("@/lib/emulator/emulator", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/emulator")>();
  return {
    ...real,
    loadEmulator: async () => {
      const emu = new wasm.Emulator();
      machines.push(emu);
      return new real.EmulatorInstance(emu);
    },
    detectHostedMode: async (source: string) => wasm.detectHostedMode(source),
    loadMemoryMap: async () => normalizeMemoryMap(wasm.memoryMap()),
  };
});

// Above 0, a run and its input reach the machine this many ms after they are
// sent, in their order, as they reach a worker on a slow computer.
const slow = vi.hoisted(() => ({ ms: 0 }));
vi.mock("@/lib/emulator/backend", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/emulator/backend")>();
  const late = <A extends unknown[], R>(call: (...args: A) => Promise<R>) => async (...args: A) => {
    if (slow.ms) await new Promise((done) => setTimeout(done, slow.ms));
    return call(...args);
  };
  return {
    ...real,
    pickBackend: () => {
      const backend = real.pickBackend();
      backend.runUntilBreak = late(backend.runUntilBreak.bind(backend));
      backend.pushStdin = late(backend.pushStdin.bind(backend));
      backend.closeStdin = late(backend.closeStdin.bind(backend));
      return backend;
    },
  };
});

beforeEach(() => {
  slow.ms = 0;
  window.localStorage.setItem("aarch64-playground:backend", "main");
});

afterEach(() => {
  cleanup();
  for (const emu of machines.splice(0)) emu.free();
});

// work(n) counts to n one pass at a time: stp, mov, mov w9 and b (4), then
// cmp and b.lt for each count 0 to n and an add for each of 1 to n (3n + 2),
// then mov, ldp and ret (3): 3n + 9 steps, so the bl and work(n) take
// 3n + 10. main's bl work is line 35, the mov after it line 36.
const counting = (n: number, low: string, high: string) => `// Counts to ${n} inside a function, one pass at a time.

define(fp, x29)
define(lr, x30)

.data
fmt_out:    .string "count = %d\\n"

.text

// work(w0 = n) -> w0 = n, one loop pass at a time
        .balign 4
        .global work
work:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     w9, 0                       // count
        b       wk_test
wk_loop:
        add     w9, w9, 1
wk_test:
        cmp     w9, w0
        b.lt    wk_loop
        mov     w0, w9
        ldp     fp, lr, [sp], 16
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     w0, ${low}
        movk    w0, ${high}, lsl 16         // w0 = n
        bl      work
        mov     w1, w0
        ldr     x0, =fmt_out
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

// 1,500,000 is 0x16e360: the bl and work take 4,500,010 steps.
const LONG = counting(1_500_000, "0xe360", "0x16");
// 500,000 is 0x7a120: the bl and work take 1,500,010 steps.
const LONGISH = counting(500_000, "0xa120", "0x7");

// spin never returns. main's bl spin is line 19.
const SPIN = `// spin loops forever: an exit condition that never becomes true.

define(fp, x29)
define(lr, x30)

.text

// spin(): never returns
        .balign 4
        .global spin
spin:
        b       spin

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        bl      spin
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

// A load through a null pointer on line 7: a fault.
const NULL_READ = `// reads through a null pointer
        .text
        .balign 4
        .global main
main:
        mov     x0, 0
        ldr     x1, [x0]
        ret
`;

// The array's address waits in x9 while printf runs, and line 18 loads through it.
const WIPED = `// keeps an address in x9 across a call

define(fp, x29)
define(lr, x30)

        .data
nums:   .dword  5, 6, 7

        .text
fmt:    .string "first: %ld\\n"
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x9, =nums
        ldr     x0, =fmt
        bl      printf
        ldr     x1, [x9]
        ldp     fp, lr, [sp], 16
        ret
`;

// The answer to scanf picks which call wipes x9 on the way to line 24.
const EITHER = `// one load, two ways to reach it
        .data
nums:   .dword  5, 6, 7
answer: .word   0
        .text
ask:    .string "%d"
even:   .string "even\\n"
odd:    .string "odd"
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =ask
        ldr     x1, =answer
        bl      scanf
        ldr     x9, =nums
        ldr     x10, =answer
        ldr     w10, [x10]
        tbnz    w10, 0, isodd
        ldr     x0, =even
        bl      printf
        b       load
isodd:  ldr     x0, =odd
        bl      puts
load:   ldr     x1, [x9]
        ldp     x29, x30, [sp], 16
        ret
`;

const paused = (goal: string) =>
  `paused after 1,000,000 steps, before the ${goal} finished. ${goal} again to go on, ` +
  "or check for a loop whose exit condition never becomes true";

/** A hub with `source` assembled and run to `line`, the bl the tests step over. */
async function stoppedAt(source: string, line: number, eachRender?: (hub: ReturnType<typeof useEmulator>) => void) {
  const view = renderHook(() => {
    const hub = useEmulator();
    eachRender?.(hub);
    return hub;
  });
  await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
  await act(async () => {
    await expect(view.result.current.assemble(source)).resolves.toBe(true);
  });
  await press(view, line);
  return view;
}

type Hub = Awaited<ReturnType<typeof stoppedAt>>;

async function press(view: Pick<Hub, "result">, target: StepTarget): Promise<string | null> {
  let said: string | null = null;
  await act(async () => {
    said = await view.result.current.runUntil(target);
  });
  return said;
}

async function gdb(view: Hub, command: string) {
  const ctx = createTerminalContext({
    machine: {
      get current() {
        return view.result.current;
      },
    },
    workspace: () => ({ main: "", extras: [] }),
    pinLayout: vi.fn(),
    applySeeds: vi.fn(),
    workingFiles: () => ({}),
    stageVfsFile: vi.fn(),
    copyVfsFile: vi.fn(),
    removeVfsFile: vi.fn(async () => true),
    writtenRef: { current: null },
    driveForeground: vi.fn(async () => 0),
    built: new Map(),
  });
  let lines: string[] = [];
  await act(async () => {
    lines = (await dispatchCommand(`gdb ${command}`, ctx)).lines;
  });
  return lines;
}

describe("a goal run past the 1,000,000-step run chunk", () => {
  it("pauses with words that say how to go on, and the same press goes on to the line after the call", async () => {
    // stp, mov, mov and movk: the bl is next, 4 steps in.
    const view = await stoppedAt(LONG, 35);
    expect(view.result.current.stepCount).toBe(4);
    for (const k of [1, 2, 3, 4]) {
      expect(await press(view, "over")).toBe(paused("step over"));
      expect(view.result.current.error).toBe(paused("step over"));
      // A pause, not a fault: the status line says so in plain words.
      expect(view.result.current.paused).toBe(true);
      expect(view.result.current.stepCount).toBe(4 + k * 1_000_000);
    }
    // The fifth press runs the last 500,010: 4 + 4,500,010.
    expect(await press(view, "over")).toBe("reached line 36");
    expect(view.result.current.stepCount).toBe(4_500_014);
    expect(view.result.current.error).toBeNull();
    expect(view.result.current.paused).toBe(false);
    expect(view.result.current.stopReason).toBe("reached line 36");
    expect(BigInt(view.result.current.registers[0])).toBe(1_500_000n);
  }, 60_000);

  it("leaves run a plain run, and a later step over starts from where that run stopped", async () => {
    const view = await stoppedAt(LONG, 35);
    expect(await press(view, "over")).toBe(paused("step over"));
    act(() => {
      view.result.current.run();
    });
    // A whole chunk of its own, with run's words: 1,000,004 + 1,000,000.
    await waitFor(() => expect(view.result.current.stepCount).toBe(2_000_004), { timeout: 20_000 });
    await waitFor(() => expect(view.result.current.isRunning).toBe(false));
    expect(view.result.current.error).toBe(
      "paused after 1,000,000 steps without finishing. " +
        "press run to continue, or check for a loop whose exit condition never becomes true",
    );
    expect(view.result.current.paused).toBe(true);
    // In work's loop, two calls deep, with no call on the line: one instruction.
    expect(await press(view, "over")).toBeNull();
    expect(view.result.current.stepCount).toBe(2_000_005);
    expect(view.result.current.paused).toBe(false);
  }, 60_000);

  it("calls a fault an error, never a pause", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await act(async () => {
      await expect(view.result.current.assemble(NULL_READ)).resolves.toBe(true);
    });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => expect(view.result.current.error).toMatch(/^line 7: stopped: tried to read from address 0x0/));
    expect(view.result.current.paused).toBe(false);
  });

  it("names the file of a fault in a program the terminal linked of two", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    // No file of it is main.asm, so that one is empty. The load is line 3 of
    // its file, and line 10 of the joined source.
    const extras = [
      { name: "main.s", body: "        .text\n        .global main\nmain:   b       load\n" },
      { name: "load.s", body: "        .global load\nload:   mov     x9, 0\n        ldr     x0, [x9]\n" },
    ];
    const ws = { main: "", extras };
    await act(async () => {
      await view.result.current.assembleForTool(combineSources(ws.main, ws.extras), [], ws);
    });
    await act(async () => {
      await view.result.current.run();
    });
    expect(view.result.current.error).toMatch(/^load\.s line 3: stopped: tried to read from address 0x0/);
  });

  it("words a refusal for the student and marks its word, and gives the terminal the server's order", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    // The helper's loop is line 5 of the joined source and line 1 of its file.
    const main = "        .text\n        .global main\nmain:   b       lopp";
    const extras = [{ name: "count.s", body: "loop:   b       loop\n" }];
    const source = combineSources(main, extras);
    const what = "There is no `lopp` in this program. Did you mean `loop`, on count.s line 1?";
    const server = "undefined reference to `lopp'";
    await act(async () => {
      await expect(view.result.current.assemble(source, [], { main, extras })).resolves.toBe(false);
    });
    expect(view.result.current.error).toBe(`${what}\n${server}`);
    expect(view.result.current.assemblyErrors).toEqual([
      { line: 3, message: `${what}\n${server}`, mistake: { line: 3, column: 17, length: 4, what, fix: "loop", server } },
    ]);
    await act(async () => {
      await expect(view.result.current.assembleForTool(source, [], { main, extras })).resolves.toEqual({
        success: false,
        error: `${server}\n${what}`,
        errorLine: 3,
      });
    });
  });

  it("counts a `;` that is the word at fault from the same column in the error and the warning", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    const main = "        .text\n        .global main\nmain:   ret";
    const extras = [{ name: "sum.s", body: "        nop ; one\nsum:    add w0, w0; w2\n" }];
    await act(async () => {
      await expect(view.result.current.assemble(combineSources(main, extras), [], { main, extras })).resolves.toBe(false);
    });
    expect(view.result.current.assemblyErrors[0].mistake).toMatchObject({ line: 6, column: 19, length: 1 });
    expect(view.result.current.semicolons[1].marks).toEqual([
      { line: 1, column: 13, end: 18 },
      { line: 2, column: 19, end: 23 },
    ]);
  });

  it("blames a crash through a wiped register on the call, once", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await act(async () => {
      await expect(view.result.current.assemble(WIPED)).resolves.toBe(true);
    });
    act(() => {
      view.result.current.run();
    });
    const note = /Line 18 reads x9, but the printf call on line 17 overwrote it/;
    await waitFor(() => expect(view.result.current.error).toMatch(note));
    expect(view.result.current.error).toMatch(/^line 18: memory fault: the program tried to read 0xdeadbeefdeadbeef, /);
    expect(view.result.current.error).not.toContain("lost its `=`");
    expect(view.result.current.errorCard?.cause).toBe("wiped");
    expect(view.result.current.notes.filter((text) => note.test(text))).toHaveLength(1);

    // The next program's crash is its own.
    await act(async () => {
      await expect(view.result.current.assemble(NULL_READ)).resolves.toBe(true);
    });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => expect(view.result.current.error).toMatch(/^line 7: stopped: tried to read from address 0x0/));
    expect(view.result.current.errorCard).toBeNull();
  });

  it("blames a call only for the crash that came with its note, never for one met again after stepping back", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await act(async () => {
      await expect(view.result.current.assemble(EITHER)).resolves.toBe(true);
    });
    const crash = async (answer: string | null) => {
      await act(async () => {
        if (answer !== null) view.result.current.pushStdin(answer);
        await view.result.current.run();
      });
      expect(view.result.current.error).toMatch(/^line 24: memory fault/);
      return view.result.current.error;
    };
    const back = async (n: number) => {
      for (let i = 0; i < n; i++) await act(async () => view.result.current.stepBack());
      expect(view.result.current.error).toBeNull();
    };
    await act(async () => {
      await view.result.current.run();
    });
    expect(view.result.current.blocked).toBe(true);
    const asked = view.result.current.stepCount;
    // An odd answer goes through puts, on line 23.
    expect(await crash("1\n")).toMatch(/Line 24 reads x9, but the puts call on line 23 overwrote it/);
    await back(1);
    expect(await crash(null)).toContain("lost its `=`");
    // An even one goes through printf, on line 20, to the same load.
    await back(view.result.current.stepCount - asked + 1);
    expect(await crash("2\n")).toContain("lost its `=`");
  });

  it("gives gdb's prompt back at once from c on a program that has already crashed", async () => {
    const view = await stoppedAt(NULL_READ, 7);
    await gdb(view, "c");
    expect(view.result.current.error).toMatch(/^line 7: stopped: tried to read from address 0x0/);
    const startedAt = performance.now();
    await gdb(view, "c");
    expect(performance.now() - startedAt).toBeLessThan(500);
  });

  it("goes on the same way through gdb ni", async () => {
    const view = await stoppedAt(LONGISH, 35);
    expect(await gdb(view, "ni")).toEqual([paused("step over")]);
    expect(view.result.current.stepCount).toBe(1_000_004);
    // 4 + 1,500,010.
    expect(await gdb(view, "ni")).toEqual(["reached line 36"]);
    expect(view.result.current.stepCount).toBe(1_500_014);
  }, 60_000);

  it("says the same for finish from inside the call", async () => {
    // Into work: the bl and its stp, 6 steps in, two calls deep.
    const view = await stoppedAt(LONGISH, 16);
    expect(view.result.current.stepCount).toBe(6);
    expect(await gdb(view, "finish")).toEqual([paused("step out")]);
    // 6 + 1,000,000, then the rest of the 1,500,010: back in main on line 36.
    expect(await gdb(view, "finish")).toEqual(["returned to main at line 36"]);
    expect(view.result.current.stepCount).toBe(1_500_014);
  }, 60_000);

  it("keeps the playground's 10,000,000-step ceiling in its own words", async () => {
    // stp and mov: the bl is next, 2 steps in. Nine presses pause at
    // 9,000,002; the tenth meets the ceiling at 10,000,000 instructions.
    const view = await stoppedAt(SPIN, 19);
    for (let k = 1; k <= 9; k++) expect(await press(view, "over")).toBe(paused("step over"));
    expect(view.result.current.stepCount).toBe(9_000_002);
    expect(await press(view, "over")).toBeNull();
    expect(view.result.current.error).toMatch(/stopped after 10 million steps, which is the playground's ceiling/);
    expect(view.result.current.isHalted).toBe(true);
  }, 120_000);
});

describe("a stop's words on the real hub", () => {
  const exitsWith = (code: number) => `// main leaves ${code} as its exit code.
        .text
        .balign 4
        .global main
main:
        mov     w0, ${code}
        ret
`;

  it("does not say an old program's exit code when a new one runs to the same count", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await act(async () => {
      await expect(view.result.current.assemble(exitsWith(3))).resolves.toBe(true);
    });
    expect(await press(view, "out")).toBe("the program exited with code 3");
    expect(view.result.current.stopReason).toBe("the program exited with code 3");
    const steps = view.result.current.stepCount;

    await act(async () => {
      await expect(view.result.current.assemble(exitsWith(5))).resolves.toBe(true);
    });
    act(() => {
      view.result.current.run();
    });
    await waitFor(() => expect(view.result.current.exitCode).toBe(5));
    await waitFor(() => expect(view.result.current.isRunning).toBe(false));
    expect(view.result.current.stepCount).toBe(steps);
    expect(view.result.current.stopReason).toBeNull();
  });

  it("prints a bad return's card through gdb without the backticks that mark its code", async () => {
    const source = fs.readFileSync(path.join(process.cwd(), "lib/test/emulator/fixtures/lr-not-saved.s"), "utf8");
    // show's bl print_n: it comes back to its own ret, so finish goes nowhere.
    const view = await stoppedAt(source, 28);
    const [line] = await gdb(view, "finish");
    expect(line).toContain("show called out with bl print_n on line 28 before saving lr");
    expect(line).not.toContain("`");
  });
});

// main calls quit, which ends the program through exit(3). quit's four
// instructions start the text at 0x400000; with mainFirst, main's six go
// first and quit starts 24 bytes on, at 0x400018.
const quits = (mainFirst: boolean) => {
  const quit = `
// quit(): never returns
        .balign 4
        .global quit
quit:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     w0, 3                       // exit code
        bl      exit
`;
  const main = `
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        bl      quit
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;
  return `// Ends the program from inside a function, through exit(3).

define(fp, x29)
define(lr, x30)

.text
${mainFirst ? main + quit : quit + main}`;
};

async function assembled(view: Pick<Hub, "result">, source: string) {
  await act(async () => {
    await expect(view.result.current.assemble(source)).resolves.toBe(true);
  });
}

describe("gdb b across a reset", () => {
  // gdb keeps a breakpoint when the program starts again and sets it again by
  // its name; Reset and Assemble are the playground's restart.
  it("stops at the breakpoint again once the program is assembled after a reset", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await assembled(view, quits(false));
    expect(await gdb(view, "b quit")).toEqual(["breakpoint 1 at 0x0000000000400000 (quit)"]);
    act(() => view.result.current.reset());
    await assembled(view, quits(false));
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBeNull();
    expect(view.result.current.pc).toBe(0x400000);
  });

  it("finds the label again in the program as it reads now", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await assembled(view, quits(false));
    await gdb(view, "b quit");
    act(() => view.result.current.reset());
    await assembled(view, quits(true));
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBeNull();
    expect(view.result.current.pc).toBe(0x400018);
  });

  it("says once, at the next gdb command, which breakpoint it could not set again", async () => {
    // gdb: 'Error in re-setting breakpoint 1: Function "quit" not defined.'
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await assembled(view, quits(false));
    await gdb(view, "b quit");
    act(() => view.result.current.reset());
    await assembled(view, quits(false).replaceAll("quit", "leave"));
    const listed = ["Num  Address             What", "1    pending             quit"];
    expect(await gdb(view, "info breakpoints")).toEqual([
      "gdb: error in re-setting breakpoint 1: unknown label 'quit'",
      ...listed,
    ]);
    expect(await gdb(view, "info breakpoints")).toEqual(listed);
  });

  // Loading another program clears every breakpoint, the gutter's included.
  it("drops it when another program is loaded", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await assembled(view, quits(false));
    await gdb(view, "b quit");
    act(() => {
      view.result.current.clearAllBreakpoints();
      view.result.current.reset();
    });
    await assembled(view, quits(false));
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBe(3);
  });
});

// gdb numbers each breakpoint ("Breakpoint 1 at 0x4007b8"), never gives a
// number twice, and deletes one by number or all with a bare delete, printing
// nothing; a deleted breakpoint no longer stops the run.
describe("gdb delete on the real hub", () => {
  async function hubWith(source: string) {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await assembled(view, source);
    return view;
  }

  it("deletes one breakpoint by its number, and the run goes past it", async () => {
    const view = await hubWith(quits(false));
    expect(await gdb(view, "b quit")).toEqual(["breakpoint 1 at 0x0000000000400000 (quit)"]);
    // quit's four instructions come first, so main starts at 0x400010.
    expect(await gdb(view, "b main")).toEqual(["breakpoint 2 at 0x0000000000400010 (main)"]);
    expect(await gdb(view, "delete 1")).toEqual([]);
    expect(await gdb(view, "info breakpoints")).toEqual([
      "Num  Address             What",
      "2    0x0000000000400010  main",
    ]);
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBe(3);
  });

  it("deletes every breakpoint with no number, and numbers the next one on from there", async () => {
    const view = await hubWith(quits(false));
    await gdb(view, "b quit");
    await gdb(view, "b quit");
    expect(await gdb(view, "delete")).toEqual([]);
    expect(await gdb(view, "info breakpoints")).toEqual(["no breakpoints"]);
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBe(3);
    expect(await gdb(view, "b quit")).toEqual(["breakpoint 3 at 0x0000000000400000 (quit)"]);
  });

  it("says gdb's words for a number it does not have, and keeps the breakpoints it has", async () => {
    const view = await hubWith(quits(false));
    await gdb(view, "b quit");
    expect(await gdb(view, "delete 7")).toEqual(["gdb: no breakpoint number 7"]);
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBeNull();
    expect(view.result.current.pc).toBe(0x400000);
  });

  it("stays deleted after the next assemble and Run", async () => {
    const view = await hubWith(quits(false));
    await gdb(view, "b quit");
    await gdb(view, "delete 1");
    await assembled(view, quits(false));
    act(() => {
      void view.result.current.run();
    });
    await waitFor(() => expect(view.result.current.exitCode).toBe(3));
  });

  it("does nothing and says nothing when there are none", async () => {
    const view = await hubWith(quits(false));
    expect(await gdb(view, "delete")).toEqual([]);
    expect(await gdb(view, "info breakpoints")).toEqual(["no breakpoints"]);
  });

  // A gutter dot on the same instruction is a stop of its own.
  it("leaves a gutter dot's stop on the instruction it shared", async () => {
    const view = await hubWith(quits(false));
    // Line 12 is quit's stp, the instruction gdb b quit names.
    act(() => view.result.current.toggleBreakpoint(12));
    await gdb(view, "b quit");
    await gdb(view, "delete 1");
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBeNull();
    expect(view.result.current.pc).toBe(0x400000);
  });

  // gdb's clear deletes every breakpoint on a line, so the list never shows a
  // stop the machine no longer has.
  it("deletes the gdb b on an instruction whose last gutter dot is taken off", async () => {
    const view = await hubWith(quits(false));
    await gdb(view, "b quit");
    act(() => view.result.current.toggleBreakpoint(12));
    act(() => view.result.current.toggleBreakpoint(12));
    expect(await gdb(view, "info breakpoints")).toEqual(["no breakpoints"]);
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBe(3);
  });

  it("deletes every number it is given", async () => {
    const view = await hubWith(quits(false));
    await gdb(view, "b quit");
    await gdb(view, "b main");
    await gdb(view, "b quit");
    expect(await gdb(view, "delete 1 2")).toEqual([]);
    expect(await gdb(view, "info breakpoints")).toEqual([
      "Num  Address             What",
      "3    0x0000000000400000  quit",
    ]);
  });
});

describe("gdb-lite once the program has exited, on the real hub", () => {
  // bt and c read the exit code, so a step back from the exit, which brings
  // the program back, must bring them back too.
  it("lists the frames again and continues after a step back from the exit", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await act(async () => {
      await expect(view.result.current.assemble(quits(false))).resolves.toBe(true);
    });
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBe(3);
    expect(await gdb(view, "bt")).toEqual(["gdb: no frames: the program has finished"]);
    await act(async () => {
      view.result.current.stepBack();
    });
    await waitFor(() => expect(view.result.current.exitCode).toBeNull());
    // Back inside exit, called from quit: the pc is in the library, so quit
    // has no line; main is at its bl quit on line 22.
    expect(await gdb(view, "bt")).toEqual(["#0  quit", "#1  main at line 22"]);
    await gdb(view, "c");
    expect(view.result.current.exitCode).toBe(3);
  });
});

// A call to a local function, a call to printf, a loop, and one m4 line that
// becomes two instructions (line 31). add2 is lines 16 to 20, first in the
// text at 0x400000; main is lines 24 to 42, from 0x400014. Every stop below is
// gdb's own for the same program built with gcc -g, run under qemu-aarch64
// (addresses as add2+N and main+N; GAS lays the program out the same way),
// with lines as the editor numbers them.
const STEPS = `// Small program for gdb's next and step: straight-line code, a call to a
// local function, a call to printf, a loop, and one m4 line that becomes
// two instructions.
define(fp, x29)
define(lr, x30)
define(sum_r, w19)
define(i_r, w20)
define(clear2, \`mov     w21, 0
        mov     w22, 0')

        .data
fmt:    .string "sum %d\\n"

        .text
        .balign 4
add2:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        add     w0, w0, w1
        ldp     fp, lr, [sp], 16
        ret

        .balign 4
        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     sum_r, 0
        mov     w0, 3
        mov     w1, 4
        bl      add2
        mov     sum_r, w0
        clear2
        mov     i_r, 0
loop:   add     sum_r, sum_r, i_r
        add     i_r, i_r, 1
        cmp     i_r, 3
        b.lt    loop
        ldr     x0, =fmt
        mov     w1, sum_r
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;
const ADD2 = 0x400000;
const MAIN = 0x400014;

// main reads an int with scanf (bl scanf on line 19), then adds one to it.
const READ_ADD = `// Reads an int with scanf, then adds one to it.
define(fp, x29)
define(lr, x30)

n_s = 16
alloc = -(16 + 16) & -16
dealloc = -alloc

        .data
fmt_in: .string "%d"

        .text
        .balign 4
        .global main
main:   stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        ldr     x0, =fmt_in
        add     x1, fp, n_s
        bl      scanf
        ldr     w19, [fp, n_s]
        add     w19, w19, 1
        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
`;

describe("gdb n and s, stop for stop with gdb on a -g build", () => {
  /** Each command's words, then where it left the pc. */
  async function stops(view: Hub, commands: string[]) {
    const out: [string[], number][] = [];
    for (const command of commands) out.push([await gdb(view, command), view.result.current.pc]);
    return out;
  }
  const reached = (line: number, pc: number): [string[], number] => [[`reached line ${line}`], pc];

  it("steps a line at a time, and a count of lines at once", async () => {
    expect(await stops(await stoppedAt(STEPS, 26), ["n", "n"])).toEqual([
      reached(27, MAIN + 12),
      reached(28, MAIN + 16),
    ]);
    expect(await stops(await stoppedAt(STEPS, 26), ["n 3"])).toEqual([reached(29, MAIN + 20)]);
  });

  it("runs a local call whole with n, and goes into it with s", async () => {
    const over = await stoppedAt(STEPS, 29);
    expect(await stops(over, ["n"])).toEqual([reached(30, MAIN + 24)]);
    expect(BigInt(over.result.current.registers[0])).toBe(7n);
    expect(await stops(await stoppedAt(STEPS, 29), ["s", "s", "s", "s"])).toEqual([
      reached(16, ADD2),
      reached(17, ADD2 + 4),
      reached(18, ADD2 + 8),
      reached(19, ADD2 + 12),
    ]);
    expect(await stops(await stoppedAt(STEPS, 28), ["s 3"])).toEqual([reached(17, ADD2 + 4)]);
    expect(await stops(await stoppedAt(STEPS, 28), ["s 6"])).toEqual([reached(20, ADD2 + 16)]);
  });

  it("goes back to the caller from a callee's ret with n and with s", async () => {
    expect(await stops(await stoppedAt(STEPS, 20), ["n", "n"])).toEqual([
      reached(30, MAIN + 24),
      reached(31, MAIN + 28),
    ]);
    expect(await stops(await stoppedAt(STEPS, 20), ["s"])).toEqual([reached(30, MAIN + 24)]);
  });

  it("takes an m4 line of two instructions as one line", async () => {
    // gdb follows m4's output there, where they are two lines.
    expect(await stops(await stoppedAt(STEPS, 30), ["n", "n"])).toEqual([
      reached(31, MAIN + 28),
      reached(32, MAIN + 36),
    ]);
  });

  it("follows a loop's back edge to its top", async () => {
    const view = await stoppedAt(STEPS, 36);
    expect(BigInt(view.result.current.registers[20])).toBe(1n);
    expect(await stops(view, ["n"])).toEqual([reached(33, MAIN + 40)]);
    expect(BigInt(view.result.current.registers[20])).toBe(1n);
    expect(await stops(view, ["n 4"])).toEqual([reached(33, MAIN + 40)]);
    expect(BigInt(view.result.current.registers[20])).toBe(2n);
  });

  it("runs printf whole with n and with s", async () => {
    for (const command of ["n", "s"]) {
      const view = await stoppedAt(STEPS, 39);
      expect(await stops(view, [command])).toEqual([reached(40, MAIN + 68)]);
      expect(view.result.current.stdout).toBe("sum 10\n");
    }
  });

  it("stops at main's return before the exit, so counts come out as gdb's", async () => {
    const view = await stoppedAt(STEPS, 41);
    const [ret, out, exit] = await stops(view, ["n", "n", "n"]);
    expect(ret).toEqual(reached(42, MAIN + 76));
    expect(out[0]).toEqual(["main has returned; the next n or s ends the program"]);
    expect(exit[0]).toEqual(["the program exited with code 0"]);
    expect(view.result.current.exitCode).toBe(0);
    expect(await gdb(view, "n")).toEqual(["gdb: the program has finished"]);
  });

  it("stops a count at the exit and says only that", async () => {
    const view = await stoppedAt(STEPS, 40);
    expect(await gdb(view, "n 5")).toEqual(["the program exited with code 0"]);
    expect(view.result.current.exitCode).toBe(0);
  });

  it("stops at a breakpoint inside the call n runs, then steps on from there", async () => {
    const view = await stoppedAt(STEPS, 29);
    act(() => view.result.current.toggleBreakpoint(18));
    expect(await stops(view, ["n", "n", "n"])).toEqual([
      [["stopped at the breakpoint on line 18"], ADD2 + 8],
      reached(19, ADD2 + 12),
      reached(20, ADD2 + 16),
    ]);
    // s stops at the callee's first instruction, before the breakpoint.
    const into = await stoppedAt(STEPS, 29);
    act(() => into.result.current.toggleBreakpoint(18));
    expect(await stops(into, ["s"])).toEqual([reached(16, ADD2)]);
  });

  it("stops a count at a breakpoint on a line it steps to", async () => {
    const view = await stoppedAt(STEPS, 26);
    act(() => view.result.current.toggleBreakpoint(28));
    expect(await stops(view, ["n 3", "n"])).toEqual([
      [["stopped at the breakpoint on line 28"], MAIN + 16],
      reached(29, MAIN + 20),
    ]);
    const into = await stoppedAt(STEPS, 28);
    expect(await gdb(into, "b add2")).toEqual(["breakpoint 1 at 0x0000000000400000 (add2)"]);
    expect(await stops(into, ["s 2", "s"])).toEqual([
      [["stopped at the breakpoint on line 16"], ADD2],
      reached(17, ADD2 + 4),
    ]);
    const inside = await stoppedAt(STEPS, 28);
    act(() => inside.result.current.toggleBreakpoint(18));
    expect(await stops(inside, ["n 3"])).toEqual([[["stopped at the breakpoint on line 18"], ADD2 + 8]]);
  });

  it("stays put on a count of 0 or less and says where", async () => {
    const view = await stoppedAt(STEPS, 26);
    expect(await stops(view, ["n 0", "s 0", "n -1"])).toEqual([
      [["at line 26"], MAIN + 8],
      [["at line 26"], MAIN + 8],
      [["at line 26"], MAIN + 8],
    ]);
    expect(view.result.current.stepCount).toBe(2);
  });

  it("ends a large count at Pause", async () => {
    // spin's line adds, and the next branches back to it, for as long as it runs.
    const view = await stoppedAt(SPIN.replace("spin:\n        b       spin", "spin:   add     w9, w9, 1\n        b       spin"), 19);
    const ctx = createTerminalContext({
      machine: {
        get current() {
          return view.result.current;
        },
      },
      workspace: () => ({ main: "", extras: [] }),
      pinLayout: vi.fn(),
      applySeeds: vi.fn(),
      workingFiles: () => ({}),
      stageVfsFile: vi.fn(),
      copyVfsFile: vi.fn(),
      removeVfsFile: vi.fn(async () => true),
      writtenRef: { current: null },
      driveForeground: vi.fn(async () => 0),
      built: new Map(),
    });
    // Into spin, then its two lines over and over, each pass adding to w9.
    const done = dispatchCommand("gdb s 100000000", ctx);
    await waitFor(() => expect(BigInt(view.result.current.registers[9])).toBeGreaterThan(5n));
    act(() => view.result.current.pause());
    const { lines } = await done;
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^reached line 1[12]$/);
    // Pause itself lowers isRunning; the count lands when the run's last line does.
    await waitFor(() => expect(view.result.current.stepCount).toBeGreaterThan(10));
    expect(view.result.current.stepCount).toBeLessThan(1_000_000);
    expect(view.result.current.isRunning).toBe(false);
  });
});

// STEPS from line 26 by hand: 26, 27, 28 and the bl on 29 are four
// instructions, and add2 on lines 16 to 20 is five.
describe("a count of instructions, gdb's si N and ni N", () => {
  const at = (view: Hub) => view.result.current.pc;

  it("steps that many, into a call with si and over one with ni", async () => {
    const into = await stoppedAt(STEPS, 26);
    expect(await gdb(into, "si 3")).toEqual(["reached line 29"]);
    expect(at(into)).toBe(MAIN + 20);
    expect(await gdb(into, "si 2")).toEqual(["reached line 17"]);
    expect(at(into)).toBe(ADD2 + 4);
    expect(into.result.current.stepCount).toBe(2 + 5);
    const over = await stoppedAt(STEPS, 26);
    expect(await gdb(over, "ni 5")).toEqual(["reached line 31"]);
    expect(at(over)).toBe(MAIN + 28);
  });

  it("is taken back a step at a time", async () => {
    const view = await stoppedAt(STEPS, 26);
    await gdb(view, "si 5");
    const back: number[] = [];
    for (let k = 0; k < 5; k++) {
      await act(async () => view.result.current.stepBack());
      back.push(at(view));
    }
    expect(back).toEqual([ADD2, MAIN + 20, MAIN + 16, MAIN + 12, MAIN + 8]);
    expect(view.result.current.stepCount).toBe(2);
  });

  it("stops sooner at a breakpoint, and goes on from it", async () => {
    for (const command of ["si 5", "ni 5"]) {
      const view = await stoppedAt(STEPS, 26);
      act(() => view.result.current.toggleBreakpoint(28));
      expect(await gdb(view, command)).toEqual(["stopped at the breakpoint on line 28"]);
      expect(at(view)).toBe(MAIN + 16);
      expect(await gdb(view, "si 1")).toEqual(["reached line 29"]);
    }
    const inside = await stoppedAt(STEPS, 26);
    act(() => inside.result.current.toggleBreakpoint(18));
    expect(await gdb(inside, "ni 5")).toEqual(["stopped at the breakpoint on line 18"]);
    // One on the last instruction of the count is a stop at it, as in gdb.
    const last = await stoppedAt(STEPS, 26);
    act(() => last.result.current.toggleBreakpoint(28));
    expect(await gdb(last, "si 2")).toEqual(["stopped at the breakpoint on line 28"]);
  });

  it("stops at the end of the program", async () => {
    for (const command of ["si 100000", "ni 100000"]) {
      const view = await stoppedAt(STEPS, 26);
      expect(await gdb(view, command)).toEqual(["the program exited with code 0"]);
      expect(await gdb(view, command)).toEqual(["gdb: the program has finished"]);
    }
  });

  // From line 18: the add, the bl, two instructions on the way into scanf, and
  // the read, which goes back to line 20.
  it("stops at a read that waits, whose answer finishes the count", async () => {
    const early = await stoppedAt(READ_ADD, 18);
    expect(await gdb(early, "si 4")).toEqual([expect.stringMatching(/^reached 0x[0-9a-f]+ in scanf$/)]);
    for (const [again, line] of [[[], 20], [["si 3"], 22]] as const) {
      const view = await stoppedAt(READ_ADD, 18);
      // Asked again it still waits, and the count is the new one's.
      for (const command of ["si 5", ...again]) expect(await gdb(view, command)).toEqual(["waiting for input"]);
      expect(view.result.current.activity).toBe("waiting");
      act(() => {
        view.result.current.pushStdin("41\n", true);
        view.result.current.resumeAfterInput();
      });
      await waitFor(() => expect(view.result.current.stopReason).toBe(`reached line ${line}`));
    }
  });

  it("pauses a count past 1,000,000 as a run does, and one of 1,000,000 is done", async () => {
    const view = await stoppedAt(SPIN, 19);
    expect(await gdb(view, "si 1000000")).toEqual(["reached line 12"]);
    expect(view.result.current.paused).toBe(false);
    expect(await gdb(view, "si 99999999999999999999999")).toEqual([paused("gdb si N")]);
    expect(view.result.current.paused).toBe(true);
    expect(view.result.current.stepCount).toBe(2 + 2_000_000);
    // A smaller one after it is that small.
    expect(await gdb(view, "si 5")).toEqual(["reached line 12"]);
    expect(view.result.current.stepCount).toBe(2 + 2_000_005);
  }, 60_000);

  it("counts across a sleep, and ends on one", async () => {
    // From line 24: ldr, mov, mov, the svc that sleeps, then b.
    const view = await stoppedAt(DRAWS, 24);
    expect(await gdb(view, "si 4")).toEqual(["reached line 28"]);
    const across = await stoppedAt(DRAWS, 24);
    expect(await gdb(across, "si 5")).toEqual(["reached line 16"]);
  });
});

describe("gdb n and s on the real hub: a long count, no line map, a call back into the program", () => {
  // main calls work three times on 150,000 (0x249f0). As in counting above,
  // each bl work line takes 3 * 150,000 + 10 = 450,010 steps; the mov before
  // each takes one. The first bl work is line 34, the mov after the last 39.
  const THRICE = `// Counts to 150,000 three times, one call per line.

define(fp, x29)
define(lr, x30)
define(n_r, w19)

.text

// work(w0 = n) -> w0 = n, one loop pass at a time
        .balign 4
        .global work
work:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     w9, 0                       // count
        b       wk_test
wk_loop:
        add     w9, w9, 1
wk_test:
        cmp     w9, w0
        b.lt    wk_loop
        mov     w0, w9
        ldp     fp, lr, [sp], 16
        ret

        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        mov     n_r, 0x49f0
        movk    n_r, 0x2, lsl 16            // n = 150,000
        mov     w0, n_r
        bl      work
        mov     w0, n_r
        bl      work
        mov     w0, n_r
        bl      work
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

  it("spends one 1,000,000-step budget on a whole count, and the next n goes on with it", async () => {
    // stp, mov, mov, movk and mov: the first bl work is next.
    const view = await stoppedAt(THRICE, 34);
    expect(view.result.current.stepCount).toBe(5);
    // Two calls and two movs are 900,022 steps; the third call gets the 99,978 left.
    expect(await gdb(view, "n 5")).toEqual([paused("gdb n")]);
    expect(view.result.current.stepCount).toBe(5 + 1_000_000);
    expect(view.result.current.paused).toBe(true);
    // The rest of the fifth line: 450,010 - 99,978.
    expect(await gdb(view, "n")).toEqual(["reached line 39"]);
    expect(view.result.current.stepCount).toBe(5 + 1_350_032);
    expect(await gdb(view, "n")).toEqual(["reached line 40"]);
  }, 60_000);

  // A program with no directives starts at _start, and the playground has no
  // line map for it: each instruction is its own line, as gdb's ni and si.
  const BARE = `_start: mov     x0, 0
        bl      f
        mov     x8, 93
        svc     0
f:      mov     x1, 1
        ret
`;

  it("steps a program with no line map an instruction at a time, n over a call and s into it", async () => {
    const view = renderHook(() => useEmulator());
    await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
    await assembled(view, BARE);
    expect(view.result.current.pc).toBe(0x400000);
    // With no line map the stop is named by its address, as ni's is.
    expect(await gdb(view, "n")).toEqual(["reached 0x400004"]);
    expect(view.result.current.pc).toBe(0x400004);
    expect(await gdb(view, "n 0")).toEqual(["at 0x400004"]);
    expect(await gdb(view, "n")).toEqual(["reached 0x400008"]);
    expect(view.result.current.pc).toBe(0x400008);
    expect(BigInt(view.result.current.registers[1])).toBe(1n);

    const into = renderHook(() => useEmulator());
    await waitFor(() => expect(into.result.current.isLoaded).toBe(true));
    await assembled(into, BARE);
    const said: string[][] = [];
    for (let k = 0; k < 4; k++) said.push(await gdb(into, "s"));
    expect(said).toEqual([["reached 0x400004"], ["reached 0x400010"], ["reached 0x400014"], ["reached 0x400008"]]);
  });

  // qsort calls the program's comparator back; gdb's step at the bl qsort
  // (gcc -g, under qemu-aarch64) stops on the line after it all the same, and
  // stops in the comparator only at a breakpoint there. cmp_int is lines 11 to
  // 15 from 0x400000; main is from 0x400010, its bl qsort on line 25.
  const SORT3 = `// Sorts three ints with qsort and a comparator, then prints the first.
define(fp, x29)
define(lr, x30)

        .data
arr_m:  .word 3, 1, 2
fmt:    .string "%d\\n"

        .text
        .balign 4
cmp_int:
        ldr     w2, [x0]
        ldr     w3, [x1]
        sub     w0, w2, w3
        ret

        .balign 4
        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x0, =arr_m
        mov     x1, 3
        mov     x2, 4
        ldr     x3, =cmp_int
        bl      qsort
        ldr     x0, =fmt
        ldr     x1, =arr_m
        ldr     w1, [x1]
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
`;

  it("runs a library call whole with s when it calls the program's comparator", async () => {
    const view = await stoppedAt(SORT3, 25);
    expect(await gdb(view, "s")).toEqual(["reached line 26"]);
    expect(view.result.current.pc).toBe(0x400010 + 28);
    const over = await stoppedAt(SORT3, 25);
    expect(await gdb(over, "n")).toEqual(["reached line 26"]);
    const into = await stoppedAt(SORT3, 25);
    act(() => into.result.current.toggleBreakpoint(12));
    expect(await gdb(into, "s")).toEqual(["stopped at the breakpoint on line 12"]);
    expect(await gdb(into, "s")).toEqual(["reached line 13"]);
  });

  it("stops a count at a read that waits for input, and the answer finishes its lines", async () => {
    const view = await stoppedAt(READ_ADD, 18);
    expect(await gdb(view, "n 3")).toEqual(["waiting for input"]);
    expect(view.result.current.blocked).toBe(true);
    act(() => {
      view.result.current.pushStdin("41\n", true);
      view.result.current.resumeAfterInput();
    });
    await waitFor(() => expect(view.result.current.stopReason).toBe("reached line 21"));
    expect(BigInt(view.result.current.registers[19])).toBe(41n);
  });
});

// Adds up the numbers it reads until the input ends: w19 holds the sum, w20
// how many there were.
const ADD_UP = `// Adds up the numbers it reads.
define(fp, x29)
define(lr, x30)

n_s = 16
alloc = -(16 + 16) & -16
dealloc = -alloc

        .data
fmt_in: .string "%d"
fmt_out: .string "sum = %d\\n"

        .text
        .balign 4
        .global main
main:   stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        mov     w19, 0
        mov     w20, 0
next:   ldr     x0, =fmt_in
        add     x1, fp, n_s
        bl      scanf
        cmp     w0, 1
        b.ne    done
        ldr     w9, [fp, n_s]
        add     w19, w19, w9
        add     w20, w20, 1
        b       next
done:   ldr     x0, =fmt_out
        mov     w1, w19
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
`;

describe("input typed faster than a slow computer runs the program", () => {
  async function waiting(eachRender?: Parameters<typeof stoppedAt>[2]) {
    const view = await stoppedAt(ADD_UP, 19, eachRender);
    act(() => void view.result.current.run());
    await waitFor(() => expect(view.result.current.isRunning).toBe(false));
    expect(view.result.current.blocked).toBe(true);
    slow.ms = 20;
    return view;
  }
  const send = (view: Hub, line: string) => {
    view.result.current.pushStdin(line, true);
    view.result.current.resumeAfterInput();
  };

  it("reads every line, and the end of the input behind them", async () => {
    const view = await waiting();
    for (const line of ["20\n", "7\n", "15\n"]) {
      act(() => send(view, line));
      await act(() => new Promise((done) => setTimeout(done, 5)));
    }
    act(() => {
      view.result.current.closeStdin();
      view.result.current.resumeAfterInput();
    });
    await waitFor(() => expect(view.result.current.isHalted).toBe(true));
    expect(view.result.current.stdout).toContain("sum = 42\n");
  });

  it("waits or runs at every moment, on the page's own thread too", async () => {
    const seen: string[] = [];
    const view = await waiting((hub) => seen.push(hub.isRunning ? "runs" : hub.blocked ? "waits" : "neither"));
    slow.ms = 0;
    seen.length = 0;
    for (const line of ["20\n", "7\n", "15\n"]) {
      act(() => send(view, line));
      await act(() => new Promise((done) => setTimeout(done, 5)));
      expect(view.result.current.blocked).toBe(true);
    }
    expect(BigInt(view.result.current.registers[19])).toBe(42n);
    expect(new Set(seen)).toEqual(new Set(["runs", "waits"]));
  });

  it("steps back after it, and leaves a step that reaches the read there", async () => {
    const view = await waiting();
    act(() => {
      send(view, "20\n");
    });
    await act(() => new Promise((done) => setTimeout(done, 5)));
    act(() => {
      send(view, "22\n");
    });
    const read = () => BigInt(view.result.current.registers[20]);
    await waitFor(() => expect(read()).toBe(2n));
    await waitFor(() => expect(view.result.current.isRunning).toBe(false));
    expect(view.result.current.blocked).toBe(true);
    const steps = view.result.current.stepCount;

    act(() => view.result.current.stepBack());
    await waitFor(() => expect(view.result.current.stepCount).toBe(steps - 1));
    act(() => view.result.current.step());
    await waitFor(() => expect(view.result.current.stepCount).toBe(steps));
    act(() => send(view, "1\n"));
    await act(() => new Promise((done) => setTimeout(done, 60)));
    expect(view.result.current.isRunning).toBe(false);
    expect(view.result.current.stepCount).toBe(steps);
    expect(read()).toBe(2n);
  });
});

// Prints the clock, then sleeps 40 ms, for ever.
const DRAWS = `// Draws a frame every 40 ms.
define(fp, x29)
define(lr, x30)

        .data
fmt:    .string "frame at %ld.%09ld\\n"
        .balign 8
nap:    .dword  0, 40000000
now:    .dword  0, 0

        .text
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
frame:  mov     x0, 1
        ldr     x1, =now
        mov     x8, 113                     // clock_gettime
        svc     0
        ldr     x0, =fmt
        ldr     x9, =now
        ldp     x1, x2, [x9]
        bl      printf
        ldr     x0, =nap
        mov     x1, 0
        mov     x8, 101                     // nanosleep
        svc     0
        b       frame
`;

// Asks for two numbers with one scanf.
const TWO = `// Reads two numbers at once.
define(fp, x29)
define(lr, x30)

        .data
fmt:    .string "%d %d"

        .text
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -32]!
        mov     fp, sp
        ldr     x0, =fmt
        add     x1, fp, 16
        add     x2, fp, 20
        bl      scanf
        mov     w0, 0
        ldp     fp, lr, [sp], 32
        ret
`;

// Wipes a megabyte from a buffer of 64 bytes: memset dies at the end of its page.
const WIPE_PAST = `// Wipes more than its buffer holds.
define(fp, x29)
define(lr, x30)

        .bss
buf:    .skip   64

        .text
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x0, =buf
        mov     w1, 65
        mov     x2, 0x100000
        bl      memset
        ldp     fp, lr, [sp], 16
        ret
`;

// wipe changes x19 and does not save it; main then loads through it.
const LOSES_X19 = `// Loses a pointer to a call.
        .text
        .balign 4
        .global main
main:   mov     x19, sp
        bl      wipe
        ldr     x0, [x19]
        ret
wipe:   mov     x19, 0
        ret
`;

const LATER = LOSES_X19.replace("ldr     x0, [x19]", "add     x9, x19, 8\n        mov     x0, 0\n        ldr     x0, [x0]");

async function loaded() {
  const view = renderHook(() => useEmulator());
  await waitFor(() => expect(view.result.current.isLoaded).toBe(true));
  return { view, machine: machines[machines.length - 1] };
}

describe("a restored bookmark", () => {
  const seen = ({ view, machine }: Awaited<ReturnType<typeof loaded>>) => {
    const hub = view.result.current;
    const state = {
      steps: hub.stepCount,
      pc: hub.pc,
      sp: hub.sp,
      nzcv: hub.nzcv,
      registers: hub.registers,
      changed: [...hub.changedRegs],
      written: hub.dirtyAddrs,
      notes: hub.notes,
      noted: hub.noteRows,
      line: hub.currentLine,
      call: hub.externalCall,
      stdout: hub.stdout,
      blocked: hub.blocked,
      halted: hub.isHalted,
      exitCode: hub.exitCode,
      running: hub.isRunning,
    };
    let back = 0;
    for (; machine.can_step_back(); back++) machine.step_back();
    return { ...state, back };
  };

  it("tells the page how it goes at a pace, not at each of a thousand sleeps", async () => {
    const backend = pickBackend();
    await backend.init();
    await backend.assemble(DRAWS, []);
    let told = 0;
    backend.onSnapshot(() => told++);
    const { runResult } = await backend.runUntilBreak(20_000, { through: true });
    expect(runResult.steps_executed).toBe(20_000);
    expect(told).toBeLessThan(200);
  });

  it("leaves an ordinary run to tell the page of every chunk", async () => {
    const backend = pickBackend();
    await backend.init();
    await backend.assemble("        .text\n        .global main\nmain:   b       main\n", []);
    let told = 0;
    backend.onSnapshot(() => told++);
    await backend.runUntilBreak(100_000);
    // Ten chunks of 10,000 steps, and the end.
    expect(told).toBe(11);
  });

  // Each count is past the program's stop, or on the way there: 25 steps pass
  // the breakpoint on STEPS' loop three times, READ_ADD waits at its scanf,
  // which TWO is given one of its two numbers for, NULL_READ and WIPE_PAST die,
  // the second after it has written, and DRAWS sleeps on the way.
  it.each([
    ["a program to its end", STEPS, [1, 2, 25, 1_000]],
    ["one that waits for input", READ_ADD, [4, 7, 8, 1_000]],
    ["one that is past its input", READ_ADD, [7, 8, 9, 10, 11, 1_000], "7 4\n"],
    ["one that waits for half its input", TWO, [6, 9, 1_000], "7\n"],
    ["one that dies", NULL_READ, [1, 2, 1_000]],
    ["one that dies halfway through a write", WIPE_PAST, [8, 9, 1_000]],
    ["one that dies by a register a call changed", LOSES_X19, [5, 6, 1_000]],
    ["one that dies later than it read one", LATER, [5, 6, 1_000]],
    ["one that sleeps and draws", DRAWS, [200, 1_500]],
  ])("leaves of %s what as many single steps leave", async (_, source, counts, stdin = "") => {
    for (const count of counts) {
      const stepped = await loaded();
      const hub = () => stepped.view.result.current;
      await act(async () => {
        await hub().assemble(source);
        hub().pushStdin(stdin);
      });
      for (let i = 0; i < count && !hub().isHalted && !hub().blocked; i++) {
        await act(async () => hub().step());
      }

      const restored = await loaded();
      const loop = source.split("\n").findIndex((line) => line.startsWith("loop:")) + 1;
      if (loop) act(() => restored.view.result.current.toggleBreakpoint(loop));
      await act(async () => {
        const verdict = await restored.view.result.current.restoreBookmark({ source, stdin, stepCount: count });
        expect(verdict).toEqual({ success: true, stepped: hub().stepCount });
      });
      expect(restored.view.result.current.replayFrames.map((stop) => stop.stepCount)).toEqual([hub().stepCount]);
      expect(seen(restored), `${count} steps`).toEqual(seen(stepped));
    }
  }, 60_000);

  // READ_ADD waits before the bookmark's last steps, so the restore takes two
  // steps back and makes them again. The line comes right before each of the four.
  it.each([0, 1, 2, 3])("loses no line sent while its last steps are made again, at moment %i", async (at) => {
    const { view, machine } = await loaded();
    const hub = () => view.result.current;
    let made = 0;
    for (const name of ["step_back", "step"] as const) {
      const take = machine[name].bind(machine);
      machine[name] = () => {
        if (made++ === at) hub().pushStdin("7\n");
        return take();
      };
    }
    await act(async () => void (await hub().restoreBookmark({ source: READ_ADD, stepCount: 1_000 })));
    expect(made).toBe(4);
    await act(async () => void (await hub().run()));
    expect(hub()).toMatchObject({ isHalted: true, blocked: false });
    expect(BigInt(hub().registers[19])).toBe(8n);
  });
});

// Adds an x to log.txt, made if there is none: 13 steps to main's ret.
const LOG = `        .text
path:   .string "log.txt"
mark:   .string "x"
        .balign 4
        .global main
main:   mov     w0, -100
        ldr     x1, =path
        mov     w2, 02101
        mov     w3, 0644
        mov     x8, 56
        svc     0
        ldr     x1, =mark
        mov     x2, 1
        mov     x8, 64
        svc     0
        mov     w0, 0
        ret
`;

describe("what a program writes at an older moment", () => {
  /** Five runs of LOG on a page that keeps files as the full playground does, with `first` done after one step of the first. */
  async function fiveRuns(first: (hub: ReturnType<typeof useEmulator>) => void = () => {}) {
    const { view } = await loaded();
    const hub = () => view.result.current;
    const folder = new Map<string, Uint8Array>();
    const refused: string[] = [];
    let isOlder = false;
    hub().keptFilesRef.current = {
      ready: async () => {},
      wrote: (files) => files.forEach(([name, data]) => (isOlder ? refused.push(name) : folder.set(name, data))),
      refused: () => {},
      older: () => void (isOlder = true),
      ended: () => {},
      cleared: () => {},
    };
    const putBack = () => {
      isOlder = false;
      hub().putFilesBack([...folder]);
    };
    const run = async () => {
      await act(async () => {
        await hub().assemble(LOG);
        putBack();
      });
      if (folder.size === 0) {
        await act(async () => hub().step());
        await act(async () => first(hub()));
      }
      await act(async () => void (await hub().run()));
    };
    const text = (data?: Uint8Array) => new TextDecoder().decode(data);
    for (let n = 0; n < 5; n++) await run();
    const kept = () => text(folder.get("log.txt"));
    expect(kept()).toBe("xxxxx");
    return { hub, putBack, run, kept, refused, onMachine: async () => text(await hub().readVfsFile("log.txt")) };
  }

  it.each([0, 1, 9, 11, 1_000])("is not kept on the way to a bookmark %i steps in, nor after it until the next assemble", async (stepCount) => {
    const { hub, putBack, run, kept, refused, onMachine } = await fiveRuns();
    await act(async () => void (await hub().restoreBookmark({ source: LOG, stepCount }, putBack)));
    // The replay finds the files a run finds.
    expect(await onMachine()).toBe(stepCount > 10 ? "xxxxxx" : "xxxxx");
    expect(kept()).toBe("xxxxx");
    await act(async () => hub().step());
    await act(async () => void (await hub().run()));
    expect(await onMachine()).toBe("xxxxxx");
    expect([kept(), new Set(refused)]).toEqual(["xxxxx", new Set(["log.txt"])]);
    await run();
    expect(kept()).toBe("xxxxxx");
  });

  it("is not kept after a save of an earlier run is loaded, until the next assemble", async () => {
    const { hub, run, kept, refused, onMachine } = await fiveRuns((first) => first.saveState("early"));
    await act(async () => hub().loadState("early"));
    for (let n = 0; n < 9; n++) await act(async () => hub().step());
    expect(await onMachine()).toBe("x");
    // Made, then written to.
    expect([kept(), refused]).toEqual(["xxxxx", ["log.txt", "log.txt"]]);
    await act(async () => void (await hub().run()));
    await run();
    expect(kept()).toBe("xxxxxx");
  });

  it("cannot be written over by a copy the page held once the program has taken a step", async () => {
    const { hub, onMachine } = await fiveRuns();
    await act(async () => hub().putFilesBack([["log.txt", new Uint8Array()], ["other.txt", new Uint8Array()]]));
    expect([await onMachine(), hub().vfsFiles]).toEqual(["xxxxx", ["log.txt"]]);
  });

  it("is kept after Back, which stays within the run", async () => {
    const { hub, kept, refused } = await fiveRuns();
    for (let n = 0; n < 4; n++) await act(async () => hub().stepBack());
    expect(kept()).toBe("xxxxx");
    await act(async () => void (await hub().run()));
    expect([kept(), refused]).toEqual(["xxxxx", []]);
  });
});
