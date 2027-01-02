"use client";

import { Fragment, useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { RegisterLook } from "@/components/panels/RegisterPanel";
import { ChipBox, RegisterName } from "@/components/panels/RegisterRow";
import { Segmented } from "@/components/ui/Segmented";
import type { EmulatorState, RegView } from "@/lib/emulator/emulator-state";
import { compactHex, integerReading } from "@/lib/emulator/register-format";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import type { DrawnProgram, PageRun } from "@/lib/playground/page-run";
import type { RegisterRow } from "@/lib/run-words/registers";
import type { RunTrace } from "@/lib/run-words/trace";

const ALL_KEY = "aarch64-playground:regfile-all";

type Machine = Pick<EmulatorState, "registers" | "fpRegisters" | "sp" | "pc" | "isHalted" | "isRunning" | "programLoaded" | "lineLabel">;

/** A recording's place: the run, and the step's index in it, -1 before the first. */
interface At {
  lib: DrawnProgram;
  trace: RunTrace;
  i: number;
}

/** Where the recording has the machine, kept while a step is on its way to its
 *  drawing. `isLive` while the machine goes where the recording is not yet. */
function usePlace(run: PageRun, isRunning: boolean): { at: At | null; isLive: boolean } {
  const lib = useSyncExternalStore(run.subscribe, () => run.read().lib, () => null);
  const trace = useSyncExternalStore(run.subscribe, () => run.read().run, () => null);
  const step = useSyncExternalStore(run.subscribe, () => run.read().step, () => null);
  const isUnderWay = useSyncExternalStore(run.subscribe, () => run.read().isUnderWay, () => false);
  const now: At | null = lib && trace && step !== null ? { lib, trace, i: step - 1 - trace.recording.first } : null;
  const [kept, setKept] = useState(now);
  if (now && (kept?.trace !== now.trace || kept.i !== now.i)) setKept(now);
  // A program in the terminal is recorded only up to where it took it over, so
  // nobody knows what it uses after that. A program that is gone has no run.
  const isKnown = trace !== null && (step !== null || trace.recording.end !== "terminal");
  return { at: isKnown ? kept : null, isLive: now === null && (isRunning || !isUnderWay) };
}

/**
 * The registers' "In use" for a page that has the run: the switch, the names
 * the program gives its registers, and the list. Where no run is recorded the
 * panel lists the whole file.
 */
export function useRegistersInUse(run: PageRun, machine: Machine) {
  const [showsAll, setShowsAll] = usePersistedFlag(ALL_KEY);
  const { registers, fpRegisters, sp, pc, isHalted, isRunning, programLoaded, lineLabel } = machine;
  const { at, isLive } = usePlace(run, isRunning);
  // A run that goes on is at no step: it has the rows that its end will have.
  const isOnItsWay = isLive && isRunning;
  const groups = useMemo(() => {
    if (!at) return null;
    const i = isOnItsWay ? at.trace.count - 1 : at.i;
    return { x: at.lib.registerGroups(at.trace, i, "x"), d: at.lib.registerGroups(at.trace, i, "d") };
  }, [at, isOnItsWay]);
  const room = useMemo(() => (at ? at.lib.listRoom(at.trace) : undefined), [at]);
  const place = programLoaded && !isHalted ? lineLabel(pc) : null;

  const jobs = useMemo(() => {
    const names: Record<string, string> = {};
    for (const { rows } of groups?.x ?? []) for (const { name, register } of rows) if (name && register < 29) names[`x${register}`] = name;
    if (place) names.pc = place;
    return names;
  }, [groups, place]);

  // Where the machine is ahead of the recording nobody knows what made a value,
  // and the width the program uses the register in says what it may be.
  const addresses = useMemo(() => {
    const rows = groups?.x.flatMap((group) => group.rows);
    return rows && new Set(rows.filter(({ isAddress, plain }) => (isLive ? plain.startsWith("x") : isAddress)).map(({ register }) => register));
  }, [groups, isLive]);

  // The panel is drawn again only where one of these changes, and not for the memory that a step reads.
  const rows = useCallback((look: RegisterLook): ReactNode => {
    const shown = groups?.[look.view === "x" ? "x" : "d"] ?? [];
    if (shown.length === 0) return <p className="mt-2 text-button text-soft">The program has not used one of these yet.</p>;
    if (look.view === "v") return shown.flatMap((group) => group.rows.map(({ register }) => look.vectorRow(register - 32)));
    return shown.map(({ title, rows }) => (
      <Fragment key={title}>
        <h3 className="regs-title">{title}</h3>
        <ul className="regs-used">
          {rows.map((row) => (
            <UsedRow key={row.register} row={row} look={look} live={isLive ? liveBits({ registers, fpRegisters, sp }, row.register) : null} />
          ))}
          {title === "Frame" && place && (
            <li data-reg="pc" title={`pc: ${compactHex(pc.toString(16))}`} className="reg">
              <b>pc</b>
              <small />
              <span className="reg-value">{place}</span>
            </li>
          )}
        </ul>
      </Fragment>
    ));
  }, [groups, isLive, place, pc, registers, fpRegisters, sp]);
  const choice = useCallback(
    (view: RegView) => (
      <Segmented
        label="which registers"
        options={[
          { value: "used", label: "In use", title: "The registers that this program uses" },
          view === "x"
            ? { value: "all", label: "All 31", title: "Every register, with sp and pc" }
            : { value: "all", label: "All 32", title: "Every register of the file" },
        ]}
        value={showsAll ? "all" : "used"}
        onChange={(which) => setShowsAll(which === "all")}
      />
    ),
    [showsAll, setShowsAll],
  );

  return {
    jobs,
    addresses,
    room: showsAll ? undefined : room,
    rows: groups && !showsAll ? rows : undefined,
    // The report over the registers says the step, and so what it wrote.
    isTold: at !== null && !isLive,
    choice,
  };
}

function liveBits({ registers, fpRegisters, sp }: Pick<Machine, "registers" | "fpRegisters" | "sp">, register: number): string {
  return register === 31 ? sp : register < 31 ? registers[register] : fpRegisters[register - 32];
}

interface UsedRowProps {
  row: RegisterRow;
  look: RegisterLook;
  /** All the register's bits as the machine has them now, where the recording does not have the step. */
  live: string | null;
}

function UsedRow({ row, look, live }: UsedRowProps) {
  const { register, plain, name } = row;
  const isFloat = register > 31;
  const width = /^[ws]/.test(plain) ? 32 : 64;
  const bits = BigInt.asUintN(64, live ? BigInt(live) : row.bits);
  const hex = (value: bigint) => `0x${BigInt.asUintN(width, value).toString(16)}`;
  const isLost = !live && row.isLost;
  const hasChanged = !live && row.hasChanged;
  const chip = look.chips?.[register];

  const decimal = (held: bigint) =>
    (isFloat ? look.fpText(register - 32, `0x${held.toString(16)}`) : integerReading(BigInt.asUintN(width, held), width).signed).replaceAll("-", "\u2212");

  let { value, was } = row;
  if (!isLost) {
    if (!look.isDec) [value, was] = [hex(bits), hex(row.wasBits)];
    else if (isFloat) [value, was] = [decimal(bits), decimal(BigInt.asUintN(64, row.wasBits))];
    else if (live) value = register > 28 ? hex(bits) : decimal(bits);
  }

  const full = `${isFloat ? "d" : register === 31 ? "sp" : "x"}${register === 31 ? "" : register % 32}`;
  const { unsigned } = integerReading(bits, 64);
  return (
    <li
      data-reg={register}
      title={`${full}: 0x${bits.toString(16).padStart(16, "0")}${unsigned && !isFloat && !isLost ? `, ${unsigned} unsigned` : ""}`}
      className={`reg ${hasChanged ? "reg-now" : ""}`}
    >
      <RegisterName name={name ?? plain} notPutBack={look.leftovers.includes(register)} />
      <small>{name && plain}</small>
      <span className={`reg-value ${isLost ? "reg-lost" : ""} ${chip ? "flex w-full gap-1.5" : ""}`}>
        {chip && <ChipBox isLast>{chip}</ChipBox>}
        {hasChanged && !row.wasLost && !isLost && (
          <>
            {/* A slot and two addresses are more than a row has room for. */}
            <del className={chip ? "sr-only" : ""}>
              <span className="sr-only">was </span>
              {was}
            </del>
            {/* The space stands outside the hidden word: WebKit drops one at its end. */}
            <span className="sr-only">, now</span>{" "}
          </>
        )}
        <span data-value="">{value}</span>
      </span>
    </li>
  );
}
