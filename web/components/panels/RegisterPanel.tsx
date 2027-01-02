"use client";

import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useZoom } from "@/lib/hooks/use-zoom";
import { formatWord64 } from "@/lib/emulator/format-hex";
import { CLOBBER_HEX, isCallLeftover } from "@/lib/emulator/clobber-note";
import { calleeLeftovers, type FrameLayoutPayload } from "@/lib/emulator/frame-data";
import type { RegView } from "@/lib/emulator/emulator-state";
import {
  compactHex,
  fpRegisterText,
  integerReading,
  laneText,
  parseBits,
} from "@/lib/emulator/register-format";
import { sliceLanes, upperHalfMoved } from "@/lib/emulator/vector-lanes";
import { safeGetItem, safeSetItem } from "@/lib/playground/safe-storage";
import { usePersistedFlag } from "@/lib/hooks/use-stored-setting";
import { Segmented } from "@/components/ui/Segmented";
import { ZoomControl } from "@/components/ui/ZoomControl";
import type { ListRoom } from "@/lib/run-words/registers";
import { RegisterRow } from "@/components/panels/RegisterRow";
import { DRegisterRow } from "@/components/panels/DRegisterRow";
import { VRegisterRow } from "@/components/panels/VRegisterRow";
import { hostPane, prefersReducedMotion, revealRows } from "@/components/panels/reveal-rows";
import { INITIAL_VIEW, reduceView } from "@/components/panels/register-view-state";
import { PointerContext } from "@/components/panels/slot-pointer";
import {
  ARRANGEMENTS,
  ARRANGEMENT_IDS,
  FOLLOW_KEY,
  HEX_KEY,
  parseView,
  usePersistedArrangement,
  V_DEC_KEY,
  VIEW_KEY,
  X_DEC_KEY,
} from "@/components/panels/register-panel-settings";

/** What a host's own list of registers is drawn with: the panel's choices, and
 *  what it knows of each register. */
export interface RegisterLook {
  view: RegView;
  isDec: boolean;
  /** A chip for each x register that points into a frame. */
  chips: readonly ReactNode[] | null;
  /** The x registers that a returning call left changed. */
  leftovers: readonly number[];
  /** A d register's decimal, as the whole file reads it. */
  fpText: (index: number, bits: string) => string;
  /** The panel's row of a v register. */
  vectorRow: (index: number) => ReactNode;
}

interface RegisterPanelProps {
  /** What the program or the host calls a register, by its name here: over the
   *  calling convention's word for it. */
  jobs?: Readonly<Record<string, string>>;
  /** The host's choice of which registers are listed. Values open in decimal beside it. */
  choice?: (view: RegView) => ReactNode;
  /** The host's own list, in place of the whole file. */
  rows?: (look: RegisterLook) => ReactNode;
  /** How long that list gets, which its host knows from the start. */
  room?: ListRoom;
  /** The x registers that hold an address, where the host knows. */
  addresses?: ReadonlySet<number>;
  /** The host says each write in words, so the panel says none. */
  isTold?: boolean;
  /** The file to open on, read at mount, from a host that knows what its
   *  program writes; left out, the student's last choice is used. */
  openOn?: RegView;
  registers: string[];
  changedRegs: Set<number>;
  /** d0-d31 raw bit patterns; [] hides the d-view (older WASM). */
  fpRegisters?: string[];
  changedFpRegs?: ReadonlySet<number>;
  /** v0-v31 as "0x" + 32 hex digits; [] hides the v-view (older WASM). */
  vectorRegisters?: string[];
  sp: string;
  pc: number;
  nzcv: number;
  /** The hub's call stack numbers: x19 to x28 a returning call left changed
   *  get the quiet mark. */
  frames?: readonly number[] | null;
  /** The last assemble's frame layout, which names the slots a register's
   *  pointer chip points to. */
  frameLayout?: FrameLayoutPayload | null;
  /** Full source text and the line the CPU is on, read only to tell a write
   *  through a v/q spelling from one through a d/s spelling: the register file
   *  is the same, the reading the student asked for is not. `currentLine` is
   *  the NEXT instruction, so the panel keeps the previous snapshot's line to
   *  read the one that actually executed. */
  source?: string;
  currentLine?: number | null;
  /** A run is streaming snapshots. The list holds still and says nothing
   *  until it stops, then follows what the snapshot it stopped on wrote. */
  running?: boolean;
  /** The label's heading level, one below the host's own section heading, so
   *  an embedded panel reads as part of that section rather than a sibling. */
  headingLevel?: 2 | 3 | 4;
  /** The program was built with the typing: its last write is shown, and not
   *  followed or said until the student acts on it. */
  isQuiet?: boolean;
  /** Told how high the panel would be with all its rows in sight, by `room`
   *  where there is one: for a new program, and as the reader changes the list. */
  onHeight?: (height: number) => void;
}

// nzcv packs N at bit 3, Z at bit 2, C at bit 1, V at bit 0 (see the
// emulator's NzcvFlags::pack).
const FLAGS = [
  ["N", "negative"],
  ["Z", "zero"],
  ["C", "carry"],
  ["V", "overflow"],
];

/** How long a scroll by the student holds the list still. */
const USER_SCROLL_HOLD_MS = 5000;

/** How long after a follow the list still re-shows the write when its box
 *  or the host's pane changes height. */
const SETTLE_MS = 1000;

const DEC_HEX = [
  { value: "dec", label: "dec" },
  { value: "hex", label: "hex" },
];

/** A view's name for a screen reader: its button says the letter. */
const VIEW_LABELS: Record<RegView, string> = {
  x: "x0–x30",
  d: "d0–d31",
  v: "v0–v31",
};

/** One line of orientation per view: which registers these are, and how the
 *  three files overlap. The control points at it with aria-describedby, and
 *  each cell shows it on hover. */
const VIEW_HELP: Record<RegView, string> = {
  x: "x0–x30 are the integer registers.",
  d: "d0–d31 are the low 64 bits of the floating-point registers, and s0–s31 the low 32.",
  v: "v0–v31 are the full 128-bit vector registers, and q0–q31 is the same 128 bits named as a scalar.",
};

/**
 * The letter the destination register was written with (`ldr q0`,
 * `mov v0.16b`, `fmov d0`), which comparing bits cannot tell: `ins v0.d[0], x1`
 * moves nothing above bit 63 but names the vector register, and `fmov d0, x1`
 * with a small x1 would otherwise read as an s write's float.
 */
const SPELLED_DEST = /^\s*(?:[A-Za-z_.$][\w.$]*\s*:\s*)?[a-zA-Z][\w.]*\s+([vqd])\d{1,2}\b/;

/** The calling convention's word for a register, as the course's notes have it. */
const ABI_ALIAS: Record<number, string> = {
  0: "arg0",
  1: "arg1",
  2: "arg2",
  3: "arg3",
  4: "arg4",
  5: "arg5",
  6: "arg6",
  7: "arg7",
  8: "ind",
  16: "ip0",
  17: "ip1",
  18: "pr",
  29: "fp",
  30: "lr",
};

/** Stable empty defaults. A fresh `[]` per render would make the previous
 *  vector snapshot differ from the current one on every render, and the panel
 *  would derive its way into a render loop. */
const NO_REGISTERS: string[] = [];
const NO_CHANGES: ReadonlySet<number> = new Set<number>();

const ZERO_VECTOR = /^0x0+$/;

/** The registers a library call may change, x0 to x18: the ones its marker
 *  can be sitting in. */
const CALLER_SAVED_X = 19;

/** At most this many writes are named; the rest are counted. */
const SPOKEN_WRITES = 3;

/** The pointer chips ride in the frames chunk, fetched the first time a host
 *  that can show the stack hands a panel a call stack; later panels reuse it. */
let chipsModule: typeof import("@/components/panels/PointerChips") | null = null;

function joinSpeech(parts: string[]): string {
  if (parts.length <= SPOKEN_WRITES) return parts.join(", ");
  const more = parts.length - SPOKEN_WRITES;
  return `${parts.slice(0, SPOKEN_WRITES).join(", ")}, and ${more} more`;
}

/** Not drawn again for what it does not show: a step has its host drawn three times. */
export const RegisterPanel = memo(function RegisterPanel({
  jobs,
  choice,
  rows,
  room,
  addresses,
  isTold = false,
  openOn,
  registers,
  changedRegs,
  fpRegisters = NO_REGISTERS,
  changedFpRegs = NO_CHANGES,
  vectorRegisters = NO_REGISTERS,
  sp,
  pc,
  nzcv,
  frames = null,
  frameLayout = null,
  source,
  currentLine = null,
  running = false,
  headingLevel = 2,
  isQuiet = false,
  onHeight,
}: RegisterPanelProps) {
  const Heading = `h${headingLevel}` as const;
  // Each view exists only when the loaded WASM exposes its register file.
  const hasFp = fpRegisters.length === 32;
  const hasVec = vectorRegisters.length === 32;

  const [viewState, dispatchView] = useReducer(reduceView, INITIAL_VIEW);
  useEffect(() => {
    const stored = openOn ?? parseView(safeGetItem(VIEW_KEY));
    if (stored != null) dispatchView({ kind: "show", view: stored });
    // openOn is a hint for the first view, not a setting to track.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const { flagged, pending, doubles } = viewState;
  const view: RegView =
    (viewState.view === "d" && !hasFp) || (viewState.view === "v" && !hasVec)
      ? "x"
      : viewState.view;

  const [xDec, setXDec] = usePersistedFlag(X_DEC_KEY, choice !== undefined);
  const [hexMode, setHexMode] = usePersistedFlag(HEX_KEY);
  const [vDec, setVDec] = usePersistedFlag(V_DEC_KEY);
  const [follow, setFollow] = usePersistedFlag(FOLLOW_KEY, true);

  const [arrangementId, setArrangementId] = usePersistedArrangement();
  const arrangement = ARRANGEMENTS[arrangementId];

  // The machine's own count of its steps, the first of the call stack's numbers.
  const step = frames?.[0] ?? 0;
  // The previous snapshot, kept by adjusting state during render. The wasm
  // does not say which lanes a write touched, so the vector diff does, and
  // shows whether bits above 63 moved. `currentLine` is where pc points after
  // the step, so the line that ran is the one the previous snapshot was on.
  // After a run that is the run's first line; upperMoved still catches a v write.
  const [snapPair, setSnapPair] = useState({
    cur: vectorRegisters,
    prev: vectorRegisters,
    line: currentLine,
    prevLine: currentLine,
    step,
    isNext: true,
  });
  if (snapPair.cur !== vectorRegisters) {
    // Every load and reset starts the machine with a zeroed vector file and
    // no write reported. That is a new program, not an instruction, so the
    // diff starts over from it: otherwise clearing a library call's
    // leftovers reads as 32 vector writes.
    const newMachine =
      changedRegs.size === 0 &&
      changedFpRegs.size === 0 &&
      vectorRegisters.every((bits) => ZERO_VECTOR.test(bits));
    setSnapPair({
      cur: vectorRegisters,
      prev: newMachine ? vectorRegisters : snapPair.cur,
      line: currentLine,
      prevLine: snapPair.line,
      step,
      isNext: step === snapPair.step + 1 || !frames,
    });
  }
  const fresh = snapPair.cur === vectorRegisters;
  const prevVectors = fresh ? snapPair.prev : snapPair.cur;
  const executedLine = fresh ? snapPair.prevLine : snapPair.line;

  const changedVecRegs = useMemo(() => {
    const out = new Set<number>();
    if (prevVectors.length !== vectorRegisters.length) return out;
    vectorRegisters.forEach((bits, i) => {
      if (bits !== prevVectors[i]) out.add(i);
    });
    return out;
  }, [vectorRegisters, prevVectors]);

  // A library call leaves its pattern in every caller-saved vector register:
  // the call's doing, not a write for the view to follow.
  const followedVecRegs = useMemo(() => {
    const out = new Set<number>();
    for (const i of new Set([...changedVecRegs, ...changedFpRegs])) {
      if (!isCallLeftover(i, prevVectors[i], vectorRegisters[i])) out.add(i);
    }
    return out;
  }, [changedVecRegs, changedFpRegs, prevVectors, vectorRegisters]);

  const upperMoved = useMemo(() => {
    for (const i of changedVecRegs) {
      if (followedVecRegs.has(i) && upperHalfMoved(prevVectors[i], vectorRegisters[i])) return true;
    }
    return false;
  }, [changedVecRegs, followedVecRegs, prevVectors, vectorRegisters]);

  const spelledDest = useMemo(() => {
    if (executedLine == null || !source) return null;
    return SPELLED_DEST.exec(source.split("\n")[executedLine - 1] ?? "")?.[1] ?? null;
  }, [source, executedLine]);
  const vSpelledDest = spelledDest === "v" || spelledDest === "q";

  // Reads what this write touched; reduceView decides what to do about it.
  // Only a new write (a fresh change set) runs it, and the flags and view are
  // read as they stand then: a click holds until the next write, and a format
  // click neither re-speaks nor re-scrolls.
  const followWrite = useEffectEvent(
    (xChanged: ReadonlySet<number>, vecChanged: ReadonlySet<number>, arrived: boolean) => {
      // A d write reaches bits 63:0 and no further; anything above that, or a
      // destination the student spelled v or q, is a vector write.
      const vecClass: RegView = hasVec && (upperMoved || vSpelledDest) ? "v" : "d";
      const touched: RegView[] = [];
      if (xChanged.size > 0) touched.push("x");
      if (vecChanged.size > 0) touched.push(vecClass);
      const usable = touched.filter(
        (t) => t === "x" || (t === "d" && hasFp) || (t === "v" && hasVec),
      );
      // Stored only once this panel has followed an earlier snapshot while idle.
      if (follow && arrived && usable.length === 1) safeSetItem(VIEW_KEY, usable[0]);

      const xRows = [...xChanged].sort((a, b) => a - b);
      const vecRows = [...vecChanged].sort((a, b) => a - b);
      const speech: string[] = [];
      for (const i of xRows) {
        const hex = i === 31 ? sp : registers[i];
        if (hex == null) continue;
        const value =
          xDec && i !== 31 ? integerReading(parseBits(hex, 64), 64).signed : compactHex(hex);
        speech.push(`${i === 31 ? "sp" : `x${i}`} = ${value}`);
      }
      for (const i of vecRows) {
        if (vecClass === "v" && vectorRegisters[i] != null) {
          const lanes = sliceLanes(vectorRegisters[i], arrangement.width).map(
            (lane) => laneText(lane.hex, arrangement, vDec).primary,
          );
          const said = lanes.every((lane) => lane === lanes[0])
            ? `${lanes.length} lanes of ${lanes[0]}`
            : `lanes from 0: ${lanes.join(", ")}`;
          speech.push(`v${i} = ${said}`);
        } else if (fpRegisters[i] != null) {
          const bits = fpRegisters[i];
          // This write's own spelling decides; an unreported change keeps
          // the reading the register last had.
          const asDouble = changedFpRegs.has(i) ? spelledDest === "d" : doubles.has(i);
          speech.push(
            `d${i} = ${hexMode ? compactHex(bits) : fpRegisterText(bits, asDouble)}`,
          );
        }
      }

      dispatchView({
        kind: "follow",
        touched: usable,
        move: follow,
        rows: { x: xRows, d: vecRows, v: vecRows },
        speech: joinSpeech(speech),
        fpWritten: [...changedFpRegs],
        dSpelled: spelledDest === "d",
      });
    },
  );
  // A run is followed once, from the snapshot it stops on: what it streamed
  // on the way is stale by then. A stop that brought no snapshot of its own
  // finds the one from before the run already followed, and repeats nothing.
  const followedSnap = useRef<readonly [ReadonlySet<number>, ReadonlySet<number>] | null>(null);
  useEffect(() => {
    if (running) {
      dispatchView({ kind: "run" });
      return;
    }
    if (isQuiet) return;
    const last = followedSnap.current;
    if (last?.[0] === changedRegs && last[1] === followedVecRegs) return;
    followedSnap.current = [changedRegs, followedVecRegs];
    followWrite(changedRegs, followedVecRegs, last !== null);
  }, [changedRegs, followedVecRegs, running, isQuiet]);

  const pickView = useCallback((next: RegView) => {
    dispatchView({ kind: "show", view: next });
    safeSetItem(VIEW_KEY, next);
  }, []);

  const bodyRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<HTMLDivElement>(null);
  const userScrolledAt = useRef(-Infinity);
  const followedId = useRef(0);

  // The student's own scroll, told apart from the list's by intent (a wheel,
  // a drag, a scroll key, a press on the scrollbar) rather than by scroll
  // events: a view switch that shortens the list moves scrollTop too.
  const markUserScroll = useCallback(() => {
    userScrolledAt.current = Date.now();
  }, []);

  // Bring the write into view once the view it belongs to is on screen. A
  // run holds it until the run stops, so the list does not chase 20 writes a
  // second; the last one is followed then.
  useEffect(() => {
    if (!pending || pending.id === followedId.current || running) return;
    if (pending.view !== view) return;
    followedId.current = pending.id;
    const body = bodyRef.current;
    if (!follow || !body) return;
    if (Date.now() - userScrolledAt.current < USER_SCROLL_HOLD_MS) return;
    const smooth = !prefersReducedMotion();
    const base = pending.view === "x" ? 0 : 32;
    const reveal = () =>
      revealRows(body, pending.rows.map((i) => body.querySelector(`[data-reg="${base + i}"]`)).filter((row) => row != null), smooth);
    reveal();
    if (pending.rows.length === 0 || typeof ResizeObserver === "undefined") return;
    // The decode strip above the panel can settle a frame after the step,
    // shrinking the box or the pane under a row just shown.
    const pane = hostPane(body);
    const boxes = pane ? [body, pane] : [body];
    const heights = boxes.map((box) => box.clientHeight);
    const observer = new ResizeObserver(() => {
      if (boxes.every((box, i) => box.clientHeight === heights[i])) return;
      boxes.forEach((box, i) => {
        heights[i] = box.clientHeight;
      });
      if (Date.now() - userScrolledAt.current >= USER_SCROLL_HOLD_MS) reveal();
    });
    for (const box of boxes) observer.observe(box);
    const settled = setTimeout(() => observer.disconnect(), SETTLE_MS);
    return () => {
      clearTimeout(settled);
      observer.disconnect();
    };
  }, [pending, view, running, follow]);

  // Said once per write, and not at all mid-run. A second, identical write
  // would leave the text unchanged and unspoken, so each new write flips a
  // trailing no-break space.
  const speech =
    running || isTold || !pending?.speech ? "" : `${pending.speech}${pending.id % 2 ? "\u00a0" : ""}`;

  const panelRef = useRef<HTMLDivElement>(null);
  const zoom = useZoom("registers", panelRef);

  // Never for a step, so that what stands below stands still while a student
  // steps: a program's list has one length from its first step to its last.
  const isWhole = !rows;
  const measure = useEffectEvent(() => {
    const body = bodyRef.current;
    const last = body?.lastElementChild as HTMLElement | null;
    if (!onHeight || !body || !last) return;
    const { minHeight, paddingTop } = getComputedStyle(body);
    // Where the last row ends: the height that the panel is given does not move it.
    const end = body.offsetTop + (roomRef.current ? parseFloat(paddingTop) + roomRef.current.offsetHeight : last.offsetTop + last.offsetHeight);
    // With the space under the last row, and a pixel for what rounding took.
    onHeight(Math.max(end + 12, body.offsetTop + parseFloat(minHeight)) + 1);
  });
  useLayoutEffect(() => measure(), [room, isWhole, zoom.scale]);
  // The switches over the list go onto more lines in a narrower column.
  useEffect(() => {
    const panel = panelRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    let width = panel.clientWidth;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new ResizeObserver(() => {
      if (panel.clientWidth === width) return;
      width = panel.clientWidth;
      // In a task of its own: inside the observer's call the panes that move are
      // what WebKit reports as a loop.
      clearTimeout(timer);
      timer = setTimeout(() => measure());
    });
    observer.observe(panel);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, []);

  // After printf or scanf the caller-saved registers read 0xdeadbeef... and
  // N, Z and V come up set, which looks like a bug. The marker is the
  // emulator's stand-in for whatever the real library left there, so the
  // panel says so while any x register still holds it.
  const leftovers = useMemo(() => calleeLeftovers(frames), [frames]);

  // A register pointing into a frame gets a chip naming the slot, where the
  // host can show the stack. While a run streams snapshots the chips hold
  // back, as the follow does.
  const point = useContext(PointerContext)?.point;
  const [chips, setChips] = useState(chipsModule);
  const wantsChips = point != null && frames != null;
  useEffect(() => {
    if (!wantsChips || chips) return;
    void import(/* webpackChunkName: "frames" */ "@/components/panels/PointerChips").then((m) => {
      chipsModule = m;
      setChips(m);
    });
  }, [wantsChips, chips]);
  const pointers = useMemo(
    () =>
      chips && point && frames && !running
        ? chips.pointerChips({ frames, frameLayout, registers, sp, pc, addresses, point })
        : null,
    [chips, point, frames, frameLayout, registers, sp, pc, addresses, running],
  );

  const callLeftover = registers
    .slice(0, CALLER_SAVED_X)
    .some((hex) => hex.slice(2).toLowerCase() === CLOBBER_HEX);

  const availableViews = (["x", "d", "v"] as RegView[]).filter(
    (id) => id === "x" || (id === "d" && hasFp) || (id === "v" && hasVec),
  );

  // Each view reads in a base of its own.
  const [formatLabel, isDec, pickDec] = (
    {
      x: ["integer value format", xDec, setXDec],
      d: ["fp value format", !hexMode, (dec: boolean) => setHexMode(!dec)],
      v: ["vector value format", vDec, setVDec],
    } as const
  )[view];

  const vectorRow = (i: number) => (
    <VRegisterRow
      key={i}
      index={i}
      bitsHex={vectorRegisters[i]}
      // After a run or a jump the last snapshot is not what the step found.
      prevBitsHex={snapPair.isNext ? prevVectors[i] : undefined}
      arrangement={arrangement}
      decMode={vDec}
      changed={changedFpRegs.has(i) || (snapPair.isNext && changedVecRegs.has(i))}
    />
  );
  const integerRow = (hex: string, i: number) => {
    const dec = xDec ? integerReading(parseBits(hex, 64), 64) : null;
    return (
      <RegisterRow
        key={i}
        reg={i}
        name={`x${i}`}
        value={dec ? dec.signed : hex}
        hex={hex}
        unsigned={dec?.unsigned}
        alias={jobs?.[`x${i}`] ?? ABI_ALIAS[i]}
        changed={changedRegs.has(i)}
        notPutBack={leftovers.includes(i)}
        chip={pointers?.[i]}
      />
    );
  };

  return (
    <div
      ref={panelRef}
      // `relative` keeps the sr-only text below inside the panel's box.
      className="reg-panel relative flex max-h-full min-h-0 flex-col"
      style={zoom.style}
      // A finger anywhere on the panel may be dragging the host's pane.
      onTouchMove={markUserScroll}
    >
      <div className="shrink-0 px-3.5 pt-2 min-[1181px]:px-[18px]">
        <div className="flex items-center justify-between">
          <Heading className="text-body font-semibold leading-[30px] text-ink">Registers</Heading>
          <ZoomControl
            scale={zoom.scale}
            onZoomIn={zoom.zoomIn}
            onZoomOut={zoom.zoomOut}
            onReset={zoom.reset}
          />
        </div>
        <div className="mb-1.5 mt-0.5 flex flex-wrap items-center gap-1.5">
          {choice?.(view)}
          {hasFp ? (
            <Segmented
              label="register view"
              describedBy="regfile-view-help"
              options={availableViews.map((id) => ({
                value: id,
                title: VIEW_HELP[id],
                // Another class wrote while the student was reading this one:
                // a dot for sight, and the word, which holds the visible
                // label, for a reader who never sees it.
                ariaLabel: flagged.has(id) ? `${VIEW_LABELS[id]} changed` : VIEW_LABELS[id],
                label: (
                  <>
                    {id}
                    {flagged.has(id) && <span aria-hidden="true" className="ml-1 inline-block h-1 w-1 bg-pen align-middle" />}
                  </>
                ),
              }))}
              value={view}
              onChange={pickView}
            />
          ) : null}
          <Segmented
            label={formatLabel}
            options={DEC_HEX}
            value={isDec ? "dec" : "hex"}
            onChange={(next) => pickDec(next === "dec")}
          />
          {view === "v" ? (
            <Segmented
              label="lane arrangement"
              options={ARRANGEMENT_IDS.map((id) => ({
                value: id,
                label: ARRANGEMENTS[id].label,
                ariaLabel: `${ARRANGEMENTS[id].label}, ${ARRANGEMENTS[id].help}`,
              }))}
              value={arrangementId}
              onChange={setArrangementId}
            />
          ) : null}
        </div>
        <div className="mb-1 flex flex-wrap items-center gap-1">
          {FLAGS.map(([name, meaning], i) => {
            const isSet = ((nzcv >> (3 - i)) & 1) === 1;
            return (
              <span
                key={name}
                title={`${meaning}: ${isSet ? "set" : "clear"}`}
                className={`relative whitespace-nowrap rounded px-1.5 font-listing leading-6 ${isSet ? "bg-hi font-bold text-hi-ink" : "text-soft"}`}
              >
                <span>{name}</span>
                <span aria-hidden="true" className="ml-0.5">{isSet ? 1 : 0}</span>
                <span className="sr-only">{isSet ? " set" : " clear"}</span>
              </span>
            );
          })}
          <label className="ml-auto flex cursor-pointer items-center gap-1.5 whitespace-nowrap text-label text-soft [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px]">
            <input
              type="checkbox"
              checked={follow}
              onChange={(e) => setFollow(e.target.checked)}
              className="h-[15px] w-[15px] accent-btn"
            />
            follow changes
          </label>
        </div>
      </div>

      <p id="regfile-view-help" className="sr-only">
        {VIEW_HELP[view]}
      </p>
      <p role="status" className="sr-only">
        {speech}
      </p>

      {/* The panel's own scroll box, focusable for keyboard scrolling. It
          keeps at least three rows: in a lesson frame on a phone the list
          shrank to nothing, so the frame's pane scrolls instead. A named group rather than a region: a lesson holds several
          embeds, and identical region landmarks cannot be told apart. The
          focus outline sits inside the box, where the pane cannot clip it.
          `register-list` pads its top under a coarse pointer (globals.css). */}
      <div
        ref={bodyRef}
        role="group"
        aria-label="register values"
        tabIndex={0}
        // Positioned, so that a row's words for a reader scroll with it.
        className="inner-scroll register-list relative min-h-[4.5em] overflow-y-auto overscroll-contain px-3.5 pb-3 focus-visible:-outline-offset-2 min-[1181px]:px-[18px]"
        onWheel={(e) => {
          if (!e.ctrlKey) markUserScroll();
        }}
        onPointerDown={(e) => {
          // A press on the box itself is its scrollbar; a middle press
          // anywhere starts autoscroll.
          if (e.target === e.currentTarget || e.button === 1) markUserScroll();
        }}
        onKeyDown={(e) => {
          if (
            e.target === e.currentTarget &&
            ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(e.key)
          ) {
            markUserScroll();
          }
        }}
      >
        {rows ? (
          <>
            {rows({ view, isDec, chips: pointers, leftovers, fpText: (i, bits) => fpRegisterText(bits, doubles.has(i)), vectorRow })}
            {room && <div ref={roomRef} aria-hidden="true" className="regs-room" style={{ "--rows": room.rows, "--titles": room.titles } as CSSProperties} />}
          </>
        ) : (
          // A column appears only when a whole row fits it, measured in the
          // row's own characters so zoom widens it too.
          <div className={view === "v" ? "" : "grid grid-cols-[repeat(auto-fill,minmax(min(30ch,100%),1fr))] gap-x-5"}>
            {view === "v" ? (
              vectorRegisters.map((_, i) => vectorRow(i))
            ) : view === "d" ? (
              fpRegisters.map((bits, i) => (
                <DRegisterRow
                  key={i}
                  index={i}
                  bitsHex={bits}
                  hexMode={hexMode}
                  asDouble={doubles.has(i)}
                  changed={changedFpRegs.has(i)}
                />
              ))
            ) : (
              <>
                {registers.map(integerRow)}
                {/* sp and pc stay hex under either format: they are addresses, and
                    every other address in the debugger reads in hex. */}
                <RegisterRow reg={31} name="sp" value={sp} changed={changedRegs.has(31)} />
                <RegisterRow reg="pc" name="pc" value={formatWord64(pc)} alias={jobs?.pc} />
              </>
            )}
          </div>
        )}
      </div>
      {/* The host's own list says it of each register, but for the vectors.
          Under the list, so that its rows stay where they are as it comes. */}
      {callLeftover && (!rows || view === "v") ? (
        <p
          className={`shrink-0 px-3.5 py-1 text-value text-soft min-[1181px]:px-[18px] ${choice ? "min-[861px]:truncate" : ""}`}
          title={choice ? `0x${CLOBBER_HEX} is what a library call left: a call may change x0 to x18 and the flags.` : undefined}
        >
          <span className="font-listing">0x{CLOBBER_HEX}</span> is what a library call left: a
          call may change x0 to x18 and the flags.
        </p>
      ) : null}
    </div>
  );
});
