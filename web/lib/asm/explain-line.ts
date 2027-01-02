/**
 * Turns one line of source into a plain-English gloss of the instruction the
 * CPU is on, and resolves m4 names. The decode strip is its one reader.
 */
import { lookupDoc } from "@/lib/asm/instruction-docs";
import { withoutComment } from "@/lib/asm/without-comment";

// No overlapping quantifiers, and it stops at the line end: an earlier shape
// backtracked in O(n^3) on an unclosed `define(` and froze the tab. Line-based
// matching also agrees with the emulator's m4 pass.
const DEFINE = /^[ \t]*define\([ \t]*`?([A-Za-z_]\w*)'?[ \t]*,([^)\n]*)\)[ \t]*(?:(?:dnl\b|\/\/|\/\*|[;#]).*)?$/gm;

/** Each `define(name, value)` of a program in its order, a comment after one
 *  and m4's quotes left out. */
export function definesIn(source: string): Array<[name: string, value: string]> {
  return Array.from(source.matchAll(DEFINE), ([, name, value]) => [name, value.replace(/`([^`'\n]*)'/g, "$1").trim()]);
}

/** What each m4 name stands for at the end of the source, so a gloss can show `score1_r = w19`. */
export const extractAliases = (source: string): Record<string, string> => Object.fromEntries(definesIn(source));

/** A line's instruction as it is written, and what it does in words. */
export interface LineInWords {
  code: string;
  meaning: string;
}

/**
 * One-line plain-English explanation of a single source line. Returns null for
 * blank, comment-only, and label-only lines so callers can fall back to a
 * prompt.
 */
export function describeLine(rawLine: string): LineInWords | null {
  if (!rawLine) return null;
  let line = withoutComment(rawLine).trim();
  if (!line) return null;
  // Strip a leading `label:` if present.
  const labelMatch = line.match(/^[A-Za-z_.$][\w.$]*\s*:\s*(.*)$/);
  if (labelMatch) line = labelMatch[1];
  if (!line) return null;
  const space = line.search(/\s/);
  const mnemonic = (space === -1 ? line : line.slice(0, space)).toUpperCase();
  const code = `${mnemonic.toLowerCase()} ${space === -1 ? "" : line.slice(space).trim().replace(/\s+/g, " ")}`.trim();

  const doc = lookupDoc(mnemonic);
  if (!doc) {
    // Directives, labels, and pseudo-ops fall through.
    return mnemonic.startsWith(".") ? { code, meaning: "A directive: it emits data, or controls where a section is laid out." } : null;
  }
  // The summaries are written for the hover card, which renders Markdown;
  // this gloss is plain text, where the code backticks would print raw.
  const meaning = doc.notImplemented ? "Not implemented in this emulator." : doc.summary.replace(/`/g, "").replace(/(?<![.!?])$/, ".");
  return { code, meaning };
}

/**
 * The ` (name = target, ...)` suffix for the aliases these operands use, in
 * the order the tokens appear. Empty when nothing resolves. Only the
 * substitutions are named: annotating the whole operand list would claim the
 * untouched literals are aliases too.
 */
export function aliasPairs(operands: string, aliases: Record<string, string>): string {
  const seen = new Set<string>();
  const pairs: string[] = [];
  for (const m of operands.matchAll(/\b[A-Za-z_]\w*\b/g)) {
    const name = m[0];
    const target = aliases[name];
    if (!target || target === name || seen.has(name)) continue;
    seen.add(name);
    pairs.push(`${name} = ${target}`);
  }
  return pairs.length ? ` (${pairs.join(", ")})` : "";
}
