import { setTimeout as wait } from "node:timers/promises";

// The page reports an error of the editor's worker only after ten seconds (HOLD_MS in
// web/components/playground/monaco-setup.ts), so a smoke test that reads its errors sooner passes with that
// worker broken. Call this before the page opens, and what it returns before reading the errors: it waits
// until 13 s after the worker's file was last asked for or answered, less whatever the test has done since.
// The three seconds over the hold are for a slow computer to start the worker, and to pass its error on.
export function editorWorkerReport(page) {
  let last = Date.now();
  for (const event of ["request", "requestfinished", "requestfailed"]) {
    page.on(event, (request) => {
      if (request.url().includes("monaco-worker")) last = Date.now();
    });
  }
  // Looked at again and again: the editor can ask for its worker while this waits.
  return async () => {
    while (Date.now() < last + 13_000) await wait(200);
  };
}

// Drops the errors a page served by local next start logs for Vercel's
// analytics scripts, which only Vercel's edge serves, and any favicon 404.
export function realErrors(errors) {
  return errors.filter((e) => !/favicon/i.test(e) && !/_vercel\/(insights|speed-insights)/i.test(e));
}
