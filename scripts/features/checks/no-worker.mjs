// A browser that starts no worker for the page: the emulator then runs on the page's own thread.
import { FOREVER, lineOf } from "../programs.mjs";
import { holds, is, named } from "../say.mjs";

/** Counts to `n` and stops: 1 + 3n steps to its last mov. */
const count = (n) => `        .text
        .balign 4
        .global main
main:   mov     w19, 0
top:    add     w19, w19, 1
        cmp     w19, ${n}
        b.lt    top
        mov     w0, 0
        ret
`;

/** Prints and sleeps in turns, for ever. */
const NAPS = `        .data
fmt:    .string "frame %d\\n"
        .balign 8
nap:    .dword  0, 40000000
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w19, 0
frame:  ldr     x0, =fmt
        mov     w1, w19
        bl      printf
        ldr     x0, =nap
        mov     x1, 0
        mov     x8, 101
        svc     0
        add     w19, w19, 1
        b       frame
`;

const stored = { "aarch64-playground:backend": "main" };

export default (check) => {
  for (const n of [20, 1700]) {
    const source = count(n);
    check(`a bookmark ${1 + 3 * n} steps in is restored without a worker`, { since: "2.11.0", open: { source }, stored }, async ({ page, where }) => {
      await where.press(page, "assemble");
      await holds(() => where.enabled(page, "run"), "built");
      await where.clickMargin(page, lineOf(source, "mov     w0, 0"));
      await where.press(page, "run");
      await is(() => where.steps(page), 1 + 3 * n, "the steps to the breakpoint");
      await where.bookmark(page, "far");
      await where.press(page, "back");
      await is(() => where.steps(page), 3 * n, "a step back");
      await where.openState(page, "far");
      await is(() => where.steps(page), 1 + 3 * n, "the steps of the bookmark");
      await is(() => where.register(page, "x19"), BigInt(n), "x19 there");
    });
  }

  const far = JSON.stringify([{ name: "far", source: FOREVER, stepCount: 200000, savedAt: "2026-12-24T00:00:00Z" }]);
  check("a bookmark 200,000 steps in is restored without a worker", { since: "2.11.0", open: { source: FOREVER }, stored: { ...stored, "aarch64-playground:named-saves": far } }, async ({ page, where }) => {
    await where.openState(page, "far");
    await is(() => where.steps(page), 200000, "the steps of the bookmark");
    await holds(() => where.enabled(page, "back"), "it can step back");
  });

  const naps = JSON.stringify([{ name: "far", source: NAPS, stepCount: 1000000, savedAt: "2026-12-24T00:00:00Z" }]);
  check("a link leaves the page while a program that sleeps is restored without a worker", { since: "2.11.0", open: { source: NAPS }, stored: { ...stored, "aarch64-playground:named-saves": naps } }, async ({ page, where }) => {
    await where.openState(page, "far");
    await holds(() => page.getByRole("button", named("pause")).first().isVisible(), "the restore is on its way");
    await page.getByRole("link", named("learn")).first().click({ noWaitAfter: true });
    await is(async () => new URL(page.url()).pathname, "/learn", "the page the link leads to");
  });
};
