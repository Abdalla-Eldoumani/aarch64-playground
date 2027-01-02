"use client";

import type { CallRow, DrawnCalls } from "@/lib/emulator/call-tree";

const STATES: Record<CallRow["state"], { look: string; said: string }> = {
  current: { look: "call-current", said: ", the current call" },
  running: { look: "", said: ", waiting for its call to return" },
  returned: { look: "call-returned", said: "" },
};

function Rows({ rows }: { rows: CallRow[] }) {
  return rows.map((row, i) => (
    <li key={i}>
      <p data-current={row.state === "current" || undefined} className={`call ${STATES[row.state].look}`}>
        <span aria-hidden="true">{row.call}</span>
        <span className="sr-only">{row.said}</span>
        {row.result && <span className="call-result"> {row.result}</span>}
        <span className="sr-only">{STATES[row.state].said}</span>
      </p>
      {row.children.length > 0 && (
        <ol className="pl-4">
          <Rows rows={row.children} />
        </ol>
      )}
    </li>
  ));
}

/** The calls made so far, main first, each call's own calls nested under
 *  it in the order it made them. A call is a new row and a return dims its
 *  row; rows move only when a call finds 200 of them, and about 100 of the
 *  oldest returned ones leave the top at once. */
export function CallTree({ calls, isAlone }: { calls: DrawnCalls; isAlone: boolean }) {
  return (
    <div className="mb-2">
      {/* Its own scroll box, which over the frames takes at most 40% of the
          stack's part (a size container): 200 calls pushed the frames 4,000px
          down. Only from a 110px part, where that box is a 44px target: a
          phone held sideways has 48px, and there the list flows with the
          frames. FramesView keeps the current call in sight in it, by offsets
          counted from this `relative` box, and makes it a tab stop while it
          scrolls. */}
      <ol
        aria-label="calls so far"
        data-calls=""
        className={`inner-scroll relative overscroll-contain focus-visible:-outline-offset-2 ${
          isAlone
            ? "max-h-[100cqh] overflow-y-auto"
            : "[@container(height>=110px)]:max-h-[round(down,40cqh,24px)] [@container(height>=110px)]:overflow-y-auto"
        }`}
      >
        <Rows rows={calls.rows} />
      </ol>
      {calls.hidden && <p className="mt-1 text-label text-soft">{calls.hidden}</p>}
    </div>
  );
}
