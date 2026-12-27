import { readsAsStatement, statementAt } from "@/lib/asm/statements";

// A `#` opens a comment only where a statement could start, since it marks a
// number after the first word.
const HASH = /^((?:[\s\w.$]*:)*\s*)#/;

/** The statements on a line, and how far into it they reach. */
function read(line: string): { statements: string[]; end: number } {
  const statements: string[] = [];
  let at = 0;
  for (;;) {
    const text = statementAt(line, at);
    const end = at + text.length;
    const hash = HASH.exec(text);
    if (hash) return { statements: [...statements, hash[1]], end: at + hash[1].length };
    if (at > 0 && text.trim() !== "" && !readsAsStatement(text)) return { statements, end: at - 1 };
    // A block comment that goes on to the next line stays with the code.
    if (line.startsWith("/*", end)) return { statements: [...statements, line.slice(at)], end: line.length };
    statements.push(text);
    if (line[end] !== ";") return { statements, end };
    at = end + 1;
  }
}

/**
 * A line without its comment, for every reader of a line. As the assembler
 * has it: `//` opens one anywhere outside a string or a character, `#` where
 * a statement could start, and `;` where what follows it is no statement.
 */
export const withoutComment = (line: string): string => line.slice(0, read(line).end);

/** The statements on a line, for a reader that takes one at a time. */
export const statementsOn = (line: string): string[] => read(line).statements;
