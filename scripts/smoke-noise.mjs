import { setTimeout as wait } from "node:timers/promises";

// The page reports an error of the editor's worker only after ten seconds (HOLD_MS in
// web/components/playground/monaco-setup.ts), so a smoke test that reads its errors sooner passes with that
// worker broken. Call this before the page opens, and what it returns before reading the errors: it waits
// until 11 s after the worker's file was last asked for, less whatever the test has done since.
export function editorWorkerReport(page) {
  let asked = Date.now();
  page.on("request", (request) => {
    if (request.url().includes("monaco-worker")) asked = Date.now();
  });
  // Looked at again and again: the editor can ask for its worker while this waits.
  return async () => {
    while (Date.now() < asked + 11_000) await wait(200);
  };
}

// Drops the errors a page served by local next start logs for Vercel's
// analytics scripts, which only Vercel's edge serves, and any favicon 404.
export function realErrors(errors) {
  return errors.filter((e) => !/favicon/i.test(e) && !/_vercel\/(insights|speed-insights)/i.test(e));
}
