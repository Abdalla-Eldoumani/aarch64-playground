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
      {/* The lanes scroll inside the row: 16 of them are wider than a phone,
          and nothing in the panel may widen the page. */}
      <div className="reg-value flex gap-x-[1ch] overflow-x-auto">
        {[...lanes].reverse().map((lane) => {
          const text = laneText(lane.hex, arrangement, decMode);
          const isNew = previous?.[lane.index].hex !== lane.hex;
          return (
            <span
              key={lane.index}
              title={`lane ${lane.index}`}
              // The row is on the marker; of its lanes, the ones that moved are heavier.
              className={`flex shrink-0 flex-col items-end ${previous && isNew ? "font-semibold underline underline-offset-2" : ""}`}
            >
              <span>{text.primary}</span>
              {text.secondary && <span className="text-soft">{text.secondary}</span>}
            </span>
          );
        })}
      </div>
    </div>
  );
}
