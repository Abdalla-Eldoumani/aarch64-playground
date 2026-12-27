import { combineSources, countLines, resolveLine, type SourceFile, type Workspace } from "@/lib/playground/file-map";
import type { DispatchContext, DispatchResult } from "@/lib/terminal/dispatch";

/** What gcc or as made under a name: its sources as they read then, so a
 *  later edit does not reach it. */
export interface Built {
  files: SourceFile[];
  /** Of an object file alone: each name it leaves to the linker, with the
   *  line that asks for it, the global names it has for other files, and what
   *  became of its texts after a `;`. */
  object?: { needs: [name: string, line: number][]; offers: string[]; semicolons?: number[] };
  /** The command that made it, spelled with -g, when it left -g out. */
  plain: string | null;
}

/** ./x3 and ././x3 are x3. */
export const bare = (path: string) => path.replace(/^(\.\/+)+/, "");

/** The files as one program. Of several none is main.asm, so that buffer is
 *  empty and every line is told under its own file's name. */
export function asWorkspace(files: SourceFile[]): Workspace {
  return files.length === 1 ? { main: files[0].body, extras: [] } : { main: "", extras: files };
}

/** What the assembler is given for the files. */
const joined = (files: SourceFile[]) => {
  const ws = asWorkspace(files);
  return [combineSources(ws.main, ws.extras), ws] as const;
};

/** A line of the joined files, as the student's own file and line. */
function place(files: SourceFile[], line: number): string {
  const ws = asWorkspace(files);
  const at = resolveLine(line, ws.main, ws.extras);
  return `${files.length === 1 ? files[0].name : at.name}: line ${at.line}`;
}

/** A verdict's error, with where it is. */
function worded(files: SourceFile[], [said = "assembly failed"]: string[]): string {
  const [, line, error] = /^(?:line (\d+): )?([^]*)$/.exec(said) ?? [];
  return `${line ? place(files, Number(line)) : files.map((file) => file.name).join(" ")}: ${error}`;
}

/** What makes a name of one file one that the others see, or null when none of
 *  them defines it: an m4 `define` of another file can have hidden that. */
function exporting(name: string, files: SourceFile[]): string | null {
  const word = `(^|[^\\w.$])${name.replace(/\W/g, "\\$&")}(?![\\w.$])`;
  const has = (line: string) => files.some(({ body }) => new RegExp(line, "m").test(body));
  if (has(`\\.local\\b.*${word}`)) return `\`.local ${name}\` keeps the name to its own file: write \`.global ${name}\` in its place.`;
  if (!has(`${word}\\s*[:=]|\\.(set|equ)\\b${word}`)) return null;
  return `The file that defines \`${name}\` needs the line \`.global ${name}\`: without it no other file sees the name.`;
}

/** `[line, column, runs]` for each text after a `;`. */
const rowsIn = (flat: number[] = []) => Array.from({ length: flat.length / 3 }, (_, i) => flat.slice(3 * i, 3 * i + 3));

/**
 * The texts after a `;` in each object's own lines, as the link of them all
 * left them: one whose name no file has is only a comment, as in a run of the
 * page's files. `gcc -c` could not know, and said that it runs.
 */
function atLink(parts: Built[], rows: number[]) {
  const isAlone = parts.flatMap(({ files }) => files).length === 1;
  let above = 0;
  return parts.map(({ files, object }) => {
    // A file of several has an empty line and its name above it.
    const shift = files.length === 1 && !isAlone ? above + 2 : above;
    const first = files.length === 1 ? 1 : 2;
    above += files.reduce((lines, { body }) => lines + countLines(body) + 1, 0);
    const now = rowsIn(rows)
      .map(([line, ...rest]) => [line - shift, ...rest])
      .filter(([line]) => line >= first && line + shift <= above + 1);
    const was = new Set(rowsIn(object?.semicolons).map(String));
    return { files, now, turned: now.filter((row) => !row[2] && !was.has(String(row))) };
  });
}

/** The first name an object needs and no other offers. The joined files hide
 *  it: there a label is visible everywhere, marked `.global` or not. One that no
 *  file has is none when a text after a `;` asks for it (`atLink`). */
function unexported(parts: Built[], linked: SourceFile[]): string | null {
  const offered = new Set(parts.flatMap((part) => part.object?.offers ?? []));
  for (const { files, object } of parts) {
    for (const [name, line] of object?.needs ?? []) {
      if (offered.has(name)) continue;
      const advice = exporting(name, linked);
      if (!advice && rowsIn(object?.semicolons).some(([at, , runs]) => at === line && runs)) continue;
      return `${place(files, line)}: undefined reference to \`${name}'${advice ? `\n${advice}` : ""}`;
    }
  }
  return null;
}

/** Why nothing can be made under `name`, or null. gcc on the server writes over
 *  a text file, which may be the student's only copy, so here it stays. */
export async function refuseName(name: string, ctx: DispatchContext): Promise<string | null> {
  if (/(^|\/)\.{0,2}$/.test(name)) return `cannot open output file '${name}': it names no file`;
  if (name.startsWith("/")) return `cannot open output file '${name}': what gcc and as make stays in the terminal's own folder here`;
  const folder = name.slice(0, name.lastIndexOf("/") + 1);
  // The folders above are there, as they are for a program that writes a file.
  if (folder && !/^(\.\.\/)+$/.test(folder) && !ctx.listVfs().some((file) => file.startsWith(folder))) {
    return `cannot open output file '${name}': there is no folder ${folder.slice(0, -1)}`;
  }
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
  // What is said of the texts after a `;`, once for each file this command reads.
  const told = new Map<SourceFile[], string>();
  const tell = async (files: SourceFile[], rows: number[]) => {
    const note = rows.length > 0 && (await ctx.semicolonNote?.(rows, ...joined(files)));
    if (note) told.set(files, files.length === 1 ? `${files[0].name}: l${note.slice(1)}` : note);
  };
  const notes: string[] = [];
  const say = (line: string) => void lines.push(`${cmd}: ${line}`);
  const done = (): DispatchResult => ({ status: lines.length > 0 ? "err" : "ok", lines: [...lines, ...told.values(), ...notes] });

  // Other flags are accepted and ignored, but -g is kept for gdb-lite's note.
  const inputs: string[] = [];
  let out: string | undefined;
  let link = cmd === "gcc";
  let debug = false;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    if (word.startsWith("-o")) {
      const name = word === "-o" ? words[++i] : word.slice(2);
      if (name === undefined) {
        say(cmd === "gcc" ? "missing filename after '-o'" : "option requires an argument -- 'o'");
        return done();
      }
      out = bare(name);
    } else if (word === "-c") link = false;
    // -g, -g3, -ggdb and the like ask for line numbers; -g0 turns them off.
    else if (word.startsWith("-g")) debug = word !== "-g0";
    // The word after one of these is the option's: a library, a folder, a name.
    else if (/^-[ILlDUxeuT]$/.test(word) && (cmd === "gcc" || word === "-I")) i++;
    else if (!word.startsWith("-")) inputs.push(named(word));
  }
  if (inputs.length === 0) say("no input files");
  else if (out !== undefined && inputs.includes(out)) {
    say(cmd === "gcc" ? `input file '${out}' is the same as output file` : `The input '${out}' and output '${out}' files are the same`);
  } else if (out !== undefined && cmd === "gcc" && !link && inputs.length > 1) {
    say("cannot specify '-o' with '-c', '-S' or '-E' with multiple files");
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
    if (name.endsWith(".c")) {
      say(`${name}: there is no C compiler here. Build a program with C files on the course server`);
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
    const { success, errors, ...object } = await ctx.compileSource(...joined(files));
    await tell(files, object.semicolons ?? []);
    if (success) return { files, object, plain };
    lines.push(worded(files, errors));
    return null;
  };
  const stopped: DispatchResult = { status: "err", lines: [] };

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
      if (ctx.isStopped?.()) return stopped;
      if (made) ctx.built.set(name, made);
      else ctx.built.delete(name);
    }
    return done();
  }

  const name = out ?? "a.out";
  const refusal = await refuseName(name, ctx);
  if (refusal) say(refusal);
  const parts: Built[] = [];
  // Whether every source is one the assembler takes, so that gcc comes to its link.
  let isLinking = !refusal;
  for (const input of refusal ? [] : inputs) {
    const made = ctx.built.get(input);
    if (made?.object) parts.push(made);
    else if (made) say(`cannot use executable file '${input}' as input to a link`);
    else if (input.endsWith(".o") && (await ctx.readVfs(input)) !== undefined) {
      say(`${input}: is a text file, not an object file, which gcc -c makes from a .s file`);
    } else {
      const part = await object([input]);
      if (part) parts.push(part);
      else if (!input.endsWith(".o")) isLinking = false;
    }
    if (ctx.isStopped?.()) return stopped;
  }
  // As on the server, a link that fails takes the old program with it, and a
  // mistake in a line does not.
  if (lines.length > 0) {
    if (isLinking) ctx.built.delete(name);
    return done();
  }

  const files = parts.flatMap((part) => part.files);
  const linked = await ctx.assembleSource(...joined(files));
  for (const { files: own, now, turned } of atLink(parts, linked.semicolons ?? [])) {
    if (turned.length > 0) await tell(own, (told.has(own) ? now : turned).flat());
  }
  if (ctx.isStopped?.()) return stopped;
  const refused = linked.success ? unexported(parts, files) : worded(files, linked.errors);
  if (refused) {
    lines.push(refused);
    // An empty text leaves the machine without the program it cannot be.
    if (linked.success) await ctx.assembleSource("");
    ctx.built.delete(name);
    return done();
  }
  const program = { files, plain: parts.find((part) => part.plain)?.plain ?? null };
  ctx.built.set(name, program);
  if (linked.busy) {
    notes.push(`${cmd}: ${name} is ready. The page's own program has the machine now, so gdb is still on that one`);
    return done();
  }
  const note = ctx.gdbBuild?.();
  if (note) note.plain = program.plain;
  return done();
}
