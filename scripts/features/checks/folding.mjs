// Folding on the sheet, and lines chosen by their numbers: the run, the machine code and the holes stand beside the lines that are left.
import { has, holds, is, until } from "../say.mjs";

/** Its label "top:" folds lines 8 to 10 away. */
const TURNS = `        .text
        .balign 4
        .global main
main:
        mov     w19, 0
        mov     w20, 3
top:
        add     w19, w19, 1
        cmp     w19, w20
        b.lt    top
done:
        mov     w0, 0
        ret
`;
const RUNS = [5, 6, 8, 9, 10, 8, 9, 10, 8, 9, 10, 12, 13];
const TOTAL = RUNS.length;
/** The last line it runs writes nothing, and has no mark. */
const MARKS = RUNS.slice(0, -1);
const ALL = Array.from({ length: 14 }, (_, n) => n + 1);
const FOLDED = ALL.filter((line) => line < 8 || line > 10);
const lines = async (page, where) => (await where.rowsInSight(page)).map(({ line }) => line);

export default (check) => {
  check("the arrow beside a label folds its lines away, and the run stands beside those that are left", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.history(page, TOTAL);
    await is(async () => (await where.seenOfRun(page)).marks, MARKS, "the marks, with nothing folded");
    const code = await where.codeColumn(page);
    await where.pressArrow(page, 7);
    await is(() => lines(page, where), FOLDED, "the lines in sight");
    await is(async () => (await where.seenOfRun(page)).marks, MARKS.map((line) => (FOLDED.includes(line) ? line : 7)), "the marks, those that are folded away on the heading's row");
    await is(() => where.codeColumn(page), code, "where the code stands");
    await where.pressArrow(page, 7);
    await is(() => lines(page, where), ALL, "the lines in sight, opened again");
    await is(async () => (await where.seenOfRun(page)).marks, MARKS, "the marks, opened again");
  });

  check("the arrow folds beside numbers of three digits too", { open: { source: TURNS + "\n".repeat(106) } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.pressArrow(page, 7);
    await until(() => lines(page, where), (seen) => seen[7] === 11, "the lines in sight", "without lines 8 to 10");
  });

  check("the keys that fold do so, and the caret's own part opens again with the other one", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.caretOn(page, 9);
    const held = await where.foldKeys(page);
    await page.keyboard.press(`${held}+BracketLeft`);
    await is(() => lines(page, where), FOLDED, "the lines in sight");
    await page.keyboard.press(`${held}+BracketRight`);
    await is(() => lines(page, where), ALL, "the lines in sight, opened again");
  });

  check("a step into lines that are folded away opens them", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.pressArrow(page, 7);
    await is(() => lines(page, where), FOLDED, "the lines in sight");
    await where.press(page, "step");
    await is(() => where.markedLine(page), 6, "the line that runs next");
    await is(() => lines(page, where), FOLDED, "the lines in sight, while the run is above them");
    await where.press(page, "step");
    await is(() => where.markedLine(page), 8, "the line that runs next");
    await is(() => lines(page, where), ALL, "the lines in sight");
  });

  check("a mistake in lines that are folded away opens them when the program is assembled", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.caretOn(page, 9);
    await page.keyboard.type(" oops");
    await where.pressArrow(page, 7);
    await is(() => lines(page, where), FOLDED, "the lines in sight");
    await where.press(page, "assemble");
    await is(() => lines(page, where), ALL, "the lines in sight");
    await is(() => where.badLines(page), [9], "the line of the mistake");
  });

  check("a breakpoint and the machine code stand beside their own lines under a part that is folded", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.showMachineCode(page);
    await until(() => where.machineCode(page), (codes) => codes?.[7], "the machine code", "of line 8");
    await where.pressBeforeCode(page, 7);
    await holds(async () => (await lines(page, where)).length === ALL.length, "nothing folds by a press between a label and the machine code");
    const codes = await where.machineCode(page);
    await where.pressArrow(page, 7);
    await is(() => lines(page, where), FOLDED, "the lines in sight");
    await is(() => where.machineCode(page), codes.filter((_, n) => FOLDED.includes(n + 1)), "the machine code, without the folded lines'");
    await where.clickMargin(page, 12);
    await is(() => where.breakpoints(page), [12], "the breakpoints");
    await is(() => lines(page, where), FOLDED, "the lines in sight, still folded");
  });

  check("a line typed over a part that is folded moves the run with its lines", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.history(page, TOTAL);
    await where.pressArrow(page, 7);
    await is(() => lines(page, where), FOLDED, "the lines in sight");
    await where.caretOn(page, 1);
    await page.keyboard.press("Enter");
    await is(() => lines(page, where), [...ALL, 15].filter((line) => line < 9 || line > 11), "the lines in sight, one further down");
    await is(async () => (await where.seenOfRun(page)).marks, MARKS.map((line) => (FOLDED.includes(line) ? line : 7) + 1), "the marks, one further down");
  });

  check("a press on a number selects its line and sets no breakpoint, and a pull over the numbers selects theirs", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.pullNumbers(page, 6, 6);
    await page.keyboard.press("Delete");
    await until(() => where.source(page), (text) => !text.includes("mov     w20, 3") && text.includes("mov     w19, 0\ntop:"), "the program", "without line 6");
    await page.keyboard.press(`${await where.cmd(page)}+z`);
    await until(() => where.source(page), (text) => text.includes("mov     w20, 3"), "the program", "with line 6 again");
    await where.pullNumbers(page, 8, 10);
    await page.keyboard.press("Delete");
    await until(() => where.source(page), (text) => text.includes("top:\ndone:"), "the program", "without lines 8 to 10");
    await is(() => where.breakpoints(page), [], "the breakpoints");
  });

  check("the arrows show while the pointer is at the numbers, and always beside a part that is folded", { open: { source: TURNS } }, async ({ page, where }) => {
    await has(() => where.atStep(page), `step 0 of ${TOTAL}`, "the timeline");
    await where.caretOn(page, 1);
    await is(() => where.arrows(page), [], "the arrows, with the pointer on the code");
    await where.pointAtNumber(page, 2);
    await is(() => where.arrows(page), [4, 7, 11], "the arrows, with the pointer at a number");
    await where.pressArrow(page, 7);
    await where.caretOn(page, 1);
    await is(() => where.arrows(page), [7], "the arrows, with the pointer on the code again");
    await holds(async () => (await lines(page, where)).length === FOLDED.length, "the part is still folded");
  });
};
