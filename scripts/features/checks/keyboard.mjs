import { ADD2 } from "../programs.mjs";
import { holds, is } from "../say.mjs";

// Where a student types, the caret says where the keyboard is.
const TYPED_IN = ".monaco-editor, .xterm, textarea[aria-label='assembly source' i]";

/** Gives the keyboard to everything on the page that can have it, one after another, and says what
 *  does not get the outline: two pixels of the theme's pen, whole, off the letters inside it, and no
 *  other mark beside it. A browser also stops at a box only because it scrolls. */
const unmarked = (page) =>
  page.evaluate((typedIn) => {
    const probe = document.body.appendChild(document.createElement("i"));
    probe.style.color = "var(--pen)";
    const pen = getComputedStyle(probe).color;
    probe.remove();
    const look = (el) => ((s) => [s.boxShadow, s.borderTopColor, s.borderLeftColor].join(" "))(getComputedStyle(el));
    const STOPS = "a[href], button, input, select, textarea, summary, [tabindex]";
    const scrolls = (el) => ((s) => (/auto|scroll/.test(s.overflowY) && el.scrollHeight > el.clientHeight) || (/auto|scroll/.test(s.overflowX) && el.scrollWidth > el.clientWidth))(getComputedStyle(el));
    const ink = document.createElement("canvas").getContext("2d");
    // How far the letters of a name on one line stand from the top and the bottom of its box.
    const room = (el) => {
      const words = [...el.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
      if (!words) return Infinity;
      const range = document.createRange();
      range.selectNodeContents(words);
      const [line, next] = range.getClientRects();
      if (!line || next) return Infinity;
      ink.font = getComputedStyle(el).font;
      const m = ink.measureText(words.textContent.trim());
      const baseline = line.top + (line.height * m.fontBoundingBoxAscent) / (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent);
      const box = el.getBoundingClientRect();
      return Math.min(baseline - m.actualBoundingBoxAscent - box.top, box.bottom - baseline - m.actualBoundingBoxDescent);
    };
    const wrong = [];
    let stops = 0;
    for (const el of document.querySelectorAll("*")) {
      if (!el.matches(STOPS) && (!scrolls(el) || el.querySelector(STOPS))) continue;
      if (el.closest(typedIn) || el.matches(":disabled, main, [aria-disabled=true]") || !el.checkVisibility({ visibilityProperty: true })) continue;
      const before = look(el);
      el.focus({ focusVisible: true });
      if (document.activeElement !== el || !el.matches(":focus-visible")) continue;
      stops++;
      el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const s = getComputedStyle(el);
      const name = `${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") || el.textContent || el.id).trim().replace(/\s+/g, " ").slice(0, 40)}"`;
      if (`${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}` !== `solid 2px ${pen}`) wrong.push(`${name} has ${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}`);
      if (look(el) !== before) wrong.push(`${name} has a mark of its own`);
      const box = el.getBoundingClientRect();
      const reach = parseFloat(s.outlineOffset) + 2;
      if (room(el) + parseFloat(s.outlineOffset) < 0) wrong.push(`${name} has the outline through its letters`);
      const shows = { across: true, down: true };
      for (let up = el.parentElement; up; up = up.parentElement) {
        const clips = up === document.documentElement ? null : getComputedStyle(up);
        if (clips && clips.overflowX === "visible" && clips.overflowY === "visible") continue;
        const r = clips ? up.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
        const [left, top] = clips ? [r.left + up.clientLeft, r.top + up.clientTop] : [0, 0];
        const [right, bottom] = clips ? [left + up.clientWidth, top + up.clientHeight] : [r.right, r.bottom];
        // What is wider or taller than the box it scrolls in cannot show both ends at once.
        const slides = (overflow) => !clips || /auto|scroll/.test(overflow);
        // Nor in the boxes round that one, which clip its corners.
        const fits = { across: (shows.across &&= !slides(clips?.overflowX) || box.width < right - left), down: (shows.down &&= !slides(clips?.overflowY) || box.height < bottom - top) };
        const cut = [["left", left - box.left], ["top", top - box.top], ["right", box.right - right], ["bottom", box.bottom - bottom]].filter(([side, over]) => over + reach > 0.5 && (/left|right/.test(side) ? fits.across : fits.down));
        if (cut.length) wrong.push(`${name} is cut on the ${cut.map(([side]) => side).join(" and ")}`);
        if (cut.length || (clips && clips.position === "fixed")) break;
      }
    }
    return { stops, wrong };
  }, TYPED_IN);

const inDialog = (page) => page.evaluate(() => !!document.activeElement?.closest("[role=dialog]"));

/** Tab goes round and round in the dialog that is open, both ways. */
async function staysIn(page, what) {
  await holds(() => inDialog(page), `the keyboard is in ${what}`);
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let n = 1; n <= 24; n++) {
      await page.keyboard.press(key);
      await is(() => inDialog(page), true, `${key} ${n} in ${what}`);
    }
  }
}

export default (check) => {
  check("whatever the keyboard is on has an outline, the same one everywhere, and it is whole", { at: ["wide", "phone"] }, async ({ page, open, site, where }) => {
    const places = [["dark", "/"], ["light", "/learn"], ["paper", "/reference"], ["high contrast", "/learn/calling-conventions"], ["midnight", "/practice"], ["glacier", "/reference#converter"], ["ember", "/practice/down-to-one-digit"], ["forest", "/practice/quiz-basic-loops"], ["rose", "/reference#pitfalls"], ["dusk", "/practice/draw-frame-locals"]];
    const own = page.viewportSize();
    await open("/playground");
    for (const [theme, address] of places) {
      await page.evaluate((id) => localStorage.setItem("aarch64-playground:theme", id), theme.replace(" ", "-"));
      await page.goto(site + address);
      // Its own size, and one between a phone's and a computer's.
      for (const size of [own, { width: 768, height: 1024 }]) {
        await page.setViewportSize(size);
        await page.waitForTimeout(400);
        const { stops, wrong } = await unmarked(page);
        await is(async () => wrong.slice(0, 5), [], `${address} in ${theme} at ${size.width}`);
        await holds(async () => stops > 8, `the ${stops} places on ${address} at ${size.width}`);
      }
    }
    await page.setViewportSize(own);
    await open({ source: ADD2 });
    await is(async () => (await unmarked(page)).wrong.slice(0, 5), [], "the playground");
    await where.tool(page, "share");
    await is(async () => (await unmarked(page)).wrong.slice(0, 5), [], "the share box");
  });

  // The coloured program lies under the box a phone types in, whose own letters are clear. Left to
  // the site's colour for what is selected, they came back over the others and blurred them.
  check("a selected letter on a phone is drawn once", { at: ["phone"], open: { source: ADD2 } }, async ({ page }) => {
    const box = page.getByRole("textbox", { name: "assembly source" });
    await box.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await holds(() => box.evaluate((el) => el.selectionEnd - el.selectionStart > 100), "the program is selected");
    await is(() => box.evaluate((el) => [getComputedStyle(el), getComputedStyle(el, "::selection")].map((s) => s.color)), ["rgba(0, 0, 0, 0)", "rgba(0, 0, 0, 0)"], "the box's own letters, at rest and selected");
    await holds(() => box.evaluate((el) => getComputedStyle(el, "::selection").backgroundColor !== "rgba(0, 0, 0, 0)"), "the selection has a ground");
  });

  // The marker lies under the letters and the selection over it: a comment's own ink, or the
  // selection's, would leave too little between a letter and the two of them.
  check("the line a program stopped on stays marked where it is selected, in the marker's own ink", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.press(page, "step");
    // The line marked before the step stands elsewhere, and the step scrolls.
    await is(() => where.markedLine(page), ADD2.split("\n").findIndex((text) => text.startsWith("main:")) + 2, "the line after the step");
    const line = page.locator(".current-line-highlight").first();
    const drawn = () => page.evaluate(() => {
      const probe = document.body.appendChild(document.createElement("i"));
      probe.style.cssText = "color: var(--hi-ink); background: var(--hi)";
      const { color, backgroundColor } = getComputedStyle(probe);
      probe.remove();
      const band = document.querySelector(".listing-band");
      const row = document.querySelector(".current-line-highlight").getBoundingClientRect();
      const inks = [...document.querySelectorAll(".current-line-words")].map((el) => getComputedStyle(el).color);
      return [
        getComputedStyle(band).backgroundColor === backgroundColor ? "marked" : "not marked",
        Math.abs(band.getBoundingClientRect().top - row.top) < 1 ? "on its row" : "off its row",
        inks.length > 0 && inks.every((ink) => ink === color) ? "in its ink" : inks,
      ];
    });
    await is(drawn, ["marked", "on its row", "in its ink"], "the stopped line");
    const at = await line.boundingBox();
    await page.mouse.click(at.x + 120, at.y + at.height / 2, { clickCount: 3 });
    await holds(() => page.locator(".monaco-editor .selected-text").count(), "the line is selected");
    await is(drawn, ["marked", "on its row", "in its ink"], "the stopped line, selected");
  });

  // The line a found word is on has a faint fill of its own, whole.
  check("a chosen word and a found one are not tinted twice", { open: { source: ADD2 } }, async ({ page, where }) => {
    const tints = () =>
      page.evaluate(() => {
        const word = document.querySelector(".monaco-editor .selected-text")?.getBoundingClientRect();
        return [...document.querySelectorAll(".monaco-editor .view-overlays > div > *")]
          .filter((el) => {
            const r = el.getBoundingClientRect();
            const apart = !word || r.left >= word.right - 1 || r.right <= word.left + 1 || r.top >= word.bottom - 1 || r.bottom <= word.top + 1;
            return !apart && !/, 0\)$/.test(getComputedStyle(el).backgroundColor);
          })
          .map((el) => /selected-text|\S+$/.exec(el.className)[0]);
      });
    const drawn = (mark) => page.locator(`.monaco-editor .${mark}`).first().waitFor({ state: "attached" });
    await page.locator(".monaco-editor .view-line span", { hasText: /^mov$/ }).first().dblclick();
    await drawn("wordHighlightText");
    await is(tints, ["selected-text"], "under the chosen word");
    await page.keyboard.press(`${await where.cmd(page)}+f`);
    await page.keyboard.type("printf");
    await drawn("currentFindMatch");
    await is(tints, ["selected-text", "rangeHighlight"], "under the found word");
  });

  check("the keyboard stays in the site's menu until it is closed", { at: ["phone"] }, async ({ page, site, where }) => {
    await page.goto(`${site}/learn`);
    await where.siteMenu(page);
    await staysIn(page, "the menu");
  });

  check("the keyboard stays in each of the playground's boxes until it is closed", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    // A phone has no list of shortcuts.
    const names = ["share", "diagnostic bundle", "commands", ...((await where.isPhone(page)) ? [] : ["keyboard shortcuts"])];
    for (const name of names) {
      await where.tool(page, name);
      await staysIn(page, name);
      for (let n = 0; n < 3 && (await page.getByRole("dialog").count()); n++) await page.keyboard.press("Escape");
      await is(() => page.getByRole("dialog").count(), 0, `${name}, closed`);
    }
  });
};
