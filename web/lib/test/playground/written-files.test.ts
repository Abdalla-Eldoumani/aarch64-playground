// @vitest-environment node
// What a program writes stays in the one folder: for its next run, for any
// other program, after a reload and in another tab. A tab is one
// keepWrittenFiles over a machine that only remembers what it was given, and
// every tab of a test shares the browser's disk.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepWrittenFiles } from "@/lib/playground/written-files";
import { installIdbStub, removeIdbStub } from "@/lib/test/playground/helpers/idb-stub";

const bytes = (text: string) => new TextEncoder().encode(text);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const MIB = 1024 * 1024;

function openTab({ staged = {} as Record<string, Uint8Array>, readHome = async () => {}, room = 32 } = {}) {
  const onMachine = new Map<string, string>();
  const told: string[] = [];
  const putFilesBack = vi.fn((files: [string, Uint8Array][]) => {
    for (const [name, data] of files) if (onMachine.size < room) onMachine.set(name, new TextDecoder().decode(data));
  });
  const files = keepWrittenFiles({ current: { putFilesBack } }, () => staged, readHome, (notKept) => told.push(notKept));
  const assemble = () => {
    onMachine.clear();
    const given = files.begin();
    putFilesBack(given);
    const refused = given.map(([name]) => name).filter((name) => !onMachine.has(name));
    if (refused.length > 0) files.refused(refused);
    return Object.fromEntries(onMachine);
  };
  return {
    ...files,
    write: (name: string, text: string) => files.wrote([[name, bytes(text)]]),
    /** The files the next run finds beside the staged ones: the hub waits for `ready`, then the page puts them back. */
    nextRun: async () => {
      await files.ready();
      return assemble();
    },
    assemble,
    onMachine: () => Object.fromEntries(onMachine),
    notKept: () => told.at(-1),
    /** The names in that note, and the first words of it. */
    lost: () => /: (.*?)\. /.exec(told.at(-1) ?? "")?.[1],
    why: () => told.at(-1)?.split(":")[0],
  };
}

beforeEach(() => void installIdbStub(new Map()));

afterEach(() => {
  removeIdbStub();
  vi.useRealTimers();
});

describe("the files programs write", () => {
  it("are there for the next run, after a reload and in another tab", async () => {
    const tab = openTab();
    const other = openTab();
    expect(await other.nextRun()).toEqual({});
    tab.write("best.sav", "7");
    expect(await tab.nextRun()).toEqual({ "best.sav": "7" });
    expect(await openTab().nextRun()).toEqual({ "best.sav": "7" });
    expect(await other.nextRun()).toEqual({ "best.sav": "7" });
  });

  it("are on the machine before the first assemble, so the console lists them", async () => {
    const tab = openTab();
    tab.write("best.sav", "7");
    await tab.ready();
    const reloaded = openTab();
    await vi.waitFor(() => expect(reloaded.onMachine()).toEqual({ "best.sav": "7" }));
  });

  it("are the ones written last, whichever tab wrote them", async () => {
    const [a, b] = [openTab(), openTab()];
    a.write("best.sav", "7");
    b.write("log.txt", "from b");
    a.write("best.sav", "8");
    await b.ready();
    expect(await a.nextRun()).toEqual({ "best.sav": "8", "log.txt": "from b" });
    await b.nextRun();
    b.write("best.sav", "9");
    await b.ready();
    expect(await a.nextRun()).toEqual({ "best.sav": "9", "log.txt": "from b" });
  });

  it("are stored in the order they were written, however late the store opens", async () => {
    const waits = [0, 30];
    const disk = new Map();
    const connections = installIdbStub(disk, () => sleep(waits.shift() ?? 0));
    const tab = openTab();
    await tab.ready();
    tab.write("best.sav", "7");
    await sleep(5);
    for (const score of ["8", "9", "10"]) tab.write("best.sav", score);
    await tab.ready();
    await sleep(40);
    // One left open would keep the browser from clearing the site's data; what waits is stored together.
    expect(connections).toEqual({ made: 3, open: 0 });
    expect(await openTab().nextRun()).toEqual({ "best.sav": "10" });
  });

  it("are as this page has them while the store still has an older one", async () => {
    vi.useFakeTimers();
    const disk = new Map([["written-files", new Map([["best.sav", bytes("old")]])]]);
    // The answer to what was asked before the write comes, and none after it.
    const waits = [10];
    installIdbStub(disk, () => sleep(waits.shift() ?? 1e9));
    const tab = openTab();
    await vi.advanceTimersByTimeAsync(10);
    tab.assemble();
    tab.write("best.sav", "new");
    const run = tab.nextRun();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await run).toEqual({ "best.sav": "new" });
  });

  it("are gone from every tab once one removes them", async () => {
    const [a, b] = [openTab(), openTab()];
    a.write("best.sav", "7");
    a.write("log.txt", "kept");
    await a.ready();
    expect(await b.nextRun()).toHaveProperty(["best.sav"]);
    expect(b.remove("best.sav", "any", false)).toBe(true);
    expect(b.remove("never.there", "any", false)).toBe(false);
    expect(await b.nextRun()).toEqual({ "log.txt": "kept" });
    expect(await a.nextRun()).toEqual({ "log.txt": "kept" });
  });

  it("are gone from the store too when the student removes one this tab no longer has, or never heard of", async () => {
    let isFull = false;
    installIdbStub(new Map(), undefined, () => isFull);
    const [a, b] = [openTab(), openTab()];
    a.write("log.txt", "x");
    await a.nextRun();
    b.write("other.txt", "y");
    await b.ready();
    isFull = true;
    // Sixteen newer ones push it out here, but not in a store that takes none of them.
    for (let n = 0; n < 16; n++) a.write(`n${n}.txt`, "n");
    await a.nextRun();
    expect(a.onMachine()).not.toHaveProperty(["log.txt"]);
    expect(a.remove("log.txt", "any", false)).toBe(true);
    await vi.waitFor(() => expect(a.notKept()).toMatch(/not stored: .*log\.txt.* The browser's storage/));
    a.ownUnstored(["log.txt"], false);
    expect(a.notKept()?.split("log.txt")).toHaveLength(2);
    isFull = false;
    await a.ready();
    // The student saw one of that name go: this is the other window's.
    expect(a.remove("other.txt", "any", true)).toBe(true);
    expect(await b.nextRun()).not.toHaveProperty(["log.txt"]);
    expect(b.onMachine()).not.toHaveProperty(["other.txt"]);
  });

  it("never take the place of a file the student put there", async () => {
    const tab = openTab({ staged: { "input.txt": bytes("as uploaded") } });
    tab.write("input.txt", "written over");
    tab.write("constructor", "a name every object has");
    expect(await tab.nextRun()).toEqual({ constructor: "a name every object has" });
    // A tab opened before the upload does not find it written over either.
    expect(Object.keys(await openTab().nextRun())).toEqual(["constructor"]);
    // Nor does a file kept before the upload of the same name.
    const older = openTab();
    older.write("input.txt", "an older run's");
    await older.ready();
    expect(Object.keys(await tab.nextRun())).toEqual(["constructor"]);
    // Nor before the student's own files are read back.
    const staged: Record<string, Uint8Array> = {};
    const readHome = async () => {
      await sleep(20);
      staged["input.txt"] = bytes("as uploaded");
    };
    expect(Object.keys(await openTab({ staged, readHome }).nextRun())).toEqual(["constructor"]);
  });

  it("go oldest first past 16 files or 1 MiB, and the page hears which, until the next run writes", async () => {
    const tab = openTab();
    for (let i = 0; i < 16; i++) tab.write(`${i}`, "x");
    await tab.ready();
    expect(tab.notKept()).toBe("");
    tab.write("16", "x");
    tab.write("1", "written again, so the newest");
    tab.write("17", "x");
    await vi.waitFor(() => expect(tab.lost()).toBe("0, 2"));
    const names = Object.keys(await tab.nextRun());
    expect(names).toHaveLength(16);
    expect(names).toContain("1");
    expect(names).not.toContain("0");
    expect(names).not.toContain("2");
    expect(tab.lost()).toBe("0, 2");

    // 1 MiB less one byte, then the last one: all the others go.
    const most = "y".repeat(MIB - 1);
    tab.write("large", most);
    tab.write("last", "z");
    await vi.waitFor(() => expect(tab.lost()?.split(", ")).toHaveLength(16));
    expect(Object.keys(await tab.nextRun()).sort()).toEqual(["large", "last"]);
    // One too large by itself stays as it last fit.
    tab.write("large", `${most}yy`);
    expect(tab.lost()).toBe("large");
    expect(await tab.nextRun()).toEqual({ last: "z", large: most });
    // One that fits again before the run is over is not named.
    tab.write("large", `${most}yy`);
    tab.write("large", "small again");
    await vi.waitFor(() => expect(tab.notKept()).toBe(""));
  });

  it("are named when they have grown too large, although the store only now answers for the smaller ones before", async () => {
    const tab = openTab();
    await tab.nextRun();
    tab.write("log.txt", "x".repeat(MIB));
    tab.write("log.txt", "x".repeat(MIB + 1));
    await tab.ready();
    expect([tab.why(), tab.lost()]).toEqual(["not kept for the next run", "log.txt"]);
    expect((await tab.nextRun())["log.txt"]).toHaveLength(MIB);
  });

  it("are named for each reason there is", async () => {
    let isFull = false;
    installIdbStub(new Map(), undefined, () => isFull);
    const tab = openTab();
    await tab.nextRun();
    isFull = true;
    tab.write("log.txt", "x");
    tab.older();
    tab.write("log.txt", "older");
    await vi.waitFor(() => expect(tab.notKept()).toMatch(/^not kept for the next run: log\.txt\. Once .* not stored: log\.txt\./));
    isFull = false;
    await tab.ready();
    expect(tab.notKept()).toMatch(/^not kept for the next run: log\.txt\. Once [^:]*$/);
    expect(await openTab().nextRun()).toEqual({ "log.txt": "x" });
  });

  it("are named until the console is cleared, unless they are still not stored", async () => {
    let isFull = false;
    installIdbStub(new Map(), undefined, () => isFull);
    const tab = openTab();
    tab.write("log.txt", "x");
    await tab.nextRun();
    tab.older();
    tab.write("log.txt", "y");
    expect(tab.notKept()).toMatch(/^not kept .*log\.txt.*save or a bookmark/);
    tab.cleared();
    expect(tab.notKept()).toBe("");
    // What is written while the next program is on its way is named after it.
    tab.write("log.txt", "yy");
    expect(tab.lost()).toBe("log.txt");
    isFull = true;
    await tab.nextRun();
    tab.write("new.txt", "z");
    await tab.ready();
    tab.cleared();
    expect([tab.why(), tab.lost()]).toEqual(["not stored", "new.txt"]);
  });

  it("tell the page what goes for a file another tab wrote", async () => {
    const [a, b] = [openTab(), openTab()];
    await b.ready();
    for (let i = 0; i < 16; i++) a.write(`${i}`, "x");
    await a.ready();
    b.write("16", "x");
    // Only the store knows of the others yet.
    expect(b.notKept()).toBe("");
    await b.ready();
    expect(b.lost()).toBe("0");
  });

  it("are put back newest first, so the one written last is there when the machine is nearly full", async () => {
    const tab = openTab({ room: 2 });
    for (const name of ["a", "b", "c"]) tab.write(name, name);
    expect(await tab.nextRun()).toEqual({ c: "c", b: "b" });
  });

  it("are told from the ones an earlier run left there", async () => {
    const tab = openTab({ staged: { "input.txt": bytes("as uploaded") } });
    tab.write("best.sav", "7");
    expect(tab.isThisRuns("best.sav")).toBe(true);
    await tab.nextRun();
    tab.write("log.txt", "8");
    tab.write("input.txt", "written over");
    expect(["best.sav", "log.txt", "input.txt"].map(tab.isThisRuns)).toEqual([false, true, true]);
  });

  it("stay for as long as the page is open in a browser with no store", async () => {
    removeIdbStub();
    const tab = openTab();
    tab.write("best.sav", "7");
    expect(await tab.nextRun()).toEqual({ "best.sav": "7" });
    expect([tab.why(), tab.lost()]).toEqual(["not stored", "best.sav"]);
    tab.remove("best.sav", "any", false);
    expect(await tab.nextRun()).toEqual({});
    expect(tab.notKept()).toBe("");
  });

  it("are named when the store takes nothing, last until the page is left, and are stored once it does", async () => {
    const disk = new Map();
    let isFull = false;
    installIdbStub(disk, undefined, () => isFull);
    const tab = openTab();
    await tab.nextRun();
    tab.write("log.txt", "xxxxx");
    await tab.nextRun();
    isFull = true;
    tab.write("log.txt", "xxxxxx");
    tab.write("new.txt", "n");
    await vi.waitFor(() =>
      expect(tab.notKept()).toBe(
        "not stored: log.txt, new.txt. The browser's storage is full or closed to this page, so a reload brings back what was there before.",
      ),
    );
    // The next run has it, writes on, and it is still named, although that run writes another file first.
    expect(await tab.nextRun()).toEqual({ "log.txt": "xxxxxx", "new.txt": "n" });
    tab.write("other.txt", "o");
    tab.write("log.txt", "xxxxxxx");
    await vi.waitFor(() => expect(tab.lost()?.split(", ").sort()).toEqual(["log.txt", "new.txt", "other.txt"]));
    expect(await openTab().nextRun()).toEqual({ "log.txt": "xxxxx" });
    isFull = false;
    await tab.nextRun();
    expect(tab.notKept()).toBe("");
    expect(await openTab().nextRun()).toEqual({ "log.txt": "xxxxxxx", "new.txt": "n", "other.txt": "o" });
  });

  it("stay when the machine had no room for them, and both that and what was then written there is named", async () => {
    const full = openTab();
    for (const name of ["log.txt", "b.txt", "c.txt"]) full.write(name, "xxxxx");
    await full.ready();
    const tab = openTab({ room: 2 });
    expect(await tab.nextRun()).toEqual({ "c.txt": "xxxxx", "b.txt": "xxxxx" });
    expect([tab.why(), tab.lost()]).toEqual(["not there for this run", "log.txt"]);
    tab.write("log.txt", "x");
    expect([tab.why(), tab.lost()]).toEqual(["not there for this run", "log.txt"]);
    tab.write("c.txt", "xxxxxx");
    expect(await openTab().nextRun()).toEqual({ "log.txt": "xxxxx", "b.txt": "xxxxx", "c.txt": "xxxxxx" });
  });

  it("stay when another window's run wrote there since this one was assembled, and are its own to copy but not to move", async () => {
    const [a, b] = [openTab(), openTab()];
    a.write("log.txt", "xx");
    await a.nextRun();
    await b.nextRun();
    for (const text of ["xxx", "xxxx", "xxxxx"]) {
      b.write("log.txt", text);
      await b.nextRun();
    }
    expect([a.whyNot("log.txt", true), a.whyNot("log.txt", false)]).toEqual([null, null]);
    a.write("log.txt", "xxx");
    await vi.waitFor(() => expect(a.notKept()).toMatch(/^not kept for the next run: log\.txt\. A program in another tab/));
    a.write("log.txt", "xxxa");
    expect(a.lost()).toBe("log.txt");
    expect([typeof a.whyNot("log.txt", true), a.whyNot("log.txt", false)]).toEqual(["string", null]);
    expect(await a.nextRun()).toEqual({ "log.txt": "xxxxx" });
    a.write("log.txt", "xxxxxa");
    expect(await b.nextRun()).toEqual({ "log.txt": "xxxxxa" });
  });

  it("go where mv puts them, but never take another window's newer one away", async () => {
    const [a, b] = [openTab(), openTab()];
    a.write("log.txt", "x");
    await a.nextRun();
    await b.nextRun();
    b.write("log.txt", "xx");
    await b.ready();
    // This window has not heard of it yet.
    expect(a.put("old.txt", bytes("x"))).toBe(true);
    const moved = a.version("log.txt");
    expect(a.remove("log.txt", moved, false)).toBe(true);
    await vi.waitFor(() => expect([a.why(), a.lost()]).toEqual(["still in your folder", "log.txt"]));
    expect(await b.nextRun()).toEqual({ "log.txt": "xx", "old.txt": "x" });
    // By now it has, and the version it moved is still the older one.
    expect(a.remove("log.txt", moved, true)).toBe(true);
    await a.ready();
    expect(await b.nextRun()).toHaveProperty(["log.txt"], "xx");
    // The same when both names go in at once.
    await a.nextRun();
    b.write("log.txt", "xxx");
    await b.ready();
    a.put("new.txt", bytes("xx"), "log.txt");
    await vi.waitFor(() => expect([a.why(), a.lost()]).toEqual(["still in your folder", "log.txt"]));
    expect(await b.nextRun()).toEqual({ "log.txt": "xxx", "old.txt": "x", "new.txt": "xx" });
    expect(a.put("large", new Uint8Array(MIB + 1))).toBe(false);
  });

  it.each([
    ["16 files", Array.from({ length: 16 }, (_, i) => [`lab${i}.txt`, "x"])],
    ["1 MiB", [["lab0.txt", "small"], ["lab1.txt", "x".repeat(700 * 1024)]]],
  ])("give no other one away for an mv in a folder of %s", async (_, had) => {
    const tab = openTab();
    for (const [name, text] of had) tab.write(name, text);
    await tab.ready();
    const [from, text] = had.at(-1)!;
    tab.put("report.txt", bytes(text), from);
    // The terminal takes the old name away on the machine first, and the store does not wait for that.
    await tab.ready();
    tab.remove(from, bytes(text), true);
    const names = [...had.slice(0, -1).map(([name]) => name), "report.txt"].sort();
    expect(Object.keys(await tab.nextRun()).sort()).toEqual(names);
    expect(Object.keys(await openTab().nextRun()).sort()).toEqual(names);
    expect(tab.lost()).toBeUndefined();
  });

  it("take their older version in the store along with an mv, also when the store refused the last write", async () => {
    let isFull = false;
    installIdbStub(new Map(), undefined, () => isFull);
    const tab = openTab();
    tab.write("log.txt", "x");
    await tab.nextRun();
    isFull = true;
    tab.write("log.txt", "xx");
    await tab.ready();
    tab.put("old.txt", bytes("xx"), "log.txt");
    tab.remove("log.txt", tab.version("log.txt"), true);
    isFull = false;
    expect(await tab.nextRun()).toEqual({ "old.txt": "xx" });
    expect(tab.notKept()).toBe("");
    expect(await openTab().nextRun()).toEqual({ "old.txt": "xx" });
  });

  it("go with an mv whether or not the store has them yet, but not when the program writes there again", async () => {
    const tab = openTab();
    await tab.nextRun();
    for (const isStored of [true, false]) {
      tab.write("log.txt", "x");
      const moved = tab.version("log.txt");
      if (isStored) await tab.ready();
      tab.remove("log.txt", moved, true);
      expect(await tab.nextRun()).toEqual({});
    }
    tab.write("log.txt", "x");
    const moved = tab.version("log.txt");
    tab.write("log.txt", "xx");
    tab.remove("log.txt", moved, true);
    expect(await tab.nextRun()).toEqual({ "log.txt": "xx" });
  });

  it("hold an assemble up for one second when the store never answers, and only once", async () => {
    vi.useFakeTimers();
    (globalThis as Record<string, unknown>).indexedDB = { open: () => ({}) };
    const tab = openTab();
    tab.write("best.sav", "7");
    const run = tab.nextRun();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await run).toEqual({ "best.sav": "7" });
    const again = tab.nextRun();
    await vi.advanceTimersByTimeAsync(0);
    expect(await again).toEqual({ "best.sav": "7" });
  });

  it("stay as they were when a machine that shows an older moment writes to them, and the page hears so", async () => {
    const tab = openTab({ staged: { "input.txt": bytes("as uploaded") } });
    tab.write("log.txt", "xxxxx");
    await tab.nextRun();
    tab.older();
    tab.write("log.txt", "x");
    tab.write("new.txt", "n");
    tab.write("input.txt", "the student's, which no run keeps");
    expect(tab.notKept()).toBe(
      "not kept for the next run: log.txt, new.txt. Once a save or a bookmark is loaded, files stay as they were until the next assemble. " +
        "not kept for the next run: input.txt. You put it there, so every run gets it as you did.",
    );
    expect(tab.whyNot("log.txt", false)).toMatch(/Assemble first/);
    expect(await tab.nextRun()).toEqual({ "log.txt": "xxxxx" });
    expect(await openTab().nextRun()).toEqual({ "log.txt": "xxxxx" });
  });

  describe("with a store that answers after the run has begun", () => {
    let answer = () => {};
    let disk = new Map<string, unknown>();
    const onDisk = () =>
      Object.fromEntries(
        [...((disk.get("written-files") ?? new Map()) as Map<string, Uint8Array>)].map(([name, data]) => [
          name,
          new TextDecoder().decode(data),
        ]),
      );
    /** A page that opens on `files`, whose store answers nothing until `answer`. */
    async function openLate(files: Record<string, string>) {
      vi.useFakeTimers();
      disk = new Map([["written-files", new Map(Object.entries(files).map(([name, text]) => [name, bytes(text)]))]]);
      hold();
      const tab = openTab();
      expect(await firstRun(tab)).toEqual({});
      return tab;
    }
    /** From here on the store answers nothing until `answer`. */
    function hold() {
      let isLate = true;
      const wait: (() => void)[] = [];
      answer = () => {
        isLate = false;
        wait.splice(0).forEach((go) => go());
      };
      installIdbStub(disk, () => (isLate ? new Promise((resolve) => wait.push(resolve)) : Promise.resolve()));
    }
    async function firstRun(tab: ReturnType<typeof openTab>) {
      const run = tab.nextRun();
      await vi.advanceTimersByTimeAsync(1_000);
      return run;
    }
    const answered = async () => {
      answer();
      await vi.advanceTimersByTimeAsync(10);
    };

    it("never give way to what that run writes, then or later, and the page hears so", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      tab.write("log.txt", "x");
      await vi.advanceTimersByTimeAsync(1_000);
      expect([tab.why(), tab.lost()]).toEqual(["not stored", "log.txt"]);
      await answered();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx" });
      expect(tab.notKept()).toBe(
        "not there for this run: log.txt. The browser's storage answered after the program had started. What this run writes there is not kept.",
      );
      tab.write("log.txt", "xx");
      expect(tab.lost()).toBe("log.txt");
      await tab.ready();
      expect(await tab.nextRun()).toEqual({ "log.txt": "xxxxx" });
      // That one had it, so what it writes is kept.
      tab.write("log.txt", "xxxxxx");
      await tab.ready();
      expect(onDisk()).toEqual({ "log.txt": "xxxxxx" });
      expect(tab.notKept()).toBe("");
    });

    it("are named although the run writes nothing there, and the student's own that come as late are too", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      expect(tab.areLate(["input.txt"])).toBe(true);
      await answered();
      expect([tab.why(), tab.lost()]).toEqual(["not there for this run", "input.txt, log.txt"]);
      tab.ended();
      expect(tab.areLate(["input.txt"])).toBe(false);
    });

    it("stay although the run first writes to them after the answer", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      await answered();
      tab.write("log.txt", "x");
      await tab.ready();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx" });
    });

    it("take in the files the store did not have, as they are written on", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      tab.write("new.txt", "n");
      await answered();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx", "new.txt": "n" });
      tab.write("new.txt", "nn");
      await tab.ready();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx", "new.txt": "nn" });
      expect(tab.lost()).toBe("log.txt");
    });

    it("are for the next run what the last one left, until the store says otherwise", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      tab.write("log.txt", "x");
      tab.write("new.txt", "n");
      expect(await firstRun(tab)).toEqual({ "log.txt": "x", "new.txt": "n" });
      tab.write("log.txt", "xx");
      tab.write("new.txt", "nn");
      await answered();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx", "new.txt": "nn" });
    });

    it("are written on by a run that did have them", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      await answered();
      await tab.nextRun();
      hold();
      // The store is slow once more, but nothing has changed in it since.
      expect(await firstRun(tab)).toEqual({ "log.txt": "xxxxx" });
      tab.write("log.txt", "xxxxxx");
      await answered();
      expect(onDisk()).toEqual({ "log.txt": "xxxxxx" });
    });

    it("stay when another tab wrote to them meanwhile", async () => {
      const tab = await openLate({ "log.txt": "x" });
      await answered();
      await tab.nextRun();
      hold();
      expect(await firstRun(tab)).toEqual({ "log.txt": "x" });
      disk.set("written-files", new Map([["log.txt", bytes("xxxxx")]]));
      tab.write("log.txt", "xx");
      await answered();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx" });
    });

    it("are gone when the student removed them, and the run's own then stays", async () => {
      const tab = await openLate({ "log.txt": "xxxxx", "best.sav": "7" });
      tab.write("log.txt", "x");
      expect(tab.remove("log.txt", "any", false)).toBe(true);
      // Nobody has seen this one yet, and rm says so.
      expect(tab.remove("best.sav", "any", false)).toBe(false);
      tab.write("log.txt", "xx");
      await answered();
      expect(onDisk()).toEqual({ "log.txt": "xx", "best.sav": "7" });
    });

    it("make way for the run's own once the student has removed the one it missed", async () => {
      const tab = await openLate({ "log.txt": "xxxxx" });
      tab.write("log.txt", "x");
      await answered();
      tab.remove("log.txt", "any", false);
      tab.write("log.txt", "xx");
      await tab.ready();
      expect(onDisk()).toEqual({ "log.txt": "xx" });
    });

    it("stay when the store failed at first", async () => {
      vi.useFakeTimers();
      disk = new Map([["written-files", new Map([["log.txt", bytes("xxxxx")]])]]);
      const broken = { open: vi.fn(() => { throw new Error("not now"); }) };
      (globalThis as Record<string, unknown>).indexedDB = broken;
      const tab = openTab();
      expect(await firstRun(tab)).toEqual({});
      installIdbStub(disk);
      tab.write("log.txt", "x");
      await tab.ready();
      expect(onDisk()).toEqual({ "log.txt": "xxxxx" });
    });
  });

  it("start over when the store holds something else under the name", async () => {
    installIdbStub(new Map<string, unknown>([["written-files", { "a.txt": "text" }]]));
    const tab = openTab();
    expect(await tab.nextRun()).toEqual({});
    tab.write("best.sav", "7");
    expect(await tab.nextRun()).toEqual({ "best.sav": "7" });
    expect(await openTab().nextRun()).toEqual({ "best.sav": "7" });
  });
});
