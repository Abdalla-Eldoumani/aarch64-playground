// Opens the built site in a browser and does what a student does, one feature at a time.
//
//   node run.mjs                              every check
//   node run.mjs running machine              only these files of checks/
//   ONLY="step over|step out" node run.mjs    only the checks whose words match this pattern
//   NEW=1 node run.mjs                        only what is newer than the version in web/package.json
//   node run.mjs --list                       the list of features, without a browser
//
// SITE      the site to open (http://localhost:3000)
// WEB       the web folder, for Playwright and the version (../../web)
// BROWSER   chromium, webkit, or firefox, which Playwright gives no phones (chromium)
// JOBS      how many browsers at once (3)
// OUT       a folder for a picture of each failure and results.json

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const web = process.env.WEB ?? path.join(here, "..", "..", "web");
const site = (process.env.SITE ?? "http://localhost:3000").replace(/\/$/, "");
const args = process.argv.slice(2);
const areas = args.filter((a) => !a.startsWith("--"));

const checks = [];
for (const file of readdirSync(path.join(here, "checks")).filter((f) => f.endsWith(".mjs")).sort()) {
  const area = file.slice(0, -4);
  if (areas.length && !areas.includes(area)) continue;
  const { default: define } = await import(pathToFileURL(path.join(here, "checks", file)));
  define((what, options, run) => {
    for (const at of options.at ?? ["wide"]) checks.push({ area, what, ...options, at, run });
  });
}
// `since` is the release a feature first ships in. An older build is not asked for it.
const { version } = JSON.parse(readFileSync(path.join(web, "package.json"), "utf8"));
const before = (release) => version.localeCompare(release, "en", { numeric: true }) < 0;
const only = new RegExp(process.env.ONLY ?? "", "i");
const engine = process.env.BROWSER ?? "chromium";
// `engines` names the only ones a check can be done in: a slow processor needs Chrome's developer tools,
// and with Safari's engine this file stands between the page and the network (see `fresh`).
const works = (c) => (c.engines ?? [engine]).includes(engine) && (engine !== "firefox" || c.at === "wide");
const chosen = checks.filter((c) => works(c) && only.test(c.what) && (c.since && before(c.since) ? process.env.NEW : !process.env.NEW));
if (args.includes("--list")) {
  for (const c of chosen) console.log(`${c.area.padEnd(14)}${c.at.padEnd(10)}${c.what}`);
  console.log(`${chosen.length} checks, ${new Set(chosen.map((c) => c.what)).size} features`);
  process.exit(0);
}

const require = createRequire(path.join(web, "package.json"));
const playwright = require("playwright");
const lz = require("lz-string");
const where = await import("./where.mjs");
/** What a student's browser holds after a term on 2.10.0, moved to the site under test. */
const student = () => {
  const { state } = JSON.parse(readFileSync(path.join(here, "student-2.10.0.json"), "utf8"));
  return { cookies: [], origins: state.origins.map((o) => ({ ...o, origin: site })) };
};
const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });

const { defaultBrowserType: _, ...phone } = playwright.devices["iPhone 13"];
const { defaultBrowserType: __, ...sideways } = playwright.devices["iPhone 13 landscape"];
const SIZES = {
  wide: { viewport: { width: 1440, height: 900 } },
  tablet: { viewport: { width: 834, height: 1112 }, hasTouch: true, isMobile: true },
  phone,
  sideways,
};

// Not the site's: files a server without them answers 404 for, and what an engine says of a file it was
// still fetching when the page moved on. Safari's also objects to the editor asking for the clipboard at
// every click, and logs a request the editor itself called off.
const LEFT = { webkit: ["due to access control checks", "ChunkLoadError", "interactive-widget", "NotAllowedError", "Canceled: Canceled"], firefox: ["NS_BINDING_ABORTED", "download failed", "^Error$"] };
const NOISE = new RegExp(["_vercel", "Failed to load resource", ...(LEFT[engine] ?? [])].join("|"));

/** A share link, packed the way 2.10.0 packs it. */
const link = (state, query = "") => `${site}/playground${query}#p2=${lz.compressToEncodedURIComponent(JSON.stringify(state))}`;
const oldLink = (source) => `${site}/playground#p=${lz.compressToEncodedURIComponent(source)}`;

/** A browser that has never seen the site, as on another computer. */
async function fresh(browser, options) {
  const context = await browser.newContext(options);
  // The site's policy turns http into https. Chrome and Firefox leave localhost alone, Safari's engine does not.
  if (engine === "webkit" && site.startsWith("http:")) await context.route(`${site}/**`, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    const headers = response.headers();
    const policy = "content-security-policy";
    await route.fulfill({ response, headers: { ...headers, [policy]: headers[policy].replace("upgrade-insecure-requests", "") } });
  });
  return context;
}

async function once(browser, check) {
  const context = await fresh(browser, { ...SIZES[check.at], serviceWorkers: "block", colorScheme: "light", acceptDownloads: true, ...(check.student && { storageState: student() }), ...check.context });
  await context.addInitScript((visited) => {
    // Copies stay in the page: nothing reaches the computer's own clipboard.
    window.__copied = null;
    Object.defineProperty(Clipboard.prototype, "writeText", { value: async (text) => void (window.__copied = text) });
    if (visited && !localStorage.getItem("aarch64-playground:walkthrough")) localStorage.setItem("aarch64-playground:walkthrough", '{"offered":true,"step":0}');
  }, !check.firstVisit);
  if (check.stored) await context.addInitScript((stored) => {
    if (!sessionStorage.getItem("seeded")) for (const [key, value] of Object.entries(stored)) localStorage.setItem(key, value);
    sessionStorage.setItem("seeded", "1");
  }, check.stored);
  const page = await context.newPage();
  const others = [];
  const elsewhere = async (options) => {
    others.push(await fresh(browser, options));
    return others.at(-1).newPage();
  };
  page.setDefaultTimeout(4000);
  const errors = [];
  const heard = (text) => NOISE.test(text) || errors.push(text.slice(0, 300));
  page.on("pageerror", (error) => heard(String(error)));
  page.on("console", (message) => message.type() === "error" && heard(message.text()));
  try {
    const open = async (state, query) => {
      await page.goto(typeof state === "string" ? site + state : link(state, query));
      await where.ready(page);
    };
    if (check.open) await open(check.open);
    let timer;
    const tooLong = new Promise((_, stop) => (timer = setTimeout(() => stop(new Error("it was still busy after three minutes")), 180000)));
    await Promise.race([check.run({ page, context, elsewhere, site, link, oldLink, open, where, copied: () => page.evaluate(() => window.__copied) }), tooLong]).finally(() => clearTimeout(timer));
    // 2.10.0 logs one for anyone who made the text bigger; checks/keeps.mjs asks for its fix.
    if (errors.length && !(check.student && before("2.11.0") && !process.env.NEW)) throw new Error(`the page logged an error: ${errors[0]}`);
    return null;
  } catch (error) {
    if (out) await page.screenshot({ path: path.join(out, `${check.area}-${check.at}-${check.what.replace(/[^a-z0-9]+/gi, "-").slice(0, 60)}.png`) }).catch(() => {});
    return error.message.split("\n").slice(0, 3).join(" ");
  } finally {
    for (const one of [context, ...others]) await one.close();
  }
}

// A wait nobody collected any more (its check already failed) must not end the run.
process.on("unhandledRejection", () => {});

const queue = [...chosen];
const results = [];
const started = Date.now();
await Promise.all(Array.from({ length: Number(process.env.JOBS ?? 3) }, async () => {
  // A browser each, so one check's focus or clipboard never reaches another.
  const browser = await playwright[engine].launch(engine === "chromium" ? { executablePath: process.env.CHROMIUM_PATH, args: process.env.CI_ARGS?.split(" ") } : {});
  for (let check; (check = queue.shift()); ) {
    const failure = await once(browser, check);
    results.push({ area: check.area, at: check.at, what: check.what, failure });
    if (failure) console.log(`FAIL ${check.area} (${check.at}) ${check.what}\n     ${failure}`);
  }
  await browser.close();
}));
const failed = results.filter((r) => r.failure);
if (out) writeFileSync(path.join(out, "results.json"), JSON.stringify(results, null, 1));
console.log(`${results.length - failed.length} of ${results.length} checks pass on ${site} in ${engine} (${Math.round((Date.now() - started) / 1000)} s)`);
process.exit(failed.length ? 1 : 0);
