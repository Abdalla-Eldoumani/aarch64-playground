// @vitest-environment jsdom
// The page's place in a run while its recordings are still on their way.
import { afterEach, describe, expect, it, vi } from "vitest";
import { ranAt, stepAt, type Recording } from "@/lib/emulator/recording";
import { PageRun, type DrawnProgram, type RunHub } from "@/lib/playground/page-run";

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

describe("a jump in a long run", () => {
  it("lands where it was asked to, whatever recording comes late", async () => {
    // A run of 1,000 steps, a hundred of them in each recording.
    const around = (at: number) => {
      const first = Math.floor(at / 100) * 100;
      const rans = Uint32Array.from({ length: 100 }, (_, n) => first + n);
      return { first, count: 100, rans, total: 1000, seen: 1000, seenRan: 1000 } as Recording;
    };
    const lib = { ranAt, stepAt, readText: async () => ({}), readTrace: (_: unknown, [at]: Uint32Array) => ({ recording: around(at) }) };
    const run = new PageRun(async () => lib as unknown as DrawnProgram);
    const asked: { at: number; answer: () => void }[] = [];
    const record = (at: number) => new Promise<Uint32Array>((done) => asked.push({ at, answer: () => done(Uint32Array.of(at)) }));
    const seek = vi.fn(async (ran: number) => ran);
    const program = {} as RunHub["program"];
    const standsAt = (stepCount: number) =>
      run.sync({ program, gifts: 0, activity: "paused", stepCount, isAssembling: false, record, seek, tellBuild() {} } as unknown as RunHub);
    const settled = () => new Promise((done) => setTimeout(done));
    const answer = async (at: number) => {
      asked.splice(asked.findIndex((one) => one.at === at), 1)[0].answer();
      await settled();
    };

    standsAt(0);
    await settled();
    await answer(0);
    void run.goTo(500);
    await settled();
    await answer(500);
    standsAt(500);
    void run.goTo(900);
    await settled();
    await answer(900);
    // The machine is still at 500, which the recording around 900 does not have.
    standsAt(500);
    await settled();
    standsAt(900);
    void run.goTo(5);
    await settled();
    await answer(500);
    await answer(5);
    expect(seek).toHaveBeenLastCalledWith(5, false);
  });
});
