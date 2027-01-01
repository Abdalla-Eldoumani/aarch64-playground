"use client";

import { useCallback, useRef, useState, type RefObject } from "react";
import type { StateSnapshot } from "@/lib/worker/protocol";

export interface CpuView {
  registers: string[];
  sp: string;
  pc: number;
  nzcv: number;
  changedRegs: Set<number>;
  fpRegisters: string[];
  changedFpRegs: Set<number>;
  /** The full 128-bit file behind the v-view; [] on a wasm build without it. */
  vectorRegisters: string[];
  currentLine: number | null;
  /** The last snapshot's pc, for a callback that runs before a render. */
  pcRef: RefObject<number>;
  /** Apply a snapshot's register file to the view, returning the pc as a
   *  number so the caller can resolve it to a source line. */
  applyRegisters: (snap: StateSnapshot) => number;
  setCurrentLine: (line: number | null) => void;
}

/**
 * The register view before a machine exists. Exported so the embed's
 * placeholder paints the same values and the register grid does not shift
 * when the emulator loads.
 */
export const IDLE_CPU_VIEW = {
  registers: Array<string>(31).fill("0x0000000000000000"),
  sp: "0x0000000080000000",
  pc: 0x400000,
  nzcv: 0,
};

/** The register view, as the last snapshot has it. */
export function useCpuView(): CpuView {
  const [registers, setRegisters] = useState<string[]>(
    () => [...IDLE_CPU_VIEW.registers],
  );
  const [sp, setSp] = useState(IDLE_CPU_VIEW.sp);
  const [pc, setPc] = useState(IDLE_CPU_VIEW.pc);
  const [nzcv, setNzcv] = useState(IDLE_CPU_VIEW.nzcv);
  const [changedRegs, setChangedRegs] = useState<Set<number>>(new Set());
  const [fpRegisters, setFpRegisters] = useState<string[]>([]);
  const [changedFpRegs, setChangedFpRegs] = useState<Set<number>>(new Set());
  const [vectorRegisters, setVectorRegisters] = useState<string[]>([]);
  const [currentLine, setCurrentLine] = useState<number | null>(null);

  const pcRef = useRef(0);

  const applyRegisters = useCallback((snap: StateSnapshot): number => {
    setRegisters(snap.registers);
    setSp(snap.sp);
    const pcNum = Number(BigInt(snap.pc));
    setPc(pcNum);
    setNzcv(snap.nzcv);
    setChangedRegs(new Set(snap.changedRegs));
    setFpRegisters(snap.fpRegisters);
    setChangedFpRegs(new Set(snap.changedFpRegs));
    setVectorRegisters(snap.vectorRegisters);
    pcRef.current = pcNum;
    return pcNum;
  }, []);

  return {
    registers,
    sp,
    pc,
    nzcv,
    changedRegs,
    fpRegisters,
    changedFpRegs,
    vectorRegisters,
    currentLine,
    pcRef,
    applyRegisters,
    setCurrentLine,
  };
}
