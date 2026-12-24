// What one kind of drawing costs the first time, in webkit on a computer without a graphics card. A page of one box
// that has none of the site's code: the frame in which the box appears, in a new browser with an empty folder of
// compiled drawings, against the same page with a plain box.
//   WEB=... node kinds.mjs <times>
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
const { webkit } = createRequire(`${process.env.WEB}/package.json`)("playwright");
const times = Number(process.argv[2] ?? 5);

const box = "position:absolute;left:20px;top:60px;width:350px;height:400px;background:#123;";
const KINDS = {
  "a plain box": box,
  "a border of 1 px": `${box}border:1px solid #9ab`,
  "round corners, 6 px": `${box}border-radius:6px`,
  "round corners and a border": `${box}border-radius:6px;border:1px solid #9ab`,
  "round corners at the top only": `${box}border-radius:6px 6px 0 0`,
  "round corners, a border and what is inside cut off": `${box}border-radius:6px;border:1px solid #9ab;overflow:hidden`,
  "a shadow with no blur": `${box}box-shadow:0 2px 0 #0008`,
  "a line drawn as an inset shadow, no blur": `${box}box-shadow:inset 0 -2px 0 #0ff`,
  "a shadow blurred by 2 px": `${box}box-shadow:0 1px 2px #0008`,
  "a shadow blurred by 8 px": `${box}box-shadow:0 2px 8px #0008`,
  "a shadow blurred by 14 px": `${box}box-shadow:0 4px 14px #0008`,
  "a shadow blurred by 24 px": `${box}box-shadow:0 8px 24px #0008`,
  "a shadow blurred by 32 px": `${box}box-shadow:0 12px 32px #0008`,
  "a shadow blurred by 24 px, round corners": `${box}border-radius:6px;box-shadow:0 8px 24px #0008`,
  "the site's overlay shadow: two, 2 and 24 px, round corners": `${box}border-radius:6px;box-shadow:0 1px 2px #0000004D,0 8px 24px #00000040`,
  "the same, corners round at the top only": `${box}border-radius:6px 6px 0 0;box-shadow:0 1px 2px #0000004D,0 8px 24px #00000040`,
  "an inset shadow blurred by 8 px": `${box}box-shadow:inset 0 2px 8px #0008`,
  "filter: drop-shadow, 24 px": `${box}filter:drop-shadow(0 8px 24px #0008)`,
  "filter: blur, 12 px": `${box}filter:blur(12px)`,
  "backdrop blur, 4 px": `${box}background:#1238;backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px)`,
  "backdrop blur, 12 px": `${box}background:#1238;backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)`,
  "see-through, opacity 0.6": `${box}opacity:.6`,
  "a see-through colour": `${box}background:#1238`,
  "a gradient of two colours": `${box}background:linear-gradient(#123,#9ab)`,
  "a gradient of four colours": `${box}background:linear-gradient(#123,#9ab,#456,#def)`,
  "a round gradient": `${box}background:radial-gradient(#123,#9ab)`,
  "a grid from two repeated gradients": `${box}background:linear-gradient(#9ab 1px,transparent 1px) 0 0/24px 24px,linear-gradient(90deg,#9ab 1px,transparent 1px) 0 0/24px 24px`,
  "stripes from a repeating gradient": `${box}background:repeating-linear-gradient(#123 0 8px,transparent 8px 24px)`,
  "a mask made of a gradient": `${box}-webkit-mask-image:linear-gradient(#000,transparent);mask-image:linear-gradient(#000,transparent)`,
  "turned by 10 degrees": `${box}transform:rotate(10deg)`,
  "turned by 10 degrees, round corners": `${box}border-radius:6px;transform:rotate(10deg)`,
  "a dashed border": `${box}border:2px dashed #9ab`,
  "a round dot": `${box}width:20px;height:20px;border-radius:50%`,
  "text, 14 px": `${box}color:#fff;font:14px sans-serif|step through a program and watch every register`,
  "text, 48 px": `${box}color:#fff;font:48px serif|step through a program`,
  "text with a shadow blurred by 4 px": `${box}color:#fff;font:14px sans-serif;text-shadow:0 1px 4px #000|step through a program`,
  "a drawn icon, lines": `${box}|<svg width=24 height=24 viewBox="0 0 24 24" fill=none stroke=#fff stroke-width=2 stroke-linecap=round><path d="M4 12h16M4 6h16M4 18l8-6 8 6"/></svg>`,
  "a drawn icon, a filled shape": `${box}|<svg width=24 height=24 viewBox="0 0 24 24" fill=#fff><path d="M12 2C6 2 2 6 2 12c0 5 3 8 7 10 0-2 0-4 1-5-4 0-5-3-5-5 1-4 6-6 8-4 3-2 7 0 7 4 0 3-2 5-5 5 1 1 1 3 1 5 4-2 6-5 6-10 0-6-4-10-10-10z"/></svg>`,
  "a picture of a drawn icon": `${box}|<img width=24 height=24 src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath fill='white' d='M4 4h16v16z'/%3E%3C/svg%3E">`,
};
const html = `<!doctype html><title>one box</title><style>body{margin:0;background:#eef}p{margin:0;height:1px;background:#abc}</style><p></p><div id=here></div>`;
const server = http.createServer((_, answer) => answer.writeHead(200, { "content-type": "text/html" }).end(html));
await new Promise((ok) => server.listen(0, ok));

async function once(kind) {
  const [style, inside = ""] = KINDS[kind].split("|");
  const browser = await webkit.launch({ env: { ...process.env, MESA_SHADER_CACHE_DIR: mkdtempSync(path.join(tmpdir(), "mesa-")) } });
  try {
    const page = await (await browser.newContext({ viewport: { width: 390, height: 664 }, deviceScaleFactor: 3 })).newPage();
    await page.goto(`http://localhost:${server.address().port}/`);
    await page.waitForTimeout(400);
    // From the frame that puts the box in until the third one after it: the first is held up by the drawing.
    return await page.evaluate(async ([style, inside]) => {
      const frame = () => new Promise((ok) => requestAnimationFrame(ok));
      await frame(); await frame();
      const from = performance.now();
      const el = document.createElement("div");
      el.style.cssText = style;
      el.innerHTML = inside;
      document.getElementById("here").append(el);
      await frame(); await frame(); await frame();
      return performance.now() - from;
    }, [style, inside]);
  } finally {
    await browser.close();
  }
}
const kinds = Object.keys(KINDS), read = Object.fromEntries(kinds.map((k) => [k, []]));
await once(kinds[0]);
for (let i = 0; i < times; i++) for (const k of i % 2 ? [...kinds].reverse() : kinds) read[k].push(await once(k));
const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const plain = middle(read[kinds[0]]);
for (const k of kinds) console.log(`${String(Math.round(middle(read[k]) - plain)).padStart(5)} ms | ${k} | each ${read[k].map((ms) => Math.round(ms)).join(" ")}`);
process.exit(0);
