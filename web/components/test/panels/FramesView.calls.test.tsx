// Pins the list of calls above the frames as a reader meets it: a nested
// list, main first, each call's own calls under it; the call the machine is
// in marked at its edge, a returned one dimmed with its value, a run
// folded with its count, the calls left out counted in words; a return said
// with its value once, after the step. The machine's numbers are written out
// by hand in the frames export's layout (frame-data.ts, call-tree.ts).
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { FramesView } from "@/components/panels/FramesView";

afterEach(cleanup);

const MAIN = 0x400000;
const ADD_TWO = 0x400040;
const RECORD = 0x7fffffe0;

/** One frame row: index, entry, call, return, entry sp, low end, fp at
 *  entry, record, state, flags, and two empty hits. */
function frameRow(index: number, entry: number, callPc: number, spEntry: number, lo: number, record: number, state: number) {
  return [index, entry, callPc, callPc ? callPc + 4 : 0xffff0000, spEntry, lo, 0, record, state, 0, 0, 0, -1, -1, 0, 0, -1, -1];
}

/** One call tree node: caller (one more than its index, 0 for none),
 *  entry, calls, open calls, the width the function reads x0 at, x0 at the
 *  call and at the return, each as high and low halves, and the width of
 *  x0's last write before that return. */
function node(parent: number, entry: number, calls: number, open: number, width: number, arg: number, ret: number, retWidth: number) {
  return [parent, entry, calls, open, width, 0, arg, 0, ret, retWidth];
}

/** main's frame and, with `called`, a leaf add_two entered from 0x400010;
 *  then the call tree `tree` (its header and nodes), if any. */
function frames(called: boolean, step: number, tree: number[] | null): number[] {
  const rows = [frameRow(0, MAIN, 0, RECORD + 32, RECORD, RECORD, 0)];
  if (called) rows.push(frameRow(1, ADD_TWO, 0x400010, RECORD, RECORD, 0, 3));
  return [step, 0, 0, 0, 1, 0, 0, 0, rows.length, 0, ...Array(7).fill(0), ...rows.flat(), ...(tree ?? [])];
}

// main, which reads no argument, calls add_two(5), which returns 7 in w0.
// The tree's header: nodes, current, calls past the list's ends that the
// machine is inside, calls with no row, the earlier ones among those, and
// the width of x0's last write.
const IN_ADD_TWO = [2, 2, 0, 0, 0, 4, ...node(0, MAIN, 1, 1, 0, 1, 0, 0), ...node(1, ADD_TWO, 1, 1, 4, 5, 0, 0)];
const BACK_IN_MAIN = [2, 1, 0, 0, 0, 4, ...node(0, MAIN, 1, 1, 0, 1, 0, 0), ...node(1, ADD_TWO, 1, 0, 4, 5, 7, 4)];

const LAYOUT = {
  numbers: [2, MAIN, ADD_TWO, 0, 32, 1, 0, 0, ADD_TWO, 0x400048, 1, 0, 0, 0, 0],
  names: ["main", "add_two"],
};

function props(over: Partial<Parameters<typeof FramesView>[0]> = {}): Parameters<typeof FramesView>[0] {
  const registers = Array(31).fill("0x0000000000000000") as string[];
  registers[29] = `0x${RECORD.toString(16)}`;
  return {
    frames: frames(true, 8, IN_ADD_TWO),
    frameLayout: LAYOUT,
    registers,
    sp: `0x${RECORD.toString(16)}`,
    pc: ADD_TWO,
    getMemory: (_addr, len) => new Uint8Array(len),
    dirtyAddrs: [],
    memoryRegions: [],
    lineLabel: () => null,
    programLoaded: true,
    running: false,
    calls: "above",
    ...over,
  };
}

const list = () => screen.getByRole("list", { name: "calls so far" });
const said = () => screen.getByRole("status").textContent?.trim();
/** A row's paragraph in the list by its visible call text. */
const row = (call: string) => within(list()).getAllByText(call, { selector: "span" })[0].closest("p")!;

describe("FramesView's list of calls", () => {
  it("is a nested list, main first, with each call's own calls under it, above the frames", () => {
    render(<FramesView {...props()} />);
    const top = within(list()).getAllByRole("listitem");
    expect(top.map((item) => item.querySelector("p")!.textContent)).toEqual([
      "mainmain, waiting for its call to return",
      "add_two(5)add_two(5), the current call",
    ]);
    // add_two's row sits in a list inside main's item.
    expect(top[1].parentElement!.closest("li")).toBe(top[0]);
    const frames = screen.getByRole("list", { name: "calls, main first" });
    expect(list().compareDocumentPosition(frames) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("marks the call the machine is in with the amber bar and dims a returned one with its value", () => {
    const { rerender } = render(<FramesView {...props()} />);
    expect(row("add_two(5)").className).toContain("call-current");
    expect(row("main").className).not.toContain("call-current");
    rerender(<FramesView {...props({ frames: frames(false, 9, BACK_IN_MAIN), pc: 0x400014 })} />);
    expect(row("add_two(5)").textContent).toBe("add_two(5)add_two(5) returned 7");
    expect(row("add_two(5)").className).toContain("call-returned");
    expect(row("main").className).toContain("call-current");
  });

  // main, rec(0), then 7,940 more rec calls folded; three calls past the
  // list's end, the current one among them.
  const FOLDED = [
    3, 3, 1, 3, 0, 8,
    ...node(0, MAIN, 1, 1, 0, 1, 0, 0),
    ...node(1, ADD_TWO, 1, 1, 8, 0, 0, 0),
    ...node(2, ADD_TWO, 7940, 7940, 8, 1, 0, 0),
  ];

  it("shows a folded run's count, says it in words, and counts the calls left out", () => {
    // No row is the current call, and the note names it from the innermost
    // frame.
    render(<FramesView {...props({ frames: frames(true, 8, FOLDED) })} />);
    const fold = row("add_two × 7,940");
    expect(within(fold).getByText("7,940 calls of add_two").className).toBe("sr-only");
    expect(fold.textContent).toContain(", waiting for its call to return");
    expect(screen.getByText("3 more calls not shown, the current one, add_two, among them")).toBeTruthy();
  });

  it("counts the earlier calls the list dropped before the calls past its end", () => {
    // Two of the three calls with no row returned and were dropped to make
    // room; the other one is the current call.
    const dropped = [3, 3, 1, 3, 2, 8, ...FOLDED.slice(6)];
    render(<FramesView {...props({ frames: frames(true, 8, dropped) })} />);
    expect(screen.getByText("2 earlier calls not shown; 1 more call not shown, the current one, add_two, among them")).toBeTruthy();
  });

  it("names no current call in the note while calls run deeper than the frames record", () => {
    // The innermost frame row is then not the current call.
    const numbers = frames(true, 8, FOLDED);
    numbers[1] = 2;
    render(<FramesView {...props({ frames: numbers })} />);
    expect(screen.getByText("3 more calls not shown, the current one among them")).toBeTruthy();
  });

  it("says a return with the value the call left in w0, once, after the step", () => {
    const { rerender } = render(<FramesView {...props({ frames: frames(false, 7, BACK_IN_MAIN.slice()) })} />);
    rerender(<FramesView {...props({ frames: frames(true, 8, IN_ADD_TWO) })} />);
    expect(said()).toBe("add_two called");
    const registers = props().registers.slice();
    registers[0] = "0x0000000000000007";
    rerender(<FramesView {...props({ frames: frames(false, 9, BACK_IN_MAIN), registers })} />);
    expect(said()).toBe("add_two returned 7");
  });

  it("reads a return the way x0 was last written: as x0 after a 64-bit write, as w0 after a 32-bit one", () => {
    // add_two left the bits 0x80000000: a long 2^31, or an int whose sign
    // bit is set.
    const registers = props().registers.slice();
    registers[0] = "0x0000000080000000";
    const reads = [
      [8, "2147483648"],
      [4, "-2147483648"],
    ] as const;
    for (const [width, value] of reads) {
      const back = [2, 1, 0, 0, 0, width, ...node(0, MAIN, 1, 1, 0, 1, 0, 0), ...node(1, ADD_TWO, 1, 0, 4, 5, 0x8000_0000, width)];
      const { rerender, unmount } = render(<FramesView {...props()} />);
      rerender(<FramesView {...props({ frames: frames(false, 9, back), registers })} />);
      expect(said()).toBe(`add_two returned ${value}`);
      expect(row("add_two(5)").textContent).toBe(`add_two(5)add_two(5) returned ${value}`);
      unmount();
    }
  });

  it("scrolls on its own and keeps the call the machine is in at its nearest edge once the machine stops", () => {
    // Drawn mid-run, when nothing follows, so the list can be sized first: a
    // 40px box over 18px rows, main 10px down its content, add_two(5) 100px.
    const { rerender } = render(<FramesView {...props({ running: true })} />);
    const box = list();
    const scroll = { top: 0 };
    Object.defineProperty(box, "clientHeight", { configurable: true, value: 40 });
    Object.defineProperty(box, "scrollHeight", { configurable: true, value: 118 });
    Object.defineProperty(box, "scrollTop", {
      configurable: true,
      get: () => scroll.top,
      set: (v: number) => {
        scroll.top = v;
      },
    });
    for (const [call, top] of [["main", 10], ["add_two(5)", 100]] as const) {
      Object.defineProperty(row(call), "offsetTop", { configurable: true, value: top });
      Object.defineProperty(row(call), "offsetHeight", { configurable: true, value: 18 });
    }
    rerender(<FramesView {...props()} />);
    // add_two(5)'s bottom edge meets the box's: 100 + 18 - 40.
    expect(scroll.top).toBe(78);
    // Back in main, above the view: its top edge meets the box's.
    rerender(<FramesView {...props({ frames: frames(false, 9, BACK_IN_MAIN), pc: 0x400014 })} />);
    expect(scroll.top).toBe(10);
    // Already in view, nothing moves.
    rerender(<FramesView {...props({ frames: frames(false, 10, BACK_IN_MAIN), pc: 0x400018 })} />);
    expect(scroll.top).toBe(10);
    expect(box.getAttribute("tabindex")).toBe("0");
  });

  it("is a tab stop only while it scrolls, so a list that fits, or flows with the frames on a short tab, adds no empty stop", () => {
    const { rerender } = render(<FramesView {...props({ running: true })} />);
    const box = list();
    const size = { rows: 60, box: 60 };
    Object.defineProperty(box, "scrollHeight", { configurable: true, get: () => size.rows });
    Object.defineProperty(box, "clientHeight", { configurable: true, get: () => size.box });
    rerender(<FramesView {...props()} />);
    expect(box.hasAttribute("tabindex")).toBe(false);
    // More calls than its box shows: keys must reach it.
    size.rows = 200;
    rerender(<FramesView {...props({ frames: frames(false, 9, BACK_IN_MAIN), pc: 0x400014 })} />);
    expect(box.getAttribute("tabindex")).toBe("0");
    // A short tab: the list flows, its box as tall as its rows.
    size.box = 200;
    rerender(<FramesView {...props({ frames: frames(false, 10, BACK_IN_MAIN), pc: 0x400018 })} />);
    expect(box.hasAttribute("tabindex")).toBe(false);
  });

  it("hands its focus to the frames box when it stops scrolling under the keyboard, so the focus never falls to the page", () => {
    const { rerender } = render(<FramesView {...props({ running: true })} />);
    const box = list();
    const size = { rows: 200, box: 60 };
    Object.defineProperty(box, "scrollHeight", { configurable: true, get: () => size.rows });
    Object.defineProperty(box, "clientHeight", { configurable: true, get: () => size.box });
    rerender(<FramesView {...props()} />);
    box.focus();
    expect(document.activeElement).toBe(box);
    // A zoom or a rotation leaves the tab short: the list flows.
    size.box = 200;
    rerender(<FramesView {...props({ frames: frames(false, 9, BACK_IN_MAIN), pc: 0x400014 })} />);
    expect(box.hasAttribute("tabindex")).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("group", { name: "stack frames" }));
  });

  it("is not there without the calls switch, and a return is said without its value", () => {
    const { rerender } = render(<FramesView {...props({ calls: undefined, frames: frames(true, 8, IN_ADD_TWO) })} />);
    expect(screen.queryByRole("list", { name: "calls so far" })).toBeNull();
    const registers = props().registers.slice();
    registers[0] = "0x0000000000000007";
    rerender(<FramesView {...props({ calls: undefined, frames: frames(false, 9, BACK_IN_MAIN), registers })} />);
    expect(said()).toBe("add_two returned");
  });

  it("takes the frames' place where it is asked for alone, from main's own row on", () => {
    const onlyMain = [1, 1, 0, 0, 0, 4, ...node(0, MAIN, 1, 1, 0, 1, 0, 0)];
    const { rerender } = render(<FramesView {...props({ calls: "alone", frames: frames(false, 3, onlyMain) })} />);
    expect(row("main").className).toContain("call-current");
    expect(screen.queryByRole("list", { name: "calls, main first" })).toBeNull();
    // Over the frames the list waits for a second call: main's own frame says what its row would.
    rerender(<FramesView {...props({ calls: "above", frames: frames(false, 3, onlyMain) })} />);
    expect(screen.queryByRole("list", { name: "calls so far" })).toBeNull();
    expect(screen.getByRole("list", { name: "calls, main first" })).toBeTruthy();
    rerender(<FramesView {...props({ calls: "alone", programLoaded: false, frames: null })} />);
    expect(screen.getByText("The calls are listed here as the program makes them.")).toBeTruthy();
  });

  it("is not there on a machine whose frames carry no call tree", () => {
    render(<FramesView {...props({ frames: frames(true, 8, null) })} />);
    expect(screen.queryByRole("list", { name: "calls so far" })).toBeNull();
    expect(screen.getByRole("list", { name: "calls, main first" })).toBeTruthy();
  });
});
