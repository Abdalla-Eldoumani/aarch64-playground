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

/** How high the list gets in the stack's part, a size container, in whole rows:
 *  all of it alone, two fifths over the frames, and over the words that stand
 *  there once no frame is left, all but those. In a lower part it flows. */
const HEIGHTS = {
  alone: "[@container(height>=110px)]:max-h-[round(down,100cqh-22px,24px)] [@container(height>=110px)]:overflow-y-auto",
  noted: "[@container(height>=110px)]:max-h-[round(down,100cqh-46px,24px)] [@container(height>=110px)]:overflow-y-auto",
  frames: "[@container(height>=220px)]:max-h-[round(down,40cqh,24px)] [@container(height>=220px)]:overflow-y-auto",
  words: "[@container(height>=220px)]:max-h-[round(down,100cqh-76px,24px)] [@container(height>=220px)]:overflow-y-auto",
};

/** The calls made so far, main first, each call's own calls nested under
 *  it in the order it made them. A call is a new row and a return dims its
 *  row; rows move only when a call finds 200 of them, and about 100 of the
 *  oldest returned ones leave the top at once. */
export function CallTree({ calls, over }: { calls: DrawnCalls; over: "frames" | "words" | null }) {
  return (
    <div className={over ? "mb-2" : ""}>
      {/* Its own scroll box: 200 calls pushed the frames 4,000px down. FramesView
          keeps the current call in sight in it, by offsets counted from this
          `relative` box, and makes it a tab stop while it scrolls. */}
      <ol
        aria-label="calls so far"
        data-calls=""
        className={`inner-scroll relative overscroll-contain focus-visible:-outline-offset-2 ${HEIGHTS[over ?? (calls.hidden ? "noted" : "alone")]}`}
      >
        <Rows rows={calls.rows} />
      </ol>
      {calls.hidden && <p className="mt-1 text-label text-soft">{calls.hidden}</p>}
    </div>
  );
}
