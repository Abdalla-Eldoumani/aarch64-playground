const LITERAL_OR_COMMENT = /"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)'?|\/\/|[;#]/g;

/**
 * A line without its comment, for every reader of a line. As the assembler
 * has it: `//` and `;` open one anywhere outside a string or a character, and
 * `#` only where nothing but labels stands before it, since it marks a number
 * after that.
 */
export function withoutComment(line: string): string {
  for (const mark of line.matchAll(LITERAL_OR_COMMENT)) {
    if (/["']/.test(mark[0][0])) continue;
    const before = line.slice(0, mark.index);
    const code = before.trimEnd();
    if (mark[0] !== "#" || code === "" || code.endsWith(":")) return before;
  }
  return line;
}
