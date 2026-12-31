// Building in the terminal with gcc -c, as, several files and -o. What each line makes and says is what gcc and GNU
// as make and say on the course server, in the terminal's own words.
import { ADD2 } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0", open: { source: ADD2 } };
const MAIN = `        .data
fmt:    .string "twice 21 is %d\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, 21
        bl      twice
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
const TWICE = `        .text
        .balign 4
        .global twice
twice:  add     w0, w0, w0
        ret
`;
/** Reads two numbers and prints their sum. */
const SUM = MAIN.replace("twice 21 is", "the sum is").replace("        .text\n", 'in:     .string "%d"\n        .text\n').replace("[sp, -16]!", "[sp, -32]!").replace("[sp], 16", "[sp], 32")
  .replace("        mov     w0, 21\n        bl      twice\n        mov     w1, w0\n", [16, 20].map((at) => `        ldr     x0, =in\n        add     x1, x29, ${at}\n        bl      scanf\n`).join("") + "        ldp     w1, w2, [x29, 16]\n        add     w1, w1, w2\n");
/** A computer so slow that gcc takes a while: the emulator hears of everything late. */
const hearsLate = (page) =>
  page.evaluate(() => {
    const { postMessage } = Worker.prototype;
    Worker.prototype.postMessage = function (...message) {
      setTimeout(() => postMessage.apply(this, message), 150);
    };
  });

const squeezed = (text) => text.replace(/\s/g, "");

export default (check) => {
  const upload = async ({ page, where }, files) => {
    // One listener that stays: asked anew for each file, Firefox on Linux now and then brings no picker for the next.
    page.on("filechooser", () => {});
    for (const [name, body] of Object.entries(files)) {
      await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(body) });
      await page.waitForTimeout(300);
    }
  };
  const clear = async ({ page, where }) => {
    await where.shell(page, "clear");
    await until(() => where.shellText(page), (t) => t.trim() === "$", "the screen", "empty");
  };
  /** Types a line on an empty screen and waits for its prompt: what it printed, without its spaces. A row's last one is not in
   *  the page, and where the rows end is the terminal's to say. */
  const said = async (at, line) => {
    const { page, where } = at;
    await clear(at);
    await where.shell(page, line);
    const screen = async () => squeezed(await where.shellText(page));
    await until(screen, (t) => t.length > 1 && /\$$/.test(t), line, "done");
    return (await screen()).replace(/\$$/, "");
  };

  check("a program of two files is built in the terminal, in one line and file by file", { ...NEW, at: ["wide", "tablet", "phone"] }, async (at) => {
    await upload(at, { "main.s": MAIN, "twice.s": TWICE });
    for (const lines of [["gcc -c main.s", "as twice.s -o twice.o", "gcc main.o twice.o -o prog"], ["gcc *.s -o ./prog"]]) {
      for (const line of lines) await is(() => said(at, line), squeezed(`$ ${line}`), `${line} says nothing`);
      await has(() => said(at, "./prog"), squeezed("twice 21 is 42"), "the program");
      await has(() => said(at, "ls"), /main\.o\s*main\.s\s*prog\s*twice\.o\s*twice\.s/, "ls");
      await said(at, "rm prog");
    }
  });

  check("an error is told by the command that finds it on the server", NEW, async (at) => {
    await upload(at, { "main.s": MAIN, "bad.s": MAIN.replace("mov     w0, 0", "movq    w0, 0"), "hidden.s": TWICE.replace(".global", "//") });
    await has(() => said(at, "gcc -c bad.s"), squeezed("bad.s: line 13: unknown mnemonic `movq'"), "a mistake in a line");
    await has(() => said(at, "gcc -c main.s hidden.s"), /hidden\.s\s*$/, "a missing name is no mistake yet");
    await has(() => said(at, "gcc main.o -o prog"), squeezed("main.s: line 9: undefined reference to `twice'"), "it is one for the link");
    await has(() => said(at, "gcc main.o hidden.o -o prog"), /undefinedreferenceto`twice'.*needstheline`\.globaltwice`/, "a label without .global");
    await has(() => said(at, "./prog"), squeezed("no such executable"), "nothing was linked");
    await upload(at, { "hidden.s": TWICE.replace(".global", "/* for main */ .GLOBAL") });
    await said(at, "gcc main.o hidden.s -o prog");
    await has(() => said(at, "./prog"), squeezed("twice 21 is 42"), "a .global behind a comment, in capitals");
  });

  check("what is typed while gcc works waits: the next programs, and the input of one", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE, "sum.s": SUM });
    await said(at, "gcc sum.s -o sum");
    await clear(at);
    await hearsLate(page);
    await where.shell(page, "gcc main.s twice.s -o prog");
    for (const line of ["./sum", "3", "4", "./prog", "ls"]) {
      await page.keyboard.type(line);
      await page.keyboard.press("Enter");
    }
    await has(async () => (await where.shellText(page)).replace(/\s+/g, " "), /\$ \.\/sum the sum is 7 \[exit 0\] \$ \.\/prog twice 21 is 42 \[exit 0\] \$ ls main\.s prog sum sum\.s twice\.s \$/, "each in its turn");
  });

  check("run pressed while gcc works runs the page's program, and gcc says only what is true", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE });
    await clear(at);
    await hearsLate(page);
    await where.shell(page, "gcc main.s twice.s -o prog");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the page's output");
    await holds(async () => !/failed|undefined|nosuch/.test(squeezed(await where.shellText(page))), "no untrue word");
    await has(() => said(at, "./prog"), squeezed("twice 21 is 42"), "and what gcc built");
  });

  check("run after a build runs the program on the page, and not what gcc made", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE });
    await said(at, "gcc main.s twice.s -o prog");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the page's output");
  });

  check("run carries on a program of the terminal's that stands stopped, and it writes there", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "one.s": MAIN.replace("        bl      twice\n", "") });
    await said(at, "gcc one.s -o one");
    await where.clickMargin(page, 11);
    await where.view(page, "terminal");
    await has(() => said(at, "./one"), squeezed("did not finish"), "it stops at the dot");
    await where.press(page, "run");
    await has(async () => (await where.shellText(page)).replace(/\s+/g, " "), /finish\] twice 21 is 21 \[exit 0\] \$/, "its words, after the ones of the stop");
    await said(at, "gcc one.s -o one");
    await where.press(page, "step");
    await where.press(page, "run");
    await where.press(page, "run");
    await is(() => where.output(page), "twice 21 is 21\n", "one that gcc built and a step moved, in the console");
  });

  check("ctrl+c ends gcc, and what was typed for later is not run", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE });
    await clear(at);
    await hearsLate(page);
    await where.shell(page, "gcc main.s twice.s -o prog");
    await page.keyboard.type("./prog");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+c");
    await has(async () => (await where.shellText(page)).trim(), /\^C\s*\$$/, "the prompt");
    await has(() => said(at, "ls"), /ls\s*main\.s\s*twice\.s$/, "nothing was made");
  });

  check("what gcc made is still there after a visit to another page of the site", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE });
    await said(at, "gcc main.s twice.s -o prog");
    await page.getByRole("link", { name: /^learn/i }).first().click();
    await page.waitForURL(/\/learn/);
    await page.goBack();
    await where.ready(page);
    await has(() => said(at, "./prog"), squeezed("twice 21 is 42"), "the program");
  });

  check("an object file keeps its source, and a build never takes the place of a student's file", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE, "thrice.s": TWICE.replace("w0, w0, w0", "w0, w0, w0, lsl 1"), "notes.o": "my notes" });
    await said(at, "gcc -c twice.s");
    await said(at, "cp thrice.s twice.s");
    await said(at, "gcc main.s twice.o -o prog");
    await has(() => said(at, "./prog"), squeezed("is 42"), "the source as it was");
    await said(at, "gcc -c twice.s");
    await said(at, "gcc main.s twice.o -o prog");
    await has(() => said(at, "./prog"), squeezed("is 63"), "and as it is now");
    await has(() => said(at, "gcc -c main.s -o notes.o"), squeezed("notes.o is a text file"), "the build is refused");
    await has(() => said(at, "cat notes.o"), squeezed("my notes"), "and the notes stay");
    await page.waitForTimeout(1000);
    await page.reload();
    await where.ready(page);
    await until(() => said(at, "ls"), (t) => /notes\.o/.test(t) && !/prog|twice\.o/.test(t), "the next visit", "the files, and nothing gcc made");
    await holds(async () => (await said(at, "./prog")).includes(squeezed("no such executable")), "the program is built again when it is needed");
  });
};
