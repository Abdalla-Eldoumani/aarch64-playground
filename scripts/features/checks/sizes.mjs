import { ADD2, ASK } from "../programs.mjs";
import { has, holds, is, named, until } from "../say.mjs";

const NAMES = ["dark", "light", "high contrast", "midnight", "ember", "forest", "dusk", "paper", "glacier", "rose"];

export default (check) => {
  check("the ten themes are there by name, each looks different, and the choice is kept", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await is(() => where.themes(page), NAMES, "the names");
    const looks = new Set();
    for (const name of NAMES) {
      await where.pickTheme(page, name);
      await page.waitForTimeout(80);
      looks.add(await where.look(page));
    }
    await is(async () => looks.size, 10, "different looks");
    await where.pickTheme(page, "forest");
    const forest = await where.look(page);
    await page.reload();
    await where.ready(page);
    await is(() => where.look(page), forest, "after a reload");
  });

  check("a theme picked on one page is the theme of every page", { open: "/playground" }, async ({ page, site, where }) => {
    await where.pickTheme(page, "midnight");
    const chosen = await page.evaluate(() => document.documentElement.dataset.theme);
    for (const path of ["/", "/learn", "/practice", "/reference"]) {
      await page.goto(site + path);
      await is(() => page.evaluate(() => document.documentElement.dataset.theme), chosen, path);
    }
  });

  check("a link can carry a theme by its 2.10.0 name", {}, async ({ page, site, where }) => {
    for (const id of ["dark", "light", "high-contrast", "midnight", "ember", "forest", "dusk", "paper", "glacier", "rose"]) {
      await page.goto(`${site}/playground?theme=${id}`);
      await where.ready(page);
      await is(() => page.evaluate(() => document.documentElement.dataset.theme), id, id);
    }
  });

  check("a first visit follows the computer: light, dark, or more contrast", { context: { colorScheme: "dark" } }, async ({ page, elsewhere, site }) => {
    await page.goto(`${site}/`);
    await is(() => page.evaluate(() => document.documentElement.dataset.theme), "dark", "a dark computer");
    const light = await elsewhere({ colorScheme: "light" });
    await light.goto(`${site}/`);
    await is(() => light.evaluate(() => document.documentElement.dataset.theme), "light", "a light one");
    const more = await elsewhere({ contrast: "more" });
    await more.goto(`${site}/`);
    await is(() => more.evaluate(() => document.documentElement.dataset.theme), "high-contrast", "one that asks for contrast");
  });

  check("the parts of the playground can be resized by hand and by key, and stay that way", { open: { source: ADD2 } }, async ({ page, where }) => {
    const before = await where.editorSize(page);
    await where.dragSplit(page, -160);
    await until(() => where.editorSize(page), (s) => s.width < before.width - 90, "the editor", "narrower");
    const after = await where.editorSize(page);
    await page.waitForTimeout(600);
    await page.reload();
    await where.ready(page);
    await until(() => where.editorSize(page), (s) => Math.abs(s.width - after.width) < 12, "after a reload", "as it was left");
    await where.keySplit(page, "ArrowRight");
    await until(() => where.editorSize(page), (s) => s.width > after.width + 5, "with the arrow key", "wider");
    await where.resetSplit(page);
    await until(() => where.editorSize(page), (s) => Math.abs(s.width - before.width) < 12, "after a double click", "as it began");
  });

  check("text in a part of the playground can be made bigger, and stays bigger", { open: { source: ADD2 } }, async ({ page, where }) => {
    await is(() => where.zoom(page, "registers"), 100, "at the start");
    const bigger = await where.zoom(page, "registers", 1);
    await holds(async () => bigger > 100, "bigger");
    await page.reload();
    await where.ready(page);
    await is(() => where.zoom(page, "registers"), bigger, "after a reload");
  });

  check("Ctrl and the wheel make one part bigger, and not the whole page", { since: "2.11.0", open: { source: ADD2 } }, async ({ page, where }) => {
    await page.evaluate(() => window.addEventListener("wheel", (e) => setTimeout(() => (window.__taken = e.defaultPrevented)), { capture: true, passive: true, once: true }));
    await where.wheelZoom(page, "registers", -1);
    await is(() => page.evaluate(() => window.__taken), true, "the page takes the wheel, so the browser does not zoom too");
    await until(() => where.zoom(page, "registers"), (z) => z > 100, "the registers", "bigger");
  });

  check("a phone switches between the code, the registers, the console and the rest", { at: ["phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await is(() => where.phoneViews(page), ["code", "registers", "console", "more"], "the views");
    for (const name of ["registers", "console", "memory", "stack", "disassembly", "terminal", "watches", "converter", "memory watches", "saves", "checks"]) {
      const part = await where.view(page, name);
      await until(async () => (await part.innerText()).trim().length, (n) => n > 0, name, "something to read");
    }
  });

  check("a phone on its side keeps the code on screen beside the rest", { at: ["sideways"], open: { source: ADD2 } }, async ({ page, where }) => {
    await is(() => where.phoneViews(page), ["registers", "console", "more"], "the views");
    await where.view(page, "registers");
    await has(() => where.source(page), "define(fp, x29)", "the code");
    await holds(() => page.locator("textarea[aria-label='assembly source' i]").isVisible(), "the code is on screen");
  });

  check("a phone says what the last step wrote and opens the registers from there", { at: ["phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 3; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await has(() => where.lastWrite(page), /[xw]0\s*=?\s*(0x)?5\b/, "the last write");
    await where.openLastWrite(page);
    await is(() => where.phoneView(page), "registers", "the view");
  });

  check("a phone brings the console forward when a program asks for input", { at: ["phone"], open: { source: ASK } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.phoneView(page), "console", "the view");
    await holds(() => where.waiting(page), "it says it is waiting");
  });

  check("a phone's menu holds the program, the tools, the pages and the themes", { at: ["phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    const menu = await where.openMenu(page);
    for (const name of ["import assembly file", "copy source to clipboard", "share program", "diagnostic bundle", "tutorials", "walkthrough", "commands"]) await holds(() => menu.getByRole("button", named(name)).isVisible(), name);
    for (const name of ["Playground", "Learn", "Practice", "Reference"]) await holds(() => menu.getByRole("link", named(name)).isVisible(), name);
    await is(() => menu.getByRole("radio").count(), 10, "themes");
  });

  check("nothing on a phone is wider than the screen", { at: ["phone", "sideways"], open: { source: ADD2 } }, async ({ page, where, site }) => {
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    await holds(fits, "the playground");
    for (const path of ["/", "/learn", "/learn/pretest-loop", "/practice", "/practice/sum-to-n", "/reference"]) {
      await page.goto(site + path);
      await page.waitForTimeout(300);
      await holds(fits, path);
    }
  });

  check("a tablet shows the code beside the machine", { at: ["tablet"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
    await holds(async () => (await (await where.view(page, "registers")).isVisible()), "the registers beside the code");
  });

  check("a browser zoomed to twice the size still reaches every run control", { context: { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2 }, open: { source: ADD2 } }, async ({ page, where }) => {
    for (const name of ["assemble", "run", "step", "back", "reset"]) await holds(async () => (await page.getByRole("button", named(name)).last().boundingBox())?.y < 450, name);
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the output");
  });
};
