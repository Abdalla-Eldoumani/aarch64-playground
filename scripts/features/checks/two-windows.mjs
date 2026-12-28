// Two windows with the playground open, which share one store and see each other's writes a moment late.
import { has, is, until } from "../say.mjs";

const NEW = { since: "2.11.0" };
const lab = (name) => ({ source: `// ${name}\n        .text\n        .balign 4\n        .global main\nmain:   mov     w0, 7\n        ret\n`, files: [{ name: "more.s", body: `// more of ${name}\n` }] });

export default (check) => {
  check("two windows that each open something in the same moment lose neither's program", { ...NEW, open: lab("the first") }, async ({ page, context, site, link, where }) => {
    const other = await context.newPage();
    other.setDefaultTimeout(4000);
    await other.goto(`${site}/playground`);
    await where.ready(other);
    /** Follows a link in the open page at `at`, by the clock both windows read. */
    const follow = (to, state, at = 0) =>
      to.evaluate(([hash, time]) => {
        setTimeout(() => {
          while (Date.now() < time);
          location.hash = hash;
        }, Math.max(0, time - Date.now() - 10));
      }, [new URL(link(state)).hash, at]);
    for (const gap of [0, 4, -4, 8, -8, 12]) {
      const [mine, theirs] = [`lab ${gap} here`, `lab ${gap} there`];
      await follow(page, lab(mine));
      await page.waitForTimeout(800);
      await follow(other, lab(theirs));
      await other.waitForTimeout(800);
      const at = Date.now() + 200;
      await Promise.all([follow(page, lab("next here"), at), follow(other, lab("next there"), at + gap)]);
      await page.waitForTimeout(1500);
      const all = await until(() => where.recents(page), (names) => [mine, theirs].every((name) => names.some((n) => n.includes(name))), "the recent list", `${mine} and ${theirs}`);
      // Two of one name are numbered: the same program twice, or a mix of two that nobody had.
      if (all.some((n) => / #\d+$/.test(n))) throw new Error(`the recent list has a name twice: ${all.join(", ")}`);
    }
  });

  check("a window that opens with a link while the other is typed in loses neither's program", { ...NEW, open: lab("typed in") }, async ({ page, context, site, link, where, open }) => {
    // Every key in a file beside main.asm is saved at once, so some of them land in the middle of the other window's start.
    await where.openFile(page, "more.s");
    await where.caretOn(page, 1);
    await page.keyboard.press("End");
    let [typing, typed] = [true, ""];
    const typist = (async () => {
      while (typing) {
        const key = "abcdefghij"[typed.length % 10];
        await page.keyboard.insertText(key);
        typed += key;
        await page.waitForTimeout(20);
      }
    })();
    const other = await context.newPage();
    other.setDefaultTimeout(4000);
    await other.goto(link(lab("opened by a link")));
    await where.ready(other);
    await other.waitForTimeout(1500);
    typing = false;
    await typist;
    await page.waitForTimeout(1500);
    await page.goto(`${site}/learn`);
    await open("/playground");
    await has(() => where.source(page), "// typed in", "the program of the window that was typed in");
    await where.openFile(page, "more.s");
    await has(() => where.source(page), typed, "all that was typed");
    const names = await until(() => where.recents(page), (all) => all.some((n) => n.includes("opened by a link")), "the recent list", "the link's program");
    await where.loadRecent(page, names.find((n) => n.includes("opened by a link")));
    await is(() => where.files(page), ["main.asm", "more.s"], "the files of the link's program");
    await where.openFile(page, "more.s");
    await has(() => where.source(page), "// more of opened by a link", "its own file, and not the other program's");
  });
};
