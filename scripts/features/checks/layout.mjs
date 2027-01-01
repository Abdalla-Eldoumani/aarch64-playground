// The playground's page from 861px up: the sheet with its tabs under the tear line, and the machine's column beside it.
import { ADD2, lineOf } from "../programs.mjs";
import { has, holds, is, named, until } from "../say.mjs";

/** Every size of a desk the page is drawn for, and the narrowest. */
const DESKS = [[1920, 1080], [1440, 900], [1366, 657], [1181, 800], [1024, 768], [861, 600]];
const TABS = ["console", "terminal", "memory", "watches", "memory watches", "converter", "saves", "checks", "disassembly"];
/** The splits that a sheet has in it, and the part under each. */
const SPLITS = { "resize program and tabs": (page) => page.getByRole("tabpanel").first(), "resize registers and stack": (page) => page.getByRole("group", named("stack")) };
/** Reads a number, doubles it, and asks again until the input ends. */
const ECHO = `        .data
in:     .string "%d"
out:    .string "%d\\n"
last:   .string "no more\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
next:   ldr     x0, =in
        add     x1, x29, 24
        bl      scanf
        cmp     w0, 1
        b.ne    done
        ldr     x0, =out
        ldr     w1, [x29, 24]
        add     w1, w1, w1
        bl      printf
        b       next
done:   ldr     x0, =last
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 32
        ret
`;

/** A program of `lines` and a return, with the words its printf takes. */
const program = (...lines) => [
  "        .data",
  'fmt:    .string "%d %d %d %d %d %d %d\\n"',
  "        .text",
  "        .balign 4",
  "        .global main",
  "main:   stp     x29, x30, [sp, -16]!",
  ...lines,
  "        mov     w0, 0",
  "        ldp     x29, x30, [sp], 16",
  "        ret",
  "",
].join("\n");
const FAULT = program("        mov     x1, 0", "        ldr     x2, [x1, 8]");
const SEVEN = [1, 2, 3, 4, 5, 6, 7];
const LONG = `        .data
rows:   .string "${Array.from({ length: 30 }, (_, i) => `row ${i + 1}`).join("\\n")}\\n"
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =rows
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
`;
const WIDE_CALL = program("        ldr     x0, =fmt", ...SEVEN.map((n) => `        mov     w${n}, ${n}00`), "        bl      printf");

const height = async (part) => (await part.boundingBox()).height;
const near = (read, want, what) => until(read, (got) => Math.abs(got - want) < 3, what, `about ${want}`);
const DAY = 864e5;
const kept = (name, days) => ({ id: name, name, body: `// ${name}`, savedAt: Date.now() - days * DAY });

export default (check) => {
  check("nothing of the page scrolls but its own parts, and each tab is there at every size of a desk", { open: { source: ADD2 } }, async ({ page, where }) => {
    // Just after a printf, which the console has the most to say of.
    await where.caretOn(page, lineOf(ADD2, "bl      printf"));
    await where.press(page, "run to cursor");
    await where.press(page, "step");
    await has(() => where.callNote(page), /%d/, "the call's card");
    for (const [width, tall] of DESKS) {
      await page.setViewportSize({ width, height: tall });
      await page.waitForTimeout(300);
      const size = `at ${width} by ${tall}`;
      for (const tab of TABS) {
        await where.view(page, tab);
        await is(() => page.evaluate(() => [document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight]), [0, 0], `what the page has outside the window with ${tab} ${size}`);
        await holds(() => page.getByRole("group", named("stack")).isVisible(), `the stack beside ${tab} ${size}`);
      }
      await where.view(page, "console");
      const line = page.getByRole("tabpanel").getByText(/^add2\(/).first();
      await holds(() => line.evaluate((el) => {
        const { left, top } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + 4, top + 8));
      }), `the line that printf printed, beside the call's card ${size}`);
      const fields = page.getByRole("img", { name: /^instruction encoding/ });
      await is(() => fields.evaluate((el) => el.scrollWidth - el.clientWidth), 0, `what the next instruction's fields have out of sight ${size}`);
    }
  });

  check("the run buttons stand on one line, beside the choice of where to run too, and while a program runs", { open: "/playground" }, async ({ page, where }) => {
    await where.loadExample(page, "snake");
    const line = async (what) => {
      for (const [width, tall] of DESKS) {
        await page.setViewportSize({ width, height: tall });
        await page.waitForTimeout(200);
        const box = (name) => page.getByRole("button", named(name)).first().boundingBox();
        const [first, last, next] = [await box("assemble"), await box("reset"), await box("run in the console")];
        await is(async () => [Math.round(last.y - first.y), last.x + last.width <= next.x], [0, true], `reset under assemble, and clear of "Run in", ${what} at ${width} by ${tall}`);
      }
    };
    await line("before a run");
    await where.press(page, "run");
    await holds(() => page.getByRole("button", named("pause")).isVisible(), "the button to pause");
    await line("in a run");
  });

  check("each split is dragged, moved by key and kept, and goes back with a double click", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "step");
    for (const [name, part] of Object.entries(SPLITS)) {
      const grip = page.getByRole("separator", named(name));
      const under = () => height(part(page));
      const start = await under();
      const box = await grip.boundingBox();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 40, { steps: 4 });
      await page.mouse.move(x, y - 80, { steps: 4 });
      await page.mouse.up();
      await near(under, start + 80, `${name}: dragged up`);
      await page.reload();
      await where.ready(page);
      await near(under, start + 80, `${name}: after a reload`);
      await grip.focus();
      await page.keyboard.press("ArrowDown");
      await until(under, (got) => got < start + 78, `${name}: after a key`, "less");
      await grip.dblclick();
      await near(under, start, `${name}: after a double click`);
    }
  });

  check("the code keeps its height when a line too long for the sheet comes in sight", { open: "/playground" }, async ({ page, where }) => {
    const tall = async () => (await where.editorSize(page)).height;
    // It opens further down, at its run, and its longest line is the first.
    await where.loadExample(page, "distance from zero");
    await page.waitForTimeout(900);
    const before = await tall();
    await has(() => where.source(page), /^\/\/ distance\.s/, "the first line");
    await page.waitForTimeout(300);
    await is(tall, before, "the height");
  });

  check("the terminal is higher than the other tabs, and higher still while a program has its screen", { open: "/playground" }, async ({ page, where }) => {
    const tab = () => height(page.getByRole("tabpanel").first());
    await where.loadExample(page, "snake");
    const low = await tab();
    await where.view(page, "terminal");
    await until(tab, (got) => got > low + 60, "the terminal's height", `over ${low + 60}`);
    const shell = await tab();
    await where.press(page, "run");
    await until(tab, (got) => got > shell + 100, "its height with a game", `over ${shell + 100}`);
    await where.press(page, "reset");
    await near(tab, shell, "its height after the game");
  });

  check("the memory tab names the program's data, with what it holds now", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    const data = (await where.view(page, "memory")).getByRole("region", named("your data, by name"));
    await has(() => data.innerText(), /nums\s*3 5 8 13/, "the four numbers");
    await has(() => data.innerText(), /fmt\s*"add2\(%d\) = %d\\n"/, "the text");
  });

  check("recent programs stand under today, this week and older", {
    stored: { "aarch64-playground:auto-save:recent": JSON.stringify([kept("from just now", 0), kept("from three days ago", 3), kept("from a month ago", 30)]) },
    open: "/playground",
  }, async ({ page }) => {
    await page.getByRole("combobox", named("load recent program")).click();
    await has(() => page.getByRole("listbox").innerText(), /^\s*today\s+from just now\s+this week\s+from three days ago\s+older\s+from a month ago\s/i, "the list");
  });

  for (const [what, source, key, go, box] of [
    ["what went wrong", FAULT, "Tab", (page, where) => where.press(page, "run"), (page) => page.getByRole("alert", named("what went wrong"))],
    ["what printf did", WIDE_CALL, "Shift+Tab", async (page, where) => {
      await where.caretOn(page, lineOf(WIDE_CALL, "bl      printf"));
      await where.press(page, "run to cursor");
      await where.press(page, "step");
    }, (page) => page.getByRole("group", named("what printf did"))],
  ]) check(`a keyboard reaches ${what}, and reads it to its end`, { open: { source } }, async ({ page, where }) => {
    await page.setViewportSize({ width: 861, height: 600 });
    await go(page, where);
    const part = box(page);
    await holds(() => part.evaluate((el) => el.scrollHeight - el.clientHeight > 10), "more than the box shows");
    await page.getByRole("textbox", named("standard input")).focus();
    const isHere = () => part.evaluate((el) => el === document.activeElement);
    for (let n = 0; n < 24 && !(await isHere()); n++) await page.keyboard.press(key);
    await holds(isHere, "the focus in it");
    await page.keyboard.press("End");
    await until(() => part.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), (left) => left <= 1, "what is left under its end", "0");
  });

  check("the console goes on following its output while the window changes its size", { open: { source: LONG } }, async ({ page, where }) => {
    await where.press(page, "run");
    const out = page.getByRole("tabpanel").getByText(/row 1\b/).first().locator("..");
    const atEnd = (size) => until(() => out.evaluate((el) => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop)), (left) => left <= 1, `what the output has under its end ${size}`, "0");
    await atEnd("after the run");
    for (const [width, tall] of [[1100, 800], [1440, 900], [1024, 768], [1300, 768], [1300, 1000], [1440, 600], [1440, 900]]) {
      await page.setViewportSize({ width, height: tall });
      await page.waitForTimeout(400);
      await atEnd(`at ${width} by ${tall}`);
    }
    // And a reader who has gone up is left there.
    await out.evaluate((el) => (el.scrollTop = 0));
    await page.waitForTimeout(100);
    await page.setViewportSize({ width: 1100, height: 800 });
    await page.waitForTimeout(400);
    await is(() => out.evaluate((el) => el.scrollTop), 0, "where the reader stopped");
  });

  check("a button beside the input ends it", { open: { source: ECHO } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits");
    await where.answer(page, "21");
    await has(() => where.output(page), "42\n", "the number doubled");
    await page.getByRole("button", { name: /^end input/i }).click();
    await has(() => where.output(page), "no more\n", "the end of the input");
  });
};
