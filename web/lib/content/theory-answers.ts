/**
 * Case and outer spaces do not count, except in a quoted character: 'a' and
 * 'A' are two numbers. The blanks, the predictions, and the
 * restore on a later visit all grade here, so a restored answer locks only
 * when it would still pass.
 */
export function typedAnswerIsRight(accepted: readonly string[], typed: string): boolean {
  const answer = plain(typed);
  return accepted.some((candidate) => plain(candidate) === answer);
}

function plain(text: string): string {
  return text.trim().replace(/'.'|[^']+/g, (part) => (part.startsWith("'") ? part : part.toLowerCase()));
}
