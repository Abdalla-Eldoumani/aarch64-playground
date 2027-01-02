import type { PageRun } from "@/lib/playground/page-run";
import type { LiveBuild } from "@/lib/playground/use-live-build";

/** In the place of use-live-build, for a suite whose hub is a fake: the program
 *  it says it has is of no text, so none is built and a press acts at once. */
export const useLiveBuild = ({ emu, run }: { emu: LiveBuild["shown"]; run: PageRun }): LiveBuild => ({
  older: null,
  isBroken: false,
  shown: emu,
  act: (press) => run.presses.follow(press),
  step: (by) => run.presses.follow((isVoid) => run.step(by, isVoid)),
  goTo: (step) => void run.presses.begin((isVoid) => run.goTo((typeof step === "number" ? step : step()) ?? 0, isVoid)),
  pause: () => emu.pause(),
  restart: (reset) => reset(),
});
