// @vitest-environment jsdom
// Whether the marker waits for the pen, before the recording of a run is there.
import { afterEach, describe, expect, it, vi } from "vitest";
import { PageRun, type RunHub } from "@/lib/playground/page-run";

/** A run of a program whose recording is still on its way when it ends. */
const ranWith = (isReduced: boolean) => {
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: isReduced } as MediaQueryList);
  const run = new PageRun(() => new Promise(() => {}));
  const program = {} as RunHub["program"];
  const at = (activity: RunHub["activity"], stepCount: number) =>
    run.sync({ program, gifts: 0, activity, stepCount, isAssembling: false } as RunHub);
  at("built", 0);
  at("running", 0);
  at("ended", 20);
  return run.read().isUnderWay;
};

afterEach(() => vi.restoreAllMocks());

describe("the marker after a run", () => {
  it("waits for the pen, which will draw the way there", () => {
    expect(ranWith(false)).toBe(true);
  });

  it("does not wait where motion is reduced, since no pen will come", () => {
    expect(ranWith(true)).toBe(false);
  });
});
