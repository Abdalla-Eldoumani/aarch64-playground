// Loaded in front of the feature checks (node --import): writes down every press, wait and read in a page that took more
// than a second of the four it is given, and where. The checks and the site stay as they are.
import { createRequire } from "node:module";
const { webkit } = createRequire(`${process.env.WEB}/package.json`)("playwright");

const TIMED = ["click", "tap", "dblclick", "hover", "fill", "press", "pressSequentially", "focus", "check", "selectOption",
  "waitFor", "scrollIntoViewIfNeeded", "screenshot", "innerText", "textContent", "getAttribute", "inputValue", "boundingBox", "evaluate"];
let patched = false;
const patch = (page) => {
  if (patched) return;
  patched = true;
  const Locator = Object.getPrototypeOf(page.locator("body"));
  for (const name of TIMED) {
    const real = Locator[name];
    if (!real) continue;
    Locator[name] = async function (...args) {
      const from = performance.now();
      let ok = false;
      try {
        const answer = await real.apply(this, args);
        ok = true;
        return answer;
      } finally {
        const ms = Math.round(performance.now() - from);
        if (ms > 1000) {
          const width = this.page().viewportSize()?.width;
          console.log(`LIST LONG ${JSON.stringify({ ms, ok, what: name, on: String(this).slice(0, 160), page: new URL(this.page().url()).pathname, width })}`);
        }
      }
    };
  }
};

const launch = webkit.launch.bind(webkit);
webkit.launch = async (...options) => {
  const browser = await launch(...options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...more) => {
    const context = await newContext(...more);
    const newPage = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await newPage();
      patch(page);
      return page;
    };
    return context;
  };
  return browser;
};
