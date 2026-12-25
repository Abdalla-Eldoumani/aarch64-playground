/**
 * Turns a fault, or a refusal of m4, into a teaching block (what, why, fix,
 * and a style-guide section). A refusal of the assembler or of ld needs none:
 * its record (lib/emulator/mistake.ts) says what is wrong and what to write.
 */
import { REPO_URL } from "@/lib/content/site";
import type { ReturnCard } from "@/lib/emulator/frame-cards";

export type StyleSection =
  | "m4 preprocessing"
  | "section directives"
  | "addressing modes"
  | "C library and system calls"
  | "virtual filesystem"
  | "naming conventions"
  | "general";

export interface ErrorExplanation {
  /** What the emulator saw, in two short sentences max. */
  what: string;
  /** Why it failed: the underlying cause in plain language. */
  why: string;
  /** A specific, actionable fix the student can apply right now. */
  fix: string;
  /** Section header in docs/cpsc355-style-guide.md to consult. */
  styleSection: StyleSection;
}

/** Null for a message that says it all, which then stands alone. */
export function explainError(located: string, card?: ReturnCard | null): ErrorExplanation | null {
  // The run row leads with where the error is ("line 12: ", "cube.s line 3: "),
  // which the checks below would read as part of the message.
  const message = located.replace(/^(?:\S+ )?line \d+: /, "");
  const lower = message.toLowerCase();

  if (lower.includes("ran past the last instruction")) {
    return {
      what: "Execution walked off the end of the program: the last instruction ran and nothing said stop.",
      why: "main has no `ret` on its final path (with the matching epilogue if it pushed a frame), and no exit call, so the CPU kept fetching past your code.",
      fix: "End main with the epilogue + `ret` pair (`ldp x29, x30, [sp], 16` then `ret`), or call exit. If main branches, make sure every path reaches the ret.",
      styleSection: "general",
    };
  }
  if (card?.cause === "wiped") {
    return {
      what: "The program used a value as an address after a library call had wiped the register it was in.",
      why: card.text,
      fix: "Pick a free register from x19 to x28 for it. If it has a name from `define`, that one line is all that changes; then save the new register in the function's prologue and put it back before `ret`.",
      styleSection: "C library and system calls",
    };
  }
  // A stop the frames explained: the hub hands over the card it put where
  // the crate guessed at a base register (frame-cards.ts), with the cause
  // the frame shows. The step ceiling keeps its own explanation.
  if (card?.cause && !lower.includes("the playground's ceiling")) {
    return {
      what: "A function's `ret` sent the program somewhere other than the instruction after the `bl` that called it.",
      why: card.text,
      fix: card.cause === "unsaved"
        ? "Save lr before the function's first call: start it with `stp fp, lr, [sp, -16]!` and `mov fp, sp`, and end it with `ldp fp, lr, [sp], 16` right before `ret`."
        : "Keep the write that line makes inside its own variable: a loop over an array must stop at the array's last element, and a buffer a library call fills must be big enough for what it writes. The frames view marks the overwritten box.",
      styleSection: "general",
    };
  }
  if (lower.startsWith("unknown instruction")) {
    return {
      what: "The emulator's decoder did not recognize this 32-bit word as any AArch64 instruction it implements.",
      why: "Execution usually got here by running into data that sits beside the code: a constant or a string in .text with no branch around it, or a branch to a .rodata label. (An instruction from an extension the playground does not implement reports this too.)",
      fix: "Check where the shown address falls: if it is in .rodata, find the branch that took you there; if it is in .text, move data out of the way of the code, or compare the mnemonic against the instruction reference.",
      styleSection: "general",
    };
  }
  if (lower.startsWith("memory fault") && lower.includes("which no section covers")) {
    const isWrite = lower.includes("write");
    return {
      what: `The CPU tried to ${isWrite ? "write to" : "read from"} an address that is not mapped (no .text/.data/.rodata/.bss/.stack page covers it).`,
      why: "Most often a base register holds a value rather than an address: `ldr xN, label` written without its `=` loads what is stored at the label, and a `mov` where `ldr xN, =label` was meant leaves a small number.",
      fix: "Watch the base register in the watch panel. If it holds a number from your data or a small number (0..255), add the missing `=` or replace the `mov` with `ldr xN, =label`; if it is near 0xFFFF_0000, it points at the playground's C library code, which a program reaches only by calling it (`bl printf` and friends).",
      styleSection: "addressing modes",
    };
  }
  if (lower.includes("not a multiple of 16")) {
    // The message already carries the fix, so `fix` here only says where to
    // look: Controls prints it under the message and a second copy of the
    // rounding advice read as a repeat.
    return {
      what: "A load or store used sp as its base (or a libc call ran) while sp was off the 16-byte boundary.",
      why: "Linux turns on the AArch64 stack-alignment check: every sp-based access faults with a bus error when sp is not a multiple of 16, and the calling convention requires that boundary at every bl. The playground stops exactly where the course servers do.",
      fix: "The line to change is the last one above this stop that moved sp: a `sub sp`, or an `stp` ending in `]!`.",
      styleSection: "general",
    };
  }
  if (lower.includes("not part of any program section")) {
    return {
      what: "A load or store landed in the first page of the address space, which no program owns.",
      why: "The base register held a small number instead of an address. The course servers kill this with a segmentation fault. A `mov`, or an `ldr xN, label` missing its `=`, where `ldr xN, =label` was meant, or an m4 register alias that reuses a register a pointer already lives in, are the usual causes.",
      fix: "Check how the base register was loaded: addresses come from `ldr xN, =label`. If an m4 define names the same register a pointer occupies (`define(i_r, w19)` after `ldr x19, =arr`), rename the alias to a free register.",
      styleSection: "addressing modes",
    };
  }
  if (lower.includes("the playground's ceiling")) {
    return {
      what: "The run was stopped at the playground's ten-million-instruction ceiling; the program had not finished.",
      why: "Either a loop whose exit condition never becomes true, or a routine that called something without saving x30 first, so its `ret` jumps back into the middle of itself and never leaves.",
      fix: "Step the loop and watch the counter register: check that it actually changes, that the branch is the one you meant (b.le against b.lt), and that every routine which calls another saves x29/x30 in its prologue. The course servers have no such ceiling, so the same program hangs there until ctrl+c.",
      styleSection: "general",
    };
  }
  if (lower.startsWith("stack overflow")) {
    return {
      what: "sp moved more than 8 MiB below the stack base (0x80000000, growing down), far deeper than any real chain of calls goes.",
      why: "Recursion with no reachable base case is the usual cause; a prologue that repeats without its epilogue, or sp loaded from a register that was never set up, gets here too.",
      fix: "Check the recursion's stopping condition first (does the base case compare the right register?). Then check that every prologue has a matching epilogue that frees the same amount.",
      styleSection: "general",
    };
  }
  if (lower.includes("no terminating zero byte")) {
    return {
      what: "A string operation scanned 1 MiB from the shown address without finding the closing zero byte.",
      why: "C strings end at a NUL. `.ascii` emits the characters WITHOUT one; `.asciz`/`.string` add it. A store past the end of a buffer can also overwrite the terminator.",
      fix: "Declare the string with .asciz or .string, and check any loop that writes into the buffer stops before its last byte.",
      styleSection: "naming conventions",
    };
  }
  if (lower.includes("the playground reserves for argv")) {
    return {
      what: "The argv pointer table plus the string pool would exceed the single 4 KiB page reserved at 0x00800000.",
      why: "Either too many args (each one needs an 8-byte pointer slot plus the string body and a NUL), or one very large arg.",
      fix: "Trim the args field above the editor, or pass fewer arguments.",
      styleSection: "C library and system calls",
    };
  }

  if (lower.includes("unsupported m4 construct")) {
    return {
      what: "m4 reached a construct the playground's m4 does not run; the message names it.",
      why: "The playground's m4 runs define, undefine and macros with arguments line by line, and refuses ifdef, ifelse and forloop there. A program that uses dnl, divert, undivert, divnum, changecom or a backtick, and that the line-by-line pass refuses or leaves with divert, undivert, divnum, changecom or changequote where an instruction goes, runs in GNU m4's order, which runs dnl, divert (to 0 or a negative number), divnum, changecom and quotes, and refuses the other GNU m4 builtins (ifdef, ifelse, include, changequote, eval, undivert and the rest) and numbered diversions such as divert(1), rather than give a program a meaning the course servers would not.",
      fix: "Expand an ifdef, ifelse or forloop into plain code. include is not supported: copy the included file's lines into this file where the include was. Write quotes as `text' instead of calling changequote, and put a numbered diversion's text where it should appear.",
      styleSection: "m4 preprocessing",
    };
  }
  if (lower.includes("opens an m4 quote that no")) {
    return {
      what: "m4 read a backtick as the start of a quote, and no closing quote (') follows it before the end of the file.",
      why: "GNU m4 on the course servers reads a backtick anywhere in the file, in a // comment or a string too, as an opening quote and takes everything after it as quoted text up to its closing '. With none, it stops with `end of file in string`.",
      fix: "Close the quote with ', or write a plain quote in comments and strings instead of a backtick.",
      styleSection: "m4 preprocessing",
    };
  }
  if (lower.includes("m4 comment runs to the end of the file")) {
    return {
      what: "An m4 comment runs to the end of the file without closing.",
      why: "To GNU m4 a # starts a comment that ends at the next newline, or at the end string changecom set. A file whose last line is a # comment with no newline after it, or a changecom comment left open, makes it stop with `end of file in comment`.",
      fix: "End the file with a newline, or close the comment with the string changecom was given.",
      styleSection: "m4 preprocessing",
    };
  }
  if (lower.includes("arguments run to the end of the file")) {
    return {
      what: "A macro call's ( has no ) before the end of the file.",
      why: "GNU m4 collects a macro's arguments, across lines, up to the ) that closes its (. With none, it reads to the end of the file and stops with `end of file in argument list`.",
      fix: "Close the call with `)`. Quote a ( that follows a macro's name and is meant as text: `('.",
      styleSection: "m4 preprocessing",
    };
  }
  if (lower.includes("m4 macro calls nest more than")) {
    return {
      what: "m4 calls were nested more than 32 deep inside one another's arguments.",
      why: "m4 runs a call written inside another call's arguments first, so each outer call stays open until the calls inside it finish. Written by hand, as in f(f(f(1))), each level is one more open call; a macro whose body calls itself inside its own arguments adds one more each time it runs, and GNU m4 never finishes it. The playground's m4 keeps at most 32 open.",
      fix: "Call the macros one after another, with each result in its own register or line, instead of inside one another's arguments. A macro that calls itself inside its arguments needs a body that does not name it.",
      styleSection: "m4 preprocessing",
    };
  }
  // The line pass stops a cycle after 32 rounds; GNU m4's order stops it at
  // its work budget or once expansions pile up.
  if (
    lower.includes("m4 recursion exceeded") ||
    lower.includes("for each macro call") ||
    lower.includes("m4 expansions nest more than")
  ) {
    return {
      what: "m4 kept rewriting the same text round after round, so a macro expands into something that expands back into it.",
      why: "Two defines that name each other (`define(a_r, b_r)` with `define(b_r, a_r)`) never stop expanding. The same shape appears by accident when one file is pasted after another and repeats a define: GNU m4 expands a define's FIRST argument too, so a second `define(fp, x29)` becomes `define(x29, x29)` and m4 on the course servers never terminates at all.",
      fix: "Give each alias one definition, in one place: keep the `define(fp, x29)` / `define(lr, x30)` block at the top of the combined program and delete the repeats the other files brought with them.",
      styleSection: "m4 preprocessing",
    };
  }
  if (lower.includes("unsupported section")) {
    return {
      what: "A .section directive names a section the playground does not lay out (only .text/.data/.rodata/.bss have addresses here).",
      why: "gcc -S output carries linker-metadata sections like `.comment` or `.init_array` that only matter to a real ELF linker; the dot-separated name means the message may show just the first word of it.",
      fix: "If the line is compiler metadata (`.comment`, `.init_array`), delete it: nothing references it. If you meant program data, use `.data` or `.section .rodata`.",
      styleSection: "section directives",
    };
  }
  return null;
}

const STYLE_GUIDE_URL = `${REPO_URL}/blob/main/docs/cpsc355-style-guide.md`;

/**
 * The editor's hover for an error line, as Monaco markdown: the raw message in
 * bold, then the explainer's teaching block when one matches. The raw message
 * is escaped, because GAS and ld quote names as `name' and markdown would pair
 * those backticks into the wrong code spans; its line breaks are kept so the
 * hover reads line for line like the alert under the editor.
 */
export function errorHoverMarkdown(message: string, card?: ReturnCard | null): string {
  // The four ranges are every ASCII punctuation mark, the set markdown lets a
  // backslash escape; a backslash before a line break keeps the break.
  const raw = message.replace(/[!-/:-@[-`{-~]/g, "\\$&").replace(/\n/g, "\\\n");
  const explanation = explainError(message, card);
  if (!explanation) return raw;
  return [
    `**${raw}**`,
    "",
    `*what:* ${explanation.what}`,
    "",
    `*why:* ${explanation.why}`,
    "",
    `*fix:* ${explanation.fix}`,
    // A student cannot open a repository path from the site, so the pointer is
    // a link to the guide's section; "general" has no section of its own.
    ...(explanation.styleSection === "general"
      ? []
      : ["", `*more:* [style guide, ${explanation.styleSection}](${STYLE_GUIDE_URL}#${explanation.styleSection.toLowerCase().replace(/ /g, "-")})`]),
  ].join("\n");
}
