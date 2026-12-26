import { combineSources, resolveLine, type SourceFile, type Workspace } from "@/lib/playground/file-map";
import type { DispatchContext, DispatchResult } from "@/lib/terminal/dispatch";

/** What gcc or as made under a name: its sources as they read then, so a
 *  later edit does not reach it. */
export interface Built {
  files: SourceFile[];
  /** Of an object file alone: each name it leaves to the linker, and the line
   *  that asks for it. */
  needs?: Map<string, string>;
  /** The command that made it, spelled with -g, when it left -g out. */
  plain: string | null;
}

/** The files as one program. Of several none is main.asm, so that buffer is
 *  empty and every line is told under its own file's name. */
export function asWorkspace(files: SourceFile[]): Workspace {
  return files.length === 1 ? { main: files[0].body, extras: [] } : { main: "", extras: files };
}

/** Assembles the files, with `more` after them: null, or what is wrong and where. */
async function assemble(files: SourceFile[], ctx: DispatchContext, more = "") {
  const ws = asWorkspace(files);
  const { success, errors } = await ctx.assembleSource(combineSources(ws.main, ws.extras) + more, ws);
  if (success) return null;
  const [, line, error] = /^(?:line (\d+): )?([^]*)$/.exec(errors[0] ?? "assembly failed") ?? [];
  if (!line) return { place: files.map((file) => file.name).join(" "), error };
  const at = resolveLine(Number(line), ws.main, ws.extras);
  return { place: `${files.length === 1 ? files[0].name : at.name}: line ${at.line}`, error };
}

// shortcut: a file that leaves more names than this to the linker is taken as
// it is, and a mistake the assembler has not come to yet is told at the link;
// raise it when a program comes near.
const MOST_GAPS = 100;

// How the emulator names a label that nothing defines, which the server leaves
// to the linker. Its first words are gone when it cannot tell what the server
// would say first. A missing number is the assembler's own error.
const GAP =
  /^(?:undefined reference to `([A-Za-z_.$][\w.$]*)'|There is no `([A-Za-z_.$][\w.$]*)` in this program(?!.*Give a number))/;

/**
 * Assembles files without linking them: the names they leave to the linker, or
 * the assembler's error. The emulator links whatever it assembles, so each
 * name it misses gets a label in a file of its own until only the assembler's
 * own errors are left.
 */
async function compile(files: SourceFile[], ctx: DispatchContext): Promise<Map<string, string> | string> {
  const needs = new Map<string, string>();
  // A line may need a number where the label stands now: then the words about
  // the missing name fit, and the ones about the label do not.
  const missing = new Map<string, string>();
  // A program with a `_start` needs no main.
  const labels = files.some((f) => /^[ \t]*(?:[\w.$]+[ \t]*:[ \t]*)*_start[ \t]*:/m.test(f.body)) ? [] : ["_start"];
  while (needs.size < MOST_GAPS) {
    const own = labels.map((label) => `.balign 16\n.global ${label}\n${label}: ret\n`).join("");
    const refused = await assemble(files, ctx, `\n# 1 "gaps"\n${own}`);
    if (!refused) break;
    const found = GAP.exec(refused.error);
    const gap = found?.[1] ?? found?.[2];
    if (!gap || labels.includes(gap)) return `${refused.place}: ${missing.get(refused.place) ?? refused.error}`;
    missing.set(refused.place, refused.error);
    labels.push(gap);
    needs.set(gap, refused.place);
  }
  await unload(ctx);
  return needs;
}

/** Leaves the machine without a program: an empty text is none. */
const unload = (ctx: DispatchContext) => ctx.assembleSource("");

/** The names a file offers to the others. */
function globals(file: SourceFile): string[] {
  const lines = file.body.matchAll(/^[ \t]*(?:[\w.$]+[ \t]*:[ \t]*)*\.(?:globa?l|comm)[ \t]+(.*)/gm);
  return [...lines].flatMap((m) => m[1].split(/[\s,]+/));
}

/** The first name an object needs and no other offers. The joined files hide
 *  it: there a label is visible everywhere, marked `.global` or not. */
function unexported(objects: Built[]) {
  const offered = objects.map((object) => new Set(object.files.flatMap(globals)));
  for (const { needs = [] } of objects) {
    for (const [name, place] of needs) {
      if (objects.some((other, i) => !other.needs?.has(name) && offered[i].has(name))) continue;
      const advice = `The file that has \`${name}:\` needs the line \`.global ${name}\`: without it no other file sees the label.`;
      return { place, error: `undefined reference to \`${name}'\n${advice}` };
    }
  }
  return null;
}

/** Why nothing can be made under `name`, or null. gcc on the server writes over
 *  a text file, which may be the student's only copy, so here it stays. */
export async function refuseName(name: string, ctx: DispatchContext): Promise<string | null> {
  if (/(^|\/)\.{0,2}$/.test(name)) return `cannot open output file '${name}': it names no file`;
  const text = ctx.listVfs().includes(name) ? await ctx.readVfs(name) : undefined;
  if (text) return `${name} is a text file, which this would write over: rm or rename it first, or pick another name`;
  if (text === "") await ctx.deleteVfs(name);
  return null;
}

/** `gcc` and `as`. `named` gives the file a word such as ./x.s stands for. */
export async function build(
  cmd: "gcc" | "as",
  words: string[],
  named: (path: string) => string,
  ctx: DispatchContext,
): Promise<DispatchResult> {
  const lines: string[] = [];
  const say = (line: string) => void lines.push(`${cmd}: ${line}`);
  const done = (): DispatchResult => ({ status: lines.length > 0 ? "err" : "ok", lines });

  // Other flags are accepted and ignored, but -g is kept for gdb-lite's note.
  const inputs: string[] = [];
  let out: string | undefined;
  let link = cmd === "gcc";
  let debug = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word.startsWith("-o")) {
      const name = word === "-o" ? words[++i] : word.slice(2);
      if (name === undefined) return { status: "err", lines: [`${cmd}: missing filename after '-o'`] };
      out = named(name);
    } else if (word === "-c") link = false;
    // -g, -g3, -ggdb and the like ask for line numbers; -g0 turns them off.
    else if (word.startsWith("-g")) debug = word !== "-g0";
    else if (!word.startsWith("-")) inputs.push(named(word));
  }
  if (inputs.length === 0) say("no input files");
  else if (out !== undefined && inputs.includes(out)) say(`input file '${out}' is the same as output file`);
  else if (out !== undefined && cmd === "gcc" && !link && inputs.length > 1) {
    say("cannot specify '-o' with '-c' and several files");
  }
  if (lines.length > 0) return done();
  const plain = debug ? null : [cmd, "-g", ...words.filter((w) => !w.startsWith("-g")).map(named)].join(" ");

  /** A source file, or null once `lines` says why there is none. */
  const source = async (name: string): Promise<SourceFile | null> => {
    if (name.endsWith(".asm")) {
      say(`${name}: run the m4 pass first, the way the course toolchain does:`);
      lines.push(`  m4 ${name} > ${name.replace(/\.asm$/, ".s")}`);
      return null;
    }
    const body = await ctx.readVfs(name);
    if (body !== undefined) return { name, body };
    say(ctx.built.has(name) ? `${name}: is machine code already, not a source file` : `${name}: no such file in vfs`);
    return null;
  };
  /** The object file of some sources, or null once `lines` says why not. */
  const object = async (names: string[]): Promise<Built | null> => {
    const files = [];
    for (const name of names) {
      const file = await source(name);
      if (file) files.push(file);
    }
    if (files.length < names.length) return null;
    const needs = await compile(files, ctx);
    if (typeof needs !== "string") return { files, needs, plain };
    lines.push(needs);
    return null;
  };

  if (!link) {
    // as reads its files as one source; gcc -c makes an object file of each.
    for (const names of cmd === "as" ? [inputs] : inputs.map((name) => [name])) {
      if (cmd === "gcc" && (ctx.built.has(names[0]) || names[0].endsWith(".o"))) {
        say(`${names[0]}: linker input file unused because linking not done`);
        continue;
      }
      const name = out ?? (cmd === "as" ? "a.out" : `${names[0].replace(/^.*\//, "").replace(/\.[^.]*$/, "")}.o`);
      const refusal = await refuseName(name, ctx);
      if (refusal) {
        say(refusal);
        continue;
      }
      const made = await object(names);
      if (made) ctx.built.set(name, made);
      else ctx.built.delete(name);
    }
    return done();
  }

  const name = out ?? "a.out";
  const refusal = await refuseName(name, ctx);
  if (refusal) say(refusal);
  const parts: Built[] = [];
  for (const input of refusal ? [] : inputs) {
    const made = ctx.built.get(input);
    if (made?.needs) parts.push(made);
    else if (made) say(`cannot use executable file '${input}' as input to a link`);
    else if (input.endsWith(".o") && (await ctx.readVfs(input)) !== undefined) {
      say(`${input}: is a text file, not an object file, which gcc -c makes from a .s file`);
    } else if (inputs.length > 1) {
      const part = await object([input]);
      if (part) parts.push(part);
    } else {
      // Alone it is the whole program, so the link says its errors too.
      const file = await source(input);
      if (file) parts.push({ files: [file], plain });
    }
  }
  if (lines.length > 0) return done();

  const files = parts.flatMap((part) => part.files);
  const refused = (await assemble(files, ctx)) ?? unexported(parts);
  if (refused) {
    lines.push(`${refused.place}: ${refused.error}`);
    await unload(ctx);
    // As on the server: a link that fails takes the old program with it, and
    // an assembler's error, which only a lone source can still have, does not.
    if (parts[0].needs || GAP.test(refused.error) || /^(the program has|no instructions)/.test(refused.error)) {
      ctx.built.delete(name);
    }
    return done();
  }
  const program = { files, plain: parts.find((part) => part.plain)?.plain ?? null };
  ctx.built.set(name, program);
  const note = ctx.gdbBuild?.();
  if (note) note.plain = program.plain;
  return done();
}
