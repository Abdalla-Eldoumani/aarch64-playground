// The files a program writes itself: one folder in the browser, like the student's on the course server.
import { has, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
/** Adds an x to a file of its own, then prints what the file holds. */
const tally = (file, print = "runs") => `// a tally in ${file}
        .bss
got:    .skip   64
        .text
path:   .string "${file}"
mark:   .string "x"
line:   .string "${print}: %s\\n"
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [x29, 16]
        mov     w0, -100
        ldr     x1, =path
        mov     w2, 02102               // O_RDWR | O_CREAT | O_APPEND
        mov     w3, 0644
        mov     x8, 56
        svc     0
        mov     w19, w0
        ldr     x1, =mark
        mov     x2, 1
        mov     x8, 64
        svc     0
        mov     w0, w19                 // back to the start, to read it all
        mov     x1, 0
        mov     w2, 0
        mov     x8, 62
        svc     0
        mov     w0, w19
        ldr     x1, =got
        mov     x2, 63
        mov     x8, 63
        svc     0
        ldr     x0, =line
        ldr     x1, =got
        bl      printf
        mov     w0, 0
        ldr     x19, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;

/** Writes 440 letters one by one with work in between, reads them back and counts the zero bytes, of which there are none. */
const letters = `// letters
        .bss
got:    .skip   512
        .text
path:   .string "letters.txt"
mark:   .string "x"
said:   .string "%d letters, %d of them zero\\n"
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        stp     x19, x20, [x29, 16]
        mov     w0, -100
        ldr     x1, =path
        mov     w2, 01102               // O_RDWR | O_CREAT | O_TRUNC
        mov     w3, 0644
        mov     x8, 56
        svc     0
        mov     w19, w0
        mov     w20, 440
next:   mov     w0, w19
        ldr     x1, =mark
        mov     x2, 1
        mov     x8, 64
        svc     0
        mov     w9, 1000
spin:   subs    w9, w9, 1
        b.ne    spin
        subs    w20, w20, 1
        b.ne    next
        mov     w0, w19
        mov     x1, 0
        mov     w2, 0
        mov     x8, 62
        svc     0
        mov     w0, w19
        ldr     x1, =got
        mov     x2, 512
        mov     x8, 63
        svc     0
        mov     w1, w0
        mov     w2, 0
        ldr     x10, =got
count:  cmp     w20, w1
        b.ge    done
        ldrb    w11, [x10, w20, uxtw]
        cmp     w11, 0
        cinc    w2, w2, eq
        add     w20, w20, 1
        b       count
done:   ldr     x0, =said
        bl      printf
        mov     w0, 0
        ldp     x19, x20, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;
/** What the first part of a program in two files calls to print. */
const SAY = `        .text
        .balign 4
        .global say
say:    stp     x29, x30, [sp, -16]!
        mov     x29, sp
        bl      printf
        ldp     x29, x30, [sp], 16
        ret
`;
/** Makes the files a to q, with a letter in each. */
const seventeen = `// seventeen
        .data
name:   .string "a"
        .text
said:   .string "made 17\\n"
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        stp     x19, x20, [x29, 16]
        ldr     x19, =name
        mov     w20, 17
next:   mov     w0, -100
        mov     x1, x19
        mov     w2, 0101                // O_WRONLY | O_CREAT
        mov     w3, 0644
        mov     x8, 56
        svc     0
        mov     w21, w0
        mov     x1, x19
        mov     x2, 1
        mov     x8, 64
        svc     0
        mov     w0, w21
        mov     x8, 57
        svc     0
        ldrb    w9, [x19]
        add     w9, w9, 1
        strb    w9, [x19]
        subs    w20, w20, 1
        b.ne    next
        ldr     x0, =said
        bl      printf
        mov     w0, 0
        ldp     x19, x20, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;
/** From the next page on, the browser's store of files answers this many milliseconds late. */
const storeIsLate = (page, ms) =>
  page.addInitScript((late) => {
    const { open } = IDBFactory.prototype;
    IDBFactory.prototype.open = function (...asked) {
      const real = open.apply(this, asked);
      const seen = { get result() { return real.result; } };
      real.onupgradeneeded = () => seen.onupgradeneeded?.();
      real.onsuccess = () => setTimeout(() => seen.onsuccess?.(), late);
      real.onerror = () => seen.onerror?.();
      return seen;
    };
  }, ms);
/** From the next page on, the browser's store of files answers nothing until the page's `answer()`. */
const storeWaits = (page) =>
  page.addInitScript(() => {
    const { open } = IDBFactory.prototype;
    let waiting = [];
    window.answer = () => {
      waiting.forEach((go) => go());
      waiting = null;
    };
    IDBFactory.prototype.open = function (...asked) {
      const real = open.apply(this, asked);
      if (!waiting) return real;
      const seen = { get result() { return real.result; } };
      real.onupgradeneeded = () => seen.onupgradeneeded?.();
      real.onsuccess = () => (waiting ? waiting.push(() => seen.onsuccess?.()) : seen.onsuccess?.());
      real.onerror = () => seen.onerror?.();
      return seen;
    };
  });
/** The browser's store of files takes nothing more, as on a full disk: each write ends its transaction. */
const storeIsFull = (page) =>
  page.evaluate(() => {
    const { put } = IDBObjectStore.prototype;
    IDBObjectStore.prototype.put = function (...asked) {
      const request = put.apply(this, asked);
      this.transaction.abort();
      return request;
    };
  });
/** The files the browser keeps, by name, asked once: a wait until they are right would miss a moment at which they are not. */
const kept = (page) =>
  page.evaluate(
    () =>
      new Promise((done, failed) => {
        const opening = indexedDB.open("aarch64-playground", 1);
        opening.onerror = failed;
        opening.onsuccess = () => {
          const read = opening.result.transaction("vfs").objectStore("vfs").get("written-files");
          read.onsuccess = () => {
            opening.result.close();
            done(Object.fromEntries([...(read.result ?? [])].map(([name, data]) => [name, new TextDecoder().decode(data)])));
          };
        };
      }),
  );

/** Without its spaces: where the terminal's rows end is the terminal's to say. */
const squeezed = (text) => text.replace(/\s/g, "");

export default (check) => {
  /** Assembles and runs what is open, and waits for this many x. */
  const runs = async (page, where, n, print = "runs") => {
    await where.press(page, "assemble");
    await where.press(page, "run");
    await is(() => where.output(page), `${print}: ${"x".repeat(n)}\n`, `run ${n}`);
  };

  check("a file a program writes is there for its next run, for the next program and in every window, until rm", { ...NEW, open: { source: tally("tally.txt") } }, async ({ page, context, link, where }) => {
    await runs(page, where, 1);
    await runs(page, where, 2);
    await where.caretOn(page, 1);
    await where.insert(page, "// an edit\n");
    await runs(page, where, 3);
    const another = link({ source: tally("tally.txt", "another program") });
    await page.goto(another);
    await where.ready(page);
    await runs(page, where, 4, "another program");
    await page.reload();
    await where.ready(page);
    await runs(page, where, 5, "another program");
    const second = await context.newPage();
    second.setDefaultTimeout(4000);
    await second.goto(another);
    await where.ready(second);
    await runs(second, where, 6, "another program");
    await runs(page, where, 7, "another program");
    await where.shell(page, "./program");
    await has(() => where.shellText(page), `another program: ${"x".repeat(8)}`, "a run in the terminal");
    await where.shell(page, "ls");
    await has(() => where.shellText(page), "tally.txt", "ls");
    await where.shell(page, "rm tally.txt");
    await until(() => where.shellText(page), (t) => /rm tally\.txt\s+\S*\$\s*$/.test(t.trimEnd()), "rm", "the prompt again");
    await runs(second, where, 1, "another program");
  });

  check("a program finds its own file whole when the browser's store answers late", NEW, async ({ page, open, where }) => {
    await storeIsLate(page, 250);
    await open({ source: letters });
    for (const _ of "1234") {
      await where.press(page, "assemble");
      await where.press(page, "run");
      await is(() => where.output(page), "440 letters, 0 of them zero\n", "what the program reads back");
    }
  });

  check("a file the student put there comes back as it was for every run", { ...NEW, open: { source: tally("mine.txt") } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "mine.txt", mimeType: "text/plain", buffer: Buffer.from("mine") });
    await has(() => where.consoleText(page), "mine.txt", "the file in the console");
    for (const _ of "12") {
      await where.press(page, "assemble");
      await where.press(page, "run");
      await is(() => where.output(page), "runs: minex\n", "what the program reads");
    }
  });

  for (const [thread, stored] of [["a worker", undefined], ["no worker", { "aarch64-playground:backend": "main" }]]) {
    check(`a save or a bookmark that is loaded leaves the files as the last run left them, with ${thread}`, { ...NEW, stored, open: { source: tally("log.txt") } }, async ({ page, where }) => {
      const stays = async (n, after) => {
        await page.waitForTimeout(800);
        const now = (await kept(page))["log.txt"];
        if (now !== "x".repeat(n)) throw new Error(`${after}: wanted ${n} x in the file, got ${now}`);
      };
      await where.press(page, "assemble");
      await where.press(page, "step");
      await is(() => where.steps(page), 1, "a step");
      await where.saveState(page, "the save");
      await where.bookmark(page, "the early one");
      await where.press(page, "run");
      await is(() => where.output(page), "runs: x\n", "run 1");
      for (const n of [2, 3, 4, 5]) await runs(page, where, n);
      const end = await where.steps(page);
      await where.bookmark(page, "the end");
      await stays(5, "five runs");

      await where.openState(page, "the end");
      await is(() => where.steps(page), end, "the steps of the bookmark");
      await stays(5, "the bookmark loaded, and nothing pressed after it");
      await has(() => where.said(page), `restored the end (step ${end}), with the files as they are now`, "what the page says of it");
      await runs(page, where, 6);

      for (const [n, name] of [[6, "the save"], [7, "the early one"]]) {
        await where.openState(page, name);
        await is(() => where.steps(page), 1, `the steps of ${name}`);
        await where.press(page, "step");
        await stays(n, `${name} loaded, and one step on`);
        await where.press(page, "run");
        await has(() => where.consoleText(page), "not kept for the next run: log.txt. Once a save or a bookmark is loaded, files stay as they were", "the note");
        await stays(n, `${name} loaded, and run on`);
        await runs(page, where, n + 1);
      }
    });
  }

  check("a bookmark's program finds the student's own files again", { ...NEW, open: { source: tally("mine.txt") } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "mine.txt", mimeType: "text/plain", buffer: Buffer.from("mine") });
    await has(() => where.consoleText(page), "mine.txt", "the file in the console");
    await where.press(page, "assemble");
    await where.press(page, "run");
    await is(() => where.output(page), "runs: minex\n", "what the run reads");
    const end = await where.steps(page);
    await where.bookmark(page, "the end");
    await where.clearConsole(page);
    await where.openState(page, "the end");
    await is(() => where.steps(page), end, "the steps of the bookmark");
    await is(() => where.output(page), "runs: minex\n", "what the bookmark's program reads");
  });

  check("a store that answers after the run has begun loses no file, and the console says what is not kept", { ...NEW, open: { source: tally("late.txt") } }, async ({ page, where }) => {
    for (const n of [1, 2, 3]) await runs(page, where, n);
    await page.waitForTimeout(500);
    await storeWaits(page);
    await page.reload();
    await where.ready(page);
    // It waits a second for the store, and then begins without the file.
    await runs(page, where, 1);
    await page.evaluate(() => window.answer());
    await has(() => where.consoleText(page), "not there for this run: late.txt. The browser's storage answered after the program had started", "the note");
    await runs(page, where, 4);
    await runs(page, where, 5);
    await is(async () => (await kept(page))["late.txt"], "xxxxx", "the file in the browser's storage");
  });

  check("a browser that takes no more files says which are not stored, and a reload brings back the last ones that were", { ...NEW, open: { source: tally("full.txt") } }, async ({ page, where }) => {
    for (const n of [1, 2, 3]) await runs(page, where, n);
    await page.waitForTimeout(500);
    await storeIsFull(page);
    for (const n of [4, 5]) await runs(page, where, n);
    await has(() => where.consoleText(page), "not stored: full.txt. The browser's storage is full", "the note");
    await is(async () => (await kept(page))["full.txt"], "xxx", "the file in the browser's storage");
    await page.reload();
    await where.ready(page);
    await runs(page, where, 4);
  });

  check("a file the machine has no room for beside an upload stays as it was, and the console names it", { ...NEW, open: { source: tally("log.txt") } }, async ({ page, where }) => {
    for (const n of [1, 2, 3]) await runs(page, where, n);
    await where.uploadFile(page, { name: "large.txt", mimeType: "text/plain", buffer: Buffer.alloc(4 * 1024 * 1024 - 2, "y") });
    await has(() => where.consoleText(page), "large.txt", "the upload in the console");
    await runs(page, where, 1);
    await has(() => where.consoleText(page), "not there for this run: log.txt. A program has room for 32 files, 4 MiB together", "the note");
    await page.waitForTimeout(500);
    await is(async () => (await kept(page))["log.txt"], "xxx", "the file in the browser's storage");
    await where.shell(page, "rm large.txt");
    await until(() => where.shellText(page), (t) => /rm large\.txt\s+\S*\$\s*$/.test(t.trimEnd()), "rm", "the prompt again");
    await runs(page, where, 4);
  });

  check("mv and cp in the terminal leave the later file alone while a save is loaded", { ...NEW, open: { source: tally("log.txt") } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.press(page, "run");
    await is(() => where.output(page), "runs: x\n", "run 1");
    await where.saveState(page, "early");
    for (const n of [2, 3]) await runs(page, where, n);
    await where.openState(page, "early");
    await where.shell(page, "mv log.txt old.txt");
    await has(async () => squeezed(await where.shellText(page)), squeezed("mv: log.txt: this one is from the save or the bookmark, and the later one stays. Assemble first"), "mv");
    await page.waitForTimeout(500);
    await is(() => kept(page), { "log.txt": "xxx" }, "the files in the browser's storage");
    await runs(page, where, 4);
    await where.shell(page, "mv log.txt old.txt");
    await is(() => kept(page), { "old.txt": "xxxx" }, "the files after an mv of the present one");
  });

  check("mv costs no other file its place in a full folder, and rm takes several names and a pattern", { ...NEW, open: { source: seventeen.replace("w20, 17", "w20, 16").replace("made 17", "made 16") } }, async ({ page, where }) => {
    const files = (names) => Object.fromEntries([...names].map((name) => [name, name]));
    /** Types a line on an empty screen and waits for its prompt: what it printed. */
    const said = async (line) => {
      await where.shell(page, "clear");
      await until(() => where.shellText(page), (t) => t.trim() === "$", "the screen", "empty");
      await where.shell(page, line);
      const screen = async () => (await where.shellText(page)).replace(/\n/g, "").trim();
      return until(screen, (t) => t.length > 1 && /\$$/.test(t), line, "done");
    };
    await where.press(page, "assemble");
    await where.press(page, "run");
    await is(() => where.output(page), "made 16\n", "the run");
    await is(() => kept(page), files("abcdefghijklmnop"), "the full folder");
    await said("mv p report");
    await is(() => kept(page), { ...files("abcdefghijklmno"), report: "p" }, "the folder after mv");
    await has(() => said("ls"), /report/, "ls after mv");
    await has(() => said("rm a none.txt b"), "rm: none.txt: no such file in vfs", "the name that was not there");
    await is(() => kept(page), { ...files("cdefghijklmno"), report: "p" }, "the folder after rm of two");
    await said("rm r*");
    await is(() => kept(page), files("cdefghijklmno"), "the folder after rm of a pattern");
    await said("cp c old/c");
    await is(() => kept(page), { ...files("cdefghijklmno"), "old/c": "c" }, "a copy in a folder");
    await said("rm old/*");
    await is(() => kept(page), files("cdefghijklmno"), "the folder's files after rm");
    await said("./program >made");
    await has(() => said("cat made"), "made 16", "what > in one word kept");
  });

  check("a save of another program leaves the files as the last run left them, and clear takes the note", { ...NEW, open: { source: tally("log.txt") } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.press(page, "step");
    await is(() => where.steps(page), 1, "a step");
    await where.saveState(page, "mine");
    await where.press(page, "run");
    await is(() => where.output(page), "runs: x\n", "run 1");
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+a`);
    await where.insert(page, tally("log.txt", "another"));
    for (const n of [2, 3]) await runs(page, where, n, "another");
    await where.openState(page, "mine");
    await is(() => where.steps(page), 1, "the steps of the save");
    await where.press(page, "run");
    await is(() => where.output(page), "runs: x\n", "the save's own program, with the file as it was then");
    await has(() => where.consoleText(page), "not kept for the next run: log.txt. Once a save or a bookmark is loaded", "the note");
    await page.waitForTimeout(500);
    await is(() => kept(page), { "log.txt": "xxx" }, "the file in the browser's storage");
    await where.clearConsole(page);
    await until(() => where.consoleText(page), (t) => !t.includes("not kept"), "the console after clear", "no note");
    await runs(page, where, 4);
  });

  check("an upload stays when a window that was open before uploads another", { ...NEW, open: { source: tally("log.txt") } }, async ({ page, context, where }) => {
    const second = await context.newPage();
    second.setDefaultTimeout(4000);
    await second.goto(page.url());
    await where.ready(second);
    const files = [[page, "one.bin", [0xff, 0x00, 0x31]], [second, "two.bin", [0x32, 0xfe]]];
    for (const [at, name, bytes] of files) {
      await where.uploadFile(at, { name, mimeType: "application/octet-stream", buffer: Buffer.from(bytes) });
      await has(() => where.consoleText(at), name, "the upload in the console");
      await at.waitForTimeout(500);
    }
    await page.reload();
    await where.ready(page);
    await has(() => where.consoleText(page), /one\.bin.*two\.bin/s, "both after a reload");
  });

  check("a program that gcc built from several files finds its files as Run's does, and gcc touches none", { ...NEW, open: { source: tally("both.txt") } }, async ({ page, where }) => {
    const parts = { "main.s": tally("both.txt").replace("bl      printf", "bl      say"), "say.s": SAY };
    // One listener that stays: asked anew for each file, Firefox on Linux now and then brings no picker for the next.
    page.on("filechooser", () => {});
    for (const [name, body] of Object.entries(parts)) {
      await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(body) });
      await has(() => where.consoleText(page), name, "the upload in the console");
    }
    await runs(page, where, 1);
    for (const [n, build] of [[2, "gcc main.s say.s -o both"], [5, "gcc -c main.s say.s; gcc main.o say.o -o both"]]) {
      for (const line of build.split("; ")) await where.shell(page, line);
      await is(() => kept(page), { "both.txt": "x".repeat(n - 1) }, `the files after ${build}`);
      for (const more of [0, 1]) {
        await where.shell(page, "./both");
        await has(() => where.shellText(page), new RegExp(`runs: x{${n + more}}\\s`), `run ${n + more}, in the terminal`);
      }
      await runs(page, where, n + 2);
    }
    await is(() => kept(page), { "both.txt": "x".repeat(7) }, "the files in the browser's storage");
  });

  check("the console names a file that is not kept, and how to remove one that is", { ...NEW, open: { source: seventeen } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.press(page, "run");
    await is(() => where.output(page), "made 17\n", "the run");
    await has(() => where.consoleText(page), "not kept for the next run: a.", "the file written first");
    await has(() => where.consoleText(page), "(to remove one, type rm and its name in the terminal)", "how to remove one");
  });

  check("the report of a run holds no file that another program left there", { ...NEW, open: { source: tally("private.txt") } }, async ({ page, link, where }) => {
    await runs(page, where, 1);
    await page.goto(link({ source: tally("mine.txt", "mine") }));
    await where.ready(page);
    await runs(page, where, 1, "mine");
    await has(() => where.consoleText(page), "private.txt", "the console's list");
    const report = (await where.tool(page, "diagnostic bundle")).getByRole("textbox").first();
    await has(() => report.inputValue(), "mine.txt", "the report");
    await until(() => report.inputValue(), (text) => !text.includes("private.txt"), "the report", "no word of private.txt");
  });
};
