# Testing

The tests come in four layers:

- Rust tests in `emulator/`: unit tests beside the code, and integration
  suites in `emulator/tests/`, one file per suite.
- A vitest suite in `web/` for the site's logic and components.
- `scripts/verify-corpus.js`, which runs the playground's example programs
  through the Node.js copy of the emulator.
- The feature checks in `scripts/features/`, which use the built site in a
  browser the way a student does. [CONTRIBUTING.md](CONTRIBUTING.md#feature-checks)
  says how to run them and how to add one.

Every command below assumes you have built both copies of the emulator, as
the README's [Run it locally](../README.md#run-it-locally) does. Each run
prints its own counts.

## Before you open a pull request

From the repository root:

```bash
cargo test --manifest-path emulator/Cargo.toml
node scripts/verify-corpus.js
```

From `web/`:

```bash
npm run lint
npm run typecheck
npm test
```

If the change shows up on the site, also try it in `npm run dev`. These are
the checks in the pull request template.

For a change to what a page shows or does, also run the
[feature checks](CONTRIBUTING.md#feature-checks) of the areas it touches. CI
runs all of them on a pull request into `main`.

## Rust

Run the whole suite from the repository root:

```bash
cargo test --manifest-path emulator/Cargo.toml
```

For a faster loop, run only the unit tests, or one integration suite, or the
tests whose names contain a word:

```bash
cargo test --manifest-path emulator/Cargo.toml --lib
cargo test --manifest-path emulator/Cargo.toml --test heap_stubs
cargo test --manifest-path emulator/Cargo.toml --test stepping paused_snapshots
```

A few suites are worth knowing by name:

- `c_corpus`: 101 small C programs, compiled by gcc on an AArch64 Linux
  server, whose assembly must print the same output and exit with the same
  code as the real machine did. The `-O0` tier runs on every pull request. The
  two `-O2` tiers are ignored there because they triple the time; run them
  with `cargo test --manifest-path emulator/Cargo.toml --test c_corpus -- --ignored`.
  Adding a program needs a cross compiler and qemu-user on Linux; the steps
  are in [emulator/tests/c-corpus/README.md](../emulator/tests/c-corpus/README.md).
- `simd` and `simd_behaviour`: every Advanced SIMD form GNU `as` accepts, as
  captured on the course server, with the 32-bit word each assembles to and
  the registers and memory each changes. The emulator must match both. The
  capture files are regenerated from the server, never edited by hand.
- `error_parity`: the mistakes students make most, such as a missing `main`,
  a misspelled label, or a stack frame that is not a multiple of 16. Each case
  in `emulator/tests/error-parity/` has the program and what the course server
  printed for it (`<case>.server.txt`). The playground's message must start
  with the server's own line and add one line saying what to change.
- `common_mistakes`: 127 slips, one at a time, in one small program that works:
  a misspelled name, a missing comma, a number that does not fit.
  `emulator/tests/common-mistakes.txt` has what a student reads for each: the
  word that is marked, what is wrong, the fix when it is certain, and the
  server's words where they are known. Each fix, put in the marked word's
  place, must build. A second test starts from the programs the site ships and
  makes one slip in a line: a character left out, typed twice, swapped with the
  next or with its neighbour on the keyboard, a blank, a mark or an operand too
  many or too few, another width, capitals. It puts in the
  fix, or the one name of a "Did you mean", and with a fix the program must run
  like the one it started from. No other advice is followed. The
  suite takes a sample; this takes every slip on every line, in some minutes:
  `cargo test --release --test common_mistakes -- --ignored --nocapture`.
- `operand_shapes`: which registers and numbers each instruction takes. The
  8,103 lines in `emulator/tests/operand-shapes.txt` are grouped under the
  answer GNU `as` 2.42 gives each one. A line it builds must build here, and a
  line it refuses must be refused here, in the same words or with the advice
  alone, never in other words. The advice gives no line to write; a word it
  gives in place of another must build. The file is written from the
  assembler's output, never by hand.
- `gnu_spellings`: the less common ways to write an instruction, such as
  `bics`, `mov x0, x1, lsl 2`, `fmov d0, .5` or a shift amount that is a
  sum, and where a branch or `adr` goes when its target is a sum with a label
  in it. `emulator/tests/gnu-spellings.txt` has the 32-bit word GNU `as` 2.42
  writes for each line and what the line does to one fixed state under qemu,
  with the carry flag clear and set. The emulator must match all three. The
  file is written from the two tools' output, never by hand.
- `directives`: what each directive lays down in each section, where a label
  or a `#` comment may stand, and what is refused.
  `emulator/tests/directives.txt` has 557 short programs with the bytes and
  symbols GNU `as` and `ld` 2.42 give each one, or the first line of their
  refusal. The emulator must match them, and warn about the same programs when
  the assembler makes up a number, cuts one, or leaves a line out. The file is
  written from the tools' output, never by hand. The suite also runs `fgetc`,
  `svc` with any number, and a program in two files against what qemu prints,
  and holds 19,404 programs in which one macro call sets three names to the
  same programs with those lines written out.
- `equates`: what a name set with `=` is worth when it is set more than once,
  read above its line, or made of others. `emulator/tests/equates.txt` has 352
  programs of two to six names, in one file or two, some with their lines in
  m4 macros, and every byte GNU `as` and `ld` 2.42 give each one, or their
  refusal. A script wrote both, and the file is never edited by hand.
- `statements`: whether the text after a `;` runs or is a comment.
  `emulator/tests/statements.txt` has 278 short programs. Each says which texts
  GNU `as` and `ld` refuse, by themselves or beside another of its texts, and
  how qemu ends the program once those are comments. `statement-texts.txt` has
  3,114 single texts, formulas of one to five terms and what the site's
  comments say, with whether `as` and `ld` take each. Both mark the texts that
  the tools take and that are comments here because they give a register's name
  a meaning. A program with such a text must do what it does with a `//` in
  place of the `;`. The suite also puts sets of texts into programs in every
  order, and the same ones must run each time, makes object files of texts whose
  names the file lacks, and bounds the time a source with tens of thousands of
  `;` takes.
- `semicolons`: which lines the page says something of for a text after a `;`.
  `emulator/tests/semicolons.txt` has 193 short programs with whether GNU `as`
  finds something other than blanks, a comment or another `;` after a `;` of
  what GNU m4 writes. A script wrote it from the tools' answers, and the file
  is never edited by hand. The suite also bounds the time a source of half a
  megabyte takes.
- `reference_consistency`: [instruction-reference.md](instruction-reference.md)
  must list exactly the mnemonics the assembler accepts.
- `bounds`: the limits that stop a runaway program, and the caps on the
  stack view's records. Its three slowest tests are ignored on pull requests
  and run weekly in release mode. The m4 budget, the cap on warnings, the
  library-call hand-back and the filled `.space` bound are tested beside
  their code, and `step_back_memory` checks, at the allocator, that the
  step-back history stays in proportion to what its steps wrote.
- `any_word` and `any_source`: seeded tests that nothing makes the emulator
  panic. `any_word` (`emulator/tests/any_word.rs`) sends 500,000 random
  32-bit words through the decoder, one step of the machine, and the
  disassembler. `any_source` (`emulator/tests/any_source.rs`) sends 4,000
  sources up to the editor's 1 MiB cap, a quarter random bytes and the rest
  lines built from the assembler's mnemonics, directives, and library names,
  through the lint, both assemblers, the loader, and the message a refusal
  becomes; then it gives every instruction each kind of operand, and none, in
  each place. An error, a fault, or a halt passes; a panic fails and names the
  seed and the case. The seed is fixed, so a rerun repeats every case in order:
  `cargo test --manifest-path emulator/Cargo.toml --test any_word`.

On Windows, if a debug test build fails with
`LNK1104: cannot open file ... build_script_build-*.exe`, antivirus is
quarantining a cargo build script. Add `--release`.

## Web

From `web/`:

```bash
npm test
```

To run one test file, or every test in a folder:

```bash
npx vitest run lib/test/playground/file-map.test.ts
npx vitest run lib/test/playground/
```

Tests sit in a `test/` folder that mirrors the code
(`web/lib/test/<group>/`, `web/components/test/<group>/`). Tests that check
the shipped lessons, exercises, and examples as a whole are in
`web/lib/test/content/`. The runner loads `web/vitest.setup.ts`, which adds
the `window.matchMedia` that jsdom lacks. Use plain DOM assertions;
`@testing-library/jest-dom` is not installed.

On a busy machine, jsdom tests can run past their 5-second timeout. If they fail
only on timeouts, run fewer at once with `npm test -- --maxWorkers=4`.

## Example programs

From the repository root:

```bash
node scripts/verify-corpus.js
```

It runs every example in `web/public/examples/cpsc355/` that has a fixture in
`fixtures/` and checks its output, its exit code, and the files it wrote. Then
it assembles every example, fixture or not. It loads `web/lib/wasm-node/`, so
rebuild that after an emulator change. Run it whenever you change the
assembler, the executor, or an example.

## Compare with the course server

`scripts/parity-sweep.js` runs the programs the site ships (the examples, the
lesson programs, the exercise starters and their reference answers, the
reference, pitfall, and calling-convention programs, the home page's program,
and the two starters in [authoring-content.md](authoring-content.md)) in the
emulator and with the course toolchain (`m4`, then `gcc`) on the course server,
and compares the output, the exit code, and the files written, byte for byte.
It runs on request, because the server half needs ssh access to that server
with a key, and `PARITY_HOST` set to your login there (`user@host`). Without
it, run the emulator half alone:

```bash
node scripts/parity-sweep.js --playground-only
```

It writes the programs and each side's results under
`aarch64-playground-parity` in the OS temp folder, or under `PARITY_SCRATCH`
if you set it, never in the repository. A run with both halves also writes a
`report.md` there with one row per program. On the server it runs one program
at a time, with a limit on its time and on the size of what it writes, and
pauses after each. The 714 programs take about six minutes.

The run on the server is one connection and one new folder in your home there,
and the runner takes that folder away itself when it ends. It also ends, within
about 30 seconds, when the connection goes: on Ctrl+C, a closed terminal, or a
lost network. The script then looks once whether the folder is gone, and
when it cannot see that, its last line names the folder to remove. Only a
runner that is killed outright or a server that restarts can leave it behind.
`web/lib/test/content/parity-runner.test.ts` holds the runner to this with a
stand-in for ssh, for a run stopped with Ctrl+C, a connection that closes, and
a runner that is killed. No test covers a network that goes silent while the
connection stays open; that was tried by hand. The test gives each run a home
with nothing to lose and shuts it off from the rest of the machine, which takes
Linux and root, so CI runs it and a test run on your machine skips it.
`parity-sweep.test.ts` beside it holds that what a full disk leaves on the
server, an empty file, never counts as a result.

Two runs are the same when they print the same, end the same way, and write the
same files. What a program writes to its error output is not compared.

- **A crash** is the same only when it is the same fault: the playground's
  message has to stand for the signal that ended the program on the server.
- **A program the assembler refuses** is the same only when the server refuses
  it in the words the playground's message starts with.
- **A program that never ends** cannot be compared to its end: the playground
  stops it at a number of steps, and the server's run at 10 seconds. That proves
  only that neither ended, so it counts as the same for one program alone,
  whose endless loop is its lesson. `ENDLESS` in the script names it by the hash
  of its text, so a change to it needs its new hash there. For any other it is a
  difference.

An example that waits for a person gets a session that comes out the same every
time (`SESSIONS` in the script). `calc` and `two-sum` run their console face,
and `dsav` a typed session through all its modules. `deadzone` and `snake` run
on a terminal with a key for each frame, `snake` in its menu only, because a
game takes its luck from the kernel. `flappy` draws 240 ticks of its autopilot
from a fixed seed.

A program that differs for a reason the README lists is named in the script
with that entry (`LISTED`). When gcc on the server refuses it, it is also built
the way the entry says, such as with `-lm`, and has to run the same after that.

### The server record

`node scripts/parity-sweep.js --record` does the same and writes
`scripts/server-record.json`: the day, the server's tool versions, and one line
for each program with a hash of its files, arguments, and input, and the
verdict, which is `same`, `differs`, or `not yet read`. A difference the README
lists carries the title of its entry, and an example with a session says how it
was run. A reference program or a pitfall is named by its place in its list, so
when one is added or taken out, the lines after it change their names and keep
the rest.

`node scripts/parity-sweep.js --check` holds that file to the tree, in about a
second, with no server. CI runs it on every pull request into `main`. It fails
for a program with no line, for a line whose program is gone, for a program
whose files, arguments, or input changed since, and for one that differs without
an entry in the README's list. A record that is missing, broken, or empty
fails, and so does a kind of program the script finds none of. The hash is of
the programs and not of the emulator, so a change to the emulator alone does
not ask for a new reading. A program not yet read passes only while the version
in the root `package.json` is a pre-release, such as `2.11.0-rc.1`.
[Releasing](DEPLOY.md#releasing) says when to write the record again.

### What the comparisons found

The site's programs were read on the server on 2026-12-25. The other counts are
from 2026-12-26, against answers recorded earlier:

- **The site's programs.** The sweep covers 714: 30 examples, 78 lesson
  programs, 71 exercise programs (68 starters and the programs of 3 frame
  exercises), the 68 reference answers, 385 reference programs, 72 pitfalls,
  the calling-convention guide's 7 programs, the home page's program, and the
  two starters in [authoring-content.md](authoring-content.md). 710 give the
  same output, exit code, and written files, byte for byte, or both sides
  refuse to build them. The other 4 differ, each for a reason the README's list
  gives: the math functions (`calc`), a `_start` program (`snake`), an example
  whose files define the same names, which GNU m4 cannot read as one pasted file
  (`dsav`), and an unfinished exercise starter that prints registers it never
  set. Built the way the README says, the three examples run the same too.
- **C programs.** `c_corpus` holds 101 programs compiled by gcc on the
  server, at three optimization levels. 98 print the server's output and exit
  with its code at every level; the other 3 crash on purpose and must stop
  with the playground's own fault message.
- **Error messages.** `error_parity` holds 15 common mistakes with the
  server's own error on record, and `common_mistakes` 78 with GNU `m4`, `as`
  and `ld`'s.
- **Vector instructions.** Each of the 2,208 Advanced SIMD forms in
  `emulator/tests/simd-inventory.txt` assembles to the word GNU `as` gives on
  the server, and the results match the server's in all 6,615 recorded cases
  in `simd-behaviour.txt`.
- **Recorded runs.** 2,224 server runs of programs written for course-style
  exercises, picked because an earlier version of the playground and the
  server disagreed on them, kept outside the repository. 1,169 now agree: the
  same kind of result (refused when building, refused when linking, crashed,
  ran out of time, or finished) and, for a run that finished, the same output
  and exit code. Most of the others come from the differences the README lists.
  The largest group, 559 runs, is code in `.data`.

The README's [Known differences from the course server](../README.md#known-differences-from-the-course-server)
lists those differences, each with what to write instead.

## Size and speed

From `web/`, after `npm run build`:

```bash
npm run size
```

It checks each budget in the `size-limit` list in `web/package.json` (the
route chunks, the lazy editor and terminal, the lazy stack frames view, frame
cards, and call card, the emulator's `.wasm`, the stylesheets, and two index
payloads), then runs `scripts/bundle-budget.js` for
the shared chunks the home page and the playground load. That script also
fails when any copy of DOMPurify in the built chunks is older than the version
`overrides` pins in `web/package.json` (docs/security.md, "Dependencies").

`npm run lighthouse` and `npm run lighthouse:mobile` measure a production
server that is already running on <http://localhost:3000> (`npm run start`).
Run each three times and take the median; one run can move several points.
These are unthrottled local numbers, so compare them only with each other.
On Windows, Lighthouse can exit with code 1 after writing its report, when it
cannot delete its temporary Chrome folder; the report is still complete.

`npm run smoke:firefox` opens the playground in Firefox through Playwright,
checks the security headers, and waits for the editor to appear. It opens
`/playground` on the origin in `SITE`, which defaults to
<http://localhost:3000>, so start `npm run start` first:

```bash
npx playwright install firefox
npm run smoke:firefox
```

The first command downloads Playwright's Firefox, once per machine. A local
server logs errors for Vercel's two analytics scripts, which exist only on
Vercel. In Chrome, each script logs a 404 error and a refused-script error.
In Firefox, each logs one blocked-script error, which the smoke test prints
and ignores.

`npm run smoke:browser` drives the playground in Chromium instead, without the
header check: it loads a program from a share link, assembles it, steps five
instructions and reads two registers, runs it to its console output, and opens
a share link with two checks, one right and one wrong, expecting one pass and
one fail. Then it checks the stack frames: it opens the locals example
(`web/public/examples/cpsc355/locals.s`) from a share link, steps to its
`scanf`, types `7 4` into the console, takes one more step, which returns
from `scanf` into `main`, and reads the
stack tab's frames, expecting `a_s = 7` in the box at `fp + 16` and `b_s = 4`
in the box at `fp + 20`, where the course's slides put them. It builds every
link with the site's own share encoder (`web/lib/playground/share.ts`), so a
change to the link format reaches the test. It also fails on any console or
page error except the analytics errors above and a missing favicon, the same
filter the Firefox test uses (`scripts/smoke-noise.mjs`). It reads `SITE` the
same way. With the maintainer's bypass value in the `PROBE_TOKEN` environment
variable, every request the page makes to the site carries it in the
`x-playground-probe` header. The browser's own check for a new service worker
goes without it. So the same test can run against
<https://aarch64-playground.com>, whose firewall answers scripts with a
challenge. The test never prints the value. Start a production server:

```bash
npm run build
npm run start
```

When the server prints `Ready`, run the test in a second terminal, also from
`web/`. Run `npx playwright install chromium` there first, or set
`CHROMIUM_PATH` to an installed Chromium:

```bash
npm run smoke:browser
```

## What CI runs

`.github/workflows/check.yml` runs on every push and pull request to `main` and
`integration`, and weekly. Its jobs start together, and each one first checks
which files changed (`.github/scripts/classify-changes.js`). On a pull request
a job with nothing to check skips its steps and passes. A pull request into
`main` always builds the site, runs the feature checks on that build, and
checks the server record, whatever it changes. Beyond that, a docs change runs
nothing, except the two docs the tests read. `docs/authoring-content.md` runs
`wasm`, `corpus`, `web-build`, and `web-test`, and
`docs/instruction-reference.md` runs those four and `rust`. A lesson or
example change skips lint and typecheck, and a change under `emulator/tests/`
runs only the Rust jobs, except the error-parity cases, the one corpus
program the web tests read, and `c_corpus.rs` (a web test holds the name
`cargo test` skips to it), which also run `wasm`, `corpus`, `web-build`, and
`web-test`. The three web files the `wasm_codes` test reads,
`web/lib/emulator/call-cards.ts`, `stack-frames.ts` and `clobber-note.ts`,
also run `rust`. A change to
`scripts/vercel-build.sh` runs none of the Rust jobs:
CI never runs that script, `web-static` checks its
toolchain pins against the workflows, and `web-test` runs
`vercel-build.test.ts`, which checks that the script holds every download to
a pinned hash. A change to a workflow, or to a file no
rule names, runs everything, and so do a push to `main`, the weekly run, and
the pull request from `integration` to `main`.
The example catalog, `web/lib/playground/example-catalog.ts`, also runs
`rust`: `frames.rs` and `filler_examples.rs` read its helper lists. So does
the editor's completion list, `web/lib/asm/asm-completion.ts`: `stub_table.rs`
holds its library calls to the stub table.

A push to `integration` runs only `wasm`, `web-build`, and the gate job, which
it names `ci (cache warm-up)`. `wasm` and `web-build` refill the caches that
pull requests into `integration` restore, and `web-build` skips its browser
smoke there. The pull request from `integration`
to `main` tests the same changes, so a push to `integration` with no such pull
request open runs no tests.

- `wasm`: builds both emulator bundles, or restores them from a cache keyed on
  the emulator's sources.
- `rust`: `cargo test` without the C corpus, plus the corpus split across
  three jobs (`CORPUS_SHARD=1/3` and so on).
- `corpus`: `node scripts/verify-corpus.js`, then
  `node scripts/check-course-style.js`, which holds the site's own programs to
  `.balign 4` before each exported function and `ldr xN, =label` for
  addresses.
- `web-static`: a check that the Rust and wasm-pack versions in the workflows
  match the ones `scripts/vercel-build.sh` deploys with
  (`.github/scripts/check-pins.js`), the dependency audit, a check that
  `security.txt` is at least 30 days from its expiry date, `npm run lint`, and
  `npm run typecheck`.
- `web-build`: `npm run build`, a check that the lazy chunks the size budgets
  name (Monaco, its worker, the terminal, xterm, the frames view, the frame
  cards, and the call card) exist, since a budget
  whose files match nothing passes, and `npm run size`. Then, on the same
  build, `next start` and `scripts/browser-smoke.mjs` in Chromium, so any
  change that runs the build runs the smoke too. The smoke stays on its last
  page for 13 seconds after the file of the editor's worker was last asked for
  or answered, because the page reports a worker that failed only after 10.
- `server-record`: on a pull request into `main` only,
  `node scripts/parity-sweep.js --check`, which holds
  [the server record](#the-server-record) to the programs in the tree and to
  the README's list. It needs no server.
- `features`: on a pull request into `main` only, every
  [feature check](CONTRIBUTING.md#feature-checks) in Chromium, WebKit, and
  Firefox. It starts when `web-build` is done and opens the build that job
  made. WebKit is the slowest, so its checks are split over several jobs, and
  `check-workflow.test.ts` fails when a file of `scripts/features/checks/` is
  in none of a browser's jobs, or in two. A job that fails uploads a picture of
  each failure and a `results.json` with every result.
- `web-test`: `npm test` split into six shards.
- `coverage`: on pushes to `main`, the weekly run, and the pull request from
  `integration` only, merges the shards' coverage and fails if it drops below
  the floors in `web/vitest.config.mts`.
- `ci`: fails if any job above failed or was cancelled. It is the one check a
  pull request needs to pass.

Three more workflows run weekly: `bounds.yml` (the slow limit tests),
`corpus.yml` (rebuilds the C corpus with a cross compiler and qemu, and
replays the `-O2` tiers), and `refresh-stars.yml` (see [DEPLOY.md](DEPLOY.md)).
`browser.yml` runs every night: the Chromium smoke test and the Firefox one
against a production build, whatever changed.

## Once a term

`emulator/tests/local_corpus.rs` runs every `.asm` and `.s` file in a folder
kept outside the repository, for course programs the repository cannot
include. CI never has that folder. Once a term, refresh it and run:

```bash
LOCAL_CORPUS_DIR=<folder> cargo test --manifest-path emulator/Cargo.toml --test local_corpus -- --nocapture
```

Without `LOCAL_CORPUS_DIR` the suite prints a skip line and passes.
