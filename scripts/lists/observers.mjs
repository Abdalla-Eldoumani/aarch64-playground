// Loaded in front of the feature checks (node --import). In every page:
// - when a ResizeObserver loop is reported, writes down everything the observers did in the 60 events before it, and
//   which observed elements had not been told their size;
// - asks for every frame, and writes down each that took more than 700 ms although the page's timers were on time.
import { createRequire } from "node:module";
const { webkit } = createRequire(`${process.env.WEB}/package.json`)("playwright");

const inPage = (askFrames) => {
  const Real = window.ResizeObserver;
  const events = [], waiting = new Map();
  let number = 0, inside = null;
  const note = (what) => { events.push(`${performance.now().toFixed(1)} ${inside ? `(in the call of ${inside}) ` : ""}${what}`); if (events.length > 60) events.shift(); };
  const depth = (el) => { let n = 0; for (let e = el; e.parentElement; e = e.parentElement) n++; return n; };
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.dataset?.walkthrough ? `[${el.dataset.walkthrough}]` : ""}.${String(el.className?.baseVal ?? el.className).trim().replace(/\s+/g, ".").slice(0, 50)} at depth ${depth(el)}`;
  const size = (el) => { const b = el.getBoundingClientRect(); return `${b.width.toFixed(3)}x${b.height.toFixed(3)}`; };
  window.ResizeObserver = class extends Real {
    constructor(callback) {
      const id = ++number;
      super((entries, observer) => {
        for (const { target } of entries) waiting.delete(`${id} ${name(target)}`);
        inside = id;
        note(`${id} is told ${entries.map((e) => `${name(e.target)} ${e.contentRect.width.toFixed(3)}x${e.contentRect.height.toFixed(3)}`).join(" and ")}`);
        try { callback(entries, observer); } finally { note(`${id} is done`); inside = null; }
      });
      this.own = id;
      note(`${id} made by ${new Error().stack.split("\n").slice(1, 4).map((l) => l.replace(/^.*\/chunks\//, "").trim()).join(" < ").slice(0, 160)}`);
    }
    observe(target, options) { waiting.set(`${this.own} ${name(target)}`, size(target)); note(`${this.own} observes ${name(target)} ${size(target)}`); super.observe(target, options); }
    unobserve(target) { waiting.delete(`${this.own} ${name(target)}`); super.unobserve(target); }
    disconnect() { for (const key of [...waiting.keys()]) if (key.startsWith(`${this.own} `)) waiting.delete(key); note(`${this.own} stops`); super.disconnect(); }
  };
  addEventListener("error", (event) => {
    if (!/ResizeObserver/.test(event.message)) return;
    console.log(`LIST LOOP ${JSON.stringify({ page: location.pathname, at: Math.round(performance.now()), untold: [...waiting], events })}`);
  }, true);
  if (!askFrames) return;
  let tick = performance.now(), late = 0;
  setInterval(() => { const now = performance.now(); late = Math.max(late, now - tick - 50); tick = now; }, 50);
  const ask = () => {
    const from = performance.now();
    late = 0;
    requestAnimationFrame(() => {
      const ms = performance.now() - from;
      if (ms > 700 && late < 300) {
        const open = [...document.querySelectorAll("[role=dialog],[role=listbox],[role=menu],[role=tooltip]")].map((e) => `${e.getAttribute("role")} ${e.getAttribute("aria-label") ?? ""}`);
        console.log(`LIST SLOW ${JSON.stringify({ page: location.pathname, at: Math.round(from), ms: Math.round(ms), timerLate: Math.round(late), width: innerWidth, open, view: document.querySelector("[id^=phone-tab-][aria-selected=true]")?.id })}`);
      }
      ask();
    });
  };
  ask();
};

const launch = webkit.launch.bind(webkit);
webkit.launch = async (...options) => {
  const browser = await launch(...options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...more) => {
    const context = await newContext(...more);
    await context.addInitScript(inPage, !!process.env.FRAMES);
    context.on("console", (message) => /^LIST (LOOP|SLOW) /.test(message.text()) && console.log(message.text()));
    return context;
  };
  return browser;
};
