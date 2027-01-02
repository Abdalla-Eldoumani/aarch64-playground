// The rule for the files programs write, walked at random over the real hub,
// folder, terminal and machine, in the worker's code and without it, with two
// tabs over one store that answers, answers late, or takes nothing. The model
// only knows what each run had on its machine, and asks after every step:
//  - a stored file changed only for a run that had it, for what the student
//    did to it in the terminal, or because the sixteen are full;
//  - nothing changed for a machine that shows a save or a bookmark;
//  - what a run wrote, and what the student put there, is stored or named;
//  - what is stored is whole on the machine when a run begins, or named;
//  - an upload changes only for what its own tab did to it.
// WALKS=1000 FROM=5000 runs more of them, STORE=answers with a store that is well.
import { createRequire } from "node:module";
import path from "node:path";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { escapeRegExp } from "@/lib/asm/escape-regexp";
import { Presses } from "@/lib/emulator/newest-press";
import { useEmulator } from "@/lib/emulator/use-emulator";
import { createTerminalContext, type TerminalContextDeps } from "@/lib/playground/terminal-context";
import { useWorkingSet } from "@/lib/playground/use-working-set";
import { keepWrittenFiles } from "@/lib/playground/written-files";
import { dispatchCommand } from "@/lib/terminal/dispatch";
import { installIdbStub, removeIdbStub } from "@/lib/test/playground/helpers/idb-stub";
import { WorkerClient } from "@/lib/worker/client";

vi.mock("@/lib/wasm/aarch64_emulator", () => {
  const wasm = createRequire(import.meta.url)(path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"));
  return { ...wasm, default: async () => {} };
});

/** Moves with every message, transaction and render: a step has ended after a few turns without it, and with no timer left. */
let stirred = 0;
const timers = new Set<unknown>();

const thread = vi.hoisted(() => ({ worker: null as null | (() => Worker) }));
vi.mock("@/lib/emulator/backend", async (original) => {
  const real = await original<typeof import("@/lib/emulator/backend")>();
  return { ...real, pickBackend: () => (thread.worker ? new WorkerClient(thread.worker()) : real.pickBackend()) };
});

/** The worker's own code in this thread, behind copies that arrive in turn. */
function workerHere(): Worker {
  type Hear = (event: { data: unknown }) => void;
  const pass = (to: () => Hear[], data: unknown) => {
    const copy = structuredClone(data);
    stirred++;
    setImmediate(() => {
      stirred++;
      for (const hear of to()) hear({ data: copy });
    });
  };
  const page: Hear[] = [];
  const inside: Hear[] = [];
  const early: unknown[] = [];
  vi.stubGlobal("self", {
    location: window.location,
    addEventListener: (_: string, hear: Hear) => inside.push(hear),
    postMessage: (data: unknown) => pass(() => page, data),
  });
  vi.resetModules();
  void import("@/lib/worker/emulator.worker").then(() => {
    vi.stubGlobal("self", globalThis);
    for (const data of early.splice(0)) pass(() => inside, data);
  });
  return {
    addEventListener: (kind: string, hear: Hear) => void (kind === "message" && page.push(hear)),
    postMessage: (data: unknown) => (inside.length ? pass(() => inside, data) : void early.push(data)),
    terminate: () => void inside.splice(0, inside.length, () => {}),
  } as unknown as Worker;
}

/** The full playground's wiring of the files, without its page. */
function useTab() {
  const emu = useEmulator();
  const emuRef = useRef(emu);
  useLayoutEffect(() => {
    emuRef.current = emu;
    stirred++;
  });
  const set = useWorkingSet({ isHome: true, startStdin: undefined, machine: emuRef, machineLoaded: emu.isLoaded });
  const { workingFiles, readHome, writtenRef } = set;
  const { keptFilesRef } = emu;
  const [note, setNote] = useState("");
  useEffect(() => {
    writtenRef.current = keptFilesRef.current = keepWrittenFiles(emuRef, workingFiles, readHome, setNote);
  }, [workingFiles, readHome, writtenRef, keptFilesRef]);
  return { emu, emuRef, set, note };
}

const enc = new TextEncoder();
/** A letter for each byte, whether or not they are text. */
const text = (data: Uint8Array) => new TextDecoder("latin1").decode(data);
const texts = (files: Record<string, Uint8Array>) => Object.fromEntries(Object.entries(files).map(([name, data]) => [name, text(data)]));
const MIB = 1024 * 1024;
type Contents = Map<string, string>;

/** How a mark stands in a program, and in a file: \377 is one byte, and no text. */
const inBytes = (mark: string) => enc.encode(mark.replace("\\377", "?")).length;
/** Adds `mark` to each file, prints it, and for a `large` one adds more than a kept file may hold. */
const program = (names: string[], mark: string, { large = false, anew = false } = {}) => `// ${mark}
        .bss
much:   .skip   600000
        .text
mark:   .string "${mark}"
${names.map((name, i) => `name${i}:  .string "${name}"`).join("\n")}
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [x29, 16]
${names
  .map(
    (_, i) => `        mov     w0, -100
        ldr     x1, =name${i}
        mov     w2, ${anew ? "01102" : "02102"}
        mov     w3, 0644
        mov     x8, 56
        svc     0
        mov     w19, w0
        ldr     x1, =mark
        mov     x2, ${inBytes(mark)}
        mov     x8, 64
        svc     0
${`        mov     w0, w19
        ldr     x1, =much
        ldr     x2, =600000
        mov     x8, 64
        svc     0
`.repeat(large ? 2 : 0)}        mov     w0, w19
        mov     x8, 57
        svc     0`,
  )
  .join("\n")}
        mov     w0, 1
        ldr     x1, =mark
        mov     x2, ${inBytes(mark)}
        mov     x8, 64
        svc     0
        mov     w0, 0
        ldr     x19, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;

type Store = "answers" | "waits" | "refuses";

class Walk {
  disk = new Map<string, unknown>();
  store: Store = "answers";
  held: Array<() => void> = [];
  tabs: Array<Awaited<ReturnType<Walk["open"]>>> = [];
  /** Tabs that were closed while the store did not answer: what they asked of it is still on its way. */
  gone: Walk["tabs"] = [];
  log: string[] = [];
  random: () => number;

  constructor(seed: number) {
    this.random = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    installIdbStub(
      this.disk,
      () => {
        stirred++;
        return this.store === "waits" ? new Promise<void>((go) => this.held.push(go)) : Promise.resolve();
      },
      () => this.store === "refuses",
    );
  }

  one = <T,>(of: readonly T[]): T => of[Math.floor(this.random() * of.length)];

  async open() {
    const hook = renderHook(() => useTab());
    const tab = {
      hook,
      now: () => hook.result.current,
      /** For each file, every content that this run had, and the runs of this tab whose file it began with. */
      had: new Map<string, Set<string | undefined>>(),
      /** The same of all its runs since the store last answered. */
      hadSince: new Map<string, Set<string | undefined>>(),
      /** Whether the store lacks something that this tab wrote. */
      isAhead: false,
      source: "",
      names: [] as string[],
      wrote: [] as string[],
      isOlder: false,
      isLoaded: false,
      /** What the program of the save writes. */
      saved: null as null | string[],
      built: new Map(),
      /** What the student did that may not be stored yet. */
      touched: new Set<string>(),
      /** Of the student's own files, those the store has otherwise than this tab, which touched them. */
      mine: new Set<string>(),
      /** What a run lacks that began while the store did not answer, and what one wrote then. */
      lacks: new Set<string>(),
      waits: new Set<string>(),
      /** What a run wrote that the store did not take: it goes in as soon as it does. */
      owed: new Map<string, string>(),
    };
    // To the end: the next tab's worker takes over the `self` that this one's still loads with.
    for (const from = Date.now(); !tab.now().emu.isLoaded; await this.settle()) {
      if (Date.now() - from > 60_000) throw new Error("the emulator never loaded");
    }
    await this.settle();
    return tab;
  }

  /** What the page does, with the renders that it waits for coming between, and to its end. */
  async does<T>(work: () => T | Promise<T>): Promise<T> {
    let end: { value: T } | null = null;
    let failure: unknown;
    await act(async () => {
      void Promise.resolve(work()).then(
        (value) => (end = { value }),
        (error: unknown) => (failure = error ?? new Error("it failed")),
      );
    });
    const from = Date.now();
    while (!end && !failure) {
      if (Date.now() - from > 30_000) throw new Error(`it never ended\n  ${this.log.join("\n  ")}`);
      await act(() => new Promise<void>((done) => setImmediate(done)));
    }
    if (failure) throw failure;
    await this.settle();
    return (end as unknown as { value: T }).value;
  }

  async settle() {
    const from = Date.now();
    for (let quiet = 0, seen = -1; quiet < 4; seen = stirred) {
      if (Date.now() - from > 30_000) throw new Error(`it never came to rest\n  ${this.log.join("\n  ")}`);
      await act(() => new Promise<void>((done) => setImmediate(done)));
      quiet = seen === stirred && timers.size === 0 ? quiet + 1 : 0;
    }
  }

  stored(): { own: Contents; kept: Contents } {
    const kept = [...((this.disk.get("written-files") as Map<string, Uint8Array> | undefined) ?? [])];
    const own = (this.disk.get("working-set-bytes") as Record<string, Uint8Array> | undefined) ?? {};
    return {
      own: new Map(Object.entries(texts(own))),
      kept: new Map(kept.map(([name, data]) => [name, text(data)])),
    };
  }

  async machine(tab: Walk["tabs"][number]): Promise<Contents> {
    const files: Contents = new Map();
    await this.settle();
    const { emu } = tab.now();
    for (const name of emu.vfsFiles) files.set(name, text(await emu.readVfsFile(name)));
    return files;
  }
}

type Tab = Walk["tabs"][number];
const KEPT = ["log.dat", "best.dat", "old.dat", "new.dat"];
const OWN = ["mine.txt", "words.txt", "out.txt"];
const short = (text: string | undefined) => (text === undefined ? "nothing" : `${text.slice(0, 40)}${text.length > 40 ? `... ${text.length}` : ""}`);

async function step(walk: Walk, tab: Tab, n: number) {
  const { random, one } = walk;
  const before = walk.stored();
  let machineBefore = await walk.machine(tab);
  const own = () => texts(tab.now().set.workingFiles());
  const wasOwn = { ...own() };
  const touched = new Set<string>();
  /** Pushed out before the run began, and named then. */
  const evicted = new Set<string>();
  const noted = (name: string) => tab.now().note.includes(name);
  const isMissed = (name: string) => tab.now().note.split("not there for this run: ")[1]?.split(". ")[0].includes(name);
  const wrong = (what: string) => {
    throw new Error(`${what}\n  note: ${tab.now().note}\n  ${walk.log.join("\n  ")}`);
  };
  const say = (what: string) => walk.log.push(`${walk.tabs.indexOf(tab) ? "B" : "A"} ${walk.store}${tab.isOlder ? " older" : ""}: ${what}`);

  const assemble = async (source: string, wrote: string[]) => {
    await walk.does(async () => {
      if (await tab.now().emu.assemble(source, [], { main: source, extras: [] })) tab.now().set.applySeeds();
    });
    Object.assign(tab, { source, names: wrote, wrote, isOlder: false, isLoaded: true });
    await begun();
  };
  /** What a run has as it begins, which has to be what is in the folder, or named. */
  const begun = async (hasRun = false) => {
    const files = await walk.machine(tab);
    const now = walk.stored();
    if (!hasRun) machineBefore = files;
    for (const name of before.kept.keys()) if (!now.kept.has(name) && noted(name)) evicted.add(name);
    const had = new Map<string, Set<string | undefined>>();
    for (const name of new Set([...files.keys(), ...now.kept.keys(), ...tab.had.keys()])) {
      const has = files.get(name);
      const was = tab.had.get(name);
      had.set(name, was?.has(has) && has !== undefined ? was : new Set([has]));
      // Too late to look: it has written there since.
      if (hasRun && tab.wrote.includes(name) && !isMissed(name)) had.get(name)?.add(before.kept.get(name));
      if (Object.hasOwn(own(), name)) {
        if (has !== own()[name] && !noted(name)) wrong(`${name} is the student's own, and the machine has ${short(has)}`);
      } else if (walk.store !== "waits" && now.kept.has(name)) {
        const isChain = had.get(name)?.has(now.kept.get(name));
        if (has !== now.kept.get(name) && !isChain && !noted(name) && !tab.touched.has(name)) {
          wrong(`${name} is stored as ${short(now.kept.get(name))}, and the machine has ${short(has)}`);
        }
      }
    }
    tab.had = had;
    for (const [name, contents] of had) tab.hadSince.set(name, new Set([...(tab.hadSince.get(name) ?? []), ...contents]));
    tab.waits.clear();
    tab.lacks = new Set(
      walk.store === "waits" ? [...now.kept].filter(([name, data]) => !had.get(name)?.has(data)).map(([name]) => name) : [],
    );
  };
  const run = () => walk.does(() => tab.now().emu.run());
  /** What this tab's run wrote is stored, or named. */
  const told = async (its: Tab) => {
    const files = await walk.machine(its);
    const { kept } = walk.stored();
    const theirs = texts(its.now().set.workingFiles());
    for (const name of its.wrote) {
      const has = files.get(name);
      if (has === undefined || has === machineBefore.get(name) || its.touched.has(name) || touched.has(name)) continue;
      if (walk.store === "waits" && !its.isOlder) its.waits.add(name);
      if (!its.isOlder) its.owed.set(name, has);
      const is = Object.hasOwn(theirs, name) ? theirs[name] : kept.get(name);
      if (has !== is && !its.now().note.includes(name)) wrong(`${name} is ${short(has)}, stored as ${short(is)}, and nothing says so`);
      if (!its.isOlder) its.had.get(name)?.add(has) ?? its.had.set(name, new Set([has]));
    }
  };
  const command = async (line: string) => {
    const { emuRef, set } = tab.now();
    const deps = {
      ...set,
      machine: emuRef,
      presses: new Presses(),
      workspace: () => ({ main: tab.source, extras: [] }),
      pinLayout: () => {},
      driveForeground: async () => null,
      built: tab.built,
      executables: tab.built,
    };
    const { lines } = await walk.does(() => dispatchCommand(line, createTerminalContext(deps as TerminalContextDeps)));
    return lines.join("\n");
  };

  const mark = `r${n}${one(["", "é", "\\377"])},`;
  const kind = random();
  let hasAsked = false;
  if (kind < 0.36) {
    hasAsked = true;
    const names = random() < 0.12 ? Array.from({ length: 17 }, (_, i) => `n${String(i + 10)}.dat`) : [one([...KEPT, ...KEPT, ...OWN])];
    const how = { large: random() < 0.06, anew: random() < 0.15 };
    const isRun = random() < 0.85;
    say(`assemble ${names.length > 1 ? "seventeen" : names[0]} ${mark} ${JSON.stringify(how)}${isRun ? " and run" : ""}`);
    await assemble(program(names, mark, how), names);
    if (isRun) await run();
    await told(tab);
  } else if (kind < 0.48) {
    if (!tab.isLoaded) return;
    say("run");
    await run();
    await told(tab);
  } else if (kind < 0.55) {
    if (!tab.isLoaded || tab.isOlder) return;
    say("save");
    await walk.does(() => void tab.now().emu.saveState("early"));
    tab.saved = tab.wrote;
  } else if (kind < 0.64) {
    if (!tab.saved) return;
    say(`load the save, of a program that writes ${tab.saved[0]}, and run on`);
    if (!(await walk.does(() => tab.now().emu.loadState("early")))) wrong("the save did not load");
    Object.assign(tab, { wrote: tab.saved, isOlder: true, isLoaded: true });
    machineBefore = await walk.machine(tab);
    if (random() < 0.7) await run();
    await told(tab);
  } else if (kind < 0.69) {
    if (!tab.source) return;
    say("a bookmark of the program");
    const { emu, set } = tab.now();
    const stepCount = one([3, 200]);
    await walk.does(() => emu.restoreBookmark({ source: tab.source, stepCount }, set.applySeeds));
    Object.assign(tab, { wrote: tab.names, isOlder: true, isLoaded: true });
    if (random() < 0.5) await run();
    await told(tab);
  } else if (kind < 0.77) {
    const isFull = before.kept.size >= 16;
    const from = one(isFull && random() < 0.6 ? [...before.kept.keys()] : [...KEPT, ...KEPT, ...OWN]);
    const to = one([...KEPT, ...KEPT, ...OWN, "moved.dat"].filter((name) => name !== from));
    const isMoved = random() < 0.6;
    const line = `${isMoved ? "mv" : "cp"} ${from} ${to}`;
    const isTheirs = Object.hasOwn(wasOwn, from);
    const wasThere = before.kept.get(from);
    const said = await command(line);
    say(`${line}: ${said || "done"}`);
    const isCrowded = said.includes(`${to} is in your folder now, but not there for this run`);
    if (said && !isCrowded) return check();
    touched.add(to);
    if (isMoved) touched.add(from);
    if (tab.isOlder && !isTheirs) wrong(`${line} copies a file of the save`);
    const moved = isTheirs && (tab.isOlder || !tab.isLoaded) ? wasOwn[from] : machineBefore.get(from);
    const now = walk.stored();
    const has = Object.hasOwn(own(), to) ? now.own.get(to) : now.kept.get(to);
    if (has !== moved && !noted(to)) wrong(`${to} is stored as ${short(has)}, not as ${short(moved)}`);
    const there = await walk.machine(tab);
    if (isCrowded ? isMoved : there.get(to) !== moved) wrong(`${line}: the machine has ${short(there.get(to))}, not ${short(moved)}`);
    if (isMoved && there.has(from)) wrong(`${line}: the machine still has ${from}`);
    if (isMoved && !isTheirs && wasThere !== undefined && !now.kept.has(from) && tab.isLoaded && !tab.had.get(from)?.has(wasThere)) {
      wrong(`${line} took ${short(wasThere)} away, which this run never had`);
    }
    if (!isTheirs) tab.had.set(to, new Set([moved]));
    if (isMoved && !isTheirs && wasThere !== undefined && walk.store === "answers" && !tab.isAhead && !now.kept.has(from)) {
      for (const name of before.kept.keys()) if (!now.kept.has(name) && name !== from && !walk.tabs.some((other) => other.touched.has(name))) wrong(`${line} cost ${name}`);
    }
  } else if (kind < 0.81) {
    const words = one([[one(KEPT)], [one(OWN)], [one(KEPT), one(OWN), "none.dat"], ["*.txt", one(KEPT)], ["n*.dat"]]);
    const seen = new Set([...machineBefore.keys(), ...(tab.isLoaded && !tab.isOlder ? [] : Object.keys(wasOwn))]);
    const asked = words.flatMap((word) => {
      const fit = [...seen].filter((name) => new RegExp(`^${escapeRegExp(word).replaceAll("\\*", ".*")}$`).test(name));
      return fit.length > 0 ? fit : [word];
    });
    const said = await command(`rm ${words.join(" ")}`);
    say(`rm ${words.join(" ")}: ${said || "done"}`);
    const now = walk.stored();
    for (const name of asked) {
      if (said.includes(`rm: ${name}: no such file in vfs`)) {
        if (seen.has(name) && asked.indexOf(name) === asked.lastIndexOf(name)) wrong(`${name} was there, and rm says it was not`);
        continue;
      }
      if (!seen.has(name) && !before.kept.has(name) && !Object.hasOwn(wasOwn, name) && !tab.owed.has(name)) wrong(`rm does not say that ${name} was not there`);
      touched.add(name);
      tab.had.delete(name);
      // An upload of the other tab's is not known here before a reload.
      if ((now.kept.has(name) || (Object.hasOwn(wasOwn, name) && now.own.has(name))) && !noted(name)) wrong(`${name} is still stored`);
    }
  } else if (kind < 0.84) {
    if (!tab.source) return;
    const said = await command("./program > out.txt");
    say(`./program > out.txt: ${said}`);
    Object.assign(tab, { wrote: tab.names, isOlder: false, isLoaded: true });
    touched.add("out.txt");
    hasAsked = true;
    await begun(true);
    await told(tab);
  } else if (kind < 0.86) {
    const from = one([...KEPT, ...OWN]);
    const said = await command(`m4 ${from} > out.txt`);
    say(`m4 ${from} > out.txt: ${said || "done"}`);
    if (said) return check();
    touched.add("out.txt");
    if (tab.isOlder && !Object.hasOwn(wasOwn, from)) wrong("m4 copies a file of the save");
  } else if (kind < 0.93) {
    const count = random() < 0.12 ? 17 : 1;
    const size = count > 1 ? 0 : one([0, 0, 0, 1.2 * MIB, 3.4 * MIB, 4 * MIB - 40]);
    const names = count > 1 ? Array.from({ length: 17 }, (_, i) => `u${String(i + 10)}.txt`) : [one([...OWN, ...OWN, ...KEPT])];
    say(`upload ${count > 1 ? "seventeen" : names[0]} of ${size + 5} bytes`);
    const data = enc.encode(`u${n},`.padEnd(Math.max(size, 6), "x"));
    if (random() < 0.5) data.set([0xff, 0], 3);
    const body = text(data);
    await walk.does(() => names.forEach((name) => tab.now().set.stageVfsFile(name, data)));
    const now = walk.stored();
    for (const name of names) {
      touched.add(name);
      if (now.own.get(name) !== body && !noted(name)) wrong(`${name} is not stored, and nothing says so`);
    }
  } else if (kind < 0.94) {
    say("clear");
    await walk.does(() => tab.now().emu.clearConsole());
    if (/^not kept|^not there/.test(tab.now().note)) wrong("the console still says it");
  } else if (kind < 0.96) {
    say("reset");
    await walk.does(() => tab.now().emu.reset());
    Object.assign(tab, { isLoaded: false, isOlder: false, wrote: [] });
  } else {
    say("reload");
    tab.hook.unmount();
    if (walk.store === "waits") walk.gone.push(tab);
    const at = walk.tabs.indexOf(tab);
    walk.tabs[at] = await walk.open();
    const { own: ownNow, kept } = walk.stored();
    if (walk.store !== "waits") {
      const files = texts(walk.tabs[at].now().set.workingFiles());
      for (const [name, body] of ownNow) if (files[name] !== body) wrong(`${name} did not come back`);
      void kept;
    }
  }
  return check();

  /** The rule itself. */
  function check() {
    const now = walk.stored();
    for (const [name, was] of before.kept) {
      const is = now.kept.get(name);
      if (is === was || touched.has(name) || walk.tabs.some((other) => other.touched.has(name))) continue;
      // What had to go for a file from before the save goes by its name.
      if (evicted.has(name) || (is === undefined && noted(name))) continue;
      if (tab.isOlder && (is === undefined || is !== tab.owed.get(name))) wrong(`${name} was ${short(was)}, is ${short(is)}, and the machine shows an older moment`);
      if (!tab.had.get(name)?.has(was)) wrong(`${name} was ${short(was)}, is ${short(is)}, and this run never had the first`);
    }
    for (const [name, was] of before.own) {
      const is = now.own.get(name);
      if (is !== was && !touched.has(name) && !tab.mine.has(name)) wrong(`${name}, the student's own, was ${short(was)} and is ${short(is)}`);
    }
    const files = own();
    for (const name of new Set([...touched, ...tab.mine])) {
      if (now.own.get(name) === files[name]) tab.mine.delete(name);
      else tab.mine.add(name);
    }
    // Each assemble hands the store all that it did not have yet.
    if (walk.store !== "answers") for (const name of touched) tab.touched.add(name);
    else if (hasAsked) tab.touched.clear();
    if (walk.store !== "answers" || hasAsked) tab.isAhead = walk.store !== "answers";
  }
}

async function walkAtRandom(seed: number, steps = 14) {
  const walk = new Walk(seed);
  walk.tabs.push(await walk.open(), await walk.open());
  for (let n = 1; n <= steps; n++) {
    if (walk.random() < 0.18) {
      const store = (process.env.STORE as Store) ?? walk.one(["answers", "answers", "waits", "refuses"] as const);
      const isReleased = walk.store === "waits" && store !== "waits";
      if (walk.store !== "waits") for (const tab of walk.tabs) tab.hadSince = new Map(tab.had);
      walk.store = store;
      walk.log.push(`the store ${store}`);
      if (isReleased) {
        const before = walk.stored();
        for (const go of walk.held.splice(0)) go();
        await walk.settle();
        await afterWait(walk, before);
      }
    }
    await step(walk, walk.tabs[walk.random() < 0.7 ? 0 : 1], n);
  }
}

/** What waited for the store is in it, or named, and took the place of nothing it had not seen. */
async function afterWait(walk: Walk, before: ReturnType<Walk["stored"]>) {
  const now = walk.stored();
  const all = [...walk.tabs, ...walk.gone.splice(0)];
  // The tab whose files fill the sixteen says which went, not the one that wrote them.
  const note = walk.tabs.map((tab) => tab.now().note).join(" | ");
  for (const tab of walk.tabs) {
    const files = await walk.machine(tab);
    const { set } = tab.now();
    const isOut = (name: string) => Object.hasOwn(set.workingFiles(), name) || all.some((other) => other.touched.has(name));
    const wrong = (name: string, what: string) => {
      throw new Error(`after the wait ${name} ${what}, and nothing says so\n  note: ${note}\n  ${walk.log.join("\n  ")}`);
    };
    if (tab.isLoaded && !tab.isOlder) {
      for (const name of tab.lacks) {
        if (!isOut(name) && !note.includes(name)) wrong(name, `was stored as ${short(before.kept.get(name))} when the run began without it`);
      }
      for (const name of tab.waits) {
        const has = files.get(name);
        if (has !== now.kept.get(name) && !isOut(name) && !note.includes(name)) wrong(name, `is stored as ${short(now.kept.get(name))}, the machine has ${short(has)}`);
      }
    }
    tab.lacks.clear();
    tab.waits.clear();
  }
  for (const [name, was] of before.kept) {
    const is = now.kept.get(name);
    if (is === was || all.some((tab) => tab.touched.has(name) || tab.hadSince.get(name)?.has(was) || (is === undefined && note.includes(name)))) continue;
    throw new Error(`after the wait ${name} was ${short(was)}, is ${short(is)}, and no run had the first\n  ${walk.log.join("\n  ")}`);
  }
  for (const [name, was] of before.own) {
    if (now.own.get(name) === was || all.some((tab) => tab.mine.has(name))) continue;
    throw new Error(`after the wait ${name}, the student's own, was ${short(was)}, is ${short(now.own.get(name))}, and no tab touched it\n  ${walk.log.join("\n  ")}`);
  }
}

beforeEach(() => {
  // jsdom has byte arrays of its own, which what comes out of a clone is none of.
  vi.stubGlobal("Uint8Array", structuredClone(new Uint8Array()).constructor);
  const { setTimeout: later, clearTimeout: never } = globalThis;
  // The page's second of patience is a moment here.
  vi.stubGlobal("setTimeout", (fn: () => void, ms = 0) => {
    const timer = later(() => (timers.delete(timer), fn()), ms >= 500 ? 6 : ms);
    timers.add(timer);
    return timer;
  });
  vi.stubGlobal("clearTimeout", (timer: ReturnType<typeof setTimeout>) => (timers.delete(timer), never(timer)));
  window.localStorage.setItem("aarch64-playground:backend", "main");
});

afterEach(() => {
  cleanup();
  removeIdbStub();
  timers.clear();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

const WALKS = Number(process.env.WALKS ?? 25);
const FROM = Number(process.env.FROM ?? 1);

describe("the files programs write, in walks at random", () => {
  for (const kind of ["the worker", "the page's own thread"]) {
    it(`change, are missed and are lost as the rule says, on ${kind}`, { timeout: 60_000 + 3_000 * WALKS }, async () => {
      thread.worker = kind === "the worker" ? workerHere : null;
      const failed: string[] = [];
      for (let seed = FROM; seed < FROM + WALKS; seed++) {
        await walkAtRandom(seed).catch((error: Error) => void failed.push(`walk ${seed}: ${error.message}`));
        cleanup();
      }
      expect(failed.join("\n\n"), `${failed.length} of ${WALKS} walks`).toBe("");
    });
  }
});
