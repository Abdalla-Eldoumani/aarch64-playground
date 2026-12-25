// The files a program writes itself: one folder in the browser, like the student's on the course server.
import { has, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const NOT_SAVED = "so what you type is not saved. Export the program to keep it.";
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
/** Fills what is left of the browser's storage for the site. */
const fill = (page) =>
  page.evaluate(() => {
    for (let n = 1 << 21; n > 0; ) {
      try {
        localStorage.setItem(`fill ${n} ${Math.random()}`, "x".repeat(n));
      } catch {
        n >>= 1;
      }
    }
  });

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

  check("a full store that does not take what is typed says so once", { ...NEW, open: { source: tally("a.txt") } }, async ({ page, where }) => {
    await page.waitForTimeout(800);
    await fill(page);
    const said = page.getByText(NOT_SAVED);
    await where.caretOn(page, 1);
    await where.insert(page, `// ${"typed ".repeat(20)}\n`);
    await until(() => said.count(), (n) => n === 1, "the notice", "one");
    await page.waitForTimeout(6000);
    await where.insert(page, "// more\n");
    await page.waitForTimeout(1500);
    await is(() => said.count(), 0, "the notice, after more typing");
  });

  check("a program opened into a full store says so once it is typed in, and not before", { ...NEW, open: { source: tally("a.txt") } }, async ({ page, open, where }) => {
    await page.waitForTimeout(800);
    await fill(page);
    page.on("dialog", (asked) => asked.accept());
    await open({ source: `${tally("b.txt")}// ${"opened ".repeat(60)}\n` });
    const said = page.getByText(NOT_SAVED);
    await page.waitForTimeout(1500);
    await is(() => said.count(), 0, "the notice, before any typing");
    await where.caretOn(page, 1);
    await where.insert(page, `// ${"typed ".repeat(20)}\n`);
    await until(() => said.count(), (n) => n === 1, "the notice", "one");
  });

  check("the console names a file that is not kept, and how to remove one that is", { ...NEW, open: { source: seventeen } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.press(page, "run");
    await is(() => where.output(page), "made 17\n", "the run");
    await has(() => where.consoleText(page), "Not kept for the next run: a.", "the file written first");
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
