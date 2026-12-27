// A text after a `;` that is a statement. The course server's assembler runs it, and so does the playground, with a
// note that a comment starts with `//`. What is no statement stays a comment (semicolons.mjs).
import { readFileSync } from "node:fs";
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const EVERY = ["wide", "tablet", "phone", "sideways"];
const RUNS = /the text after ; runs as another statement, here and on the server\. A comment starts with \/\//i;
const COMMENT = /the text after ; is only a comment here, but code to the server\. Write the comment with \/\//i;
const program = (...lines) => `fmt:    .string "%d\\n"
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
${lines.map((line) => `        ${line}\n`).join("")}        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
// Line 6 prints 7 on the server too: qemu ran the gcc build of it.
const SECOND = program("mov w1, 3 ; add w1, w1, 4");
const NOTE = program("mov w1, 3 ; the count");
const BRANCH = program("mov w1, 3 ; b done", "mov w1, 5", "done:");
const lines = (text) => text.split("\n").map((line) => line.trim()).filter(Boolean);
const { starter } = JSON.parse(readFileSync(new URL("../../../web/content/exercises/sum-to-n.json", import.meta.url), "utf8"));
/** An answer to that exercise with a `;` before every note, and one that writes the banned 55 in a note and nowhere else. */
const ANSWER = starter
  .replace(/ {8}\/\/ TODO: loop.*\n/, "        b       test\nloop:   add     sum_r, sum_r, i_r ; add     i_r, i_r, 1\ntest:   cmp     i_r, n_r // 55 when n is 10\n        b.le    loop\n")
  .replaceAll("//", ";");

export default (check) => {
  check("a statement after a ; runs, with a note that a comment starts with //", { ...NEW, at: EVERY, open: { source: SECOND } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "7", "the output");
    await has(() => where.consoleText(page), RUNS, "the console's note");
    await has(() => where.consoleText(page), "Line 6", "the line it names");
    await has(() => where.said(page), RUNS, "the same words for a screen reader");
    await is(() => where.commentsDrawn(page), "", "nothing drawn as a comment");
    await is(() => where.problem(page), "", "no problem");
  });

  check("a note after a ; is drawn as a comment, with a warning that it is code to the server", { ...NEW, at: EVERY, open: { source: NOTE } }, async ({ page, where }) => {
    await is(() => where.commentsDrawn(page), "; the count", "what is drawn as a comment");
    await where.press(page, "run");
    await has(() => where.output(page), "3", "the output");
    await has(() => where.consoleText(page), COMMENT, "the console's warning");
  });

  check("the editor marks the text after a ; and says on hover what it is", { ...NEW, open: { source: program("mov w1, 3 ; nop", "nop ; the count", "nop ; nop ; the end") } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.noted(page), ["; nop", "; nop"], "the statements marked");
    await is(() => where.warned(page), ["; the count", "; the end"], "the notes marked");
    await has(() => where.hoverText(page, 6, "nop"), /runs as another statement/, "the words over the statement");
    await has(() => where.hoverText(page, 7, "count"), /only a comment here, but code to the server/, "the words over the note");
    const both = await has(() => where.hoverText(page, 8, "end"), /only a comment here/, "the words over a note behind a statement");
    if (/runs as another statement/.test(both)) throw new Error(`the statement's words are over the note too: ${both}`);
  });

  check("a program with nothing after its ; is told nothing", { ...NEW, at: ["wide", "phone"], open: { source: program("mov w1, 3 ;", "nop ; // the count") } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "3", "the output");
    await holds(async () => !/the text after/i.test(await where.consoleText(page)), "no note");
    await is(() => where.commentsDrawn(page), "// the count", "what is drawn as a comment");
  });

  check("; b done is a branch when the program has a done:", { ...NEW, at: ["wide", "phone"], open: { source: BRANCH } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "3", "the branch is taken");
  });

  check("; b done is a comment, and drawn as one, when the program has no done:", { ...NEW, at: ["wide", "phone"], open: { source: BRANCH.replace("done:", "end:") } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.commentsDrawn(page), "; b done", "what is drawn as a comment");
    await has(() => where.output(page), "5", "no branch");
    await has(() => where.consoleText(page), COMMENT, "the console's warning");
  });

  check("which texts run does not turn on the order of the lines", { ...NEW, at: ["wide", "phone"], open: { source: program("nop ; j = i + 1", "nop ; i == a * b", "nop ; i = 6", "mov w1, j") } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "7\n", "the output");
    await has(() => where.consoleText(page), /Line 7: the text after ; is only a comment.* Line 6 and line 8: the text after ; runs as another/, "one note for both kinds");
  });

  check("a statement after a ; in another file runs, and is told with that file's name", { ...NEW, open: { source: program("bl seven"), files: [{ name: "seven.s", body: "        .global seven\nseven:  mov w1, 3 ; add w1, w1, 4\n        ret\n" }] } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "7\n", "the output");
    await has(() => where.consoleText(page), "seven.s line 2: the text after ; runs as another statement", "the note");
    await is(() => where.noted(page), [], "nothing marked in main.asm");
    await where.openFile(page, "seven.s");
    await is(() => where.noted(page), ["; add w1, w1, 4"], "what is marked in seven.s");
  });

  check("a frame runs the statement after a ; and says so", { ...NEW, at: ["wide", "phone"] }, async ({ page, link, where }) => {
    await page.goto(link({ source: SECOND }, "?embed=1"));
    const box = await where.frame(page);
    await where.framePress(box, "run");
    await is(() => where.frameOutput(box), "7\n", "the output");
    await has(() => where.frameConsole(box), RUNS, "the note");
  });

  check("a step marks which statement of its line is next", { ...NEW, at: EVERY, open: { source: SECOND } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.markedLine(page), 4, "the first line");
    await is(() => where.nextStatement(page), "", "a line that holds one has no mark of its own");
    await where.press(page, "step");
    await is(() => where.markedLine(page), 5, "after a step");
    await where.press(page, "step");
    await is(() => where.nextStatement(page), "mov w1, 3", "the first of line 6");
    await where.press(page, "step");
    await is(() => where.nextStatement(page), "add w1, w1, 4", "the second");
    await is(() => where.markedLine(page), 6, "on the same line");
    await where.press(page, "step");
    await is(() => where.nextStatement(page), "", "past the line");
    await where.view(page, "registers");
    await is(() => where.register(page, "x1"), 7n, "x1");
    await where.press(page, "back");
    await is(() => where.nextStatement(page), "add w1, w1, 4", "after a step back");
    await is(() => where.register(page, "x1"), 3n, "x1 then");
  });

  check("the machine code lists each statement of a line by itself", { ...NEW, open: { source: SECOND } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    const list = await where.view(page, "disassembly");
    await has(() => list.innerText(), /\w{8}\s+mov\s+w1, 3\s+\w+\s+\w+\s+add\s+w1, w1, 4\s/, "two rows");
  });

  check("a line edited after an assemble loses its marks, and undo brings them back", { ...NEW, open: { source: SECOND } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await is(() => where.noted(page), ["; add w1, w1, 4"], "what is marked");
    await where.caretOn(page, 6);
    await page.keyboard.type("0");
    await is(() => where.noted(page), [], "what is marked after a key");
    await page.keyboard.press(`${await where.cmd(page)}+z`);
    await is(() => where.noted(page), ["; add w1, w1, 4"], "what is marked after an undo");
  });

  check("an exercise is solved by an answer with a statement and its notes after a ;", { ...NEW, at: ["wide", "phone"], stored: { "aarch64-playground:practice:answer:sum-to-n": JSON.stringify({ kind: "write", source: ANSWER, version: 1, updatedAt: 1766000000000 }) } }, async ({ page, site, where }) => {
    await page.goto(`${site}/practice/sum-to-n`);
    await where.framePress(await where.frame(page), "check");
    await has(() => where.verdict(page), /8 of 8 checks/i, "the count");
  });

  check("a breakpoint on a line that holds several statements stops at the first", { ...NEW, open: { source: SECOND } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.clickMargin(page, 6);
    await where.press(page, "run");
    await is(() => where.nextStatement(page), "mov w1, 3", "where it stopped");
    await where.press(page, "run");
    await has(() => where.output(page), "7", "the output");
  });

  check("a crash after a call names the register its own statement read, not one of its neighbour's", { ...NEW, open: { source: program("ldr x9, =fmt", "mov x0, x9", "bl puts", "cmp x9, 3 ; mov x2, 0 ; ldr x1, [x2]") } }, async ({ page, where }) => {
    await where.press(page, "run");
    const words = await has(() => where.problem(page), /line 9/, "the line it stopped on");
    if (/x9/.test(words)) throw new Error(`x9 has nothing to do with it: ${words}`);
  });

  check("a misspelt name beside another statement is the only word marked, with what was meant", { ...NEW, at: ["wide", "phone"], open: { source: program("mvo w1, 3 ; add w1, w1, 4") } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.problem(page), "There is no instruction called mvo. Did you mean mov?", "what was meant");
    await is(() => where.wrongWord(page), "mvo", "the word under the wavy line");
  });

  check("gcc in the terminal builds the statement after a ;, and says so", { ...NEW, open: { source: NOTE } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "count.s", mimeType: "text/plain", buffer: Buffer.from(SECOND) });
    await where.shell(page, "gcc count.s -o count");
    await has(async () => lines(await where.shellText(page)).join(" "), /count\.s: line 6: the text after ; runs as another statement/, "the note");
    await where.shell(page, "./count");
    await has(() => where.shellText(page), /\n7\s/, "what it prints");
  });

  check("a note on what a register holds stays a comment, and the register a register", { ...NEW, at: ["wide", "phone"], open: { source: program("mov w1, 3", "ldr x9, =main ; x9 = main", "bl x9") } }, async ({ page, where }) => {
    await is(() => where.commentsDrawn(page), "; x9 = main", "what is drawn as a comment");
    await where.press(page, "assemble");
    await has(() => where.problem(page), /line 8: bl takes a name: blr goes to the address in x9/, "what is said of bl x9");
    await has(() => where.consoleText(page), COMMENT, "the console's warning");
  });

  check("files built one by one in the terminal say each note once, and the link follows the same rule", { ...NEW, open: { source: NOTE } }, async ({ page, where }) => {
    const said = async (line) => {
      await where.shell(page, "clear");
      await where.shell(page, line);
      return until(async () => lines(await where.shellText(page)).slice(1).join(" "), (text) => /\$$/.test(text), line, "done");
    };
    await where.uploadFile(page, { name: "one.s", mimeType: "text/plain", buffer: Buffer.from(program("nop ; bl seven", "nop ; b nowhere")) });
    await where.uploadFile(page, { name: "seven.s", mimeType: "text/plain", buffer: Buffer.from(".global seven\nnop ; seven: mov w1, 3 ; add w1, w1, 4 ; ret\n") });
    await has(() => said("gcc -c one.s seven.s"), /one\.s: line 6 and line 7: the text after ; runs.*seven\.s: line 2: the text after ; runs/, "gcc -c");
    const link = await has(() => said("gcc one.o seven.o -o prog"), /one\.s: line 7: the text after ; is only a comment here/, "the text whose name no file has");
    if (RUNS.test(link)) throw new Error(`the link says again what gcc -c said: ${link}`);
    await has(() => said("./prog"), /^7 /, "what it prints");
  });
};
