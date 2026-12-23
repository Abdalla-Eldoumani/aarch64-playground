// Pins what becomes of a failed load of the editor's worker: silent while the
// page is being left, because the browser called the load off, and reported on
// a page that stays.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The load stops at its first feature: only the worker it wires up matters here.
vi.mock("@/components/playground/monaco-features", () => ({
  MONACO_FEATURES: [() => new Promise(() => {})],
}));

/** Stands for the editor's own listener, which throws whatever it hears. */
const editorHears = vi.fn();

beforeEach(async () => {
  // A fresh page each time: whether it is being left is kept in the module.
  vi.resetModules();
  vi.stubGlobal("Worker", class extends EventTarget {});
  const { loadMonaco } = await import("@/components/playground/monaco-setup");
  void loadMonaco();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function startWorker(): EventTarget {
  const { getWorker } = (self as unknown as { MonacoEnvironment: { getWorker: () => EventTarget } }).MonacoEnvironment;
  const worker = getWorker();
  worker.addEventListener("error", editorHears);
  return worker;
}

/** The browser reports a worker's error itself unless a listener cancels the event. */
function failToLoad(worker: EventTarget): { browserReports: boolean } {
  return { browserReports: worker.dispatchEvent(new Event("error", { cancelable: true })) };
}

const beginToLeave = () => window.dispatchEvent(new Event("beforeunload"));

it("reports a worker that fails to load on a page that stays", () => {
  expect(failToLoad(startWorker()).browserReports).toBe(true);
  expect(editorHears).toHaveBeenCalledTimes(1);
});

it("says nothing of a load called off because the page is being left", () => {
  const worker = startWorker();
  beginToLeave();
  expect(failToLoad(worker).browserReports).toBe(false);
  expect(editorHears).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5_000);
});

it("says nothing either of a worker made after the page began to leave", () => {
  beginToLeave();
  expect(failToLoad(startWorker()).browserReports).toBe(false);
  expect(editorHears).not.toHaveBeenCalled();
});

it("reports the called-off load after all when the page turns out to stay", () => {
  const worker = startWorker();
  beginToLeave();
  failToLoad(worker);
  expect(() => vi.advanceTimersByTime(10_000)).toThrow("the editor's worker failed");
});
