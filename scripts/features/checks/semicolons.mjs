// A text after a `;`. It is a comment here, as it always was, and a statement to the course server's assembler, so an
// assemble says it: once in the console, on the text in the editor, and under gcc's own messages in the terminal.
import { has, holds, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const EVERY = ["wide", "tablet", "phone", "sideways"];
const SAID = "the text after ; is only a comment here, but code to the server. Write the comment with //.";
const HOVER = "The text after `;` is only a comment here, but code to the server. Write the comment with `//`.";
// GNU m4, as and qemu print 3 for it with `//` in the place of each `;`, and the page does with either.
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
const NOTE = program("mov w1, 3 ; the count");
const THREE = program("mov w1, 3 ; the count // of them", "nop ; mov w1, 7", "nop ; // nothing");
const count = (text, words) => text.split(words).length - 1;

export default (check) => {
  check("a text after a ; is told once, in the console and to a screen reader, and stays a comment", { ...NEW, at: EVERY, open: { source: THREE } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await until(() => where.consoleNews(page), (news) => news !== "none", "the console's tab", "open, or marked");
    await has(() => where.consoleText(page), `Line 6 and line 7: ${SAID}`, "the console's note");
    await has(() => where.said(page), `Line 6 and line 7: ${SAID}`, "the same words for a screen reader");
    await where.press(page, "run");
    await is(() => where.output(page), "3\n", "the output, with nothing after a ; run");
    await is(async () => count(await where.consoleText(page), SAID), 1, "how often it is said");
    await is(() => where.problem(page), "", "no problem");
  });

  check("the editor marks each text after a ; to its end, says why on hover, and lets go of a line that is mended", { ...NEW, open: { source: THREE } }, async ({ page, where }) => {
    await page.waitForTimeout(1200);
    await is(() => where.warned(page), [], "nothing marked before an assemble");
    await where.press(page, "assemble");
    await is(() => where.warned(page), ["; the count", "; mov w1, 7"], "what is marked");
    await has(() => where.hoverText(page, 6, "count"), HOVER, "the words over it");
    await page.mouse.move(5, 5);
    // `; mov w1, 7` becomes `// mov w1, 7`.
    await where.caretOn(page, 7);
    for (let n = 0; n < "; mov w1, 7".length; n++) await page.keyboard.press("Backspace");
    await page.keyboard.type("// mov w1, 7", { delay: 20 });
    await is(() => where.warned(page), ["; the count"], "what is marked then");
  });

  check("typing a ; brings no warning until the next assemble", { ...NEW, at: ["wide", "phone"], open: { source: program("mov w1, 3") } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.caretOn(page, 6);
    await page.keyboard.type(" ; three", { delay: 20 });
    await page.waitForTimeout(1200);
    await is(() => where.warned(page), [], "nothing marked while typing");
    await holds(async () => !(await where.consoleText(page)).includes(SAID), "nothing in the console");
    await where.press(page, "assemble");
    await has(() => where.consoleText(page), `Line 6: ${SAID}`, "the note");
  });

  check("a ; with nothing for the server after it is told nothing of", { ...NEW, at: ["wide", "phone"], open: { source: program("mov w1, 3 ;", "nop ; // ; the count", "nop ; /* a */ ;", "mov w2, ';' // ; three") } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "3\n", "the output");
    await holds(async () => !(await where.consoleText(page)).includes("the text after"), "no note");
    await is(() => where.warned(page), [], "nothing marked");
  });

  check("the text after a ; in a macro's body is marked where the define has it", { ...NEW, open: { source: `define(three, \`mov w1, 3 ; the count')\n${program("three")}` } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.consoleText(page), `Line 1: ${SAID}`, "the note");
    await is(() => where.warned(page), ["; the count"], "what is marked");
  });

  check("a text after a ; in another file is told with that file's name", { ...NEW, open: { source: program("bl three"), files: [{ name: "three.s", body: "        .global three\nthree:  mov w1, 3 ; the count\n        ret\n" }] } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => where.consoleText(page), `three.s line 2: ${SAID}`, "the note");
    await is(() => where.warned(page), [], "nothing marked in main.asm");
    await where.openFile(page, "three.s");
    await is(() => where.warned(page), ["; the count"], "what is marked in three.s");
  });

  check("gcc in the terminal says it under its own messages, for what m4 wrote too", { ...NEW, open: { source: program("mov w1, 3") } }, async ({ page, where }) => {
    // Without its spaces: where the terminal's rows end is the terminal's to say.
    const squeezed = (text) => text.replace(/\s/g, "");
    const printed = async () => squeezed(await where.shellText(page));
    // One listener that stays: asked anew for each file, Firefox on Linux now and then brings no picker for the next.
    page.on("filechooser", () => {});
    await where.uploadFile(page, { name: "count.asm", mimeType: "text/plain", buffer: Buffer.from(`define(n_r, w1)\n${NOTE.replace("w1", "n_r")}`) });
    await where.shell(page, "m4 count.asm > count.s");
    await where.shell(page, "gcc count.s -o count");
    await has(printed, squeezed("count.s: line 7: the text after ; is only a comment here"), "the warning");
    await where.shell(page, "./count");
    await has(() => where.shellText(page), /\n3\s/, "what it prints");
    await where.uploadFile(page, { name: "bad.s", mimeType: "text/plain", buffer: Buffer.from(NOTE.replace("mov     w0, 0", "mvo     w0, 0")) });
    await where.shell(page, "gcc bad.s -o bad");
    await has(printed, /bad\.s:line9:.*mvo.*bad\.s:line6:thetextafter;isonly/, "the error, and the warning under it");
  });

  check("a frame says nothing of a ; until its program is assembled there", { ...NEW, at: ["wide", "phone"] }, async ({ page, link, where }) => {
    await page.goto(link({ source: NOTE }, "?embed=1"));
    const box = await where.frame(page);
    await page.waitForTimeout(1200);
    await is(() => where.warned(page), [], "nothing marked");
    await holds(async () => !(await where.frameConsole(box)).includes(SAID), "nothing said");
    await where.framePress(box, "run");
    await is(() => where.frameOutput(box), "3\n", "the output");
    await has(() => where.frameConsole(box), `Line 6: ${SAID}`, "the note");
  });
};
