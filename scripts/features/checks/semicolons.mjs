// What a `;` does. The course server's assembler reads what follows one as another statement, and refuses a line
// where it is a note. Here the statement runs, the note is a comment, and the page says which it was.
import { has, holds, is } from "../say.mjs";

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

export default (check) => {
  check("a statement after a ; runs, with a note that a comment starts with //", { ...NEW, at: EVERY, open: { source: SECOND } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "7", "the output");
    await has(() => where.consoleText(page), RUNS, "the console's note");
    await has(() => where.consoleText(page), "Line 6", "the line it names");
    await has(() => where.said(page), RUNS, "the same words for a screen reader");
    await is(() => where.commentsDrawn(page), "", "nothing drawn as a comment");
  });

  check("a note after a ; is drawn as a comment, with a warning that it is code to the server", { ...NEW, at: EVERY, open: { source: NOTE } }, async ({ page, where }) => {
    await is(() => where.commentsDrawn(page), "; the count", "what is drawn as a comment");
    await where.press(page, "run");
    await has(() => where.output(page), "3", "the output");
    await has(() => where.consoleText(page), COMMENT, "the console's warning");
  });

  check("the editor marks the text after a ; and says on hover what it is", { ...NEW, open: { source: program("mov w1, 3 ; nop", "nop ; the count", "nop ; nop ; the end") } }, async ({ page, where }) => {
    await holds(async () => (await where.noted(page)) > 0 && (await where.underlined(page)).warnings > 0, "one mark of each kind");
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
    await is(() => where.commentsDrawn(page), "; b done", "what is drawn as a comment");
    await where.press(page, "run");
    await has(() => where.output(page), "5", "no branch");
    await has(() => where.consoleText(page), COMMENT, "the console's warning");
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

  check("gcc in the terminal says what became of the text after a ;", { ...NEW, open: { source: SECOND } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "count.s", mimeType: "text/plain", buffer: Buffer.from(NOTE) });
    await where.shell(page, "gcc count.s -o count");
    await has(async () => lines(await where.shellText(page)).join(" "), /count\.s: Line 6: the text after ; is only a comment here/, "the note");
    await where.shell(page, "./count");
    await has(() => where.shellText(page), /\n3\s/, "what it prints");
  });
};
