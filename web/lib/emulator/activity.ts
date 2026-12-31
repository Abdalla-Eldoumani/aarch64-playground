/**
 * What the machine is doing, as one value. The hub keeps it and moves it by
 * the table below; everybody else reads it, `isRunning` and `blocked` too.
 */
export type Activity =
  /** No program, or one that stands where an assemble, a step, a save or a bookmark left it. */
  | "idle"
  /** The terminal's gcc left its program here, and nothing has moved it since. */
  | "built"
  | "running"
  /** On its way to a bookmark's step. */
  | "restoring"
  /** A run stands at a read, and goes on with its input. */
  | "waiting"
  /** That input is there, and the run goes on once asked (`resumeAfterInput`). */
  | "answered"
  /** At a read a step came to, or the student paused at: input starts nothing. */
  | "asking"
  | "paused"
  /** A breakpoint, a goal, an error or the step ceiling ended the run. */
  | "stopped"
  | "ended";

const from = (states: Activity[], to: Activity) =>
  Object.fromEntries(states.map((state) => [state, to])) as Partial<Record<Activity, Activity>>;
const toIdle = from(["built", "running", "restoring", "waiting", "answered", "asking", "paused", "stopped", "ended"], "idle");

/**
 * What each act and message makes of a state. One that is not named stays as
 * it is, so a message that comes too late moves nothing: a run's end finds no
 * run once the student paused it, and what the machine shows says nothing
 * while a run is on.
 */
const MOVES = {
  // The student's acts.
  run: from(["idle", "built", "waiting", "answered", "asking", "paused", "stopped", "ended"], "running"),
  input: from(["waiting"], "answered"),
  pause: { ...from(["running", "restoring", "answered"], "paused"), waiting: "asking" },
  step: { ...from(["built", "paused", "stopped", "ended"], "idle"), waiting: "asking" },
  build: from(["idle"], "built"),
  /** Assemble, reset, another program, a loaded save, leaving. */
  replace: toIdle,
  /** To another step of this run. What the machine shows there says the rest. */
  seek: toIdle,
  /** There: a read has what the run had, and goes on with its input. */
  lands: from(["asking"], "waiting"),
  restore: from(["idle"], "restoring"),
  // How the run came back.
  waits: from(["running"], "waiting"),
  stops: from(["running"], "stopped"),
  over: { running: "paused", restoring: "idle" },
  // What the machine shows at rest: it stands at a read, at its end, or at neither.
  asks: from(["idle", "paused", "stopped", "ended"], "asking"),
  ends: from(["idle", "paused", "asking"], "ended"),
  stands: from(["asking", "ended"], "paused"),
} satisfies Record<string, Partial<Record<Activity, Activity>>>;

export type Move = keyof typeof MOVES;

export function moved(activity: Activity, by: Move): Activity {
  const row: Partial<Record<Activity, Activity>> = MOVES[by];
  return row[activity] ?? activity;
}

/** The program runs, or is about to with the input it has. */
export const runs = (activity: Activity) =>
  activity === "running" || activity === "restoring" || activity === "answered";

/** The program stands at a read, whoever brought it there. */
export const reads = (activity: Activity) => activity === "waiting" || activity === "asking";
