"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { AssembledProgram, AssemblyError, EmulatorState, InputPart } from "@/lib/emulator/emulator-state";
import type { IsVoid } from "@/lib/emulator/newest-press";
import { readRefusal } from "@/lib/emulator/mistake";
import { hasAssemblableContent } from "@/lib/emulator/source-lines";
import { parseArgs } from "@/lib/playground/args";
import { combineSources, sameWorkspace, type Workspace } from "@/lib/playground/file-map";
import type { PageRun, StandsAt } from "@/lib/playground/page-run";

/** How long after the last key the text is built. */
const PAUSE_MS = 220;
/** How long after the last key a mistake on the caret's own line is marked. */
const STILL_MS = 2_000;

/** A text that does not build, and the line that says why. */
interface Refusal {
  files: Workspace;
  errors: AssemblyError[];
}

interface LiveBuildParams {
  /** The hub as this render has it, and as it is now. */
  emu: EmulatorState;
  emuRef: RefObject<EmulatorState>;
  run: PageRun;
  isReady: boolean;
  files: Workspace;
  args: string;
  /** The caret's line in the files joined, null where nobody knows it. */
  caretLine: number | null;
  /** Another has the machine: a session in the terminal, or a press that builds. */
  isTaken: () => boolean;
  /** Where a program stands that took no other's place. */
  opensAt: () => StandsAt;
  applySeeds: () => void;
  /** Called with what the machine has now, before it is shown. */
  onBuilt: (files: Workspace, args: string) => void;
}

export interface LiveBuild {
  /** The files the run that is drawn is of, where the text has changed since. */
  older: Workspace | null;
  /** The text was tried and does not build, or one before it did not and this
   *  one is not drawn yet. */
  isBroken: boolean;
  /** The hub to show: as it was, while a build takes its place, and with the
   *  mark of a text that does not build. */
  shown: EmulatorState;
  /** A press that goes on from where the program stands. It waits for the press
   *  before it and for a text that is not built yet, and has a mistake marked
   *  wherever the caret is. */
  act: (press: (isVoid: IsVoid) => unknown) => void;
  /** A step, or back where `by` is negative. */
  step: (by: number) => void;
  /** To a step of the run, or to the one that `step` finds once the run is there. */
  goTo: (step: number | (() => number | null)) => void;
  /** Ends the run, and what waits for it. */
  pause: () => void;
  /** Empties the machine, and has the program stand at its start again. */
  restart: (reset: () => void) => void;
}

const isSameArgs = (given: string[], text: string) => {
  const args = parseArgs(text);
  return given.length === args.length && given.every((arg, i) => arg === args[i]);
};

/** The input less what the program's own seeds are, which it has again already. */
function afterSeeds(given: readonly InputPart[], seeds: readonly InputPart[]): InputPart[] {
  let left = seeds.reduce((sum, { text }) => sum + text.length, 0);
  return given.flatMap((part) => {
    const text = part.text.slice(left);
    left = Math.max(0, left - part.text.length);
    return text || part.isEnd ? [{ ...part, text }] : [];
  });
}

/**
 * Builds the program as it is typed, and brings the machine back to the step it
 * stood at. A text that does not build changes nothing but a mark on its line:
 * the machine keeps the program it has, so the next step goes on in the one that
 * is drawn. Nothing of what the machine shows on its way is seen.
 */
export function useLiveBuild(params: LiveBuildParams): LiveBuild {
  const { emu, run, isReady, files, args, caretLine } = params;
  const { program } = emu;

  // What was typed when the program came. The terminal's has files of its own,
  // and a check runs with args of its own: neither is out of date for that.
  const [came, setCame] = useState({ program, files, args });
  if (came.program !== program) setCame({ program, files, args });
  const drawn = program?.forTool ? came.files : (program?.workspace ?? null);
  const isOfText =
    program !== null &&
    drawn !== null &&
    sameWorkspace(drawn, files) &&
    (program.forTool || came.args === args || isSameArgs(program.args, args));

  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [said, setSaid] = useState<Refusal | null>(null);
  // Typed back to what the machine has.
  if (refusal && isOfText) setRefusal(null);
  const wrongLine = refusal?.errors[0]?.line;
  const isAway = caretLine !== null && caretLine !== wrongLine;
  if (said !== refusal && (!refusal || isAway || said?.errors[0]?.line === wrongLine)) setSaid(refusal);
  useEffect(() => {
    if (!refusal) return;
    const id = setTimeout(() => setSaid(refusal), STILL_MS - PAUSE_MS);
    return () => clearTimeout(id);
    // Each key starts it again.
  }, [refusal, files.main, files.extras]);

  // The program a restart emptied the machine of. It comes back where the text does not build.
  const [again, setAgain] = useState<AssembledProgram | null>(null);
  const isRefused = refusal !== null && sameWorkspace(refusal.files, files);
  // The terminal's program stays until the student runs the page's.
  const isDue =
    isReady &&
    !emu.isRunning &&
    (program === null ? !isRefused || again !== null : !isOfText && !program.forTool && !isRefused);

  // Shown in place of the hub while a build is on its way, as broken as it was.
  const [held, setHeld] = useState<{ hub: EmulatorState; isBroken: boolean } | null>(null);
  const now = { ...params, program, isDue, isHeld: held !== null, refusal, again, isRefused };
  const latest = useRef(now);
  useLayoutEffect(() => {
    latest.current = now;
  });

  const build = useCallback(async () => {
    if (!latest.current.isDue) return;
    // Another's build may make this one needless, and says where the program stands.
    await run.known(() => false);
    const { emuRef, files, args, again, isRefused, opensAt, applySeeds, onBuilt, isDue, isTaken } = latest.current;
    if (!isDue || isTaken()) return;
    const typed = { source: combineSources(files.main, files.extras), args: parseArgs(args), workspace: files };
    const next = isRefused && again ? again : typed;
    if (next === typed) {
      const isReplaced = emuRef.current.watchMachine();
      const tried = hasAssemblableContent(typed.source) ? await emuRef.current.tryBuild(typed.source, false) : null;
      if (isReplaced() || !latest.current.isDue || !sameWorkspace(files, latest.current.files)) return;
      if (!tried?.success) {
        setRefusal({ files, errors: tried ? readRefusal(tried, files).errors : [] });
        return;
      }
    }
    const { program, inputParts, assembleTyped, pushStdin, closeStdin, watchMachine } = emuRef.current;
    const stood = run.hold();
    const isVoid = run.presses.watch();
    const standsAt = program ? stood : opensAt();
    const given = program ? inputParts() : [];
    setHeld({ hub: emuRef.current, isBroken: latest.current.refusal !== null });
    try {
      if (!(await assembleTyped(next.source, next.args, next.workspace))) return;
      const isReplaced = watchMachine();
      applySeeds();
      for (const { text, isTyped, isEnd } of afterSeeds(given, inputParts())) {
        if (isEnd) closeStdin();
        else pushStdin(text, isTyped);
      }
      await run.comeBack(standsAt, () => isReplaced() || isVoid());
      if (isReplaced()) return;
      onBuilt(next.workspace, args);
      if (next === typed) setRefusal(null);
      setAgain(null);
    } finally {
      // The panels first: the sheet follows in the same frame.
      flushSync(() => setHeld(null));
      run.release();
      if (again) void run.goTo(0, isVoid);
    }
  }, [run]);

  // One at a time, and a press waits for those before it.
  const flight = useRef(Promise.resolve());
  const flush = useCallback(
    () => (flight.current = flight.current.then(build).catch((error: unknown) => console.error("live build", error))),
    [build],
  );
  const isFirst = program === null && (refusal === null || again !== null);
  useEffect(() => {
    if (!isDue) return;
    let id: ReturnType<typeof setTimeout> | null = null;
    // What holds the machine now lets go of it without a word, so it asks again.
    const wait = (ms: number) => {
      id = setTimeout(() => void flush().then(() => id !== null && wait(PAUSE_MS)), ms);
    };
    wait(isFirst ? 0 : PAUSE_MS);
    return () => {
      if (id !== null) clearTimeout(id);
      id = null;
    };
  }, [isDue, isFirst, files.main, files.extras, args, flush]);

  // What a restart holds goes too where a press built the program first.
  const isHolding = isDue || held !== null;
  useEffect(() => {
    if (!isHolding) run.release();
  }, [isHolding, run]);

  const act = useCallback(
    (press: (isVoid: IsVoid) => unknown) => {
      setSaid(latest.current.refusal);
      const isBuilt = () => !latest.current.isDue && !latest.current.isHeld;
      // It acts on what the page shows, which has to be what the press before it came to.
      const wait = async (isVoid: IsVoid) => {
        if (!isBuilt()) await flush();
        await run.seen(isVoid);
        return isVoid() ? undefined : press(isVoid);
      };
      run.presses.follow((isVoid) => (isBuilt() && !latest.current.emuRef.current.isAhead() ? press(isVoid) : wait(isVoid)));
    },
    [flush, run],
  );
  const goTo = useCallback(
    (step: number | (() => number | null), isStep = false) => {
      // Told again for each pixel of a drag.
      if (typeof step === "number" && run.nearest(step) === run.goesTo) return;
      void run.presses.begin(async (isVoid) => {
        if (latest.current.program === null) await flush();
        await run.released(isVoid);
        await run.known(isVoid);
        const to = typeof step === "number" ? step : step();
        if (to !== null && !isVoid()) await run.goTo(to, isVoid, isStep);
      });
    },
    [flush, run],
  );
  const pause = useCallback(() => {
    run.presses.stop();
    latest.current.emuRef.current.pause();
  }, [run]);
  const step = useCallback(
    (by: number) => {
      // From where a jump goes, and not once it is there: a key that is held down would fall behind.
      if (run.goesTo !== null && run.presses.isLast) goTo(run.goesTo + by, true);
      else act((isVoid) => run.step(by, isVoid));
    },
    [act, goTo, run],
  );
  const restart = useCallback(
    (reset: () => void) => {
      const { program } = latest.current.emu;
      // What is drawn stays until the run stands at its start.
      if (program && !program.forTool && !latest.current.isTaken()) {
        run.hold();
        setAgain(program);
      }
      reset();
    },
    [run],
  );

  const hub = held?.hub ?? emu;
  const shown = useMemo(() => {
    // An alert of a text that has changed since goes, and this one's is the mark.
    const isOld = hub.errorsIn !== null && (isOfText || (said !== null && hub.assemblyErrors[0]?.message !== said.errors[0]?.message));
    if (!said && !isOld) return hub;
    return { ...hub, assemblyErrors: said?.errors ?? [], errorsIn: said?.files ?? null, error: isOld ? null : hub.error };
  }, [hub, said, isOfText]);
  const older = held ? (held.hub.program?.workspace ?? null) : isOfText ? null : drawn;
  return { older, isBroken: held ? held.isBroken : refusal !== null, shown, act, step, goTo, pause, restart };
}
