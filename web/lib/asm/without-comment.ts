// In order: a `#` comment, with the labels before it; a string or a character,
// which may hold any of the marks; a `//` or `;` comment.
const LABELS_LITERAL_OR_COMMENT = /^((?:[\s\w.$]*:)*\s*)#.*|("(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)'?)|(?:\/\/|;).*/g;

/**
 * A line without its comment, for every reader of a line. As the assembler
 * has it: `//` and `;` open one anywhere outside a string or a character, and
 * `#` only where nothing but labels stands before it, since it marks a number
 * after that.
 */
export const withoutComment = (line: string): string => line.replace(LABELS_LITERAL_OR_COMMENT, "$1$2");
