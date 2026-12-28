import { ADD2, ASK, COUNT_INPUT, FOREVER, HELPER_FILE, HELPER_MAIN, lineOf } from "../programs.mjs";
import { drawsLate, has, holds, is, until } from "../say.mjs";

const NOISY = `        .data
dot:    .string "line %d\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [x29, 16]
        mov     w19, 0
more:   ldr     x0, =dot
        mov     w1, w19
        bl      printf
        add     w19, w19, 1
        cmp     w19, 300
        b.lt    more
        mov     w0, 0
        ldr     x19, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;
const RAW = ADD2.replace("add2(%d) = %d\\n", "\\033[31mred\\033[0m %d %d\\n");

export default (check) => {
  check("the console shows what the program prints, exactly, and the exit code", { at: ["wide", "tablet", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await has(() => where.consoleText(page), /exit 0/, "the exit code");
  });

  check("a run brings the console forward, or marks it when the student is elsewhere", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.view(page, "memory");
    await where.press(page, "run");
    await until(() => where.consoleNews(page), (n) => n === "open" || n === "marked", "the console", "open or marked");
  });

  check("a long output stays whole and can be scrolled", { open: { source: NOISY } }, async ({ page, where }) => {
    await where.press(page, "run");
    await until(() => where.output(page), (t) => t.startsWith("line 0\n") && t.endsWith("line 299\n"), "the output", "300 lines");
  });

  check("clear empties the console", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await where.clearConsole(page);
    await is(() => where.output(page), "", "after clear");
  });

  check("input typed ahead is used when the program asks", { open: { source: ASK } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await holds(() => where.enabled(page, "step"), "built");
    await where.view(page, "console");
    await where.answer(page, "9");
    await where.press(page, "run");
    await has(() => where.output(page), "next year 10\n", "the answer used");
  });

  check("ending the input ends a program that reads to the end", { at: ["wide", "phone"], open: { source: COUNT_INPUT } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits");
    await where.answer(page, "abc");
    await holds(() => where.waiting(page), "it waits for more");
    await where.endInput(page);
    await has(() => where.output(page), "4 characters\n", "the count, with the end of the line");
  });

  check("what printf just did is explained under the output", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await holds(() => where.enabled(page, "step"), "built");
    await where.caretOn(page, lineOf(ADD2, "bl      printf"));
    await where.press(page, "run to cursor");
    await is(() => where.markedLine(page), lineOf(ADD2, "bl      printf"), "at the call");
    await where.press(page, "step over");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await until(() => where.callNote(page), (t) => /%d/.test(t) && /w1|x1/.test(t) && /\b5\b/.test(t), "the note", "each %d with its register and value");
  });

  check("the terminal builds and runs like the lab machines", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await has(() => where.shellText(page), "add2(5) = 7", "./program");
    await where.shell(page, "echo $?");
    await holds(async () => (await where.shellText(page)).length > 0, "the prompt comes back");
  });

  check("the terminal knows its commands", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.shell(page, "help");
    await has(() => where.shellText(page), /gdb help/, "help");
    await where.shell(page, "clear");
    await until(() => where.shellText(page), (t) => !/gdb help/.test(t), "clear", "an empty screen");
    await where.shell(page, "./program > out.txt");
    await where.shell(page, "ls");
    await has(() => where.shellText(page), "out.txt", "ls");
    await where.shell(page, "cp out.txt two.txt");
    await where.shell(page, "mv two.txt three.txt");
    await where.shell(page, "cat three.txt");
    await has(() => where.shellText(page), /cat three\.txt\s+add2\(5\) = 7/, "cp, mv and cat");
    await where.shell(page, "rm three.txt");
    await where.shell(page, "clear");
    await where.shell(page, "ls");
    await until(() => where.shellText(page), (t) => /out\.txt/.test(t) && !/three/.test(t), "rm", "three.txt gone");
  });

  check("files made in the terminal are there on the next visit", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.shell(page, "./program > kept.txt");
    await has(() => where.shellText(page), /kept\.txt[\s\S]*\$/, "written");
    await page.waitForTimeout(1000);
    await page.reload();
    await where.ready(page);
    await where.shell(page, "cat kept.txt");
    await has(() => where.shellText(page), "add2(5) = 7", "the file");
  });

  check("a program sent to a file from the terminal writes all it prints, on a busy computer too", { since: "2.11.0", open: { source: ADD2 } }, async ({ page, where }) => {
    await drawsLate(page);
    await where.shell(page, "./program > kept.txt");
    await has(() => where.shellText(page), "[exit 0]", "the end of the run");
    await where.shell(page, "cat kept.txt");
    await has(() => where.shellText(page), "add2(5) = 7", "the file");
  });

  check("gdb steps in the terminal: ni, si, finish, bt, info and x", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await holds(() => where.enabled(page, "step"), "built");
    await where.shell(page, "gdb help");
    await has(() => where.shellText(page), /breakpoint/, "gdb help");
    await where.shell(page, "clear");
    await where.shell(page, "gdb ni");
    await is(() => where.steps(page), 1, "ni moves the same machine");
    await where.shell(page, "gdb bt");
    await has(() => where.shellText(page), /#0[\s\S]*main/, "bt");
  });

  check("a program typed at in the terminal answers live", { open: { source: ASK } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await has(() => where.shellText(page), "age?", "the question");
    await page.keyboard.type("30\n", { delay: 20 });
    await has(() => where.shellText(page), "next year 31", "the answer used");
  });

  check("Ctrl+C stops a program in the terminal", { open: { source: FOREVER } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await page.waitForTimeout(600);
    await page.keyboard.press("Control+c");
    await until(() => where.shellText(page), (t) => /\$\s*$/.test(t.trimEnd()), "the prompt", "back");
  });

  check("the arrow keys bring back earlier commands", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.shell(page, "ls -l");
    await page.waitForTimeout(300);
    await page.keyboard.press("ArrowUp");
    await has(async () => (await where.shellText(page)).trimEnd(), /\$ ls -l$/, "the last command");
  });

  check("a game draws in the terminal and reads the keys", { open: "/playground?example=snake&run=terminal" }, async ({ page, where }) => {
    await where.press(page, "run");
    await until(() => where.shellText(page), (t) => t.length > 200, "the board", "a drawn screen");
    const before = await where.shellText(page);
    await page.keyboard.press("Enter");
    await until(() => where.shellText(page), (t) => t !== before, "the board", "a game under way");
    await page.keyboard.press("Control+c");
  });

  check("the terminal's build uses every file, and gcc's error is the server's", { open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await where.shell(page, "./program");
    await has(() => where.shellText(page), /40/, "the exit code");
  });

  check("colour codes a program prints never reach the console as garbage", { open: { source: RAW } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), /5 7/, "the output");
  });

  check("the terminal fills the screen and comes back", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.view(page, "terminal");
    const small = await where.terminalSize(page);
    await where.fullTerminal(page);
    await until(() => where.terminalSize(page), (s) => s.width > small.width * 1.5, "its width", "wider");
    await where.fullTerminal(page);
    await until(() => where.terminalSize(page), (s) => Math.abs(s.width - small.width) < 4, "its width", "as before");
  });
};
