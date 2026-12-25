import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { errorHoverMarkdown, explainError } from "@/lib/asm/error-explain";
import { serverLast } from "@/lib/emulator/mistake";

// The messages a broken program really produces are fed to the explainer
// from the node emulator in error-explain.playground.test.ts. What stays
// here are the inputs no quick program reaches (a store fault, a 1 MiB
// string, the 10-million-step ceiling), and the refusals whose record says
// it all, which must fall through.

const nodeRequire = createRequire(import.meta.url);
const { Emulator } = nodeRequire(
  path.join(process.cwd(), "lib/wasm-node/aarch64_emulator.js"),
) as typeof import("@/lib/wasm-node/aarch64_emulator");

/** What a student reads for one line of main that does not build. */
function refusal(line: string): string {
  const source = `        .text\n        .global main\nmain:   ${line}\n        ret\n`;
  return serverLast((new Emulator().assemble_and_load(source) as { error: string }).error);
}

describe("explainError", () => {
  it("recognizes memory faults and distinguishes read from write", () => {
    const r = explainError(
      "memory fault: the program tried to read 0x0000000000000010, which no section covers. The first register inside the brackets, or a pointer given to the call, holds no address: usually an `ldr xN, label` lost its `=` (it loads the value stored at the label), or a `mov` was written where `ldr xN, =label` was meant",
    );
    const w = explainError(
      "memory fault: the program tried to write 0x00000000ffff0000, which no section covers. The first register inside the brackets, or a pointer given to the call, holds no address: usually an `ldr xN, label` lost its `=` (it loads the value stored at the label), or a `mov` was written where `ldr xN, =label` was meant",
    );
    expect(r).not.toBeNull();
    expect(w).not.toBeNull();
    expect(r!.what.toLowerCase()).toContain("read");
    expect(w!.what.toLowerCase()).toContain("write");
    expect(r!.styleSection).toBe("addressing modes");
    // `ldr x19, arr` loads the first element, not its address: a cause as
    // common as the mov slip, so both hints name it.
    expect(r!.why).toContain("`ldr xN, label` written without its `=`");
    const page = explainError(
      "stopped: tried to read address 0x10, which is not part of any program section (the servers kill this with a segmentation fault)",
    );
    expect(page!.why).toContain("an `ldr xN, label` missing its `=`");
  });

  it("tells a wiped register from a missing `=`", () => {
    const card = { event: "register 9 read at 4194304", text: "Line 6 reads x9, but the printf call on line 5 overwrote it.", cause: "wiped" as const };
    const e = explainError(`memory fault: the program tried to read 0xdeadbeefdeadbeef, which no section covers. ${card.text}`, card);
    expect(e!.why).toBe(card.text);
    expect(e!.fix).toContain("x19 to x28");
    expect(e!.fix).not.toContain("label");
  });

  it("offers every supported mnemonic one edit away, whatever the case", () => {
    // Of those one edit away, the ones the line builds with: ldrb takes no x.
    expect(refusal("LDRR w0, [x1]")).toContain("Did you mean `ldr`, `ldrb` or `ldrh`?");
    expect(refusal("LDRR x0, [x1]")).toContain("Did you mean `ldr`?");
    expect(refusal("ldrsww x0, [x1]")).toContain("Did you mean `ldrsw`?");
    expect(refusal("bal main")).toContain("Did you mean `b`?");
    expect(explainError(refusal("bal main"))).toBeNull();
  });

  it("leaves a mnemonic nothing resembles to the message's own hint", () => {
    const message = refusal("frobnicate x0");
    expect(message).toContain("Check the spelling, or look it up in the instruction reference.");
    expect(message).not.toContain("Did you mean");
    expect(explainError(message)).toBeNull();
  });

  it("explains an unterminated C string via .asciz", () => {
    const e = explainError(
      "strlen: the string at 0x600000 has no terminating zero byte within 1 MiB. Declare strings with .asciz or .string (not .ascii), and check nothing wrote over the terminator",
    );
    expect(e).not.toBeNull();
    expect(e!.fix).toContain(".asciz");
  });

  it("recognizes an undefined symbol with its line prefix and in the watch evaluator's words", () => {
    // Both name the symbol themselves, so no block goes under them.
    const message = refusal("mov x0, score_1_r");
    expect(message).toMatch(/^There is no `score_1_r` in this program\./);
    expect(explainError(`line 3: ${message}`)).toBeNull();
    expect(explainError("unknown symbol score_1_r")).toBeNull();
  });

  it("reads past the line the run row puts in front of a message", () => {
    const fault =
      "memory fault: the program tried to read 0x0000000000000010, which no section covers";
    expect(explainError(`line 19: ${fault}`)!.styleSection).toBe("addressing modes");
    expect(explainError(`cube.s line 3: ${fault}`)!.styleSection).toBe("addressing modes");
    expect(explainError("line 4: unsupported m4 construct: ifdef")!.styleSection).toBe("m4 preprocessing");
  });

  it("recognizes a \\x escape with no hex digits", () => {
    // GNU as reads it as a zero byte, so the line builds.
    const source = '        .data\nmsg:    .string "a\\x"\n        .text\n        .global main\nmain:   ret\n';
    expect(new Emulator().assemble_and_load(source)).toMatchObject({ success: true });
  });

  it("explains the step ceiling as a runaway loop or an unsaved lr", () => {
    // The unsaved-lr case: greet calls printf without saving lr, so it
    // returns into itself. On csarm the same program never stops.
    const e = explainError(
      "stopped after 10 million steps, which is the playground's ceiling. The usual cause is a loop whose exit condition never becomes true: check that the counter is actually changing, and that the branch condition is the one you meant (b.le against b.lt, b.ne against b.eq)",
    );
    expect(e).not.toBeNull();
    expect(e!.why).toContain("x30");
    expect(e!.fix.toLowerCase()).toContain("ctrl+c");
  });

  it("returns null when no tailored block exists, so the raw message renders", () => {
    // The emulator's own wording carries the remedy in these cases, so
    // there is no generic fallback.
    expect(explainError("nope, just nope")).toBeNull();
    expect(explainError("empty value in this list: remove the extra comma")).toBeNull();
    expect(explainError(refusal("nop\n        .wrod 5"))).toBeNull();
    // Nor does a line under a directive's refusal need a second reading of it.
    expect(
      explainError("junk at end of line, first unrecognized character is `h'\nexpected text in double quotes, as in `.string \"hi\"`"),
    ).toBeNull();
    expect(
      explainError("missing name\nwrite the section's name, then its flags in quotes if it has any, as in `.section .rodata, \"a\"`"),
    ).toBeNull();
  });
});

describe("errorHoverMarkdown", () => {
  // Reads a markdown line back the way the renderer does: an escaped mark or
  // an escaped line break stands for itself.
  const unescape = (md: string) => md.replace(/\\(\n|[!-/:-@[-`{-~])/g, "$1");
  const unescapedBacktick = /(^|[^\\])`/;

  it("escapes the backticks of GAS's quoting so no code span swallows the message", () => {
    const message = "the program jumped to 0x8, where there is no code. Usually `ret'\nSegmentation fault, the playground's ceiling";
    const md = errorHoverMarkdown(message);
    const [bold, ...rest] = md.split("\n\n");
    expect(bold).toContain("Usually \\`ret\\'\\\nSegmentation fault\\,");
    expect(bold).not.toMatch(unescapedBacktick);
    expect(unescape(bold.slice(2, -2))).toBe(message);
    // The teaching block after it keeps its own code spans.
    expect(rest.join("\n")).toContain("so its `ret` jumps back into the middle of itself");
  });

  it("links the matching style guide section, and none for a general error", () => {
    const argv = errorHoverMarkdown("the arguments do not fit in the page the playground reserves for argv");
    expect(argv).toContain(
      "*more:* [style guide, C library and system calls](https://github.com/Abdalla-Eldoumani/aarch64-playground/blob/main/docs/cpsc355-style-guide.md#c-library-and-system-calls)",
    );
    const general = errorHoverMarkdown("execution ran past the last instruction");
    expect(general).toContain("*fix:*");
    expect(general).not.toContain("*more:*");
  });

  it("escapes GAS's quoting when the explainer has nothing to add", () => {
    const message = "unknown mnemonic `frobnicate' -- `frobnicate x0'";
    const md = errorHoverMarkdown(message);
    expect(md).not.toMatch(unescapedBacktick);
    expect(unescape(md)).toBe(message);
  });
});
