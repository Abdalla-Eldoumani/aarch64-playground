// Pins what becomes of an error of the editor's worker: it waits ten seconds,
// since the browser may have called the load off because the page is being left,
// and is then reported once if the page is still here.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadMonaco } from "@/components/playground/monaco-setup";

// The load stops at its first feature: only the worker it wires up matters here.
vi.mock("@/components/playground/monaco-features", () => ({
  MONACO_FEATURES: [() => new Promise(() => {})],
}));

/** Stands for the editor's own listener, which throws whatever it hears. */
const editorHears = vi.fn();

beforeEach(() => {
  vi.stubGlobal("Worker", class extends EventTarget {});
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

/** The browser reports an error itself unless a listener cancels the event. */
function failOn(target: EventTarget): { event: Event; browserReports: boolean } {
  const event = new Event("error", { cancelable: true });
  return { event, browserReports: target.dispatchEvent(event) };
}

/** Runs the next timer and returns what it threw. */
function nextReport(): Error | undefined {
  try {
    vi.advanceTimersToNextTimer();
  } catch (error) {
    return error as Error;
  }
}

it("says nothing at once of a worker that fails", () => {
  expect(failOn(startWorker()).browserReports).toBe(false);
  expect(() => vi.advanceTimersByTime(9_999)).not.toThrow();
  expect(editorHears).not.toHaveBeenCalled();
});

it("reports it once, with the browser's own event as the cause, when the page is still here after ten seconds", () => {
  const { event } = failOn(startWorker());
  const failedAt = Date.now();
  const report = nextReport();
  expect(report?.message).toBe("the editor's worker failed");
  expect(report?.cause).toBe(event);
  expect(Date.now() - failedAt).toBe(10_000);
  expect(vi.getTimerCount()).toBe(0);
});

it("reports each of several errors", () => {
  const worker = startWorker();
  const failed = [failOn(worker), failOn(worker), failOn(startWorker())];
  for (const { event } of failed) expect(nextReport()?.cause).toBe(event);
  expect(vi.getTimerCount()).toBe(0);
});

it("never holds an error that is not this worker's", () => {
  startWorker();
  expect(failOn(new Worker("another.js")).browserReports).toBe(true);
  expect(failOn(window).browserReports).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});
