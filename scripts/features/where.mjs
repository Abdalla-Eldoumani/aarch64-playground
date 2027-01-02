// Where things are on the site. The checks never touch the page themselves: they ask this file to
// press, open and read, always the way a visitor would, from what is on the screen. When something
// moves, this file changes and the checks do not.

import { named } from "./say.mjs";

const button = (page, name) => page.getByRole("button", named(name));
const low = (text) => text.trim().toLowerCase();
/** A tab, by its words; the console's can say more after a comma. */
const debugTab = (page, name) => page.getByRole("tab", { name: new RegExp(`^${name}( ?,|$)`, "i") });

// Opening the playground

/** Waits until the playground can be used: the editor holds the program and its buttons answer. */
export async function ready(page) {
  await page.locator(".monaco-editor .view-line:visible, textarea[aria-label^='assembly source' i]:visible").first().waitFor({ timeout: 20000 });
  await button(page, "assemble").first().waitFor({ timeout: 20000 });
}

// Running

/** assemble, run, pause, step, back, step over, step out, run to cursor, reset. */
export async function press(page, name) {
  const control = name === "assemble" ? button(page, name).last() : button(page, name).first();
  if (!(await control.isVisible().catch(() => false)) && (await isPhone(page)) && /over|out|cursor/.test(name)) await button(page, "more ways to step").click();
  await control.click();
}
export async function enabled(page, name) {
  const control = name === "assemble" ? button(page, name).last() : button(page, name).first();
  return (await control.count()) > 0 && (await control.isEnabled());
}
/** How many instructions have run, as the page says it. */
export async function steps(page) {
  if (await isPhone(page)) {
    const said = await page.locator('[role="status"]').allInnerTexts();
    const hit = said.map((t) => /([\d,]+) steps?/.exec(t)).find(Boolean);
    return hit ? Number(hit[1].replace(/,/g, "")) : 0;
  }
  const label = await page.locator('[role="status"][aria-label$="executed"]').first().getAttribute("aria-label", { timeout: 1500 }).catch(() => null);
  return label ? Number(/[\d,]+/.exec(label)[0].replace(/,/g, "")) : 0;
}
/** The words beside the run controls: an error, a stop's reason, or nothing. */
export async function said(page) {
  const parts = await page.locator('[role="alert"], [role="status"]').allInnerTexts();
  return parts.join("\n").trim();
}
/** Only what the page calls out as a problem. */
export async function problem(page) {
  return (await page.locator('[role="alert"]').allInnerTexts()).join("\n").trim();
}
/** The line of the open file marked as the next to run, or null. */
export async function markedLine(page) {
  if (await touch(page)) return page.evaluate(() => {
    const band = document.querySelector(".listing-band")?.getBoundingClientRect().top;
    const row = [...document.querySelectorAll("[data-gutter-line]")].find((number) => Math.abs(number.getBoundingClientRect().top - band) < 9);
    return row ? Number(row.dataset.gutterLine) : null;
  });
  const mark = ".current-line-highlight, .current-line-in-call";
  let [line] = await marked(page, mark);
  if (line) return line;
  // Below the fold, where not every browser keeps the lines in the page: scroll down to look, and back.
  const box = await page.locator(".monaco-editor").first().boundingBox();
  await page.mouse.move(box.x + box.width - 40, box.y + box.height / 2);
  const last = () => page.evaluate(() => Math.max(...[...document.querySelectorAll(".monaco-editor .line-numbers")].map((n) => Number(n.textContent))));
  /** Where the text stands, once that is no longer `was` or some frames have gone by. */
  const place = (was) => page.evaluate(async (was) => {
    const top = () => parseFloat(document.querySelector(".monaco-editor .lines-content").style.top) || 0;
    for (let n = 0; n < 20 && top() === was; n++) await new Promise(requestAnimationFrame);
    return top();
  }, was);
  const stood = await place();
  for (let before = 0, now = await last(); !line && now > before; before = now, now = await last()) {
    await page.mouse.wheel(0, box.height / 2);
    await page.waitForTimeout(80);
    [line] = await marked(page, mark);
  }
  // Not by the same turns of the wheel: the end of the text stops it, and a turn is not as long in every browser.
  for (let n = 0, now = await place(); n < 8 && Math.abs(now - stood) > 1; n++) {
    await page.mouse.wheel(0, now - stood);
    now = await place(now);
  }
  return line ?? null;
}
/** The numbers of the lines that carry a mark in the editor. */
function marked(page, mark) {
  return page.evaluate((selector) => {
    const top = (el) => el.getBoundingClientRect().top;
    const numbers = [...document.querySelectorAll(".monaco-editor .line-numbers")];
    return [...document.querySelectorAll(selector)].map((el) => Number(numbers.find((n) => Math.abs(top(n) - top(el)) < 9)?.textContent)).filter(Boolean).sort((a, b) => a - b);
  }, mark);
}

// The editor

const touch = (page) => page.locator("textarea[aria-label='assembly source' i]").isVisible();
/** The key the editor's shortcuts start with: Cmd on a Mac, Ctrl elsewhere. */
export const cmd = async (page) => ((await page.evaluate(() => navigator.userAgent.includes("Macintosh"))) ? "Meta" : "Control");
/** Puts several lines in at the caret. Playwright's own way of doing it writes them twice in Firefox, so there they are pasted. */
export async function insert(page, text) {
  if (page.context().browser().browserType().name() !== "firefox") return page.keyboard.insertText(text);
  // `data` and `dataType` are how Firefox takes the text of a paste that a script makes.
  await page.evaluate((data) => void document.activeElement.dispatchEvent(new ClipboardEvent("paste", { data, dataType: "text/plain", bubbles: true, cancelable: true })), text);
}
/** Goes to the start or the end of the code, by the keys the editor has for it. */
async function goTo(page, end) {
  const mac = (await cmd(page)) === "Meta" && !(await page.evaluate(() => document.activeElement.matches("[aria-label='assembly source' i]")));
  await page.keyboard.press(mac ? `Meta+Arrow${end ? "Down" : "Up"}` : `Control+${end ? "End" : "Home"}`);
}
/** The text of the open file, or of as much of it as is on screen. A program opens at the line that runs first: where that
 *  took the sheet down by itself, with the caret left at the file's start, as much of it from there. */
export async function source(page) {
  if (await touch(page)) return page.locator("textarea[aria-label='assembly source' i]").inputValue();
  // Both at one moment: an example that has just been opened goes down to its run once it is built.
  const look = () => page.evaluate(() => {
    const has = (mark) => document.querySelector(`.monaco-editor ${mark}`) !== null;
    const text = [...document.querySelectorAll(".monaco-editor .view-line")]
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((line) => line.textContent.replace(/\u00a0/g, " ")).join("\n");
    return { text, wentDown: has(".current-line-highlight") && !has(".active-line-number") };
  });
  let { text, wentDown } = await look();
  if (wentDown) await fromTop(page, async () => void ({ text } = await look()));
  return text;
}
/** Reads the editor of the page, or of one frame on it, from its first row on, a sheet at a time while `read` asks for
 *  more, and leaves it where it stood. */
async function fromTop(where, read) {
  const page = where.page?.() ?? where;
  const editor = where.locator(".monaco-editor").first();
  const at = () => editor.evaluate((el) => -parseFloat(el.querySelector(".lines-content").style.top) || 0);
  const box = await editor.boundingBox();
  await page.mouse.move(box.x + box.width - 40, box.y + box.height / 2);
  // One turn goes 50 px in Chrome, whatever is asked, so a long way is many of them on end, which are over once it stands.
  const wheel = async (by, turns = 1) => {
    const from = await at();
    await Promise.all(Array.from({ length: turns }, () => page.mouse.wheel(0, by)));
    for (let n = 0; n < 8 && (await at()) === from; n++) await page.waitForTimeout(25);
    for (let was = null; turns > 1 && was !== (was = await at()); ) await page.waitForTimeout(25);
    return (await at()) - from;
  };
  const start = await at();
  const turn = box.height / 2;
  while ((await at()) > 0 && (await wheel(-turn, Math.ceil((await at()) / turn))) !== 0);
  // The rows are drawn a moment after they have moved.
  await editor.locator(".line-numbers", { hasText: /^1$/ }).first().waitFor({ timeout: 2000 }).catch(() => {});
  // A turn is not the same way in every browser, so the first one is measured, and then each look is most of a sheet further.
  const notch = (await read()) ? await wheel(turn) : 0;
  const most = Math.max(1, Math.floor((0.8 * box.height) / notch));
  while (notch > 0 && (await read()) && (await wheel(turn, most)) > 0);
  for (let n = 0, left = start - (await at()); n < 20 && Math.abs(left) > 1; n++, left = start - (await at())) {
    const turns = notch > 0 ? Math.floor(Math.abs(left) / notch) : 0;
    if ((await wheel(turns > 0 ? Math.sign(left) * turn : left, Math.max(1, turns))) === 0) break;
  }
}
/** The lines of code on screen in a phone's editor, which draws them under a field whose own letters are clear. */
export async function drawn(page) {
  return page.evaluate(() => {
    const { top, bottom } = document.querySelector(".listing-scroll").getBoundingClientRect();
    const rows = [...document.querySelectorAll("pre[aria-hidden] > div")];
    const middle = (row) => (row.getBoundingClientRect().top + row.getBoundingClientRect().bottom) / 2;
    return rows.filter((row) => middle(row) > top && middle(row) < bottom).map((row) => row.textContent).join("\n");
  });
}
/** Puts the caret at the end of a line, with the keys, so the page hears of it. */
export async function caretOn(page, line) {
  if (await touch(page)) await page.locator("textarea[aria-label='assembly source' i]").focus();
  // On the text, which starts after the machine code where that is shown.
  else await page.locator(".monaco-editor").first().click({ position: { x: 240, y: 60 } });
  await goTo(page);
  for (let n = 1; n < line; n++) await page.keyboard.press("ArrowDown");
  await page.keyboard.press("End");
}
/** Puts the caret at the very end of the code, which brings its last line on screen. */
export async function toEnd(page) {
  await caretOn(page, 1);
  await goTo(page, true);
}
/** Clicks beside a line number. */
export async function clickMargin(page, line) {
  if (await touch(page)) {
    await caretOn(page, line);
    const box = await page.locator(`[data-gutter-line="${line}"]`).boundingBox();
    return page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  }
  const number = page.locator(".monaco-editor .line-numbers", { hasText: new RegExp(`^${line}$`) }).first();
  const box = await number.boundingBox();
  await page.mouse.click(box.x - 8, box.y + box.height / 2);
}
export async function breakpoints(page) {
  if (await touch(page)) {
    const said = await page.getByRole("button", { name: /^breakpoints/ }).getAttribute("aria-label");
    return (/on lines? ([\d, ]+)/.exec(said)?.[1] ?? "").split(", ").filter(Boolean).map(Number);
  }
  return marked(page, ".breakpoint-glyph");
}
/** How many stretches of the open file are underlined, by kind. */
export async function underlined(page) {
  return page.evaluate(() => ({ errors: document.querySelectorAll(".monaco-editor .squiggly-error").length, warnings: document.querySelectorAll(".monaco-editor .squiggly-warning").length }));
}
/** The web addresses in the open file that are shown as links. */
export const links = (page) => page.locator(".monaco-editor .detected-link").allInnerTexts();
/** The lines marked as not building. */
export const badLines = (page) => marked(page, ".error-line-highlight");
/** The word underlined as the one that is wrong, or null. */
export async function wrongWord(page) {
  if (await touch(page)) return page.evaluate(() => document.querySelector("pre[aria-hidden] .squiggly-error")?.textContent ?? null);
  return (await under(page, "error"))[0] ?? null;
}
/** The texts with a warning's wavy line under them, from the top. */
export const warned = (page) => under(page, "warning");
async function under(page, kind) {
  return page.evaluate((kind) => [...document.querySelectorAll(`.monaco-editor .squiggly-${kind}`)].map((line) => line.getBoundingClientRect()).sort((a, b) => a.top - b.top).map((mark) => {
    // The mark is a box of its own over the code: the letters inside it are the word.
    const row = [...document.querySelectorAll(".monaco-editor .view-line")].find((l) => Math.abs(l.getBoundingClientRect().top - mark.top) < 6);
    const letters = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    let word = "";
    for (let node = letters.nextNode(); node; node = letters.nextNode()) {
      for (let i = 0; i < node.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const box = range.getBoundingClientRect();
        const middle = (box.left + box.right) / 2;
        if (middle > mark.left && middle < mark.right) word += node.data[i];
      }
    }
    return word.replace(/\u00a0/g, " ");
  }), kind);
}
/** The words of the note that opens over a word on a line. */
export async function hoverText(page, line, word) {
  await caretOn(page, line);
  await page.keyboard.press("Home");
  const spot = await page.evaluate((w) => {
    const caret = document.querySelector(".monaco-editor .cursor").getBoundingClientRect();
    const row = [...document.querySelectorAll(".monaco-editor .view-line")].find((l) => Math.abs(l.getBoundingClientRect().top - caret.top) < 6);
    const box = [...row.querySelectorAll("span span")].find((x) => x.textContent.includes(w)).getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  }, word);
  await page.mouse.move(spot.x + 30, spot.y + 2);
  await page.mouse.move(spot.x, spot.y, { steps: 4 });
  const card = page.locator(".monaco-hover:not(.hidden)").first();
  await card.waitFor({ timeout: 3000 });
  return card.innerText();
}
/** The names in the list that opens while typing, or an empty list. */
export async function suggestions(page) {
  const list = page.locator(".suggest-widget.visible .monaco-list-row");
  await list.first().waitFor({ timeout: 2500 }).catch(() => {});
  return (await list.allInnerTexts()).map((t) => t.split("\n")[0]);
}
/** The words of the box that finds text in the file, when it is open. */
export const findOpen = (page) => page.locator(".monaco-editor .find-widget.visible").isVisible();
/** How many colours the program is written in, from its first line to its last. */
export async function colours(page) {
  const seen = new Set();
  const read = async () => {
    const inks = await page.evaluate(() => [...document.querySelectorAll(".monaco-editor .view-line span span, pre[aria-hidden] div span")].map((s) => getComputedStyle(s).color));
    for (const ink of inks) seen.add(ink);
    return true;
  };
  await ((await touch(page)) ? read() : fromTop(page, read));
  return seen.size;
}

// The machine

/** Brings a part of the machine on screen and returns it. */
export async function view(page, name) {
  if (name === "registers") {
    if (await isPhone(page)) await phoneTab(page, "regs");
    return page.getByRole("group", named("register values"));
  }
  if (name === "next instruction") return page.getByLabel("next instruction");
  if (await isPhone(page)) {
    await phoneTab(page, name === "console" ? "console" : "more");
    if (name !== "console") await phoneMore(page, name);
    return page.locator("#phone-panel");
  }
  const isStack = name === "stack" || name === "bytes";
  const tab = debugTab(page, isStack ? "stack" : name);
  // On a desk the stack is in the machine's column; on a tablet the disassembly is under the code.
  const hasTab = (await tab.count()) > 0;
  if (hasTab) await tab.click();
  if (isStack) await button(page, name === "bytes" ? "bytes" : "frames").click();
  if (!hasTab) return page.getByRole("group", named(isStack ? "stack" : name));
  // A part is fetched the first time it is opened.
  await page.waitForFunction(() => document.querySelector("[role=tabpanel]:not([hidden])")?.textContent.trim());
  return page.getByRole("tabpanel").first();
}
/** The name of the part in front, beside the code or on a phone's screen. */
export async function inFront(page) {
  if (!(await isPhone(page))) return low((await page.getByRole("tablist", named("debug view")).getByRole("tab", { selected: true }).innerText()).split(",")[0]);
  const list = page.locator("#phone-panel").getByRole("combobox", named("choose a view"));
  return (await list.isVisible()) ? low(await list.innerText()) : phoneView(page);
}
/** An x register's value as the register list shows it, whatever base it is written in. */
export async function register(page, name) {
  if (!(await registerRow(page, name.toUpperCase()).count())) await integerRegisters(page);
  const text = await registerRow(page, name.toUpperCase()).locator("[title]").last().getAttribute("title", { timeout: 1500 });
  return BigInt(text.replace(/[, ]/g, ""));
}
const registerRow = (page, label) => page.getByRole("group", named("register values")).locator("div", { has: page.locator(`xpath=./span[1][normalize-space()="${label}"]`) }).last();
/** The words of a d or v register's row, spaces made single. */
export async function floatRegister(page, name) {
  const view = page.getByRole("group", named("register view")).getByRole("button", { name: new RegExp(`^${name[0]}0`) });
  if ((await view.getAttribute("aria-pressed")) !== "true") await view.click();
  const list = page.getByRole("group", named("register values"));
  const row = list.locator("div", { has: page.locator(`xpath=./span[1][starts-with(normalize-space(), "${name[0] === "v" ? `${name} (` : name.toUpperCase()}")]`) }).first();
  return (await row.innerText()).replace(/\s+/g, " ");
}
export async function integerRegisters(page) {
  await button(page, "x0–x30").or(page.getByRole("button", { name: "x0–x30 changed" })).first().click();
}
export async function numberBase(page, base) {
  await page.getByRole("group", { name: /value format$/ }).first().getByRole("button", named(base === 10 ? "dec" : "hex")).click();
}
/** The set flags, such as "NC". */
export async function flags(page) {
  return page.evaluate(() => {
    const out = [];
    for (const span of document.querySelectorAll("span")) if (/^[NZCV]$/.test(span.textContent) && / set\b/.test(span.parentElement.textContent.replace(/clear/, ""))) out.push(span.textContent);
    return [..."NZCV"].filter((f) => out.includes(f)).join("");
  });
}
/** Each call's frame, main first: its name, its size, and its slots with their offset, name and value. */
export async function frames(page) {
  const stack = await view(page, "stack");
  return stack.locator("[data-call]").evaluateAll((calls) => calls.map((call) => {
    const [head, ...rows] = [call.querySelector("p"), ...call.querySelectorAll("ul > li")];
    return {
      name: head.querySelector("span").textContent,
      bytes: Number(/(\d+) bytes/.exec(head.textContent)?.[1]),
      from: Number(/line (\d+)/.exec(head.textContent)?.[1]) || null,
      slots: rows.map((row) => ({ offset: row.children[0].textContent.replace(/\s/g, ""), words: `${row.children[1].children[0].textContent} | ${row.children[1].children[1].textContent}`, marks: row.children[2].textContent.replace(/[←\s]|points here/g, "") })),
    };
  }));
}
/** The calls made so far, in order, with what each returned. */
export async function calls(page) {
  const stack = await view(page, "stack");
  return stack.locator("[data-calls] p").evaluateAll((rows) => rows.map((row) => `${row.querySelector("[aria-hidden]").textContent} ${/ · (.*?)(, |$)/.exec(row.textContent)?.[1] ?? ""}`));
}
/** What the playground says went wrong with the stack. */
export async function stackNotes(page) {
  return (await view(page, "stack")).locator("[data-cards] li").allInnerTexts();
}

// Input and output

/** What the program has printed, with nothing the site adds. */
export async function output(page) {
  if (await isPhone(page)) await phoneTab(page, "console");
  else await debugTab(page, "console").click();
  const box = page.locator(".inner-scroll.font-mono.whitespace-pre-wrap").first();
  return box.evaluate((el) => (el.firstElementChild?.tagName === "SPAN" ? el.firstElementChild.textContent : ""));
}
/** Everything the console says, the site's own words included. */
export async function consoleText(page) {
  return (await view(page, "console")).innerText();
}
export async function answer(page, text) {
  const box = page.getByRole("textbox", named("Standard input"));
  await box.fill(text);
  await box.press("Enter");
}
export async function endInput(page) {
  const box = page.getByRole("textbox", named("Standard input"));
  await box.fill("");
  await box.press("Control+d");
}
export async function waiting(page) {
  // The timeline says it too, and a phone hides it with the code while the console shows.
  return page.getByText("waiting for input").filter({ visible: true }).first().isVisible();
}
export async function setArgs(page, text) {
  if (await isPhone(page)) await openMenu(page);
  await page.getByRole("textbox", named("args (command-line arguments)")).fill(text);
  if (await isPhone(page)) await page.keyboard.press("Escape");
}
export async function args(page) {
  if (await isPhone(page)) await openMenu(page);
  const text = await page.getByRole("textbox", named("args (command-line arguments)")).inputValue();
  if (await isPhone(page)) await page.keyboard.press("Escape");
  return text;
}

// The program

export async function files(page) {
  // By attribute: after a rename, looking these up by role takes Playwright's Firefox down.
  return page.locator("[role=group][aria-label='source files' i] button").evaluateAll((all) => all.map((b) => b.getAttribute("aria-label") ?? b.textContent).filter((n) => /\.(s|asm|inc)$/.test(n) && !/^remove /.test(n)));
}
export async function addFile(page, name) {
  await page.getByRole("textbox", named("new file name")).fill(name);
  await button(page, "add file").click();
}
export async function openFile(page, name) {
  await page.getByRole("group", named("source files")).getByRole("button", named(name)).click();
}
export async function removeFile(page, name) {
  await button(page, `remove ${name}`).click();
}
export async function renameFile(page, name, next) {
  page.once("dialog", (d) => d.accept(next));
  await page.getByRole("group", named("source files")).getByRole("button", named(name)).dblclick();
}
async function choose(page, list, choice) {
  await page.getByRole("combobox", named(list)).click();
  await page.getByRole("option", named(choice)).click();
}
export async function examples(page) {
  await page.getByRole("combobox", named("load an example program")).click();
  const names = await page.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  return names;
}
/** `agree` answers what the page asks before it replaces edited code; returns what it asked, or null. */
export async function loadExample(page, name, agree = true) {
  let asked = null;
  const answer = (dialog) => { asked = dialog.message(); return agree ? dialog.accept() : dialog.dismiss(); };
  page.once("dialog", answer);
  await choose(page, "load an example program", name);
  await page.waitForTimeout(400);
  page.off("dialog", answer);
  return asked;
}
export async function recents(page) {
  const list = page.getByRole("combobox", named("load recent program"));
  if (!(await list.isEnabled())) return [];
  await list.click();
  const names = await page.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  return names.filter((n) => n !== "clear history");
}
export async function loadRecent(page, name) {
  await choose(page, "load recent program", name);
}
export async function clearRecents(page) {
  await choose(page, "load recent program", "clear history");
}
/** Hands files to the page as if they had been picked from the computer. `agree` answers what the
 *  page asks before it replaces code; returns what it asked, or null. */
export async function importFiles(page, picked, agree = true) {
  let asked = null;
  const answer = (dialog) => { asked = dialog.message(); return agree ? dialog.accept() : dialog.dismiss(); };
  page.once("dialog", answer);
  const chooser = page.waitForEvent("filechooser");
  await button(page, "import assembly file").click();
  await (await chooser).setFiles(picked);
  await page.waitForTimeout(400);
  page.off("dialog", answer);
  return asked;
}
/** "asm", "s" or "workspace": returns the name and text of the file that lands on the computer. */
export async function exportAs(page, kind) {
  await page.getByRole("combobox", named("export the program")).click();
  return downloaded(page, () => page.getByRole("option", { name: { asm: /\.asm/, s: /\.s\b/, workspace: /workspace/ }[kind] }).click());
}
/** "console" or "terminal", for an example that can run in either; null when there is no such choice. */
export async function runIn(page, where) {
  const group = page.getByRole("group", named("run in"));
  if (!(await group.isVisible().catch(() => false))) return null;
  if (where) await group.getByRole("button", { name: `run in the ${where}` }).click();
  return low(await group.getByRole("button", { pressed: true }).textContent());
}

// The tools

/** share, diagnostic bundle, tutorials, commands, keyboard shortcuts, copy, walkthrough: opens it and returns its box. */
export async function tool(page, name) {
  const labels = { share: "share program", copy: "copy source to clipboard" };
  if (name === "walkthrough") {
    await button(page, "tutorials").click();
    await button(page, "interface walkthrough").click();
  } else if (await isPhone(page)) {
    await openMenu(page);
    await button(page, labels[name] ?? name).click();
  } else await button(page, labels[name] ?? name).click();
  return page.getByRole("dialog").last();
}
/** The list of themes, opened if it was not. */
async function themeList(page) {
  const phone = await isPhone(page);
  const list = page.locator(`[role=radiogroup][aria-label=theme]${phone ? "" : "[data-open=true]"}`).filter({ visible: true });
  if (!(await list.isVisible())) await (phone ? openMenu(page) : page.getByRole("button", { name: /^theme: / }).click());
  await list.waitFor();
  return list;
}
/** The names in the theme list, in order. */
export async function themes(page) {
  const names = await (await themeList(page)).getByRole("radio").evaluateAll((all) => all.map((r) => r.getAttribute("aria-label")));
  await page.keyboard.press("Escape");
  return names.map(low);
}
export async function pickTheme(page, name) {
  await (await themeList(page)).getByRole("radio", named(name)).click();
  await page.keyboard.press("Escape");
}
/** Bigger or smaller text in one part of the page; returns the percentage it says. */
export async function zoom(page, part, change) {
  const box = part === "registers" ? page.locator("[data-walkthrough=registers]") : page.getByRole("tabpanel").first();
  if (change) await box.getByRole("button", { name: change > 0 ? "zoom in" : "zoom out" }).click();
  const label = await box.getByRole("button", { name: /^reset zoom/ }).getAttribute("aria-label");
  return Number(/(\d+) percent/.exec(label)[1]);
}

// Phones

export async function isPhone(page) {
  return (await page.locator("#phone-tab-code, #phone-tab-regs").count()) > 0;
}
async function phoneTab(page, id) {
  const tab = page.locator(`#phone-tab-${id}`);
  if ((await tab.getAttribute("aria-selected")) !== "true") await tab.click();
}
async function phoneMore(page, name) {
  const wanted = named({ bytes: "stack", "next instruction": "stack" }[name] ?? name);
  const panel = page.locator("#phone-panel");
  const list = panel.getByRole("combobox", named("choose a view"));
  if (await list.isVisible()) {
    if (wanted.name.test((await list.innerText()).trim())) return;
    await list.click();
    await page.getByRole("option", wanted).click();
  } else await panel.getByRole("button", wanted).click();
}
/** The names of the views a phone switches between, in order. */
export async function phoneViews(page) {
  return (await page.getByRole("tablist", named("playground view")).getByRole("tab").allInnerTexts()).map(low);
}
export async function openMenu(page) {
  await button(page, "menu").click();
  return page.getByRole("dialog").last();
}
/** Which view a phone has on screen. */
export async function phoneView(page) {
  return low(await page.getByRole("tablist", named("playground view")).getByRole("tab", { selected: true }).innerText());
}

// History

/** Shows the machine as it was after some number of steps. */
export async function history(page, step) {
  const slider = page.getByRole("slider", named("replay step slider"));
  await slider.fill(String(step));
}
export async function replay(page) {
  await button(page, "run").click();
}
/** Whether the band on the line that runs next goes across the row, with a wedge before the line's number. */
export async function bandAndWedge(page) {
  return page.locator(".listing-band").evaluate((band) => {
    const { left, right } = band.closest(".listing").getBoundingClientRect();
    const box = band.getBoundingClientRect();
    return { across: box.left <= left && box.right >= right, wedge: getComputedStyle(band, "::before").display !== "none" };
  });
}
/** The lines of the open file in sight, in order, with where on the page each one's row begins. */
export async function rowsInSight(page) {
  return page.evaluate(() => {
    const sheet = document.querySelector(".listing-text:not([data-waits]) .monaco-editor, .listing-scroll").getBoundingClientRect();
    return [...document.querySelectorAll(".monaco-editor .line-numbers, [data-gutter-line]")]
      .map((number) => ({ line: Number(number.textContent), top: number.getBoundingClientRect().top }))
      .filter(({ top }) => top >= sheet.top - 1 && top + 20 <= sheet.bottom + 1)
      .sort((a, b) => a.line - b.line);
  });
}
/** How far the code is moved to the left, out from under what stands beside it, in pixels. */
export async function codeSlid(page) {
  const { from } = await codeColumn(page);
  return page.evaluate((from) => Math.round(from - document.querySelector(".monaco-editor .lines-content, .listing-source").getBoundingClientRect().left), from);
}
/** How many shadows lie over the code. */
export const shadows = (page) => page.locator(".monaco-editor .scroll-decoration").count();
const foldArrows = (page) => page.locator(".monaco-editor .margin-view-overlays [class*='codicon-folding']");
/** Folds a line's part away with the arrow beside it, or opens it. */
export async function pressArrow(page, line) {
  // They come a moment after the text.
  await foldArrows(page).first().waitFor({ state: "attached" });
  const { top } = (await rowsInSight(page)).find((row) => row.line === line);
  const middles = await foldArrows(page).evaluateAll((all) => all.map((arrow) => {
    const { top, right } = arrow.getBoundingClientRect();
    const drawn = getComputedStyle(arrow, "::before");
    return { top, x: right - parseFloat(drawn.right) - parseFloat(drawn.width) / 2 };
  }));
  await page.mouse.click(middles.find((arrow) => Math.abs(arrow.top - top) < 2).x, top + 10);
}
/** Presses so many pixels left of where a line's code begins. */
export async function pressBeforeCode(page, line, by = 6) {
  const { top } = (await rowsInSight(page)).find((row) => row.line === line);
  await page.mouse.click((await codeColumn(page)).from - by, top + 10);
}
/** How much the arrow beside a folded part and the three dots after it stand out from the band they are on, 1 for not
 *  at all. */
export async function foldOnBand(page) {
  return page.evaluate(() => {
    const light = (colour) => {
      const [r, g, b] = colour.match(/rgba?\(([^)]+)\)/)[1].split(",").map((part) => parseFloat(part) / 255).map((part) => (part > 0.04045 ? ((part + 0.055) / 1.055) ** 2.4 : part / 12.92));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const band = document.querySelector(".listing-band");
    const isOn = (element) => Math.abs(element.getBoundingClientRect().top - band.getBoundingClientRect().top) < 9;
    const ground = light(getComputedStyle(band).backgroundColor);
    const out = (ink) => (Math.max(light(ink), ground) + 0.05) / (Math.min(light(ink), ground) + 0.05);
    const arrow = [...document.querySelectorAll(".monaco-editor [class*='codicon-folding-collapsed']")].find(isOn);
    const dots = [...document.querySelectorAll(".monaco-editor .inline-folded")].find(isOn);
    return { arrow: out(getComputedStyle(arrow, "::before").borderRightColor), dots: out(getComputedStyle(dots, "::after").color) };
  });
}
/** The ground of a line's row, the commonest colour there, round its number and under its code. */
export async function groundsOf(page, line) {
  const { top } = (await rowsInSight(page)).find((row) => row.line === line);
  const { from } = await codeColumn(page);
  const ground = async (x, width) => (await pictured(page, { x, y: top, width, height: 20 })).evaluate(({ row }) => row(0).ground);
  return { number: await ground(from - 24, 24), code: await ground(from, 200) };
}
/** How far what is drawn by rows stands from the lines it belongs to, in pixels: the band and the machine code of the
 *  line that runs next, and the ruling. */
export async function apart(page) {
  return page.evaluate(() => {
    const top = (at) => document.querySelector(at).getBoundingClientRect().top;
    const lit = top(".monaco-editor .current-line-number");
    const ruled = top(".listing-ruling") + parseFloat(getComputedStyle(document.querySelector(".listing-ruling")).backgroundPositionY);
    const pixels = (far) => Math.abs(Math.round(far));
    return { band: pixels(top(".listing-band") - lit), code: pixels(top(".listing-lit") - lit), ruling: pixels(lit - ruled) % 20 };
  });
}
/** Whether the band slides, and not only jumps, while `act` is done and the text is built again. */
export async function bandSlides(page, act) {
  await page.evaluate(() => {
    window.__slid = false;
    document.addEventListener("transitionrun", ({ target }) => (window.__slid ||= target.matches(".listing-band")));
  });
  await act();
  await page.waitForTimeout(1000);
  return page.evaluate(() => window.__slid);
}
/** Opens the editor's own box for the next problem, under the line that has it. */
export async function nextProblem(page) {
  await page.keyboard.press("Alt+F8");
  await page.locator(".monaco-editor .zone-widget .marker-widget").waitFor();
}
/** Closes that box with the button it has. */
export async function closeProblem(page) {
  await page.locator(".monaco-editor .zone-widget .codicon-close").click();
}
/** The middle of a line's number, or a place on its last digit. */
async function numberOf(page, line, part = "middle") {
  return page.evaluate(([line, part]) => {
    const text = document.createRange();
    text.selectNodeContents([...document.querySelectorAll(".monaco-editor .line-numbers")].find((n) => Number(n.textContent) === line));
    const { left, top, width, height } = text.getBoundingClientRect();
    return [part === "middle" ? left + width / 2 : left + width - 2, top + height / 2];
  }, [line, part]);
}
export async function pointAtNumber(page, line) {
  await page.mouse.move(...(await numberOf(page, line)));
}
/** Presses the number of a line and pulls to the one of another, where it lets go once the selection has come: Monaco
 *  follows the pointer a frame later. The selection of a whole line is drawn to the start of the row after it. */
export async function pullNumbers(page, from, to, part) {
  const end = await numberOf(page, to, part);
  await page.mouse.move(...(await numberOf(page, from, part)));
  await page.mouse.down();
  await page.mouse.move(...end, { steps: 4 });
  await page.waitForFunction((y) => [...document.querySelectorAll(".monaco-editor .selected-text")].some((part) => {
    const { top, bottom } = part.getBoundingClientRect();
    return top < y && y < bottom;
  }), end[1] + 20);
  await page.mouse.up();
}
/** What is held with the brackets to fold and to open. */
export const foldKeys = async (page) => ((await cmd(page)) === "Meta" ? "Meta+Alt" : "Control+Shift");
/** The lines with an arrow to see that folds them. */
export async function arrows(page) {
  const tops = await foldArrows(page).evaluateAll((all) => all.filter((arrow) => Number(getComputedStyle(arrow).opacity) === 1).map((arrow) => arrow.getBoundingClientRect().top));
  return (await rowsInSight(page)).filter(({ top }) => tops.some((at) => Math.abs(at - top) < 2)).map(({ line }) => line);
}
/** What stands on a part of the screen, to be asked of its points. */
async function pictured(page, clip) {
  const png = (await page.screenshot({ clip })).toString("base64");
  return page.evaluateHandle(async ([png, wide]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(png), (letter) => letter.charCodeAt(0))]));
    const { width, height } = image;
    const pen = Object.assign(document.createElement("canvas"), { width, height }).getContext("2d");
    pen.drawImage(image, 0, 0);
    const { data } = pen.getImageData(0, 0, width, height);
    const colour = (x, y) => data.subarray(4 * (y * width + x), 4 * (y * width + x) + 3);
    const scale = width / wide;
    const probe = document.body.appendChild(document.createElement("i"));
    const inks = ["--pen", "--hi-ink"].map((name) => {
      probe.style.color = `var(${name})`;
      return getComputedStyle(probe).color.match(/\d+/g).map(Number);
    });
    probe.remove();
    const apart = ([r, g, b], [red, green, blue]) => Math.hypot(r - red, g - green, b - blue);
    /** Whether all of a box is in the pen's ink, or in the one it has on the band. */
    const isInk = (x, y, wide, high) => inks.some((ink) => {
      for (let i = 0; i < wide; i++) for (let j = 0; j < high; j++) if (y + j < 0 || y + j >= height || apart(colour(x + i, y + j), ink) > 90) return false;
      return true;
    });
    /** A row that begins at `top` of the picture: its commonest colour, and how far a point is from that. */
    const row = (top, high = 20) => {
      const [from, to] = [Math.round(top * scale), Math.round((top + high) * scale)];
      const often = new Map();
      for (let y = from; y < to; y++) for (let x = 0; x < width; x++) often.set(colour(x, y).join(), (often.get(colour(x, y).join()) ?? 0) + 1);
      const ground = [...often].sort((a, b) => b[1] - a[1])[0][0];
      const far = (x, y) => apart(colour(x, y), ground.split(",").map(Number));
      return { from, to, ground, far };
    };
    return { width, scale, row, isInk };
  }, [png, clip.width]);
}
/** The run that is drawn beside the code, read off the screen: the lines of the steps' marks from left to right, the
 *  lines with a ring, which is round the newest value, and those whose ground no other line has, which is the band. */
export async function seenOfRun(page) {
  const rows = await rowsInSight(page);
  const clip = await page.locator(".listing-drawing").first().boundingBox();
  const picture = await pictured(page, clip);
  return picture.evaluate(({ width, scale, row, isInk }, rows) => {
    const read = rows.map(({ line, top }) => ({ line, ...row(top) }));
    const [dot, high, flat] = [3, 2, 4].map((n) => Math.round(n * scale));
    const marks = [], ringed = [];
    for (const { line, from, to } of read) {
      const middle = Math.round((from + to) / 2);
      for (let x = 0; x + flat < width; x++) {
        if (isInk(x, middle - high / 2, dot, high) && !marks.some((mark) => mark.line === line && x - mark.x < 5 * scale)) marks.push({ line, x });
        // A ring reaches over both edges of its row, and is level there.
        const isLevel = (edge) => [-2, -1, 0, 1].some((y) => isInk(x, Math.round(edge + y * scale), flat, 1));
        if (isLevel(from) && isLevel(to) && !ringed.includes(line)) ringed.push(line);
      }
    }
    const grounds = read.map(({ ground }) => ground);
    return {
      marks: marks.sort((a, b) => a.x - b.x).map(({ line }) => line),
      ringed,
      band: read.filter(({ ground }) => grounds.filter((other) => other === ground).length === 1).map(({ line }) => line),
    };
  }, rows.map(({ line, top }) => ({ line, top: top - clip.y })));
}
/** How strongly anything on a part of the screen stands out from that part's ground. */
async function inkIn(page, clip) {
  const picture = await pictured(page, clip);
  return picture.evaluate(({ width, row }, high) => {
    const { from, to, far } = row(0, high);
    let most = 0;
    for (let y = from; y < to; y++) for (let x = 0; x < width; x++) most = Math.max(most, far(x, y));
    return Math.round(most);
  }, clip.height);
}
/** How strongly the letters of a line stand out from its ground between two places across the page. */
export async function strongest(page, line, from, to) {
  const { top } = (await rowsInSight(page)).find((row) => row.line === line);
  return inkIn(page, { x: from, y: top, width: to - from, height: 20 });
}
/** What stands on the height of the scrollbar under the code, left of the code and right of it. */
export async function besideBar(page) {
  const bar = await page.locator(".listing-scrollbar[data-across]").boundingBox();
  const sheet = await page.locator(".listing-body").boundingBox();
  const { from, to } = await codeColumn(page);
  const part = (x, end) => inkIn(page, { x, y: bar.y + 1, width: end - x, height: bar.height - 2 });
  return { left: await part(sheet.x, from), right: await part(to + 1, sheet.x + sheet.width - 12) };
}
/** Where the code's column begins and ends across the page. */
export async function codeColumn(page) {
  return page.evaluate(() => {
    const sheet = document.querySelector(".listing-body");
    const { left, right } = sheet.getBoundingClientRect();
    const drawing = document.querySelector(".listing-drawing").getBoundingClientRect();
    return { from: left + parseFloat(getComputedStyle(sheet).paddingLeft), to: drawing.width ? drawing.left : right };
  });
}
/** The newest value of each line that has one in sight, where there is no room for the drawing. */
export async function latestValues(page) {
  const rows = await rowsInSight(page);
  const values = await page.locator(".listing-values > span").evaluateAll((all) => all.map((value) => [value.getBoundingClientRect().top, value.textContent]));
  return rows.flatMap(({ line, top }) => values.filter(([at]) => Math.abs(at - top) < 2).map(([, text]) => [line, text]));
}
/** How far the number of the marked line stands clear of its hole and of the band's wedge, in pixels. */
export async function roomBesideNumber(page) {
  return page.evaluate(() => {
    const band = document.querySelector(".listing-band");
    const { left, top } = band.getBoundingClientRect();
    const number = [...document.querySelectorAll(".monaco-editor .line-numbers, [data-gutter-line]")].find((n) => Math.abs(n.getBoundingClientRect().top - top) < 2);
    const text = document.createRange();
    text.selectNodeContents(number);
    const wedge = getComputedStyle(band, "::before");
    // A hole ends 15 px from the sheet's edge.
    const ends = wedge.display === "none" ? 15 : parseFloat(wedge.left) + parseFloat(wedge.borderLeftWidth);
    return Math.round(text.getBoundingClientRect().left - left - ends);
  });
}
/** Pulls the sheet's own scrollbar, "down" or "across", by a part of its length from 0 to 1. False where there is none. */
export async function pullBar(page, way, by) {
  const bar = page.locator(`.listing-scrollbar${way === "across" ? "[data-across]" : ":not([data-across])"}`);
  if (!(await bar.isVisible())) return false;
  const [all, thumb] = [await bar.boundingBox(), await bar.locator("span").boundingBox()];
  const [x, y] = [thumb.x + thumb.width / 2, thumb.y + thumb.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(way === "across" ? x + by * all.width : x, way === "across" ? y : y + by * all.height, { steps: 6 });
  await page.mouse.up();
  return true;
}
/** The scrollbars that lie over a line of code or cut its ground, whoever's they are. */
export async function barsOverCode(page) {
  const { to } = await codeColumn(page);
  const foot = (await rowsInSight(page)).at(-1).top + 20;
  return page.locator(".listing-body :is(.listing-scrollbar, .scrollbar)").evaluateAll((bars, [to, foot]) => bars.flatMap((bar) => {
    const { left, top, width, height } = bar.getBoundingClientRect();
    const isSeen = bar.checkVisibility({ opacityProperty: true }) && width > 0 && height > 0;
    return isSeen && left < to && top < foot - 1 && width * height > 0 ? [bar.className] : [];
  }), [to, foot]);
}
/** The open files' tabs that are in sight from end to end, by name. */
export async function tabsInSight(page) {
  return page.locator(".listing-file").evaluateAll((tabs) => tabs.filter((tab) => {
    const { left, right, top, bottom } = tab.getBoundingClientRect();
    // A fingertip's reach for one tab's cross goes a little over the next tab.
    return [left + 8, right - 8].every((x) => tab.contains(document.elementFromPoint(x, (top + bottom) / 2)));
  }).map((tab) => tab.textContent.trim()));
}
/** Turns the wheel over the drawing beside the code. */
export async function wheelOverRun(page, by) {
  await page.locator(".listing-glass").hover();
  await page.mouse.wheel(0, by);
}
/** Whether the sheet has a timeline or a drawing beside its code. */
export async function isRunDrawn(page) {
  return (await page.getByRole("slider", named("replay step slider")).or(page.locator(".listing-drawing canvas")).filter({ visible: true }).count()) > 0;
}
/** What the timeline of the page, or of a frame, says of the step it is at, whatever part a phone shows. */
export async function atStep(page) {
  return page.getByRole("slider", { ...named("replay step slider"), includeHidden: true }).getAttribute("aria-valuetext", { timeout: 1500 });
}
/** Presses the timeline or the drawing of a frame, some part of the way across it. */
export async function pressRun(box, on, part) {
  const { x, y, width, height } = await box.locator(on === "timeline" ? ".listing-timeline" : ".listing-drawing").first().boundingBox();
  await box.page().mouse.click(x + part * width, y + height / 2);
}
/** Presses the hole of a line that is in sight, in a frame's plain copy of its program, and says which one. */
export async function pressHole(box) {
  const [line, x, y] = await box.evaluate((frame) => {
    const sheet = frame.querySelector(".listing-body").getBoundingClientRect();
    const hole = [...frame.querySelectorAll("[data-gutter-line]")].find((number) => number.getBoundingClientRect().top > sheet.top + 20);
    const { left, top } = hole.getBoundingClientRect();
    return [Number(hole.dataset.gutterLine), left + 10, top + 10];
  });
  await box.page().mouse.click(x, y);
  return line;
}
/** The lines with a breakpoint in a frame, in its plain copy or in its editor. */
export async function frameBreakpoints(box) {
  return box.evaluate((frame) => {
    const words = [...frame.querySelectorAll("button")].map((button) => button.getAttribute("aria-label")).find((label) => /^breakpoints/.test(label ?? ""));
    if (words) return [...words.split(":")[0].matchAll(/\d+/g)].map(Number);
    const numbers = [...frame.querySelectorAll(".line-numbers")];
    return [...frame.querySelectorAll(".breakpoint-glyph")].map((dot) => Number(numbers.find((n) => Math.abs(n.getBoundingClientRect().top - dot.getBoundingClientRect().top) < 9)?.textContent));
  });
}
/** Opens the page again and presses on a line of the program's plain copy, at its hole or its end. The mouse
 *  button stays down, and the editor comes 1.2 s later. */
export async function pressCopy(page, source, line, on) {
  let comes;
  const isPressed = new Promise((done) => (comes = done));
  await page.route(/\/monaco\.[^/]*\.js/, async (route) => {
    await isPressed;
    await route.continue();
  });
  await page.reload({ waitUntil: "commit" });
  const number = page.locator(`[data-gutter-line="${line}"]`);
  await awake(page.locator(".listing-gutter"));
  // A shared program takes the place of the one the page comes with.
  await page.waitForFunction(([line, text]) => document.querySelector(`[data-line="${line}"]`)?.textContent === text, [line, source.split("\n")[line - 1]]);
  const { x, y } = await number.boundingBox();
  await page.mouse.move(on === "hole" ? x + 10 : (await codeColumn(page)).to - 4, y + 10);
  await page.mouse.down();
  setTimeout(comes, 1200);
}
/** What the timeline says of a run the page came with, before it is used. */
export async function drawnAtRest(box) {
  return box.locator(".run-timeline .tag").textContent({ timeout: 1500 });
}

// Machine code

/** The address and machine code on each row of the open file, "" for none, or null where they are not shown. */
export async function machineCode(page) {
  const column = page.locator(".listing-codes").first();
  if (!(await column.isVisible())) return null;
  return column.evaluate((column) => {
    const all = column.querySelector("pre");
    const rows = all.textContent.split("\n");
    // The marked line's is drawn apart from the others, on its row.
    const lit = column.querySelector(".listing-lit");
    if (lit) rows[Math.round((lit.getBoundingClientRect().top - all.getBoundingClientRect().top) / 20)] = lit.textContent;
    return rows;
  });
}
export async function showMachineCode(page) {
  await page.getByRole("switch", named("machine code")).first().click();
}

/** Drops a file on the editor. */
export async function drop(page, name, text) {
  const data = await page.evaluateHandle(([n, t]) => {
    const d = new DataTransfer();
    d.items.add(new File([t], n, { type: "text/plain" }));
    return d;
  }, [name, text]);
  const target = page.locator(".monaco-editor .view-lines, textarea[aria-label='assembly source' i]").first();
  for (const type of ["dragenter", "dragover", "drop"]) await target.dispatchEvent(type, { dataTransfer: data });
}

/** Picks a file for the program to open, from the console. */
export async function uploadFile(page, file) {
  const chooser = page.waitForEvent("filechooser");
  await view(page, "console");
  await button(page, "upload file").click();
  await (await chooser).setFiles(file);
}

// More of the machine

const registers = (page) => page.getByRole("group", named("register values"));
const registerViews = (page) => page.getByRole("group", named("register view"));
/** An x register's value exactly as it is written. */
export async function registerText(page, name) {
  if (!(await registerRow(page, name.toUpperCase()).count())) await integerRegisters(page);
  return (await registerRow(page, name.toUpperCase()).locator("[title]").last().innerText()).trim();
}
/** Whether a register carries the mark of the last step's write. */
export async function registerMarked(page, name) {
  return registerRow(page, name.toUpperCase()).evaluate((row) => {
    const probe = document.createElement("i");
    probe.style.color = "var(--changed)";
    row.append(probe);
    const changed = getComputedStyle(probe).color;
    probe.remove();
    return [...row.querySelectorAll("*")].some((el) => getComputedStyle(el).color === changed && el.textContent.trim());
  });
}
/** Which registers are listed: x, d or v. */
export async function registerView(page) {
  if (!(await registerViews(page).isVisible())) return "x";
  return (await registerViews(page).getByRole("button", { pressed: true }).innerText()).trim()[0];
}
/** Whether the list turns to the registers the program writes. */
export async function follow(page, on) {
  await page.getByRole("checkbox", named("follow changes")).first().setChecked(on);
}
/** b, h, s or d lanes, or float or double. */
export async function laneWidth(page, width) {
  if ((await registerView(page)) !== "v") await registerViews(page).getByRole("button", { name: /^v0/ }).click();
  await page.getByRole("group", named("lane arrangement")).getByRole("button", { name: new RegExp(`^${width}\\b`) }).first().click();
}
/** The address of the row marked as next in the machine code list. */
export async function markedCode(page) {
  return (await (await view(page, "disassembly")).locator("tr[aria-current=true] td").first().innerText()).trim();
}
export async function memoryPlaces(page) {
  await (await view(page, "memory")).getByRole("combobox", named("jump to section")).click();
  const names = await page.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  return names;
}
export async function memoryJump(page, place) {
  await page.getByRole("combobox", named("jump to section")).click();
  await page.getByRole("option", named(place)).click();
}
export async function memoryAddress(page, address) {
  const box = page.getByRole("textbox", named("memory base address"));
  await box.fill(address);
  await box.press("Enter");
}
/** 32 or 64 bits a row in the stack's bytes. */
export async function slotSize(page, bits) {
  await page.getByRole("group", named("slot size")).getByRole("button", named(`${bits}-bit`)).click();
}
/** "frames" or "bytes": what the stack's part opens on. */
export async function stackShown(page) {
  const tab = debugTab(page, "stack");
  if ((await tab.count()) > 0) await tab.click();
  return low(await page.getByRole("group", named("frames or bytes")).getByRole("button", { pressed: true }).innerText());
}
/** Presses the name of the stack slot a register points to. */
export async function openPointer(page, name) {
  await page.getByRole("button", { name: new RegExp(`^${name} points to`) }).click();
}
export async function watch(page, expression) {
  const box = await view(page, "watches");
  await box.getByRole("textbox", named("watch expression")).fill(expression);
  await box.getByRole("button", named("add")).click();
}
export async function watches(page) {
  const box = await view(page, "watches");
  await box.getByRole("textbox", named("watch expression")).waitFor();
  return box.getByRole("button", { name: /^remove watch/ }).evaluateAll((all) => all.map((b) => b.getAttribute("aria-label").replace("remove watch ", "")));
}
export async function watchValue(page, expression) {
  return (await view(page, "watches")).locator("li", { hasText: expression }).first().innerText();
}
export async function unwatch(page, expression) {
  await (await view(page, "watches")).getByRole("button", named(`remove watch ${expression}`)).click();
}
export async function watchMemory(page, name, address, bytes) {
  const box = await view(page, "memory watches");
  await box.getByRole("textbox", named("watch label")).fill(name);
  await box.getByRole("textbox", named("watch address")).fill(address);
  await box.getByRole("spinbutton", named("watch byte length")).fill(String(bytes));
  await box.getByRole("button", named("add")).click();
}
/** One field of the converter: hex, octal, binary, unsigned or signed. */
const converterField = async (page, field) => (await view(page, "converter")).getByRole("textbox", { name: new RegExp(`^${field}`) }).first();
export async function convert(page, field, value) {
  await (await converterField(page, field)).fill(value);
}
export async function converted(page, field) {
  return (await converterField(page, field)).inputValue();
}
export async function flipBit(page, bit) {
  await (await view(page, "converter")).getByRole("button", named(`bit ${bit}`)).click();
}

// Moments and bookmarks

export async function saveState(page, name) {
  const box = await view(page, "saves");
  await box.getByRole("textbox", named("save state name")).fill(name);
  await box.getByRole("button", named("save")).click();
}
const savedRow = async (page, name) => (await view(page, "saves")).locator("li", { hasText: name }).first();
export async function openState(page, name) {
  await (await savedRow(page, name)).getByRole("button", { name: /load|restore|open/ }).click();
}
export async function dropState(page, name) {
  await (await savedRow(page, name)).getByRole("button", { name: /delete|remove|x/ }).last().click();
}
export async function bookmark(page, name) {
  const box = await view(page, "saves");
  await box.getByRole("textbox", named("bookmark name")).fill(name);
  await box.getByRole("button", named("bookmark")).click();
}
/** The bookmarks as text, to keep or to send. */
export async function exportBookmarks(page) {
  await (await view(page, "saves")).getByRole("button", named("export json")).click();
  await page.waitForFunction(() => window.__copied);
  return page.evaluate(() => window.__copied);
}
export async function importBookmarks(page, text) {
  const chooser = page.waitForEvent("filechooser");
  await (await view(page, "saves")).getByRole("button", named("import json")).click();
  await (await chooser).setFiles({ name: "bookmarks.json", mimeType: "application/json", buffer: Buffer.from(text) });
}
async function downloaded(page, press) {
  const download = page.waitForEvent("download");
  await press();
  const file = await download;
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return { name: file.suggestedFilename(), text: Buffer.concat(chunks).toString("utf8") };
}

// The terminal

/** Types a command at the shell's prompt. */
export async function shell(page, command) {
  await view(page, "terminal");
  await page.waitForFunction(() => /\$\s*$/.test(document.querySelector(".xterm-rows")?.innerText.trimEnd() ?? ""));
  await page.locator(".xterm").click();
  await page.keyboard.type(command, { delay: 8 });
  await page.keyboard.press("Enter");
}
/** What the terminal has on screen. */
export async function shellText(page) {
  return page.evaluate(() => (document.querySelector(".xterm-rows")?.innerText ?? "").replace(/\u00a0/g, " "));
}

/** "open" when the console is on screen, "marked" when its name carries a mark, else "none". */
export async function consoleNews(page) {
  const tab = debugTab(page, "console");
  if ((await tab.getAttribute("aria-selected")) === "true") return "open";
  return low(await tab.innerText()) !== "console" ? "marked" : "none";
}
export async function clearConsole(page) {
  await view(page, "console");
  await button(page, "clear").click();
}
/** What the page says the last library call did. */
export async function callNote(page) {
  return (await view(page, "console")).getByLabel(/^what .* did$/).first().innerText();
}
/** The same, under the output of a frame. */
export async function frameCallNote(box) {
  return box.getByLabel(/^what .* did$/).first().innerText();
}
export async function terminalSize(page) {
  const box = await page.locator(".xterm").boundingBox();
  return { width: box.width, height: box.height };
}
/** Turns the terminal's full screen on, or off again. */
export async function fullTerminal(page) {
  await page.getByRole("button", { name: /full screen/ }).first().click();
}

// More tools

/** The names in the open command list, best match first, or none when it is closed. */
export async function commands(page) {
  const list = page.getByRole("dialog", named("command palette")).getByRole("option");
  return (await list.allInnerTexts()).map((t) => t.split("\n")[0].trim());
}
export async function tutorials(page) {
  const list = page.getByRole("dialog", named("tutorials")).getByRole("combobox");
  await list.click();
  const names = await page.getByRole("option").allInnerTexts();
  await list.click();
  return names;
}
/** The heading of the tutorial step on screen. */
export async function tutorialStep(page) {
  return (await page.getByRole("dialog", named("tutorials")).getByRole("heading").last().innerText()).trim();
}
/** Adds one of the program's own checks. */
export async function addCheck(page, { name, args = "", stdin = "", stdout = "", exit = "" }) {
  const box = await view(page, "checks");
  await box.getByRole("button", named("add check")).click();
  const field = (label) => box.getByLabel(label).last();
  await field(/^name$/).fill(name);
  await field(/^args/).fill(args);
  await field(/^stdin$/).fill(stdin);
  await field(/^expected output$/).fill(stdout);
  await field(/^exit code/).fill(exit);
}
export async function runChecks(page) {
  await (await view(page, "checks")).getByRole("button", named("run checks")).click();
}
export async function sourceLink(page) {
  if (await isPhone(page)) await openMenu(page);
  return page.getByRole("link", { name: /source on github|github/i }).last().getAttribute("href");
}

// Sizes and looks

/** The page's paper and ink, as one string to compare. */
export async function look(page) {
  return page.evaluate(() => { const c = getComputedStyle(document.body); return `${c.backgroundColor} ${c.color}`; });
}
export async function editorSize(page) {
  const box = await page.locator(".monaco-editor").first().boundingBox();
  return { width: box.width, height: box.height };
}
const columns = (page) => page.getByRole("separator", { name: /editor and debug column/ });
/** Drags the edge between the code and the machine sideways. */
export async function dragSplit(page, by) {
  const box = await columns(page).boundingBox();
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + by / 2, y, { steps: 5 });
  await page.mouse.move(x + by, y, { steps: 5 });
  await page.mouse.up();
}
export async function keySplit(page, key) {
  await columns(page).focus();
  for (let n = 0; n < 3; n++) await page.keyboard.press(key);
}
export async function resetSplit(page) {
  await columns(page).dblclick();
}
export async function wheelZoom(page, part, turn) {
  await registers(page).hover();
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, turn * 120);
  await page.keyboard.up("Control");
}
/** What a phone's status line says the last step wrote. */
export async function lastWrite(page) {
  return (await page.getByRole("button", { name: /^last step wrote/ }).innerText()).replace(/\s+/g, " ");
}
export async function openLastWrite(page) {
  await page.getByRole("button", { name: /^last step wrote/ }).click();
}

// Frames: the small editors in lessons, exercises, the home page and on other sites (?embed=1)

/** The nth frame on a page, from 0, once it answers to a press. */
export async function frame(page, n = 0) {
  const box = frameBox(page, n);
  await awake(box.getByRole("button", { name: /^(run|pause)$/ }).first());
  await box.scrollIntoViewIfNeeded();
  return box;
}
/** How much of the home page's run is uncovered, in percent. */
export const uncovered = (page) =>
  page.locator(".listing-strip").first().evaluate((strip) => {
    const all = strip.parentElement.getBoundingClientRect();
    return Math.round((100 * (strip.getBoundingClientRect().right - all.left)) / all.width);
  });
/** From the first picture of the pages that are opened next: the least of the run that was uncovered in any. */
export async function watchUncovered(page) {
  await page.addInitScript(() => {
    window.__uncovered = [];
    const look = () => {
      const strip = document.querySelector(".listing-strip");
      const all = strip?.parentElement.getBoundingClientRect();
      if (all) window.__uncovered.push(Math.round((100 * (strip.getBoundingClientRect().right - all.left)) / all.width));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  return () => page.evaluate(() => (window.__uncovered.length > 20 ? Math.min(...window.__uncovered.splice(0)) : null));
}
/** The program of a frame on paper, scrolled as far to the side as it goes, and the lines whose instruction
 *  ends past its edge or under the value at the row's end. With `asItStands`, before it is scrolled: the lines
 *  there whose instruction has the room to be read whole. */
export const cutInstructions = (box, asItStands = false) =>
  box.locator(".listing-code").evaluate((code, asItStands) => {
    if (!asItStands) code.scrollLeft = code.scrollWidth;
    const edge = code.getBoundingClientRect().right;
    const values = [...code.closest(".listing").querySelectorAll(".listing-values > span")].map((value) => value.getBoundingClientRect()).filter(({ width }) => width);
    return [...code.querySelectorAll("[data-line]")].flatMap((line) => {
      const instruction = [...line.children].filter((word) => word.textContent.trim() && !/^\/[/*]/.test(word.textContent)).at(-1)?.getBoundingClientRect();
      if (!instruction || (asItStands && instruction.right > edge + 1)) return [];
      const value = values.find(({ top }) => Math.abs(top - instruction.top) < 10);
      return instruction.right > (value?.left ?? edge) + 1 ? [line.textContent.trim()] : [];
    });
  }, asItStands);
/** What is whole in the window once the frame's step button is at its top: lines of the program, rows of the
 *  registers, and the input with its send button; and how much of the frame is below it. */
export const besideStep = (box) =>
  box.evaluate((frame) => {
    const named = (name) => frame.querySelector(`button[aria-label="${name}" i]`);
    window.scrollBy({ top: named("step").getBoundingClientRect().top, behavior: "instant" });
    const isWhole = (e) => {
      if (!e) return false;
      const { left, right, top, bottom, width } = e.getBoundingClientRect();
      if (!width || top < -1 || bottom > innerHeight + 1) return false;
      for (let on = e.parentElement; on && on !== frame; on = on.parentElement) {
        if (getComputedStyle(on).overflowY === "visible") continue;
        const edge = on.getBoundingClientRect();
        if (top < edge.top - 1 || bottom > edge.bottom + 1) return false;
      }
      const there = document.elementFromPoint((left + Math.min(right, innerWidth)) / 2, (top + bottom) / 2);
      return there !== null && (e.contains(there) || there.contains(e));
    };
    const registers = frame.querySelector("[role=group][aria-label='register values' i]");
    return {
      lines: [...frame.querySelectorAll(".listing-gutter > span")].filter(isWhole).length,
      registers: [...(registers?.querySelectorAll("[title]") ?? [])].filter(isWhole).length,
      input: isWhole(named("send")?.closest("form").querySelector("input")) && isWhole(named("send")),
      below: Math.max(0, Math.round(frame.getBoundingClientRect().bottom - innerHeight)),
    };
  });
/** How much of a frame's output is in sight, in lines, and how much of the card of the newest call is not, in pixels. */
export const outputBesideCard = (box) =>
  box.evaluate((frame) => {
    const output = frame.querySelector(".embed-console .inner-scroll");
    const card = frame.querySelector(".embed-call");
    if (!card) return null;
    const line = parseFloat(getComputedStyle(output).lineHeight);
    const [a, b] = [output, card].map((e) => e.getBoundingClientRect());
    const isOver = a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
    return { lines: Math.floor((output.clientHeight + 1) / line), isAtEnd: output.scrollTop > output.scrollHeight - output.clientHeight - 2, cut: card.scrollHeight - card.clientHeight, isOver };
  });
/** Waits until a control answers: the page draws it before its script has started. */
async function awake(control) {
  for (const end = Date.now() + 10000; Date.now() < end; await new Promise((done) => setTimeout(done, 50)))
    if (await control.evaluate((el) => Object.keys(el).some((key) => key.startsWith("__react")), null, { timeout: 2000 }).catch(() => false)) return;
  throw new Error("the page never started answering");
}
/** The same, without waiting for it to answer. */
export function frameBox(page, n = 0) {
  return page.locator(".embed-frame, [data-embed]:not(.embed-frame [data-embed])").nth(n);
}
/** run, step, back, step over, step out, run to cursor, reset, check. */
export async function framePress(box, name) {
  const control = box.getByRole("button", named(name)).first();
  if (!(await control.isVisible()) && /over|out|cursor/.test(name)) await box.getByRole("button", named("more ways to step")).click();
  await control.click();
}
/** Brings a frame's code on screen, where a phone shows one part at a time. */
async function frameCode(box) {
  const tab = box.getByRole("group", named("view")).getByRole("button", named("code"));
  if (await tab.isVisible()) await tab.click();
}
/** A frame's whole program, read from its top and from its end. */
export async function frameSource(box) {
  await frameCode(box);
  const area = box.locator("textarea[aria-label='assembly source' i]");
  if (await area.isVisible()) return area.inputValue();
  const lines = () => box.evaluate((el) => [...el.querySelectorAll(".view-line, pre")].map((l) => l.textContent.replace(/\u00a0/g, " ")).join("\n"));
  const editor = box.locator(".monaco-editor").first();
  if (!(await editor.isVisible())) return lines();
  await editor.click({ position: { x: 160, y: 40 } });
  // The press waits for the editor to hold still, and a program opens at the line that runs first.
  let top = "";
  await fromTop(box, async () => void (top = await lines()));
  await goTo(box.page(), true);
  await box.page().waitForTimeout(150);
  return `${top}\n${await lines()}`;
}
/** What the frame's program printed. */
export async function frameOutput(box) {
  const tab = box.getByRole("group", named("view")).getByRole("button", named("console"));
  if (await tab.isVisible()) await tab.click();
  return box.locator(".inner-scroll.font-mono.whitespace-pre-wrap").first().evaluate((el) => (el.firstElementChild?.tagName === "SPAN" ? el.firstElementChild.textContent : ""));
}
/** Everything a frame's console says, the site's own words included. */
export async function frameConsole(box) {
  await frameOutput(box);
  return box.locator(".inner-scroll.font-mono.whitespace-pre-wrap").first().innerText();
}
/** Runs an instruction's example, or one of a pitfall's two programs ("broken" or "fixed"), on the
 *  page it is written on, and returns its frame. */
export async function runExample(page, name) {
  await button(page, `run this example: ${name}`).click();
  return frame(page);
}
export async function runPitfall(page, title, which) {
  await button(page, `run the ${which} program: ${title}`).click();
  return frame(page);
}
/** An x register in a frame. */
export async function frameRegister(box, name) {
  const tab = box.getByRole("group", named("view")).getByRole("button", named("registers"));
  if (await tab.isVisible()) await tab.click();
  const row = box.getByRole("group", named("register values")).locator("div", { has: box.page().locator(`xpath=./span[1][normalize-space()="${name.toUpperCase()}"]`) }).last();
  return BigInt((await row.locator("[title]").last().getAttribute("title", { timeout: 1500 })).replace(/[, ]/g, ""));
}
/** How many programs a page has that can be run where they are. */
export const frameCount = (page) => page.locator(".embed-frame, [data-embed]:not(.embed-frame [data-embed])").count();
/** "registers" or "stack" in the frame's pane; every frame on the page follows. */
export async function frameSide(box, name) {
  const views = box.getByRole("group", named("view")).getByRole("button", named(name));
  if (await views.isVisible()) return views.click();
  await box.getByRole("group", named("registers or stack")).getByRole("button", named(name)).click();
}
export async function frameSideShown(box) {
  return low(await box.getByRole("group", named("registers or stack")).getByRole("button", { pressed: true }).innerText());
}
export async function frameAnswer(box, text) {
  const field = box.getByRole("textbox", named("Standard input"));
  await field.fill(text);
  await field.press("Enter");
}
/** Types at the end of a line of the frame's code. */
export async function frameType(box, line, text) {
  const page = box.page();
  await frameCode(box);
  const touchText = box.locator("textarea[aria-label='assembly source' i]");
  if (await touchText.isVisible()) {
    await touchText.evaluate((el, n) => { const at = el.value.split("\n").slice(0, n).join("\n").length; el.focus(); el.setSelectionRange(at, at); }, line);
  } else {
    await box.locator(".monaco-editor").first().click({ position: { x: 160, y: 40 } });
    await goTo(page);
    for (let n = 1; n < line; n++) await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
  }
  await insert(page, text);
}

// Practice

/** What the page says about the last check of an exercise. */
export async function verdict(page) {
  return (await page.locator("main [role=status]").allInnerTexts()).join(" ").replace(/\s+/g, " ");
}
/** Waits until a frame has its editor, which comes a while after the frame answers to a press. */
export const frameEditor = (box) => box.locator(".monaco-editor .view-line, textarea[aria-label='assembly source' i]").first().waitFor({ state: "attached", timeout: 20000 });
/** Whether a frame's check button says that a check is under way. */
export async function frameChecking(box) {
  return (await box.getByRole("button", named("check")).getAttribute("aria-busy")) === "true";
}
/** Scrolls a page to its top: with the key, or on a phone by a script, since Safari's engine takes no finger here. */
export async function toTop(page) {
  if (await page.evaluate(() => matchMedia("(pointer: coarse)").matches)) await page.evaluate(() => scrollTo(0, 0));
  else await page.keyboard.press("Home");
}
/** Whether the list of exercises marks one as solved. */
export async function solved(page, slug) {
  return /solved/i.test(await page.locator(`a[href="/practice/${slug}"]`).first().evaluate((a) => (a.closest("li") ?? a).textContent + (a.getAttribute("aria-label") ?? "")));
}

// The rest of the site

/** The menu that leads to the other pages, opened if it has to be. */
export async function siteMenu(page) {
  const bar = page.getByRole("navigation", named("primary"));
  if (await bar.getByRole("link", named("Learn")).isVisible()) return bar;
  const open = page.getByRole("button", { name: /navigation|menu/i }).first();
  await awake(open);
  await open.click();
  return page.getByRole("dialog").last();
}
/** Saves every page for reading without a connection, and waits until they are saved. */
export async function saveEveryPage(page) {
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.getByRole("button", { name: /^save every page/i }).last().click();
  await page.getByRole("button", { name: /^available offline/i }).last().waitFor({ timeout: 60000 });
}
/** The note that opens over a word in a lesson's text or code. */
export async function wordNote(page, word) {
  const spot = page.locator("main [role=note]", { hasText: new RegExp(`^${word}`) }).first();
  await spot.scrollIntoViewIfNeeded();
  await page.waitForTimeout(300);
  await spot.hover();
  return (await spot.getAttribute("aria-label")) ?? spot.locator("[role=tooltip]").first().innerText();
}
export async function exportProgress(page) {
  return downloaded(page, () => button(page, "export solved progress").click());
}
export async function importProgress(page, text) {
  const chooser = page.waitForEvent("filechooser");
  await button(page, "import solved progress").click();
  await (await chooser).setFiles({ name: "progress.json", mimeType: "application/json", buffer: Buffer.from(text) });
}
export async function findInstruction(page, words) {
  await page.getByRole("textbox", named("filter")).or(page.getByRole("searchbox", named("filter"))).first().fill(words);
}
/** The names in the instruction list, in order. */
export async function instructions(page) {
  return page.locator("main button[aria-current], main button[aria-pressed], main button[data-mnemonic], main li button").evaluateAll((all) => [...new Set(all.filter((b) => b.offsetParent).map((b) => (b.dataset.mnemonic ?? b.getAttribute("aria-label") ?? b.querySelector("span, code")?.textContent ?? b.textContent).trim()).filter((t) => /^[a-z][a-z0-9.]*$/.test(t)))]);
}
export async function instructionText(page) {
  return page.getByRole("region", named("instruction detail")).innerText();
}
export async function referencePart(page, name) {
  await page.getByRole("tab", named(name)).click();
}
