// @vitest-environment jsdom
// Pins what becomes of a part of the page that does not load: it is asked for
// again after one, three and six seconds, and its import fails only after that,
// or at once when the server says the file is gone. The same holds for a style
// sheet of such a part, which React puts in the page itself.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const FILE = "https://site.example/_next/static/chunks/4479.js";
const failed = () => Object.assign(new Error("Loading chunk 4479 failed."), { request: FILE });
const browserLoads = vi.fn<(chunk: string) => Promise<unknown>>();
const serverSays = vi.fn<(url: string, options: RequestInit) => Promise<{ status: number }>>();
let load: typeof browserLoads;
let promiseFailed: (event: unknown) => void;

beforeEach(async () => {
  vi.resetModules();
  browserLoads.mockReset();
  serverSays.mockReset().mockRejectedValue(new TypeError("Load failed"));
  vi.stubGlobal("__webpack_chunk_load__", browserLoads);
  vi.stubGlobal("fetch", serverSays);
  vi.stubGlobal("addEventListener", (_: "unhandledrejection", listener: typeof promiseFailed) => (promiseFailed = listener));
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
  expect(serverSays).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("gives the part when a later try brings it, whether the server answers in between or not", async () => {
  browserLoads.mockRejectedValueOnce(failed()).mockRejectedValueOnce(failed()).mockResolvedValue("here");
  serverSays.mockResolvedValueOnce({ status: 200 });
  const part = load("4479");
  await vi.advanceTimersByTimeAsync(3_999);
  expect(browserLoads).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(part).resolves.toBe("here");
  expect(browserLoads.mock.calls).toEqual([["4479"], ["4479"], ["4479"]]);
});

it("says nothing for ten seconds of a part no server answers for, then fails with the browser's own error", async () => {
  const last = failed();
  for (let n = 0; n < 3; n++) browserLoads.mockRejectedValueOnce(failed());
  browserLoads.mockRejectedValue(last);
  const heard = vi.fn();
  void load("4479").catch(heard);
  await vi.advanceTimersByTimeAsync(9_999);
  expect(heard).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(heard.mock.calls).toEqual([[last]]);
  expect(browserLoads).toHaveBeenCalledTimes(4);
});

it("fails at once when the server says the file is gone", async () => {
  const error = failed();
  browserLoads.mockRejectedValue(error);
  serverSays.mockResolvedValue({ status: 404 });
  await expect(load("4479")).rejects.toBe(error);
  expect(serverSays.mock.calls).toEqual([[FILE, { method: "HEAD" }]]);
  expect(browserLoads).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

/** A style sheet React put in the page, and the event the page gets when it does not come. */
const lostSheet = () => {
  document.head.innerHTML = `<link rel="stylesheet" href="${FILE}.css" data-precedence="next"><style></style>`;
  const event = { reason: { type: "error", target: document.querySelector("link") }, preventDefault: vi.fn() };
  return { event, inPage: () => document.head.firstElementChild as HTMLLinkElement };
};

it("asks again for a style sheet that did not come, in its place in the page, until it is there", async () => {
  const { event, inPage } = lostSheet();
  promiseFailed(event);
  expect(event.preventDefault).toHaveBeenCalledOnce();
  const second = inPage();
  expect(second).not.toBe(event.reason.target);
  second.onerror!("");
  await vi.advanceTimersByTimeAsync(999);
  expect(inPage()).toBe(second);
  await vi.advanceTimersByTimeAsync(1);
  const third = inPage();
  expect(third).not.toBe(second);
  expect(document.head.innerHTML).toBe(`<link rel="stylesheet" href="${FILE}.css" data-precedence="next"><style></style>`);
  third.onload!(new Event("load"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(inPage()).toBe(third);
  expect(serverSays.mock.calls).toEqual([[`${FILE}.css`, { method: "HEAD" }]]);
});

it("leaves every other promise that fails to the browser", () => {
  for (const reason of [new Error("no"), undefined, "no", new Event("error")]) {
    const event = { reason, preventDefault: vi.fn() };
    promiseFailed(event);
    expect(event.preventDefault).not.toHaveBeenCalled();
  }
});
