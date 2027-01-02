import type { CSSProperties } from "react";
import { laneText, type LaneArrangement } from "@/lib/emulator/register-format";
import { LANE_BYTES, sliceLanes } from "@/lib/emulator/vector-lanes";

/**
 * One 128-bit vector register row. Lanes run most significant first to read
 * like the register's own hex, and the label says `v0 (q0)` so a student who
 * wrote `ldr q0` can find it. The hidden note says hex or decimal, since 0xff
 * and -1 are the same byte.
 */
export interface VRegisterRowProps {
  /** Register index 0-31 (v0-v31, the same bits as q0-q31). */
  index: number;
  /** The register's 128 bits as "0x" + 32 hex digits. */
  bitsHex: string;
  /** The same register one snapshot ago; lanes that differ are marked. */
  prevBitsHex?: string;
  arrangement: LaneArrangement;
  /** Show each lane's decimal reading instead of its hex. */
  decMode?: boolean;
  changed?: boolean;
}

function readingNote(count: number, bits: number, float: boolean, decMode: boolean): string {
  if (!decMode) return `${count} lanes of ${bits} bits, in hex`;
  if (float) return `${count} lanes of ${bits}-bit floats`;
  return `${count} lanes of ${bits} bits, signed, with the unsigned value under a negative lane`;
}

export function VRegisterRow({ index, bitsHex, prevBitsHex, arrangement, decMode = false, changed = false }: VRegisterRowProps) {
  const lanes = sliceLanes(bitsHex, arrangement.width);
  const previous =
    prevBitsHex != null && prevBitsHex !== bitsHex
      ? sliceLanes(prevBitsHex, arrangement.width)
      : null;
  const laneBits = LANE_BYTES[arrangement.width] * 8;
  const shown = [...lanes].reverse().map((lane) => ({ ...lane, ...laneText(lane.hex, arrangement, decMode) }));
  const widest = Math.max(...shown.map(({ primary, secondary }) => Math.max(primary.length, secondary?.length ?? 0)));
  const perLine = lanes.length / 2;

  // `relative` holds the screen-reader-only span inside this row: without a
  // positioned ancestor it leaves the panel's scroll box, and thirty-two of
  // them gave the page a scrollbar onto nothing.
  return (
    <div data-reg={32 + index} title={`v${index}: ${bitsHex}`} className={`reg relative ${changed ? "reg-now" : ""}`}>
      <b className="whitespace-nowrap">
        v{index} (q{index})
      </b>
      <span className="sr-only">
        {readingNote(lanes.length, laneBits, arrangement.float, decMode)}
      </span>
      {/* Half of them in a line, each as wide as the widest, so that they stand
          under each other; fewer in a column too narrow for that, and none cut. */}
      <div
        className="reg-lanes reg-value"
        style={{ "--lane": `${widest}ch`, "--per-line": perLine, "--between": widest * perLine > 30 ? "0.5ch" : "1ch" } as CSSProperties}
      >
        {shown.map(({ index: lane, hex, primary, secondary }) => (
          <span
            key={lane}
            title={`lane ${lane}`}
            // The row is on the marker; of its lanes, the ones that moved are underlined.
            className={`flex flex-col items-end ${previous && previous[lane].hex !== hex ? "font-semibold underline underline-offset-2" : ""}`}
          >
            <span>{primary}</span>
            {secondary && <span className="text-soft">{secondary}</span>}
          </span>
        ))}
      </div>
    </div>
  );
}
