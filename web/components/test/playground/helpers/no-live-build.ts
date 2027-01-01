import type { LiveBuild } from "@/lib/playground/use-live-build";

/** In the place of use-live-build, for a suite whose hub is a fake: the program
 *  it says it has is of no text, so none is built and a press acts at once. */
export const useLiveBuild = ({ emu }: { emu: LiveBuild["shown"] }): LiveBuild => ({
  older: null,
  isBroken: false,
  shown: emu,
  act: (press) => press(),
  restart: (reset) => reset(),
});
