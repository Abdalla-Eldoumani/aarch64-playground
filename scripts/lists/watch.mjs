// Loaded in front of the feature checks (node --import): every page writes down what a list does that stays open for
// more than a second. The checks and the site stay as they are. run.sh collects the lines.
import { createRequire } from "node:module";
const { webkit } = createRequire(`${process.env.WEB}/package.json`)("playwright");

const inPage = () => {
  let opened = 0, asked = 0, frames = 0, longest = 0, moves = 0, box = "", said = 0, late = 0, tick = performance.now();
  const ask = () => {
    asked = performance.now();
    requestAnimationFrame(() => {
      longest = Math.max(longest, performance.now() - asked);
      frames++;
      asked = 0;
      if (opened) ask();
    });
  };
  const say = (what, list) => {
    const options = [...(list?.querySelectorAll("[role=option]") ?? [])];
    const covered = options.filter((o) => {
      const b = o.getBoundingClientRect();
      const top = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
      return top && !list.contains(top);
    }).length;
    console.log(`LIST ${JSON.stringify({
      page: location.pathname, what, at: Math.round(performance.now()), openFor: Math.round(performance.now() - opened),
      frames, longest: Math.round(longest), waiting: asked ? Math.round(performance.now() - asked) : 0, timerLate: Math.round(late),
      options: options.length, covered, moves, box, seen: document.visibilityState,
      animations: document.getAnimations().map((a) => `${a.animationName ?? a.transitionProperty} ${a.playState} ${Math.round(a.currentTime ?? -1)}`).slice(0, 6),
    })}`);
  };
  setInterval(() => {
    const now = performance.now();
    const list = document.querySelector("[role=listbox]");
    if (opened) late = Math.max(late, now - tick - 50);
    tick = now;
    if (!list) {
      if (said) say("closed", null);
      opened = said = 0;
      return;
    }
    if (!opened) {
      opened = now;
      frames = longest = moves = late = said = 0;
      box = "";
    }
    const b = list.getBoundingClientRect();
    const next = `${b.left.toFixed(1)},${b.top.toFixed(1)} ${b.width.toFixed(1)}x${b.height.toFixed(1)}`;
    if (box && next !== box) moves++;
    box = next;
    if (now - opened < 1000 * (said + 1)) return;
    if (!said && !asked) ask();
    said++;
    say("open", list);
  }, 50);
};

const launch = webkit.launch.bind(webkit);
webkit.launch = async (...options) => {
  const browser = await launch(...options);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...more) => {
    const context = await newContext(...more);
    await context.addInitScript(inPage);
    context.on("console", (message) => message.text().startsWith("LIST ") && console.log(message.text()));
    return context;
  };
  return browser;
};
