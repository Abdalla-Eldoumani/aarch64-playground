// Every example and every exercise's answer, put into words step by step.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { combineSources } from "@/lib/playground/file-map";
import { SP } from "@/lib/run-words/program";
import { LONGEST_LABEL, LONGEST_SENTENCE } from "@/lib/run-words/words";
import { runOf, type RecordedRun } from "@/lib/test/run-words/helpers/run-of";

const EXAMPLES = path.join(process.cwd(), "public/examples/cpsc355");
const ANSWERS = path.join(process.cwd(), "lib/test/content/exercise-solutions");
const EXERCISES = path.join(process.cwd(), "content/exercises");

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n") : "");
const programsIn = (folder: string) => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((file) => /\.(?:s|asm)$/.test(file)) : []);

/** An example with its helper files, which are in a folder of its name. */
function example(file: string): string {
  const folder = path.join(EXAMPLES, file.replace(/\.\w+$/, ""));
  const helpers = programsIn(folder).map((name) => ({ name, body: read(path.join(folder, name)) }));
  return combineSources(read(path.join(EXAMPLES, file)), helpers);
}

const PROGRAMS = [
  ...programsIn(EXAMPLES).map((file) => ({
    file,
    source: example(file),
    input: read(path.join(EXAMPLES, "fixtures", file.replace(/\.\w+$/, ".stdin"))),
  })),
  ...programsIn(ANSWERS).map((file) => {
    const { stdin = "" } = JSON.parse(read(path.join(EXERCISES, file.replace(/\.\w+$/, ".json"))) || "{}") as { stdin?: string };
    return { file, source: read(path.join(ANSWERS, file)), input: stdin };
  }),
];

/** What is wrong with the words of a run, one line for each step. */
function faultsIn({ run, said }: RecordedRun): string[] {
  return said.flatMap(({ line, sentence, label }, i) => {
    const wrong = (why: string) => [`line ${line}: "${sentence}" ${why}`];
    const isLast = i === run.count - 1;
    if (!sentence) return wrong("is empty");
    if (sentence.length > LONGEST_SENTENCE || label.length > LONGEST_LABEL) return wrong("is too long");
    if (sentence.endsWith(".") && !isLast) return wrong("has a full stop");
    // What it ends on is what the register then held.
    const to = run.instruction(i)?.operands[0]?.register;
    const [, answer] = /^\S+ = (?:.* = )?(\u2212?\d+)$/.exec(sentence) ?? [];
    if (!answer || to?.number == null || to.number > SP || run.instruction(i)!.op.startsWith("st")) return [];
    const held = BigInt.asUintN(to.bits, run.held(to.number, i + 1));
    return BigInt.asUintN(to.bits, BigInt(answer.replace("\u2212", "-"))) === held ? [] : wrong(`but the register holds ${held}`);
  });
}

describe("every program", () => {
  it("is there to be read", () => {
    expect(PROGRAMS.length).toBeGreaterThan(60);
  });

  it.each(PROGRAMS.map((program) => [program.file, program] as const))("%s", async (_, { source, input }) => {
    expect(faultsIn(await runOf(source, { input }))).toEqual([]);
  });
});
