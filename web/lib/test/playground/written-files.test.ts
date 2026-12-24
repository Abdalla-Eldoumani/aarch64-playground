// @vitest-environment node
// What a program writes stays in the one folder: for its next run, for any
// other program, after a reload and in another tab. A tab is one
// keepWrittenFiles over a machine that only remembers what it was given, and
// every tab of a test shares the browser's disk.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepWrittenFiles } from "@/lib/playground/written-files";
import { installIdbStub, removeIdbStub } from "@/lib/test/playground/helpers/idb-stub";

const bytes = (text: string) => new TextEncoder().encode(text);

function openTab(staged: Record<string, string> = {}) {
  const onMachine = new Map<string, string>();
  const machine = {
    uploadVfsFile: vi.fn((name: string, data: Uint8Array) => void onMachine.set(name, new TextDecoder().decode(data))),
    deleteVfsFile: async (name: string) => onMachine.delete(name),
  };
  const files = keepWrittenFiles({ current: machine }, () => staged);
  return {
    wrote: (name: string, text: string) => files.wrote([[name, bytes(text)]]),
    remove: files.remove,
    /** An assemble clears the machine; these are the files the next run finds beside the staged ones. */
    nextRun: async () => {
      onMachine.clear();
      machine.uploadVfsFile.mockClear();
      await files.putBack();
      return Object.fromEntries(onMachine);
    },
    /** The same for a run that starts without waiting. */
    runAtOnce: () => {
      onMachine.clear();
      void files.putBack();
      return Object.fromEntries(onMachine);
    },
    uploads: () => machine.uploadVfsFile.mock.calls.length,
  };
}

beforeEach(() => installIdbStub(new Map()));

afterEach(() => {
  removeIdbStub();
  vi.useRealTimers();
});

describe("the files programs write", () => {
  it("are there for the next run, after a reload and in another tab", async () => {
    const tab = openTab();
    const other = openTab();
    expect(await other.nextRun()).toEqual({});
    tab.wrote("best.sav", "7");
    expect(await tab.nextRun()).toEqual({ "best.sav": "7" });
    expect(await openTab().nextRun()).toEqual({ "best.sav": "7" });
    expect(await other.nextRun()).toEqual({ "best.sav": "7" });
  });

  it("are there for a run that starts right after the assemble, and are uploaded once", async () => {
    const tab = openTab();
    tab.wrote("best.sav", "7");
    expect(tab.runAtOnce()).toEqual({ "best.sav": "7" });
    await tab.nextRun();
    expect(tab.uploads()).toBe(1);
  });

  it("are the ones written last, whichever tab wrote them", async () => {
    const [a, b] = [openTab(), openTab()];
    a.wrote("best.sav", "7");
    b.wrote("log.txt", "from b");
    a.wrote("best.sav", "8");
    expect(await a.nextRun()).toEqual({ "best.sav": "8", "log.txt": "from b" });
    b.wrote("best.sav", "9");
    await b.nextRun();
    expect(await a.nextRun()).toEqual({ "best.sav": "9", "log.txt": "from b" });
  });

  it("are gone from every tab once one removes them", async () => {
    const [a, b] = [openTab(), openTab()];
    a.wrote("best.sav", "7");
    a.wrote("log.txt", "kept");
    expect(await b.nextRun()).toHaveProperty(["best.sav"]);
    b.remove("best.sav");
    expect(await b.nextRun()).toEqual({ "log.txt": "kept" });
    expect(await a.nextRun()).toEqual({ "log.txt": "kept" });
  });

  it("never take the place of a file the student put there", async () => {
    const tab = openTab({ "input.txt": "as uploaded" });
    tab.wrote("input.txt", "written over");
    tab.wrote("constructor", "a name every object has");
    expect(await tab.nextRun()).toEqual({ constructor: "a name every object has" });
    // Nor does a file kept before the upload of the same name.
    openTab().wrote("input.txt", "an older run's");
    expect(Object.keys(await tab.nextRun())).toEqual(["constructor"]);
  });

  it("go oldest first past 16 files or 1 MiB, and one that is longer is not kept", async () => {
    const tab = openTab();
    for (let i = 0; i < 17; i++) tab.wrote(`${i}`, "x");
    tab.wrote("1", "written again, so the newest");
    tab.wrote("17", "x");
    const names = Object.keys(await tab.nextRun());
    expect(names).toHaveLength(16);
    expect(names).toContain("1");
    expect(names).not.toContain("0");
    expect(names).not.toContain("2");

    const most = "y".repeat(1024 * 1024 - 1);
    tab.wrote("large", most);
    tab.wrote("last", "z");
    expect(Object.keys(await tab.nextRun()).sort()).toEqual(["large", "last"]);
    tab.wrote("large", `${most}yy`);
    expect(await tab.nextRun()).toEqual({ last: "z" });
  });

  it("stay for as long as the page is open in a browser with no store", async () => {
    removeIdbStub();
    const tab = openTab();
    tab.wrote("best.sav", "7");
    expect(await tab.nextRun()).toEqual({ "best.sav": "7" });
    tab.remove("best.sav");
    expect(await tab.nextRun()).toEqual({});
  });

  it("hold a run up for one second at most when the store never answers", async () => {
    vi.useFakeTimers();
    (globalThis as Record<string, unknown>).indexedDB = { open: () => ({}) };
    const tab = openTab();
    tab.wrote("best.sav", "7");
    const run = tab.nextRun();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await run).toEqual({ "best.sav": "7" });
  });

  it("start over when the store holds something else under the name", async () => {
    installIdbStub(new Map<string, unknown>([["written-files", { "a.txt": "text" }]]));
    const tab = openTab();
    expect(await tab.nextRun()).toEqual({});
    tab.wrote("best.sav", "7");
    expect(await tab.nextRun()).toEqual({ "best.sav": "7" });
    expect(await openTab().nextRun()).toEqual({ "best.sav": "7" });
  });
});
