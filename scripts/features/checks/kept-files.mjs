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
    await page.evaluate(() => {
      for (let n = 1 << 21; n > 0; ) {
        try {
          localStorage.setItem(`fill ${n} ${Math.random()}`, "x".repeat(n));
        } catch {
          n >>= 1;
        }
      }
    });
    const said = page.getByText("so what you type is not saved. Export the program to keep it.");
    await where.caretOn(page, 1);
    await where.insert(page, `// ${"typed ".repeat(20)}\n`);
    await until(() => said.count(), (n) => n === 1, "the notice", "one");
    await page.waitForTimeout(6000);
    await where.insert(page, "// more\n");
    await page.waitForTimeout(1500);
    await is(() => said.count(), 0, "the notice, after more typing");
  });
};
