/**
 * A press that begins on one element and ends on another is no click, so an
 * editor does not take the plain copy's place while the mouse button or a finger
 * is down.
 */

let isDown = false;
const waiting = new Set<() => void>();
const LIFTS = ["pointerup", "pointercancel", "pointermove", "blur"] as const;

function onLift(event: Event): void {
  // One that was let go outside the window moves over it with no button down.
  if (event.type === "pointermove" && (event as PointerEvent).buttons !== 0) return;
  isDown = false;
  for (const lift of LIFTS) window.removeEventListener(lift, onLift, true);
  // The click comes after the lift, in the same task, and the next press may come at once.
  setTimeout(() => {
    if (isDown) return;
    for (const go of waiting) go();
    waiting.clear();
  });
}

if (typeof window !== "undefined") {
  window.addEventListener(
    "pointerdown",
    () => {
      isDown = true;
      for (const lift of LIFTS) window.addEventListener(lift, onLift, true);
    },
    true,
  );
}

/** Calls `go` at once, or after the click that the press under way comes to. */
export function onceLifted(go: () => void): void {
  if (isDown) waiting.add(go);
  else go();
}
