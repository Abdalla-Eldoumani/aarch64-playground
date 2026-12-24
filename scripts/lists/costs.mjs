// What makes the first drawing of a page slow in webkit on a computer without a graphics card: the same page with one
// kind of drawing left out at a time, each in a new browser with an empty folder of compiled drawings.
//   WEB=... node costs.mjs <case> <times> [site = http://localhost:3000]     VARIANTS=a,b for some of them only
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
const { webkit, devices } = createRequire(`${process.env.WEB}/package.json`)("playwright");
const where = await import(process.env.WHERE ?? "../features/where.mjs");
const [name, times = "4", site = "http://localhost:3000"] = process.argv.slice(2);

const every = "*,*::before,*::after";
const VARIANTS = {
  "as it is": "",
  "no box shadow": `${every}{box-shadow:none!important}`,
  "no backdrop filter": `${every}{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}`,
  "no animation": `${every}{animation:none!important;transition:none!important}`,
  "no gradient": `${every}{background-image:none!important}`,
  "no round corner": `${every}{border-radius:0!important}`,
  "no opacity": `${every}{opacity:1!important}`,
  "no toast": "[data-rht-toaster]{display:none!important}",
  "no picture": "svg,canvas,img{display:none!important}",
  "no text": `${every}{color:transparent!important;-webkit-text-fill-color:transparent!important}`,
  "nothing": "body *{visibility:hidden!important}",
  ...(process.env.MORE ? JSON.parse(process.env.MORE) : {}),
};
const { defaultBrowserType: _, ...phone } = devices["iPhone 13"];
const wide = { viewport: { width: 1440, height: 900 } };
const example = async (page) => {
  await where.ready(page);
  await page.evaluate(() => (window.frames_ = []));
  await where.loadExample(page, "command-line args");
  const from = performance.now();
  await where.press(page, "run").catch(() => {});
  return performance.now() - from;
};
// Opens the phone playground's menu sheet, closes it and presses Run, as the check of an example does.
const menu = async (page) => {
  await where.ready(page);
  await page.evaluate(() => (window.frames_ = []));
  const from = performance.now();
  await where.args(page);
  await where.press(page, "run");
  return performance.now() - from;
};
const CASES = {
  "menu-phone": [phone, "/playground", menu],
  "example-phone": [phone, "/playground", example],
  "home-phone": [phone, "/"],
  "home-wide": [wide, "/"],
  "lesson-phone": [phone, "/learn/pretest-loop"],
  "playground-phone": [phone, "/playground"],
  "playground-wide": [wide, "/playground"],
};
const [device, address, act] = CASES[name];

const inPage = () => {
  window.frames_ = [];
  let tick = performance.now(), late = 0;
  setInterval(() => { const now = performance.now(); late = Math.max(late, now - tick - 50); tick = now; }, 50);
  const ask = () => {
    const from = performance.now();
    late = 0;
    requestAnimationFrame(() => {
      const ms = performance.now() - from;
      if (ms > 100) window.frames_.push([Math.round(ms), Math.round(late), Math.round(from)]);
      ask();
    });
  };
  ask();
};

async function once(css) {
  const browser = await webkit.launch({ env: { ...process.env, MESA_SHADER_CACHE_DIR: mkdtempSync(path.join(tmpdir(), "mesa-")) } });
  try {
    const context = await browser.newContext({ ...device, serviceWorkers: "block", colorScheme: "light" });
    await context.route(`${site}/**`, async (route) => {
      if (route.request().resourceType() !== "document") return route.continue();
      const response = await route.fetch(), headers = response.headers(), policy = "content-security-policy";
      const body = (await response.text()).replace("</head>", `<style>${css}</style></head>`);
      await route.fulfill({ response, body, headers: { ...headers, [policy]: headers[policy].replace("upgrade-insecure-requests", "") } });
    });
    await context.addInitScript(inPage);
    await context.addInitScript(() => localStorage.setItem("aarch64-playground:walkthrough", '{"offered":true,"step":0}'));
    const page = await context.newPage();
    page.setDefaultTimeout(20000);
    await page.goto(site + address, { waitUntil: "load" });
    const press = act ? await act(page) : 0;
    await page.waitForTimeout(Number(process.env.WAIT ?? 2500));
    const frames = await page.evaluate(() => window.frames_);
    return { press: Math.round(press), longest: Math.max(0, ...frames.map(([ms]) => ms)), stopped: frames.reduce((sum, [ms]) => sum + ms, 0), frames };
  } finally {
    await browser.close();
  }
}

const wanted = process.env.VARIANTS?.split(",") ?? Object.keys(VARIANTS);
const read = Object.fromEntries(wanted.map((v) => [v, []]));
for (let i = 0; i < Number(times); i++) for (const v of i % 2 ? [...wanted].reverse() : wanted)
  read[v].push(await once(VARIANTS[v]).catch((error) => ({ press: NaN, longest: NaN, stopped: NaN, frames: String(error).slice(0, 200) })));
const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
for (const v of wanted) {
  const r = read[v];
  console.log(`${name} | ${v.padEnd(20)} | longest frame ${String(middle(r.map((x) => x.longest))).padStart(5)} ms | frames over 100 ms ${String(middle(r.map((x) => x.stopped))).padStart(5)} ms in all${act ? ` | press ${String(middle(r.map((x) => x.press))).padStart(5)} ms` : ""} | each ${r.map((x) => x.longest).join(" ")}`);
}
if (process.env.SAY) console.log(JSON.stringify(read, null, 1));
process.exit(0);
