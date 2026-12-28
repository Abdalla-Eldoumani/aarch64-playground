import { ADD2, MESSY, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const at = (text) => lineOf(ADD2, text);

export default (check) => {
  check("the code is saved as it is typed, and a reload brings it back", { at: ["wide", "phone"], open: "/playground" }, async ({ page, where, open }) => {
    await where.caretOn(page, 1);
    await page.keyboard.type("// mine", { delay: 90 });
    await has(() => where.source(page), "// mine", "the typed line");
    await page.waitForTimeout(1200);
    await page.reload();
    await where.ready(page);
    await has(() => where.source(page), "// mine", "after the reload");
  });

  check("code typed just before the page closes is kept", { since: "2.11.0", at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where, open }) => {
    await open("/playground");
    await where.caretOn(page, 1);
    await page.keyboard.type("// kept", { delay: 90 });
    await page.reload();
    await where.ready(page);
    await has(() => where.source(page), "// kept", "after the reload");
  });

  check("fast typing on a slow computer keeps every letter, in order", { since: "2.11.0", engines: ["chromium"], open: { source: ADD2 } }, async ({ page, context, where }) => {
    const words = "// one two three four five six seven eight";
    const cdp = await context.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
    await where.caretOn(page, 4);
    await page.keyboard.type(words, { delay: 40 });
    await has(() => where.source(page), words, "what was typed");
    await where.caretOn(page, 1);
    await page.keyboard.type(words, { delay: 5 });
    await has(() => where.source(page), `define(fp, x29)${words}`, "typed faster still");
  });

  check("the program is written in colour: names, registers, numbers, text and comments apart", { at: ["wide", "phone"], open: { source: ADD2 + "// a note\n" } }, async ({ page, where }) => {
    await until(() => where.colours(page), (n) => n >= 4, "colours", "at least 4");
  });

  check("Ctrl+Space lists names to finish the word, Tab takes one, and Enter only ends the line", { since: "2.11.0", open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("mov     w0, 5"));
    await page.keyboard.press("Enter");
    await page.keyboard.type("sub", { delay: 60 });
    await is(() => where.suggestions(page), [], "nothing opens by itself");
    await page.keyboard.press("Control+Space");
    await holds(async () => (await where.suggestions(page)).includes("subs"), "subs is offered");
    await page.keyboard.type("s");
    await page.keyboard.press("Tab");
    await page.keyboard.type(" x1, x1, x2", { delay: 40 });
    await page.keyboard.press("Enter");
    await page.keyboard.type("nop", { delay: 60 });
    await page.keyboard.press("Enter");
    await has(() => where.source(page), /subs x1, x1, x2\n\s*nop\n/, "two lines, as typed");
  });

  check("the list knows the program's own names", { since: "2.11.0", open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("mov     w0, 5"));
    await page.keyboard.press("Enter");
    await page.keyboard.type("mov sum", { delay: 60 });
    await page.keyboard.press("Control+Space");
    await holds(async () => (await where.suggestions(page)).includes("sum_r"), "sum_r is offered");
  });

  check("holding the pointer over an instruction says what it does", { open: { source: ADD2 } }, async ({ page, where }) => {
    await has(() => where.hoverText(page, at("ldr     w9"), "ldr"), /load/i, "ldr");
    await has(() => where.hoverText(page, at("fadd    d1"), "fadd"), /add/i, "fadd");
  });

  check("a frame too small for its slots is warned about in the editor", { open: { source: ADD2.replace("a_s = 16", "a_s = 40") } }, async ({ page, where }) => {
    await until(() => where.underlined(page), (u) => u.warnings > 0, "warnings", "at least one");
  });

  check("format lines the columns up", { open: { source: MESSY } }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+Shift+F`);
    await has(() => where.source(page), /^ +mov +x0, x1\n +add +x2,x3,x4/, "the formatted code");
  });

  check("Ctrl+/ comments a line out and back", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("mov     w0, 5"));
    await page.keyboard.press(`${await where.cmd(page)}+/`);
    await has(() => where.source(page), /\/\/ ?\s*mov {5}w0, 5|\s+\/\/ ?mov {5}w0, 5/, "commented out");
    await page.keyboard.press(`${await where.cmd(page)}+/`);
    await has(() => where.source(page), "\n        mov     w0, 5\n", "back again");
  });

  check("Ctrl+F finds text in the code, and Escape closes it", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, 1);
    await page.keyboard.press(`${await where.cmd(page)}+f`);
    await holds(() => where.findOpen(page), "the find box is open");
    await page.keyboard.press("Escape");
    await holds(async () => !(await where.findOpen(page)), "it has closed");
  });

  check("Ctrl+Z undoes an edit", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("mov     w0, 5"));
    await page.keyboard.type("0");
    await has(() => where.source(page), "mov     w0, 50", "the edit");
    await page.keyboard.press(`${await where.cmd(page)}+z`);
    await has(() => where.source(page), "mov     w0, 5\n", "undone");
  });

  check("Ctrl+S never opens the browser's save window or loses the code", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("mov     w0, 5"));
    await page.evaluate(() => window.addEventListener("keydown", (e) => e.key === "s" && setTimeout(() => (window.__taken = e.defaultPrevented)), { capture: true }));
    await page.keyboard.press(`${await where.cmd(page)}+s`);
    await is(() => page.evaluate(() => window.__taken), true, "the key is taken by the page");
    await has(() => where.source(page), "mov     w0, 5\n", "the code");
  });

  check("Tab indents in the editor, and Escape then Tab leaves it", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, at("nums:"));
    await page.keyboard.press("Tab");
    await has(() => where.source(page), /13[ \t]+\n/, "the indent");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    await holds(() => page.evaluate(() => !document.activeElement.closest(".monaco-editor, [data-editor]")), "the focus has left the editor");
  });

  check("a file dropped on the editor is opened", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.drop(page, "lab.s", "        .text\n        .balign 4\n        .global main\nmain:   mov     w0, 9\n        ret\n");
    await has(() => where.source(page), "mov     w0, 9", "the dropped code");
  });

  check("a code word can be read by a screen reader: the editor says how to leave it", { open: { source: ADD2 } }, async ({ page }) => {
    await holds(async () => (await page.getByRole("textbox", { name: /assembly source/ }).count()) > 0, "the editor's name");
  });
};
