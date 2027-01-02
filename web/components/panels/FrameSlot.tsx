import type { LiHTMLAttributes } from "react";

interface FrameSlotProps extends LiHTMLAttributes<HTMLLIElement> {
  /** "fp + 16". */
  offset: string;
  /** "a_s", "saved lr", "padding". */
  label: string;
  /** "7", "line 40", or "" where the program's text does not say what it holds. */
  value: string;
  /** "int, 4 bytes", "x30". */
  sort: string;
  /** The registers that point into it: "sp, fp", or "". */
  marker: string;
  isOverwritten: boolean;
  /** The last step wrote it. */
  isNew: boolean;
}

/** One slot of a frame: its name, where it is, what it holds, and who points at it. */
export function FrameSlot({ offset, label, value, sort, marker, isOverwritten, isNew, ...li }: FrameSlotProps) {
  const ink = isOverwritten && !isNew ? "text-pencil" : "";
  return (
    <li {...li} className={`slot ${isNew ? "slot-new" : ""}`}>
      <small>
        <span>{offset}</span>
        <span className="sr-only">,</span>
      </small>
      {/* Read and searched as "a_s = 7"; the small words stand between the two. */}
      <span className="contents">
        <b>{label}</b>
        {value && <span className="sr-only"> = </span>}
        <span className={`slot-value ${ink}`}>{value}</span>
      </span>
      {/* In a row too narrow for all of it, this goes. */}
      {sort && (
        <small className={`slot-sort ${ink}`}>
          <span>, {sort}</span>
        </small>
      )}
      {marker && (
        <small className="slot-marker">
          <svg aria-hidden="true" viewBox="0 0 8 8" className="h-2 w-2" fill="currentColor">
            <path d="M0 4 7 0v8Z" />
          </svg>
          {marker}
          <span className="sr-only"> {marker.includes(",") ? "point" : "points"} here</span>
        </small>
      )}
      {isNew && <span className="sr-only">just written</span>}
    </li>
  );
}
