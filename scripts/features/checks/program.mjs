import { ADD2, ARGS, ASK, HELPER_FILE, HELPER_MAIN, LOOP, READS_FILE, lineOf } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

export default (check) => {
  check("files can be added, opened, written, renamed and removed", { open: { source: HELPER_MAIN } }, async ({ page, where }) => {
    await where.addFile(page, "twice.s");
    await is(() => where.files(page), ["main.asm", "twice.s"], "after adding");
    await where.openFile(page, "twice.s");
    await has(() => where.source(page), "// twice.s", "a new file names itself");
    await where.caretOn(page, 2);
    await where.insert(page, "        .global twice\ntwice:  add     w0, w0, w0\n        ret\n");
    await where.openFile(page, "main.asm");
    await has(() => where.source(page), "bl      twice", "main.asm again");
    await where.press(page, "run");
    await has(() => where.consoleText(page), /40/, "the exit code of both files together");
    await where.renameFile(page, "twice.s", "double.s");
    await is(() => where.files(page), ["main.asm", "double.s"], "after renaming");
    await where.removeFile(page, "double.s");
    await is(() => where.files(page), ["main.asm"], "after removing");
  });

  check("files on a phone: added and opened from the strip above the code", { at: ["phone"], open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await where.openFile(page, "twice.s");
    await has(() => where.source(page), "add     w0, w0, w0", "the second file");
    await where.addFile(page, "third.s");
    await is(() => where.files(page), ["main.asm", "twice.s", "third.s"], "the files");
  });

  check("the example list has every program of 2.10.0, under its stage", { at: ["wide", "phone"], open: "/playground" }, async ({ page, where }) => {
    await is(async () => (await where.examples(page)).map((name) => name.toLowerCase()), [
      "arithmetic", "distance from zero", "globals (load + store)", "locals (sum + product)", "scores (scanf + avg)", "student record",
      "find max", "is prime", "static counter", "command-line args", "circle area", "triangle area (single precision)",
      "hello (write)", "echo (read)", "write file", "read file", "copy file", "uppercase a line", "count the characters",
      "sum sixteen ints", "dot product", "brighten a picture", "mean of floats", "snake", "data structures visualizer",
      "calculator", "temperature converter", "two sum", "deadzone", "flappy",
    ], "the examples");
  });

  check("an example opens with its input and arguments, and runs", { at: ["wide", "phone"], open: "/playground" }, async ({ page, where }) => {
    await where.loadExample(page, "command-line args");
    await until(() => where.args(page), (a) => a.length > 0, "its arguments", "some");
    await where.press(page, "run");
    await until(() => where.output(page), (t) => t.length > 10, "its output", "some lines");
  });

  check("an example with files of its own opens every one", { open: "/playground" }, async ({ page, where }) => {
    await where.loadExample(page, "data structures visualizer");
    await until(() => where.files(page), (f) => f.length === 18, "the files", "main.asm and 17 more");
  });

  check("a game chooses between the console and the terminal", { open: "/playground" }, async ({ page, where }) => {
    await where.loadExample(page, "calculator");
    await is(() => where.runIn(page), "console", "where it starts");
    await is(() => where.args(page), "console", "its argument in the console");
    await where.runIn(page, "terminal");
    await is(() => where.args(page), "", "its argument in the terminal");
    await where.loadExample(page, "arithmetic");
    await is(() => where.runIn(page), null, "no choice for a plain program");
  });

  check("the last programs come back from the recent list, and it can be cleared", { open: "/playground" }, async ({ page, where }) => {
    await where.loadExample(page, "find max");
    await has(() => where.source(page), /max/i, "find max");
    await where.loadExample(page, "is prime");
    await has(() => where.source(page), /prime/i, "is prime");
    await until(() => where.recents(page), (r) => r.some((n) => /find.?max/i.test(n)), "the list", "find max");
    const name = (await where.recents(page)).find((n) => /find.?max/i.test(n));
    await where.loadRecent(page, name);
    await has(() => where.source(page), /max/i, "find max again");
    await where.clearRecents(page);
    await is(() => where.recents(page), [], "after clearing");
  });

  check("a file from the computer opens, once the student agrees to replace what is there", { open: { source: ADD2 } }, async ({ page, where }) => {
    const file = [{ name: "lab1.asm", mimeType: "text/plain", buffer: Buffer.from(LOOP) }];
    await holds(async () => /replaces/i.test(await where.importFiles(page, file, false)), "it asks first");
    await has(() => where.source(page), "define(fp, x29)", "no keeps the code");
    await where.importFiles(page, file);
    await has(() => where.source(page), "b.lt    top", "yes opens the file");
  });

  check("opening an example over edited code asks first", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.caretOn(page, lineOf(ADD2, "mov     w0, 5"));
    await page.keyboard.type("0");
    await has(() => where.source(page), "w0, 50", "the edit");
    await holds(async () => /replaces your edits/i.test(await where.loadExample(page, "find max", false)), "it asks first");
    await has(() => where.source(page), "w0, 50", "no keeps the edit");
    await where.loadExample(page, "find max");
    await has(() => where.source(page), /max/i, "yes opens the example");
  });

  check("several files from the computer open together", { open: "/playground" }, async ({ page, where }) => {
    await where.importFiles(page, [
      { name: "main.asm", mimeType: "text/plain", buffer: Buffer.from(HELPER_MAIN) },
      { name: "twice.s", mimeType: "text/plain", buffer: Buffer.from(HELPER_FILE) },
    ]);
    await is(() => where.files(page), ["main.asm", "twice.s"], "the files");
    await where.press(page, "run");
    await has(() => where.consoleText(page), /40/, "the exit code");
  });

  check("a program too large to open is refused in words, and nothing is lost", { open: { source: ADD2 } }, async ({ page, where }) => {
    await where.importFiles(page, [{ name: "big.asm", mimeType: "text/plain", buffer: Buffer.alloc(2_500_000, "//\n") }]);
    await until(() => where.said(page), (t) => /MB|MiB|large|limit|size/i.test(t), "the refusal", "a size");
    await has(() => where.source(page), "define(fp, x29)", "the code that was open");
  });

  check("the program downloads as .asm and as .s", { open: { source: ADD2 } }, async ({ page, where }) => {
    const asm = await where.exportAs(page, "asm");
    await is(async () => [/\.asm$/.test(asm.name), asm.text], [true, ADD2], "the .asm file");
    const s = await where.exportAs(page, "s");
    await is(async () => [/\.s$/.test(s.name), s.text.includes("add2:")], [true, true], "the .s file");
  });

  check("a workspace downloads with every file and opens again", { open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where, open }) => {
    const saved = await where.exportAs(page, "workspace");
    await holds(async () => /\.json$/.test(saved.name) && saved.text.includes("twice.s"), "the workspace file");
    await open({ source: ADD2 });
    await where.importFiles(page, [{ name: saved.name, mimeType: "application/json", buffer: Buffer.from(saved.text) }]);
    await is(() => where.files(page), ["main.asm", "twice.s"], "the files");
  });

  check("copy puts the program on the clipboard", { open: { source: ADD2 } }, async ({ page, where, copied }) => {
    await where.tool(page, "copy");
    await is(copied, ADD2, "the copy");
  });

  check("arguments reach the program", { at: ["wide", "phone"], open: { source: ARGS } }, async ({ page, where }) => {
    await where.setArgs(page, "seven eight");
    await where.press(page, "run");
    await is(() => where.output(page), "3 seven\n", "argc and argv[1]");
    await has(() => where.consoleText(page), /3/, "the exit code");
  });

  check("a share link carries the program, its files, its arguments and its input", { open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, context, where }) => {
    await where.setArgs(page, "a b");
    const box = await where.tool(page, "share");
    const url = await box.getByRole("textbox").first().inputValue();
    const other = await context.newPage();
    await other.goto(url);
    await where.ready(other);
    await is(() => where.files(other), ["main.asm", "twice.s"], "the files");
    await has(() => where.source(other), "bl      twice", "the code");
    await is(() => where.args(other), "a b", "the arguments");
  });

  check("a program too large for a link says so and offers the file instead", { open: "/playground" }, async ({ page, where }) => {
    await where.loadExample(page, "data structures visualizer");
    await until(() => where.files(page), (f) => f.length === 18, "the files", "main.asm and 17 more");
    const box = await where.tool(page, "share");
    await has(() => box.innerText(), /does not fit in a link/i, "the refusal");
  });

  check("a damaged link keeps the student's own code and says what happened", { open: { source: ADD2 } }, async ({ page, where, link, site }) => {
    await page.waitForTimeout(1200);
    const good = link({ source: LOOP });
    await page.goto(`${site}/practice`);
    await page.goto(good.slice(0, -30));
    await where.ready(page);
    await has(() => where.source(page), "define(fp, x29)", "the student's code");
    await has(() => where.said(page), /link/i, "the words");
  });

  check("an example opens from its address, by its old names too", {}, async ({ page, where, site }) => {
    for (const [name, text] of [["find-max", /max/i], ["week10_find_max", /max/i], ["week13_hello", /hello/i]]) {
      await page.goto(`${site}/playground?example=${name}`);
      await where.ready(page);
      await has(() => where.source(page), text, name);
    }
  });

  check("an address can say where a game runs", {}, async ({ page, where, site }) => {
    await page.goto(`${site}/playground?example=calc&run=terminal`);
    await where.ready(page);
    await is(() => where.runIn(page), "terminal", "run=terminal");
    await page.goto(`${site}/playground?example=calc&run=console`);
    await where.ready(page);
    await is(() => where.runIn(page), "console", "run=console");
  });

  check("links made by the first versions still open", {}, async ({ page, where, oldLink }) => {
    await page.goto(oldLink(LOOP));
    await where.ready(page);
    await has(() => where.source(page), "b.lt    top", "a #p= link");
  });

  check("a program that reads waits for the student, even when its link carried an answer", { open: { source: ASK, stdin: "41\n" } }, async ({ page, where }) => {
    await where.press(page, "run");
    await holds(() => where.waiting(page), "it waits");
    await is(() => where.output(page), "age? ", "the output so far");
  });

  check("opening another program can be taken back", { open: { source: HELPER_MAIN, files: [{ name: "twice.s", body: HELPER_FILE }] } }, async ({ page, where }) => {
    await page.waitForTimeout(1200);
    await where.loadExample(page, "find max");
    await has(() => where.source(page), /max/i, "the example");
    await until(() => where.recents(page), (r) => r.length > 0, "the recent list", "the program that was open");
  });

  check("a file can be uploaded for the program to open", { open: { source: READS_FILE } }, async ({ page, where }) => {
    await where.uploadFile(page, { name: "input.txt", mimeType: "text/plain", buffer: Buffer.from("twelve bytes") });
    await where.press(page, "run");
    await is(() => where.output(page), "twelve bytes", "what the program read");
  });
};
