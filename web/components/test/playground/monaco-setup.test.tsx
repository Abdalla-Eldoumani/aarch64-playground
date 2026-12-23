// Pins what becomes of a failed load of the editor's worker: silent while the
// page is being left, because the browser called the load off, and reported on
// a page that stays.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMonaco } from "@/components/playground/monaco-setup";

// The load stops at its first feature: only the worker it wires up matters here.
vi.mock("@/components/playground/monaco-features", () => ({
  MONACO_FEATURES: [() => new Promise(() => {})],
}));

let worker: EventTarget;
/** Stands for the editor's own listener, which throws whatever it hears. */
const editorHears = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("Worker", class extends EventTarget {});
  void loadMonaco();
  worker = (self as unknown as { MonacoEnvironment: { getWorker: () => EventTarget } }).MonacoEnvironment.getWorker();
  worker.addEventListener("error", editorHears);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** The browser reports a worker's error itself unless a listener cancels the event. */
function failToLoad(): { browserReports: boolean } {
  const event = new ErrorEvent("error", { message: "NetworkError: Load failed", cancelable: true });
  return { browserReports: worker.dispatchEvent(event) };
}

it("reports a worker that fails to load on a page that stays", () => {
  expect(failToLoad().browserReports).toBe(true);
  expect(editorHears).toHaveBeenCalledTimes(1);
});

it("says nothing of a load called off because the page is being left", () => {
  window.dispatchEvent(new Event("beforeunload"));
  expect(failToLoad().browserReports).toBe(false);
  expect(editorHears).not.toHaveBeenCalled();
  vi.advanceTimersByTime(5_000);
});

it("reports the called-off load after all when the page turns out to stay", () => {
  window.dispatchEvent(new Event("beforeunload"));
  failToLoad();
  expect(() => vi.advanceTimersByTime(10_000)).toThrow("the editor's worker did not load");
});

it("stands back once the worker is up", () => {
  worker.dispatchEvent(new MessageEvent("message"));
  window.dispatchEvent(new Event("beforeunload"));
  expect(failToLoad().browserReports).toBe(true);
  expect(editorHears).toHaveBeenCalledTimes(1);
});
