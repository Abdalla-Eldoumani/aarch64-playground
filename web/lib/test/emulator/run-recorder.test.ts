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
    const given = page.runs["run"]!.given as Array<{ at: number; text: string }>;
    expect(given.map(({ text }) => text)).toEqual(["3\n", "4\n"]);
    let text = "";
    const want = Array.from({ length: end + 1 }, (_, step) => {
      if (step > 0) walker.step();
      for (const answer of given) if (answer.at === step) walker.push_stdin_interactive(answer.text);
      text += walker.take_stdout();
      return { text, ...shown(walker) };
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
    const fault = await page.seek(end);
    expect(fault?.error).toContain("address 0x0");
    expect(fault?.error_line).toBe(39);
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
    expect(readRecording((await page.runs.record())!)).toMatchObject({ end: "input", ran: page.machine.steps_taken() });
    page.machine.push_stdin_interactive("1\n");
    page.run();
    expect(page.console).toBe("n? 9\nn? 1\nsum 10\n");
    expect(new TextDecoder().decode(page.machine.read_vfs_file("sum.txt"))).toBe("sum 10\n");
  });

  it("forgets input that Back took out of the machine", async () => {
    const page = answered("3\n");
    const { machine, runs } = page;
    while (machine.stdout_seen() > 3) machine.step_back();
    machine.step_back();
    page.run();
    expect(machine.is_blocked()).toBe(true);
    expect(readRecording((await runs.record())!)).toMatchObject({ end: "input", ran: machine.steps_taken() });
  });

  it("gives input again that Back took out of a run after a seek", async () => {
    const page = answered("3\n", "4\n");
    const { machine, runs } = page;
    const [end, whole] = [machine.steps_taken(), await runs.record()];
    const second = runs["run"]!.given[1].at;
    await page.seek(second);
    const there = shown(machine);
    for (let i = 0; i < 3; i++) machine.step_back();
    page.step(3);
    expect(shown(machine)).toEqual(there);
    page.run();
    expect(machine.steps_taken()).toBe(end);
    expect(await runs.record()).toEqual(whole);
    // What is typed after the seek is the student's to take back.
    await page.seek(5);
    machine.push_stdin_interactive("9\n");
    machine.step_back();
    page.run();
    expect(page.console).toBe("n? ");
    expect(readRecording((await runs.record())!)).toMatchObject({ end: "input", ran: machine.steps_taken() });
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

  it("goes to a step of the run a named save belongs to", async () => {
    const page = answered("3\n");
    const { machine, runs } = page;
    const at = machine.steps_taken();
    machine.save_state("first");
    machine.push_stdin_interactive("4\n");
    page.run();
    machine.load_state("first");
    expect(readRecording((await runs.record())!)).toMatchObject({ end: "input", ran: at });
    expect(await page.seek(at)).toMatchObject({ step: at });
    expect(machine.is_blocked()).toBe(true);
    expect(machine.list_states()).toEqual(["first"]);
    // A save outlives a reset and another program, and its run with it.
    machine.reset();
    expect(await runs.record()).toBeNull();
    machine.assemble_and_load(".text\n.global main\nmain:\n ret\n");
    expect(readRecording((await runs.record())!)).toMatchObject({ end: "exited", count: 1 });
    machine.load_state("first");
    expect(readRecording((await runs.record())!)).toMatchObject({ end: "input", ran: at });
    expect(await page.seek(4)).toMatchObject({ step: 4 });
  });

  it("keeps the last steps for Back, and says what the last one wrote", async () => {
    const page = answered("3\n", "4\n");
    const end = page.machine.steps_taken();
    await page.seek(end - 2);
    // The fault's store is the last step, the mov before it the one before.
    await page.seek(1);
    expect([...page.machine.take_dirty_addrs()]).toEqual([0x7fffffe0, 16]);
    page.machine.step_back();
    expect(page.machine.steps_taken()).toBe(0);
    expect(page.machine.can_step_back()).toBe(false);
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
    // Each goes 9,000 steps, and 10,000,000 is where the playground stops one.
    const page = new Page(".text\n.global main\nmain:\n b main\n");
    for (let i = 0; i < 1_200; i++) {
      const landed = await page.runs.seek(9_000);
      if (landed?.step !== 9_000 || landed.error) expect(landed, `seek ${i}`).toEqual({ step: 9_000, error: null, error_line: null });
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
    expect(answers).toEqual([null, null, { step: 100, error: null, error_line: null }]);
    expect(page.machine.steps_taken()).toBe(100);
    expect(rewind).toHaveBeenCalledTimes(1);
    // The same for asks that come each in a task of its own, as a worker's do.
    const late = [30, 20, 10].map(
      (step) => new Promise((landed) => setTimeout(() => landed(page.runs.seek(step)), 0)),
    );
    expect(await Promise.all(late)).toEqual([null, null, { step: 10, error: null, error_line: null }]);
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
    expect(await long).toBeNull();
    expect(goes).toBeGreaterThan(1);
    expect(run.mock.calls.length).toBeLessThan(20);
    expect(await short).toMatchObject({ step: 7 });
    expect(page.machine.steps_taken()).toBe(7);
    vi.restoreAllMocks();
  });

  it.each<[string, (page: Page) => void]>([
    ["another program", ({ machine }) => machine.assemble_and_load(LONG)],
    ["a reset", ({ machine }) => machine.reset()],
    ["more input", ({ machine }) => machine.push_stdin("1\n")],
    ["a named save", ({ machine }) => machine.load_state("first")],
  ])("answers a recording and a seek with nothing after %s", async (_, act) => {
    const page = new Page(LONG);
    page.machine.save_state("first");
    const asked = [page.runs.record(), page.runs.seek(50)];
    act(page);
    expect(await Promise.all(asked)).toEqual([null, null]);
    expect(page.machine.steps_taken()).toBe(0);
  });

  it("makes the newest recording only, and a seek beside it", async () => {
    const page = new Page(LONG);
    const [old, landed, newest] = await Promise.all([
      page.runs.record(),
      page.runs.seek(5_000),
      page.runs.record(),
    ]);
    expect([old, landed?.step]).toEqual([null, 5_000]);
    expect(readRecording(newest!)).toMatchObject({ end: "exited", total: 2 ** 19 + 3 });
    expect(page.machine.steps_taken()).toBe(5_000);
  });

  it("gives a run up once its input fills the log", async () => {
    const page = new Page(ASKS);
    const text = "1".repeat(1024 * 1024);
    for (let i = 0; i < 15; i++) page.machine.push_stdin(text);
    expect(await page.runs.record()).not.toBeNull();
    page.machine.push_stdin(text);
    expect(await page.runs.record()).toBeNull();
    expect(await page.seek(3)).toBeNull();
  });
});
