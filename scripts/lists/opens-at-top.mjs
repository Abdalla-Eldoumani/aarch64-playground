// What a student sees who comes back to an exercise: types in line 1, reloads, touches nothing, and every frame that is
// painted after the reload is read: which editor, its first line on screen, how far it is scrolled, the first line's words.
//   WEB=... SITE=... node opens-at-top.mjs <engine> <times> [exercise ...]
// HOW=line edits line 1 only; HOW=long also puts 40 lines at the end (a kept answer much longer than the starter);
// HOW=end leaves the caret at the end. SLOW=4 slows Chromium's processor.
import { createRequire } from "node:module";
const playwright = createRequire(`${process.env.WEB}/package.json`)("playwright");
const [engine, times, ...slugs] = process.argv.slice(2);
const site = process.env.SITE, how = process.env.HOW ?? "line";
const browser = await playwright[engine].launch();
// Safari's engine takes the keys of a Mac.
const [toTop, toEnd] = engine === "webkit" ? ["Meta+ArrowUp", "Meta+ArrowDown"] : ["Control+Home", "Control+End"];
const totals = {};
for (const slug of slugs.length ? slugs : ["sum-to-n"]) for (let i = 0; i < Number(times); i++) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
  if (engine === "webkit") await context.route(`${site}/**`, async (route) => {
    if (route.request().resourceType() !== "document") return route.continue();
    const response = await route.fetch(), headers = response.headers();
    await route.fulfill({ response, headers: { ...headers, "content-security-policy": headers["content-security-policy"].replace("upgrade-insecure-requests", "") } });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  if (process.env.SLOW) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: Number(process.env.SLOW) });
  await page.goto(`${site}/practice/${slug}`);
  const box = page.locator(".embed-frame, [data-embed]:not(.embed-frame [data-embed])").first();
  await box.scrollIntoViewIfNeeded();
  const editor = box.locator(".monaco-editor").first();
  await editor.locator(".view-line").first().waitFor();
  await editor.click({ position: { x: 160, y: 40 } });
  if (how !== "line") {
    await page.keyboard.press(toEnd);
    await page.keyboard.insertText("\n// more".repeat(how === "long" ? 40 : 1));
  }
  if (how !== "end") {
    await page.keyboard.press(toTop);
    await page.keyboard.press(engine === "webkit" ? "Meta+ArrowRight" : "End");
    await page.keyboard.insertText(" kept");
  }
  await page.waitForTimeout(900);
  // Installed before the reload, so that the first frames count too.
  await page.addInitScript(() => {
    window.seen = [];
    const from = performance.now();
    const each = () => {
      const watch = new ResizeObserver(() => {
        watch.disconnect();
        const box = document.querySelector(".embed-frame, [data-embed]");
        const monaco = box?.querySelector(".monaco-editor");
        const text = (el) => el.textContent.replace(/\u00a0/g, " ").slice(0, 60);
        let state = "nothing";
        if (monaco?.offsetParent) {
          const lines = [...monaco.querySelectorAll(".view-line")].map((l) => [parseFloat(l.style.top), text(l)]).sort((a, b) => a[0] - b[0]);
          const moved = monaco.querySelector(".lines-content")?.style.top || "0px";
          state = lines.length ? `editor, first line at ${lines[0][0]}, scrolled ${moved}: ${/kept/.test(lines[0][1]) ? "the kept line" : JSON.stringify(lines[0][1])}` : "editor, no lines yet";
        } else {
          const plain = box?.querySelector("pre");
          if (plain) state = `plain view, scrolled ${[plain, plain.parentElement].map((e) => e.scrollTop).join("+")}: ${/kept/.test(plain.textContent.split("\n")[0]) ? "the kept line" : JSON.stringify(text(plain).split("\n")[0])}`;
        }
        if (window.seen.at(-1)?.[0] !== state) window.seen.push([state, Math.round(performance.now() - from)]);
      });
      if (document.body) watch.observe(document.body);
      requestAnimationFrame(each);
    };
    each();
  });
  await page.reload();
  await editor.locator(".view-line").first().waitFor();
  await page.waitForTimeout(1500);
  const seen = await page.evaluate(() => window.seen);
  const key = seen.map(([s]) => s).join("\n    > ");
  (totals[`${slug}: ${key}`] ??= []).push(seen.map(([, t]) => t).join(", "));
  await context.close();
}
for (const [key, at] of Object.entries(totals)) console.log(`${engine}, ${how}, ${at.length} times, ${key}\n    at ms ${at.slice(0, 3).join(" | ")}`);
process.exit(0);
