import type { JSX } from "react";
import { LessonMarkdown } from "@/components/learn/LessonMarkdown";
import { DATA_DIRECTIVES, DEBUG_CONTROLS, WATCH_FORMS } from "@/lib/content/directives-reference";

/**
 * The reference for what a program holds besides instructions (sections, data
 * directives, m4 names, equates) and for the playground's debugger. Prose goes
 * through LessonMarkdown, the one sanitizing renderer, so the tables share the
 * lesson tables' styling.
 */

const leadMarkdown =
  "Everything in a program that is not an instruction, and the playground tools that show a program while it runs.";

const sectionsMarkdown = [
  "An assembly file is split into *sections*. `.text` holds the instructions, `.data` holds variables that start with a value, and `.bss` holds variables that start at 0 and take no space in the program file. A section directive applies to the lines below it, up to the next one. A label in front of a data line names the address of its first byte.",
  "",
  "| directive | bytes | example |",
  "|---|---|---|",
  ...DATA_DIRECTIVES.map((d) => `| \`${d.directive}\` | ${d.bytes} | \`${d.example}\` |`),
  "",
  "`.int` and `.long` are other names for `.word`. `.fill 10, 4, 1` repeats a 4-byte 1 ten times. `.comm total, 8` and `.lcomm total, 8` set aside 8 zeroed bytes named `total` without a `.bss` line; `.comm` shares the name with the program's other files.",
  "",
  "A `.float` or `.double` value is written with a `0r` prefix. `.balign 4` pads until the address is a multiple of 4, and `.align 4` pads until it is a multiple of 2^4 = 16. Put `.balign 4` before every function and before a `.word` that follows strings. A value wider than a byte is stored little-endian: its lowest byte sits at the lowest address.",
].join("\n");

const namesMarkdown = [
  "- `define(count_r, w19)` tells m4 to replace every later `count_r` with `w19` before the assembler sees the file, and `define(SIZE, 40)` names a constant the same way. m4 replaces a name inside strings too.",
  "- A macro can take arguments, written `$1`, `$2` and so on in its body. After ``define(square, `mul $1, $1, $1')``, the line `square(w9)` becomes `mul w9, w9, w9`. The backquote and the apostrophe around the body keep its commas from splitting it.",
  "- `sum_s = 16` gives the assembler a constant and takes no memory. Frame offsets and frame sizes are written this way, such as `alloc = -(16 + 8) & -16`.",
  "- `.global main` makes a label visible outside its file, so the linker can find it from other files and from the start-up code that calls `main`. `.global first, second` marks two at once. `.extern helper` says that another file defines `helper`; the assembler takes the line and needs none.",
  "- `ldr x0, =fmt` puts the address of the label `fmt` in `x0`; a second load reads the value stored there.",
  "- `.end` ends the file: the assembler reads nothing below it.",
].join("\n");

const debuggerMarkdown = [
  "The [debugging lesson](/learn/debugging-in-the-playground) uses these tools on a program with a bug. The keys work in the full playground; inside a lesson, use the buttons.",
  "",
  "| control | key | what it does |",
  "|---|---|---|",
  ...DEBUG_CONTROLS.map((c) => `| ${c.control} | ${c.key} | ${c.does} |`),
  "",
  "A *breakpoint* makes run stop just before a line runs. Click the narrow strip to the left of a line number to set one, or tap it on a touch screen, and click again to clear it. A run that goes 1,000,000 instructions without finishing pauses and says so. `?` lists every key, and Ctrl+K opens a searchable list of every action.",
].join("\n");

const viewsMarkdown = [
  "| view | what it shows |",
  "|---|---|",
  "| registers | the ones your program uses, under the names you gave them, or all of `x0` to `x30`, `d0` to `d31`, or `v0` to `v31`, with the NZCV flags; the registers the last instruction changed are marked, and dec or hex picks how values are written |",
  "| memory | raw bytes, 16 to a row (8 when the panel is too narrow for 16), with their characters; jump to `.text`, `.rodata`, `.data`, `.bss` or the stack, or type an address in hex or decimal |",
  "| stack, frames | a frame for every call the program is inside, with its size, each slot's name and value, and where `sp` and `fp` point; what went wrong with the stack is told under them |",
  "| stack, bytes | the 128 bytes from `sp`, as 16 rows of 8 bytes or 32 rows of 4 (the slot size buttons pick), with the row `fp` points at marked, the rows after it named by their offset from `fp`, and the rest by their offset from `sp` |",
  "| stack, calls | the calls made so far, with what each returned |",
  "| steps | every step of the run as a sentence, beside the stack on a wide screen; press one to go to it |",
  "| watches | the expressions in the table below, in hex, at every stop |",
  "| memory watches | a named strip of bytes at an address you choose, kept from run to run |",
  "| saves | the machine's state under a name, to go back to later |",
  "",
  "On a phone, every view but the registers and the console is under more.",
].join("\n");

const watchMarkdown = [
  "| watch | what it shows |",
  "|---|---|",
  ...WATCH_FORMS.map((w) => `| \`${w.form}\` | ${w.shows} |`),
  "",
  "Watches know register names, the names from `=` lines, and a `.data` label with an index after it. They do not know m4 names from `define`, so watch `w19`, not `count_r`.",
  "",
  "The diagnostic bundle button packs the program, its output, the registers, the flags, the stack, and the `.data` and `.bss` sections into one report to paste into a question. It shows the report first, and nothing is sent anywhere.",
].join("\n");

export function DirectivesAndDebugger({
  className = "",
}: {
  className?: string;
}): JSX.Element {
  return (
    <section
      aria-label="directives and debugger"
      className={`mx-auto flex w-full max-w-2xl flex-col gap-6 ${className}`}
    >
      <div className="[&_p:first-of-type]:[font:var(--type-lead)]">
        <LessonMarkdown markdown={leadMarkdown} />
      </div>

      <h3 className="mt-4 text-said font-semibold">Sections and data</h3>
      <LessonMarkdown markdown={sectionsMarkdown} />

      <h3 className="mt-4 text-said font-semibold">Names and constants</h3>
      <LessonMarkdown markdown={namesMarkdown} />

      <h3 className="mt-4 text-said font-semibold">The debugger</h3>
      <LessonMarkdown markdown={debuggerMarkdown} />
      <LessonMarkdown markdown={viewsMarkdown} />
      <LessonMarkdown markdown={watchMarkdown} />
    </section>
  );
}
