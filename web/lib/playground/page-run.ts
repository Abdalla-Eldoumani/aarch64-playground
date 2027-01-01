/**
 * The run as the page counts it. A step of the page is one instruction of the
 * student's program with the library call it makes; the machine counts more of
 * them, and that count stays in the hub (recording.ts has both). Nothing here
 * keeps the page's step: it is read off the recording and the machine's count,
 * so the two cannot come apart.
 *
 * A recording lives as long as the program it was made of and what was given to
 * it. The machine at rest without one asks for one, once.
 */

import { runs } from "@/lib/emulator/activity";
import type { AssembledProgram, EmulatorState } from "@/lib/emulator/emulator-state";
import type { Recording } from "@/lib/emulator/recording";
import type { ProgramText } from "@/lib/run-words/program";
import type { RunTrace } from "@/lib/run-words/trace";

export type DrawnProgram = typeof import("@/lib/playground/drawn-program");

export type RunHub = Pick<
  EmulatorState,
  | "program"
  | "gifts"
  | "activity"
  | "stepCount"
  | "isAssembling"
  | "record"
  | "seek"
  | "step"
  | "stepBack"
  | "tellBuild"
  | "resolveLabel"
  | "frameLayout"
  | "memoryRegions"
  | "lineLabel"
>;

export interface PageRunView {
  lib: DrawnProgram | null;
  /** The recorded run, null while there is none to draw. */
  run: RunTrace | null;
  /** The step the machine stands at. Null while nobody knows it: the program
   *  runs, its recording is on the way, or the terminal has it. */
  step: number | null;
  /** How many steps are behind the student: that step, or where nothing is
   *  recorded as many as the machine took. Null while nobody knows it. */
  taken: number | null;
  /** The step drawn: where a jump goes, or where the pen is. */
  shown: number;
  /** The pen draws the rest of the path. */
  isMoving: boolean;
  /** A run is on its way and the pen will draw it, so the marker waits where it
   *  set out. It would jump to the end and come back. */
  isUnderWay: boolean;
  /** At the start, and the student went back there. */
  isBackAtStart: boolean;
}

/** What a recording is made of, and the machine's step it was asked around. */
interface Asked {
  program: AssembledProgram;
  gifts: number;
  at: number;
  isMissed: boolean;
}

/** Where the student stands, to come back to once the text is built again. */
export interface StandsAt {
  step: number;
  isAtEnd: boolean;
}

/** A run that took longer than this was seen as it went, so no pen draws it after. */
const SEEN_MS = 1_000;
/** A way of fewer steps is shown at once, as one step is. */
const FEW = 10;
/** A longer run's step is looked for by its place among those that are known. */
const MOST_LOOKS = 8;
/** With reduced motion no pen draws the way. */
const isStill = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? true;

const AT_REST: PageRunView = { lib: null, run: null, step: null, taken: null, shown: 0, isMoving: false, isUnderWay: false, isBackAtStart: false };

/** How many steps are known of a run: all of them, or as far as it was looked at. */
export const lengthOf = ({ total, seen }: Recording) => total ?? seen;

export class PageRun {
  private view = AT_REST;
  private readonly listeners = new Set<() => void>();
  private hub: RunHub | null = null;
  private lib: DrawnProgram | null = null;
  private kept: { program: AssembledProgram; gifts: number; run: RunTrace } | null = null;
  /** What a recording was asked of last. */
  private asked: Asked | null = null;
  private text: { of: AssembledProgram; text: Promise<ProgramText> } | null = null;
  /** Steps pressed before the recording came. */
  private waiting = 0;
  /** The step a jump goes to, and the machine's count there once it has landed. */
  private aim: number | null = null;
  private landed: number | null = null;
  private pen: { at: number } | null = null;
  /** Where a run set out, until the pen has drawn it. */
  private setOut: { step: number; at: number } | null = null;
  private isHeld = false;
  /** The program that stood here when the hold began. */
  private left: AssembledProgram | null = null;
  /** The program a press took to its start. */
  private restarted: AssembledProgram | null = null;
  private back: { to: StandsAt; isOver: () => boolean; done: () => void; isGoing?: boolean } | null = null;

  constructor(private readonly load: () => Promise<DrawnProgram>) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  read = () => this.view;
  stepsDone = () => this.view.taken;
  isBackAtStart = () => this.view.isBackAtStart;

  /** The hub as it is now, after each of its renders. */
  sync(hub: RunHub): void {
    const wasOn = this.isOn();
    this.hub = hub;
    if (!hub.program && !hub.isAssembling && !this.isHeld) this.clear();
    if (this.landed !== null && hub.stepCount === this.landed) this.aim = this.landed = null;
    if (!wasOn && this.isOn()) {
      this.pen = null;
      const isRun = hub.activity !== "restoring";
      // A program that was not drawn yet has just been assembled.
      const step = this.kept?.program === hub.program ? (this.view.step ?? this.view.shown) : 0;
      this.setOut = isRun ? (this.setOut ?? { step, at: performance.now() }) : null;
      if (isRun) setTimeout(() => this.tell(), SEEN_MS);
    }
    if (this.back && (this.isOn() || this.back.isOver())) this.arrive();
    if (!this.isOn()) {
      // It came to where nothing is recorded yet: its end is shown at once.
      if (this.isFresh && this.stepNow() === null) this.setOut = null;
      void this.ask();
      this.settle();
    }
    this.tell();
  }

  /** `by` steps on, or back where it is negative. */
  step(by: number): void {
    const { hub } = this;
    if (!hub?.program || this.isOn()) return;
    const from = this.aim ?? this.stepNow();
    if (from !== null) {
      void this.goTo(from + by, true);
      return;
    }
    this.pen = null;
    if (this.hasTerminal()) {
      if (by > 0) hub.step();
      else void hub.seek(hub.stepCount - 1, true);
    } else if (this.asked?.isMissed) {
      // Nothing was recorded, so a step is one of the machine's.
      if (by > 0) hub.step();
      else hub.stepBack();
    } else this.waiting += by;
  }

  async goTo(step: number, isStep = false): Promise<void> {
    const { kept, hub } = this;
    if (!kept || !hub || kept.program !== hub.program) return;
    this.pen = this.setOut = null;
    this.waiting = 0;
    const to = Math.max(0, Math.min(step, lengthOf(kept.run.recording)));
    if (!this.isHeld) this.restarted = to === 0 ? kept.program : null;
    if (to === (this.aim ?? this.stepNow())) {
      this.tell();
      return;
    }
    this.aim = to;
    this.landed = null;
    this.tell();
    if (!this.isHeld) hub.tellBuild();
    const ran = await this.find(to);
    if (this.aim !== to) return;
    const landed = ran === null ? null : await hub.seek(ran, isStep);
    if (this.aim !== to) return;
    if (typeof landed === "number" && this.hub?.stepCount !== landed) this.landed = landed;
    else this.aim = null;
    this.tell();
  }

  /** The student's step where the machine's is `ran`, once it stands there in
   *  another program than `last`. */
  arrivesAt(ran: number, last: AssembledProgram | null): Promise<number> {
    return new Promise((done) => {
      const look = () => {
        if (this.hub?.program === last || this.hub?.stepCount !== ran || this.view.taken === null) return;
        stop();
        done(this.view.taken);
      };
      const stop = this.subscribe(look);
      look();
    });
  }

  /** What is drawn stays as it is until `release`, while the text is built again. */
  hold(): StandsAt {
    const { run, shown } = this.view;
    const step = this.aim ?? this.view.step ?? shown;
    if (!this.isHeld) this.left = this.hub?.program ?? null;
    this.isHeld = true;
    this.pen = this.setOut = this.aim = this.landed = null;
    return { step, isAtEnd: run !== null && step === run.recording.total };
  }

  /** Resolves once the program that took the held one's place stands at `to`, or
   *  as near as it has steps, or once `isOver`: it has lost that place already. */
  comeBack(to: StandsAt, isOver: () => boolean): Promise<void> {
    return new Promise((done) => {
      this.arrive();
      this.back = { to, isOver, done };
      if (this.hub) this.sync(this.hub);
    });
  }

  release(): void {
    this.isHeld = false;
    this.left = null;
    this.tell();
  }

  dispose(): void {
    this.clear();
    this.arrive();
  }

  private arrive(): void {
    const { back } = this;
    this.back = null;
    back?.done();
  }

  private isOn(): boolean {
    return this.hub !== null && runs(this.hub.activity);
  }

  private clear(): void {
    this.kept = this.asked = this.aim = this.landed = this.pen = this.setOut = null;
    this.waiting = 0;
  }

  private get isFresh(): boolean {
    return this.kept !== null && this.kept.program === this.hub?.program && this.kept.gifts === this.hub.gifts;
  }

  private stepNow(): number | null {
    const { kept, hub, lib } = this;
    if (!kept || !hub || !lib || !this.isFresh || this.isOn()) return null;
    return lib.stepAt(kept.run.recording, hub.stepCount);
  }

  private taken(): number | null {
    const { hub, asked, kept } = this;
    if (!hub?.program || this.isOn()) return null;
    if (kept && this.hasTerminal()) return kept.run.recording.seen + hub.stepCount - kept.run.recording.seenRan;
    return this.stepNow() ?? (asked?.isMissed && asked.program === hub.program ? hub.stepCount : null);
  }

  /** Past the step where the program took the terminal over, nothing is recorded. */
  private hasTerminal(): boolean {
    const recording = this.isFresh ? this.kept?.run.recording : undefined;
    return recording?.end === "terminal" && (this.hub?.stepCount ?? 0) >= recording.seenRan;
  }

  /** A run that the pen will draw: it set out not long ago, and it goes on or its recording is on the way. */
  private isUnderWay(): boolean {
    const isSoon = this.setOut !== null && performance.now() - this.setOut.at < SEEN_MS;
    return isSoon && !isStill() && !this.asked?.isMissed && (this.isOn() || !this.isFresh);
  }

  private async ask(): Promise<void> {
    const { hub, asked: last } = this;
    if (!hub?.program || this.stepNow() !== null || this.hasTerminal()) return;
    const { program, gifts, stepCount: at } = hub;
    if (last?.program === program && last.gifts === gifts && (last.at === at || last.isMissed)) return;
    const asked: Asked = { program, gifts, at, isMissed: false };
    this.asked = asked;
    const run = await this.recordAt(hub, program, at);
    if (this.asked !== asked) return;
    if (run) this.kept = { program, gifts, run };
    else asked.isMissed = true;
    this.settle();
    this.tell();
  }

  /** What waited for the recording, once it is known that there is one or none. */
  private settle(): void {
    const { back, waiting, kept, hub } = this;
    // The program that was just built is not in this render of the hub yet.
    if (back && (!hub?.program || hub.program === this.left)) return;
    const isKnown = this.stepNow() !== null;
    if (!isKnown && !this.asked?.isMissed) return;
    this.waiting = 0;
    if (back) {
      if (isKnown && kept && !back.isGoing) {
        back.isGoing = true;
        void this.goTo(back.to.isAtEnd ? lengthOf(kept.run.recording) : back.to.step).then(() => this.settle());
      } else if (this.aim === null) this.arrive();
    } else if (waiting !== 0) {
      // One by one where nothing was recorded: each is then a step of the machine.
      if (isKnown) this.step(waiting);
      else for (let i = Math.abs(waiting); i > 0; i--) this.step(Math.sign(waiting));
    } else this.draw();
  }

  /** The run around the machine's step `at`, or null where there is none to have. */
  private async recordAt(hub: RunHub, program: AssembledProgram, at: number): Promise<RunTrace | null> {
    try {
      const lib = (this.lib ??= await this.load());
      if (this.text?.of !== program) this.text = { of: program, text: lib.readText(hub, program) };
      const [text, numbers] = await Promise.all([this.text.text, hub.record(at)]);
      return typeof numbers === "string" ? null : lib.readTrace(text, numbers);
    } catch {
      // The drawing's files did not load: the machine still steps without it.
      return null;
    }
  }

  /** The machine's count at a step of the page, recording the part of a longer run that has it. */
  private async find(step: number): Promise<number | null> {
    for (let looks = 0; looks < MOST_LOOKS; looks++) {
      const { kept, hub, lib } = this;
      if (!kept || !hub || !lib) return null;
      const ran = lib.ranAt(kept.run.recording, step);
      if (ran !== null) return ran;
      const run = await this.recordAt(hub, kept.program, guessRan(kept.run.recording, step));
      // One that was asked for before the jump may have come meanwhile: this one has the step.
      const isSame = this.kept?.program === kept.program && this.kept.gifts === kept.gifts;
      if (!run || this.aim !== step || !isSame) return null;
      this.kept = { ...kept, run };
      this.tell();
    }
    return null;
  }

  /** Sets the pen going once it is known where the run came to. */
  private draw(): void {
    const { setOut, lib, kept } = this;
    const to = this.stepNow();
    if (!setOut || !lib || !kept || to === null) return;
    this.setOut = null;
    const from = Math.min(setOut.step, to);
    const start = performance.now();
    if (isStill() || to - from < FEW || from < kept.run.recording.first || start - setOut.at > SEEN_MS) return;
    const pen = (this.pen = { at: from });
    const move = () => {
      if (this.pen !== pen) return;
      pen.at = lib.penAt(from, to, performance.now() - start, false);
      if (pen.at >= to) this.pen = null;
      else requestAnimationFrame(move);
      this.tell();
    };
    requestAnimationFrame(move);
  }

  private tell(): void {
    if (this.isHeld) return;
    const { kept, lib } = this;
    const run = kept?.run ?? null;
    const step = this.stepNow();
    const shown = this.pen?.at ?? this.aim ?? step ?? this.setOut?.step ?? this.view.shown;
    const next: PageRunView = {
      lib,
      run,
      step,
      taken: this.taken(),
      shown: run ? Math.min(shown, lengthOf(run.recording)) : 0,
      isMoving: this.pen !== null,
      isUnderWay: this.isUnderWay(),
      isBackAtStart: step === 0 && this.restarted !== null && this.restarted === this.hub?.program,
    };
    const was = this.view;
    if (!(Object.keys(next) as Array<keyof PageRunView>).some((key) => next[key] !== was[key])) return;
    this.view = next;
    for (const listener of this.listeners) listener();
  }
}

/** Where the machine's count may be at a step that was not recorded, between the nearest that are known. */
function guessRan({ first, count, rans, seen, seenRan }: Recording, step: number): number {
  const last = count - 1;
  const [from, to] =
    step < first
      ? [[0, 0], [first, rans[0]]]
      : [[first + last, rans[last]], [seen, seenRan]];
  return Math.round(from[1] + ((step - from[0]) / Math.max(1, to[0] - from[0])) * (to[1] - from[1]));
}
