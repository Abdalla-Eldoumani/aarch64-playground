// The machine's column beside the code: the registers a program uses, the next line's bits, and the steps and the calls of its run.
import { ADD2, ASK, FACT, NULL_LOAD, lineOf } from "../programs.mjs";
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

/** w19 looks like an address on the stack, and x20 and x21 are two. */
const POINTS = `define(fp, x29)
next_s = 24
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -48]!
        mov     fp, sp
        mov     w19, 0x7fffffe0
        str     w19, [fp, 16]
        str     x19, [fp, next_s]
        add     x20, fp, 16
        add     x21, fp, next_s
        ldr     w9, [x20]
        mov     w0, 0
        ldp     x29, x30, [sp], 48
        ret
`;
const VECTORS = `        .data
        .balign 16
nums:   .word   -1, 2, -2147483648, 4
dbls:   .double 3.14159265358979, -2.5e-300
        .text
        .balign 4
        .global main
main:   ldr     x0, =nums
        ldr     q0, [x0]
        ldr     x1, =dbls
        ldr     q1, [x1]
        movi    v2.16b, 0xff
        fadd    v3.2d, v1.2d, v1.2d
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
/** The names of the boxes in the stack's part that scroll inside another that does. */
const nested = (page) =>
  page.getByRole("group", named("stack")).first().evaluate((part) => {
    const scrolls = (box) => /auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight + 1;
    const boxes = [...part.querySelectorAll("*")].filter(scrolls);
    return boxes.filter((box) => boxes.some((other) => other !== box && other.contains(box))).map((box) => box.getAttribute("aria-label")).join(", ");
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
    await where.history(page, 20);
    await where.press(page, "step");
    await is(() => where.output(page), "add2(5) = 7\n", "what printf wrote");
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

  /** The tops of the next line, of the registers and of the stack. */
  const places = (page) =>
    page.evaluate(() => {
      const heading = [...document.querySelectorAll("h2")].find((title) => title.textContent === "Registers");
      const parts = [document.querySelector('[aria-label="next instruction"]'), heading, document.querySelector('[role=group][aria-label="stack"]')];
      return parts.map((part) => Math.round(part.getBoundingClientRect().top)).join(", ");
    });
  const SIZES = [[1440, 900], [1366, 657], [1024, 768]];

  check("the column stands still while a program calls printf and writes a vector", { open: { source: ADD2 } }, async ({ page, where }) => {
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await where.press(page, "assemble");
      const first = await places(page);
      for (let n = 1; n <= 24; n++) {
        await where.press(page, "step");
        await is(() => places(page), first, `where the next line, the registers and the stack are at step ${n}, ${width}x${height}`);
      }
    }
  });

  check("the column stands still as a program calls itself, with the running call's first line and the current step in sight", { open: { source: FACT } }, async ({ page, where }) => {
    const isInSight = () =>
      page.evaluate(() => {
        const head = [...document.querySelectorAll("[data-call]")].at(-1).querySelector("p").getBoundingClientRect();
        const part = document.querySelector('[role=group][aria-label="stack or steps"]').parentElement.getBoundingClientRect();
        return head.top >= part.bottom - 1 && head.bottom <= innerHeight;
      });
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      await where.press(page, "assemble");
      const first = await places(page);
      for (let n = 1; n <= 45; n++) {
        await where.press(page, "step");
        await is(() => places(page), first, `where the next line, the registers and the stack are at step ${n}, ${width}x${height}`);
        await holds(isInSight, `the running call's first line is in sight at step ${n}, ${width}x${height}`);
      }
    }
    await where.view(page, "steps");
    for (const height of [900, 657, 768]) {
      await page.setViewportSize({ width: 1024, height });
      await holds(async () => (await listed(page)).isInSight, `the current step is in sight in a window ${height} px high`);
    }
  });

  check("a register keeps its value beside the slot that it points to, and a number that looks like an address has none", { open: { source: POINTS } }, async ({ page, where }) => {
    await where.history(page, 7);
    const values = await where.view(page, "registers in use");
    const row = (register) => values.locator(`[data-reg="${register}"]`);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await has(() => row(21).innerText(), /next_s[^]*0x7f[0-9a-f]+/, `x21 at ${width} px`);
      await holds(() => row(21).getByRole("button").evaluate((slot) => slot.getBoundingClientRect().width > 30), `its slot is in sight at ${width} px`);
      await is(async () => Math.round((await row(21).boundingBox()).height), 26, `the height of its row at ${width} px`);
    }
    await holds(() => row(21).locator("span.underline").evaluate((slot) => parseFloat(getComputedStyle(slot).textUnderlineOffset) >= 4), "the line under next_s is clear of its own underscore");
    await has(() => row(19).innerText(), "2147483616", "w19");
    await is(() => row(19).getByRole("button").count(), 0, "the slots on w19");
    await pressed(page, "which registers", "All 31").click();
    await is(() => values.getByRole("button").count(), 2, "the slots among all 31");
    await is(() => row(19).getByRole("button").count(), 0, "the slots on x19 among all 31");
  });

  check("a fault is said once, whole, and its line did not just run", { open: { source: NULL_LOAD } }, async ({ page, where }) => {
    await where.press(page, "run");
    const fault = page.getByRole("alert", named("what went wrong"));
    await has(() => fault.innerText(), "tried to read from address 0x0", "what the alert says");
    const column = fault.locator("..");
    await has(() => column.innerText(), "Line 5 stopped the program", "what stands over it");
    await is(async () => (await column.innerText()).match(/tried to read/g).length, 1, "how often it is said");
    const hidden = () => fault.evaluate((box) => box.scrollHeight - box.clientHeight);
    await is(hidden, 0, "what is out of sight of it at 900 px");
    await page.setViewportSize({ width: 1366, height: 657 });
    await until(hidden, (rest) => rest > 0, "what is out of sight of it at 657 px", "some of it");
    await fault.evaluate((box) => box.scrollTo(0, box.scrollHeight));
    await holds(() => fault.evaluate((box) => box.lastElementChild.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom - 15), "its last line comes into sight, over the fade");
  });

  check("a read that waits says where its input goes, and the next line is still the call", { open: { source: ASK } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => page.getByText("scanf is waiting. Type its input below.").first().isVisible().then(String), "true", "the sentence");
    await has(() => page.getByLabel("next instruction").innerText(), "bl scanf", "the next line");
  });

  check("no lane of a vector is cut, and after a jump only what its step wrote is on the marker", { open: { source: VECTORS } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await where.history(page, 6);
    await pressed(page, "register view", "v0–v31").click();
    const values = page.getByRole("group", named("register values"));
    await is(() => values.locator(".reg-now").evaluateAll((rows) => rows.map((row) => row.dataset.reg).join(" ")), "35", "the rows on the marker");
    const cut = () =>
      values.evaluate((list) => {
        const box = list.getBoundingClientRect();
        const right = box.left + list.clientWidth;
        const lanes = (row) => [...row.querySelectorAll('[title^="lane "]')].map((lane) => lane.getBoundingClientRect());
        const rows = [...list.querySelectorAll("[data-reg]")].map(lanes);
        const out = rows.flat().filter((lane) => lane.right > right + 1 || lane.left < box.left || lane.width < 2).length;
        return `${out} cut, on at most ${Math.max(...rows.map((row) => new Set(row.map((lane) => Math.round(lane.top))).size))} lines`;
      });
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      for (const base of ["hex", "dec"]) {
        await pressed(page, "vector value format", base).click();
        for (const lanes of ["b", "h", "s", "d", "float", "double"]) {
          await page.getByRole("group", named("lane arrangement")).getByRole("button", { name: new RegExp(`^${lanes},`) }).click();
          await until(cut, (now) => /^0 cut, on at most [1-4] lines/.test(now), `the lanes of ${lanes} in ${base} at ${width} px`, "none cut");
        }
      }
    }
  });

  check("the bytes and the calls take a line each, with five calls in sight, and no box scrolls inside another", { open: { source: FACT } }, async ({ page, where }) => {
    await where.history(page, 36);
    const stack = page.getByRole("group", named("stack")).first();
    const high = (rows) => rows.evaluateAll((all) => Math.max(...all.map((row) => Math.round(row.getBoundingClientRect().height))));
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 });
      await pressed(page, "frames or bytes", "Frames").click();
      const slots = stack.locator("[data-call] li");
      await is(() => high(slots), 27, `the highest slot at ${width} px, a line over it`);
      const gap = () => slots.evaluateAll((rows) => Math.round(Math.min(...rows.map((row) => row.querySelector("small").getBoundingClientRect().left - row.querySelector("b").getBoundingClientRect().right))));
      await is(gap, 6, `the pixels between a slot's name and its offset at ${width} px`);
      await pressed(page, "frames or bytes", "Bytes").click();
      await until(() => high(stack.locator("tbody tr")), (now) => now <= 22, `the highest row of bytes at ${width} px`, "one line");
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await pressed(page, "frames or bytes", "Calls").click();
    await is(
      () => stack.locator("[data-calls]").evaluate((list) => [...list.querySelectorAll("p")].filter((row) => row.getBoundingClientRect().bottom <= innerHeight && row.getBoundingClientRect().top >= list.getBoundingClientRect().top - 1).length),
      5,
      "the calls in sight",
    );
    for (const view of ["Calls", "Frames"]) {
      await pressed(page, "frames or bytes", view).click();
      for (const height of [1400, 900, 657]) {
        await page.setViewportSize({ width: 1440, height });
        await is(() => nested(page), "", `the boxes that scroll inside another, ${view}, in a window ${height} px high`);
      }
    }
  });

  check("the register that an instruction writes has the same rule over its bits as the others", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await has(() => page.getByLabel("next instruction").locator("[data-says]").evaluateAll((parts) => [...new Set(parts.map((part) => getComputedStyle(part).borderTopStyle))].join()), /^solid$/, "the rules over the parts that say something");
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
    // All 31 take what the stack can spare, until the rows in use are back.
    await pressed(page, "which registers", "All 31").click();
    await is(async () => Math.round((await stack.boundingBox()).height), 176, "the stack's height under all 31");
    await pressed(page, "which registers", "In use").click();
    await is(at, opened, "the split with the registers in use again");
    await grip.focus();
    await page.keyboard.press("ArrowUp");
    await until(at, (y) => y < opened - 10, "the split after an arrow key", "higher");
    const moved = await at();
    await where.press(page, "step");
    await pressed(page, "which registers", "All 31").click();
    await is(at, moved, "the split that was moved, after a step and with all 31");
    await grip.dblclick();
    await pressed(page, "which registers", "In use").click();
    await is(at, opened, "the split after a double click");
  });
};
