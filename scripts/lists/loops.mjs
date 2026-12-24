// Loads /playground on a wide page again and again and says how often a ResizeObserver loop is reported, and by what.
//   SITE=http://localhost:3187 node loops.mjs <engine> <reloads> [say]        JOBS=3 pages at once
// FRESH=1: a new browser for every load, with an empty folder for the drawing programs Mesa compiles and keeps.
// Notes who made and stopped each observer, with the stack, and which observer's call the work ran after.
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
const playwright = createRequire(pathToFileURL(`${process.env.WEB}/package.json`))("playwright");
const [engine = "webkit", reloads = "60", say] = process.argv.slice(2);
const site = process.env.SITE;

const inPage = () => {
  const Real = window.ResizeObserver;
  const events = (window.__events = []);
  window.__loops = [];
  let number = 0, inside = 0, after = 0;
  const note = (what) => events.push(`${performance.now().toFixed(0)} ${inside ? `(in the call of ${inside}) ` : after ? `(right after the call of ${after}) ` : ""}${what}`);
  const depth = (el) => { let n = 0; for (let e = el; e.parentElement; e = e.parentElement) n++; return n; };
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}.${String(el.className?.baseVal ?? el.className).trim().replace(/\s+/g, ".").slice(0, 40)} at depth ${depth(el)}`;
  const stack = () => new Error().stack.split("\n").slice(2, 40).map((l) => l.replace(/https?:\/\/[^/]+\/_next\/static\/chunks\//, "").replace(/-?[0-9a-f]{16}/, "").trim()).join(" < ");
  window.ResizeObserver = class extends Real {
    constructor(callback) {
      const id = ++number;
      super((entries, observer) => {
        inside = id;
        note(`${id} is told ${entries.map((e) => `${name(e.target)} ${e.contentRect.width.toFixed(1)}x${e.contentRect.height.toFixed(1)}`).join(" and ")}`);
        try { callback(entries, observer); } finally { inside = 0; after = id; queueMicrotask(() => queueMicrotask(() => queueMicrotask(() => { after = 0; }))); }
      });
      this.own = id;
      note(`${id} made`);
    }
    observe(target, options) { note(`${this.own} observes ${name(target)}: ${stack()}`); super.observe(target, options); }
    disconnect() { note(`${this.own} stops: ${stack()}`); super.disconnect(); }
  };
  addEventListener("error", (event) => { if (/ResizeObserver/.test(event.message)) window.__loops.push({ at: Math.round(performance.now()), events: events.slice(-40) }); }, true);
};

const fresh = !!process.env.FRESH;
const launch = () => playwright[engine].launch(fresh ? { env: { ...process.env, MESA_SHADER_CACHE_DIR: mkdtempSync(`${tmpdir()}/mesa-`) } } : {});
const shared = fresh ? null : await launch();
let done = 0, loops = 0;
await Promise.all(Array.from({ length: Number(process.env.JOBS ?? 3) }, async () => {
  let context, page;
  const open = async () => {
  const browser = shared ?? (await launch());
  context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", colorScheme: "light" });
  if (engine === "webkit") await context.route(`${site}/**`, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    const headers = response.headers();
    await route.fulfill({ response, headers: { ...headers, "content-security-policy": headers["content-security-policy"].replace("upgrade-insecure-requests", "") } });
  });
  await context.addInitScript(() => { if (!localStorage.getItem("aarch64-playground:walkthrough")) localStorage.setItem("aarch64-playground:walkthrough", '{"offered":true,"step":0}'); });
  await context.addInitScript(inPage);
  page = await context.newPage();
  page.setDefaultTimeout(30000);
  };
  if (!fresh) await open();
  while (done < Number(reloads)) {
    done++;
    if (fresh) await open();
    await page.goto(`${site}/playground`);
    await page.locator(".monaco-editor .view-line").first().waitFor();
    await page.waitForTimeout(300);
    const read = await page.evaluate(() => window.__loops);
    if (process.env.ALL && done === 1) console.log(`--- a load without one\n${(await page.evaluate(() => window.__events)).map((e) => `   ${e.slice(0, 900)}`).join("\n")}`);
    if (read.length) { loops++; if (say && loops <= 3) for (const l of read) console.log(`--- a loop at ${l.at} ms\n${l.events.map((e) => `   ${e.slice(0, 900)}`).join("\n")}`); }
    if (fresh) await context.browser().close();
  }
  if (!fresh) await context.close();
}));
console.log(`${engine}: ${loops} of ${done} loads reported a ResizeObserver loop`);
process.exit(0);
