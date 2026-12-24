// A page stays on the screen until the next one answers. Safari and Firefox call off what it was still loading as soon
// as it is left, and it must not take that for something broken.
import { has, is } from "../say.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const file = (route) => new URL(route.request().url()).pathname;

/** Leaves the playground for a page that takes two seconds to answer, while a file `held` picks is on its way.
 *  Answers with the error the page showed meanwhile, or null. */
async function leaveWaitingFor(page, site, held) {
  let started;
  const loading = new Promise((done) => (started = done));
  const hold = async (route) => {
    if (held(file(route))) {
      started();
      await wait(3000);
    }
    await route.fallback().catch(() => {});
  };
  const answerLate = async (route) => {
    await wait(2000);
    await route.fallback();
  };
  await page.route("**/_next/static/**", hold);
  await page.route("**/practice", answerLate);
  await page.goto(`${site}/playground`, { waitUntil: "commit" });
  await loading;
  await page.evaluate(() => {
    setInterval(() => {
      const [words] = document.body?.innerText.match(/something broke|failed to load emulator/i) ?? [];
      if (words) sessionStorage.setItem("broke", words);
    }, 50);
    location.href = "/practice";
  });
  await page.waitForURL("**/practice", { waitUntil: "commit", timeout: 20000 });
  await page.unroute("**/_next/static/**", hold);
  await page.unroute("**/practice", answerLate);
  return page.evaluate(() => sessionStorage.getItem("broke"));
}

export default (check) => {
  check("a page left before it has loaded shows no error while the next one is on its way", { since: "2.11.0" }, async ({ page, site }) => {
    // The scripts the page asks for once it has started, so it is always left while one is on its way.
    const html = await (await page.request.get(`${site}/playground`)).text();
    const error = await leaveWaitingFor(page, site, (name) => name.endsWith(".js") && !html.includes(name));
    await is(async () => error, null, "the error on the page that was left");
  });

  check("a page left while its emulator is on the way shows no error either", { since: "2.11.0" }, async ({ page, site }) => {
    const worker = page.waitForEvent("worker", { predicate: (w) => !w.url().includes("monaco"), timeout: 20000 });
    await page.goto(`${site}/playground`);
    const script = new URL((await worker).url()).pathname;
    for (const [what, held] of [["its worker", (name) => name === script], ["its machine", (name) => name.endsWith(".wasm")]]) {
      const error = await leaveWaitingFor(page, site, held);
      await is(async () => error, null, `the error on the page left waiting for ${what}`);
    }
  });

  check("the emulator starts though its worker and its machine did not come at first", { since: "2.11.0" }, async ({ page, site, where }) => {
    const html = await (await page.request.get(`${site}/playground`)).text();
    const lost = new Set();
    await page.route("**/_next/static/**", (route) => {
      const name = file(route);
      if (!/\.(js|wasm)$/.test(name) || name.includes("monaco") || html.includes(name) || lost.has(name)) return route.fallback();
      lost.add(name);
      return route.abort();
    });
    await page.goto(`${site}/playground`);
    await has(async () => [...lost].join(" "), ".wasm", "the files lost once");
    await where.ready(page);
  });

  check("the editor gets its styles though they did not come at first", { since: "2.11.0" }, async ({ page, site }) => {
    const html = await (await page.request.get(`${site}/playground`)).text();
    let back;
    await page.route("**/_next/static/css/*.css", (route) => {
      if (html.includes(file(route))) return route.fallback();
      back ??= Date.now() + 500;
      return Date.now() < back ? route.abort() : route.fallback();
    });
    await page.goto(`${site}/playground`);
    await is(() => page.locator(".monaco-editor .view-line").first().evaluate((line) => getComputedStyle(line).position), "absolute", "how a line of the editor is placed");
  });
};
