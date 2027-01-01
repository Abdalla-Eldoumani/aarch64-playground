// Going to a step of a run, against a machine that was stepped there: with
// input typed as the program asked, files, and a fault among them. Then what
// the student does after going back, and which of the asks and acts that cross
// each other count.
import { createRequire } from "node:module";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readRecording } from "@/lib/emulator/recording";
import { yieldToEventLoop } from "@/lib/emulator/run-loop";
import { keepRun } from "@/lib/emulator/run-recorder";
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

/** The machine on a page, whose run is kept, and its console. */
class Page {
  readonly machine = makeMachine();
  readonly runs = keepRun(this.machine, makeMachine);
  /** What the console shows. */
  console = "";
  /** What the log has, and at which step. */
  get given() {
    return (this.runs["run"] as unknown as { given: Array<{ at: number; text: string }> }).given;
  }

  constructor(source: string) {
    expect(this.machine.assemble_and_load(source)).toMatchObject({ success: true });
  }
  step(times: number) {
    for (let i = 0; i < times; i++) this.machine.step();
    this.draw();
  }
  /** Runs until the program asks or ends, as Run does. */
  run() {
    const { machine } = this;
    while (!machine.is_halted() && !machine.is_blocked()) machine.run_until_break(10_000);
    this.draw();
  }
  async seek(step: number) {
    const landed = await this.runs.seek(step);
    this.draw();
    return landed;
  }
  async recorded() {
    return readRecording(made(await this.runs.record()));
  }
  private draw() {
    this.console = (this.console + this.machine.take_stdout()).slice(0, this.machine.stdout_seen());
  }
}

/** All that the panels show of a machine, and the memory a program here uses. */
const shown = (machine: Machine) => ({
  registers: machine.get_all_registers(),
  vectors: machine.get_vector_registers(),
  changed: [machine.get_changed_registers(), machine.get_changed_fp_registers()],
  steps: machine.steps_taken(),
  state: [machine.is_halted(), machine.is_blocked(), machine.get_exit_code(), machine.stdout_seen(), machine.stderr_seen()],
  frames: machine.frames(),
  call: [machine.last_call(), machine.hostCallContext()],
  files: machine.list_vfs_files().map((name) => [name, machine.read_vfs_file(name)]),
  memory: [0x600000, 0x7fffe000].map((at) => machine.get_memory_range(at, 0x2000)),
});

// Asks for two numbers, keeps their sum in a file, prints it, and stores
// through a null pointer.
const ASKS = `.data
ask:    .string "n? "
in:     .string "%d"
out:    .string "sum %d\\n"
name:   .string "sum.txt"
mode:   .string "w"
.balign 4
n:      .word 0
.text
.global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        mov     w19, 0
        mov     w20, 2
top:    ldr     x0, =ask
        bl      printf
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        ldr     x9, =n
        ldr     w9, [x9]
        add     w19, w19, w9
        fmov    s8, w19
        subs    w20, w20, 1
        b.ne    top
        ldr     x0, =name
        ldr     x1, =mode
        bl      fopen
        mov     x21, x0
        ldr     x1, =out
        mov     w2, w19
        bl      fprintf
        mov     x0, x21
        bl      fclose
        ldr     x0, =out
        mov     w1, w19
        bl      printf
        mov     x9, 0
        str     x9, [x9]
        ret
`;

/** A page whose program has been given `answers`, one each time it asked. */
function answered(...answers: string[]): Page {
  const page = new Page(ASKS);
  page.run();
  for (const text of answers) {
    page.machine.push_stdin_interactive(text);
    page.run();
  }
  return page;
}

describe("a seek", () => {
  it("lands on what stepping there shows, forward and back, input, a file and the fault included", async () => {
    const page = answered("3\n", "4\n");
    const { machine } = page;
    const end = machine.steps_taken();
    // The other machine is given the same at the same steps, one step at a time.
    const walker = makeMachine();
    walker.assemble_and_load(ASKS);
    const { given } = page;
    expect(given.map(({ text }) => text)).toEqual(["3\n", "4\n"]);
    let text = "";
    const want = Array.from({ length: end + 1 }, (_, step) => {
      if (step > 0) walker.step();
      text += walker.take_stdout();
      // At a read it stands before the input that came there.
      const there = { text, ...shown(walker) };
      for (const answer of given) if (answer.at === step) walker.push_stdin_interactive(answer.text);
      return there;
    });
    expect(want[end]).toMatchObject({ text: "n? 3\nn? 4\nsum 7\n", state: [true, false, undefined, 16, 0] });

    // Every step of it, in an order that goes both ways.
    for (let i = 0; i <= end; i++) {
      const step = (i * 37) % (end + 1);
      expect(await page.seek(step)).toMatchObject({ step });
      const { text: said, ...state } = want[step];
      expect(shown(machine), `step ${step}`).toEqual(state);
      expect(page.console, `the console at ${step}`).toBe(said);
    }
    const fault = made(await page.seek(end));
    expect(fault.error).toContain("address 0x0");
    expect(fault.error_line).toBe(39);
    // Past its end it stands at the end, and says so.
    expect(await page.seek(end + 50)).toMatchObject({ step: end });
    expect(await page.seek(Infinity)).toMatchObject({ step: end });
    expect(await page.seek(0)).toEqual({ step: 0, error: null, error_line: null });
    expect(await page.seek(-4)).toMatchObject({ step: 0 });
  });

  it("gives a program the input it had there again when it goes on, by steps or by a run", async () => {
    const page = answered("3\n", "4\n");
    const whole = shown(page.machine);
    await page.seek(10);
    page.run();
    expect(page.console).toBe("n? 3\nn? 4\nsum 7\n");
    expect(shown(page.machine)).toEqual(whole);
    await page.seek(10);
    page.step(whole.steps - 10);
    expect(shown(page.machine)).toEqual(whole);
  });

  it("gives what was typed ahead of a read at its own step, not once the read waits", async () => {
    const page = new Page(ASKS);
    page.step(7);
    page.machine.push_stdin_interactive("3\n4\n");
    page.run();
    const whole = shown(page.machine);
    await page.seek(2);
    page.run();
    expect(shown(page.machine)).toEqual(whole);
  });

  it("drops the later input once the student goes another way, and the recording with it", async () => {
    const page = answered("3\n", "4\n");
    await page.seek(5);
    page.machine.push_stdin_interactive("9\n");
    page.run();
    expect(page.console).toBe("n? 9\nn? ");
    expect(page.machine.is_blocked()).toBe(true);
    expect(await page.recorded()).toMatchObject({ end: "input", ran: page.machine.steps_taken() });
    page.machine.push_stdin_interactive("1\n");
    page.run();
    expect(page.console).toBe("n? 9\nn? 1\nsum 10\n");
    expect(new TextDecoder().decode(page.machine.read_vfs_file("sum.txt"))).toBe("sum 10\n");
  });

  it("stands at a read before its input, and goes on with that or with another", async () => {
    const page = answered("3\n", "4\n");
    const whole = shown(page.machine);
    const second = page.given[1].at;
    await page.seek(second);
    expect(page.machine.is_blocked()).toBe(true);
    expect([page.runs.toCome, page.console]).toEqual([2, "n? 3\nn? "]);
    page.run();
    expect(shown(page.machine)).not.toEqual(whole);
    page.step(1);
    page.run();
    expect(shown(page.machine)).toEqual(whole);
    await page.seek(second);
    page.machine.push_stdin_interactive("8\n");
    expect(page.runs.toCome).toBe(0);
    page.run();
    expect(page.console).toBe("n? 3\nn? 8\nsum 11\n");
  });

  it("knows that what was typed later than Back's step is still in the machine, and a file is not", async () => {
    const page = answered("3\n");
    const { machine } = page;
    machine.upload_vfs_file("notes", new Uint8Array([1, 2]));
    while (machine.stdout_seen() > 3) machine.step_back();
    machine.step_back();
    expect(machine.list_vfs_files()).toEqual([]);
    page.run();
    expect([machine.is_blocked(), page.console]).toEqual([true, "n? 3\nn? "]);
    const there = shown(machine);
    expect(await page.recorded()).toMatchObject({ end: "input", ran: there.steps });
    await page.seek(2);
    await page.seek(there.steps);
    expect(shown(machine)).toEqual(there);
  });

  it("gives the rest of the input at its step after Back in a run that was sought", async () => {
    const page = answered("3\n", "4\n");
    const { machine, runs } = page;
    const [end, whole] = [machine.steps_taken(), await runs.record()];
    const second = page.given[1].at;
    await page.seek(second);
    const there = shown(machine);
    for (let i = 0; i < 3; i++) machine.step_back();
    page.step(3);
    expect(shown(machine)).toEqual(there);
    page.step(1);
    page.run();
    expect(machine.steps_taken()).toBe(end);
    expect(await runs.record()).toEqual(whole);
    // Typed after the seek, it is there a step earlier, and the rest is gone.
    await page.seek(5);
    machine.push_stdin_interactive("9\n");
    machine.step_back();
    page.run();
    expect(page.console).toBe("n? 9\nn? ");
    expect(await page.recorded()).toMatchObject({ end: "input", ran: machine.steps_taken() });
  });

  it("takes a file it was given, at its step", async () => {
    const page = answered("3\n");
    const at = page.machine.steps_taken();
    page.machine.upload_vfs_file("notes", new Uint8Array([1, 2]));
    page.machine.push_stdin_interactive("4\n");
    page.run();
    await page.seek(at - 1);
    expect(page.machine.list_vfs_files()).toEqual([]);
    await page.seek(at);
    expect(page.machine.list_vfs_files()).toEqual(["notes"]);
  });

  it("has the files that were put back before the first step", async () => {
    const page = new Page(ASKS);
    expect(page.machine.put_back_vfs_file("kept", new Uint8Array([7]))).toBe(true);
    page.run();
    await page.seek(3);
    expect(page.machine.list_vfs_files()).toEqual(["kept"]);
  });

  it("says a file was written only where the page has not been", async () => {
    const page = answered("3\n");
    const { machine } = page;
    machine.push_stdin_interactive("4\n");
    await page.seek(Infinity);
    expect(machine.take_changed_files()).toEqual(["sum.txt"]);
    const end = machine.steps_taken();
    await page.seek(end - 1);
    expect(machine.take_changed_files()).toEqual([]);
    await page.seek(end);
    expect(machine.take_changed_files()).toEqual([]);
  });

  it("goes to a step of the run a named save belongs to", async () => {
    const page = answered("3\n");
    const { machine, runs } = page;
    const at = machine.steps_taken();
    machine.save_state("first");
    machine.push_stdin_interactive("4\n");
    page.run();
    machine.load_state("first");
    expect(await page.recorded()).toMatchObject({ end: "input", ran: at });
    expect(await page.seek(at)).toMatchObject({ step: at });
    expect(machine.is_blocked()).toBe(true);
    expect(machine.list_states()).toEqual(["first"]);
    // A save outlives a reset and another program, and its run with it.
    machine.reset();
    expect([await runs.record(), await page.seek(3)]).toEqual(["none", "none"]);
    machine.assemble_and_load(".text\n.global main\nmain:\n ret\n");
    expect(await page.recorded()).toMatchObject({ end: "exited", count: 1 });
    machine.load_state("first");
    expect(await page.recorded()).toMatchObject({ end: "input", ran: at });
    expect(await page.seek(4)).toMatchObject({ step: 4 });
  });

  it("brings back the run of a named save as it was saved, however often", async () => {
    const page = answered("3\n");
    const { machine } = page;
    const there = shown(machine);
    machine.save_state("first");
    for (const text of ["4\n", "5\n"]) {
      machine.load_state("first");
      machine.push_stdin_interactive(text);
      page.run();
      expect(machine.is_halted()).toBe(true);
      machine.load_state("first");
      expect(await page.recorded()).toMatchObject({ end: "input", ran: there.steps });
      await page.seek(Infinity);
      expect(shown(machine)).toEqual(there);
    }
  });

  it("lands each time on the run of a named save while the machine last loaded another program", async () => {
    // A save does not bring its lines: the page assembles its program for them.
    const seen = ({ call: [card, inside], ...rest }: ReturnType<typeof shown>) => ({
      ...rest,
      call: [card, inside ? { ...inside, call_site_line: null } : null],
    });
    // Its library calls stand at other places than those of the save's program.
    const other = ".data\nf: .string \"%d\\n\"\n.text\n.global main\nmain:\n stp x29, x30, [sp, -16]!\n mov w0, 9\n bl labs\n ldr x0, =f\n mov w1, 5\n bl printf\n ldp x29, x30, [sp], 16\n ret\n";
    const page = answered("3\n", "4\n");
    const { machine } = page;
    const end = machine.steps_taken();
    const want = [];
    for (let step = 0; step <= end; step++) {
      await page.seek(step);
      want.push(seen(shown(machine)));
    }
    machine.save_state("first");
    expect(machine.assemble_and_load(other)).toMatchObject({ success: true });
    await page.seek(6);
    const inOther = seen(shown(machine));
    machine.save_state("second");
    for (let i = 0; i <= end; i++) {
      machine.load_state(i % 5 === 4 ? "second" : "first");
      if (i % 5 === 4) {
        await page.seek(6);
        expect(seen(shown(machine)), "the other program").toEqual(inOther);
        machine.load_state("first");
      }
      const step = (i * 37) % (end + 1);
      expect(await page.seek(step)).toMatchObject({ step });
      expect(machine.resolve_label("top")).toBe(0x400010n);
      expect(seen(shown(machine)), `step ${step}`).toEqual(want[step]);
    }
    await page.seek(end - 4);
    page.step(4);
    expect(seen(shown(machine))).toEqual(want[end]);
  });

  it("marks what its last step wrote, and keeps the steps before it for Back, past the run's end too", async () => {
    // Writes 8 bytes on each of 40 passes of 4 steps, and ends with a ret.
    const page = new Page(".text\n.global main\nmain:\n mov x9, 40\ntop:\n sub x10, sp, 64\n str x9, [x10]\n subs x9, x9, 1\n b.ne top\n ret\n");
    const { machine } = page;
    const wrote = () => [...machine.take_dirty_addrs()];
    await page.seek(3);
    expect(wrote()).toEqual([0x7fffffc0, 8]);
    await page.seek(157);
    expect(wrote()).toEqual([]);
    const end = made(await page.seek(Infinity)).step;
    const there = shown(machine);
    for (const past of [0, 1, 100, 127, 128, 129, 1_000]) {
      expect(await page.seek(end + past)).toMatchObject({ step: end });
      expect(shown(machine), `${past} past the end`).toEqual(there);
      expect(wrote(), `${past} past the end`).toEqual([]);
      for (let i = 0; i < 128; i++) machine.step_back();
      expect(machine.steps_taken(), `${past} past the end`).toBe(end - 128);
      page.step(128);
      expect(shown(machine)).toEqual(there);
      machine.take_dirty_addrs();
    }
    await page.seek(1);
    machine.step_back();
    expect([machine.steps_taken(), machine.can_step_back()]).toEqual([0, false]);
  });

  it("does not assemble the program again", async () => {
    const page = answered("3\n");
    const assemble = vi.spyOn(wasm.Emulator.prototype, "assemble_and_load_with_args");
    await page.runs.record();
    await page.seek(3);
    expect(assemble).not.toHaveBeenCalled();
    assemble.mockRestore();
  });

  it("does not use up the program's budget, however often it is made", async () => {
    // Twelve go further than the 10,000,000 steps at which the playground stops a program.
    const page = new Page(".text\n.global main\nmain:\n b main\n");
    for (let i = 0; i < 12; i++) {
      expect(await page.runs.seek(900_000), `seek ${i}`).toEqual({ step: 900_000, error: null, error_line: null });
    }
    expect(page.machine.is_halted()).toBe(false);
  });
});

describe("asks that cross", () => {
  const LONG = ".text\n.global main\nmain:\n mov x9, 1\n lsl x9, x9, 18\ntop: subs x9, x9, 1\n b.ne top\n ret\n";

  it("makes the newest seek only", async () => {
    const page = new Page(LONG);
    const rewind = vi.spyOn(wasm.Emulator.prototype, "rewind");
    const answers = await Promise.all([300_000, 200_000, 100].map((step) => page.runs.seek(step)));
    expect(answers).toEqual(["newer", "newer", { step: 100, error: null, error_line: null }]);
    expect(page.machine.steps_taken()).toBe(100);
    expect(rewind).toHaveBeenCalledTimes(1);
    // The same for asks that stand in line at a worker's port, each a task of its own.
    const { port1: worker, port2: from } = new MessageChannel();
    const late: unknown[] = [];
    await new Promise<void>((haveCome) => {
      worker.onmessage = ({ data: step }) => {
        late.push(page.runs.seek(step));
        if (late.length === 3) haveCome();
      };
      for (const step of [30, 20, 10]) from.postMessage(step);
    });
    worker.close();
    expect(await Promise.all(late)).toEqual(["newer", "newer", { step: 10, error: null, error_line: null }]);
    expect(rewind).toHaveBeenCalledTimes(2);
    rewind.mockRestore();
  });

  it("lets a turn pass in a long one, and a newer one ends it there", async () => {
    const page = new Page(LONG);
    const run = vi.spyOn(wasm.Emulator.prototype, "run_until_break");
    // The clock says each go of 10,000 steps took a turn, whatever the computer.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 20));
    const long = page.runs.seek(400_000);
    for (let turn = 0; turn < 6; turn++) await yieldToEventLoop();
    const goes = run.mock.calls.length;
    const short = page.runs.seek(7);
    expect(await long).toBe("newer");
    expect(goes).toBeGreaterThan(1);
    expect(run.mock.calls.length).toBeLessThan(20);
    expect(await short).toMatchObject({ step: 7 });
    expect(page.machine.steps_taken()).toBe(7);
    vi.restoreAllMocks();
  });

  it.each<[string, (page: Page) => void]>([
    ["another program", ({ machine }) => machine.assemble_and_load(LONG)],
    ["a reset", ({ machine }) => machine.reset()],
    ["a named save", ({ machine }) => machine.load_state("first")],
  ])("answers a recording and a seek with \"changed\" after %s", async (_, act) => {
    const page = new Page(LONG);
    page.machine.save_state("first");
    const asked = [page.runs.record(), page.runs.seek(50)];
    act(page);
    expect(await Promise.all(asked)).toEqual(["changed", "changed"]);
    expect(page.machine.steps_taken()).toBe(0);
  });

  it("makes a recording and a seek again with what the student gave meanwhile", async () => {
    const page = new Page(ASKS);
    const asked = [page.runs.record(), page.runs.seek(Infinity)] as const;
    page.machine.push_stdin("3\n4\n");
    // One lands where that input was not there yet, and with the file.
    page.machine.upload_vfs_file("notes", new Uint8Array([1]));
    const [numbers, landed] = await Promise.all(asked);
    const recording = readRecording(made(numbers));
    expect(recording).toMatchObject({ end: "fault", line: 39 });
    expect(landed).toMatchObject({ step: recording.ran });
    expect(page.machine.list_vfs_files()).toEqual(["notes", "sum.txt"]);
  });

  it("makes a recording again when it was past what the student gives another way", async () => {
    // Exits with the number it reads, after 260,000 steps with nothing to ask.
    const page = new Page(`.data
in:     .string "%d"
.balign 4
n:      .word 0
.text
.global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        mov     x9, 1
        lsl     x9, x9, 17
top:    subs    x9, x9, 1
        b.ne    top
        ldr     x9, =n
        ldr     w0, [x9]
        ldp     x29, x30, [sp], 16
        ret
`);
    page.run();
    page.machine.push_stdin_interactive("1\n");
    page.run();
    expect(page.machine.get_exit_code()).toBe(1n);
    await page.seek(2);
    const record = vi.spyOn(wasm.Emulator.prototype, "record");
    // The clock says each go of 10,000 steps took a turn, whatever the computer.
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 20));
    const numbers = page.runs.record();
    while (record.mock.calls.length < 4) await yieldToEventLoop();
    page.machine.push_stdin_interactive("2\n");
    expect(readRecording(made(await numbers))).toMatchObject({ end: "exited", exitCode: 2 });
    vi.restoreAllMocks();
  });

  it("makes the newest recording only, and a seek beside it", async () => {
    const page = new Page(LONG);
    const [old, landed, newest] = await Promise.all([
      page.runs.record(),
      page.runs.seek(5_000),
      page.runs.record(),
    ]);
    expect([old, made(landed).step]).toEqual(["newer", 5_000]);
    expect(readRecording(made(newest))).toMatchObject({ end: "exited", total: 2 ** 19 + 3 });
    expect(page.machine.steps_taken()).toBe(5_000);
  });

  it("gives a run up once its input fills the log", async () => {
    const page = new Page(ASKS);
    const text = "1".repeat(1024 * 1024);
    for (let i = 0; i < 15; i++) page.machine.push_stdin(text);
    expect(await page.runs.record()).not.toBe("unkept");
    page.machine.push_stdin(text);
    expect([await page.runs.record(), await page.seek(3)]).toEqual(["unkept", "unkept"]);
    // A new run is kept again.
    page.machine.assemble_and_load(ASKS);
    expect(await page.seek(3)).toMatchObject({ step: 3 });
  });
});
