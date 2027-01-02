"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { parseAddress } from "@/lib/emulator/parse-address";
import { formatByte, formatWord32 } from "@/lib/emulator/format-hex";
import { regionFor, type MemoryRegion } from "@/lib/emulator/memory-map";
import { useZoom } from "@/lib/hooks/use-zoom";
import { ZoomControl } from "@/components/ui/ZoomControl";
import { Select } from "@/components/ui/Select";
import { DataNames, type DataNamesProps } from "@/components/panels/DataNames";

interface MemoryPanelProps {
  getMemory: (addr: number, len: number) => Uint8Array;
  /** `(addr, len)` ranges that the most-recent step wrote. Bytes inside any
   *  range are marked so the student sees what changed since the previous
   *  frame; the next write replaces the range. */
  dirtyAddrs?: Array<[number, number]>;
  /** The emulator's address bands (hub `memoryRegions`). Drives the jump
   *  list and the trigger's region label; empty on a wasm build that
   *  predates the export, which falls back to FALLBACK_JUMP_TARGETS. */
  regions?: MemoryRegion[];
  /** Live stack pointer as the hub reports it ("0x…"), or null. The stack
   *  jump lands on the row holding it rather than a fixed address. */
  sp?: string | null;
  /** What the program calls its data, beside the bytes. */
  names?: Omit<DataNamesProps, "getMemory">;
}

function isDirty(byteAddr: number, ranges: Array<[number, number]>): boolean {
  for (const [start, len] of ranges) {
    if (byteAddr >= start && byteAddr < start + len) return true;
  }
  return false;
}

const DEFAULT_ROWS = 16;

/** Characters a 16-byte row needs at its tightest: the address, 16 bytes
 *  of two digits with a little air between them, and 16 ascii characters. */
const WIDE_ROW_CHARS = 70;

/** The monospace face's advance as a share of its size. */
const MONO_ADVANCE = 0.6;

/** Section bands the jump list offers, in the order it offers them. The
 *  heap, argv and host-stub bands stay out of the list on purpose: they are
 *  labelled when the window lands there, but they are not jump targets. */
const JUMP_SECTIONS = [".text", ".rodata", ".data", ".bss"];

/** Where "stack" lands with no live sp to follow: the bottom of the last
 *  page below the stack base. */
const STACK_LANDING = 0x7fffff00;

/** The list used when the wasm build exports no memory map. */
const FALLBACK_JUMP_TARGETS: Array<{ label: string; addr: string }> = [
  { label: ".text", addr: "0x00400000" },
  { label: ".rodata", addr: "0x00500000" },
  { label: ".data", addr: "0x00600000" },
  { label: ".bss", addr: "0x00700000" },
  { label: "stack", addr: "0x7fffff00" },
];

/**
 * The jump list, derived from the emulator's own map so the offers cannot
 * drift from the loader. "stack" follows the live sp (aligned down to the
 * 16-byte row) whenever sp is inside the stack band, which is also the
 * "a program is loaded" test, since a reset machine parks sp at the band's
 * exclusive end and a broken prologue leaves it at zero.
 */
function jumpTargets(
  regions: MemoryRegion[],
  sp: number | null,
): Array<{ label: string; addr: string }> {
  if (regions.length === 0) return FALLBACK_JUMP_TARGETS;
  const targets: Array<{ label: string; addr: string }> = [];
  for (const name of JUMP_SECTIONS) {
    const region = regions.find((r) => r.name === name);
    if (region) targets.push({ label: name, addr: formatWord32(region.start) });
  }
  const stack = regions.find((r) => r.name === "stack");
  if (stack) {
    const live = sp != null && sp >= stack.start && sp < stack.end;
    // Modulo, not a bitwise mask: the stack band sits at the top of the
    // 32-bit space and `& ~0xf` would sign-flip an address past 0x7fffffff.
    targets.push({
      label: "stack",
      addr: formatWord32(live ? sp - (sp % 16) : STACK_LANDING),
    });
  }
  return targets;
}

export function MemoryPanel({
  getMemory,
  dirtyAddrs = [],
  regions = [],
  sp = null,
  names,
}: MemoryPanelProps) {
  const [baseAddr, setBaseAddr] = useState("0x00400000");
  // The last address that parsed. A mistyped character keeps the window
  // here instead of silently truncating to a low address whose zeros read
  // as "my .data is empty".
  const [lastGoodAddr, setLastGoodAddr] = useState(0x00400000);
  const [rows, setRows] = useState(DEFAULT_ROWS);
  const [bytesPerRow, setBytesPerRow] = useState(16);
  const rootRef = useRef<HTMLDivElement>(null);
  // A tall pane shows more memory instead of a blank band under the dump; a
  // short one keeps the 16 rows and scrolls. Watching the panel too catches a
  // zoom, which changes the row height without resizing the pane.
  // A pane too narrow for a 16-byte row gets 8 per row. The pane decides,
  // not the screen: a phone on its side or a 1024px laptop gives the panel
  // well under half the screen, and the ascii column ran off its edge.
  useEffect(() => {
    const root = rootRef.current;
    const pane = root?.closest(".tab-body")?.parentElement;
    if (!root || !pane || typeof ResizeObserver === "undefined") return;
    const fit = () => {
      const style = getComputedStyle(root);
      const px = (value: string, fallback = 0) => parseFloat(value) || fallback;
      const ch = px(style.fontSize, 12) * MONO_ADVANCE;
      setBytesPerRow(root.clientWidth >= WIDE_ROW_CHARS * ch ? 16 : 8);
      const rowHeight = root.querySelector("tbody tr")?.getBoundingClientRect().height ?? 0;
      if (rowHeight <= 0) return;
      const spare = pane.clientHeight - root.offsetHeight;
      setRows((n) => Math.max(DEFAULT_ROWS, n + Math.floor(spare / rowHeight)));
    };
    // Fitted in a task of its own. React answers a set state with all the work
    // it has waiting, which on a page still starting is setting up the panes
    // again, and done inside the observer's call the browser reports that as a
    // ResizeObserver loop.
    let fitting: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      clearTimeout(fitting);
      fitting = setTimeout(fit);
    });
    observer.observe(pane);
    observer.observe(root);
    return () => {
      observer.disconnect();
      clearTimeout(fitting);
    };
  }, []);
  const zoom = useZoom("memory", rootRef);

  const parsed = parseAddress(baseAddr);
  const addr = parsed ?? lastGoodAddr;
  const totalBytes = rows * bytesPerRow;
  const data = getMemory(addr, totalBytes);

  const spValue = sp == null ? null : parseAddress(sp);
  const targets = useMemo(() => jumpTargets(regions, spValue), [regions, spValue]);
  // What the trigger reads: the band the window is actually in, updated live
  // as the student types. A bad address holds the last good window, so the
  // label keeps naming that window's region: it describes what is on
  // screen, and the alert below already reports the rejection. Without the
  // map there is nothing to name, so the trigger keeps its "jump..." text.
  const region = regions.length > 0 ? regionFor(addr, regions) : null;
  const triggerLabel =
    regions.length === 0 ? undefined : region ? `in ${region.name}` : "unmapped";

  const handleAddrChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setBaseAddr(e.target.value);
      const p = parseAddress(e.target.value);
      if (p != null) setLastGoodAddr(p);
    },
    []
  );

  return (
    <div className="tab-body">
      <div className="tab-two">
        <div
          ref={rootRef}
          className="tab-zoom"
          style={zoom.style}
        >
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <label htmlFor="memory-base-addr" className="text-code text-soft">
              Address
            </label>
            <input
              id="memory-base-addr"
              type="text"
              value={baseAddr}
              onChange={handleAddrChange}
              spellCheck={false}
              autoCorrect="off"
              autoCapitalize="off"
              aria-label="memory base address"
              className="field field-code field-low w-32 text-button"
            />
            <Select
              size="xs"
              placeholder="jump..."
              triggerLabel={triggerLabel}
              ariaLabel="jump to section"
              groups={[
                { options: targets.map((j) => ({ value: j.addr, label: j.label })) },
              ]}
              onSelect={(addrValue) => {
                setBaseAddr(addrValue);
                const p = parseAddress(addrValue);
                if (p != null) setLastGoodAddr(p);
              }}
            />
            <ZoomControl
              scale={zoom.scale}
              onZoomIn={zoom.zoomIn}
              onZoomOut={zoom.zoomOut}
              onReset={zoom.reset}
              className="ml-auto"
            />
          </div>
          {parsed == null && (
            <p role="alert" className="mb-1.5 text-label text-pencil">
              address must be hex (0x...) or decimal. showing{" "}
              {formatWord32(lastGoodAddr)}
            </p>
          )}

          <table className="w-full max-w-[48em] font-mono">
            <thead>
              <tr className="text-soft">
                <th className="pr-2 text-left font-normal">addr</th>
                {Array.from({ length: bytesPerRow }, (_, i) => (
                  // A byte column takes its text's width and the table
                  // spreads the columns; a fixed width cut the ascii column
                  // off a 320px screen.
                  <th key={i} className={`text-center font-normal ${i === 7 ? "pr-2.5" : ""}`}>
                    {i.toString(16).toUpperCase()}
                  </th>
                ))}
                <th className="pl-2 text-left font-normal">ascii</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, row) => {
                const rowAddr = addr + row * bytesPerRow;
                const rowBytes = data.slice(
                  row * bytesPerRow,
                  (row + 1) * bytesPerRow
                );
                return (
                  <tr key={row} className="hover:bg-hover">
                    <td className="pr-2 text-print">{formatWord32(rowAddr)}</td>
                    {Array.from(rowBytes).map((byte, i) => (
                      <td key={i} className={`text-center ${i === 7 ? "pr-2.5" : ""}`}>
                        <span
                          className={
                            isDirty(rowAddr + i, dirtyAddrs)
                              ? "rounded-sm bg-hi text-hi-ink"
                              : byte !== 0
                                ? "text-ink"
                                : "text-soft"
                          }
                        >
                          {formatByte(byte)}
                        </span>
                      </td>
                    ))}
                    {/* bytes still on their way from the emulator show as ".." */}
                    {Array.from({ length: bytesPerRow - rowBytes.length }, (_, i) => (
                      <td key={`pad-${i}`} className="text-center text-soft">
                        ..
                      </td>
                    ))}
                    <td className="whitespace-pre pl-2 text-pen">
                      {asciiString(rowBytes)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {names && <DataNames {...names} getMemory={getMemory} />}
      </div>
    </div>
  );
}

function asciiString(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "."))
    .join("");
}
