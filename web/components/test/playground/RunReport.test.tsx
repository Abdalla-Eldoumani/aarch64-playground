// @vitest-environment jsdom
// The words over the registers: what the last step did, and the line that runs next.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { NextLine } from "@/components/playground/NextLine";
import { RunReport } from "@/components/playground/RunReport";
import * as drawn from "@/lib/playground/drawn-program";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";
import type { RunTrace } from "@/lib/run-words/trace";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

const SOURCE = `        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w19, 40
        add     w19, w19, 2
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

let trace: RunTrace;
beforeAll(async () => {
  trace = (await runOf(SOURCE)).run;
});
afterEach(cleanup);

const at = (step: number | null): PageRun => {
  const view = { lib: drawn, run: trace, step } as unknown as PageRunView;
  return { subscribe: () => () => {}, read: () => view } as unknown as PageRun;
};

const report = (run: PageRun, more: Partial<Parameters<typeof RunReport>[0]> = {}) => (
  <RunReport run={run} stepCount={4} isRunning={false} isHalted={false} error={null} {...more} />
);

describe("RunReport", () => {
  it("says which line just ran and what it did", () => {
    const { container } = render(report(at(4)));
    expect(screen.getByText("Line 7 just ran")).toBeTruthy();
    expect(container.querySelector('[aria-live="polite"]')?.textContent).toBe(drawn.stepWords(trace, 3).sentence);
  });

  it("says nothing of a step that nobody knows, or of one that the typing made", () => {
    const { container, rerender } = render(report(at(null)));
    expect(container.querySelector("[aria-live]")?.textContent).toBe("");
    rerender(report(at(4), { isQuiet: true }));
    expect(container.querySelector("[aria-live]")?.getAttribute("aria-live")).toBe("off");
  });

  it("says a fault once, over what there is to say about it, and not that its line ran", async () => {
    const { run } = await runOf(`        .text
        .balign 4
        .global main
main:   mov     x9, 0
        ldr     x0, [x9]
        ret
`);
    const view = { lib: drawn, run, step: run.count } as unknown as PageRunView;
    const error = "line 5: stopped: tried to read from address 0x0, which is not part of any program section";
    const { container } = render(report({ subscribe: () => () => {}, read: () => view } as unknown as PageRun, { error }));
    expect(screen.getByText("Line 5 stopped the program")).toBeTruthy();
    expect(container.textContent).not.toContain("just ran");
    expect(container.querySelector("[aria-live]")!.textContent).toBe("");
    expect(container.textContent!.match(/tried to read/g)).toHaveLength(1);
    const [what, note] = screen.getByRole("alert").querySelectorAll("p");
    expect(what.textContent).toBe(error);
    expect(note.textContent).toBeTruthy();
  });

  it("says what to press before anything has run", () => {
    render(report(at(0), { stepCount: 0 }));
    expect(screen.getByText("Nothing has run yet")).toBeTruthy();
    expect(screen.getByText("Press Step to run one line, or Run for all of them.")).toBeTruthy();
  });
});

describe("NextLine", () => {
  const emu = {
    currentLine: null,
    instructions: [],
    pc: "0x0",
    externalCall: null,
    blocked: false,
    programLoaded: true,
    isHalted: true,
    exitCode: 0,
    registers: ["0x0"],
    lineLabel: () => null,
  } as unknown as Parameters<typeof NextLine>[0]["emu"];
  const next = (step: number, more: Partial<typeof emu> = {}) => (
    <NextLine run={at(step)} emu={{ ...emu, ...more }} source={SOURCE} isInTerminal={false} hasFailed={false} isShort={false} />
  );

  it("says that main returned only where its number is the exit code", () => {
    const { rerender } = render(next(trace.count));
    expect(screen.getByText("main returned 0")).toBeTruthy();
    // main returned 256, of which the shell gets one byte.
    rerender(next(trace.count, { registers: ["0x100"] }));
    expect(screen.getByText("It exited with code 0")).toBeTruthy();
    rerender(next(trace.count, { exitCode: null }));
    expect(screen.getByText("It stopped without an exit code")).toBeTruthy();
  });
});
