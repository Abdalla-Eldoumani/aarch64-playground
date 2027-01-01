// The recording a page draws a run from, against the same program stepped one
// instruction at a time on a machine that records nothing: every field of
// every step, on shipped programs and on one that has each odd kind of step in
// it. Then those kinds by hand, each way a run can end, and a long run's stretch.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ranAt, readRecording, recordedStep, stepAt, type RecordedStep, type Recording } from "@/lib/emulator/recording";
import { keepRun, RECORDED_STEPS } from "@/lib/emulator/run-recorder";
import { EXAMPLES } from "@/lib/playground/example-catalog";
import { combineSources } from "@/lib/playground/file-map";
import { made } from "@/lib/test/emulator/made";

const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js")) as typeof import(
  "@/lib/wasm-node/aarch64_emulator"
);
type Machine = InstanceType<typeof wasm.Emulator>;

const machines: Machine[] = [];
const makeMachine = () => {
  const machine = new wasm.Emulator();
  machines.push(machine);
  return machine;
};
afterEach(() => {
  for (const machine of machines.splice(0)) machine.free();
});

function load(source: string, machine = makeMachine()): Machine {
  expect(machine.assemble_and_load(source)).toMatchObject({ success: true });
  return machine;
}

async function record(source: string, input = "", around?: number): Promise<Recording> {
  const machine = makeMachine();
  const runs = keepRun(machine, makeMachine);
  load(source, machine);
  if (input) machine.push_stdin(input);
  return readRecording(made(await runs.record(around)));
}

const allSteps = (recording: Recording) =>
  Array.from({ length: recording.count }, (_, i) => recordedStep(recording, i));

/** x0 to x30, sp, then v0 to v31, as the panels read them. */
function registersOf(machine: Machine): bigint[] {
  const { gpr, sp } = machine.get_all_registers() as { gpr: string[]; sp: string };
  return [...gpr, sp, ...machine.get_vector_registers()].map(BigInt);
}

interface SteppedStep extends Omit<RecordedStep, "registers" | "texts" | "dropped"> {
  changed: RecordedStep["registers"];
  texts: string[];
}

/** The program's steps out of single steps of the machine: one starts where
 *  the pc is on one of its lines, and a library call belongs to its `bl`. */
function stepped(source: string, input: string): SteppedStep[] {
  const machine = load(source);
  if (input) machine.push_stdin(input);
  const map = machine.get_line_map();
  const lines = new Map(Array.from({ length: map.length / 2 }, (_, i) => [map[2 * i], map[2 * i + 1]]));
  machine.take_dirty_addrs();
  const steps: SteppedStep[] = [];
  let found: bigint[] = [];
  while (!machine.is_halted() && !machine.is_blocked()) {
    const pc = Number(machine.get_pc());
    if (lines.has(pc)) {
      const frames = machine.frames();
      found = registersOf(machine);
      const flags = machine.get_nzcv();
      steps.push({
        line: lines.get(pc)!, pc, ran: machine.steps_taken(), depth: frames[8] + frames[2] + frames[1],
        flagsBefore: flags, flags, changed: [], memory: [], texts: [], calls: false,
      });
    } else steps[steps.length - 1].calls = true;
    machine.step();
    const step = steps[steps.length - 1];
    const now = registersOf(machine);
    step.changed = now.flatMap((value, register) => (value === found[register] ? [] : [{ register, before: found[register], now: value }]));
    step.flags = machine.get_nzcv();
    const wrote = machine.take_dirty_addrs();
    for (let i = 0; i < wrote.length; i += 2) {
      const [address, length] = [wrote[i], wrote[i + 1]];
      step.memory.push({ address, length, bytes: machine.get_memory_range(address, Math.min(length, 64)) });
    }
    const text = machine.take_stdout() + machine.take_stderr();
    if (text) step.texts.push(text);
  }
  return steps;
}

const EXAMPLE_DIR = path.join(process.cwd(), "public/examples/cpsc355");
function shipped(stem: string): string {
  const main = fs.readFileSync(path.join(EXAMPLE_DIR, `${stem}.s`), "utf8");
  const files = EXAMPLES.find((example) => example.stem === stem)?.files ?? [];
  return combineSources(main, files.map((name) => ({ name, body: fs.readFileSync(path.join(EXAMPLE_DIR, stem, name), "utf8") })));
}

// Each line's number is what the tests below look its step up by.
const ODD = `.data
fmt:    .string "%d %s\\n"
in:     .string "%d"
        .balign 16
v:      .word 1, 2, 3, 4
buf:    .skip 200
n:      .word 0
.text
.balign 4
.global main
main:
        stp     x29, x30, [sp, -32]!
        mov     x29, sp
        ldr     x9, =v
        ldr     q1, [x9]
        add     v1.4s, v1.4s, v1.4s
        mov     x10, 0
        sub     sp, sp, 16
        str     xzr, [sp, 8]
        add     sp, sp, 16
        ldr     x0, =buf
        mov     w1, 'a'
        mov     x2, 199
        bl      memset
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        ldr     x0, =fmt
        ldr     x1, =n
        ldr     w1, [x1]
        ldr     x2, =buf
        bl      printf
        bl      twice
        cmp     w0, 14
        b.ne    odd
        mov     w0, 0
odd:    ldp     x29, x30, [sp], 32
        ret
twice:  mov     w0, 7
        add     w0, w0, w0
        ret
`;

describe("a recording", () => {
  it.each([
    ["distance", ""],
    ["array-scores", "90\n85\n70\n60\n100\n"],
    ["student-record", ""],
    ["vector-mean", ""],
    ["static-counter", ""],
    ["circle-area", "2.5\n"],
    ["odd steps", "7\n"],
  ])("of %s has what stepping it shows, step for step", async (stem, input) => {
    const source = stem === "odd steps" ? ODD : shipped(stem);
    const recording = await record(source, input);
    const want = stepped(source, input);
    expect(recording).toMatchObject({ first: 0, total: want.length, count: Math.min(want.length, RECORDED_STEPS) });
    allSteps(recording).forEach((step, i) => {
      const { changed, memory, texts, ...same } = want[i];
      expect(step, `step ${i}`).toMatchObject(same);
      expect(step.registers.filter(({ before, now }) => before !== now), `registers of step ${i}`).toEqual(changed);
      expect(step.dropped, `runs of step ${i}`).toBe(0);
      // The machine joins writes that touch, so its runs are at most as many.
      const bytes = (runs: RecordedStep["memory"]) =>
        new Map(runs.flatMap((run) => Array.from(run.bytes, (byte, k) => [run.address + k, byte] as const)));
      expect(bytes(step.memory), `memory of step ${i}`).toEqual(bytes(memory));
      expect(step.texts.map(({ bytes: text }) => new TextDecoder().decode(text)), `texts of step ${i}`).toEqual(texts);
    });
  });

  it("says each odd kind of step without asking the machine again", async () => {
    const steps = allSteps(await record(ODD, "7\n"));
    const at = (line: number) => steps.find((step) => step.line === line)!;
    const PATTERN = 0xdeadbeefdeadbeefn;

    // stp with writeback: two registers' 16 bytes, and sp.
    expect(at(12).registers).toEqual([{ register: 31, before: 0x80000000n, now: 0x7fffffe0n }]);
    expect(at(12).memory.reduce((sum, run) => sum + run.length, 0)).toBe(16);
    // A whole vector register: 4, 3, 2, 1 as lanes, then each doubled.
    expect(at(15).registers).toEqual([{ register: 33, before: 0n, now: 0x00000004000000030000000200000001n }]);
    expect(at(16).registers[0].now).toBe(0x00000008000000060000000400000002n);
    // A write that leaves the register as it was is a write all the same.
    expect(at(17).registers).toEqual([{ register: 10, before: 0n, now: 0n }]);
    expect(at(18).registers).toEqual([{ register: 31, before: 0x7fffffe0n, now: 0x7fffffd0n }]);
    // memset is one step with its true length and 64 of its bytes, and leaves
    // the pattern of a library call, in x9 as in every register it may change.
    const filled = at(24).memory;
    expect(filled).toHaveLength(1);
    expect(filled[0].length).toBe(199);
    expect(filled[0].bytes).toEqual(new Uint8Array(64).fill(97));
    expect(at(24).registers.find(({ register }) => register === 9)?.now).toBe(PATTERN);
    expect(at(24).registers.some(({ register }) => register === 19)).toBe(false);
    // scanf stored a 7.
    expect(at(27).memory.map(({ bytes }) => [...bytes])).toEqual([[7, 0, 0, 0]]);
    // printf's text is 202 bytes: "7 ", 199 letters and the new line.
    expect(at(32).texts).toEqual([
      { stream: "stdout", length: 202, bytes: new TextEncoder().encode(`7 ${"a".repeat(199)}\n`) },
    ]);
    // What a library call left as it was is not in it: x9 held the pattern already.
    expect(at(32).registers.every(({ before, now }) => before !== now)).toBe(true);
    // A call into the program is a step of its own, and its lines are one deeper.
    expect([at(33).depth, at(39).depth, at(41).depth, at(34).depth]).toEqual([1, 2, 2, 1]);
    // cmp 14, 14 sets Z and C, and the branch falls through to the next line.
    expect([at(34).flags, steps[steps.indexOf(at(35)) + 1].line]).toEqual([0b0110, 36]);
    // The calls into the library, and main's return into what called it.
    expect(steps.filter(({ calls }) => calls).map(({ line }) => line)).toEqual([24, 27, 32, 38]);
  });

  it("says that a step holds a sort's writes, and how many of them are not kept", async () => {
    const sort = (data: string, count: number, size: number, compare: string) => `.data
v:      ${data}
.text
.global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =v
        mov     x1, ${count}
        mov     x2, ${size}
        ldr     x3, =${compare}
        bl      qsort
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
less:   ldr     w0, [x0]
        ldr     w1, [x1]
        sub     w0, w0, w1
        ret
`;
    // With a comparator of the program's own the sort goes on in that one's ret.
    const own = allSteps(await record(sort(".word 3, 2, 1", 3, 4, "less")));
    const returns = own.filter(({ line }) => line === 17);
    expect(returns.length).toBeGreaterThan(1);
    expect(returns.every(({ calls }) => calls)).toBe(true);
    expect(returns.some(({ memory }) => memory.length > 0)).toBe(true);
    expect(own.filter(({ line, calls }) => calls && [14, 15, 16].includes(line!))).toEqual([]);
    // With the library's it is all in one bl: ten swaps of twenty words, two of
    // which touch, so 19 runs of bytes, and 16 of them are kept.
    const words = [..."zyxwvutsrqponmlkjihg"].map((letter) => `"${letter}"`).join(", ");
    const [call] = allSteps(await record(sort(`.string ${words}`, 20, 2, "strcmp"))).filter(({ line }) => line === 10);
    expect([call.memory.length, call.dropped, call.calls]).toEqual([16, 3, true]);
  });

  it("keeps two lines a read echoes and what is printed on stderr apart from each other", async () => {
    const source = `.data
in:     .string "%d %d"
msg:    .string "no\\n"
.balign 4
a:      .skip 8
.text
.global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =in
        ldr     x1, =a
        add     x2, x1, 4
        bl      scanf
        mov     x0, 2
        ldr     x1, =msg
        mov     x2, 3
        mov     x8, 64
        svc     0
        ldp     x29, x30, [sp], 16
        ret
`;
    const machine = makeMachine();
    const runs = keepRun(machine, makeMachine);
    load(source, machine);
    for (const text of ["1\n", "2\n"]) {
      machine.run_until_break(100);
      expect(machine.is_blocked()).toBe(true);
      machine.push_stdin_interactive(text);
    }
    const steps = allSteps(readRecording(made(await runs.record())));
    const said = (line: number) =>
      steps.find((step) => step.line === line)!.texts.map(({ stream, bytes }) => [stream, new TextDecoder().decode(bytes)]);
    expect(said(12)).toEqual([["stdout", "1\n"], ["stdout", "2\n"]]);
    expect(said(17)).toEqual([["stderr", "no\n"]]);
  });

  const main = (body: string) => `.text\n.global main\nmain:\n${body}\n`;
  it.each<[string, string, Partial<Recording>]>([
    ["main's return", main(" mov w0, 3\n ret"), { end: "exited", exitCode: 3, count: 2, ran: 3, line: null, message: null }],
    ["a store the server would kill", main(" mov x1, 0\n str x1, [x1]\n ret"), { end: "fault", exitCode: null, count: 2, ran: 2, line: 5 }],
    ["a jump to nowhere", main(" mov x30, 8\n ret"), { end: "fault", count: 2, line: 5 }],
    ["no ret", main(" mov x0, 1"), { end: "fault", count: 1, line: 4 }],
    ["a stack that never ends", main(" sub sp, sp, 1, lsl 12\n b main"), { end: "fault" }],
    ["more printing than the playground lets through", `.data\nf: .string "%1000000d"\n${main(" ldr x0, =f\n bl printf\n b main")}`, { end: "wall" }],
    ["a read with nothing to read", `.data\nf: .string "%d"\nn: .word 0\n${main(" ldr x0, =f\n ldr x1, =n\n bl scanf\n ret")}`, { end: "input", count: 3, line: null, message: null }],
    ["a loop without an end", main(" b main"), { end: "limit", count: 2_500, total: null, ran: null, seen: 1_000_000, seenRan: 1_000_000, line: 4 }],
  ])("ends at %s", async (_, source, want) => {
    const recording = await record(source);
    expect(recording).toMatchObject(want);
    expect(recording.message === null).toBe(!["fault", "wall"].includes(recording.end));
  });

  it("goes past a sleep, and ends where a game takes the terminal over", async () => {
    const sleeps = await record(main(" stp x29, x30, [sp, -16]!\n mov w0, 1000\n bl usleep\n mov w0, 0\n ldp x29, x30, [sp], 16\n ret"));
    expect(sleeps).toMatchObject({ end: "exited", count: 6 });
    const game = await record(shipped("snake"));
    expect(game).toMatchObject({ end: "terminal", message: null, exitCode: null, total: null, ran: null });
    expect(game.seen).toBeGreaterThan(0);
    expect(game.seenRan).toBeGreaterThanOrEqual(game.seen);
    // Nobody has looked at what the game does next, so none of its steps is known.
    expect(game.first + game.count).toBe(game.seen);
    expect([stepAt(game, game.seenRan), stepAt(game, game.seenRan + 1)]).toEqual([game.seen, null]);
  });

  it("goes from the page's count to the machine's and back", async () => {
    const whole = await record(ODD, "7\n");
    expect(whole.seen).toBe(whole.total);
    for (let step = 0; step < whole.count; step++) {
      const ran = whole.rans[step];
      expect([ranAt(whole, step), stepAt(whole, ran)]).toEqual([ran, step]);
      // Inside a library call the page is still at the call's step.
      expect(stepAt(whole, (whole.rans[step + 1] ?? whole.seenRan) - 1)).toBe(step);
    }
    // Over: every step made, and none to stand at past that.
    expect([ranAt(whole, whole.count), stepAt(whole, whole.seenRan)]).toEqual([whole.ran, whole.total]);
    expect([ranAt(whole, whole.count + 1), ranAt(whole, -1)]).toEqual([null, null]);

    // A stretch knows its own steps only.
    const middle = await record(main(" mov x9, 10000\n mov x10, 0\n nop\ntop: subs x9, x9, 1\n b.ne top\n ret"), "", 9_003);
    expect([ranAt(middle, 7_752), ranAt(middle, 7_753), ranAt(middle, 10_252), ranAt(middle, 10_253)]).toEqual([null, 7_753, 10_252, null]);
    expect([stepAt(middle, 7_752), stepAt(middle, 9_003), stepAt(middle, 10_252), stepAt(middle, 10_253)]).toEqual([null, 9_003, 10_252, null]);
  });

  it("has the stretch of a long run around a step, numbered from the run's start", async () => {
    // 3 steps, then two a pass: step 3 + 2k is the subs that makes x9 9,999 - k.
    const source = main(" mov x9, 10000\n mov x10, 0\n nop\ntop: subs x9, x9, 1\n b.ne top\n ret");
    const start = await record(source);
    expect(start).toMatchObject({ first: 0, count: 2_500, total: 20_004, ran: 20_005, end: "exited" });
    const middle = await record(source, "", 9_003);
    expect(middle).toMatchObject({ first: 7_753, count: 2_500, total: 20_004, ran: 20_005, end: "exited" });
    expect(middle.rans[0]).toBe(7_753);
    expect(recordedStep(middle, 1_250)).toMatchObject({ line: 7, ran: 9_003, registers: [{ register: 9, before: 5_500n, now: 5_499n }] });
    // x9 before the stretch: 3 + 2 * 3,875 is its first step.
    expect(middle.registersBefore[18]).toBe(BigInt(10_000 - 3_875));
    // At the end there is nothing after the step, so there is more before it.
    expect(await record(source, "", 20_005)).toMatchObject({ first: 17_504, count: 2_500 });
    expect(await record(source, "", 40)).toMatchObject({ first: 0, count: 2_500 });
  });
});
