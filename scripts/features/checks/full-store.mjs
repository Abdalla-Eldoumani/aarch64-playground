// The notice that the program on screen is not saved, when the browser's storage for the site is full.
// After every step the storage itself says whether the text on screen is in it. A notice goes by itself,
// so each look counts, once, how many have been drawn since the page opened: waiting for one that must not come proves nothing.
import { holds } from "../say.mjs";

const program = (words) => `// ${words}
        .text
        .balign 4
        .global main
main:   mov     w0, 0
        ret
`;
/** One long word: the editor takes typing back word by word. */
const long = (word, times) => `// ${word} ${"typed_".repeat(times)}\n`;

const countNotices = (page) =>
  page.addInitScript(() => {
    window.__notices = 0;
    const seen = (node) => /storage for this site is full.* is not saved/.test(node.textContent ?? "") && window.__notices++;
    const watch = () => new MutationObserver((all) => all.forEach((one) => one.addedNodes.forEach(seen))).observe(document.documentElement, { childList: true, subtree: true });
    if (document.documentElement) watch();
    else addEventListener("DOMContentLoaded", watch);
  });
/** Takes every character of the storage that is left. */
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
const words = (text) => (text ?? "").replace(/\s+/g, " ").trim();
/** The programs in the storage: the open one, and the recent ones. */
const stored = (page) =>
  page.evaluate(() => [
    localStorage.getItem("aarch64-playground:auto-save:current"),
    ...JSON.parse(localStorage.getItem("aarch64-playground:auto-save:recent") ?? "[]").map(({ body }) => body),
  ]);

export default (check) => {
  const at = (what, run) =>
    check(`a full store says when the program on screen is in it no more, and only then: ${what}`, { since: "2.11.0" }, async ({ page, open, where }) => {
      await countNotices(page);
      const opens = async (source) => {
        await open({ source });
        await page.waitForTimeout(900);
      };
      // What can be opened again: the site's own programs, as they were loaded.
      const sites = [];
      let [wasLost, before] = [false, 0];
      const look = async (step) => {
        await page.waitForTimeout(1300);
        const shown = words(await where.source(page));
        const isLost = ![...sites, ...(await stored(page)).map(words)].includes(shown);
        const now = await page.evaluate(() => window.__notices);
        const [said, wanted] = [now - before, isLost && !wasLost ? 1 : 0];
        if (said !== wanted) throw new Error(`${step}: the text is ${isLost ? "nowhere" : "stored"}, and was ${wasLost ? "nowhere" : "stored"}: wanted ${wanted} notices, got ${said}`);
        [wasLost, before] = [isLost, now];
        return isLost;
      };
      const type = async (text) => {
        await where.caretOn(page, 1);
        await page.keyboard.press("Home");
        await where.insert(page, text);
      };
      /** Presses the keys until the text on screen starts with this. */
      const until = async (keys, start) => {
        await page.locator(".monaco-editor").first().click({ position: { x: 160, y: 60 } });
        for (let n = 0; n < 10 && !(await where.source(page)).startsWith(start); n++) {
          await page.keyboard.press(keys);
          await page.waitForTimeout(150);
        }
        await holds(async () => (await where.source(page)).startsWith(start), `${keys} until ${start}`);
      };
      const cmd = await where.cmd(page);
      const undo = `${cmd}+z`;
      const redo = cmd === "Meta" ? "Meta+Shift+z" : "Control+y";
      const loadExample = async () => {
        await where.loadExample(page, (await where.examples(page))[1]);
        await holds(async () => !/^\/\/ (one|lab)/.test(await where.source(page)), "the example");
        const shown = await where.source(page);
        sites.push(words(shown));
        return shown.split("\n")[0];
      };
      await run({ page, where, opens, look, type, until, undo, redo, loadExample });
    });

  at("an example over my program, undone and redone", async ({ page, opens, look, type, until, undo, redo, loadExample }) => {
    await opens(program("one"));
    await type(long("lab", 60));
    await page.waitForTimeout(900);
    const example = await loadExample();
    await page.waitForTimeout(900);
    await fill(page);
    await look("the example");
    await until(undo, "// lab");
    await look("undo");
    await until(redo, example);
    await look("redo");
    await until(undo, "// lab");
    await look("undo again");
    await page.keyboard.insertText("x");
    await page.waitForTimeout(60);
    await page.keyboard.press(undo);
    await look("a letter and undo at once");
    await page.keyboard.insertText("x");
    await page.waitForTimeout(60);
    await page.keyboard.press("Backspace");
    await look("a letter and Backspace at once");
  });

  at("an example that finds no room", async ({ page, opens, look, type, until, undo, redo, loadExample }) => {
    await opens(program("one"));
    await type(long("lab", 60));
    await page.waitForTimeout(900);
    await fill(page);
    const example = await loadExample();
    await look("the example");
    await until(undo, "// lab");
    await look("undo");
    await until(redo, example);
    await look("redo");
  });

  at("a file that finds no room", async ({ page, where, opens, look, type, until, undo, redo }) => {
    await opens(program("one"));
    await type(long("lab", 60));
    await page.waitForTimeout(900);
    await fill(page);
    page.on("dialog", (asked) => asked.accept());
    await where.drop(page, "theirs.s", long("theirs", 300) + program("two"));
    if (!(await look("the file"))) throw new Error("the file found room, so nothing was tried");
    await until(undo, "// lab");
    await look("undo");
    await until(redo, "// theirs");
    await look("redo");
  });

  at("what is typed finds no room", async ({ page, opens, look, type, until, undo, redo }) => {
    await opens(program("one"));
    await fill(page);
    await type(long("big", 100));
    if (!(await look("typed"))) throw new Error("what was typed found room, so nothing was tried");
    await type("// more\n");
    await look("more typed");
    await until(undo, "// one");
    await look("undo");
    await until(redo, "// big");
    await look("redo");
  });

  at("a letter and back", async ({ page, opens, look, type, undo }) => {
    await opens(program("one"));
    await fill(page);
    await type("x");
    await page.waitForTimeout(60);
    await page.keyboard.press("Backspace");
    await look("a letter and Backspace at once");
    await page.keyboard.insertText("x");
    await page.waitForTimeout(60);
    await page.keyboard.press(undo);
    await look("a letter and undo at once");
    await page.keyboard.insertText("x");
    await look("the letter left there");
    await page.keyboard.press("Backspace");
    await look("and taken back");
  });

  // The room that the erased line frees goes to the version that assemble lists, so the undo finds none.
  at("a first line erased, assembled and brought back", async ({ page, where, opens, look, type, until, undo }) => {
    await opens(program("one"));
    await type(long("lab", 60));
    await page.waitForTimeout(900);
    await fill(page);
    await look("my program");
    await where.caretOn(page, 1);
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press("Delete");
    await look("its first line erased");
    await where.press(page, "assemble");
    await look("assembled");
    await until(undo, "// lab");
    if (!(await look("undo"))) throw new Error("the undone text found room, so nothing was tried");
  });
};
