// A phone that is slow to draw: the page answers at once, and what changed is on the screen a while later.
import { ADD2, lineOf } from "../programs.mjs";
import { is } from "../say.mjs";

/** Lays moving frosted glass over the page: every frame takes long to paint, and the scripts run as fast as before. */
const drawsSlowly = (page) =>
  page.evaluate(() => {
    for (let n = 0; n < 30; n++) {
      const glass = document.createElement("div");
      glass.style.cssText = "position:fixed;inset:0;pointer-events:none;backdrop-filter:blur(30px)";
      document.body.append(glass);
      glass.animate({ transform: ["none", "translateX(3px)"] }, { duration: 300, iterations: Infinity });
    }
  });

export default (check) => {
  check("a tap beside a line that just scrolled into view sets its breakpoint, on a phone that is slow to draw", { at: ["phone"], engines: ["chromium"], open: { source: ADD2 } }, async ({ page, where }) => {
    const line = lineOf(ADD2, "ldp     fp, lr, [sp], -alloc");
    await drawsSlowly(page);
    await where.clickMargin(page, line);
    await is(() => where.breakpoints(page), [line], "the breakpoint");
  });
};
