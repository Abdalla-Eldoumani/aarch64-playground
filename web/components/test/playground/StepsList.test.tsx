// @vitest-environment jsdom
// Every step of a run as a list of buttons: only the rows in sight are there,
// each says where it stands in the whole list, the step that the program
// stands at is the current one and in sight, and the arrow keys go from row to row.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { StepsList } from "@/components/playground/StepsList";
import * as drawn from "@/lib/playground/drawn-program";
import type { PageRun, PageRunView } from "@/lib/playground/page-run";
import type { RunTrace } from "@/lib/run-words/trace";
import { runOf } from "@/lib/test/run-words/helpers/run-of";

// 3,608 steps, of which a recording keeps 2,500.
const SOURCE = `        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w19, 0
test:   cmp     w19, 900
        b.ge    done
        add     w19, w19, 1
        b       test
done:   mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;

let trace: RunTrace;
beforeAll(async () => {
  trace = (await runOf(SOURCE)).run;
});

// jsdom has no layout: the box is 280 px high, and every row 28 px, but for the third, which takes two lines.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(280);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.row === "2" ? 48 : 28;
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const at = (shown: number, more: Partial<PageRunView> = {}) => {
  const view = { lib: drawn, run: trace, shown, isMoving: false, ...more } as unknown as PageRunView;
  return { subscribe: () => () => {}, read: () => view } as unknown as PageRun;
};
const rows = () => screen.getAllByRole("listitem");
const current = () => screen.queryByRole("button", { current: "step" });
const box = () => screen.getByRole("list", { name: "steps" }).parentElement!;
const place = (li: HTMLElement) => parseFloat(li.style.top);

describe("StepsList", () => {
  it("says each step's line and sentence, and where it stands among all of them", () => {
    render(<StepsList run={at(2)} onGoTo={vi.fn()} />);
    expect(trace.count).toBe(2500);
    expect(rows()[1].textContent).toMatch(/^5 ?x29/);
    expect(rows()[1].getAttribute("aria-posinset")).toBe("2");
    expect(rows()[1].getAttribute("aria-setsize")).toBe(String(trace.recording.total ?? -1));
  });

  it("draws the rows in sight alone, and the list as high as all of them", () => {
    render(<StepsList run={at(1)} onGoTo={vi.fn()} />);
    // 280 px and 240 more under it, at 28 px a row.
    expect(rows().length).toBeLessThan(25);
    expect(screen.getByRole("list", { name: "steps" }).style.height).toBe(`${2500 * 28 + 20}px`);
    expect(place(rows()[2])).toBe(56);
    expect(place(rows()[3])).toBe(56 + 48);
  });

  it("marks the step that the program stands at, and none while the pen draws", () => {
    const { rerender } = render(<StepsList run={at(2)} onGoTo={vi.fn()} />);
    expect(current()!.textContent).toMatch(/^5/);
    rerender(<StepsList run={at(2, { isMoving: true })} onGoTo={vi.fn()} />);
    expect(current()).toBeNull();
    rerender(<StepsList run={at(0)} onGoTo={vi.fn()} />);
    expect(current()).toBeNull();
  });

  it("brings that step into sight, and leaves a reader who scrolled away where they are", () => {
    const { rerender } = render(<StepsList run={at(1)} onGoTo={vi.fn()} />);
    rerender(<StepsList run={at(2000)} onGoTo={vi.fn()} />);
    expect(current()!.closest("li")!.dataset.row).toBe("1999");
    const top = place(current()!.closest("li")!);
    expect(box().scrollTop).toBeGreaterThanOrEqual(top + 28 - 280);
    expect(box().scrollTop).toBeLessThanOrEqual(top);
    box().scrollTop = 0;
    fireEvent.scroll(box());
    expect(box().scrollTop).toBe(0);
    expect(rows()[0].dataset.row).toBe("0");
  });

  it("keeps that step in sight as its box gets lower, and a reader who scrolled away where they are", () => {
    let told = () => {};
    vi.useFakeTimers();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(tell: () => void) {
          told = tell;
        }
        observe() {}
        disconnect() {}
      },
    );
    const lower = (height: number) => {
      vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
      act(() => {
        told();
        vi.runAllTimers();
      });
    };
    render(<StepsList run={at(2000)} onGoTo={vi.fn()} />);
    const bottom = place(current()!.closest("li")!) + 28;
    expect(box().scrollTop + 280).toBeGreaterThanOrEqual(bottom);
    lower(100);
    expect(box().scrollTop + 100).toBeGreaterThanOrEqual(bottom);
    box().scrollTop = 0;
    fireEvent.scroll(box());
    lower(60);
    expect(box().scrollTop).toBe(0);
    vi.useRealTimers();
  });

  it("goes to the step that is pressed", () => {
    const onGoTo = vi.fn();
    render(<StepsList run={at(1)} onGoTo={onGoTo} />);
    fireEvent.click(rows()[4].querySelector("button")!);
    expect(onGoTo.mock.calls).toEqual([[5]]);
  });

  it("is one tab stop, and the arrow keys, Home and End go through it", () => {
    render(<StepsList run={at(3)} onGoTo={vi.fn()} />);
    const stops = () => rows().map((row) => row.querySelector("button")!).filter((button) => button.tabIndex === 0);
    expect(stops()).toEqual([current()]);
    act(() => current()!.focus());
    // The next key may come before the next frame.
    const key = (name: string) => {
      fireEvent.keyDown(document.activeElement!, { key: name });
      return (document.activeElement!.closest("li") as HTMLElement).dataset.row;
    };
    expect(key("ArrowDown")).toBe("3");
    expect(stops()).toEqual([document.activeElement]);
    expect(key("ArrowUp")).toBe("2");
    expect(key("End")).toBe("2499");
    expect(key("ArrowDown")).toBe("2499");
    expect(key("Home")).toBe("0");
  });

  it("lets go of the focus after a key that had nowhere to go", () => {
    render(<StepsList run={at(1)} onGoTo={vi.fn()} />);
    act(() => current()!.focus());
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    act(() => (document.activeElement as HTMLElement).blur());
    expect(document.activeElement).toBe(document.body);
  });

  it("offers the steps past either end of a long run's recorded part", () => {
    const onGoTo = vi.fn();
    const recording = { ...trace.recording, first: 400, total: 4000 };
    const later = Object.assign(Object.create(Object.getPrototypeOf(trace)), trace, { recording }) as RunTrace;
    render(<StepsList run={at(401, { run: later })} onGoTo={onGoTo} />);
    fireEvent.click(screen.getByRole("button", { name: "400 earlier steps" }));
    fireEvent.click(screen.getByRole("button", { name: "1,100 later steps" }));
    expect(onGoTo.mock.calls).toEqual([[399], [2901]]);
    expect(rows()[0].getAttribute("aria-posinset")).toBe("401");
  });

  it("has words in place of the list until there is a run to list", () => {
    render(<StepsList run={at(0, { lib: null, run: null })} onGoTo={vi.fn()} />);
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.getByText("Every step is a sentence here, once the program is built.")).toBeTruthy();
  });
});
