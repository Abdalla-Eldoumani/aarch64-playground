"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  evaluateWatch,
  labelElementSize,
  watchLabelName,
  type ElementSize,
  type EvalContext,
} from "@/lib/emulator/watch-expr";
import type { StackSlot } from "@/lib/emulator/frame-labels";
import { safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";

const STORE_KEY = "aarch64-playground:watches";

function loadInitial(): string[] {
  const raw = safeGetItem(STORE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.every((s) => typeof s === "string")) {
      return parsed as string[];
    }
  } catch {
    // malformed stored expressions; fall through to the empty list.
  }
  return [];
}

function persist(entries: string[]): void {
  safeSetItem(STORE_KEY, JSON.stringify(entries));
}

export interface WatchPanelProps {
  registers: string[];
  sp: string;
  pc: number;
  frameSlots: StackSlot[];
  getMemory: (addr: number, len: number) => Uint8Array;
  /** Mapped verdict for a range: true/false once known, null while the
   *  async fetch is in flight. Defaults to "always mapped" so a mount
   *  without the surface still reads bytes. */
  getMemoryMapped?: (addr: number, len: number) => boolean | null;
  /** The editor's program text, read for a data label's element size. */
  source?: string;
  /** Data label lookup in the loaded program. Left out, `arr[i]` reads only
   *  frame slots. */
  resolveLabel?: (name: string) => Promise<number | null>;
  /** Changes identity on every assemble or reset, so labels look up again. */
  program?: unknown;
}

interface LabelInfo {
  address: number | null;
  size: ElementSize;
}

export function WatchPanel({
  registers,
  sp,
  frameSlots,
  getMemory,
  getMemoryMapped = () => true,
  source = "",
  resolveLabel,
  program,
}: WatchPanelProps) {
  const [watches, setWatches] = useState<string[]>(loadInitial);
  const [input, setInput] = useState("");
  const inputId = useId();
  const [labels, setLabels] = useState<{
    program: unknown;
    names: string;
    info: Map<string, LabelInfo>;
  } | null>(null);
  // The size is read from the text as it stood when the lookup ran, which
  // follows each assemble: an edit made since then must not resize the
  // loaded program's array.
  const sourceRef = useRef(source);

  useEffect(() => {
    persist(watches);
  }, [watches]);

  useEffect(() => {
    sourceRef.current = source;
  }, [source]);

  const labelNames = useMemo(
    () => [...new Set(watches.map(watchLabelName).filter((n) => n !== null))].join(" "),
    [watches],
  );

  useEffect(() => {
    if (!resolveLabel || labelNames === "") return;
    let live = true;
    const text = sourceRef.current;
    void Promise.all(
      labelNames.split(" ").map(async (name): Promise<[string, LabelInfo]> => {
        const address = await resolveLabel(name).catch(() => null);
        return [name, { address, size: labelElementSize(text, name) }];
      }),
    ).then((entries) => {
      if (live) setLabels({ program, names: labelNames, info: new Map(entries) });
    });
    return () => {
      live = false;
    };
  }, [resolveLabel, labelNames, program]);

  const current =
    labels !== null && labels.program === program && labels.names === labelNames ? labels : null;

  const ctx = useMemo<EvalContext>(
    () => ({
      readRegister: (name) => {
        const lower = name.toLowerCase();
        const num = (hex: string) => BigInt("0x" + hex.replace(/^0x/, ""));
        if (lower === "sp") return num(sp);
        if (lower === "fp") return num(registers[29] ?? "0x0");
        if (lower === "lr") return num(registers[30] ?? "0x0");
        const match = /^([xw])(\d+)$/.exec(lower);
        if (match) {
          const idx = parseInt(match[2], 10);
          const raw = registers[idx];
          if (!raw) return null;
          const full = num(raw);
          return match[1] === "w" ? full & 0xFFFFFFFFn : full;
        }
        return null;
      },
      readMemory: (addr, size) => {
        if (addr < 0n || addr > 0xFFFFFFFFFFFFFFFFn) return "unmapped";
        const addrNum = Number(addr & 0xFFFFFFFFn);
        // The mapped verdict must gate the bytes: get_memory_range
        // deliberately zero-fills unmapped reads for the hex dump, so without
        // it a null dereference renders as 0x0.
        const mapped = getMemoryMapped(addrNum, size);
        if (mapped === null) return "pending";
        if (!mapped) return "unmapped";
        const bytes = getMemory(addrNum, size);
        if (bytes.length === 0) return "pending";
        let v = 0n;
        for (let i = bytes.length - 1; i >= 0; i--) {
          v = (v << 8n) | BigInt(bytes[i]);
        }
        return v;
      },
      resolveSlotOffset: (name) => {
        const slot = frameSlots.find((s) => s.name === name);
        return slot ? BigInt(slot.offset) : null;
      },
      resolveLabelAddress: (name) => {
        if (!resolveLabel) return null;
        if (!current) return "pending";
        const addr = current.info.get(name)?.address;
        return addr != null ? BigInt(addr) : null;
      },
      labelElementSize: (name) =>
        current?.info.get(name)?.size ?? { error: `no ${name}: line in the source` },
    }),
    [registers, sp, frameSlots, getMemory, getMemoryMapped, resolveLabel, current],
  );

  const submit = useCallback(() => {
    const expr = input.trim();
    if (!expr) return;
    if (!watches.includes(expr)) {
      setWatches((w) => [...w, expr]);
    }
    setInput("");
  }, [input, watches]);

  const remove = useCallback((expr: string) => {
    setWatches((w) => w.filter((e) => e !== expr));
  }, []);

  return (
    <div className="tab-body">
      <h2 className="sr-only">Watches</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="mb-1.5 flex items-center gap-1.5"
      >
        <label htmlFor={inputId} className="text-soft">
          Watch
        </label>
        <input
          id={inputId}
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="x0, [fp, sum_s] or arr[2]"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          className="field field-code field-low min-w-0 max-w-[420px] flex-1 text-button"
          aria-label="watch expression"
        />
        <button type="submit" className="btn btn-paper">
          Add
        </button>
        <span className="ml-auto text-soft">
          <span>{watches.length}</span> watched
        </span>
      </form>
      {watches.length === 0 && (
        <p className="max-w-[70ch] text-soft">
          Type a register, a place in the stack or an array element and press Add, and its value
          stays here while you step. <code className="text-ink">arr[2]</code> needs a label followed
          by <code className="text-ink">.byte</code>, <code className="text-ink">.hword</code>,{" "}
          <code className="text-ink">.word</code> or <code className="text-ink">.dword</code>.
        </p>
      )}
      <ul className="max-w-[520px]">
          {watches.map((expr) => {
            const result = evaluateWatch(expr, ctx);
            return (
              <li key={expr} className="flex items-baseline gap-3 font-mono">
                <span className="min-w-0 truncate">{expr}</span>
                <span
                  className={`ml-auto min-w-0 break-words text-right ${
                    "error" in result ? "font-controls text-label text-pencil" : "text-pen"
                  }`}
                  title={"error" in result ? result.error : undefined}
                >
                  {"error" in result
                    ? result.error
                    : "pending" in result
                      ? "..."
                      : result.display}
                </span>
                <button
                  type="button"
                  onClick={() => remove(expr)}
                  className="touch-target font-controls text-label text-soft hover:text-ink"
                  aria-label={`remove watch ${expr}`}
                >
                  remove
                </button>
              </li>
            );
          })}
        </ul>
    </div>
  );
}
