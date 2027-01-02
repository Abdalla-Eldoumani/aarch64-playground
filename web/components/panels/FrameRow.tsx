import type { LiHTMLAttributes } from "react";

/**
 * One row of a frame in the calling-convention guide's diagrams: the offset on
 * the left, the box (a title over a detail), and the registers pointing into it
 * on the right. The playground draws a frame with FrameSlot.
 */
export function FrameRow({
  offset,
  box,
  title,
  detail,
  marker = "",
  wrote = false,
  ...li
}: {
  /** "fp + 16"; left out, the row has no offset column (a diagram whose
   *  boxes are whole frames). */
  offset?: string;
  /** The box's edge, fill and title ink, from frame-styles. */
  box: string;
  title: string;
  detail?: string;
  /** "sp", "fp" or "sp, fp"; a line break starts a second line. */
  marker?: string;
  /** The last step wrote into it: the amber bar. */
  wrote?: boolean;
} & LiHTMLAttributes<HTMLLIElement>) {
  return (
    <li
      {...li}
      className={`mt-[3px] grid ${
        offset === undefined ? "grid-cols-[minmax(0,1fr)_4.5rem]" : "grid-cols-[4.5rem_minmax(0,1fr)_4.5rem]"
      } items-center gap-2`}
    >
      {offset !== undefined && (
        <span className="text-right font-mono text-[12px] text-[var(--text-tertiary)]">{offset}</span>
      )}
      <div
        className={`px-2 py-[3px] font-sans text-[13px] leading-snug ${box}`}
        style={wrote ? { boxShadow: "inset 3px 0 0 0 var(--amber)" } : undefined}
      >
        <div className="break-words font-medium">{title}</div>
        <div className="break-words text-[12px] text-[var(--text-secondary)]">
          {detail}
          {wrote && <span className="sr-only">, just written</span>}
        </div>
      </div>
      <span className="whitespace-pre font-mono text-[12px] text-[var(--text-secondary)]">
        {marker && (
          <>
            <span aria-hidden="true">← </span>
            {marker}
            <span className="sr-only"> points here</span>
          </>
        )}
      </span>
    </li>
  );
}
