// The home page: a run that is uncovered once, the three places it leads to, and its ten papers. And the
// program inside a page, which is drawn there first.
import { has, holds, is, named, until } from "../say.mjs";

const theme = (page) => page.evaluate(() => document.documentElement.dataset.theme);

export default (check) => {
  check("the home page's run is uncovered from the left, a button holds it, and it can be seen again", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/`);
    const box = await where.frame(page);
    await until(() => where.uncovered(page), (part) => part > 5 && part < 90, "how much is uncovered", "some of it");
    await where.framePress(box, "pause");
    // The browser holds it with its next frame, which a slow machine is late with.
    await page.waitForTimeout(200);
    const held = await where.uncovered(page);
    await page.waitForTimeout(700);
    await is(() => where.uncovered(page), held, "what is uncovered while it is held");
    await where.framePress(box, "play");
    await until(() => where.uncovered(page), (part) => part > held, "what is uncovered when it goes on", `more than ${held}`);
    await is(() => where.uncovered(page), 100, "what is uncovered at the end");
    await where.framePress(box, "play");
    await until(() => where.uncovered(page), (part) => part < 60, "what is uncovered when it is played again", "little of it");
  });

  check("who asks for less motion sees the home page's run whole and at once", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto(`${site}/`);
    await where.frame(page);
    await is(() => where.uncovered(page), 100, "what is uncovered");
    await is(() => page.getByRole("button", named("pause")).count(), 0, "buttons that hold it");
  });

  check("nothing under the home page's program moves when it is used", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/`);
    const box = await where.frame(page);
    const top = () => page.getByRole("heading", named("Where to go")).evaluate((heading) => Math.round(heading.getBoundingClientRect().top + window.scrollY));
    const before = await top();
    for (const press of ["pause", "run", "stack", "registers", "reset", "run"]) {
      await where.framePress(box, press);
      await page.waitForTimeout(250);
      await is(top, before, `where the next part is after "${press}"`);
    }
  });

  check("an instruction too long for a frame on a phone can be read whole by scrolling the program sideways", { at: ["phone"] }, async ({ page, site, where }) => {
    for (const path of ["/", "/learn/pretest-loop"]) {
      await page.goto(site + path);
      const box = await where.frame(page);
      await is(() => where.cutInstructions(box), [], `instructions cut on ${path}`);
    }
  });

  check("the home page leads to the lessons, the exercises and the reference from anywhere on their lines", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    for (const [name, words] of [["Learn", /^\d+ lessons/], ["Practice", /^\d+ exercises/], ["Reference", /^Every instruction/]]) {
      await page.goto(`${site}/`);
      await where.frame(page);
      // The link lies over its whole line, and that is what takes the press.
      await page.getByText(words).click({ force: true });
      await has(async () => page.url(), `/${name.toLowerCase()}`, name);
    }
  });

  check("a paper picked on the home page is the site's, and stays", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/`);
    await where.frame(page);
    const papers = page.getByRole("radiogroup", named("Pick your paper"));
    await is(() => papers.getByRole("radio").count(), 10, "the papers");
    await papers.getByRole("radio", named("ember")).click();
    await is(() => theme(page), "ember", "the theme");
    await holds(() => page.getByRole("button", named("theme: ember")).isVisible(), "the bar's button says so");
    await page.goto(`${site}/learn`);
    await is(() => theme(page), "ember", "the theme of the next page");
  });
};
