import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { has, holds, is, named, slowScripts, until } from "../say.mjs";

const web = process.env.WEB ?? path.join(import.meta.dirname, "..", "..", "..", "web");
const slugs = (folder) => readdirSync(path.join(web, "content", folder)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5));
const main = (page) => page.locator("main");

export default (check) => {
  check("the home page shows a program running, which can be paused, run and opened", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/`);
    const box = await where.frame(page);
    await holds(async () => (await page.getByRole("button", { name: /pause the demo|play the demo|run/i }).count()) > 0, "its controls");
    await where.framePress(box, "run").catch(() => {});
    await holds(async () => /\/playground#p2=/.test(await page.getByRole("link", { name: /open this example in the playground/i }).getAttribute("href")), "the link that opens it");
    for (const name of [/^open playground|open the playground/i, /learn/i, /practice/i, /reference/i]) await holds(async () => (await page.getByRole("link", { name }).count()) > 0, String(name));
  });

  check("every page has the same menu, the source link, the themes and a footer", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    for (const address of ["/", "/learn", "/learn/pretest-loop", "/practice", "/practice/sum-to-n", "/reference"]) {
      await page.goto(site + address);
      const menu = await where.siteMenu(page);
      for (const [name, href] of [["Playground", "/playground"], ["Learn", "/learn"], ["Practice", "/practice"], ["Reference", "/reference"]]) await is(() => menu.getByRole("link", named(name)).first().getAttribute("href"), href, `${name} on ${address}`);
      await holds(async () => (await page.getByRole("contentinfo").getByRole("link").count()) >= 2, `the footer on ${address}`);
    }
  });

  check("the first Tab on a page offers to skip to the content", {}, async ({ page, site }) => {
    for (const address of ["/", "/learn", "/playground"]) {
      await page.goto(site + address);
      await page.waitForTimeout(400);
      await page.keyboard.press("Tab");
      await is(() => page.evaluate(() => document.activeElement.textContent.trim().toLowerCase()), "skip to content", address);
    }
  });

  check("every lesson is on the list, can be found by its words, and opens", { at: ["wide", "phone"] }, async ({ page, site }) => {
    const all = slugs("lessons");
    await page.goto(`${site}/learn`);
    await is(async () => (await main(page).locator("a[href^='/learn/']").evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute("href")))])).length, all.length, "lessons listed");
    await page.getByRole("searchbox", { name: /search lessons/i }).fill("floating");
    await until(() => main(page).locator("a[href^='/learn/']").filter({ visible: true }).count(), (n) => n >= 1 && n < all.length / 2, "after searching", "a few");
    await holds(() => main(page).locator("a[href='/learn/floating-point']").first().isVisible(), "the lesson on floating point");
  });

  check("every lesson page opens with its title, its sections and its practice", {}, async ({ page, site, where }) => {
    for (const slug of slugs("lessons")) {
      const lesson = JSON.parse(readFileSync(path.join(web, "content", "lessons", `${slug}.json`), "utf8"));
      const answer = await page.goto(`${site}/learn/${slug}`, { waitUntil: "domcontentloaded" });
      await is(async () => answer.status(), 200, slug);
      await is(async () => (await page.getByRole("heading", { level: 1 }).innerText()).trim(), lesson.title, `${slug}'s title`);
      const frames = lesson.body.filter((b) => (b.type ?? b.kind) === "editor").length;
      await is(() => where.frameCount(page), frames, `${slug}'s programs`);
    }
  });

  check("a lesson's sections can be jumped to, and it leads on to practice and to the next lesson", { at: ["wide"] }, async ({ page, site }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    const links = await page.locator("a[href^='#']").evaluateAll((all) => [...new Set(all.map((a) => a.getAttribute("href")))].filter((h) => h.length > 1 && h !== "#main" && h !== "#content"));
    await holds(async () => links.length >= 7, "section links");
    for (const link of links) await holds(() => page.evaluate((h) => Boolean(document.getElementById(decodeURIComponent(h.slice(1)))), link), `${link} has a place to go`);
    await holds(async () => (await main(page).locator("a[href^='/practice/']").count()) >= 1, "practice links");
    await holds(async () => (await main(page).locator("a[href='/learn/post-test-loop']").count()) >= 1, "the next lesson");
    await holds(async () => (await main(page).locator("a[href='/learn/assembly-conditionals-basics']").count()) >= 1, "the lesson before");
  });

  check("a register or instruction named in a lesson says what it is", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    await has(() => where.wordNote(page, "cmp"), /subtract/i, "cmp");
    await has(() => where.wordNote(page, "x19"), /callee-saved/i, "x19");
  });

  check("code in a lesson can be copied", {}, async ({ page, site, copied }) => {
    await page.goto(`${site}/learn/pretest-loop`);
    await page.waitForTimeout(800);
    await page.getByRole("button", { name: "copy code to clipboard" }).first().click();
    await until(copied, (t) => t?.length > 10, "the copy", "some code");
  });

  check("every exercise is on the list, by kind and subject, and can be found and filtered", { at: ["wide", "phone"] }, async ({ page, site }) => {
    const all = slugs("exercises");
    await page.goto(`${site}/practice`);
    const shown = () => main(page).locator("a[href^='/practice/']").filter({ visible: true }).evaluateAll((links) => new Set(links.map((a) => a.getAttribute("href"))).size);
    await is(shown, all.length, "exercises listed");
    await page.waitForTimeout(500);
    await page.getByRole("button", named("challenge")).click();
    await until(shown, (n) => n > 5 && n < all.length / 2, "challenge only", "a part of them");
    await page.getByRole("button", named("challenge")).click();
    await is(shown, all.length, "all again");
    await page.getByRole("searchbox", { name: /search exercises/i }).fill("fizzbuzz");
    await until(shown, (n) => n >= 1 && n < 6, "after searching", "a few");
  });

  check("text typed into a search before the page is ready still searches", {}, async ({ page, site, where }) => {
    await slowScripts(page);
    const listed = (part) => main(page).locator(`a[href^='/${part}/']`).filter({ visible: true }).count();
    await page.goto(`${site}/learn`, { waitUntil: "commit" });
    await page.getByRole("searchbox", { name: /search lessons/i }).fill("floating");
    await until(() => listed("learn"), (n) => n >= 1 && n < 16, "the lessons", "a few");
    await page.goto(`${site}/practice`, { waitUntil: "commit" });
    await page.getByRole("searchbox", { name: /search exercises/i }).fill("fizzbuzz");
    await until(() => listed("practice"), (n) => n >= 1 && n < 6, "the exercises", "a few");
    await page.goto(`${site}/reference`, { waitUntil: "commit" });
    await where.findInstruction(page, "madd");
    await until(() => where.instructions(page), (names) => names.includes("madd") && names.length < 30, "the instructions", "madd, and few others");
  });

  check("every exercise page opens with its title", {}, async ({ page, site }) => {
    for (const slug of slugs("exercises")) {
      const { title } = JSON.parse(readFileSync(path.join(web, "content", "exercises", `${slug}.json`), "utf8"));
      const answer = await page.goto(`${site}/practice/${slug}`, { waitUntil: "domcontentloaded" });
      await is(async () => answer.status(), 200, slug);
      await is(async () => (await page.getByRole("heading", { level: 1 }).innerText()).trim(), title, `${slug}'s title`);
    }
  });

  check("solved exercises can be carried to another computer", { stored: { "aarch64-playground:practice:solved": JSON.stringify(["sum-to-n", "fizzbuzz-by-hand"]) } }, async ({ page, site, elsewhere, where }) => {
    await page.goto(`${site}/practice`);
    await holds(() => where.solved(page, "sum-to-n"), "the solved mark");
    const file = await where.exportProgress(page);
    await holds(async () => file.text.includes("sum-to-n") && file.text.includes("fizzbuzz-by-hand"), "the progress file");
    const other = await elsewhere();
    await other.goto(`${site}/practice`);
    await other.waitForTimeout(600);
    await where.importProgress(other, file.text);
    await holds(() => where.solved(other, "sum-to-n"), "the mark on the other computer");
  });

  check("the reference finds an instruction by its name, by plain words and by C", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(500);
    for (const [words, name] of [["madd", "madd"], ["multiply", "mul"], ["x * y", "mul"], ["branch if zero", "cbz"]]) {
      await where.findInstruction(page, words);
      await holds(async () => (await where.instructions(page)).slice(0, 6).includes(name), `${name} for "${words}"`);
    }
    await where.findInstruction(page, "maddd");
    await holds(async () => (await where.instructions(page)).includes("madd"), "the closest name for a typo");
  });

  check("the reference finds an instruction by the everyday word for it", { since: "2.11.0" }, async ({ page, site, where }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(500);
    for (const [words, name] of [["remainder", "msub"], ["%", "msub"], ["if equal", "b.cond"], ["if equal", "cset"]]) {
      await where.findInstruction(page, words);
      await holds(async () => (await where.instructions(page)).slice(0, 6).includes(name), `${name} for "${words}"`);
    }
  });

  check("the reference shows the course's instructions first, all of them on request, and one group at a time", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(500);
    await is(async () => (await where.instructions(page)).length, 90, "used in the course");
    await page.getByRole("button", { name: /show all 370/i }).click();
    await is(async () => (await where.instructions(page)).length, 370, "all");
    await has(async () => page.url(), "show=all", "the address");
    await page.goto(`${site}/reference?group=float`);
    await until(async () => (await where.instructions(page)).length, (n) => n >= 14 && n < 90, "one group", "a part");
  });

  check("an instruction's page says what it does in words and in C, which flags it sets, and runs", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/reference#subs`);
    const text = () => where.instructionText(page);
    await has(text, /subs/i, "its name");
    await has(text, /flags/i, "its flags");
    await holds(async () => /[-=]/.test(await text()), "its C");
    await holds(async () => /\/playground/.test(await page.getByRole("link", { name: /try in playground/i }).first().getAttribute("href")), "the link to try it");
  });

  check("an address opens one instruction, one pitfall or one part of the calling convention", {}, async ({ page, site }) => {
    for (const [address, words] of [["/reference#b-cond", /b\.cond/i], ["/reference#ldr", /ldr/i], ["/reference?q=madd", /madd/i], ["/reference#calling-convention-frame-record", /frame record/i], ["/reference#pitfall-no-x31", /there is no x31/i]]) {
      await page.goto(`${site}/practice`);
      await page.goto(site + address);
      await has(() => main(page).innerText(), words, address);
    }
  });

  check("a slash puts the caret in the reference's search", {}, async ({ page, site }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(600);
    await page.keyboard.press("/");
    await page.keyboard.type("cbz");
    await has(async () => page.evaluate(() => document.activeElement.value), "cbz", "what was typed");
  });

  check("the reference's other parts are there: calling convention, pitfalls, converter, directives and debugger", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(500);
    for (const [name, words] of [["Calling convention", [/integer registers/i, /frame record/i, /16-byte/i]], ["Pitfalls", [/there is no x31/i, /registers and values/i]], ["Converter", [/bit/i]], ["Directives and debugger", [/\.balign/i, /\.global/i, /F6/]]]) {
      await where.referencePart(page, name);
      for (const word of words) await has(() => main(page).innerText(), word, name);
    }
  });

  check("the pitfalls can be searched and filtered by group", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(500);
    await where.referencePart(page, "Pitfalls");
    const count = () => main(page).getByRole("heading", { level: 3 }).filter({ visible: true }).count();
    await is(count, 36, "all of them");
    await page.getByRole("button", named("printf")).click();
    await until(count, (n) => n >= 2 && n < 12, "one group", "a few");
    await page.getByRole("button", named("printf")).click();
    await page.getByRole("searchbox", { name: /filter the mistakes/i }).fill("alignment");
    await until(count, (n) => n >= 1 && n < 36, "after searching", "a few");
  });

  check("an instruction's example and a pitfall's two programs run on the page they are written on", { at: ["wide", "phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/reference#add`);
    await page.waitForTimeout(600);
    const example = await where.runExample(page, "add");
    await where.framePress(example, "run");
    await until(() => where.frameRegister(example, "x9"), (x) => x !== 0n, "x9", "the sum");
    await where.referencePart(page, "Pitfalls");
    const title = "There is no remainder instruction";
    for (const which of ["broken", "fixed"]) {
      const demo = await where.runPitfall(page, title, which);
      await where.framePress(demo, "run");
      await until(async () => `${await where.frameOutput(demo)}${(await demo.getByRole("alert").allInnerTexts()).join(" ")}`, (t) => t.length > 0, `the ${which} program`, "an answer");
    }
  });

  check("the diagrams in the reference answer to a press", {}, async ({ page, site, where }) => {
    await page.goto(`${site}/reference`);
    await page.waitForTimeout(500);
    await where.referencePart(page, "Calling convention");
    const before = await main(page).innerText();
    const next = main(page).getByRole("button", { name: /next|step|forward/i }).first();
    await next.scrollIntoViewIfNeeded();
    await next.click();
    await until(() => main(page).innerText(), (t) => t !== before, "the diagram", "a change");
  });

  check("an address that is not there says so and leads back", {}, async ({ page, site }) => {
    const answer = await page.goto(`${site}/practice/no-such-exercise`);
    await is(async () => answer.status(), 404, "the status");
    await has(() => page.locator("body").innerText(), /page not found/i, "the words");
    await holds(async () => (await main(page).getByRole("link").count()) >= 1, "a way back");
  });

  check("every address in the sitemap opens, with a title of its own and its own address as canonical", {}, async ({ page, site, context }) => {
    const map = await (await context.request.get(`${site}/sitemap.xml`)).text();
    const addresses = [...map.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => new URL(m[1]).pathname);
    await until(async () => addresses.length, (n) => n >= 175, "addresses", "175 or more");
    const titles = new Set();
    for (const address of addresses) {
      const answer = await context.request.get(site + address);
      const html = await answer.text();
      await is(async () => [answer.status(), new URL(/rel="canonical" href="([^"]+)"/.exec(html)?.[1] ?? "x:/none").pathname.replace(/(.)\/$/, "$1")], [200, address.replace(/(.)\/$/, "$1")], address);
      titles.add(/<title>([^<]*)/.exec(html)?.[1]);
    }
    await is(async () => titles.size, addresses.length, "different titles");
  });

  check("the site can be installed and read offline", { engines: ["chromium", "firefox"], context: { serviceWorkers: "allow" } }, async ({ page, site, context }) => {
    const manifest = await (await context.request.get(`${site}/manifest.webmanifest`)).json();
    await holds(async () => manifest.icons.length >= 2 && manifest.start_url && manifest.name, "the manifest");
    await page.goto(`${site}/playground`);
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.waitForTimeout(6000);
    await context.setOffline(true);
    await page.reload();
    await holds(async () => (await page.getByRole("button", { name: /assemble/ }).count()) > 0, "the playground without a connection");
    await context.setOffline(false);
  });

  check("every page can be saved, and then read without a connection, and the page says so", { engines: ["chromium", "firefox"], context: { serviceWorkers: "allow" } }, async ({ page, site, context, where }) => {
    await page.goto(`${site}/`);
    await where.saveEveryPage(page);
    await context.setOffline(true);
    await page.goto(`${site}/learn/subroutines`);
    await has(() => page.getByRole("heading", { level: 1 }).innerText(), /subroutines/i, "a lesson never opened before");
    await has(async () => (await page.getByRole("status").allInnerTexts()).join(" "), /offline/i, "the words");
    await context.setOffline(false);
  });

  check("an iPhone is told once how to keep the site on its home screen", { at: ["phone"] }, async ({ page, site }) => {
    const tip = page.getByRole("complementary", named("install tip"));
    await page.goto(`${site}/learn`);
    await has(() => tip.innerText(), /home screen/i, "the tip");
    await tip.getByRole("button", { name: /dismiss/i }).click();
    await page.reload();
    await page.waitForTimeout(1200);
    await is(() => tip.count(), 0, "the tip on the next visit");
  });

  check("the playground's pages keep their share pictures, their summary for readers and their language", {}, async ({ page, site }) => {
    await page.goto(`${site}/`);
    for (const selector of ["meta[property='og:image']", "meta[name='description']", "meta[property='og:title']", "link[rel='icon']", "script[type='application/ld+json']"]) await holds(async () => (await page.locator(selector).count()) >= 1, selector);
    await is(() => page.evaluate(() => document.documentElement.lang), "en", "the language");
    await is(async () => (await page.request.get(`${site}/llms.txt`)).status(), 200, "llms.txt");
    await is(async () => (await page.request.get(`${site}/robots.txt`)).status(), 200, "robots.txt");
  });
};
