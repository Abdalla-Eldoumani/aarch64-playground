// Building in the terminal with gcc -c, as, several files and -o. What each line makes and says is what gcc and GNU
// as make and say on the course server, in the terminal's own words.
import { ADD2 } from "../programs.mjs";
import { has, holds, until } from "../say.mjs";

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

export default (check) => {
  const upload = async ({ page, where }, files) => {
    for (const [name, body] of Object.entries(files)) {
      await where.uploadFile(page, { name, mimeType: "text/plain", buffer: Buffer.from(body) });
      await page.waitForTimeout(300);
    }
  };
  /** Types a line on an empty screen and waits for its prompt: what it printed, a narrow screen's line ends taken out. */
  const said = async ({ page, where }, line) => {
    await where.shell(page, "clear");
    await until(() => where.shellText(page), (t) => t.trim() === "$", "the screen", "empty");
    await where.shell(page, line);
    const screen = async () => (await where.shellText(page)).replace(/\n/g, "").trim();
    await until(screen, (t) => t.length > 1 && /\$$/.test(t), line, "done");
    return (await screen()).replace(/\$$/, "");
  };

  check("a program of two files is built in the terminal, in one line and file by file", { ...NEW, at: ["wide", "tablet", "phone"] }, async (at) => {
    await upload(at, { "main.s": MAIN, "twice.s": TWICE });
    for (const lines of [["gcc -c main.s", "as twice.s -o twice.o", "gcc main.o twice.o -o prog"], ["gcc *.s -o ./prog"]]) {
      for (const line of lines) await has(async () => (await said(at, line)).replace(/\s/g, ""), new RegExp(`^\\$${line.replace(/\s/g, "").replace(/[.*]/g, "\\$&")}$`), `${line} says nothing`);
      await has(() => said(at, "./prog"), "twice 21 is 42", "the program");
      await has(() => said(at, "ls"), /main\.o\s*main\.s\s*prog\s*twice\.o\s*twice\.s/, "ls");
      await said(at, "rm prog");
    }
  });

  check("an error is told by the command that finds it on the server", NEW, async (at) => {
    await upload(at, { "main.s": MAIN, "bad.s": MAIN.replace("mov     w0, 0", "movq    w0, 0"), "hidden.s": TWICE.replace(".global", "//") });
    await has(() => said(at, "gcc -c bad.s"), /bad\.s: line 13: unknown mnemonic `movq'/, "a mistake in a line");
    await has(() => said(at, "gcc -c main.s hidden.s"), /hidden\.s\s*$/, "a missing name is no mistake yet");
    await has(() => said(at, "gcc main.o -o prog"), /main\.s: line 9: undefined reference to `twice'/, "it is one for the link");
    await has(() => said(at, "gcc main.o hidden.o -o prog"), /undefined reference to `twice'.*needs the line `\.global twice`/, "a label without .global");
    await has(() => said(at, "./prog"), "no such executable", "nothing was linked");
  });

  check("an object file keeps its source, and a build never takes the place of a student's file", NEW, async (at) => {
    const { page, where } = at;
    await upload(at, { "main.s": MAIN, "twice.s": TWICE, "thrice.s": TWICE.replace("w0, w0, w0", "w0, w0, w0, lsl 1"), "notes.o": "my notes" });
    await said(at, "gcc -c twice.s");
    await said(at, "cp thrice.s twice.s");
    await said(at, "gcc main.s twice.o -o prog");
    await has(() => said(at, "./prog"), "is 42", "the source as it was");
    await said(at, "gcc -c twice.s");
    await said(at, "gcc main.s twice.o -o prog");
    await has(() => said(at, "./prog"), "is 63", "and as it is now");
    await has(() => said(at, "gcc -c main.s -o notes.o"), "notes.o is a text file", "the build is refused");
    await has(() => said(at, "cat notes.o"), "my notes", "and the notes stay");
    await page.waitForTimeout(1000);
    await page.reload();
    await where.ready(page);
    await until(() => said(at, "ls"), (t) => /notes\.o/.test(t) && !/prog|twice\.o/.test(t), "the next visit", "the files, and nothing gcc made");
    await holds(async () => (await said(at, "./prog")).includes("no such executable"), "the program is built again when it is needed");
  });
};
