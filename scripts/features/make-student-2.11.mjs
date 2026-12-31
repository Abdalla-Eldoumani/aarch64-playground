// Uses the 2.11.0 site the way a student does and saves what the browser keeps, for checks/from-2-11.mjs.
// Run once, against 2.11.0:  SITE=http://localhost:3100 WEB=<clone>/web node make-student-2.11.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import * as where from "./where.mjs";
import { ADD2, HELPER_FILE, HELPER_MAIN, WRITES_FILE, lineOf } from "./programs.mjs";
import { until } from "./say.mjs";

const require = createRequire(path.join(process.env.WEB, "package.json"));
const { chromium } = require("playwright");
const lz = require("lz-string");
const site = process.env.SITE;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: process.env.CI_ARGS?.split(" ") });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block", colorScheme: "light" });
const page = await context.newPage();
page.setDefaultTimeout(10000);
const pause = (ms = 1200) => page.waitForTimeout(ms);
const open = async (state) => {
  await page.goto(`${site}/learn`);
  await page.goto(`${site}/playground#p2=${lz.compressToEncodedURIComponent(JSON.stringify(state))}`);
  await where.ready(page);
  await pause();
};

await page.goto(`${site}/playground`);
await where.ready(page);
await page.getByRole("dialog").getByRole("button", { name: /not now/i }).click();

// Lab 5: two files and arguments. It goes into the recent list when the next program opens.
await open({ source: `// my lab 5\n${HELPER_MAIN}`, files: [{ name: "twice.s", body: HELPER_FILE }] });
await where.setArgs(page, "9 10");
await where.caretOn(page, 2);
await page.keyboard.press("Home");
await where.insert(page, "// typed on Monday\n");
await pause();

// A program that writes a file, which stays for the next one.
await open({ source: `// notes\n${WRITES_FILE}` });
await where.press(page, "run");
await until(() => where.enabled(page, "run"), Boolean, "the run", "over");
await pause();

// Lab 4: the program that is open when the student leaves.
await open({ source: ADD2.replace("define(fp, x29)", "// my lab 4\ndefine(fp, x29)"), files: [{ name: "helper.s", body: HELPER_FILE }] });
await where.setArgs(page, "3 4");
await where.pickTheme(page, "dusk");
await where.uploadFile(page, { name: "points.bin", mimeType: "application/octet-stream", buffer: Buffer.from([0xff, 0x00, 0x31, 0x80]) });
await until(() => where.consoleText(page), (text) => text.includes("points.bin"), "the upload", "in the console");
await where.press(page, "assemble");
await until(() => where.enabled(page, "step"), Boolean, "the program", "built");
const stop = lineOf(ADD2, "cmp     sum_r, 7") + 1;
await where.caretOn(page, stop);
await where.clickMargin(page, stop);
await where.press(page, "run");
await pause();
await where.numberBase(page, 10);
await where.zoom(page, "registers", 1);
await where.zoom(page, "registers", 1);
await where.watch(page, "x19");
await where.watchMemory(page, "my array", "0x00600010", 16);
await where.bookmark(page, "before the bug");
await pause();
const box = await where.tool(page, "tutorials");
await box.getByRole("button", { name: /^next/i }).click();
await box.getByRole("button", { name: /^next/i }).click();
await pause();
const step = await where.tutorialStep(page);
await box.getByRole("button", { name: /close/i }).first().click();

await page.goto(`${site}/practice/sum-to-n`);
const frame = await where.frame(page);
const { starter } = JSON.parse(readFileSync(path.join(process.env.WEB, "content", "exercises", "sum-to-n.json"), "utf8"));
await where.frameType(frame, lineOf(starter, "TODO: loop"), "\n        // my own loop\n        b       test\nloop:   add     sum_r, sum_r, i_r\n        add     i_r, i_r, 1\ntest:   cmp     i_r, n_r\n        b.le    loop\n");
await where.framePress(frame, "check");
await page.waitForFunction(() => /8 of 8 checks/i.test(document.querySelector("main").innerText));
await pause();
await page.goto(`${site}/practice/blanks-loops`);
await pause();
await page.locator("main").getByRole("textbox").first().fill("b");
await page.getByRole("button", { name: /check answer/i }).first().click();
await pause();

const state = await context.storageState({ indexedDB: true });
writeFileSync(new URL("student-2.11.0.json", import.meta.url), `${JSON.stringify({ made: "2.11.0", step, state: { cookies: [], origins: state.origins } }, null, 1)}\n`);
console.log(step, state.origins.map((o) => `${o.localStorage.length} saved values, ${o.indexedDB?.length ?? 0} databases`));
await browser.close();
