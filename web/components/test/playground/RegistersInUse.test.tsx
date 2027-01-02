// @vitest-environment jsdom
// The registers that a program uses, as the playground lists them beside its run, and pointing at one.
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RegisterPanel } from "@/components/panels/RegisterPanel";
import { useRegistersInUse } from "@/components/playground/RegistersInUse";
import { usePointing } from "@/components/playground/use-pointing";
import { PointerContext } from "@/components/panels/slot-pointer";
import { nodeMachine } from "@/components/test/playground/helpers/node-machine";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import * as drawn from "@/lib/playground/drawn-program";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";
import type { RunTrace } from "@/lib/run-words/trace";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

const SOURCE = `define(k_r, w19)
        .data
fmt:    .string "%d\\n"

        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     k_r, 3
        sub     k_r, k_r, 5
        mov     w1, k_r
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
const lineOf = (text: string) => SOURCE.split("\n").findIndex((line) => line.includes(text)) + 1;

let trace: RunTrace;
beforeAll(async () => {
  trace = (await runOf(SOURCE)).run;
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

/** The run as it stands after the step on the line with `text`. */
function after(text: string, view: Partial<PageRunView> = {}) {
  const i = Array.from({ length: trace.count }, (_, at) => at).find((at) => trace.line(at) === lineOf(text))!;
  return runWith({ step: i + 1, ...view });
}

function runWith(more: Partial<PageRunView>) {
  const view = { lib: drawn, run: trace, step: 0, isUnderWay: false, ...more } as unknown as PageRunView;
  const point = vi.fn();
  return { subscribe: () => () => {}, read: () => view, point } as unknown as PageRun & { point: typeof point };
}

const MACHINE = {
  registers: Array.from({ length: 31 }, (_, i) => `0x${(i === 19 ? 0xffff_fff0n : 0n).toString(16).padStart(16, "0")}`),
  fpRegisters: Array.from({ length: 32 }, () => "0x0000000000000000"),
  sp: "0x000000007ffffff0",
  pc: 0x400010,
  isHalted: false,
  isRunning: false,
  programLoaded: true,
  lineLabel: () => "line 12",
} satisfies Partial<EmulatorState>;

function Column({ run, isQuiet = false, isRunning = false }: { run: PageRun; isQuiet?: boolean; isRunning?: boolean }) {
  const { registers, fpRegisters, sp, pc } = MACHINE;
  return (
    <div {...usePointing(run)}>
      <RegisterPanel
        {...useRegistersInUse(run, { ...MACHINE, isRunning })}
        registers={registers}
        fpRegisters={fpRegisters}
        changedRegs={new Set()}
        sp={sp}
        pc={pc}
        nzcv={0}
        isQuiet={isQuiet}
      />
    </div>
  );
}

const list = () => screen.getByRole("group", { name: "register values" });
const rowOf = (register: number | "pc") => list().querySelector<HTMLElement>(`[data-reg="${register}"]`)!;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the registers in use", () => {
  it("are listed in groups by the student's names, in decimal, with the line that runs next as pc", () => {
    render(<Column run={after("mov     k_r, 3")} />);
    expect(within(list()).getAllByRole("heading").map((heading) => heading.textContent)).toEqual(["Your variables", "Frame"]);
    expect(rowOf(19).textContent).toBe("k_rw19was 0, now 3");
    expect(rowOf(19).className).toContain("reg-now");
    expect(rowOf("pc").textContent).toBe("pcline 12");
    expect(rowOf(9)).toBeNull();
  });

  it("strike the value that the step wrote over, in hex too, and keep every bit in the tooltip", () => {
    render(<Column run={after("sub     k_r, k_r, 5")} />);
    expect(rowOf(19).querySelector("del")!.textContent).toBe("was 3");
    expect(rowOf(19).querySelector("[data-value]")!.textContent).toBe("\u22122");
    expect(rowOf(19).title).toBe("x19: 0x00000000fffffffe");
    press("hex");
    expect(rowOf(19).querySelector("del")!.textContent).toBe("was 0x3");
    expect(rowOf(19).querySelector("[data-value]")!.textContent).toBe("0xfffffffe");
  });

  // locals.s at its scanf: x1 = fp + 16, where a_s is, and x2 = fp + 20, where b_s is.
  it("show an address in its row, and the slot it points to beside it", async () => {
    const file = "public/examples/cpsc355/locals.s";
    const source = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    const { run } = await runOf(source, { input: "7 4\n" });
    const line = source.split("\n").findIndex((text) => text.includes("add     x2, fp, b_s")) + 1;
    const step = Array.from({ length: run.count }, (_, i) => i).find((i) => run.line(i) === line)! + 1;
    const machine = nodeMachine(file, "7 4\n");
    machine.runTo("bl      scanf");
    const state = machine.state();
    const view = { lib: drawn, run, step, isUnderWay: false } as unknown as PageRunView;
    const at = { subscribe: () => () => {}, read: () => view } as unknown as PageRun;
    function Host() {
      const inUse = useRegistersInUse(at, { ...MACHINE, ...state });
      return <RegisterPanel {...inUse} {...state} changedRegs={new Set()} nzcv={0} />;
    }
    render(<Host />, { wrapper: ({ children }) => <PointerContext.Provider value={{ pointed: null, point: vi.fn() }}>{children}</PointerContext.Provider> });
    const slot = await screen.findByRole("button", { name: /^x1 points to a_s in main's frame/ });
    expect(rowOf(1).contains(slot)).toBe(true);
    expect(rowOf(1).querySelector("[data-value]")!.textContent).toBe(`0x${BigInt(state.registers[1]).toString(16)}`);
    machine.emu.free();
  });

  it("show the registers as they change while a run goes on", () => {
    const view = { lib: drawn, run: trace, step: 4, isUnderWay: false } as unknown as PageRunView;
    const run = { subscribe: () => () => {}, read: () => view, point: () => {} } as unknown as PageRun;
    const { rerender } = render(<Column run={run} />);
    expect(rowOf(1)).toBeNull();
    Object.assign(view, { step: null, isUnderWay: true });
    rerender(<Column run={run} isRunning />);
    expect(rowOf(19).querySelector("[data-value]")!.textContent).toBe("\u221216");
    // And has the rows that the program will have used.
    expect(rowOf(1)).toBeTruthy();
  });

  it("are all 32 where the file has 32", () => {
    render(<Column run={after("mov     k_r, 3")} />);
    press("d0–d31");
    press("All 32");
    expect(list().querySelectorAll("[data-reg]")).toHaveLength(32);
  });

  it("say that a call lost a value, in hex too", () => {
    render(<Column run={after("bl      printf")} />);
    expect(rowOf(1).textContent).toBe("w1lost in the call");
    press("hex");
    expect(rowOf(1).textContent).toBe("w1lost in the call");
    expect(rowOf(1).title).toBe("x1: 0xdeadbeefdeadbeef");
  });

  it("read the machine where the recording does not have its step", () => {
    const view = { lib: drawn, run: trace, step: 4, isUnderWay: false } as unknown as PageRunView;
    let tell = () => {};
    const run = { subscribe: (told: () => void) => ((tell = told), () => {}), read: () => view, point: () => {} } as unknown as PageRun;
    const { rerender } = render(<Column run={run} />);
    expect(rowOf(19).querySelector("[data-value]")!.textContent).toBe("\u22122");
    Object.assign(view, { step: null });
    tell();
    rerender(<Column run={run} />);
    expect(rowOf(19).querySelector("[data-value]")!.textContent).toBe("\u221216");
  });

  it("give way to the whole file on a press, which is kept, with the student's names over the convention's", () => {
    const { unmount } = render(<Column run={after("mov     k_r, 3")} />);
    press("All 31");
    expect(list().querySelectorAll("[data-reg]")).toHaveLength(33);
    expect(rowOf(19).textContent).toContain("k_r");
    expect(rowOf(0).textContent).toContain("arg0");
    unmount();
    render(<Column run={after("mov     k_r, 3")} />);
    expect(screen.getByRole("button", { name: "All 31" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("are the whole file where no run is recorded, and say so where the program has used none of a file", () => {
    render(<Column run={runWith({ run: null, step: null })} />);
    expect(list().querySelectorAll("[data-reg]")).toHaveLength(33);
    cleanup();
    render(<Column run={after("mov     k_r, 3")} />);
    press("d0–d31");
    expect(list().textContent).toBe("The program has not used one of these yet.");
  });
});

describe("pointing at a register", () => {
  it("tells the run which one the mouse or the focus is on, and when it has left", () => {
    const run = after("mov     k_r, 3");
    render(<Column run={run} />);
    fireEvent.pointerOver(rowOf(19).querySelector("b")!);
    expect(run.point).toHaveBeenLastCalledWith(19);
    fireEvent.pointerOver(rowOf("pc"));
    expect(run.point).toHaveBeenLastCalledWith(null);
    fireEvent.focus(rowOf(29));
    expect(run.point).toHaveBeenLastCalledWith(29);
    fireEvent.blur(rowOf(29));
    expect(run.point).toHaveBeenLastCalledWith(null);
  });

  it("goes from row to row with the arrow keys, and to the ends with Home and End", () => {
    render(<Column run={after("mov     k_r, 3")} />);
    list().focus();
    const key = (name: string) => fireEvent.keyDown(document.activeElement!, { key: name });
    const at = () => (document.activeElement as HTMLElement).dataset.reg;
    key("ArrowDown");
    expect(at()).toBe("19");
    key("ArrowDown");
    expect(at()).toBe("29");
    key("ArrowUp");
    key("ArrowUp");
    expect(at()).toBe("19");
    key("End");
    expect(at()).toBe("pc");
    key("Home");
    expect(at()).toBe("19");
  });
});
