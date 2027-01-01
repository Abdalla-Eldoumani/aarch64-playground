import { ADD2 } from "../programs.mjs";
import { holds, is } from "../say.mjs";

/** The buttons, and the links drawn as one, whose words stand outside their box. Words for a screen
 *  reader, and words a button cuts short itself, with an ellipsis, are left out. */
const spilled = (page) =>
  page.evaluate(() => {
    const wrong = [];
    let seen = 0;
    for (const el of document.querySelectorAll("button, a, [role=button]")) {
      if (el.closest(".monaco-editor") || !el.checkVisibility({ visibilityProperty: true })) continue;
      if (el.matches("a") && parseFloat(getComputedStyle(el).borderLeftWidth) === 0) continue;
      const box = el.getBoundingClientRect();
      const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (texts.nextNode()) {
        const around = [];
        for (let up = texts.currentNode.parentElement; el.contains(up); up = up.parentElement) around.push(up);
        if (around.some((up) => up.offsetWidth <= 1 || getComputedStyle(up).textOverflow === "ellipsis")) continue;
        const range = document.createRange();
        range.selectNodeContents(texts.currentNode);
        const words = range.getBoundingClientRect();
        if (!words.width) continue;
        seen++;
        const over = Math.max(box.left - words.left, words.right - box.right);
        if (over > 0.5) wrong.push(`"${texts.currentNode.textContent.trim().slice(0, 40)}" is ${Math.round(over)} px outside its button at ${innerWidth}`);
      }
    }
    return { seen, wrong };
  });

export default (check) => {
  // A third of the pages to a check, so that none of them runs for long.
  for (const [third, which] of [[0, "the first"], [1, "the second"], [2, "the last"]]) {
    check(`no button's words leave its box, on ${which} third of the pages`, { at: ["wide", "phone"] }, async ({ page, open, site }) => {
      const { width: own, height } = page.viewportSize();
      const widths = own < 768 ? [320, 390] : [1440];
      let buttons = 0;
      const map = await (await page.request.get(`${site}/sitemap.xml`)).text();
      const pages = [...map.matchAll(/<loc>([^<]+)/g)].map(([, address]) => new URL(address).pathname);
      await holds(async () => pages.length > 100, `the ${pages.length} pages of the site`);
      for (const address of [...pages, "/offline", "/reference#converter", "/reference#pitfalls"].filter((_, at) => at % 3 === third)) {
        await page.goto(site + address);
        await page.evaluate(() => document.fonts.ready);
        for (const width of widths) {
          await page.setViewportSize({ width, height });
          const { seen, wrong } = await spilled(page);
          await is(async () => wrong.slice(0, 5), [], address);
          buttons += seen;
        }
      }
      await holds(async () => buttons > 200, `the ${buttons} buttons on them`);
      await open({ source: ADD2 });
      for (const width of widths) {
        await page.setViewportSize({ width, height });
        await is(async () => (await spilled(page)).wrong.slice(0, 5), [], "the playground");
      }
    });
  }

  // Windows' high contrast takes every fill away. Safari's engine has no such colours to ask for.
  check("the chosen tab and the chosen side of a switch show it in the system's own colours", { engines: ["chromium", "firefox"] }, async ({ page, open, site }) => {
    await page.emulateMedia({ forcedColors: "active" });
    const chosen = () =>
      page.evaluate(() => {
        // A clear fill is the colour of what lies under it, in the end the page's.
        const fill = (el) => (!el ? "rgb(255, 255, 255)" : /, 0\)$/.test(getComputedStyle(el).backgroundColor) ? fill(el.parentElement) : getComputedStyle(el).backgroundColor);
        const look = (el) => `${fill(el)} ${getComputedStyle(el).borderBottomWidth}`;
        const pairs = [...document.querySelectorAll("[aria-selected=true], [aria-pressed=true]")]
          .filter((el) => el.checkVisibility())
          .map((el) => [el, [...el.parentElement.children].find((other) => other.matches("[aria-selected=false], [aria-pressed=false]"))])
          .filter(([, other]) => other);
        return { pairs: pairs.length, same: pairs.filter(([el, other]) => look(el) === look(other)).map(([el]) => el.textContent.trim()) };
      });
    for (const [where, go] of [["the reference", () => page.goto(`${site}/reference#converter`)], ["the playground", () => open({ source: ADD2 })]]) {
      await go();
      await holds(async () => (await chosen()).pairs > 1, `the choices in ${where}`);
      await is(async () => (await chosen()).same, [], `chosen in ${where} and no different but in weight`);
    }
  });
};
