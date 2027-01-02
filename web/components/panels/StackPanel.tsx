"use client";

import { useRef } from "react";
import { useZoom } from "@/lib/hooks/use-zoom";
import { useStoredSetting } from "@/lib/hooks/use-stored-setting";
import { Segmented } from "@/components/ui/Segmented";
import { ZoomControl } from "@/components/ui/ZoomControl";
import { labelForOffset, type StackSlot } from "@/lib/emulator/frame-labels";
import { formatWord32, formatWord64 } from "@/lib/emulator/format-hex";

interface StackPanelProps {
  sp: string;
  getMemory: (addr: number, len: number) => Uint8Array;
  fp?: number;
  frameSlots?: StackSlot[];
}

// The band's exclusive end, where a reset machine parks sp.
const STACK_BASE = 0x80000000;
/** The window is 128 bytes at sp: 16 slots of 8 bytes, or 32 of 4. */
const BYTES_TO_SHOW = 128;
const WIDTH_KEY = "aarch64-playground:stack-width";

/** Bytes per row. Course locals are mostly w-sized: read 8 bytes at a time,
 *  two int locals print as one number, the second in the top half. */
type SlotWidth = 8 | 4;

/** The stack's bytes from sp up, a word a row: its address, where it is from fp or sp, and what it holds. */
export function StackPanel({ sp, getMemory, fp, frameSlots = [] }: StackPanelProps) {
  // A genuinely-zero SP (broken prologue, x29 never set) is real state, not
  // a parse failure: `|| STACK_BASE` would hide the one anomaly this panel
  // exists to show.
  const parsedSp = parseInt(sp, 16);
  const spVal = Number.isNaN(parsedSp) ? STACK_BASE : parsedSp;
  const data = getMemory(spVal, BYTES_TO_SHOW);
  const panelRef = useRef<HTMLDivElement>(null);
  const zoom = useZoom("stack", panelRef);

  const [width, saveWidth] = useStoredSetting<SlotWidth>(WIDTH_KEY, (raw) => (raw === "4" ? 4 : 8));
  const rows = BYTES_TO_SHOW / width;

  const fpVal = fp ?? 0;
  const fpInView = fpVal > 0 && fpVal >= spVal && fpVal < spVal + BYTES_TO_SHOW;

  return (
    <div ref={panelRef} className="px-3.5 pb-3.5 pt-1 min-[1181px]:px-[18px]" style={zoom.style}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-1">
        <Segmented
          label="slot size"
          options={[
            { value: "8", label: "64-bit" },
            { value: "4", label: "32-bit" },
          ]}
          value={width === 8 ? "8" : "4"}
          onChange={saveWidth}
        />
        <ZoomControl scale={zoom.scale} onZoomIn={zoom.zoomIn} onZoomOut={zoom.zoomOut} onReset={zoom.reset} />
      </div>

      <table className="stack-bytes">
        <thead className="sr-only">
          <tr>
            <th>address</th>
            <th>place</th>
            <th>value ({width * 8}-bit)</th>
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, row) => {
            const offset = row * width;
            const addr = spVal + offset;
            const slice = data.slice(offset, offset + width);

            // little-endian
            let val = BigInt(0);
            for (let i = width - 1; i >= 0; i--) {
              val = (val << BigInt(8)) | BigInt(slice[i] ?? 0);
            }
            const fpOffset = fpInView && addr >= fpVal ? addr - fpVal : null;
            // The offset stays beside the name: a wrong offset among the
            // locals is the bug this column helps find.
            const name = fpOffset === null ? null : labelForOffset(frameSlots, fpOffset);
            const registers = [row === 0 && "sp", fpOffset === 0 && "fp"].filter(Boolean).join(", ");
            const place = registers || (fpOffset === null ? `sp + ${offset}` : `fp + ${fpOffset}`);

            return (
              <tr key={row}>
                {/* The addresses stay 32-bit wide beside a sp of 64: every stack
                    address this emulator hands out fits, and the row has to. */}
                <td>{formatWord32(addr)}</td>
                <td className={registers ? "text-ink" : ""} title={name ? `${place} ${name}` : undefined}>
                  {place}
                  {name && <b> {name}</b>}
                </td>
                <td className={val === BigInt(0) ? "text-soft" : ""}>{width === 8 ? formatWord64(val) : formatWord32(Number(val))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-1.5 flex flex-wrap gap-x-3 font-listing text-number text-soft">
        <span>sp = {formatWord64(spVal)}</span>
        {fpVal > 0 && <span>fp = {formatWord64(fpVal)}</span>}
      </p>
    </div>
  );
}
