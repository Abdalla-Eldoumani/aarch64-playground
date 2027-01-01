/**
 * The words of calls: into the program's own functions and back, to the C
 * library, and to the system. A library call is one step with all its work in
 * it, so what it printed, read or answered is its sentence.
 */

import { escaped } from "@/lib/emulator/call-cards";
import { recordedStep } from "@/lib/emulator/recording";
import { LR, registerOf, SP, V0, type ProgramText, type Register } from "@/lib/run-words/program";
import { bytes, destinations, LONGEST_SENTENCE, type Pattern, type Step, type StepWords } from "@/lib/run-words/step";
import type { RunTrace } from "@/lib/run-words/trace";
import {
  about,
  character,
  float,
  floatOf,
  hex,
  MINUS,
  number,
  printed,
  quoted,
  readingOf,
  type Reading,
} from "@/lib/run-words/values";

const X0: Register = { number: 0, bits: 64, lanes: null };
const W0: Register = { number: 0, bits: 32, lanes: null };
const D0: Register = { number: V0, bits: 64, lanes: null };

const say = (sentence: string): StepWords => ({ sentence, label: "" });

// The program's own functions.

interface Signature {
  /** The argument registers it reads before it writes them, as it names them first: the ones it is given. */
  given: Register[];
  /** The register its last lines leave an answer in; null when they end in a call. */
  answer: Register | null;
  /** By register, x0 or d0: whether a caller reads what it leaves there. */
  isRead: Map<number, boolean>;
}

const signatures = new WeakMap<ProgramText, Map<string, Signature>>();

/** What a function of the program takes and gives, read off its lines from the top. */
function signatureOf(text: ProgramText, name: string): Signature {
  let known = signatures.get(text);
  if (!known) signatures.set(text, (known = new Map()));
  let signature = known.get(name);
  if (!signature) known.set(name, (signature = readSignature(text, name)));
  return signature;
}

function readSignature(text: ProgramText, name: string): Signature {
  const written = new Set<number>();
  const given = new Map<number, Register>();
  let [hasCalled, answer] = [false, null as Register | null];
  for (const line of text.linesOf(name)) {
    const { op, operands } = text.instruction(line) ?? { op: "", operands: [] };
    if (/^(?:bl|blr|svc)$/.test(op)) [hasCalled, answer] = [true, null];
    const to = destinations(op);
    // Past a call the argument registers hold something else.
    for (const register of hasCalled ? [] : operands.slice(to).flatMap((each) => registersIn(each.text))) {
      const { number } = register;
      const isArgument = number !== null && (number < 8 || (number >= V0 && number < V0 + 8));
      if (isArgument && !written.has(number) && !given.has(number)) given.set(number, register);
    }
    for (const { register } of operands.slice(0, to)) {
      if (register?.number == null) continue;
      written.add(register.number);
      if (register.number === X0.number || register.number === D0.number) answer = register;
    }
  }
  return { given: [...given.values()].sort((a, b) => a.number! - b.number!), answer, isRead: new Map() };
}

const registersIn = (text: string) => (text.match(/(?<![\w.$'])[a-z]+\d+(?![\w.$'])/gi) ?? []).map(registerOf).filter((each) => each !== null);

/** A register as the assembler spells it. */
const spelled = ({ number, bits }: Register) => (number! > SP ? `${bits === 32 ? "s" : "d"}${number! - V0}` : `${bits === 32 ? "w" : "x"}${number}`);

/** `calls tri with w0 = 3; it will come back to line 33`. */
export const call: Pattern = (step) => {
  const { run, i } = step;
  const library = step.callee();
  if (library !== null) return libraryCall(step, library);
  // A function may have a register's name, as `bl b1`.
  const target = step.op === "blr" ? step.register(0) : null;
  const at = target?.number != null ? run.held(target.number, i) : 0n;
  const name = target ? (run.functionAt(Number(at)) ?? `the function at ${hex(at)}`) : step.name(0);
  const back = run.text.program.lineLabel(run.recording.pcs[i] + 4);
  const tail = back ? `; it will come back to ${back}` : "";
  const given = signatureOf(run.text, name).given.map((register) => {
    const { text } = floatOf(run, register, i) ?? readingOf(run, register, i);
    return `${run.nameOf(register.number!, register.bits, run.line(i)) ?? spelled(register)} = ${text}`;
  });
  // What it is given comes before where it comes back to, and the first of many before the rest.
  for (let most = given.length; most > 0; most--) {
    const more = most < given.length ? ` and ${given.length - most} more` : "";
    const sentence = `calls ${name} with ${given.slice(0, most).join(", ")}${more}`;
    if (sentence.length + tail.length <= LONGEST_SENTENCE) return say(sentence + tail);
    if (sentence.length <= LONGEST_SENTENCE) return say(sentence);
  }
  return say(`calls ${name}${tail}`);
};

/** `tri returns 6 to line 33`. */
export const comeBack: Pattern = (step) => {
  const { run, i } = step;
  const { recording, text } = run;
  const name = run.functionAt(recording.pcs[i]);
  const who = name ? `${name} returns` : "returns";
  if (recording.depths[i] === 1) {
    return say(`${who} ${run.isLost(0, i) ? "what a call left in w0" : readingOf(run, W0, i).text} and the program ends`);
  }
  const back = text.program.lineLabel(Number(run.held(step.register(0)?.number ?? LR, i))) ?? "its caller";
  const answer = answerOf(run, i, name);
  return say(`${who}${answer ? ` ${about(answer)}` : ""} to ${back}`);
};

/** Library functions that take nothing, and so leave alone what x0 held. */
const TAKES_NOTHING = new Set(["getchar", "rand", "clock", "abort"]);

/** Whether some caller of a function reads what it leaves in x0 or d0, before another line writes that. A function
 *  no line calls by its name is a compare function or the like, whose answer the library reads. */
function isAnswerRead(text: ProgramText, name: string, register: number, asked: string[] = []): boolean {
  const { isRead } = signatureOf(text, name);
  const known = isRead.get(register);
  if (known !== undefined) return known;
  const calls = text.callsOf(name);
  const answer = calls.length === 0 || calls.some((line) => isReadAfter(text, line, register, [...asked, name]));
  // Asked on the way from another function, it leaves out the callers that one has looked at.
  if (asked.length === 0) isRead.set(register, answer);
  return answer;
}

function isReadAfter(text: ProgramText, line: number, register: number, asked: string[]): boolean {
  const isIt = (each: Register) => each.number === register;
  for (let [at, left] = [line + 1, 200]; at <= text.lineCount && left > 0; at++, left--) {
    const { op, operands } = text.instruction(at) ?? { op: "", operands: [] };
    if (!op) continue;
    const to = destinations(op);
    if (op === "svc" || operands.slice(to).some((each) => registersIn(each.text).some(isIt))) return true;
    if (operands.slice(0, to).some((each) => each.register && isIt(each.register))) return false;
    if (op === "ret") {
      // It is handed on, to whoever calls this function.
      const owner = text.functionOn(at);
      return owner === null || owner === "main" || (!asked.includes(owner) && isAnswerRead(text, owner, register, asked));
    }
    const target = operands[0]?.text ?? "";
    if (op === "blr") return true;
    if (op === "bl") return text.labels.has(target) ? signatureOf(text, target).given.some(isIt) : !TAKES_NOTHING.has(target);
    if (op !== "b") continue;
    // `b 1f` goes to a line that no name leads to.
    if (text.lineOfLabel(target) === 0) return true;
    at = text.lineOfLabel(target) - 1;
  }
  return false;
}

/** What the function that returns at step `i` hands back: x0 or d0, whichever it wrote last, unless that was
 *  what a printing call counts or nobody reads it. */
function answerOf(run: RunTrace, i: number, name: string | null): Reading | null {
  const [inX0, inD0] = [run.writerBefore(X0.number!, i), run.writerBefore(D0.number!, i)];
  const isFloat = inD0 > inX0 && !run.isLost(D0.number!, i);
  let writer = isFloat ? inD0 : inX0;
  // A call that hands back what x0 held already is not among its writes.
  for (let j = i - 1; j > writer; j--) if (run.libraryCall(j) !== null) writer = j;
  const { number: register } = isFloat ? D0 : X0;
  if (run.isLost(register!, i) || (name && !isAnswerRead(run.text, name, register!))) return null;
  const at = (each: Register) => floatOf(run, each, i) ?? readingOf(run, each, i);
  const began = run.firstStepOfCall(i);
  if (began < 0 || writer < began) {
    // It hands back what it was given, on a way that skips the line which changes it.
    const { answer } = name ? signatureOf(run.text, name) : { answer: null };
    return answer && at(answer);
  }
  const called = run.libraryCall(writer);
  if (called !== null) return RETURNS_NOTHING.has(called) || textOf(run, writer) ? null : returned(run, called, writer);
  const { op, operands } = run.instruction(writer) ?? { op: "", operands: [] };
  const written = operands.slice(0, destinations(op)).find((each) => each.register?.number === register)?.register;
  return op === "svc" ? null : at(written ?? (isFloat ? D0 : X0));
}

// The C library.

const PRINTS = new Set(["printf", "puts", "putchar"]);
const READS_ONE = new Set(["getchar", "getc", "fgetc"]);
const WRITES_TEXT = new Set(["strcpy", "strncpy", "strcat", "sprintf", "snprintf", "fgets"]);
const RETURNS_NOTHING = new Set(["free", "srand", "sincos", "qsort"]);
const RETURNS_LONG = new Set(["strlen", "strtol", "labs", "atol", "time", "fwrite"]);
const RETURNS_DOUBLE = new Set(["atof", "sqrt", "pow", "sin", "cos", "tan", "log", "log10", "exp", "floor", "fabs", "fmod"]);

/** What a library function answers, read at the width of its C type. */
function returned(run: RunTrace, name: string, i: number): Reading {
  if (RETURNS_DOUBLE.has(name)) return readingOf(run, D0, i + 1);
  const x = readingOf(run, X0, i + 1);
  return RETURNS_LONG.has(name) || x.isAddress ? x : readingOf(run, W0, i + 1);
}

function libraryCall(step: Step, name: string): StepWords {
  const { run, i } = step;
  if (!name) return say("calls a library function");
  if (run.isCallback(i)) return say(`calls ${name}, which calls ${run.functionAt(run.recording.pcs[i + 1])}`);
  if (name === "exit") return say(`exit ends the program with status ${readingOf(run, W0, i).text}`);
  if (name.endsWith("scanf")) return say(scanned(step, name));
  if (READS_ONE.has(name)) {
    const { value, text } = readingOf(run, W0, i + 1);
    return say(value === -1n ? `${name} finds no more input and returns ${text}` : `${name} reads ${character(value as bigint) ?? text}`);
  }
  const text = textOf(run, i);
  if (text) return say(text);
  if (PRINTS.has(name)) return say(`${name} prints nothing`);
  const [written] = WRITES_TEXT.has(name) ? recordedStep(run.recording, i).memory : [];
  const place = run.addressName(0, i);
  if (written && place) return say(`${name} puts ${untilNull(written.bytes)} in ${place}`);
  if (RETURNS_NOTHING.has(name)) return say(`calls ${name}, which returns nothing`);
  return say(`${name} returns ${about(returned(run, name, i))}`);
}

/** `prints "tri(3) = 6"` for a step that printed something, else null. */
export function textOf(run: RunTrace, i: number): string | null {
  const [text, ...more] = recordedStep(run.recording, i).texts;
  if (!text) return null;
  const length = more.reduce((sum, each) => sum + each.length, text.length);
  return `prints ${printed(text.bytes, length)}${text.stream === "stderr" ? " on stderr" : ""}`;
}

/** `scanf reads your input: a_s = 6, b_s = 7`: each conversion of the format beside the place it was given. */
function scanned({ run, i }: Step, name: string): string {
  const format = run.addressName(0, i);
  const text = format ? run.text.dataUnder(format).text : null;
  const conversions = [...(text ?? "").matchAll(/%(\*?)\d*(hh|ll|[hlzjt])?([a-zA-Z[%])/g)].filter(([, skips, , letter]) => !skips && letter !== "%");
  const { memory } = recordedStep(run.recording, i);
  const found: string[] = [];
  for (let k = 0; k < (text === null ? 7 : Math.min(conversions.length, 7)); k++) {
    const at = Number(run.held(k + 1, i));
    const stored = memory.find(({ address, length }) => address <= at && at < address + length);
    if (!stored) break;
    const place = run.addressName(k + 1, i) || run.bracketsOf(k + 1, i) || `[x${k + 1}]`;
    const [, , size = "", letter] = conversions[k] ?? [];
    // Without its format the call has stored something, and what it is stays unsaid.
    found.push(letter ? `${place} = ${scannedValue(stored.bytes.subarray(at - stored.address), letter, size)}` : place);
  }
  const { value, text: count } = readingOf(run, W0, i + 1);
  if (found.length === 0) return `${name} finds ${value === -1n ? "no more input" : "nothing that fits"} and returns ${count}`;
  // What it answers counts also those whose address is on the stack, past x7, and those the recording has no room for.
  const all = Math.max(Number(value), found.length);
  for (let most = found.length; ; most--) {
    const more = most < all ? `, and ${all - most} more place${all - most === 1 ? "" : "s"}` : "";
    const sentence = `${name} reads your input${text === null ? " into" : ":"} ${found.slice(0, most).join(", ")}${more}`;
    if (sentence.length <= LONGEST_SENTENCE || most === 1) return sentence;
  }
}

/** What a conversion stored, in the type its letter and size name. */
function scannedValue(stored: Uint8Array, letter: string, size: string): string {
  const little = (count: number) => stored.subarray(0, count).reduceRight((sum, byte) => (sum << 8n) | BigInt(byte), 0n);
  if (letter === "c") return character(little(1)) ?? number(little(1));
  if (letter === "s" || letter === "[") return untilNull(stored);
  if (/[efga]/i.test(letter)) return about(size === "l" ? float(little(8), 64) : float(little(4), 32));
  const width = { hh: 1, h: 2, "": 4 }[size] ?? 8;
  const isSigned = letter === "d" || letter === "i";
  return number(isSigned ? BigInt.asIntN(width * 8, little(width)) : little(width));
}

/** The string in the first bytes of a run, of which a recording holds 64. */
function untilNull(stored: Uint8Array): string {
  const end = stored.indexOf(0);
  return quoted(escaped([...stored.subarray(0, end < 0 ? stored.length : end)]), end < 0);
}

// The system.

const STREAMS: Record<string, string> = { 0: "the keyboard", 1: "the screen", 2: "stderr" };

/** `asks the system to write 14 bytes to the screen`: the service x8 names, by its Linux number. */
export const systemCall: Pattern = ({ run, i }) => {
  const x = (register: number) => BigInt.asIntN(64, run.held(register, i));
  const [service, answer] = [Number(x(8)), BigInt.asIntN(64, run.held(0, i + 1))];
  const file = STREAMS[String(x(0))] ?? `file ${x(0)}`;
  const asked = ((): string | null => {
    switch (service) {
      case 56:
        return `open a file, now file ${answer}`;
      case 57:
        return `close ${file}`;
      case 62:
        return `move to byte ${answer} of ${file}`;
      case 63:
        return `read from ${file}: ${answer === 0n ? "nothing is left" : `${bytes(answer)} come`}`;
      case 64:
        return `write ${bytes(x(2))} to ${file}`;
      case 101:
        return "wait a while";
      case 113:
        return "read the clock";
      case 278:
        return `fill ${bytes(x(1))} with random bits`;
      default:
        return null;
    }
  })();
  if (service === 93 || service === 94) return say(`asks the system to end the program with status ${number(BigInt.asIntN(32, x(0)))}`);
  if (asked && answer >= 0n) return say(`asks the system to ${asked}`);
  return say(`asks the system for service ${service}, which returns ${answer < 0n ? `${MINUS}${-answer}` : answer}`);
};
