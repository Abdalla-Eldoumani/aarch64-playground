"use client";

import { useEffect, useRef } from "react";
import { formatWord32 } from "@/lib/emulator/format-hex";
import type { DecodedInstruction } from "@/lib/emulator/use-emulator";

interface InstructionViewProps {
  instructions: DecodedInstruction[];
  pc: number;
  /** The listing stands still during a run, and follows the pc again after it. */
  running?: boolean;
  /**
   * Row to mark and follow instead of the pc. Set to the call site while the
   * pc is inside a hosted libc call: the pc is then a trampoline word or a
   * synthetic stub, so the listing has nothing to mark and the window would
   * park at the top for all three steps. The `bl` row stays marked instead.
   */
  anchorPc?: number | null;
}

/**
 * Rows rendered at once. A 1 MiB .text window allows 262,144 instructions; past
 * this count the view becomes a fixed block that follows the pc, so rows shift
 * only when execution crosses a boundary.
 */
export const INSTRUCTION_WINDOW = 512;

export function InstructionView({
  instructions,
  pc,
  running = false,
  anchorPc = null,
}: InstructionViewProps) {
  // One address drives both the marker and the window.
  const marker = anchorPc ?? pc;
  const boxRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLTableRowElement>(null);

  // Keep the current row in the pane after a step or a stop, the way the
  // editor follows its line: the nearest scroll, at once, and nothing during
  // a run. The box's own scrollTop moves, never the page's.
  useEffect(() => {
    const box = boxRef.current;
    const row = currentRef.current;
    if (running || !box || !row) return;
    const view = box.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (r.top < view.top) box.scrollTop -= view.top - r.top;
    else if (r.bottom > view.bottom) {
      // By whole rows, so that the one under the tabs is not cut.
      const first = row.closest("table")?.offsetTop ?? 0;
      const rows = Math.ceil((box.scrollTop + r.bottom - view.bottom - first) / r.height);
      box.scrollTop = first + rows * r.height;
    }
  }, [marker, running, instructions]);

  if (instructions.length === 0) {
    return (
      <div className="tab-body text-soft">Nothing is built yet.</div>
    );
  }

  const windowed = instructions.length > INSTRUCTION_WINDOW;
  let start = 0;
  if (windowed) {
    const pcIndex = instructions.findIndex((instr) => instr.address === marker);
    // A pc outside the listing (a library address, or nothing run yet)
    // parks the window at the top rather than jumping somewhere arbitrary.
    const block = pcIndex < 0 ? 0 : Math.floor(pcIndex / INSTRUCTION_WINDOW);
    start = block * INSTRUCTION_WINDOW;
  }
  const visible = windowed
    ? instructions.slice(start, start + INSTRUCTION_WINDOW)
    : instructions;

  return (
    // The room over the first row stays, and the rows scroll under it.
    <div className="h-full pt-2">
      {/* The pane's scroll box, so the follow above can move it, and a named stop
          whose focus outline sits inside it: an outer ring is clipped by the pane. */}
      <div
        ref={boxRef}
        role="group"
        // Not by the heading: Firefox crashes when a script reads `ariaLabelledByElements` here.
        aria-label="Disassembly"
        tabIndex={0}
        className="tab-body h-full overflow-auto pb-8 pt-0 focus-visible:-outline-offset-2"
      >
        <h2 className="sr-only">Disassembly</h2>
        {windowed && (
          <p role="status" className="mb-1 text-label text-soft">
            showing {(start + 1).toLocaleString()}-
            {(start + visible.length).toLocaleString()} of{" "}
            {instructions.length.toLocaleString()} instructions; the window
            follows the program counter
          </p>
        )}
        <table className="w-full whitespace-pre font-mono text-label leading-[21px] [&_td]:py-0">
          <thead className="sr-only">
            <tr>
              <th>address</th>
              <th>encoding</th>
              <th>instruction</th>
              <th>line</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((instr) => {
              const isCurrent = instr.address === marker;
              const quiet = isCurrent ? "" : "text-soft";
              return (
                <tr
                  key={instr.address}
                  ref={isCurrent ? currentRef : undefined}
                  aria-current={isCurrent ? "true" : undefined}
                  className={isCurrent ? "bg-hi text-hi-ink" : "hover:bg-hover"}
                >
                  <td className={`pl-1.5 pr-[22px] ${isCurrent ? "" : "text-print"}`}>{formatWord32(instr.address)}</td>
                  <td className={`pr-[22px] ${quiet}`}>{instr.hex}</td>
                  <td className="pr-[22px]">{instr.text}</td>
                  <td className={`pr-[22px] font-controls ${quiet}`}>{instr.line !== undefined && `line ${instr.line}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
