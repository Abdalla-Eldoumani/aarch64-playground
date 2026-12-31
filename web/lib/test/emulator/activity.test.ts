// The table of what each act and message makes of the machine's activity,
// against the same table written out by hand: every one of them in every state.
import { describe, expect, it } from "vitest";
import { moved, reads, runs, type Activity, type Move } from "@/lib/emulator/activity";

const MOVES: Move[] = [
  "run", "input", "pause", "step", "replace", "seek", "restore", "waits", "stops", "over", "asks", "ends", "stands", "build", "lands",
];

// One column for each move, in that order; a dot stays where it is.
const TABLE: Record<Activity, string> = {
  idle: "running . . . . . restoring . . . asking ended . built .",
  built: "running . . idle idle idle . . . . . . . . .",
  running: ". . paused . idle idle . waiting stopped paused . . . . .",
  restoring: ". . paused . idle idle . . . idle . . . . .",
  waiting: "running answered asking asking idle idle . . . . . . . . .",
  answered: "running . paused . idle idle . . . . . . . . .",
  asking: "running . . . idle idle . . . . . ended paused . waiting",
  paused: "running . . idle idle idle . . . . asking ended . . .",
  stopped: "running . . idle idle idle . . . . asking . . . .",
  ended: "running . . idle idle idle . . . . asking . paused . .",
};
const STATES = Object.keys(TABLE) as Activity[];

describe("the machine's activity", () => {
  it.each(STATES)("%s goes where each act and message takes it", (state) => {
    const row = TABLE[state].split(" ").map((to) => (to === "." ? state : to));
    expect(MOVES.map((move) => moved(state, move))).toEqual(row);
  });

  it("runs in three states and stands at a read in two", () => {
    expect(STATES.filter(runs)).toEqual(["running", "restoring", "answered"]);
    expect(STATES.filter(reads)).toEqual(["waiting", "asking"]);
  });
});
