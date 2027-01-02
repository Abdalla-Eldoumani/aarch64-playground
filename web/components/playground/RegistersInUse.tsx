"use client";

import { Fragment, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import type { RegisterLook } from "@/components/panels/RegisterPanel";
import { RegisterName } from "@/components/panels/RegisterRow";
import { Segmented } from "@/components/ui/Segmented";
import type { EmulatorState } from "@/lib/emulator/emulator-state";
import { compactHex, fpRegisterText, integerReading, parseBits } from "@/lib/emulator/register-format";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import type { DrawnProgram, PageRun } from "@/lib/playground/page-run";
import type { RegisterRow } from "@/lib/run-words/registers";
import type { RunTrace } from "@/lib/run-words/trace";

const ALL_KEY = "aarch64-playground:regfile-all";

type Machine = Pick<EmulatorState, "registers" | "fpRegisters" | "sp" | "pc" | "isHalted" | "programLoaded" | "lineLabel">;

/** A recording's place: the run, and the step's index in it, -1 before the first. */
interface At {
  lib: DrawnProgram;
  trace: RunTrace;
  i: number;
}

/** Where the recording has the machine, kept while a run is on its way to its
 *  drawing. `isLive` while the machine goes where the recording is not yet. */
function usePlace(run: PageRun): { at: At | null; isLive: boolean } {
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
  return { at: isKnown ? kept : null, isLive: now === null && !isUnderWay };
}

/**
 * The registers' "In use" for a page that has the run: the switch, the names
 * the program gives its registers, and the list. Where no run is recorded the
 * panel lists the whole file.
 */
export function useRegistersInUse(run: PageRun, machine: Machine) {
  const [showsAll, setShowsAll] = usePersistedFlag(ALL_KEY);
  const { at, isLive } = usePlace(run);
  const groups = useMemo(() => at && { x: at.lib.registerGroups(at.trace, at.i, "x"), d: at.lib.registerGroups(at.trace, at.i, "d") }, [at]);
  const { pc, isHalted, programLoaded, lineLabel } = machine;
  const place = programLoaded && !isHalted ? lineLabel(pc) : null;

  const jobs = useMemo(() => {
    const names: Record<string, string> = {};
    for (const { rows } of groups?.x ?? []) for (const { name, register } of rows) if (name && register < 29) names[`x${register}`] = name;
    if (place) names.pc = place;
    return names;
  }, [groups, place]);

  const rows = (look: RegisterLook): ReactNode => {
    const { [look.view === "x" ? "x" : "d"]: shown } = groups!;
    if (shown.length === 0) return <p className="mt-2 text-button text-soft">The program has not used one of these yet.</p>;
    if (look.view === "v") return shown.flatMap((group) => group.rows.map(({ register }) => look.vectorRow(register - 32)));
    return shown.map(({ title, rows }) => (
      <Fragment key={title}>
        <h3 className="regs-title">{title}</h3>
        <ul className="regs-used">
          {rows.map((row) => (
            <UsedRow key={row.register} row={row} look={look} live={isLive ? liveBits(machine, row.register) : null} />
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
  };

  return {
    jobs,
    rows: groups && !showsAll ? rows : undefined,
    choice: (
      <Segmented
        label="which registers"
        options={[
          { value: "used", label: "In use", title: "The registers that this program uses" },
          { value: "all", label: "All 31", title: "Every register, with sp and pc" },
        ]}
        value={showsAll ? "all" : "used"}
        onChange={(which) => setShowsAll(which === "all")}
      />
    ),
  };
}

function liveBits({ registers, fpRegisters, sp }: Machine, register: number): string {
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

  let { value } = row;
  if (isLost) value = row.value;
  else if (!look.isDec) value = hex(bits);
  else if (live && isFloat) value = fpRegisterText(live, width === 64);
  else if (live) value = register > 28 ? hex(bits) : integerReading(parseBits(live, 64) & ((1n << BigInt(width)) - 1n), width).signed;

  // As the recording writes it.
  if (live && look.isDec) value = value.replaceAll("-", "\u2212");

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
      <span className={`reg-value ${isLost ? "reg-lost" : ""}`}>
        {hasChanged && !row.wasLost && !isLost && (
          <>
            <del>
              <span className="sr-only">was </span>
              {look.isDec ? row.was : hex(row.wasBits)}
            </del>
            {/* The space stands outside the hidden word: WebKit drops one at its end. */}
            <span className="sr-only">, now</span>{" "}
          </>
        )}
        <span data-value="">{chip ?? value}</span>
      </span>
    </li>
  );
}
