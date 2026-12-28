// Files that are not text: a program of the course reads doubles and records, byte for byte as they were uploaded.
import { COUNT_INPUT } from "../programs.mjs";
import { has, holds, is, until } from "../say.mjs";

/** Opens data.bin, prints each byte in hex, and with doubles in it their sum. */
const READS = `        .data
name:   .string "data.bin"
one:    .string "%02x"
end:    .string ".\\n"
sum:    .string "the sum is %.2f\\n"
        .balign 8
buf:    .skip   8
        .text
        .balign 4
open:   mov     w0, -100
        ldr     x1, =name
        mov     w2, 0
        mov     w3, 0
        mov     x8, 56
        svc     0
        ret
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        stp     x19, x20, [x29, 16]
        bl      open
        mov     w19, w0
next:   mov     w0, w19
        ldr     x1, =buf
        mov     x2, 1
        mov     x8, 63
        svc     0
        cmp     x0, 1
        b.ne    last
        ldr     x9, =buf
        ldrb    w1, [x9]
        ldr     x0, =one
        bl      printf
        b       next
last:   ldr     x0, =end
        bl      printf
        bl      open
        mov     w19, w0
        ldr     x9, =buf
        str     xzr, [x9]
        fmov    d0, xzr
more:   ldr     x9, =buf
        ldr     d1, [x9]
        fadd    d0, d0, d1
        mov     w0, w19
        ldr     x1, =buf
        mov     x2, 8
        mov     x8, 63
        svc     0
        cmp     x0, 8
        b.eq    more
        ldr     x0, =sum
        bl      printf
        mov     w0, 0
        ldp     x19, x20, [x29, 16]
        ldp     x29, x30, [sp], 32
        ret
`;

/** Prints one byte that is no text by itself. */
const PRINTS = `        .data
byte:   .byte   0x80
        .text
        .balign 4
        .global main
main:   mov     w0, 1
        ldr     x1, =byte
        mov     x2, 1
        mov     x8, 64
        svc     0
        mov     w0, 0
        ret
`;

const EVERY = Buffer.from(Array.from({ length: 256 }, (_, byte) => byte));
const doubles = Buffer.alloc(64);
[1.5, -2.25, 1000.125, 0.1, 3.75, -0.5, 12345.678, 9].forEach((value, i) => doubles.writeDoubleLE(value, 8 * i));
const FILES = [
  ["every byte value", EVERY],
  ["eight doubles", doubles, "the sum is 13357.40"],
  ["a byte order mark before its text", Buffer.from("\ufeff12 34\n")],
  ["nothing", Buffer.alloc(0)],
];
const PLACES = [["", undefined], [" without a worker", { "aarch64-playground:backend": "main" }]];
const picked = (buffer, name = "data.bin") => ({ name, mimeType: "application/octet-stream", buffer });

/** Without its spaces: where the terminal's rows end is the terminal's to say. */
const squeezed = (text) => text.replace(/\s/g, "");

export default (check) => {
  const upload = async ({ page, where }, buffer, name = "data.bin") => {
    // One listener that stays: asked anew for each file, Firefox on Linux now and then brings no picker for the next.
    page.on("filechooser", () => {});
    await where.uploadFile(page, picked(buffer, name));
    await has(() => where.consoleText(page), name, "the file's name in the console");
  };
  const clear = async ({ page, where }) => {
    await where.shell(page, "clear");
    await until(() => where.shellText(page), (t) => t.trim() === "$", "the screen", "empty");
  };
  /** Types a line on an empty screen and waits for its prompt: what it printed, a narrow screen's line ends taken out. */
  const said = async (at, line) => {
    await clear(at);
    await at.where.shell(at.page, line);
    const screen = async () => (await at.where.shellText(at.page)).replace(/\n/g, "").trim();
    await until(screen, (t) => t.length > 1 && /\$$/.test(t), line, "done");
    return (await screen()).replace(/\$$/, "");
  };

  for (const [how, stored] of PLACES) for (const [what, buffer, sum] of FILES) {
    check(`a file of ${what} is read as it was uploaded, in each run and after a reload${how}`, { since: "2.11.0", at: how ? ["wide"] : ["wide", "phone"], open: { source: READS }, stored }, async ({ page, where }) => {
      const printed = async () => (await where.output(page)).split(".\n")[0];
      await upload({ page, where }, buffer);
      await where.press(page, "assemble");
      await holds(() => where.enabled(page, "step"), "built");
      for (const run of ["the first run", "the second run", "a run after a reload"]) {
        if (run !== "the first run") await where.clearConsole(page);
        if (run === "a run after a reload") {
          await page.waitForTimeout(1000);
          await page.reload();
          await where.ready(page);
          await has(() => where.consoleText(page), "data.bin", "the stored file");
        }
        await where.press(page, "run");
        await has(() => where.output(page), "the sum is", `the end of ${run}`);
        await is(printed, buffer.toString("hex"), `the bytes in ${run}`);
        if (sum) await has(() => where.output(page), sum, `the sum in ${run}`);
      }
    });
  }

  check("ls -l, cp and mv in the terminal take a file that is not text as it is", { since: "2.11.0", at: ["wide", "phone"], open: { source: READS } }, async (at) => {
    await upload(at, EVERY, "all.bin");
    await has(() => said(at, "ls -l"), /256 bytes\s+all\.bin/, "its size");
    await said(at, "cp all.bin two.bin");
    await said(at, "mv two.bin data.bin");
    await has(() => said(at, "ls -l"), /256 bytes\s+all\.bin\s+256 bytes\s+data\.bin/, "the copy's size");
    await has(async () => squeezed(await said(at, "./program")), EVERY.toString("hex"), "the bytes of the copy");
  });

  check("the terminal says so where only text can go: into a program with < and out of one with >", { since: "2.11.0", open: { source: COUNT_INPUT } }, async (at) => {
    await upload(at, EVERY, "all.bin");
    await upload(at, Buffer.from("caf\u00e9\n"), "words.txt");
    await has(() => said(at, "./program < all.bin"), /note: all\.bin is not text/, "a binary file as the input");
    await has(() => said(at, "./program < words.txt"), /words\.txt\s*6 characters\s*\[exit 0\]\s*$/, "a text file as the input, and no note");
    await upload(at, Buffer.from(PRINTS), "prints.s");
    await said(at, "gcc prints.s");
    await has(async () => squeezed(await said(at, "./a.out > raw.bin")), squeezed("note: the program printed bytes that are not text"), "bytes that are no text on their way to a file");
  });

  check("the program's own checks read a file that is not text as it is", { since: "2.11.0", open: { source: READS } }, async (at) => {
    const { page, where } = at;
    await upload(at, doubles);
    await where.addCheck(page, { name: "the sum", stdout: `${doubles.toString("hex")}.\nthe sum is 13357.40`, exit: "0" });
    await where.runChecks(page);
    await has(async () => (await where.view(page, "checks")).innerText(), "1 of 1 check passes", "the check");
  });
};
