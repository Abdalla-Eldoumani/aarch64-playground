// A page stays on the screen until the next one answers. Safari and Firefox call off what it was still loading as soon
// as it is left, and it must not take that for something broken.
import { is } from "../say.mjs";

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export default (check) => {
  check("a page left before it has loaded shows no error while the next one is on its way", { since: "2.11.0" }, async ({ page, site }) => {
    // Held back: the scripts the page asks for once it has started, so it is always left while one is on its way.
    const html = await (await page.request.get(`${site}/playground`)).text();
    let started;
    const loading = new Promise((done) => (started = done));
    await page.route("**/_next/static/chunks/**/*.js", async (route) => {
      if (!html.includes(new URL(route.request().url()).pathname)) {
        started();
        await wait(3000);
      }
      await route.fallback().catch(() => {});
    });
    await page.route("**/practice", async (route) => {
      await wait(2000);
      await route.fallback();
    });
    await page.goto(`${site}/playground`, { waitUntil: "commit" });
    await loading;
    await page.evaluate(() => {
      setInterval(() => {
        if (document.body.innerText.includes("Something broke")) sessionStorage.setItem("broke", "yes");
      }, 50);
      location.href = "/practice";
    });
    await page.waitForURL("**/practice", { waitUntil: "commit", timeout: 20000 });
    await is(() => page.evaluate(() => sessionStorage.getItem("broke")), null, "the error page on the page that was left");
  });

  check("the editor gets its styles though they did not come at first", { since: "2.11.0" }, async ({ page, site }) => {
    const html = await (await page.request.get(`${site}/playground`)).text();
    let back;
    await page.route("**/_next/static/css/*.css", (route) => {
      if (html.includes(new URL(route.request().url()).pathname)) return route.fallback();
      back ??= Date.now() + 500;
      return Date.now() < back ? route.abort() : route.fallback();
    });
    await page.goto(`${site}/playground`);
    await is(() => page.locator(".monaco-editor .view-line").first().evaluate((line) => getComputedStyle(line).position), "absolute", "how a line of the editor is placed");
  });
};
