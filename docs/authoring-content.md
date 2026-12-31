# authoring content

The playground ships two kinds of study content: lessons at `/learn` and
exercises at `/practice`. Each is a single JSON file you add to the repo. No
application code, no database: drop a file in the right folder and it shows up.

## where files live

- a lesson is `web/content/lessons/<slug>.json`
- an exercise is `web/content/exercises/<slug>.json`

The `slug` is the file name without `.json` and becomes the page URL, so keep
it unique and url-safe: lowercase letters and digits joined by single dashes,
like `adding-two-registers`. The index lists every file in the folder and
sorts by the `order` field, so `order` sets the sequence. Lessons and
exercises number it differently; their sections below say how.

Long text fields are Markdown (a lesson's prose, an exercise's prompt). They
render through a sanitizer: headings, lists, links, and inline code work, raw
HTML is stripped. Write Markdown, not HTML.

Every file is validated against the schema below when it loads. A missing or
wrong-typed field shows a clear error instead of rendering, so a malformed
file is hard to ship by accident.

## lessons

Metadata plus an ordered list of content blocks.

Metadata:

- `title`: the heading, a non-empty string, in sentence case. Capitalize
  the first word and any proper noun or identifier that carries its own
  spelling (AArch64, ARMv8, `printf`, `.data`, `x19`), and nothing else.
  No trailing period, and no "in ARMv8 AArch64 Assembly" suffix: every
  page here is that, and the suffix pushes the words that tell one lesson
  from another off the end of an index card. Keep it under 60 characters,
  about what a search result shows.
- `slug`: url-safe kebab-case, matching the file name.
- `order`: the index sorts by this; a number or string. The page numbers
  each lesson by its position (4.1, 4.2, and so on), so `order` need not be
  whole. To put a lesson between two others, give it a half order, such as
  12.5 between 12 and 13, instead of renumbering every lesson after it.
- `lastUpdated`: the day you last changed the lesson, as `YYYY-MM-DD`. The
  sitemap tells search engines this date, so set it to today whenever you
  edit the file. A shipped file without it fails the content tests.
- `summary`: optional one-line blurb for the index card. Say what the
  reader will be able to do, not that the lesson covers a topic. It is
  also the page's search-result snippet, so keep it under 155 characters
  and different from every other page's.
- `tags`: optional list of strings for the index filter. A tag is
  lowercase, written with spaces rather than dashes, and names a concept
  a reader would search for instead of restating the title. The shipped
  lessons use these between them: armv8 basics, arrays, binary
  arithmetic, binary logic, bitwise, branching, command-line arguments,
  conditionals, external data, floating point, format strings, frame
  pointer, immediates, input and output, loops, memory and the stack,
  post-test loop, pre-test loop, printing, registers, stack, strings,
  subroutines, system architecture, variables. Most of them match a
  practice topic. Reuse one of those unless the lesson teaches something
  none of them names.

`body` is an ordered, non-empty list of blocks. Each block's `type` selects
its remaining fields:

- `{ "type": "prose", "markdown": "..." }`: a passage of Markdown.
- `{ "type": "code", "language": "asm", "source": "..." }`: a read-only
  listing with a corner copy button. `language` is `asm`, `c`, or `text`. An
  `asm` listing that is a whole program (it has a `main:` label) also gets a
  button to open it in the playground. A fragment, and every `c` or `text`
  listing, renders without one: a fragment alone fails to link, and the
  emulator only runs assembly.
- `{ "type": "callout", "variant": "note", "markdown": "..." }`: a
  highlighted aside. `variant` is `note`, `warning`, `pitfall`, or `prereq`.
- `{ "type": "editor", "starter": "...", "args": "...", "stdin": "...",
  "expectedOutput": { "stdout": "...", "exitCode": 0 } }`: an inline editor
  the reader can run and change in place. Only `starter` is required.
  `args` and `stdin` are optional. `expectedOutput` is optional in the
  schema but every shipped editor carries one: `stdout` is exactly what the
  program prints when it runs with the block's own `args` and `stdin`, byte
  for byte, and `exitCode` (0 to 255) is the exit status, which can be left
  out when the lesson never mentions it. A test runs every lesson program on
  the emulator with its input closed after `stdin`, the way `./program <
  file` runs on the servers, and fails when the output differs, so write the
  value from a real run on the servers, never from memory.

`web/content/lesson-drawings.json` holds a small drawing of each lesson's
longest run, up to 500 steps, made from its editors. After you add a lesson or
change a program in one, run `npm run drawings` in `web/` and commit the file
with the lesson; a test fails until the two agree.

Blocks render top to bottom. Every lesson after the first two opens with a
`prereq` callout, and every lesson ends with a `## Check yourself` heading, a
`note` callout holding the numbered answers, and a `## Practice` list.

### the practice links

`## Practice` lists the exercises and theory sets that go with the lesson,
each with one line on what it practises. The site reads these links too:
every `[text](/practice/<slug>)` link in a lesson's prose or callouts (code
blocks are skipped) becomes a card in the list at the foot of the page, with
coding exercises, theory sets and frame drawings apart. Tests hold the links
to four rules:

- A link to an exercise that does not exist fails the build.
- The link text is the exercise's `title`, the title with its difficulty in
  brackets, or the difficulty alone after a sibling named in full, the way
  the foot card names it. Renaming an exercise means updating the lessons
  that link to it.
- Every lesson links at least one coding exercise and one theory set.
- Every practice topic has both coding exercises and theory sets, except
  `architecture` and `binary-logic`, which are worked by hand and have no
  coding side.

### a worked lesson

The program this lesson teaches:

```asm
// add two registers and print the sum
define(a, x19)
define(b, x20)

        .data
fmt:    .string "sum = %lld\n"

        .text
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp

        mov     a, 6                        // first value
        mov     b, 7                        // second value
        add     a, a, b                     // a now holds the sum

        ldr     x0, =fmt
        mov     x1, a
        bl      printf

        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
```

`source` and `starter` are JSON strings, so each line break is written as
`\n`. Saved as `web/content/lessons/adding-two-registers.json`:

```json
{
  "title": "Adding two registers",
  "slug": "adding-two-registers",
  "order": 2,
  "lastUpdated": "2026-09-27",
  "summary": "Load two values, add them with the add instruction, and print the result.",
  "tags": [
    "registers",
    "immediates"
  ],
  "body": [
    {
      "type": "prose",
      "markdown": "The `add` instruction takes two source registers, adds them, and writes the result to a destination register. The destination can be one of the sources, so `add a, a, b` reads as \"a becomes a plus b\"."
    },
    {
      "type": "code",
      "language": "asm",
      "source": "// add two registers and print the sum\ndefine(a, x19)\ndefine(b, x20)\n\n        .data\nfmt:    .string \"sum = %lld\\n\"\n\n        .text\n        .balign 4\n        .global main\nmain:\n        stp     x29, x30, [sp, -16]!\n        mov     x29, sp\n\n        mov     a, 6                        // first value\n        mov     b, 7                        // second value\n        add     a, a, b                     // a now holds the sum\n\n        ldr     x0, =fmt\n        mov     x1, a\n        bl      printf\n\n        mov     w0, 0\n        ldp     x29, x30, [sp], 16\n        ret\n"
    },
    {
      "type": "callout",
      "variant": "note",
      "markdown": "`add` also accepts a small immediate in place of the second register, so `add a, a, 1` adds one to a register without loading the constant first."
    },
    {
      "type": "editor",
      "starter": "// change the two values and run to watch the sum follow\ndefine(a, x19)\ndefine(b, x20)\n\n        .data\nfmt:    .string \"sum = %lld\\n\"\n\n        .text\n        .balign 4\n        .global main\nmain:\n        stp     x29, x30, [sp, -16]!\n        mov     x29, sp\n\n        mov     a, 6\n        mov     b, 7\n        add     a, a, b\n\n        ldr     x0, =fmt\n        mov     x1, a\n        bl      printf\n\n        mov     w0, 0\n        ldp     x29, x30, [sp], 16\n        ret\n",
      "expectedOutput": {
        "stdout": "sum = 13\n",
        "exitCode": 0
      }
    }
  ]
}
```

The example leaves out the opening callout and the closing sections to stay
short. A shipped lesson needs them.

## exercises

An exercise is a coding sheet (a prompt, starter source, and acceptance
criteria checked by running the reader's program), an interactive question
set graded in the page, or a frame drawing (a program paused inside one
function, whose frame the reader fills in).

Fields every variant carries:

- `title`: the heading, a non-empty string, in the same sentence case as
  a lesson title, and with no difficulty word in it: `difficulty` carries
  the tier and the index prints it as its own chip. The page's metadata
  title composes the two as `<title> (<difficulty>)`, so the three sets of
  a theory family still get three distinct browser tabs and share cards
  while the heading on the page stays bare. Keep that composed title under
  60 characters.
- `slug`: url-safe kebab-case, matching the file name.
- `order`: a number or string. Every exercise is sorted by it (two numbers
  by value, anything else as text, a tie by file name), and an exercise's
  sheet number, `5.N` on its page and its `/practice` row, is its place `N`
  in that list, so a new exercise moves the number of every exercise sorted
  after it up by one. `/practice` groups the rows by side (see `variant`)
  and then by `topic`, keeping `order` within a topic. Nothing checks that
  two files share a number, so look before you pick.
- `topic`: optional string; the practice page groups exercises under it.
  The sixteen topics, their order on the page, and their printed labels
  live in `web/lib/content/practice-topics.ts`; a topic missing from that
  table still renders (its id is the label) but sorts after every listed
  one, so a new topic wants a row there.
- `lastUpdated`: the day you last changed the exercise, as `YYYY-MM-DD`,
  as for a lesson.
- `difficulty`: optional, one of `intro`, `core`, or `challenge`.
- `prompt`: the task description, Markdown. Open with the task itself: what
  the starter gives the reader, and what the program has to do. A sentence
  that only sets a mood should become a hint ("One pass over the array is
  enough") or go. The prompt's opening sentences, without its lists and
  code, become the page's search-result snippet, and its first line,
  clipped at 140 characters, is the exercise's summary on `/practice`.
- `variant`: `write` (the default), `identify-bug`, `quiz`, `prediction`,
  `blanks`, or `frame`. The variant decides where the exercise appears:
  `write` and `identify-bug` sit with the coding exercises on the practice
  page, `quiz`, `prediction` and `blanks` with the theory sets, and `frame`
  under frame drawings, a side of its own.

The coding and theory sides stay the same length. A test fails unless there
are exactly as many theory sets as coding exercises, so a new coding exercise
ships with a new theory set in the same change, and the other way round. A
frame drawing counts on neither side.

`/practice` sends the browser one short row per exercise: the title, slug,
order, topic, difficulty, variant, and that summary. `npm run size` fails
once those rows pass 16 kB. With 139 exercises they measure about 15.8 kB:
the payload carries the build's random id, which moves the compressed size
a little from one build to the next. So keep a prompt's first line short. If
a new exercise still pushes the rows over the limit, say so in the pull
request instead of raising the limit.

The coding variants (`write`, and `identify-bug`, where the starter is a
broken program the reader fixes) add:

- `starter`: the source loaded into the editor; may be empty.
- `args`: optional command-line arguments for the run. When it is not empty
  the editor shows an args box holding it, so the reader can try others with
  run. Check always runs these authored args, whatever the box holds,
  because the expected output belongs to them.
- `stdin`: optional input for the run. Check feeds it and then ends the
  input, the way `./program < file` does on the servers, so a read past it
  sees end of file.
- `acceptance`: the criteria below.
- `hiddenCases`: more runs the reader never sees, checked once the visible
  one passes. Each is
  `{ "args": "...", "stdin": "...", "stdout": "...", "exitCode": 0, "edge": true }`:
  the program starts with `args` (optional), reads `stdin` (optional) and
  then end of input, and must print exactly `stdout` and exit with
  `exitCode` (0 to 255). `edge` marks a boundary input such as 0, a
  negative number, an empty line, no input at all, or the largest value.
  Every shipped coding exercise carries at least three cases, one of them
  an edge; a content test checks that, and runs its reference solution
  (kept beside the tests in `web/lib/test/content/exercise-solutions/`,
  never in the exercise file) against every case. A hidden run also fails
  when `main` returns with `sp` somewhere other than where it started, or
  when the program writes above `main`'s frame, into its caller's stack.
  It fails too when a call to one of the program's own functions breaks a
  rule of the stack or the registers: `sp` off a multiple of 16 at the call,
  a write over a saved `fp` or `lr`, or `fp` or one of `x19` to `x28` not
  put back. A change to one of `x19` to `x28` is only told as a note when
  the whole program uses that register as one shared variable: the function
  reads the value another function left there, or the program reads the new
  value after the call, before anything sets it. The output is compared
  first, so a function that destroys a value its caller still needs fails
  on what the program prints.
  A failing case shows the reader its input and their own output, never
  the expected text.

`acceptance.results` is a non-empty list of checks against the run:

- `{ "kind": "register", "reg": "x0", "equals": 5 }`: a register holds a value
  after the run. `reg` is `x0` through `x30`, or `sp`; `equals` is an integer.
- `{ "kind": "exit", "equals": 0 }`: the exit code.
- `{ "kind": "stdout", "equals": "..." }`: the whole output equals a string.
- `{ "kind": "stdout", "matches": "..." }`: the output matches a regular
  expression. Use exactly one of `equals` or `matches` per `stdout` check.

`acceptance.structural` is an optional list of checks against the source text,
useful for requiring an approach or ruling out a shortcut:

- `{ "kind": "uses-instruction", "mnemonic": "sub" }`: the source must use an
  instruction. The mnemonic may carry its operand, as in `"bl fact"`, and
  name others that do the same work, as in `"sub or subs"`. Do that unless
  the prompt asks for the one instruction: a right answer must pass. In
  `"str or stp"` a `stp` to `sp` or `fp` does not count, since every frame
  has one.
- `{ "kind": "forbids-instruction", "mnemonics": ["mul", "madd"] }`: none of
  these may appear. Each entry is matched as a whole word, so it can also
  name a register such as `x19`.
- `{ "kind": "forbids-literal", "value": 12 }`: the source must not contain a
  literal, which stops someone hardcoding the answer. A number is matched as
  a whole token and never shown to the reader. A string is matched anywhere
  and is shown (`does not contain %lo`), so use strings for shortcuts the
  prompt already rules out, not for the answer; the hidden cases already
  catch a hardcoded answer.

Any structural check can add `"in": "label"` to look only inside one
function: from that label to the next label that starts a function (`main`,
any `bl` target, any `.global` name). That is how `call-yourself` requires
`bl fact` inside `fact` itself, where a `bl` in `main` does not count.

The checker runs the program and compares its output against these checks. It
never compares against a stored solution, so any correct approach passes and
a coding exercise's file carries no answer key.

### interactive variants

The interactive variants skip the editor and grade entirely in the page, so
their files declare the expected answers (coding exercises still store none).
They ship in families named `quiz-basic-<family>`, `quiz-inter-<family>`, and
`quiz-advance-<family>` ("Basic quiz: <subject>", "Intermediate quiz:
<subject>", and "Advanced quiz: <subject>", since no two exercises share a
title),
`blanks-<family>` ("Fill in the blank: <subject>"), and
`predict-<family>` ("Predict: <subject>"). Every set on one topic uses
the same subject name, so a reader scanning the theory column sees three
kinds of practice on one subject rather than three names for one topic.
The family is the shared part of a topic's slugs (five where a prediction
set exists, four otherwise) and is usually the `topic` id, but it does not
have to be: the memory-and-stack sets are the `frame-stack` family under the
`memory` topic, and a slug never changes once shipped, so pick the family
name once. Each carries one question list in place of
`starter`/`acceptance`:

- `quiz`: `questions`, each
  `{ "question": "...", "options": ["...", "..."], "correctAnswer": 1,
  "explanation": "...", "hint": "..." }`. `options` needs at least two
  entries and `correctAnswer` is an index into it.
- `prediction`: `predictions`, each
  `{ "code": "...", "question": "...", "answer": "...", "explanation": "...",
  "hint": "..." }`. The reader's input is compared to `answer` trimmed and
  case-insensitively.
- `blanks`: `blanks`, each
  `{ "prompt": "...", "code": "ldr x0, ___", "blanks": ["=label"],
  "explanation": "...", "hint": "..." }`. `code` carries exactly one `___`
  marker where the input field lands, and `blanks` lists every accepted
  answer. Accept every spelling that assembles to the same instruction: a
  number as decimal, `#` decimal, hex, and `#` hex (`32`, `#32`, `0x20`,
  `#0x20`), and a zero register as the `wzr` or `xzr` the operand's width
  takes. Grading ignores case, so list each spelling once, in lower case.

`hint` is optional everywhere and is the only feedback a wrong attempt sees;
the explanation renders only after a correct one. Unlike the exercise
`prompt`, the per-question fields (`question`, `options`, `code`, `answer`,
`explanation`, `hint`, and a blank's `prompt`) render as plain text, so
write mnemonics and registers bare there; a backtick would show up as a
literal character.

### draw the frame

A `frame` exercise shows a program and pauses it inside one function. The
reader fills in that function's frame at the pause: its size, each named
slot's offset from `fp`, and where the saved `fp` and `lr` sit. Check runs
the program in the emulator to the pause and marks each field right or
wrong against the frame the emulator draws there, so the file stores no
answer. It carries, in place of `starter`/`acceptance`:

- `program`: the whole program, shown with line numbers and run as it is.
  It reads no input and must run to its end and exit 0, since it is also
  run on the course server before a release.
- `pause`: `{ "line": 31, "hit": 2 }`. The program stops just before line
  `line` of `program` runs for the `hit`th time (1 for the first), which is
  how a recursive call is caught a few calls deep. Pause after the
  function's `mov fp, sp`, so its offsets count from `fp`.
- `slots`: the named slots the reader places, each
  `{ "name": "sum_s", "hint": "..." }`, lowest offset first, as the
  program lays them out. A name is the one the stack tab's frames view
  shows: the equate written as the offset (`sum_s` in `[fp, sum_s]`), a
  record's field after its base (`rect_s.rect_width` for
  `[x9, rect_width]` with `x9 = fp + rect_s`), or an array element
  (`arr_s[2]`). At most 16, each named once.
- `hints`: `{ "size": "...", "savedFp": "...", "savedLr": "..." }`.

Every hint is what a wrong field shows, so none may hold the number its
field wants: a content test checks that. Write each one as a step toward
the number instead ("work out (count_s + count_size + 7) & -8"). The hints
render as plain text, like the question fields above. A content test runs
every frame exercise to its pause and compares the frame with one worked
out by hand in the test; a new exercise adds its row there.

### a worked exercise

The starter the reader begins from:

```asm
// subtract b from a and print the difference
define(a, x19)
define(b, x20)

        .data
fmt:    .string "diff = %lld\n"

        .text
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp

        mov     a, 20
        mov     b, 8

        // TODO: subtract b from a, leaving the result in a

        ldr     x0, =fmt
        mov     x1, a
        bl      printf

        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
```

Saved as `web/content/exercises/subtract-two-numbers.json`:

```json
{
  "title": "Subtract two numbers",
  "slug": "subtract-two-numbers",
  "order": 2,
  "lastUpdated": "2026-09-27",
  "topic": "armv8",
  "difficulty": "intro",
  "prompt": "The starter loads two values, `a` and `b`. Subtract `b` from `a` so the difference ends up in `a`, then let the program print it.\n\n## What is checked\n\n- the printed line reads `diff = 12`\n- the program exits cleanly\n- the difference is computed, not written in as a constant",
  "starter": "// subtract b from a and print the difference\ndefine(a, x19)\ndefine(b, x20)\n\n        .data\nfmt:    .string \"diff = %lld\\n\"\n\n        .text\n        .balign 4\n        .global main\nmain:\n        stp     x29, x30, [sp, -16]!\n        mov     x29, sp\n\n        mov     a, 20\n        mov     b, 8\n\n        // TODO: subtract b from a, leaving the result in a\n\n        ldr     x0, =fmt\n        mov     x1, a\n        bl      printf\n\n        mov     w0, 0\n        ldp     x29, x30, [sp], 16\n        ret\n",
  "args": "",
  "variant": "write",
  "acceptance": {
    "results": [
      {
        "kind": "stdout",
        "equals": "diff = 12\n"
      },
      {
        "kind": "exit",
        "equals": 0
      }
    ],
    "structural": [
      {
        "kind": "uses-instruction",
        "mnemonic": "sub"
      },
      {
        "kind": "forbids-literal",
        "value": 12
      }
    ]
  }
}
```

That is the smallest file the schema accepts. Before it ships it also needs
`hiddenCases`, which means reading `a` and `b` from `stdin` with `scanf`
rather than fixing them with `mov` (otherwise every case prints the same
line), and a reference solution, `subtract-two-numbers.s`, in
`web/lib/test/content/exercise-solutions/`.

## pitfalls

The common mistakes on the reference page's Pitfalls tab are TypeScript, not
JSON: one file per group in `web/lib/content/pitfalls/` (`registers.ts`,
`flags.ts`, and so on), joined in group order by
`web/lib/content/pitfall-data.ts`. Each card is one object:

- `slug`: the card's url-safe id. `/reference#pitfall-<slug>` opens the tab
  at that card.
- `title`, `mistake`, `fix`: what goes wrong and how to put it right.
  `mistake` and `fix` are Markdown.
- `server` and `playground`: what the course server and the playground do
  with the broken program. The card prints them after "The broken program"
  and "It", so each starts with a verb.
- `wrong` and `right`: the two short snippets the card shows side by side.
- `broken` and `fixed`: the two whole programs, each with the `stdout` the
  course server printed and how its run ended (`ends`: an exit status, a
  signal, still running after 10 seconds, or the build error).
- `source`: where the rule is written down: the Arm Architecture Reference
  Manual, the A64 instruction pages, the GNU as manual, or AAPCS64.
- `group`, `lesson`, `reference`: the group the card sits in, the lesson that
  teaches the rule, and the reference entry (a mnemonic, or
  `calling convention`).

Run both programs on the course server and copy what they printed into
`stdout` and `ends`: `pitfall-data.playground.test.ts` holds the playground to
them. The lesson a card names lists the card in a `pitfall` callout, and
`pitfall-data.test.ts` checks that the links go both ways.

## writing the assembly

Keep it idiomatic: lowercase mnemonics, register aliases with
`define(name, register)`, the usual prologue and epilogue around `main`, and
only the directives course files actually write (the style guide lists the
ones they never do; a content test enforces that list). Write your own short
program rather than copying one, and run it in the playground before saving so
you know it assembles and prints what your example claims.
