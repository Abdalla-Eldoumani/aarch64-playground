"use client";

import { useMemo } from "react";
import { aliasPairs, describeLine, extractAliases } from "@/lib/asm/explain-line";
import { REGISTER_RE } from "@/lib/asm/highlight-arm64";
import { decodeFields, type DecodedField } from "@/lib/emulator/decode-fields";

export interface DecodeStripProps {
  /** Full source text, so the line the CPU is on can be extracted. */
  source: string;
  /** 1-based line of the instruction that runs next, or null. */
  currentLine: number | null;
  /** What the student calls that line: "line 12", with its file where it is in a helper. */
  place?: string | null;
  /** The machine word at the program counter, as "0x…" hex, or null before assembly. */
  encodingHex?: string | null;
  /** Set while the pc is inside a libc call, whose code the student did not
   *  write; `waiting` means the call is blocked on a read. */
  externalCall?: { name: string; waiting: boolean } | null;
  /**
   * Whether a program is in the machine. The cold prompt belongs to the
   * empty state only: mid-session, an address the gloss cannot describe gets
   * nothing rather than "step the program", which reads as a broken step.
   */
  sessionStarted?: boolean;
  /** How the program ended, once it has: no line runs next. */
  ended?: string | null;
}

/** Under five bits there is no room for a name, which is then in the tooltip alone. */
const NAMED_FROM = 5;
/** What the assembler reached with an offset: the line names it. */
const REACHED = /^imm(14|19|26)$/;
/** Parts that say how wide the operands are, or something of the line itself. */
const SAYS_MORE = /^(sf|size|cond|option|opcode)$/;

interface Part {
  fields: DecodedField[];
  /** Its highest bit. */
  from: number;
}

/** The word's parts, with the neighbours that only choose the instruction in one. */
function partsOf(fields: readonly DecodedField[]): Part[] {
  const parts: Part[] = [];
  let from = 31;
  let chooses = false;
  for (const field of fields) {
    // At the top, opc is the width of what a load or a store moves.
    const choosesToo = field.kind === "opcode" && !SAYS_MORE.test(field.label) && !(from === 31 && field.label === "opc");
    if (chooses && choosesToo) parts.at(-1)!.fields.push(field);
    else parts.push({ fields: [field], from });
    chooses = choosesToo;
    from -= field.bits;
  }
  return parts;
}

/**
 * The instruction under the pc, which is the one the next step runs: its line,
 * its 32 bits cut where the manual cuts them, and what it does. An unrecognized
 * word stays one field so the strip never invents structure; inside a libc call
 * the word is not the student's code, so words about the call replace both.
 */
export function DecodeStrip({
  source,
  currentLine,
  place = null,
  encodingHex = null,
  externalCall = null,
  sessionStarted = false,
  ended = null,
}: DecodeStripProps) {
  const aliases = useMemo(() => extractAliases(source), [source]);
  const decoded = useMemo(() => {
    const word = Number.parseInt(encodingHex ?? "", 16);
    return Number.isFinite(word) ? decodeFields(word) : null;
  }, [encodingHex]);
  const line = useMemo(
    () => (currentLine == null ? null : describeLine(source.split("\n")[currentLine - 1] ?? "")),
    [source, currentLine],
  );

  if (ended) {
    return (
      <div role="group" aria-label="next instruction" className="next-step next-ended">
        <p className="next-place">The program has ended</p>
        <p className="next-line">{ended}</p>
      </div>
    );
  }

  // The fields name each register operand, so the line under them leaves out
  // the m4 names that stand for registers. The fields are an image to a screen
  // reader, so those stay in words for it.
  const areNamed = decoded !== null && decoded.fields.length > 1;
  const names = line ? aliasPairs(line.code, aliases) : "";
  const constants = Object.fromEntries(Object.entries(aliases).filter(([, value]) => !REGISTER_RE.test(value)));
  const shown = line && areNamed ? aliasPairs(line.code, constants) : names;

  return (
    <div role="group" aria-label="next instruction" className="next-step">
      <p className="next-place">{currentLine == null ? "Next instruction" : `Next, ${place ?? `line ${currentLine}`}`}</p>
      {decoded && !externalCall && <span className="font-listing text-value">{encodingHex}</span>}
      {externalCall ? (
        <div className="col-span-full">
          <p className="next-line">{externalCall.name}</p>
          <p className="text-button font-semibold">external call, handled by the runtime</p>
          <p className="text-code">
            {externalCall.waiting
              ? // Its name is there already, so this has the one fact that is
                // missing: where the input goes.
                "waiting for input in the console"
              : `${externalCall.name} runs inside the interpreter, not in your program; it finishes and returns on a later step`}
          </p>
        </div>
      ) : (
        <>
          {line && (
            <code className="next-line" title={line.code}>
              {line.code}
            </code>
          )}
          {decoded && (
            <div className="next-word" role="img" aria-label={`instruction encoding ${encodingHex}`}>
              {partsOf(decoded.fields).map((part) => (
                <Bits
                  key={part.from}
                  {...part}
                  isWritten={part.fields[0] === decoded.fields[decoded.destIndex ?? -1]}
                  reached={line?.code.split(/[\s,]+/).at(-1)}
                />
              ))}
            </div>
          )}
          {line ? (
            <p className="next-meaning">
              {line.meaning}
              {shown}
              {shown !== names && <span className="sr-only">{names}</span>}
            </p>
          ) : (
            !sessionStarted && <p className="next-meaning">Step the program to see the next instruction.</p>
          )}
        </>
      )}
    </div>
  );
}

interface BitsProps extends Part {
  /** The register this instruction writes: its edge is dashed until it has. */
  isWritten: boolean;
  /** The label that a branch's or a literal's offset stands for. */
  reached?: string;
}

function Bits({ fields, from, isWritten, reached }: BitsProps) {
  const [{ label, kind, meaning: says }] = fields;
  const isJoined = fields.length > 1;
  const value = fields.map((field) => field.value).join("");
  const bits = value.length;
  // A part that is the same in every such instruction is called by its bits.
  const name = isJoined || /^[01]+$/.test(label) ? "op" : label;
  const meaning = isJoined
    ? fields.map((field) => `${field.label} ${field.value}${field.meaning ? ` (${field.meaning})` : ""}`.replace(/^([01]+) \1$/, "$1")).join(", ")
    : (says ?? (REACHED.test(label) ? reached : undefined));
  const where = bits === 1 ? `bit ${from}` : `bits ${from} to ${from - bits + 1}`;
  return (
    <span
      title={`${name}, ${where}${meaning ? `: ${meaning}` : ""}${isWritten ? ", which this instruction writes" : ""}`}
      data-says={kind === "register" || kind === "immediate" || undefined}
      data-written={isWritten || undefined}
    >
      <b>{value}</b>
      {bits >= NAMED_FROM && (
        <i>
          {name} {meaning && !isJoined && <em>{meaning}</em>}
        </i>
      )}
    </span>
  );
}
