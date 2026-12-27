// The seeds and the working file set: what has to go back on the machine
// after an assemble wipes it, and how the full playground's home directory
// differs from the sandboxes. The persistence module is mocked here; its own
// IndexedDB behavior is pinned in vfs-persist.test.ts.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

const persistMock = vi.hoisted(() => ({
  loadPersistedVfs: vi.fn(async (): Promise<Record<string, Uint8Array> | null> => null),
  savePersistedVfs: vi.fn(async (..._: Record<string, Uint8Array>[]): Promise<"stored" | "refused" | "over"> => "stored"),
}));
vi.mock("@/lib/playground/vfs-persist", () => persistMock);

import {
  useWorkingSet,
  type WorkingSet,
  type WorkingSetMachine,
  type WrittenFiles,
} from "@/lib/playground/use-working-set";

function makeMachine(): WorkingSetMachine {
  return {
    pushStdin: vi.fn(),
    uploadVfsFile: vi.fn(),
    putFilesBack: vi.fn(),
    deleteVfsFile: vi.fn(async () => true),
  };
}

const bytes = (text: string) => new TextEncoder().encode(text);

/** What programs wrote, with nothing in it but what a test puts there. */
const written = (some: Partial<WrittenFiles>): WrittenFiles => ({
  files: () => [],
  begin: () => [],
  put: () => true,
  version: () => undefined,
  remove: () => false,
  areLate: () => false,
  isOlder: () => false,
  whyNot: () => null,
  ownUnstored: () => {},
  isThisRuns: () => false,
  ...some,
});

/** Names and bodies delivered to the machine: what went back on it, then what the student put there. */
function uploads(machine: WorkingSetMachine): Array<[string, string]> {
  const back = vi.mocked(machine.putFilesBack).mock.calls.flatMap(([files]) => files);
  return [...back, ...vi.mocked(machine.uploadVfsFile).mock.calls].map(([name, data]) => [
    name,
    new TextDecoder().decode(data),
  ]);
}
function forgetUploads(machine: WorkingSetMachine): void {
  vi.mocked(machine.putFilesBack).mockClear();
  vi.mocked(machine.uploadVfsFile).mockClear();
}

function setup(opts: {
  isHome: boolean;
  startStdin?: string;
  machineLoaded?: boolean;
}) {
  const machine = makeMachine();
  const rendered = renderHook(
    (props: { machineLoaded: boolean }) =>
      useWorkingSet({
        isHome: opts.isHome,
        startStdin: opts.startStdin,
        machine: { current: machine },
        machineLoaded: props.machineLoaded,
      }),
    { initialProps: { machineLoaded: opts.machineLoaded ?? true } },
  );
  const set = () => rendered.result.current as WorkingSet;
  return { machine, set, rendered };
}

/** Makes the next store read wait; the returned function resolves it. */
function deferRead(): (files: Record<string, Uint8Array> | null) => void {
  let resolve: (files: Record<string, Uint8Array> | null) => void = () => {};
  persistMock.loadPersistedVfs.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  return (files) => resolve(files);
}

beforeEach(() => {
  persistMock.loadPersistedVfs.mockImplementation(async () => null);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the stdin seed", () => {
  it("re-feeds an authored seed on every assemble in a sandbox surface", () => {
    const { machine, set } = setup({ isHome: false, startStdin: "42\n" });
    act(() => set().applySeeds());
    act(() => set().applySeeds());
    expect(machine.pushStdin).toHaveBeenNthCalledWith(1, "42\n");
    expect(machine.pushStdin).toHaveBeenNthCalledWith(2, "42\n");
  });

  it("drops it in the full playground, so a reading program blocks at the read", () => {
    // Seeding here re-fed the boot's stdin after every assemble, and a
    // hard-loaded share link answered its own scanf forever.
    const { machine, set } = setup({ isHome: true, startStdin: "42\n" });
    act(() => set().applySeeds());
    expect(machine.pushStdin).not.toHaveBeenCalled();
  });

  it("pushes nothing when the program has no seed", () => {
    const { machine, set } = setup({ isHome: false });
    act(() => set().applySeeds());
    expect(machine.pushStdin).not.toHaveBeenCalled();
  });
});

describe("the files programs wrote", () => {
  it("go back beside the student's at every assemble and load, all in one message", () => {
    const { machine, set } = setup({ isHome: true });
    const files = (): [string, Uint8Array][] => [["best.sav", new Uint8Array([7])], ["log.txt", new Uint8Array()]];
    const begin = vi.fn(files);
    set().writtenRef.current = written({ files, begin });
    act(() => set().stageVfsFile("mine.txt", "1"));
    act(() => set().applySeeds());
    // A load begins no run: what the one before it wrote last is still on its way.
    act(() => set().seedFromPayload({}));
    expect(begin).toHaveBeenCalledTimes(1);
    const names = vi.mocked(machine.putFilesBack).mock.calls.map(([files]) => files.map(([name]) => name));
    expect(names).toEqual([["mine.txt", "best.sav", "log.txt"], ["mine.txt", "best.sav", "log.txt"]]);
  });

  it("are gone with a removal once the machine has answered it, when all that was written before has come", async () => {
    const { machine, set } = setup({ isHome: true });
    let answer = (_: boolean) => {};
    vi.mocked(machine.deleteVfsFile).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const remove = vi.fn(() => true);
    set().writtenRef.current = written({ remove });
    const removed = set().removeVfsFile("best.sav");
    await Promise.resolve();
    expect(remove).not.toHaveBeenCalled();
    answer(false);
    // The machine of a run that missed the file has none, and the folder does.
    expect(await removed).toBe(true);
    expect(remove).toHaveBeenCalledWith("best.sav", "any", false);
    // The checks run on what the student put there.
    expect(set().workingFiles()).toEqual({});
    // Another tab's upload stays: the student's own set was not touched, so it is not stored again.
    expect(persistMock.savePersistedVfs).not.toHaveBeenCalled();
  });

  it("are copied byte for byte and stay a program's, and a copy of the student's own is theirs", async () => {
    const { machine, set } = setup({ isHome: true });
    const put = vi.fn((_: string, data: Uint8Array) => data.length < 4);
    set().writtenRef.current = written({ put });
    const data = new Uint8Array([0, 255, 128]);
    act(() => set().stageVfsFile("mine.txt", "1"));
    act(() => set().copyVfsFile("best.sav", "mine.txt", data));
    expect(put).toHaveBeenLastCalledWith("mine.txt", data, undefined);
    act(() => set().copyVfsFile("best.sav", "old.sav", data, true));
    expect(put).toHaveBeenLastCalledWith("old.sav", data, "best.sav");
    // The old name's place first: a full machine has no room for both.
    const [gone, came] = [machine.deleteVfsFile, machine.uploadVfsFile].map((call) => vi.mocked(call).mock);
    expect([gone.lastCall, came.lastCall]).toEqual([["best.sav"], ["old.sav", data]]);
    expect(gone.invocationCallOrder.at(-1)).toBeLessThan(came.invocationCallOrder.at(-1)!);
    act(() => set().copyVfsFile("best.sav", "mine.txt", data));
    expect(vi.mocked(machine.uploadVfsFile).mock.lastCall).toEqual(["mine.txt", data]);
    expect(set().workingFiles()).toEqual({});
    act(() => set().copyVfsFile("best.sav", "too large.txt", bytes("12345")));
    act(() => set().stageVfsFile("mine.txt", "1"));
    act(() => set().copyVfsFile("mine.txt", "copy.txt", bytes("1")));
    expect(set().workingFiles()).toEqual({ "too large.txt": bytes("12345"), "mine.txt": bytes("1"), "copy.txt": bytes("1") });
  });
});

describe("a store that does not take the student's own files", () => {
  it("has each one named that is not in it, over the limit or not, until it is", async () => {
    const { set } = setup({ isHome: true });
    const told: [string[], boolean][] = [];
    set().writtenRef.current = written({ ownUnstored: (names, isOver) => void told.push([names, isOver]) });
    act(() => set().stageVfsFile("a.txt", "1"));
    await waitFor(() => expect(told.at(-1)).toEqual([[], false]));
    persistMock.savePersistedVfs.mockResolvedValue("refused");
    act(() => set().stageVfsFile("b.txt", "2"));
    await waitFor(() => expect(told.at(-1)).toEqual([["b.txt"], false]));
    persistMock.savePersistedVfs.mockResolvedValue("over");
    await act(async () => void (await set().removeVfsFile("a.txt")));
    await waitFor(() => expect(told.at(-1)).toEqual([["a.txt", "b.txt"], true]));
    persistMock.savePersistedVfs.mockResolvedValue("stored");
    act(() => set().stageVfsFile("c.txt", "3"));
    await waitFor(() => expect(told.at(-1)).toEqual([[], false]));
  });

  it("has them named after a second without an answer", async () => {
    vi.useFakeTimers();
    deferRead();
    const { set } = setup({ isHome: true });
    const ownUnstored = vi.fn();
    set().writtenRef.current = written({ ownUnstored });
    act(() => set().stageVfsFile("a.txt", "1"));
    vi.advanceTimersByTime(999);
    expect(ownUnstored).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ownUnstored).toHaveBeenCalledWith(["a.txt"], false);
    vi.useRealTimers();
  });

  it("puts nothing on a machine whose run has begun without them", async () => {
    const answer = deferRead();
    const { machine, set } = setup({ isHome: true });
    const areLate = vi.fn(() => true);
    set().writtenRef.current = written({ areLate });
    await act(async () => answer({ "input.txt": bytes("1") }));
    expect(areLate).toHaveBeenCalledWith(["input.txt"]);
    expect(machine.putFilesBack).not.toHaveBeenCalled();
    act(() => set().applySeeds());
    expect(uploads(machine)).toEqual([["input.txt", "1"]]);
  });
});

describe("a program handoff's files", () => {
  it("lands beside the home directory, with the program winning a name collision", () => {
    const { machine, set } = setup({ isHome: true });
    act(() => set().stageVfsFile("mine.txt", "student file"));
    act(() =>
      set().seedFromPayload({
        vfs: { "numbers.txt": "1 2 3\n", "mine.txt": "fixture wins" },
      }),
    );
    const delivered = uploads(machine);
    expect(delivered).toContainEqual(["numbers.txt", "1 2 3\n"]);
    expect(delivered).toContainEqual(["mine.txt", "fixture wins"]);
    // The merged map, not just the payload, is what a later assemble restores.
    forgetUploads(machine);
    act(() => set().applySeeds());
    expect(uploads(machine).sort()).toEqual([
      ["mine.txt", "fixture wins"],
      ["numbers.txt", "1 2 3\n"],
    ]);
  });

  it("replaces the file set strictly in a sandbox surface", () => {
    // A lesson figure must see exactly its own fixtures, never a leftover.
    const { machine, set } = setup({ isHome: false });
    act(() => set().stageVfsFile("leftover.txt", "from the last figure"));
    act(() => set().seedFromPayload({ vfs: { "figure.txt": "only me" } }));
    forgetUploads(machine);
    act(() => set().applySeeds());
    expect(uploads(machine)).toEqual([["figure.txt", "only me"]]);
  });

  it("keeps the payload's stdin in a sandbox and drops it at home", () => {
    const sandbox = setup({ isHome: false });
    act(() => sandbox.set().seedFromPayload({ stdin: "7\n" }));
    act(() => sandbox.set().applySeeds());
    expect(sandbox.machine.pushStdin).toHaveBeenCalledWith("7\n");

    const home = setup({ isHome: true });
    act(() => home.set().seedFromPayload({ stdin: "7\n" }));
    act(() => home.set().applySeeds());
    expect(home.machine.pushStdin).not.toHaveBeenCalled();
  });

  it("seeds the files immediately, so the console's file list shows them", () => {
    const { machine, set } = setup({ isHome: true });
    act(() => set().seedFromPayload({ vfs: { "input.txt": "data\n" } }));
    expect(uploads(machine)).toEqual([["input.txt", "data\n"]]);
  });
});

describe("a running program's files", () => {
  it("are the machine's to refuse for every copy the page held, and the student's to replace", async () => {
    persistMock.loadPersistedVfs.mockImplementation(async () => ({ "stored.txt": bytes("1") }));
    const { machine, set } = setup({ isHome: true });
    // Read back late, at a load, and after an assemble.
    await set().readHome();
    act(() => set().seedFromPayload({ vfs: { "input.txt": "2" } }));
    act(() => set().applySeeds());
    expect(uploads(machine)).toHaveLength(5);
    expect(machine.uploadVfsFile).not.toHaveBeenCalled();
    forgetUploads(machine);
    act(() => set().stageVfsFile("input.txt", "3"));
    expect(machine.uploadVfsFile).toHaveBeenCalledTimes(1);
    expect(machine.putFilesBack).not.toHaveBeenCalled();
  });
});

describe("the user write paths", () => {
  it("stages a string write into the machine and the record", () => {
    const { machine, set } = setup({ isHome: true });
    act(() => set().stageVfsFile("lab5.s", "mov x0, 0\n"));
    expect(uploads(machine)).toEqual([["lab5.s", "mov x0, 0\n"]]);
    forgetUploads(machine);
    act(() => set().applySeeds());
    expect(uploads(machine)).toEqual([["lab5.s", "mov x0, 0\n"]]);
  });

  it("stages an uploaded byte array the same way", () => {
    const { machine, set } = setup({ isHome: true });
    const every = Uint8Array.from({ length: 256 }, (_, byte) => byte);
    const marked = new Uint8Array([0xef, 0xbb, 0xbf, 0x37, 0x0a]);
    act(() => set().stageVfsFile("data.bin", every));
    act(() => set().stageVfsFile("marked.txt", marked));
    act(() => set().stageVfsFile("empty.bin", new Uint8Array()));
    const all = [["data.bin", every], ["marked.txt", marked], ["empty.bin", new Uint8Array()]];
    expect(vi.mocked(machine.uploadVfsFile).mock.calls).toEqual(all);
    for (let assemble = 0; assemble < 2; assemble++) {
      forgetUploads(machine);
      act(() => set().applySeeds());
      expect(vi.mocked(machine.putFilesBack).mock.calls).toEqual([[all]]);
    }
    expect(set().workingFiles()).toEqual(Object.fromEntries(all));
  });

  it("forgets a removed file and reports the machine's verdict", async () => {
    const { machine, set } = setup({ isHome: true });
    act(() => set().stageVfsFile("a.txt", "1"));
    act(() => set().stageVfsFile("b.txt", "2"));
    let removed: boolean | undefined;
    await act(async () => {
      removed = await set().removeVfsFile("a.txt");
    });
    expect(removed).toBe(true);
    expect(machine.deleteVfsFile).toHaveBeenCalledWith("a.txt");
    forgetUploads(machine);
    act(() => set().applySeeds());
    expect(uploads(machine)).toEqual([["b.txt", "2"]]);
  });

  it("removes one of the student's own that the machine had no room for", async () => {
    const { machine, set } = setup({ isHome: true });
    vi.mocked(machine.deleteVfsFile).mockResolvedValue(false);
    act(() => set().stageVfsFile("a.txt", "1"));
    let removed: boolean | undefined;
    await act(async () => {
      removed = await set().removeVfsFile("a.txt");
    });
    expect([removed, set().workingFiles()]).toEqual([true, {}]);
  });

  it("still reports a delete the machine refused", async () => {
    const { machine, set } = setup({ isHome: true });
    vi.mocked(machine.deleteVfsFile).mockResolvedValue(false);
    let removed: boolean | undefined;
    await act(async () => {
      removed = await set().removeVfsFile("gone.txt");
    });
    expect(removed).toBe(false);
  });
});

describe("mirroring to the store", () => {
  it("writes the working set after every home-surface write, beside what the store had of it", async () => {
    const { set } = setup({ isHome: true });
    act(() => set().stageVfsFile("a.txt", "1"));
    await waitFor(() =>
      expect(persistMock.savePersistedVfs).toHaveBeenLastCalledWith({ "a.txt": bytes("1") }, {}),
    );
    act(() => set().stageVfsFile("b.txt", "2"));
    await waitFor(() =>
      expect(persistMock.savePersistedVfs).toHaveBeenLastCalledWith(
        { "a.txt": bytes("1"), "b.txt": bytes("2") },
        { "a.txt": bytes("1") },
      ),
    );
    await act(async () => {
      await set().removeVfsFile("a.txt");
    });
    await waitFor(() =>
      expect(persistMock.savePersistedVfs).toHaveBeenLastCalledWith({ "b.txt": bytes("2") }, { "a.txt": bytes("1"), "b.txt": bytes("2") }),
    );
  });

  it("never touches the store from a sandbox surface", async () => {
    const { set } = setup({ isHome: false });
    act(() => set().stageVfsFile("a.txt", "1"));
    act(() => set().seedFromPayload({ vfs: { "b.txt": "2" } }));
    await act(async () => {
      await set().removeVfsFile("a.txt");
    });
    act(() => set().persistWorkingSet());
    expect(persistMock.savePersistedVfs).not.toHaveBeenCalled();
    expect(persistMock.loadPersistedVfs).not.toHaveBeenCalled();
  });
});

describe("rehydrating the home directory", () => {
  it("loads the persisted files onto the machine once the hub is live", async () => {
    persistMock.loadPersistedVfs.mockImplementation(async () => ({
      "notes.txt": bytes("keep me\n"),
    }));
    const { machine } = setup({ isHome: true });
    await waitFor(() =>
      expect(uploads(machine)).toContainEqual(["notes.txt", "keep me\n"]),
    );
  });

  it("waits for the hub, then hydrates exactly once", async () => {
    persistMock.loadPersistedVfs.mockImplementation(async () => ({
      "notes.txt": bytes("keep me\n"),
    }));
    const { machine, rendered } = setup({ isHome: true, machineLoaded: false });
    expect(persistMock.loadPersistedVfs).not.toHaveBeenCalled();
    rendered.rerender({ machineLoaded: true });
    await waitFor(() => expect(persistMock.loadPersistedVfs).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(uploads(machine).length).toBe(1));
    rendered.rerender({ machineLoaded: true });
    expect(persistMock.loadPersistedVfs).toHaveBeenCalledTimes(1);
  });

  it("sits underneath whatever a boot handoff already staged", async () => {
    persistMock.loadPersistedVfs.mockImplementation(async () => ({
      "shared.txt": bytes("the stored copy"),
      "old.txt": bytes("still here"),
    }));
    const { machine, set } = setup({ isHome: true });
    // The link's fixtures land before the store's read resolves.
    act(() => set().seedFromPayload({ vfs: { "shared.txt": "the link's copy" } }));
    await waitFor(() => expect(uploads(machine)).toContainEqual(["old.txt", "still here"]));
    forgetUploads(machine);
    act(() => set().applySeeds());
    expect(uploads(machine).sort()).toEqual([
      ["old.txt", "still here"],
      ["shared.txt", "the link's copy"],
    ]);
  });

  it("stores a handoff that lands before the read-back only after it, with the stored files", async () => {
    const resolveRead = deferRead();
    const { set } = setup({ isHome: true });
    // A bundle link's payload carries no files.
    act(() => set().seedFromPayload({}));
    expect(persistMock.savePersistedVfs).not.toHaveBeenCalled();
    await act(async () => resolveRead({ "input.txt": bytes("mine") }));
    await waitFor(() => expect(persistMock.savePersistedVfs).toHaveBeenCalled());
    expect(persistMock.savePersistedVfs.mock.calls).toEqual([[{ "input.txt": bytes("mine") }, { "input.txt": bytes("mine") }]]);
  });

  it("still stores a held write when the store is empty or unavailable", async () => {
    for (const stored of [{}, null]) {
      persistMock.savePersistedVfs.mockClear();
      const resolveRead = deferRead();
      const { set } = setup({ isHome: true });
      act(() => set().seedFromPayload({ vfs: { "numbers.txt": "1 2 3\n" } }));
      await act(async () => resolveRead(stored));
      await waitFor(() =>
        expect(persistMock.savePersistedVfs.mock.calls).toEqual([
          [{ "numbers.txt": bytes("1 2 3\n") }, {}],
        ]),
      );
    }
  });

  it("uploads nothing when the store is empty or unavailable", async () => {
    persistMock.loadPersistedVfs.mockImplementation(async () => ({}));
    const empty = setup({ isHome: true });
    await waitFor(() => expect(persistMock.loadPersistedVfs).toHaveBeenCalled());
    expect(uploads(empty.machine)).toEqual([]);

    persistMock.loadPersistedVfs.mockImplementation(async () => null);
    const unavailable = setup({ isHome: true });
    await waitFor(() => expect(persistMock.loadPersistedVfs).toHaveBeenCalledTimes(2));
    expect(uploads(unavailable.machine)).toEqual([]);
  });

  it("never reads the store from a sandbox surface", async () => {
    setup({ isHome: false });
    await Promise.resolve();
    expect(persistMock.loadPersistedVfs).not.toHaveBeenCalled();
  });
});
