// The machine's column beside the code: the registers a program uses, the next line's bits, and the steps and the calls of its run.
import { ADD2, lineOf } from "../programs.mjs";
import { has, holds, is, named, until } from "../say.mjs";

/** Counts in w19, three steps a turn: 60,004 steps, of which the page keeps 2,500 at a time. */
const LONG = `        .text
        .balign 4
        .global main
main:   mov     w19, 0
        ldr     w20, =20000
top:    add     w19, w19, 1
        cmp     w19, w20
        b.lt    top
        mov     w0, 0
        ret
`;

const pressed = (page, group, name) => page.getByRole("group", named(group)).getByRole("button", named(name));
const steps = (page) => page.getByRole("list", named("steps"));
/** The rows of the steps that are on the page, and the one that the program stands at. */
const listed = (page) =>
  steps(page).evaluate((list) => {
    const box = list.parentElement.getBoundingClientRect();
    const row = list.querySelector("[aria-current=step]")?.closest("li");
    const at = row?.getBoundingClientRect();
    return {
      drawn: list.children.length,
      of: Number(list.children[0].getAttribute("aria-setsize")),
      current: row ? Number(row.getAttribute("aria-posinset")) : null,
      isInSight: Boolean(at) && at.top >= box.top - 1 && at.bottom <= box.bottom + 1,
    };
  });
/** How much ink the run's drawing has. */
const ink = (page) =>
  page.locator(".listing-drawing canvas").first().evaluate((canvas) => {
    const sheet = Object.assign(document.createElement("canvas"), { width: canvas.width, height: canvas.height });
    const copy = sheet.getContext("2d");
    copy.drawImage(canvas, 0, 0);
    let sum = 0;
    const { data } = copy.getImageData(0, 0, canvas.width, canvas.height);
    for (let i = 3; i < data.length; i += 4) sum += data[i];
    return sum;
  });

export default (check) => {
  check("the registers that a program uses are listed by its own names, and all 31 with a press, which is kept", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    // Just after the call, which left its result in w0.
    await where.press(page, "assemble");
    for (let n = 1; n <= 12; n++) await where.press(page, "step");
    await is(() => where.markedLine(page), lineOf(ADD2, "cmp     sum_r, 7"), "the line that runs next");
    const values = await where.view(page, "registers in use");
    // The words "was" and "now" are for a reader alone, and WebKit gives them without the spaces round them.
    await has(() => values.innerText(), /sum_r\s*w19\s*was\s*0\s*, now\s*7/, "the program's name for w19, its old value and its new one");
    await until(() => values.locator("[data-reg]").count(), (rows) => rows > 3 && rows < 12, "the rows", "the ones in use alone");
    await pressed(page, "which registers", "All 31").click();
    await until(() => values.locator("[data-reg]").count(), (rows) => rows >= 31, "the rows after the press", "every register");
    await page.reload();
    await where.ready(page);
    await where.view(page, "registers in use");
    await is(() => pressed(page, "which registers", "All 31").getAttribute("aria-pressed"), "true", "what it opens on");
  });

  check("a value that the last step wrote is in the marker's ink, in both lists and among the vectors", { open: { source: ADD2 } }, async ({ page, where }) => {
    /** The marked rows, and how many of them have a second colour. */
    const inks = () =>
      page.getByRole("group", named("register values")).evaluate((list) => {
        const rows = [...list.querySelectorAll(".reg-now")];
        const isMixed = (row) => [...row.querySelectorAll(":not(.sr-only)")].some((part) => getComputedStyle(part).color !== getComputedStyle(row).color);
        return `${rows.length ? "some" : "none"} marked, ${rows.filter(isMixed).length} in two colours`;
      });
    const good = "some marked, 0 in two colours";
    await where.history(page, 8);
    await is(inks, good, "the rows of the registers in use");
    await pressed(page, "which registers", "All 31").click();
    await is(inks, good, "the rows of all 31");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the whole run");
    await pressed(page, "register view", "v0–v31").click();
    await is(inks, good, "the rows of the vectors, which printf wrote");
  });

  check("pointing at a register leaves only its marks in the drawing, and the arrow keys go from one to the next", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "add2(5) = 7", "the output");
    await until(async () => [await ink(page), (await page.waitForTimeout(300), await ink(page))], ([one, other]) => one > 0 && one === other, "the drawing", "one that is finished");
    const whole = await ink(page);
    const values = await where.view(page, "registers in use");
    await values.locator('[data-reg="19"]').hover();
    await until(() => ink(page), (now) => now < whole * 0.8, "the drawing's ink", `less than four fifths of ${whole}`);
    await page.mouse.move(3, 3);
    await is(() => ink(page), whole, "the ink once the mouse has left");
    await values.focus();
    await page.keyboard.press("ArrowDown");
    const at = () => page.evaluate(() => document.activeElement.closest("[data-reg]")?.textContent ?? "");
    await has(at, "sum_r", "the first row");
    await until(() => ink(page), (now) => now < whole * 0.8, "the ink from the keys", `less than four fifths of ${whole}`);
    await page.keyboard.press("ArrowDown");
    await until(at, (words) => words !== "" && !words.includes("sum_r"), "the next row", "another register");
  });

  check("the machine code of the next line names every part of it when it is pressed", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 7; n++) await where.press(page, "step");
    const next = await where.view(page, "next instruction");
    await where.view(page, "registers in use");
    const code = next.getByRole("button", named("0xb94013a9"));
    await code.click();
    const parts = next.getByRole("list", named("what each part says"));
    await has(() => parts.innerText(), "imm12, bits 21 to 10: 4", "the offset, which the word counts in fours");
    await has(() => parts.innerText(), "size, bits 31 to 30: 10", "a part that has no room for its name under its bits");
    await code.click();
    await is(() => parts.count(), 0, "the list after another press");
  });

  check("every step of the run is a sentence in a list, and a press on one goes there", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.view(page, "steps");
    await until(() => listed(page), (now) => now.of === 24 && now.current === null, "the steps before the first", "24 of them, and none the current one");
    await steps(page).getByRole("button", { name: /^16\s*a_s = 5$/ }).click();
    await is(() => where.steps(page), 7, "the steps done");
    await is(() => where.markedLine(page), lineOf(ADD2, "ldr     w9"), "the line that runs next");
    await is(async () => (await listed(page)).current, 7, "the current step");
    await where.press(page, "step");
    await is(async () => (await listed(page)).current, 8, "the current step after one more");
  });

  check("a long run's list has only the steps in sight on the page, and the keys go through it all", { open: { source: LONG } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.atStep(page), "step 60,004 of 60,004", "the end");
    await where.view(page, "steps");
    await until(() => listed(page), (now) => now.of === 60004 && now.current === 60004 && now.isInSight && now.drawn < 80, "the list at the end", "the last step in sight, with fewer than 80 rows");
    await steps(page).locator("[aria-current=step]").focus();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await has(() => where.atStep(page), "step 60,002 of 60,004", "the step that Enter goes to");
    await page.keyboard.press("Home");
    await until(() => listed(page), (now) => now.drawn < 80, "the list at its start", "fewer than 80 rows");
    await holds(() => page.evaluate(() => document.activeElement.closest("li")?.offsetTop === 0), "the focus is on its first row");
    await page.getByRole("button", { name: /earlier steps$/ }).click();
    await until(() => listed(page), (now) => now.isInSight && now.current !== null && now.current < 57600, "the list further back", "a step before the ones it had");
  });

  check("the calls have a view of their own, and it is kept", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.history(page, 13);
    const calls = page.getByRole("list", named("calls so far"));
    const frames = page.getByRole("list", named("calls, main first"));
    await holds(() => calls.isVisible(), "the calls stand over the frames too");
    await holds(() => frames.isVisible(), "the frames");
    await where.view(page, "calls");
    await has(() => calls.innerText(), /add2\(5\)\s+returned 7/, "what the call returned");
    await is(() => frames.count(), 0, "the frames under them");
    await page.reload();
    await where.ready(page);
    await is(() => where.stackShown(page), "calls", "after a reload");
  });

  check("the stack opens as low as the registers in use leave it, and goes back there on a double click", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.history(page, 7);
    const values = await where.view(page, "registers in use");
    const room = () => values.evaluate((list) => list.scrollHeight - list.clientHeight);
    for (const tall of [1000, 931, 868]) {
      await page.setViewportSize({ width: 1440, height: tall });
      await is(room, 0, `what the registers have out of sight in a window ${tall} px high`);
    }
    // Lower than that the stack keeps its least, and the last rows are a turn of the wheel away.
    await page.setViewportSize({ width: 1440, height: 800 });
    const stack = page.getByRole("group", named("stack"));
    await is(async () => Math.round((await stack.boundingBox()).height), 176, "the stack's height in a window 800 px high");
    await until(room, (hidden) => hidden > 0, "what the registers have out of sight there", "some of them");
    await values.evaluate((list) => list.scrollTo(0, list.scrollHeight));
    await is(
      () => values.evaluate((list) => list.lastElementChild.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1),
      true,
      "whether the last row comes into sight",
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await is(room, 0, "what the registers have out of sight in a window 900 px high again");
    const grip = page.getByRole("separator", named("resize registers and stack"));
    const at = async () => Math.round((await grip.boundingBox()).y);
    const opened = await at();
    await grip.focus();
    await page.keyboard.press("ArrowUp");
    await until(at, (y) => y < opened - 10, "the split after an arrow key", "higher");
    await until(room, (hidden) => hidden > 0, "what the registers have out of sight now", "some of them");
    await grip.dblclick();
    await is(at, opened, "the split after a double click");
  });
};
