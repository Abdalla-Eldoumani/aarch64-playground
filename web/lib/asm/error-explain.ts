/**
 * Turns an assembler or runtime error into a teaching block (what, why, fix,
 * and a style-guide section). Assemble errors arrive without their
 * "X error at line N:" prefix, so every check matches a substring of the inner
 * message; the prefix regex below only serves a message that still has it.
 */
import { ARM64_MNEMONIC_NAMES } from "@/lib/asm/mnemonics";
import { REPO_URL } from "@/lib/content/site";
import type { ReturnCard } from "@/lib/emulator/frame-cards";

export type StyleSection =
  | "m4 preprocessing"
  | "section directives"
  | "addressing modes"
  | "literal pool"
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

/**
 * Returns null if the message doesn't match a known variant; the caller
 * falls back to rendering the raw error text. We pattern-match on the
 * inner detail (after the "X error at line N:" prefix) when available so
 * the same teaching block fires whether the error came from
 * assembler/parser/lexer/linker or m4.
 */
export function explainError(located: string, card?: ReturnCard | null): ErrorExplanation | null {
  // The run row leads with where the error is ("line 12: ", "cube.s line 3: "),
  // which the checks below would read as part of the message.
  const message = located.replace(/^(?:\S+ )?line \d+: /, "");
  const lower = message.toLowerCase();

  // Whole-message variants come first; assembler / parser / preprocess /
  // link errors then dispatch on the inner detail.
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
      why: "Execution usually got here by branching somewhere that holds data, not code: a branch to a data label, a `br` through a register holding the wrong address, or a return address that was overwritten on the stack. (An instruction from an extension the playground does not implement reports this too.)",
      fix: "Check where the shown address falls: if it is in .data/.rodata, find the branch that took you there; if it is in .text, compare the mnemonic against the instruction reference.",
      styleSection: "general",
    };
  }
  if (lower.startsWith("memory fault")) {
    const isWrite = lower.includes("write");
    return {
      what: `The CPU tried to ${isWrite ? "write to" : "read from"} an address that is not mapped (no .text/.data/.rodata/.bss/.stack page covers it).`,
      why: "Most often a base register holds a value rather than an address: `ldr xN, label` written without its `=` loads what is stored at the label, and a `mov` where `ldr xN, =label` was meant leaves a small number.",
      fix: "Watch the base register in the watch panel. If it holds a number from your data or a small number (0..255), add the missing `=` or replace the `mov` with `ldr xN, =label`; if it is near 0xFFFF_0000, it points at the playground's C library code, which a program reaches only by calling it (`bl printf` and friends).",
      styleSection: "addressing modes",
    };
  }
  if (
    lower.includes("is not a register") ||
    lower.includes("is not a floating-point register")
  ) {
    return {
      what: "An instruction referenced a register index its class does not have: x and w stop at 30, the SIMD&FP names at 31.",
      why: "Almost always a typo (W32 instead of W3, X31 instead of XZR or SP, V32 instead of V3) or a stale operand left over from refactoring.",
      fix: "Re-read the operand and check the register class: general-purpose registers are x0-x30 plus xzr and sp; the SIMD&FP file is 32 entries seen at six widths, b0-b31, h0-h31, s0-s31, d0-d31, q0-q31 and v0-v31, where a v name carries an arrangement (v0.16b, v0.8h, v0.4s, v0.2d and the 64-bit 8b/4h/2s/1d) or one lane (v0.b[15], v0.s[3]). The course writes s and d. The assembler accepts both upper and lower case.",
      styleSection: "naming conventions",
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
  if (lower.includes("undefined reference to `main'")) {
    // The message names what is missing and the line that fixes it; `fix`
    // adds the one thing it does not say.
    return {
      what: "The program has no global `main`, so there is no instruction to begin at.",
      why: "gcc links a startup file whose code calls `main`, and a label is only visible outside its own file when `.global` names it. A file of helper functions is meant to be assembled beside the file that has main.",
      fix: "Keep the entry called main even if you have seen `_start` elsewhere: gcc supplies `_start` from its own startup file, so a source that defines its own fails on the servers with multiple definition of '_start'.",
      styleSection: "general",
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

  // GAS's own line, which the emulator repeats: unknown mnemonic `mvo' -- `mvo w0,0'.
  // The guesses live here rather than in the emulator because the name table
  // would cost the wasm about 2 KB compressed.
  const unknownMnemonic = message.match(/unknown mnemonic `([^'\s]+)'/);
  if (unknownMnemonic) {
    const guesses = nearestMnemonics(unknownMnemonic[1]).map((g) => `\`${g}\``);
    // Nothing close: the message's own hint (spelling, or not implemented) stands.
    if (guesses.length === 0) return null;
    const last = guesses.pop();
    return {
      what: `\`${unknownMnemonic[1]}\` is not an instruction the assembler knows.`,
      why: "It is a few letters away from a real mnemonic, which is what a typo looks like.",
      fix: `did you mean ${guesses.length > 0 ? `${guesses.join(", ")} or ${last}` : last}?`,
      styleSection: "general",
    };
  }

  // Wrapped variants: pull out the inner reason.
  const inner = message.match(/^(?:assembly|preprocess|parse|link) error at line \d+: (.*)$/i);
  const detail = inner ? inner[1].toLowerCase() : lower;

  // GAS's own refusal of a movi or fcmp operand, with the emulator's advice
  // on the line below it; the generic immediate and operand advice further
  // down would contradict that line.
  if (/^immediate (value out of range|zero expected)\b.* at operand \d+ -- `/.test(detail)) return null;

  if (detail.includes("unsupported m4 construct")) {
    return {
      what: "m4 reached a construct the playground's m4 does not run; the message names it.",
      why: "The playground's m4 runs define, undefine and macros with arguments line by line, and refuses ifdef, ifelse and forloop there. A program that uses dnl, divert, undivert, divnum, changecom or a backtick, and that the line-by-line pass refuses or leaves with divert, undivert, divnum, changecom or changequote where an instruction goes, runs in GNU m4's order, which runs dnl, divert (to 0 or a negative number), divnum, changecom and quotes, and refuses the other GNU m4 builtins (ifdef, ifelse, include, changequote, eval, undivert and the rest) and numbered diversions such as divert(1), rather than give a program a meaning the course servers would not.",
      fix: "Expand an ifdef, ifelse or forloop into plain code. include is not supported: copy the included file's lines into this file where the include was. Write quotes as `text' instead of calling changequote, and put a numbered diversion's text where it should appear.",
      styleSection: "m4 preprocessing",
    };
  }
  if (detail.includes("opens an m4 quote that no")) {
    return {
      what: "m4 read a backtick as the start of a quote, and no closing quote (') follows it before the end of the file.",
      why: "GNU m4 on the course servers reads a backtick anywhere in the file, in a // comment or a string too, as an opening quote and takes everything after it as quoted text up to its closing '. With none, it stops with `end of file in string`.",
      fix: "Close the quote with ', or write a plain quote in comments and strings instead of a backtick.",
      styleSection: "m4 preprocessing",
    };
  }
  if (detail.includes("m4 comment runs to the end of the file")) {
    return {
      what: "An m4 comment runs to the end of the file without closing.",
      why: "To GNU m4 a # starts a comment that ends at the next newline, or at the end string changecom set. A file whose last line is a # comment with no newline after it, or a changecom comment left open, makes it stop with `end of file in comment`.",
      fix: "End the file with a newline, or close the comment with the string changecom was given.",
      styleSection: "m4 preprocessing",
    };
  }
  if (detail.includes("arguments run to the end of the file")) {
    return {
      what: "A macro call's ( has no ) before the end of the file.",
      why: "GNU m4 collects a macro's arguments, across lines, up to the ) that closes its (. With none, it reads to the end of the file and stops with `end of file in argument list`.",
      fix: "Close the call with `)`. Quote a ( that follows a macro's name and is meant as text: `('.",
      styleSection: "m4 preprocessing",
    };
  }
  if (detail.includes("m4 macro calls nest more than")) {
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
    detail.includes("m4 recursion exceeded") ||
    detail.includes("for each macro call") ||
    detail.includes("m4 expansions nest more than")
  ) {
    return {
      what: "m4 kept rewriting the same text round after round, so a macro expands into something that expands back into it.",
      why: "Two defines that name each other (`define(a_r, b_r)` with `define(b_r, a_r)`) never stop expanding. The same shape appears by accident when one file is pasted after another and repeats a define: GNU m4 expands a define's FIRST argument too, so a second `define(fp, x29)` becomes `define(x29, x29)` and m4 on the course servers never terminates at all.",
      fix: "Give each alias one definition, in one place: keep the `define(fp, x29)` / `define(lr, x30)` block at the top of the combined program and delete the repeats the other files brought with them.",
      styleSection: "m4 preprocessing",
    };
  }
  // ld's own line leads when a branch, `ldr =`, or data slot names the
  // label; the evaluator's wording covers immediates and equates.
  if (
    detail.includes("undefined reference to") ||
    detail.includes("is not defined anywhere in this program") ||
    detail.includes("unknown symbol") ||
    detail.includes("undefined symbol")
  ) {
    return {
      what: "A label or alias used in this expression is not defined anywhere in the source.",
      why: "Either a typo (the alias was defined as `score1_r` but used as `score_1_r`) or a section ordering issue where a forward reference points at code never reached by the assembler.",
      fix: "Search the source for the exact identifier; m4 substitution is whole-token and case-sensitive. For numeric constants, prefer `name = expr` over `define()` so the linker can work out the value. The libc math names go the other way: `pow`, `sqrt`, `sin`, `cos`, `tan`, `log` and `exp` resolve here, but on the course servers `gcc` only links them with `-lm` on the command line.",
      styleSection: "naming conventions",
    };
  }
  if (detail.includes("immediate") && detail.includes("range")) {
    return {
      what: "An immediate value did not fit in the bit field of the instruction encoding.",
      why: "AArch64 movz/movk encode 16 bits at a time, so a larger constant is built in 16-bit pieces with shifts. Branch offsets have limits too (BL has 26 bits, B.cond 19, CBZ 19).",
      fix: "Use `ldr xN, =value` for any immediate that doesn't fit, or split into a movz + movk pair. The linker's literal pool keeps the value in .text right after the program.",
      styleSection: "literal pool",
    };
  }
  if (detail.includes("unbalanced") && detail.includes("bracket")) {
    return {
      what: "An addressing-mode bracket `[...]` did not close.",
      why: "The assembler counts `[` and `]` to find the inner operand list. A missing `]` or an extra `[` inside an expression both throw off the count.",
      fix: "Count brackets across the offending line; pre-indexed forms end with `]!`, post-indexed forms close `]` then comma-separate the immediate.",
      styleSection: "addressing modes",
    };
  }
  // A number where a register goes: the line above has nothing to do with it.
  const numberForRegister = message.match(/expected a register here, got `(#?-?\d[^`]*)`/);
  if (numberForRegister) {
    return {
      what: "This operand has to be a register, and the line puts a number there.",
      why: "Not every instruction has a form that takes a constant: `add` and `sub` do, but `mul`, `sdiv` and `udiv` read registers only, and a store writes the value of a register.",
      fix: `\`mul\`, \`sdiv\`, \`udiv\` and the stores take registers only here: put the number in a spare register first (\`mov x9, ${numberForRegister[1]}\`), then name that register.`,
      styleSection: "general",
    };
  }
  if (detail.includes("expected") && (detail.includes("register") || detail.includes("operand"))) {
    return {
      what: "The assembler reached an operand slot expecting a register or constant and saw something else (often a directive name or a stray character).",
      why: "The assembler reads line by line; if the previous line is missing a separator, the next name gets read as the operand.",
      fix: "Re-check the line above the reported one for a missing comma, label colon, or directive opener like `.word`.",
      styleSection: "general",
    };
  }
  // The unknown-directive message names the whole set the parser accepts,
  // so there is nothing to add; it is caught here only because that list
  // contains `.section` and would otherwise fall into the block below.
  if (detail.includes("unknown directive")) {
    return null;
  }
  if (detail.includes("unsupported section")) {
    return {
      what: "A .section directive names a section the playground does not lay out (only .text/.data/.rodata/.bss have addresses here).",
      why: "gcc -S output carries linker-metadata sections like `.comment` or `.init_array` that only matter to a real ELF linker; the dot-separated name means the message may show just the first word of it.",
      fix: "If the line is compiler metadata (`.comment`, `.init_array`), delete it: nothing references it. If you meant program data, use the plain `.data` or `.rodata` directive.",
      styleSection: "section directives",
    };
  }
  if (detail.includes("section") && detail.includes("directive")) {
    return {
      what: "A section directive was used in a position the assembler does not accept.",
      why: "The playground recognizes only the section directives the course uses (.text, .data, .rodata, .bss, .section). Other forms surface as unknown directives.",
      fix: "If you see a `.section .data.rel.ro,...` or similar, replace it with the plain `.data` (or `.rodata`) variant from the style guide.",
      styleSection: "section directives",
    };
  }
  if (detail.includes("unterminated string literal")) {
    return {
      what: "A string literal opened on this line but never closed: no ending double-quote before the line ended.",
      why: "Strings cannot span lines, exactly like the real assembler. A newline you meant to PRINT must be written as the two characters \\n inside the quotes, not typed as a real line break.",
      fix: 'Close the string on the same line it opens, and write escapes for control characters: `.string "Hello\\n"`. If the string looks closed, check for a stray unescaped `"` earlier in the line.',
      styleSection: "naming conventions",
    };
  }
  if (detail.includes("all s or all d")) {
    return {
      what: "One floating-point instruction mixed an S register with a D register.",
      why: "The register width picks the instruction's precision, so every operand must agree: fadd s0, s1, s2 is single, fadd d0, d1, d2 is double, and a mix has no encoding.",
      fix: "Make all the operands the same width, or convert first: `fcvt d0, s0` widens a float to a double, `fcvt s0, d0` narrows.",
      styleSection: "general",
    };
  }
  if (detail.includes("converts between widths")) {
    return {
      what: "fcvt was given two registers of the same width; it only encodes a change of width.",
      why: "fcvt is the S<->D precision converter: one operand names the source width, the other the destination. Same-width fcvt has no encoding.",
      fix: "For a same-width copy use `fmov d0, d1` (or `fmov s0, s1`). To change precision, pair one S with one D: `fcvt d0, s1` widens, `fcvt s0, d1` narrows.",
      styleSection: "general",
    };
  }
  if (detail.includes("fmov") && detail.includes("8-bit float immediate")) {
    return {
      what: "The float constant does not fit FMOV's tiny 8-bit immediate encoding.",
      why: "FMOV can only encode a power-of-two multiple of 1.0 through 1.9375 (values like 0.5, 1.0, 2.0, 5.0, 9.0). Most decimals, 0.0 included, have no 8-bit form.",
      fix: "Put the constant in the data section (`pi: .double 3.14159` or `half: .float 0.5`) and load it: `ldr x9, =pi` then `ldr d0, [x9]`.",
      styleSection: "literal pool",
    };
  }
  if (
    detail.includes("unknown escape") ||
    detail.includes("dangling backslash") ||
    (detail.includes("escape") && (detail.includes("invalid") || detail.includes("incomplete")))
  ) {
    // m4 runs first and knows nothing about strings, so a one-letter define
    // can rewrite the letter after a backslash.
    return {
      what: "The assembler stopped at a backslash in a string or character literal.",
      why: "A backslash escapes the character after it: `\\n` is a newline, `\\t` a tab, `\\\"` a double quote and `\\\\` one backslash. A backslash at the very end of a literal has nothing to escape.",
      fix: "To print a backslash, write two (`\\\\`). m4 also replaces a define's name inside strings, so a one-letter name changes the letter after a backslash: with `define(n, w19)`, `\\n` reaches the assembler as `\\w19`. Give such a define a longer name (`n_r` for `n`).",
      styleSection: "naming conventions",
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

/**
 * The supported mnemonics nearest to a misspelled one: every name at the
 * smallest edit distance found, at most three, in the reference's order. A
 * swap of two neighbouring letters counts as one edit (`mvo` is one swap from
 * `mov`). Words of three letters or fewer take one edit only, since two edits
 * reach a dozen real mnemonics from almost any three letters.
 */
function nearestMnemonics(word: string): string[] {
  const w = word.toLowerCase();
  const limit = w.length <= 3 ? 1 : 2;
  let best = limit + 1;
  let found: string[] = [];
  for (const name of ARM64_MNEMONIC_NAMES) {
    // A length gap past the limit already rules a name out.
    if (Math.abs(name.length - w.length) > limit) continue;
    const d = editDistance(w, name);
    if (d < best) {
      best = d;
      found = [name];
    } else if (d === best) {
      found.push(name);
    }
  }
  return found.slice(0, 3);
}

/** Optimal string alignment distance: insert, delete, substitute, or swap two neighbours, one each. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}
