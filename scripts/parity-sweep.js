// Runs every program the site ships twice, once in the emulator (the
// node-target build) and once with the course toolchain on the course server
// (`m4 | gcc`, then the binary), and compares stdout, exit code, and the
// files each run wrote, byte for byte.
//
// The program list is read from the tree on every run, never kept as a
// copy, so a new example, lesson, exercise, reference entry, or pitfall is
// swept with no edit here. Scratch files go under the OS temp directory
// (override with PARITY_SCRATCH), never into the repository.
//
// Usage:
//   node scripts/parity-sweep.js                  both sides, then compare
//   node scripts/parity-sweep.js --record         the same, then write what it
//                                                  found to server-record.json;
//                                                  when the server does not
//                                                  answer, mark the programs
//                                                  that changed "not yet read"
//   node scripts/parity-sweep.js --check          hold the record to the tree:
//                                                  no server and no emulator
//   node scripts/parity-sweep.js --playground-only emulator side only
//   node scripts/parity-sweep.js --server-only     compare against the server's
//                                                  results already in
//                                                  <scratch>/server-results/
//   node scripts/parity-sweep.js --no-report       skip writing report.md
//
// Needs web/node_modules, web/lib/wasm-node (wasm-pack build --target nodejs
// --out-dir ../web/lib/wasm-node from emulator/) and, for the server side,
// PARITY_HOST set to a login on the course server (user@host) whose ssh key
// needs no password.

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn, spawnSync } = require("child_process");

const repoRoot = path.join(__dirname, "..");
const webRoot = path.join(repoRoot, "web");

const args = process.argv.slice(2);
const PLAYGROUND_ONLY = args.includes("--playground-only");
const SERVER_ONLY = args.includes("--server-only");
const RECORD = args.includes("--record");
const CHECK = args.includes("--check");
const WRITE_REPORT = !args.includes("--no-report");

const RECORD_FILE = "scripts/server-record.json";
const NOT_READ = "not yet read";

const SSH_HOST = process.env.PARITY_HOST;
// A stuck program burns the sweep's whole budget, and half the exercise
// starters are deliberately unfinished, so both sides are capped.
const RUN_TIMEOUT_S = 10;
const M4_TIMEOUT_S = 10;
const GCC_TIMEOUT_S = 60;
const STEP_CAP = 20_000_000;
// Other people work on the server: no file a program writes, its output
// included, passes this size, and each program is followed by a pause.
const FILE_LIMIT_KB = 8192;
const PAUSE_S = 0.2;
// The runner stops itself after the first, and when no beat has come over the
// connection for SILENCE_S.
const RUNNER_TIMEOUT_S = 25 * 60;
const SILENCE_S = 30;
const BEAT_MS = 10_000;
const SSH_TIMEOUT_MS = (RUNNER_TIMEOUT_S + 60) * 1000;
const SSH_OPTS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15"];

// ---------------------------------------------------------------------
// Scratch root. The sweep writes megabytes of per-program directories and
// two results trees; none of it belongs in the tree, so it goes to the OS
// temp directory unless PARITY_SCRATCH points somewhere else.
function resolveScratchRoot() {
  if (process.env.PARITY_SCRATCH) return path.resolve(process.env.PARITY_SCRATCH);
  return path.join(os.tmpdir(), "aarch64-playground-parity");
}
const scratchRoot = resolveScratchRoot();
const programsRoot = path.join(scratchRoot, "programs");
const serverResultsRoot = path.join(scratchRoot, "server-results");

// ---------------------------------------------------------------------
// The content modules are TypeScript with `@/` path aliases. Rather than
// re-parse them (a copied list drifts the first time a seed is added), the
// real modules are required through sucrase with the alias mapped, the same
// text the app imports.
function loadWebModules() {
  const Module = require("module");
  const original = Module._resolveFilename;
  Module._resolveFilename = function (request, ...rest) {
    const resolved = request.startsWith("@/") ? path.join(webRoot, request.slice(2)) : request;
    return original.call(this, resolved, ...rest);
  };
  const sucrasePath = require.resolve("sucrase/register/ts", { paths: [webRoot] });
  require(sucrasePath);
  const load = (rel) => require(path.join(webRoot, rel));
  return {
    source: load("lib/playground/playground-source.ts"),
    reference: load("lib/content/reference-data.ts"),
    pitfalls: load("lib/content/pitfall-data.ts"),
    landing: load("lib/content/landing-content.ts"),
    guide: load("lib/content/calling-convention-examples.ts"),
  };
}

// The app's own argument parser, the one verify-corpus.js uses too, so a
// `.args` fixture or an `args` field splits exactly the way the args box
// does. Node strips the file's types on load; the file imports nothing, so
// no path alias has to resolve.
const { parseArgs: parseArgsLine } = require(
  path.join(webRoot, "lib", "playground", "args.ts"),
);

// The app's example list, loaded the same way: each multi-file example's
// helper files, in the order the app pastes them.
const { EXAMPLES } = require(path.join(webRoot, "lib", "playground", "example-catalog.ts"));

// Mirrors combineSources in web/lib/playground/file-map.ts: main first so
// line numbers still point at the editor buffer, each helper behind its
// `# 1 "name"` boundary in the loader manifest's order.
function combineSources(main, extras) {
  if (extras.length === 0) return main;
  const parts = [main];
  for (const f of extras) {
    parts.push(`# 1 "${f.name}"`);
    parts.push(f.body);
  }
  return parts.join("\n");
}

const toNum = (v) => (v == null ? null : Number(v));
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------------------------------------------------------------------
// Enumeration. Every entry is {id, source, kind, program, args, stdin,
// vfs, note}. `kind` is console (run with its input on a pipe) or interactive
// (run on a terminal, with `keys` typed once it first sleeps). `how` says how
// an example that waits for a person is run instead, `limit` gives a run that
// sleeps more seconds than RUN_TIMEOUT_S, and `files` holds a program's
// sources one by one.

// The examples that wait for a person, each with a session that comes out the
// same every time. calc and two-sum run their console face, and dsav visits
// every module once (the drives of emulator/tests/filler_examples.rs). deadzone
// and snake read one key a frame, so a key is a frame and a dot is one with
// nothing pressed; the first dot is the key that takes deadzone past its title.
// deadzone draws its luck from a fixed seed; snake asks the kernel for it, so
// only its menu can be compared.
const DEADZONE_ROUND = `dddddddd ssssssss1aaaaaaaafwwwwwwww2${".".repeat(40)}`;
const SESSIONS = {
  calc: {
    args: ["console"],
    stdin: "2+3*4\nsqrt(9)\ndeg\nsin(30)\n5/0\nq\n",
    how: "built with -lm: its console face, a typed session",
  },
  "two-sum": {
    args: ["console"],
    stdin: "4\n2\n1000\n7\n11\n15\n9\n",
    how: "its console face, a typed session",
  },
  dsav: {
    stdin:
      "1\n2\n3\n10\n20\n30\n\n3\n\n0\n\n" +
      "2\n1\n5\n\n2\n\n0\n\n3\n1\n5\n\n2\n\n0\n\n4\n1\n5\n\n5\n\n0\n\n" +
      "5\n1\n5\n\n3\n5\n\n0\n\n6\n1\n5\n\n2\n5\n\n0\n\n7\n1\n5\n\n5\n\n0\n\n8\n1\n42\n\n4\n\n0\n\n" +
      "9\n0\n10\n0\n11\n0\n12\n0\n0\n",
    how: "each file through m4 alone: a typed session through all twelve modules",
    limit: 30,
  },
  flappy: {
    args: "--render-out --autopilot --seed 7 --ticks 240 --size 36x32 --dump-frames 240".split(" "),
    how: "240 ticks of its autopilot from a fixed seed: every frame it draws, and the last as a picture file",
  },
  deadzone: {
    kind: "interactive",
    keys: `..s.w.\n${DEADZONE_ROUND.repeat(8)}p....p${DEADZONE_ROUND}q`,
    how: "on a terminal, one key a frame: the menu, a wave to its end, a level-up, a pause, quit",
    limit: 40,
  },
  snake: {
    kind: "interactive",
    keys: "ssswswq",
    how: "built with -nostartfiles, on a terminal, one key a frame: its menu",
  },
};

// The differences the README names, by program: the entry that lists it, and
// a sign only that difference leaves, so another one in the same program still
// stands out. `flags` or `split` (m4 on each file alone, as a course build
// does it) builds the program the way the entry says; the run after that has
// to come out the same.
const LISTED = {
  "example-calc": {
    entry: "The math functions",
    sign: /undefined reference to `pow'/,
    flags: "-lm",
  },
  "example-dsav": {
    entry: "A name defined twice without quotes",
    sign: /m4 never terminated/,
    split: true,
  },
  "example-snake": {
    entry: "A program with its own `_start`",
    sign: /multiple definition of `_start'/,
    flags: "-nostartfiles",
  },
  // An unfinished starter: it prints registers it never set after a scanf,
  // which hold the playground's fill (0xdeadbeef) here.
  "exercise-return-to-sender": {
    entry: "Registers a library call may change",
    sign: /sign -559038737, odd -559038737/,
  },
};

function enumerateExamples() {
  const root = path.join(webRoot, "public", "examples", "cpsc355");
  const fixtures = path.join(root, "fixtures");
  const readFixture = (stem, ext) => {
    const p = path.join(fixtures, `${stem}.${ext}`);
    return fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null;
  };
  const out = [];
  for (const file of fs.readdirSync(root).sort()) {
    if (!file.endsWith(".s")) continue;
    const stem = file.slice(0, -2);
    const helpers = (EXAMPLES.find((ex) => ex.stem === stem)?.files ?? []).map((name) => ({
      name,
      body: fs.readFileSync(path.join(root, stem, name), "utf8"),
    }));
    const main = fs.readFileSync(path.join(root, file), "utf8");
    const entry = {
      id: `example-${stem}`,
      source: "examples",
      kind: "console",
      program: combineSources(main, helpers),
      files: [{ name: file, body: main }, ...helpers],
      args: [],
      stdin: "",
      vfs: {},
      note: helpers.length > 0 ? `${helpers.length} helper files` : "",
    };
    const argsRaw = readFixture(stem, "args");
    const stdinRaw = readFixture(stem, "stdin");
    const vfsRaw = readFixture(stem, "vfs.json");
    if (argsRaw !== null) entry.args = parseArgsLine(argsRaw.trim());
    if (stdinRaw !== null) entry.stdin = stdinRaw;
    if (vfsRaw !== null) entry.vfs = JSON.parse(vfsRaw);
    Object.assign(entry, SESSIONS[stem]);
    out.push(entry);
  }
  return out;
}

function enumerateLessons() {
  const dir = path.join(webRoot, "content", "lessons");
  const out = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const doc = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    let n = 0;
    let shown = 0;
    for (const block of doc.body || []) {
      // The rule of LessonArticle.tsx for a block's "open in playground" link.
      if (block.type === "code" && block.language === "asm" && /^[ \t]*main:/m.test(block.source)) {
        shown++;
        out.push({
          id: `lesson-${doc.slug}-shown-${shown}`,
          source: "lessons",
          kind: "console",
          program: block.source,
          args: [], stdin: "", vfs: {},
          note: `${doc.slug} code block`,
        });
      }
      if (block.type !== "editor" || typeof block.starter !== "string") continue;
      n++;
      out.push({
        id: `lesson-${doc.slug}${n > 1 ? `-${n}` : ""}`,
        source: "lessons",
        kind: "console",
        program: block.starter,
        args: block.args ? parseArgsLine(String(block.args)) : [],
        stdin: typeof block.stdin === "string" ? block.stdin : "",
        vfs: {},
        note: `${doc.slug} editor block ${n}`,
      });
    }
  }
  return out;
}

const ANSWERS = path.join(webRoot, "lib", "test", "content", "exercise-solutions");

function enumerateExercises() {
  const dir = path.join(webRoot, "content", "exercises");
  const out = [];
  for (const file of fs.readdirSync(dir).sort()) {
    if (!file.endsWith(".json")) continue;
    const doc = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    // A frame exercise runs its program, which takes no input; a coding one its starter.
    const frame = doc.variant === "frame";
    if (!frame && doc.variant !== "write" && doc.variant !== "identify-bug") continue;
    const entry = {
      id: `exercise-${doc.slug}`,
      source: "exercises",
      kind: "console",
      program: frame ? doc.program : doc.starter,
      args: doc.args ? parseArgsLine(String(doc.args)) : [],
      stdin: typeof doc.stdin === "string" ? doc.stdin : "",
      vfs: {},
      note: frame ? "frame program" : `${doc.variant} starter`,
    };
    out.push(entry);
    if (frame) continue;
    // The answer the tests grade the exercise with, on the same input.
    out.push({
      ...entry,
      id: `answer-${doc.slug}`,
      source: "answers",
      program: fs.readFileSync(path.join(ANSWERS, `${doc.slug}.s`), "utf8"),
      note: "reference answer",
    });
  }
  return out;
}

// The authoring guide's two fenced JSON blocks are copy-paste starters: a
// lesson (whose editor block holds the starter) and an exercise. A block
// that stops assembling is a broken instruction to a contributor.
function enumerateDocs() {
  const src = fs
    .readFileSync(path.join(repoRoot, "docs", "authoring-content.md"), "utf8")
    .replace(/\r\n/g, "\n");
  const out = [];
  const blocks = src.match(/```json\n([\s\S]*?)```/g) || [];
  for (const raw of blocks) {
    let doc;
    try {
      doc = JSON.parse(raw.replace(/^```json\n/, "").replace(/```$/, ""));
    } catch {
      continue;
    }
    if (Array.isArray(doc.body)) {
      let n = 0;
      for (const block of doc.body) {
        if (block.type !== "editor" || typeof block.starter !== "string") continue;
        n++;
        out.push({
          id: `docs-lesson-${slug(doc.slug || "starter")}${n > 1 ? `-${n}` : ""}`,
          source: "docs",
          kind: "console",
          program: block.starter,
          args: [], stdin: "", vfs: {},
          note: "authoring-content.md lesson example",
        });
      }
    }
    if (typeof doc.starter === "string") {
      out.push({
        id: `docs-exercise-${slug(doc.slug || "starter")}`,
        source: "docs",
        kind: "console",
        program: doc.starter,
        args: doc.args ? parseArgsLine(String(doc.args)) : [],
        stdin: typeof doc.stdin === "string" ? doc.stdin : "",
        vfs: {},
        note: "authoring-content.md exercise example",
      });
    }
  }
  return out;
}

function enumerateReference(mods) {
  return mods.reference.REFERENCE_INSTRUCTIONS.map((inst, i) => ({
    id: `ref-${String(i).padStart(3, "0")}-${slug(inst.mnemonic)}`,
    source: "reference",
    kind: "console",
    program: mods.source.playgroundSource(inst),
    args: [], stdin: "", vfs: {},
    note: inst.runnable ? `${inst.mnemonic} (authored runnable)` : `${inst.mnemonic} (wrapInMain)`,
  }));
}

function enumeratePitfalls(mods) {
  const out = [];
  mods.pitfalls.PITFALLS.forEach((p, i) => {
    for (const half of ["broken", "fixed"]) {
      out.push({
        id: `pitfall-${i + 1}-${half}`,
        source: "pitfalls",
        kind: "console",
        program: p[half].source,
        args: [], stdin: "", vfs: {},
        // A broken half is authored to misbehave; parity means it misbehaves
        // the same way on both sides, not that it succeeds.
        note: `${p.title} (${half})`,
      });
    }
  });
  return out;
}

function enumerateGuide(mods) {
  return Object.values(mods.guide.GUIDE_EXAMPLES).map((example) => ({
    id: `convention-${example.id}`,
    source: "guide",
    kind: "console",
    program: example.source,
    args: [], stdin: "", vfs: {},
    note: example.name,
  }));
}

function enumerateHero(mods) {
  return [{
    id: "hero-program",
    source: "hero",
    kind: "console",
    program: mods.landing.HERO_PROGRAM,
    args: [], stdin: "", vfs: {},
    note: "landing HERO_PROGRAM",
  }];
}

function enumerate(mods) {
  return listOf([
    ["examples", enumerateExamples()],
    ["lessons", enumerateLessons()],
    ["exercises", enumerateExercises()],
    ["docs", enumerateDocs()],
    ["reference", enumerateReference(mods)],
    ["pitfalls", enumeratePitfalls(mods)],
    ["guide", enumerateGuide(mods)],
    ["hero", enumerateHero(mods)],
  ]);
}

// A kind with no program is a folder that moved or a file whose form changed,
// never a site without lessons. A kind that lost some of its programs shows
// in the check, since the record still names them.
function listOf(groups) {
  console.log("=== program set ===");
  let total = 0;
  for (const [name, list] of groups) {
    if (list.length === 0) throw new Error(`no ${name} found: the sweep no longer looks where they are`);
    console.log(`  ${name.padEnd(10)} ${String(list.length).padStart(4)}`);
    total += list.length;
  }
  console.log(`  ${"TOTAL".padEnd(10)} ${String(total).padStart(4)}`);
  const all = groups.flatMap(([, list]) => list);
  const seen = new Set();
  for (const p of all) {
    if (seen.has(p.id)) throw new Error(`duplicate program id ${p.id}`);
    seen.add(p.id);
  }
  return all;
}

// ---------------------------------------------------------------------
// Scratch materialization: one directory per program, exactly what gets
// uploaded, so a failing row can be reproduced by hand from the same bytes.
function materialize(programs) {
  fs.mkdirSync(programsRoot, { recursive: true });
  for (const existing of fs.readdirSync(programsRoot)) {
    fs.rmSync(path.join(programsRoot, existing), { recursive: true, force: true });
  }
  for (const p of programs) {
    const dir = path.join(programsRoot, p.id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "program.s"), p.program);
    // One argv token per line: the runner reads it with a while loop, so no
    // shell quoting sits between the fixture and the process.
    if (p.args.length > 0) fs.writeFileSync(path.join(dir, "args"), p.args.join("\n") + "\n");
    if (p.stdin) fs.writeFileSync(path.join(dir, "stdin"), p.stdin);
    if (p.keys) fs.writeFileSync(path.join(dir, "keys"), p.keys);
    if (p.limit) fs.writeFileSync(path.join(dir, "limit"), `${p.limit}\n`);
    const { flags, split } = LISTED[p.id] ?? {};
    if (flags) fs.writeFileSync(path.join(dir, "flags"), `${flags}\n`);
    if (split) {
      fs.mkdirSync(path.join(dir, "split"));
      for (const f of p.files) fs.writeFileSync(path.join(dir, "split", f.name), f.body);
    }
    const vfsNames = Object.keys(p.vfs);
    if (vfsNames.length > 0) {
      fs.mkdirSync(path.join(dir, "vfs"), { recursive: true });
      for (const name of vfsNames) fs.writeFileSync(path.join(dir, "vfs", name), p.vfs[name]);
    }
    fs.writeFileSync(
      path.join(dir, "meta.json"),
      JSON.stringify({ id: p.id, source: p.source, kind: p.kind, args: p.args, note: p.note }, null, 2) + "\n",
    );
  }
  console.log(`\nwrote ${programs.length} program directories under ${programsRoot}`);
}

// ---------------------------------------------------------------------
// Playground side, driven the way verify-corpus.js drives it: assemble with
// argv (the loader owns argv[0] = ./program), upload the VFS AFTER assemble
// because loading resets the machine, push stdin, then close it: the server's
// runner reads stdin from a file or /dev/null, so a read past the input sees
// end of file there. Run in slices so a program that still blocks (a read
// that ignored the end of input) is reported rather than spun on. A program
// on a terminal keeps its input open and gets its keys at its first sleep, as
// the server's half types them.
function runPlayground(wasm, p) {
  const emu = new wasm.Emulator();
  const asm = emu.assemble_and_load_with_args(p.program, p.args);
  if (!asm.success) {
    return { built: false, error: asm.error, line: asm.error_line ?? null };
  }
  for (const [name, body] of Object.entries(p.vfs)) {
    emu.upload_vfs_file(name, Buffer.from(body, "utf8"));
  }
  if (p.stdin) emu.push_stdin(p.stdin);
  let keys = p.keys;
  if (!keys) emu.close_stdin();
  let remaining = STEP_CAP;
  let fault = null;
  let blocked = false;
  let capped = true;
  while (remaining > 0) {
    const res = emu.run_until_break(50_000);
    if (res.error) { fault = res.error; capped = false; break; }
    remaining -= res.steps_executed;
    if (res.halted || res.hit_breakpoint) { capped = false; break; }
    if (keys && res.sleep_ms != null) {
      emu.push_stdin(keys);
      keys = "";
    }
    if (emu.is_blocked()) { blocked = true; capped = false; break; }
  }
  const vfs = {};
  for (const name of emu.list_vfs_files()) {
    // latin1 keeps every byte: a file may be a picture.
    vfs[name] = Buffer.from(emu.read_vfs_file(name)).toString("latin1");
  }
  return {
    built: true, fault, blocked, capped,
    stdout: emu.take_stdout(),
    stderr: emu.take_stderr(),
    exit: toNum(emu.get_exit_code()),
    vfs,
  };
}

function runPlaygroundSide(programs) {
  const wasm = require(path.join(webRoot, "lib", "wasm-node", "aarch64_emulator.js"));
  const out = {};
  let built = 0, failed = 0;
  for (const p of programs) {
    const r = runPlayground(wasm, p);
    out[p.id] = r;
    if (r.built) built++; else failed++;
  }
  console.log(`\n=== playground side ===\n  ${built} built, ${failed} refused by the assembler`);
  fs.writeFileSync(path.join(scratchRoot, "playground-results.json"), JSON.stringify(out, null, 1));
  return out;
}

// ---------------------------------------------------------------------
// What the runner prints around the results, apart from what the login shell says.
const STARTED = "=== started";
const RESULTS_START = "=== results";
const RESULTS_END = "=== end of results";
const GONE = "=== folder gone";

// The server's half. Both scripts are written from here rather than kept as
// checked-in files, so a rerun after the tree changes is one command and they
// can never drift from the directory layout they walk.
//
// The runner uses absolute paths and `env -C` in place of `cd`. It takes its
// own folder away however it ends. sshd sends a command nothing when its
// connection drops: it closes the command's stdin and leaves it running
// (measured on the course server). So this end writes a line every BEAT_MS,
// and the runner stops at the end of its stdin or after SILENCE_S without one,
// which is a connection that went without a word.
const RUNNER = `# <folder in the home> <bytes of the archive that comes first on stdin>
# Builds and runs every program of the archive with the course toolchain and
# prints an archive of what came back. One folder a program under programs/:
# program.s and, where the program has them, stdin, args (one argv token a
# line), vfs/ (its files), keys (typed on a terminal), limit (seconds), and
# flags or split/ (the README's way to build a program gcc refuses).
ROOT="$HOME/$1"
mkdir "$ROOT" || exit 1
job=
watch=
leave() {
  trap - EXIT
  trap "" HUP INT TERM PIPE
  # The job is a process group of its own: the program and all it was run by.
  [ -n "$job" ] && kill -KILL -- "-$job" 2> /dev/null
  [ -n "$watch" ] && kill -KILL -- "-$watch" 2> /dev/null
  # By number. The watch ends as it sends its signal, and bash can then lose
  # its end: a bare wait goes on for ever in bash 5.3 before its patch 10.
  wait $(jobs -p) 2> /dev/null
  for i in 1 2 3; do
    find "$ROOT" ! -type d -delete
    find "$ROOT" -depth -type d -exec rmdir {} \\;
    [ -e "$ROOT" ] || { echo "${GONE}"; break; }
    sleep 1
  done
}
trap leave EXIT
trap "exit 1" HUP INT TERM PIPE
echo "${STARTED}"
timeout 120 head -c "$2" > "$ROOT/upload.tgz"
tar -xzf "$ROOT/upload.tgz" -C "$ROOT" || exit 1
exec 3<&0 < /dev/null
# set -m gives a job a process group of its own.
set -m
(
  while [ "$SECONDS" -lt ${RUNNER_TIMEOUT_S} ] && read -r -t ${SILENCE_S} -u 3; do :; done
  kill -TERM $$
) &
watch=$!
set +m

RESULTS="$ROOT/server-results"
WORK="$ROOT/work"
# gcc's own temporary files, in the folder it runs in: its messages name them.
export TMPDIR=.
mkdir "$RESULTS" "$WORK" || exit 1
shopt -s dotglob nullglob
{
  echo "date: $(date -u +%F)"
  echo "gcc: $(gcc --version | head -1)"
  echo "as: $(as --version | head -1)"
  echo "ld: $(ld --version | head -1)"
  echo "m4: $(m4 --version | head -1)"
  echo "glibc: $(ldd --version | head -1)"
} > "$RESULTS/machine.txt"

one() {
  local dir="$1" out="$2" src="$3" run="$4"
  local limit=${RUN_TIMEOUT_S} input=/dev/null flags=() argv=() parts=() tok f
  ulimit -c 0
  ulimit -f ${FILE_LIMIT_KB}
  # --foreground keeps timeout in the job's process group, which leave kills.
  # m4 is bounded: a source that defines the same alias twice makes GNU m4
  # rescan forever (the second define's first argument expands first, so
  # define(fp, x29) becomes define(x29, x29)), and an unbounded m4 stalls
  # the whole sweep on one program.
  timeout --foreground -k 2 ${M4_TIMEOUT_S} m4 "$dir/program.s" > "$src/program.m4.s" 2> "$out/m4.err"
  echo "$?" > "$out/m4.exit"
  if [ "$(cat "$out/m4.exit")" = 0 ]; then
    env -C "$src" timeout --foreground -k 2 ${GCC_TIMEOUT_S} gcc program.m4.s -o "$run/program" > "$out/compile" 2>&1
    echo "$?" > "$out/compile.exit"
  fi
  if [ ! -x "$run/program" ] && { [ -f "$dir/flags" ] || [ -d "$dir/split" ]; }; then
    if [ -d "$dir/split" ]; then
      mkdir "$src/split"
      for f in "$dir"/split/*; do
        timeout --foreground -k 2 ${M4_TIMEOUT_S} m4 "$f" > "$src/split/\${f##*/}" 2>> "$out/listed"
        parts+=("split/\${f##*/}")
      done
    else
      parts=(program.m4.s)
    fi
    [ -f "$dir/flags" ] && read -r -a flags < "$dir/flags"
    env -C "$src" timeout --foreground -k 2 ${GCC_TIMEOUT_S} gcc "\${parts[@]}" -o "$run/program" "\${flags[@]}" >> "$out/listed" 2>&1
  fi
  [ -x "$run/program" ] || return
  [ -d "$dir/vfs" ] && cp "$dir"/vfs/* "$run/"
  if [ -f "$dir/args" ]; then
    while IFS= read -r tok; do argv+=("$tok"); done < "$dir/args"
  fi
  [ -f "$dir/limit" ] && read -r limit < "$dir/limit"
  [ -f "$dir/stdin" ] && input="$dir/stdin"
  if [ -f "$dir/keys" ]; then
    env -C "$run" python3 "$ROOT/on-a-terminal.py" "$dir/keys" "$limit" "\${argv[@]}" \\
      < /dev/null > "$out/stdout" 2> "$out/stderr"
  else
    # stdbuf keeps stdout line-buffered so a program that prints and then
    # faults leaves the same bytes behind that it does on a student's
    # terminal, which is what the emulator models.
    env -C "$run" timeout --foreground -k 2 "$limit" stdbuf -oL ./program "\${argv[@]}" \\
      < "$input" > "$out/stdout" 2> "$out/stderr"
  fi
  echo "$?" > "$out/exit"
  mkdir "$out/files"
  for f in "$run"/*; do
    if [ -f "$f" ] && [ "\${f##*/}" != program ]; then cp "$f" "$out/files/"; fi
  done
}

for dir in "$ROOT"/programs/*/; do
  dir="\${dir%/}"
  id="\${dir##*/}"
  mkdir "$RESULTS/$id" "$WORK/$id" "$WORK/$id/src" "$WORK/$id/run" || exit 1
  # Without fd 3, the connection: a program's first file is its fd 3.
  set -m
  one "$dir" "$RESULTS/$id" "$WORK/$id/src" "$WORK/$id/run" 3<&- 2> /dev/null &
  job=$!
  set +m
  wait "$job"
  job=
  find "$WORK/$id" -delete
  sleep ${PAUSE_S}
done
tar -czf "$ROOT/results.tgz" -C "$ROOT" server-results || exit 1
echo "${RESULTS_START}"
base64 "$ROOT/results.tgz"
echo "${RESULTS_END}"
`;

// The keys go in once the program has drawn something and then been quiet for
// 15 ms, which is its first sleep: a game may throw away what was typed before
// that. OPOST is off so a line break stays the one byte the program wrote.
const ON_A_TERMINAL = `# python3 on-a-terminal.py <keys> <seconds> [args...]
import os, pty, select, subprocess, sys, termios, time

keys = open(sys.argv[1], "rb").read()
master, slave = pty.openpty()
attrs = termios.tcgetattr(slave)
attrs[1] &= ~termios.OPOST
termios.tcsetattr(slave, termios.TCSANOW, attrs)
program = subprocess.Popen(["./program"] + sys.argv[3:], stdin=slave, stdout=slave, stderr=slave)
os.close(slave)
end = time.monotonic() + float(sys.argv[2])
out = b""
late = False
while not late:
    if select.select([master], [], [], 0.015)[0]:
        try:
            out += os.read(master, 65536)
        except OSError:  # the program is gone
            break
    elif out and keys:
        os.write(master, keys)
        keys = b""
    late = time.monotonic() > end or len(out) > ${FILE_LIMIT_KB} * 1024
if late:
    program.kill()
code = program.wait()
sys.stdout.buffer.write(out[:${FILE_LIMIT_KB} * 1024])
sys.stdout.flush()
sys.exit(124 if late else 128 - code if code < 0 else code)
`;

// Runs one command on the server. Resolves when the connection is over, with
// what it printed and why it ended. BatchMode keeps a missing key from parking
// on a password prompt instead of failing.
function ssh(command, begin = (child) => child.stdin.end()) {
  return new Promise((resolve) => {
    const child = spawn("ssh", [...SSH_OPTS, SSH_HOST, command], { timeout: SSH_TIMEOUT_MS });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => { out += chunk; });
    child.stderr.on("data", (chunk) => { err += chunk; });
    child.stdin.on("error", () => {}); // the connection went first, and close says why
    child.on("error", (error) => resolve({ out, why: error.message }));
    child.on("close", (code, signal) => resolve({ out, why: err.trim() || `ssh ended with ${signal ?? code}` }));
    begin(child);
  });
}

function tar(...tarArgs) {
  // Relative names from the scratch folder: GNU tar takes the C: of a Windows
  // path for the name of another machine.
  const step = spawnSync("tar", tarArgs, { cwd: scratchRoot, encoding: "utf8" });
  if (step.status !== 0) throw new Error(`tar ${tarArgs.join(" ")}: ${step.error?.message || step.stderr}`);
}

// The whole reading is one connection: the programs go up its stdin, the
// results come down its stdout, and the runner takes its folder away. False
// when the person stopped it.
async function runServerSide(programs) {
  if (!SSH_HOST) throw new Error("PARITY_HOST is not set");
  fs.writeFileSync(path.join(scratchRoot, "on-a-terminal.py"), ON_A_TERMINAL.replace(/\r\n/g, "\n"));
  tar("-czf", "upload.tgz", "programs", "on-a-terminal.py");
  const upload = fs.readFileSync(path.join(scratchRoot, "upload.tgz"));
  const runner = Buffer.from(RUNNER.replace(/\r\n/g, "\n")).toString("base64");
  const folder = `parity-${crypto.randomBytes(6).toString("hex")}`;
  console.log(`\n=== server side ===\n  running ${programs.length} programs there, one at a time, in ~/${folder}`);

  let stopped = false;
  let child;
  const stop = () => {
    stopped = true;
    child.kill();
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  for (const signal of signals) process.on(signal, stop);
  let beat;
  const run = await ssh(`exec nice bash -c "$(printf %s ${runner} | base64 -d)" runner ${folder} ${upload.length}`, (started) => {
    child = started;
    child.stdin.write(upload);
    beat = setInterval(() => child.stdin.write("\n"), BEAT_MS);
  });
  clearInterval(beat);

  if (stopped) console.error("  stopped: the record stays as it was");
  let last = run.out;
  const started = last.includes(STARTED);
  if (!last.includes(GONE) && (stopped || started)) {
    // The connection went before the runner could say so. It takes its folder
    // away by itself: look, and after ten seconds remove what is left. Until
    // the runner has said that it made the folder, one of that name may be
    // somebody else's, so that is only looked at.
    const there = `"$HOME/${folder}"`;
    const gone = `[ -e ${there} ] || { echo "${GONE}"; exit; }`;
    const look = `for i in 1 2 3 4 5; do sleep 2; ${gone}; done`;
    const remove = `find ${there} ! -type d -delete; find ${there} -depth -type d -exec rmdir {} \\;; ${gone}`;
    last = (await ssh(started ? `${look}; ${remove}` : look)).out;
    if (!last.includes(GONE)) {
      process.once("exit", () => console.error(`could not see that ~/${folder} is gone from the server: look, and remove it there`));
    }
  }
  if (last.includes(GONE)) console.log("  nothing left there");
  for (const signal of signals) process.off(signal, stop);
  if (stopped) {
    process.exitCode = 130;
    return false;
  }
  if (!started) throw new Error(`the server did not answer: ${run.why}`);
  const results = run.out.split(`${RESULTS_START}\n`)[1]?.split(RESULTS_END);
  if (results?.length !== 2) throw new Error(`the runner did not finish: ${run.why}`);
  fs.writeFileSync(path.join(scratchRoot, "results.tgz"), Buffer.from(results[0], "base64"));
  // Retried: Windows refuses to delete a folder another program is reading.
  fs.rmSync(serverResultsRoot, { recursive: true, force: true, maxRetries: 10 });
  tar("-xzf", "results.tgz");
  console.log(`  results in ${serverResultsRoot}`);
  return true;
}

function readServerResults(programs, root = serverResultsRoot) {
  const out = {};
  for (const p of programs) {
    const dir = path.join(root, p.id);
    const read = (name) => {
      const f = path.join(dir, name);
      return fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
    };
    // null for a step that was not reached, NaN for a file with no number in
    // it: a full disk leaves it empty, and that is no exit 0.
    const [m4Exit, compileExit, exit] = ["m4.exit", "compile.exit", "exit"].map((name) => {
      const text = read(name);
      return text === null ? null : /^\d+\s*$/.test(text) ? Number(text) : NaN;
    });
    const cut = m4Exit === null || (m4Exit === 0 && compileExit === null);
    if (cut || [m4Exit, compileExit, exit].some(Number.isNaN)) { out[p.id] = null; continue; }
    const files = {};
    const filesDir = path.join(dir, "files");
    if (fs.existsSync(filesDir)) {
      for (const f of fs.readdirSync(filesDir)) {
        files[f] = fs.readFileSync(path.join(filesDir, f), "latin1");
      }
    }
    // timeout(1) reports 124; the runner stops before gcc when m4 fails, so
    // the m4 verdict has to carry its own wording.
    const m4Note = m4Exit === 124
      ? `m4 never terminated (${M4_TIMEOUT_S} s cap): a repeated define expands into itself`
      : read("m4.err") || `m4 exited ${m4Exit}`;
    out[p.id] = {
      built: compileExit === 0 && m4Exit === 0,
      compile: read("compile") || "",
      m4err: m4Exit === 0 ? "" : m4Note,
      stdout: read("stdout"),
      stderr: read("stderr"),
      exit,
      files,
    };
  }
  return out;
}

// ---------------------------------------------------------------------
// Comparison. The verdict is same, differs or not yet read; a difference the
// README lists carries its `entry`. The note says what actually happened,
// including the cases where parity means both sides refuse the program.
const firstDiff = (a, b) => {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
};
const head = (s) => JSON.stringify((s ?? "").slice(0, 200));

// The signal the server ends a program with where the playground has words of
// its own for it (the README's "Some faults have other words here").
const SIGNALS = [
  [/^(Segmentation fault|memory fault:|stack overflow:|stopped: tried to )/, 11],
  [/^Bus error/, 7],
  [/^(Illegal instruction|unknown instruction )/, 4],
  [/^Trace\/breakpoint trap/, 5],
];
// Programs that never end, by design. The step limit here and the time limit
// there prove no more than that neither run ended, so no other program may
// rest on it. Each is named by the hash of its text, the one in the record.
const ENDLESS = new Set([
  "2bf54d9f2f691a6f", // the pitfall whose function returns to itself, since it never saved lr
]);

// How a run ended: with an exit code, by a signal, or not at all.
function endHere(pg) {
  const words = oneLine(pg.fault);
  if (pg.blocked) return { words: "still waiting for input" };
  if (pg.capped || /^stopped after \d+ million steps/.test(words)) return { endless: true, words: "still running at the step limit" };
  if (pg.fault) return { signal: SIGNALS.find(([start]) => start.test(words))?.[1], words };
  return { exit: pg.exit === null ? null : pg.exit & 0xff, words: `exit ${pg.exit}` };
}

// timeout(1) reports 124; a signal-killed child reports 128+n.
function endThere(sv) {
  if (sv.exit === 124) return { endless: true, words: "still running at the time limit" };
  if (sv.exit > 128) return { signal: sv.exit - 128, words: `signal ${sv.exit - 128}` };
  return { exit: sv.exit, words: `exit ${sv.exit}` };
}

function compareEnds(p, pg, sv) {
  const here = endHere(pg);
  const there = endThere(sv);
  const both = `here: ${here.words}; there: ${there.words}`;
  if (here.endless && there.endless) {
    return ENDLESS.has(textHash(p))
      ? { same: true, note: `never ends, here or there -- ${both}` }
      : { same: false, note: `neither run ended, and the program is not known to be endless -- ${both}` };
  }
  if (here.signal && here.signal === there.signal) return { same: true, note: `the same fault -- ${both}` };
  if (here.exit != null && here.exit === there.exit) return { same: true };
  return { same: false, note: `they end differently -- ${both}` };
}

function compareRuns(p, pg, sv) {
  const end = compareEnds(p, pg, sv);
  const notes = [];
  if (pg.stdout !== sv.stdout) notes.push(`stdout differs at byte ${firstDiff(pg.stdout, sv.stdout)}`);
  for (const name of new Set([...Object.keys(pg.vfs), ...Object.keys(sv.files)])) {
    if (pg.vfs[name] !== sv.files[name]) notes.push(`file ${name} differs`);
  }
  const same = end.same && notes.length === 0;
  if (end.note) notes.push(end.note);
  return {
    verdict: same ? "same" : "differs",
    note: notes.join("; ") || "stdout, exit code, and files all match",
    detail: { playground: pg.stdout, server: sv.stdout },
  };
}

function compare(p, pg, sv) {
  if (!sv || (sv.built && sv.exit === null)) return { verdict: NOT_READ, note: "no result from the server for this program" };
  if (!pg.built && !sv.built) {
    // The playground's first line is the server's own words for the mistake.
    const refusal = sv.m4err || sv.compile;
    const same = refusal.includes(pg.error.split("\n")[0]);
    return {
      verdict: same ? "same" : "differs",
      note: `both refuse it${same ? "" : ", for different reasons"} -- here: ${oneLine(pg.error)}; there: ${oneLine(refusal)}`,
      detail: { playground: pg.error, server: refusal },
    };
  }
  let row;
  if (!pg.built) {
    row = {
      verdict: "differs",
      note: `the playground rejects what the server accepts -- ${oneLine(pg.error)}`,
      detail: { playground: pg.error, server: "built cleanly" },
    };
  } else if (sv.built) {
    row = compareRuns(p, pg, sv);
  } else {
    const refusal = sv.m4err || sv.compile;
    row = {
      verdict: "differs",
      note: `the server rejects what the playground accepts -- ${oneLine(refusal)}`,
      detail: { playground: "assembled cleanly", server: refusal },
    };
    const run = sv.exit === null ? null : compareRuns(p, pg, sv);
    if (LISTED[p.id] && run?.verdict !== "same") {
      return { ...row, ...run, note: `${row.note}; built the README's way: ${run?.note ?? "refused too"}` };
    }
    if (run) row.note += "; built the README's way it runs the same";
  }
  const listed = LISTED[p.id];
  if (row.verdict === "differs" && listed?.sign.test(`${row.detail.playground}\n${row.detail.server}`)) {
    row.entry = listed.entry;
  }
  return row;
}

const oneLine = (s) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, 160);

// Text placed inside one cell of a markdown table row. Backslashes are
// doubled first so one in the text cannot cancel the escape a pipe gets, and
// a line break would end the row.
const markdownCell = (s) =>
  s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r\n?|\n/g, " ");

const labelOf = (row) => (row.entry ? "listed" : row.verdict);

function report(programs, pgAll, svAll, machine) {
  const rows = programs.map((p) => ({ p, ...compare(p, pgAll[p.id], svAll[p.id]) }));
  console.log("\n=== parity ===");
  if (machine) console.log(machine.trim().split("\n").map((l) => "  " + l).join("\n"));
  const count = (list) => {
    const counts = { same: 0, listed: 0, differs: 0, [NOT_READ]: 0 };
    for (const row of list) counts[labelOf(row)]++;
    return counts;
  };
  for (const row of rows) {
    console.log(`  ${labelOf(row).padEnd(12)} ${row.p.id.padEnd(38)} ${row.note}`);
    if (row.verdict === "differs") {
      console.log(`      playground: ${head(row.detail.playground)}`);
      console.log(`      server:     ${head(row.detail.server)}`);
    }
  }
  const counts = count(rows);
  console.log(`\n  ${Object.entries(counts).map(([name, n]) => `${name} ${n}`).join("  ")}`);

  if (WRITE_REPORT) {
    const sources = [...new Set(programs.map((p) => p.source))];
    const lines = [];
    lines.push("# server-parity sweep");
    lines.push("");
    lines.push(`Generated by \`node scripts/parity-sweep.js\` on ${new Date().toISOString()}.`);
    lines.push("Not tracked: this file lives outside the repository on purpose.");
    lines.push("");
    lines.push("## toolchain");
    lines.push("");
    lines.push("```");
    lines.push((machine || "(no machine.txt)").trim());
    lines.push("```");
    lines.push("");
    lines.push("## summary");
    lines.push("");
    const cells = (name, list) => `| ${[name, ...Object.values(count(list))].join(" | ")} |`;
    lines.push(`| source | ${Object.keys(counts).join(" | ")} |`);
    lines.push("| --- | --- | --- | --- | --- |");
    for (const s of sources) lines.push(cells(s, rows.filter((row) => row.p.source === s)));
    lines.push(cells("total", rows));
    lines.push("");
    lines.push("`same` means stdout, the exit code or the signal, and every written file matched byte for byte, or that both sides refused the program in the same words. `listed` is a difference the README's list names. The `listed` and `differs` rows are in full at the bottom.");
    lines.push("");
    lines.push("## every row");
    lines.push("");
    lines.push("| program | source | verdict | note |");
    lines.push("| --- | --- | --- | --- |");
    for (const row of rows) {
      lines.push(`| ${markdownCell(row.p.id)} | ${markdownCell(row.p.source)} | ${labelOf(row)} | ${markdownCell(row.note)} |`);
    }
    const diffs = rows.filter((r) => r.verdict === "differs");
    if (diffs.length > 0) {
      lines.push("");
      lines.push("## differs, in full");
      for (const row of diffs) {
        lines.push("");
        lines.push(`### ${row.p.id}`);
        lines.push("");
        lines.push(`- source: ${row.p.source} (${row.p.how ?? row.p.note})`);
        lines.push(`- ${row.note}`);
        lines.push(`- README entry: ${row.entry ?? "NONE -- not diagnosed yet"}`);
        lines.push("");
        lines.push("```");
        lines.push(`playground: ${head(row.detail.playground)}`);
        lines.push(`server:     ${head(row.detail.server)}`);
        lines.push("```");
      }
    }
    const reportPath = path.join(scratchRoot, "report.md");
    fs.writeFileSync(reportPath, lines.join("\n") + "\n");
    console.log(`  report: ${reportPath}`);
  }
  return rows;
}

// ---------------------------------------------------------------------
// The record: what the server answered for every program in its text of that
// day, one line a program. It holds no message and no path of the server.
const COMMAND = "PARITY_HOST=<user@host> node scripts/parity-sweep.js --record";

// Everything that decides what a program does: its files, args and input.
const textHash = (p) =>
  crypto
    .createHash("sha256")
    .update(JSON.stringify([p.program, p.args, p.stdin, p.vfs, p.keys ?? ""]))
    .digest("hex")
    .slice(0, 16);

// `rows` is null when the server gave no answer: a program whose text is in the
// record keeps its line, and any other is not yet read. Its own line comes
// first, but some ids are a place in a list, so when a program is added or
// taken out, those after it have theirs under another id.
function nextRecord(previous, programs, rows, machine) {
  const lines = Object.values(previous.programs);
  const entries = programs.map((p) => {
    const text = textHash(p);
    if (!rows) {
      const old = [previous.programs[p.id], ...lines].find((line) => line?.text === text);
      return [p.id, old ?? { text, verdict: NOT_READ }];
    }
    const { verdict, entry } = rows.find((row) => row.p.id === p.id);
    return [p.id, { text, verdict, entry, how: p.how }];
  });
  const { date, ...tools } = rows
    ? Object.fromEntries(machine.trim().split(/\r?\n/).map((line) => line.split(/: (.*)/)))
    : { date: previous.date ?? null, ...previous.tools };
  return { date, tools, programs: Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : 1))) };
}

/** The old ids whose program left the site. One that moved, or whose text changed, did not. */
function droppedPrograms(previous, next) {
  const texts = (record) => new Set(Object.values(record.programs).map((line) => line.text));
  const [before, now] = [texts(previous), texts(next)];
  return Object.keys(previous.programs).filter((id) => {
    const here = next.programs[id];
    return !now.has(previous.programs[id].text) && (!here || before.has(here.text));
  });
}

const readTree = (file) => fs.readFileSync(path.join(repoRoot, file), "utf8");

/** The record, or null when it is missing, broken or names no program. */
function readRecord(read) {
  try {
    const record = JSON.parse(read(RECORD_FILE));
    const lines = Object.values(record.programs);
    return lines.length > 0 && lines.every((line) => typeof line?.text === "string") ? record : null;
  } catch {
    return null;
  }
}

/** The record --record starts from, or null when there is none yet. A broken one is refused: its readings can still be brought back. */
function recordBefore(read) {
  const record = readRecord(read);
  if (record) return record;
  try {
    read(RECORD_FILE);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  throw new Error(`${RECORD_FILE} is broken or empty, and --record does not write over it: restore the last good one from git first`);
}

function writeRecord(previous, programs, rows, machine) {
  const record = nextRecord(previous, programs, rows, machine);
  const lines = Object.entries(record.programs).map(([id, read]) => `    ${JSON.stringify(id)}: ${JSON.stringify(read)}`);
  fs.writeFileSync(
    path.join(repoRoot, RECORD_FILE),
    `{\n  "date": ${JSON.stringify(record.date)},\n  "tools": ${JSON.stringify(record.tools)},\n` +
      `  "programs": {\n${lines.join(",\n")}\n  }\n}\n`,
  );
  const dropped = droppedPrograms(previous, record);
  const unread = Object.keys(record.programs).filter((id) => record.programs[id].verdict === NOT_READ);
  console.log(`\nwrote ${RECORD_FILE}: ${programs.length} programs`);
  if (dropped.length > 0) console.log(`  no longer on the site, so dropped: ${dropped.join(", ")}`);
  if (unread.length > 0) console.log(`  not yet read: ${unread.join(", ")}`);
  if (unread.length > 0 || !rows) {
    console.error(`run this again when the server answers: ${COMMAND}`);
    process.exitCode = 1;
  }
}

/** The bold lead of every item under the README's known differences. */
function readmeEntries(readme) {
  const section = readme.split(/^## /m).find((part) => part.startsWith("Known differences from the course server")) ?? "";
  return [...section.matchAll(/^- \*\*([^]+?)\*\*/gm)].map(([, lead]) => lead.replace(/\s+/g, " ").replace(/[.,]$/, ""));
}

/** Every reason the tree may not go to main with this record. */
function recordProblems(programs, record, entries, version) {
  const why = (p) => {
    const read = record.programs[p.id];
    if (!read) return "no record of it on the course server";
    if (read.text !== textHash(p)) return "its text changed since the server read it";
    if (read.verdict === "same") return null;
    if (read.verdict === NOT_READ) {
      return /^\d+\.\d+\.\d+-/.test(version) ? null : `not yet read on the server, which only a pre-release may ship (this is ${version})`;
    }
    if (read.verdict !== "differs") return `the record gives it "${read.verdict}", which is no verdict`;
    if (!read.entry) return "the server does something else, and the README's list does not name it";
    return entries.includes(read.entry) ? null : `the README's list has no entry "${read.entry}"`;
  };
  const ids = new Set(programs.map((p) => p.id));
  const gone = Object.keys(record.programs).filter((id) => !ids.has(id));
  return [
    ...programs.flatMap((p) => (why(p) ? [`${p.id}: ${why(p)}`] : [])),
    ...gone.map((id) => `${id}: the record names it, and the site no longer has it`),
  ];
}

function check(programs, read = readTree) {
  const record = readRecord(read);
  if (!record) {
    console.error(`${RECORD_FILE} is missing, broken or empty: restore the last good one from git, then run ${COMMAND}`);
    process.exitCode = 1;
    return;
  }
  const { version } = JSON.parse(read("package.json"));
  const problems = recordProblems(programs, record, readmeEntries(read("README.md")), version);
  if (problems.length === 0) {
    console.log(`\nthe server record of ${record.date} holds for all ${programs.length} programs`);
    return;
  }
  console.error(`\nthe server record fails:\n  ${problems.join("\n  ")}`);
  console.error(`write it again and commit it (a new difference needs a fix or a README entry first): ${COMMAND}`);
  process.exitCode = 1;
}

// ---------------------------------------------------------------------
async function main() {
  const programs = enumerate(loadWebModules());
  if (CHECK) {
    check(programs);
    return;
  }
  const previous = RECORD ? recordBefore(readTree) : null;
  fs.mkdirSync(scratchRoot, { recursive: true });
  materialize(programs);
  const pgAll = runPlaygroundSide(programs);
  if (PLAYGROUND_ONLY) {
    const refused = programs.filter((p) => !pgAll[p.id].built);
    for (const p of refused) console.log(`  REFUSED ${p.id}: ${oneLine(pgAll[p.id].error)}`);
    return;
  }
  // Results already here may be of an older text than the one hashed now.
  if (RECORD && SERVER_ONLY) throw new Error("--record reads the server: leave out --server-only");
  if (!SERVER_ONLY) {
    try {
      if (!(await runServerSide(programs))) return;
    } catch (error) {
      if (!previous) throw error; // no --record, or no line to keep
      console.error(`  no reading: ${error.message}`);
      writeRecord(previous, programs, null);
      return;
    }
  }
  const machinePath = path.join(serverResultsRoot, "machine.txt");
  if (!fs.existsSync(machinePath)) {
    throw new Error(`no server results at ${serverResultsRoot}; run without --server-only first`);
  }
  const machine = fs.readFileSync(machinePath, "utf8");
  const rows = report(programs, pgAll, readServerResults(programs), machine);
  if (RECORD) {
    writeRecord(previous ?? { programs: {} }, programs, rows, machine);
    check(programs);
  }
}

// A test loads the report helpers without starting a sweep.
if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {
  RUNNER, check, compare, droppedPrograms, enumerate, listOf, loadWebModules, markdownCell, materialize, nextRecord,
  readServerResults, readmeEntries, recordBefore, recordProblems, runServerSide,
};
