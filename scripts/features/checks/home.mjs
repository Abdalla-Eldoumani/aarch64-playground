// The home page: a run that is uncovered once, the three places it leads to, and its ten papers. And the
// program inside a page, which is drawn there first.
import { has, holds, is, named, slowScripts, until } from "../say.mjs";

const theme = (page) => page.evaluate(() => document.documentElement.dataset.theme);
/** How much of the run is uncovered once it is held, which a slow machine is late with. */
async function held(page, where) {
  let part = -1;
  await until(async () => {
    const was = part;
    part = await where.uncovered(page);
    await page.waitForTimeout(250);
    return part === was;
  }, Boolean, "whether the run is held", "a run that stands still");
  await holds(() => part < 90, "some of the run is still covered");
  return part;
}

/** Phones, and the rows of registers that are whole beside the step button, as many as 2.11.0 had there. */
const PHONES = [
  { width: 390, height: 664, lesson: 11, exercise: 8 },
  { width: 390, height: 844, lesson: 15, exercise: 12 },
  { width: 375, height: 667, lesson: 11, exercise: 8 },
  { width: 360, height: 640, lesson: 7, exercise: 4 },
  { width: 412, height: 915, lesson: 15, exercise: 12 },
  { width: 844, height: 390, lesson: 4, exercise: 4 },
];

export default (check) => {
  check("the home page's run is uncovered from the left, a button holds it, and it can be seen again", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/`);
    const box = await where.frame(page);
    await until(() => where.uncovered(page), (part) => part > 5 && part < 90, "how much is uncovered", "some of it");
    await where.framePress(box, "pause");
    const some = await held(page, where);
    await page.waitForTimeout(700);
    await is(() => where.uncovered(page), some, "what is uncovered while it is held");
    await where.framePress(box, "play");
    await until(() => where.uncovered(page), (part) => part > some, "what is uncovered when it goes on", `more than ${some}`);
    await is(() => where.uncovered(page), 100, "what is uncovered at the end");
    await where.framePress(box, "play");
    await until(() => where.uncovered(page), (part) => part < 60, "what is uncovered when it is played again", "little of it");
  });

  check("a pause pressed before the home page answers holds its run at once", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await slowScripts(page);
    await page.goto(`${site}/`, { waitUntil: "commit" });
    await where.frameBox(page).getByRole("button", named("pause")).click();
    const some = await held(page, where);
    await holds(() => where.frameBox(page).getByRole("button", named("play")).isVisible(), "the button goes on with it");
    await is(() => where.uncovered(page), some, "what is uncovered once the page answers");
  });

  check("the home page's exit is there when its run is uncovered whole, and its machine code at any time", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/`);
    const box = await where.frame(page);
    const exit = () => box.getByText("exit 0", { exact: true }).isVisible();
    await where.framePress(box, "pause");
    await held(page, where);
    await is(exit, false, "the exit, while it is held");
    const codes = box.getByRole("switch", named("Machine code"));
    for (const isOn of (await codes.isVisible()) ? [true, false] : []) {
      await codes.click();
      await is(async () => (await codes.getAttribute("aria-checked")) === "true", isOn, "the machine code, while it is held");
    }
    await where.framePress(box, "play");
    await is(() => where.uncovered(page), 100, "what is uncovered at the end");
    await is(exit, true, "the exit, at the end");
  });

  check("the home page's run is not played again when a phone is turned", { at: ["phone"] }, async ({ page, site, where }) => {
    const least = await where.watchUncovered(page);
    await page.goto(`${site}/`);
    const box = await where.frame(page);
    await until(() => box.getByRole("button", named("play")).isVisible(), Boolean, "the run is uncovered", "a play button");
    await least();
    for (const [width, height] of [[844, 390], [1180, 820], [390, 844]]) {
      await page.setViewportSize({ width, height });
      await is(least, 100, `the least that was uncovered at ${width}x${height}`);
    }
  });

  check("who asks for less motion sees the home page's run whole and at once", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const least = await where.watchUncovered(page);
    await page.goto(`${site}/`);
    await where.frame(page);
    await until(least, (part) => part !== null, "pictures of the page", "more than twenty").then((part) => is(() => part, 100, "the least that was uncovered, from the first picture on"));
    await is(least, 100, "the least that was uncovered later");
    await is(() => page.getByRole("button", named("pause")).count(), 0, "buttons that hold it");
  });

  check("on a phone, step stands in one window with the registers, and with the input and send", { at: ["phone"] }, async ({ page, site, where }) => {
    for (const { width, height, ...rows } of PHONES) for (const [kind, path] of [["lesson", "/learn/pretest-loop"], ["exercise", "/practice/sum-to-n"]]) {
      await page.setViewportSize({ width, height });
      await page.goto(site + path);
      const box = await where.frame(page);
      const at = `of ${path} at ${width}x${height}`;
      await where.framePress(box, "step");
      await until(() => where.besideStep(box), ({ lines, input, below }) => lines >= 4 && input && below < 2, `what stands beside step ${at}`, "four lines, the input with send, and nothing below the window");
      await where.frameSide(box, "registers");
      await until(() => where.besideStep(box), ({ registers }) => registers >= rows[kind], `the registers beside step ${at}`, `${rows[kind]} rows`);
    }
  });

  check("a call's card leaves a program's output in sight and is whole itself", { at: ["wide", "tablet", "phone"] }, async ({ page, site, where }) => {
    for (const path of ["/learn/pretest-loop", "/practice/sum-to-n"]) {
      await page.goto(site + path);
      const box = await where.frame(page);
      for (let n = 0; n < 12 && !(await where.outputBesideCard(box)); n++) {
        await where.framePress(box, "step over");
        await page.waitForTimeout(250);
      }
      await until(() => where.outputBesideCard(box), (at) => at && at.lines >= 4 && at.isAtEnd && at.cut < 2 && !at.isOver, `the output and the card on ${path}`, "four lines at their end, and a whole card beside or under them");
    }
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

  check("no value at the end of a row stands on an instruction that the frame has room for", { at: ["phone"] }, async ({ page, site, where }) => {
    for (const width of [390, 320]) for (const path of ["/", "/learn/pretest-loop", "/learn/strings-and-command-line-arguments"]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(site + path);
      const box = await where.frame(page);
      if (path !== "/") await where.framePress(box, "run");
      await holds(() => box.locator(".listing-values > span").first().isVisible(), `values on ${path} at ${width}`);
      await is(() => where.cutInstructions(box, true), [], `instructions under a value on ${path} at ${width}`);
    }
  });

  check("the home page leads to the lessons, the exercises and the reference from anywhere on their lines", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    for (const [name, words] of [["Learn", /^\d+ lessons/], ["Practice", /^\d+ exercises/], ["Reference", /^Every instruction/]]) {
      await page.goto(`${site}/`);
      await where.frame(page);
      // The link lies over its whole line, and that is what takes the press and shows the focus.
      await holds(() => page.getByText(words).locator("xpath=ancestor::li").evaluate((line) => {
        const [a, b] = [line, line.querySelector("a")].map((e) => e.getBoundingClientRect());
        return Math.max(a.width - b.width, a.height - b.height) < 2;
      }), `the link of ${name} is as large as its line`);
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
