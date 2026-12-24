// What happens between the phone's list opening and its option being pressed.
//   node list.mjs <rounds> <label=site>...
// The steps are the failing checks' own, through the repo's own where.mjs, with run.mjs's options:
//   CASE=watches   the student's store: the watches view, then the list, then "memory watches"   (default)
//   CASE=examples  a first visit: the list of examples, then "command-line args"
// The whole of Playwright's log of the click is kept, not its first three lines. Beside it a 20 ms timer in the page
// writes down, only when something changes: the option's box, what is at its middle, whether it is still the same
// element, the list's animation, and every pointer event. FRAMES=loop asks for every frame, ask for one each 150 ms,
// late (default) only once the click has waited a second, so that an untroubled run is not disturbed.
// REPO: the checkout whose scripts/features and web are used. BROWSER=webkit. OUT: a folder for the full records.
// KEEP=<n>: that many runs in one browser before a new one (1). SLOW=<ms>: every script and the wasm come that much later.
// VARIANTS=<json, name to css>: every build once per name with those rules added, to take one thing away at a time.
// COLD=1: every browser starts with an empty folder for the drawing programs that Mesa compiles and keeps.
// Once the option is pressed the list is opened and pressed a second time in the same page, for comparison.
// AWAY=1: once the click has waited 6 s, a resize, to see whether that brings the frames back.
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
const REPO = process.env.REPO;
const WEB = process.env.WEB ?? `${REPO}/web`;
const playwright = createRequire(pathToFileURL(`${WEB}/package.json`))("playwright");
const where = await import(pathToFileURL(`${REPO}/scripts/features/where.mjs`));
const { state } = JSON.parse(readFileSync(`${REPO}/scripts/features/student-2.10.0.json`, "utf8"));
const [rounds, ...builds] = process.argv.slice(2);
const variants = JSON.parse(process.env.VARIANTS ?? '{"":""}');
const sites = builds.flatMap((one) => Object.keys(variants).map((name) => ({ label: [one.split("=")[0], name].filter(Boolean).join(" "), site: one.split("=")[1], css: variants[name] })));
const kept = (folder) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).reduce((n, f) => n + statSync(`${f.parentPath}/${f.name}`).size, 0);
const engine = process.env.BROWSER ?? "webkit";
const frames = process.env.FRAMES ?? "late";
const watches = (process.env.CASE ?? "watches") === "watches";
const out = process.env.OUT;
if (out) mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const within = (promise, ms) => Promise.race([promise.catch((e) => `(${e.message.split("\n")[0].slice(0, 90)})`), wait(ms).then(() => `(nothing in ${ms} ms)`)]);
const { defaultBrowserType: _, ...phone } = playwright.devices["iPhone 13"];

/** Runs in the page before anything else. */
const recorder = ([frames, text]) => {
  const w = (window.__w = { notes: [], held: [], frames: [], n: 0, asked: 0 });
  const now = () => Math.round(performance.now());
  const note = (what) => w.notes.length < 4000 && w.notes.push([now(), what]);
  w.note = note;
  let last = performance.now(), option = null, line = "";
  setInterval(() => {
    const t = performance.now();
    if (t - last > 150) w.held.push([Math.round(last), Math.round(t - last)]);
    last = t;
    const list = document.querySelector("[role=listbox]");
    const found = list && [...list.querySelectorAll("[role=option]")].find((o) => o.textContent.trim().toLowerCase() === text);
    let next = "no list";
    if (found) {
      const b = found.getBoundingClientRect();
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      const moves = document.getAnimations().filter((a) => a.effect?.target === list).map((a) => `${a.playState} ${Math.round(a.currentTime ?? -1)}`);
      next = `${Math.round(b.left)},${b.top.toFixed(1)} ${Math.round(b.width)}x${Math.round(b.height)}${found === option || !option ? "" : " REPLACED"} ${top === found ? "on top" : `under ${top?.tagName}.${String(top?.className).slice(0, 30)}`} ${moves.join("; ")}`;
      option = found;
    }
    if (next !== line) note((line = next));
  }, 20);
  for (const kind of ["pointerdown", "pointerup", "mousedown", "click", "resize", "visibilitychange", "blur", "focus"])
    addEventListener(kind, (e) => note(`${kind} on ${e.target?.tagName ?? "window"} ${e.target?.id?.slice?.(0, 20) ?? ""} ${e.target?.textContent?.slice?.(0, 14) ?? ""}`), true);
  addEventListener("error", (e) => note(`error ${e.message}`), true);
  const ask = (again) => {
    const from = performance.now();
    w.asked = from;
    requestAnimationFrame(() => {
      const ms = performance.now() - from;
      w.n++;
      w.asked = 0;
      if (ms > 100) w.frames.push([Math.round(from), Math.round(ms)]);
      again();
    });
  };
  w.loop = () => ask(w.loop);
  w.now_and_then = () => ask(() => setTimeout(w.now_and_then, 150));
  if (frames === "loop") w.loop();
  if (frames === "ask") w.now_and_then();
};

const tally = {};
const said_ = (what, all) => { const s = [...(all ?? [])].sort((a, b) => a - b); return s.length ? `; ${what} ms: median ${s[s.length >> 1]}, most ${s.at(-1)}, all ${all.join(" ")}` : ""; };
const browsers = {};
for (let round = 1; round <= Number(rounds); round++) for (let n = 0; n < sites.length; n++) {
  // Another one first in every round, so none is always the first or the last.
  const { label, site, css } = sites[(n + round) % sites.length];
  const line = { round, label };
  tally[label] ??= { runs: 0, failed: 0, slow: 0, stops: 0 };
  const mine = (browsers[label] ??= { left: 0 });
  if (!mine.left) {
    await mine.browser?.close();
    if (process.env.COLD) mine.cache = mkdtempSync(`${tmpdir()}/mesa-`);
    mine.browser = await playwright[engine].launch(mine.cache ? { env: { ...process.env, MESA_SHADER_CACHE_DIR: mine.cache } } : {});
    mine.left = Number(process.env.KEEP ?? 1);
  }
  mine.left--;
  const context = await mine.browser.newContext({ ...phone, serviceWorkers: "block", colorScheme: "light", acceptDownloads: true, ...(watches && { storageState: { cookies: [], origins: state.origins.map((o) => ({ ...o, origin: site })) } }) });
  if (engine === "webkit") await context.route(`${site}/**`, async (route) => {
    if (process.env.SLOW && /\.(js|wasm)(\?|$)/.test(route.request().url())) await wait(Number(process.env.SLOW));
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch();
    const headers = response.headers();
    await route.fulfill({ response, headers: { ...headers, "content-security-policy": headers["content-security-policy"].replace("upgrade-insecure-requests", "") } });
  });
  await context.addInitScript(() => { if (!localStorage.getItem("aarch64-playground:walkthrough")) localStorage.setItem("aarch64-playground:walkthrough", '{"offered":true,"step":0}'); });
  await context.addInitScript(recorder, [frames, watches ? "memory watches" : "command-line args"]);
  if (css) await context.addInitScript((css) => addEventListener("DOMContentLoaded", () => document.head.append(Object.assign(document.createElement("style"), { textContent: css }))), css);
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const from = Date.now();
  const said = [];
  page.on("pageerror", (e) => said.push(`${Date.now() - from} ${String(e).slice(0, 160)}`));
  let record;
  try {
    await page.goto(`${site}/playground`);
    await where.ready(page);
    line.ready = Date.now() - from;
    if (watches) {
      for (const end = Date.now() + 12000; Date.now() < end; await wait(60)) if ((await where.watches(page).catch(() => [])).includes("x19")) break;
      line.watches = Date.now() - from;
    }
    const list = watches ? page.locator("#phone-panel").getByRole("combobox", { name: /^choose a view$/i }) : page.getByRole("combobox", { name: /^load an example program$/i });
    const option = page.getByRole("option", { name: watches ? /^memory watches$/i : /^command-line args$/i });
    await list.click();
    const opened = Date.now();
    line.opened = Math.round(await page.evaluate(() => performance.now()));
    let done = false;
    const click = option.click().then(() => { line.click = Date.now() - opened; }, (e) => { line.failed = Date.now() - opened; line.log = e.message.split("\n").map((s) => s.trim()).filter(Boolean); }).finally(() => { done = true; });
    await Promise.race([click, wait(1000)]);
    if (!done) {
      line.answers = await within((async () => { const t = Date.now(); await page.evaluate(() => 1); return Date.now() - t; })(), 3000);
      line.frames = await within(page.evaluate(() => new Promise((ok) => { let n = 0; const t = performance.now(); const go = () => (++n === 10 ? ok(`10 frames in ${Math.round(performance.now() - t)} ms`) : requestAnimationFrame(go)); requestAnimationFrame(go); setTimeout(() => ok(`${n} frames in 2500 ms`), 2500); })), 3500);
      line.page = await within(page.evaluate(() => `${document.visibilityState}, ${document.hasFocus() ? "" : "not "}focused, ${innerWidth}x${innerHeight}`), 2000);
      if (process.env.AWAY) {
        await wait(Math.max(0, 6000 - (Date.now() - opened)));
        if (!done || line.failed) {
          await within(page.setViewportSize({ width: 380, height: 660 }), 3000);
          line.resized = await within(page.evaluate(() => new Promise((ok) => { const t = performance.now(); requestAnimationFrame(() => ok(`a frame after ${Math.round(performance.now() - t)} ms`)); })), 3000);
        }
      }
    }
    await click;
    if (line.click) {
      await list.click();
      const again = Date.now();
      await page.getByRole("option", { name: watches ? /^watches$/i : /^distance from zero$/i }).click();
      line.second = Date.now() - again;
    }
  } catch (error) { line.error = error.message.split("\n").slice(0, 4).join(" | "); }
  record = await within(page.evaluate(() => window.__w), 3000);
  if (record?.held) {
    line.held = record.held.map(([a, b]) => `${a}+${b}`).join(" ");
    line.late = record.frames.map(([a, b]) => `${a}+${b}`).join(" ");
    if (record.asked) line.waiting = `asked at ${Math.round(record.asked)} and not answered`;
  }
  if (said.length) line.said = said;
  tally[label].runs++;
  if (line.click) (tally[label].clicks ??= []).push(line.click);
  if (line.second) (tally[label].seconds ??= []).push(line.second);
  // The frames asked for once the list was open: the slowest, and all the slow ones together.
  const after = record?.frames?.filter(([from, ms]) => from + ms > (line.opened ?? Infinity) - 200).map(([, ms]) => ms) ?? [];
  if (frames !== "late") { (tally[label].slowest ??= []).push(Math.max(0, ...after)); line.slowFrames = after.join(" "); }
  if (mine.cache) line.compiled = `${Math.round(kept(mine.cache) / 1024)} KiB of drawing programs kept`;
  if (line.failed || line.error) tally[label].failed++;
  if (line.click > 1000) tally[label].slow++;
  if (record?.frames?.some(([, ms]) => ms > 1000) || (frames === "late" && record?.asked)) tally[label].stops++;
  if (out) writeFileSync(`${out}/${label}-${round}.json`, JSON.stringify({ ...line, record }, null, 1));
  if (line.failed || line.error || line.click > 1000 || line.late || process.env.ALL) console.log(JSON.stringify(line));
  await Promise.race([context.close(), wait(5000)]);
}
for (const [label, t] of Object.entries(tally)) console.log(`${label}: ${t.runs} runs, ${t.failed} never pressed the option, ${t.slow} pressed it after more than a second, ${t.stops} with a frame that took over a second${said_("press", t.clicks)}${said_("second press", t.seconds)}${said_("slowest frame", t.slowest)}`);
process.exit(0);
