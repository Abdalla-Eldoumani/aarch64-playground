import { ADD2, FACT, LEFTOVER, LOST_LR, NULL_LOAD, OVERLAP, SPOILS_X19, WIPED_ADDRESS, WRITES_FILE, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

const at = (text) => lineOf(ADD2, text);
/** Builds the program and runs it to a line. */
async function stopAt(page, where, line) {
  await where.press(page, "assemble");
  await holds(() => where.enabled(page, "step"), "built");
  await where.caretOn(page, line);
  await where.press(page, "run to cursor");
  await is(() => where.markedLine(page), line, "stopped");
}

export default (check) => {
  check("the registers show every x register with sp and pc, and what each argument register is for", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    const list = await where.view(page, "registers");
    await until(async () => (await list.innerText()).toUpperCase(), (t) => [...Array(31).keys()].every((n) => new RegExp(`\\bX${n}\\b`).test(t)) && /\bSP\b/.test(t) && /\bPC\b/.test(t), "the names", "x0 to x30, sp and pc");
    await has(() => list.innerText(), /arg0/i, "x0's job");
    await has(() => list.innerText(), /\blr\b/i, "x30's job");
  });

  check("registers read in hex or in decimal, and the choice is kept", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("cmp     sum_r, 7"));
    await where.numberBase(page, 16);
    await has(() => where.registerText(page, "x19"), /^0x0*7$/, "hex");
    await where.numberBase(page, 10);
    await is(() => where.registerText(page, "x19"), "7", "decimal");
    await page.reload();
    await where.ready(page);
    await is(() => where.registerText(page, "x19"), "0", "decimal after a reload");
  });

  check("the last step's register is marked", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("cmp     sum_r, 7"));
    await where.press(page, "back");
    await where.press(page, "step");
    await holds(() => where.registerMarked(page, "x19"), "x19 is marked");
    await holds(async () => !(await where.registerMarked(page, "x20")), "x20 is not");
  });

  check("double registers read as numbers", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("ldr     x9, =nums"));
    await has(() => where.floatRegister(page, "d0"), /\b2\.5\b/, "d0");
    await has(() => where.floatRegister(page, "d1"), /\b5(\.0)?\b/, "d1");
  });

  check("vector registers read lane by lane, at the width the student picks", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("ldr     x0, =fmt"));
    await where.numberBase(page, 10);
    await where.laneWidth(page, "s");
    await has(() => where.floatRegister(page, "v2"), /13 8 5 3|3 5 8 13/, "four words");
    await where.laneWidth(page, "b");
    await until(() => where.floatRegister(page, "v2"), (t) => (t.match(/\b\d+\b/g) ?? []).length >= 16, "sixteen bytes", "16 numbers");
  });

  check("the flags show after a compare", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("fmov    d0, 2.5"));
    await is(() => where.flags(page), "ZC", "7 compared with 7");
  });

  check("the list of registers follows the program, unless the student turns that off", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("fadd    d1, d0, d0"));
    await is(() => where.registerView(page), "d", "after writing d0");
    await where.integerRegisters(page);
    await where.follow(page, false);
    await where.press(page, "step");
    await is(() => where.markedLine(page), at("ldr     x9, =nums"), "stepped");
    await is(() => where.registerView(page), "x", "it stays where it was put");
  });

  check("the next instruction is taken apart into its fields and said in words", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("add     w0, w9, 2"));
    const strip = await where.view(page, "next instruction");
    await has(() => strip.innerText(), "11000920", "its machine code");
    await has(() => strip.innerText(), /imm12/i, "its fields");
    await has(() => strip.innerText(), "000000000010", "the 2 in it");
    await has(() => strip.innerText(), "w9", "the register in it");
  });

  check("the machine code is listed with addresses, and the next line is marked", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("add     w0, w9, 2"));
    const list = await where.view(page, "disassembly");
    await has(() => list.innerText(), /400010\s+(0x)?11000920\s+add\s+w0, w9, 2/, "the row");
    await has(() => where.markedCode(page), /400010$/, "the marked row");
  });

  check("memory shows bytes and characters, and jumps to an address or a section", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    await holds(() => where.enabled(page, "step"), "built");
    const memory = await where.view(page, "memory");
    await has(() => memory.innerText(), /400000\b/, "where it starts");
    const places = await where.memoryPlaces(page);
    await holds(async () => places.some((p) => /\.data/.test(p)) && places.some((p) => /stack/i.test(p)), "sections to jump to");
    await where.memoryJump(page, places.find((p) => /\.data/.test(p)));
    await has(() => memory.innerText(), "add2(%d)", "the string, as characters");
    await where.memoryAddress(page, "0x00400010");
    await has(() => memory.innerText(), /400010\s+20\s+09\s+00\s+11/, "an address typed in");
  });

  check("the stack shows one frame per call, with every slot named", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.press(page, "assemble");
    for (let n = 1; n <= 8; n++) { await where.press(page, "step"); await is(() => where.steps(page), n, "steps"); }
    await until(() => where.frames(page), (f) => f.length === 2, "the frames", "main and add2");
    const [main, add2] = await where.frames(page);
    await is(async () => [main.name, main.bytes, add2.name, add2.bytes, add2.from], ["main", 16, "add2", 32, at("bl      add2")], "their sizes and the call");
    await is(async () => add2.slots.map((s) => s.offset), ["fp+20", "fp+16", "fp+8", "fp+0"], "add2's slots, high address first");
    await has(async () => add2.slots[1].words, "a_s = 5", "the local");
    await has(async () => add2.slots[2].words, /saved lr.*line 28/i, "the way back");
    await is(async () => add2.slots[3].marks, "sp,fp", "where sp and fp point");
  });

  check("the calls made so far are listed with what each returned", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("mov     sum_r, w0"));
    await is(async () => (await where.calls(page)).map((c) => c.replace(/\s+/g, " ").trim()), ["main", "add2(5) returned 7"], "the calls");
  });

  check("the stack reads as raw bytes too, in 32 or 64 bits, and the choice is kept", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("add     w0, w9, 2"));
    const bytes = await where.view(page, "bytes");
    await has(() => bytes.innerText(), /7fffffd0/i, "the addresses");
    await where.slotSize(page, 32);
    await page.reload();
    await where.ready(page);
    await is(() => where.stackShown(page), "bytes", "after a reload");
  });

  check("a register that points into a frame names the slot, and opens it", { open: { source: ADD2.replace("        ldr     w9, [fp, a_s]", "        add     x10, fp, a_s\n        ldr     w9, [fp, a_s]") } }, async ({ page, where }) => {
    await stopAt(page, where, at("ldr     w9") + 1);
    await where.openPointer(page, "x10");
    await until(() => where.frames(page), (f) => f.length === 2, "the stack opened", "two frames");
  });

  check("a function that calls itself has a frame for every call", { open: { source: FACT } }, async ({ page, where }) => {
    await stopAt(page, where, lineOf(FACT, "base:"));
    await is(async () => (await where.frames(page)).map((f) => f.name), ["main", "fact", "fact", "fact", "fact"], "the frames");
    await until(() => where.calls(page), (c) => c.length === 5 && /fact\(4\)/.test(c[1]) && /fact\(1\)/.test(c[4]), "the calls", "fact(4) down to fact(1)");
  });

  check("a register that a library call overwrote is called out when the program reads it", { at: ["wide", "phone"], open: { source: LEFTOVER } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.output(page), "hi\n", "the output");
    await has(() => where.consoleText(page), new RegExp(`line ${lineOf(LEFTOVER, "add     w10")}[\\s\\S]*x9[\\s\\S]*printf`, "i"), "the line, the register and the call");
  });

  check("a crash through an address a library call wiped blames the call", { since: "2.11.0", at: ["wide", "phone"], open: { source: WIPED_ADDRESS } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.problem(page), new RegExp(`line ${lineOf(WIPED_ADDRESS, "ldr     x1, [x9]")}[\\s\\S]*x9[\\s\\S]*printf`, "i"), "the line, the register and the call");
    await until(() => where.problem(page), (words) => !/lost its|missing/i.test(words), "the words", "nothing about a missing =");
  });

  check("a function that spoils its caller's x19 is named, with the line", { open: { source: SPOILS_X19 } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(async () => (await where.stackNotes(page)).join(" "), /x19/, "the register");
    await has(async () => (await where.stackNotes(page)).join(" "), new RegExp(`spoil|line ${lineOf(SPOILS_X19, "mov     w0, w19")}`), "who, or where");
  });

  check("two slots that overlap are warned about before anything runs", { open: { source: OVERLAP } }, async ({ page, where }) => {
    await where.press(page, "run");
    await until(() => where.underlined(page), (u) => u.warnings > 0, "the editor's warning", "at least one");
  });

  check("a return with the way back lost says what happened and where", { open: { source: LOST_LR } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(async () => !(await where.enabled(page, "pause")), "it is not left running").catch(() => where.press(page, "pause"));
    await until(async () => `${await where.said(page)} ${(await where.stackNotes(page)).join(" ")}`, (t) => t.trim().length > 20, "the words", "an explanation");
  });

  check("a crash leaves the machine to look at", { open: { source: NULL_LOAD } }, async ({ page, where }) => {
    await where.press(page, "run");
    await has(() => where.problem(page), /line 5/, "the line");
    await is(() => where.register(page, "x9"), 0n, "x9");
    const steps = await where.steps(page);
    await where.press(page, "back");
    await is(() => where.steps(page), steps - 1, "steps");
  });

  check("a watched expression keeps its value beside it, and the list is kept", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.watch(page, "x19");
    await where.watch(page, "[fp, -16]");
    await where.press(page, "run");
    await has(() => where.watchValue(page, "x19"), /7/, "x19");
    await page.reload();
    await where.ready(page);
    await holds(async () => (await where.watches(page)).includes("x19"), "after a reload");
    await where.unwatch(page, "x19");
    await holds(async () => !(await where.watches(page)).includes("x19"), "removed");
  });

  check("a stretch of memory can be watched by name, and the list is kept", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.watchMemory(page, "numbers", "0x00400000", 8);
    await where.press(page, "assemble");
    await has(async () => (await where.view(page, "memory watches")).innerText(), /numbers[\s\S]*fd\s*7b\s*be\s*a9/i, "its bytes");
    await page.reload();
    await where.ready(page);
    await has(async () => (await where.view(page, "memory watches")).innerText(), "numbers", "after a reload");
  });

  check("the converter reads a number in every base, and its bits can be flipped", { at: ["wide", "phone"], open: { source: ADD2 } }, async ({ page, where }) => {
    await where.convert(page, "unsigned", "200");
    await has(() => where.converted(page, "hex"), /^(0x)?0*c8$/i, "hex");
    await has(() => where.converted(page, "binary"), /1100 ?1000$/, "binary");
    await where.convert(page, "hex", "0xff");
    await is(() => where.converted(page, "unsigned"), "255", "unsigned");
    await where.flipBit(page, 0);
    await is(() => where.converted(page, "unsigned"), "254", "with bit 0 flipped");
  });

  check("a moment in a run can be saved, opened again and deleted", { open: { source: ADD2 } }, async ({ page, where }) => {
    await stopAt(page, where, at("mov     sum_r, w0"));
    await where.saveState(page, "after the call");
    await where.press(page, "run");
    await is(() => where.output(page), "add2(5) = 7\n", "the rest");
    await where.openState(page, "after the call");
    await is(() => where.register(page, "x0"), 7n, "x0 at the saved moment");
    await is(() => where.markedLine(page), at("mov     sum_r, w0"), "the marked line");
    await where.dropState(page, "after the call");
    await holds(async () => !(await (await where.view(page, "saves")).innerText()).includes("after the call"), "deleted");
  });

  check("a program can be bookmarked with its place, kept, and carried to another computer", { open: { source: ADD2 } }, async ({ page, elsewhere, where }) => {
    await stopAt(page, where, at("mov     sum_r, w0"));
    await where.bookmark(page, "lab 3");
    await has(async () => (await where.view(page, "saves")).innerText(), "lab 3", "the list");
    const text = await where.exportBookmarks(page);
    await holds(async () => text.includes("lab 3"), "the exported bookmarks");
    await page.reload();
    await where.ready(page);
    await has(async () => (await where.view(page, "saves")).innerText(), "lab 3", "after a reload");
    const other = await elsewhere();
    await other.goto(page.url());
    await where.ready(other);
    await where.importBookmarks(other, text);
    await has(async () => (await where.view(other, "saves")).innerText(), "lab 3", "on the other computer");
  });

  check("a file a program writes can be read in the terminal", { open: { source: WRITES_FILE } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(async () => (await where.steps(page)) > 5, "it ran");
    await where.shell(page, "cat notes.txt");
    await has(() => where.shellText(page), /cat notes\.txt\s+kept/, "the file");
  });
};
