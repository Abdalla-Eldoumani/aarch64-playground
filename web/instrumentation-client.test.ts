// Pins what becomes of a part of the page that does not load: it is asked for
// again after one, three and six seconds, and its import fails only after that.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const browserLoads = vi.fn<(chunk: string) => Promise<unknown>>();
let load: typeof browserLoads;

beforeEach(async () => {
  vi.resetModules();
  browserLoads.mockReset();
  vi.stubGlobal("__webpack_chunk_load__", browserLoads);
  await import("./instrumentation-client");
  load = (globalThis as unknown as { __webpack_chunk_load__: typeof browserLoads }).__webpack_chunk_load__;
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks once for a part that comes", async () => {
  browserLoads.mockResolvedValue("here");
  await expect(load("4479")).resolves.toBe("here");
  expect(browserLoads.mock.calls).toEqual([["4479"]]);
  expect(vi.getTimerCount()).toBe(0);
});

it("gives the part when a later try brings it", async () => {
  browserLoads.mockRejectedValueOnce(new Error("called off")).mockRejectedValueOnce(new Error("called off")).mockResolvedValue("here");
  const part = load("4479");
  await vi.advanceTimersByTimeAsync(3_999);
  expect(browserLoads).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(part).resolves.toBe("here");
  expect(browserLoads.mock.calls).toEqual([["4479"], ["4479"], ["4479"]]);
});

it("says nothing for ten seconds of a part that never comes, then fails with the browser's own error", async () => {
  const last = new Error("the last one");
  for (let n = 0; n < 3; n++) browserLoads.mockRejectedValueOnce(new Error("an earlier one"));
  browserLoads.mockRejectedValue(last);
  const failed = vi.fn();
  void load("4479").catch(failed);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(failed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(failed.mock.calls).toEqual([[last]]);
  expect(browserLoads).toHaveBeenCalledTimes(4);
});
