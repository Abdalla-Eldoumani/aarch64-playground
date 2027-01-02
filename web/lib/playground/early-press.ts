/**
 * A program's buttons are in the server's HTML and look ready before React
 * answers to them, for seconds on a slow connection. The script keeps the
 * presses made inside a program marked `data-asleep`; the program, once it has
 * started, takes the mark off and makes them again. Pause cannot wait for that:
 * what the stylesheet plays is held at once.
 */

declare global {
  interface Window {
    earlyPresses?: HTMLElement[];
  }
}

/** Runs in <head>, in single quotes because the text rides in every page's
 *  flight payload. The same button pressed again out of impatience counts
 *  once: a second Run would be a Pause. */
export const EARLY_PRESS_SCRIPT =
  "earlyPresses=[];addEventListener('click',function(e){" +
  "var b=e.target.closest&&e.target.closest('[data-asleep] button');" +
  "if(b&&b!==earlyPresses[earlyPresses.length-1])earlyPresses.push(b);" +
  "if(b&&b.matches('[aria-label=pause]'))document.getAnimations().forEach(function(a){if(a.animationName)a.pause()})},true)";

/** The presses made inside `program` that nothing has answered, in order. */
export function takeEarlyPresses(program: HTMLElement): HTMLElement[] {
  program.removeAttribute("data-asleep");
  const all = window.earlyPresses ?? [];
  window.earlyPresses = all.filter((button) => !program.contains(button));
  return all.filter((button) => program.contains(button));
}

/** React is answering this click itself, so a press the script kept for it is
 *  not made again. */
export function answerPress(event: { target: EventTarget }): void {
  if (window.earlyPresses?.at(-1)?.contains(event.target as Node)) window.earlyPresses.pop();
}
