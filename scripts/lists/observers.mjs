// Loaded in front of the feature checks (node --import): when a page reports a ResizeObserver loop, it writes down
// which observed elements had changed size without being told, and what the observers did just before.
import { createRequire } from "node:module";
const { webkit } = createRequire(`${process.env.WEB}/package.json`)("playwright");

const inPage = () => {
  const Real = window.ResizeObserver;
  const calls = [], told = new Map();
  let number = 0;
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.dataset?.walkthrough ? `[${el.dataset.walkthrough}]` : ""}.${String(el.className?.baseVal ?? el.className).replace(/\s+/g, ".").slice(0, 60)}`;
  const size = (el) => { const b = el.getBoundingClientRect(); return `${b.width.toFixed(2)}x${b.height.toFixed(2)}`; };
  window.ResizeObserver = class extends Real {
    constructor(callback) {
      const id = ++number;
      const from = new Error().stack.split("\n").slice(1, 5).map((l) => l.replace(/^.*\/chunks\//, "").trim()).join(" < ").slice(0, 200);
      super((entries, observer) => {
        for (const { target } of entries) told.set(target, `${id} ${size(target)}`);
        const before = entries.map(({ target }) => `${name(target)} ${size(target)}`);
        const at = performance.now();
        callback(entries, observer);
        calls.push({ id, at: Math.round(at), took: Math.round(performance.now() - at), entries: before, from });
        if (calls.length > 30) calls.shift();
      });
      this.own = id;
    }
    observe(target, options) { told.set(target, `${this.own} new ${size(target)}`); super.observe(target, options); }
    unobserve(target) { told.delete(target); super.unobserve(target); }
  };
  addEventListener("error", (event) => {
    if (!/ResizeObserver/.test(event.message)) return;
    const changed = [...told].filter(([el, last]) => el.isConnected && !last.endsWith(size(el))).map(([el, last]) => `${name(el)}: told ${last}, now ${size(el)}`);
    console.log(`LIST LOOP ${JSON.stringify({ page: location.pathname, at: Math.round(performance.now()), changed, calls: calls.slice(-12) })}`);
  }, true);
};

const launch = webkit.launch.bind(webkit);
webkit.launch = async (...options) => {
  const browser = await launch(...options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...more) => {
    const context = await newContext(...more);
    await context.addInitScript(inPage);
    context.on("console", (message) => message.text().startsWith("LIST LOOP ") && console.log(message.text()));
    return context;
  };
  return browser;
};
