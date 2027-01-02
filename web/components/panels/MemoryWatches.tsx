"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { parseAddress } from "@/lib/emulator/parse-address";
import { formatByte, formatWord32 } from "@/lib/emulator/format-hex";
import { safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";

const STORE_KEY = "aarch64-playground:memory-watches";

export interface MemoryWatch {
  label: string;
  addr: number;
  length: number;
}

function load(): MemoryWatch[] {
  const raw = safeGetItem(STORE_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.every(
        (w) =>
          typeof w === "object" &&
          typeof w.label === "string" &&
          typeof w.addr === "number" &&
          typeof w.length === "number",
      )
    ) {
      return parsed as MemoryWatch[];
    }
  } catch {
    // malformed stored watches; fall through to the empty list.
  }
  return [];
}

function persist(entries: MemoryWatch[]): void {
  safeSetItem(STORE_KEY, JSON.stringify(entries));
}

function hexRow(bytes: Uint8Array): string {
  return Array.from(bytes).map(formatByte).join(" ");
}

function asciiRow(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : "."))
    .join("");
}

export interface MemoryWatchesProps {
  getMemory: (addr: number, len: number) => Uint8Array;
}

/**
 * User-defined memory-range watches. Each entry renders a short hex +
 * ASCII strip; the list persists in localStorage.
 */
export function MemoryWatches({ getMemory }: MemoryWatchesProps) {
  const [watches, setWatches] = useState<MemoryWatch[]>(load);
  const [label, setLabel] = useState("");
  const [addr, setAddr] = useState("0x00400000");
  const [length, setLength] = useState(32);
  const [addError, setAddError] = useState<string | null>(null);
  const id = useId();

  useEffect(() => persist(watches), [watches]);

  const add = useCallback(() => {
    // Strict address parse: `0x...` is hex, bare digits are decimal, anything
    // else is rejected so a typo never silently reads the wrong bytes.
    const parsed = parseAddress(addr);
    if (parsed == null) {
      setAddError("address must be hex (0x...) or decimal");
      return;
    }
    if (length <= 0 || length > 512) {
      setAddError("byte count must be 1-512");
      return;
    }
    setAddError(null);
    const entry: MemoryWatch = {
      // A fallback name, not the padded address readout beside it: the short
      // form echoes what the student typed, and padding it would print the
      // same string twice on one row.
      label: label.trim() || `0x${parsed.toString(16)}`,
      addr: parsed,
      length,
    };
    setWatches((w) => [...w, entry]);
    setLabel("");
  }, [label, addr, length]);

  const remove = useCallback((idx: number) => {
    setWatches((w) => w.filter((_, i) => i !== idx));
  }, []);

  return (
    <div className="tab-body">
      <h2 className="sr-only">Memory watches</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
        className="mb-1.5 flex flex-wrap items-center gap-1.5 text-soft"
      >
        <label htmlFor={`${id}-label`}>Label</label>
        <input
          id={`${id}-label`}
          type="text"
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="my array"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          className="field field-code field-low w-32 text-button"
          aria-label="watch label"
        />
        <label htmlFor={`${id}-addr`}>Address</label>
        <input
          id={`${id}-addr`}
          type="text"
          value={addr}
          onChange={(e) => setAddr(e.target.value)}
          placeholder="0x00400000"
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          className="field field-code field-low w-32 text-button"
          aria-label="watch address"
        />
        <label htmlFor={`${id}-length`}>Byte length</label>
        <input
          id={`${id}-length`}
          type="number"
          min={1}
          max={512}
          value={length}
          onChange={(e) => setLength(parseInt(e.target.value, 10) || 1)}
          aria-label="watch byte length"
          className="field field-code field-low w-[4.5rem] text-button"
        />
        <button type="submit" className="btn btn-paper">
          Add
        </button>
        {addError && (
          <span role="alert" className="w-full text-label text-pencil">
            {addError}
          </span>
        )}
      </form>
      {watches.length === 0 && (
        <p className="text-soft">Pin an address and its bytes stay here across runs.</p>
      )}
      <ul className="space-y-2">
        {watches.map((w, i) => {
          const bytes = getMemory(w.addr, w.length);
          return (
            <li key={`${w.label}-${i}`} className="font-mono text-label leading-[21px]">
              <div className="flex max-w-[48em] items-baseline gap-3">
                <span className="min-w-0 truncate font-semibold">{w.label}</span>
                <span className="text-print">
                  {formatWord32(w.addr)} +{w.length}
                </span>
                <button
                  type="button"
                  onClick={() => remove(i)}
                  className="touch-target ml-auto font-controls text-soft hover:text-ink"
                  aria-label={`remove memory watch ${w.label}`}
                >
                  remove
                </button>
              </div>
              <div className="break-words">{hexRow(bytes)}</div>
              <div className="break-all text-pen">{asciiRow(bytes)}</div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
