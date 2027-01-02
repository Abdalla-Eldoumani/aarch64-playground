# Architecture

The site has no server code. Every page is a static file, and the emulator, a
Rust interpreter compiled to WebAssembly (wasm), runs inside the browser tab.
This doc explains how the parts fit together and why they are built this way.
[Where things live](#where-things-live) says where to make the common
changes, [CONTRIBUTING.md](CONTRIBUTING.md) has the folder layout, and
[features.md](features.md) maps each feature to its files.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/system-map-dark.svg">
  <img src="diagrams/system-map-light.svg" alt="System map. On the page's main thread, the editor sends the source and the args box sends the program arguments to the useEmulator hub. The hub calls assemble, step, runUntilBreak, and frameLayout on WorkerClient, or on MainThreadBackend when no Worker can start, passes each StateSnapshot to the panels, and passes the snapshot's frames and the frameLayout to the frames view, whose stack-frames.ts also reads the stack's bytes. WorkerClient sends requests to emulator.worker.ts in a Web Worker, which calls step and run_until_break on the Rust emulator compiled to wasm, calls frames() for each snapshot and frame_layout() after each assemble, and sends a StateSnapshot back.">
</picture>

## Two halves

- `emulator/` is the Rust crate `aarch64-emulator`. Nothing in it depends on a
  browser: the `#[wasm_bindgen]` wrappers in `lib.rs` are the only code that
  touches JavaScript types, so the whole crate builds and tests natively.
  wasm-pack turns it into `web/lib/wasm/` for the site and `web/lib/wasm-node/`
  for the tests.
- `web/` is the Next.js site. The emulator's state lives in Rust. React reads
  it after every change and never keeps its own copy of the CPU.

## Where things live

Where to make the most common changes. [features.md](features.md) lists the
files behind every feature.

### The emulator

Five modules are a parent file plus a folder of the same name:
`decoder.rs` and `decoder/`, `executor.rs` and `executor/`, `assembler.rs`
and `assembler/`, `cpu.rs` and `cpu/`, `frames.rs` and `frames/`. The parent
holds the shared types and the dispatch, and each file in the folder holds
one kind of instruction or one job. All paths below are under
`emulator/src/`.

| To change | Edit |
| --- | --- |
| The bits an instruction assembles to | its arm in `encode_line` (`assembler.rs`) and its encoder in `assembler/` (`arith.rs`, `bitwise.rs`, `load_store.rs`, `branch.rs`, `fp.rs`, `simd.rs`, `simd_integer.rs`, `simd_float.rs`) |
| An Advanced SIMD encoding | its row in the tables in `decoder/simd.rs` or `decoder/simd_fp.rs`, which the encoder, the decoder, and the disassembler share |
| How a word decodes | `decoder/`, one file per instruction class (`data_processing.rs`, `load_store.rs`, `branch.rs`, `fp.rs`, `simd.rs`, `simd_fp.rs`) |
| What an instruction does | `executor/`, with the decoder's class names; the flag helpers are in `executor.rs` |
| The list of accepted mnemonics | `SUPPORTED_MNEMONICS` in `assembler.rs`, kept equal to [instruction-reference.md](instruction-reference.md) by a test |
| m4, labels, directives, and linking | `frontend/`: `m4.rs`, `m4_gnu.rs`, `lexer.rs`, `parser.rs`, `directives.rs` (one table, a row for each directive), `expr.rs`, `names.rs` (what each `NAME = expr` is worth on each line), `sections.rs`, `semicolons.rs` (which lines have a text after a `;`), `pipeline.rs` |
| A library function such as `printf` or `malloc` | `hosted/`, one file per family: `printf.rs`, `scanf.rs`, `libc.rs`, `stdio.rs`, `heap.rs`, `math.rs`, `ctype.rs`, `callback.rs` |
| A system call or the virtual files | `hosted/syscalls.rs` |
| The step loop and the memory layout | `cpu.rs`, with the fixed address map in `layout.rs`; loading in `cpu/loader.rs`, the limits in `cpu/bounds.rs`, input and output in `cpu/system.rs`, breakpoints, step back, and the runs behind step over, step out, and run to cursor (`run_until`) in `cpu/control.rs` |
| Registers or memory pages | `registers.rs`, `memory.rs` |
| The call stack behind the stack frames view | `frames.rs`; each function's slots in `frames/layout.rs`, the frame check in `frames/check.rs`, the call tree in `frames/tree.rs` (see [The stack frames view](#the-stack-frames-view)) |
| What the site can call | `lib.rs` |

### Lessons, exercises, and pitfalls

[authoring-content.md](authoring-content.md) has the format and the rules
each kind of file must meet.

| To change | Edit |
| --- | --- |
| A lesson | `web/content/lessons/<slug>.json` |
| An exercise or a theory set | `web/content/exercises/<slug>.json`; a coding exercise's reference solution is `web/lib/test/content/exercise-solutions/<slug>.s` |
| The practice topics and their order | `web/lib/content/practice-topics.ts` |
| A pitfall card | `web/lib/content/pitfalls/<group>.ts`; `web/lib/content/pitfall-data.ts` joins the groups |
| An instruction's reference entry | [instruction-reference.md](instruction-reference.md), `web/lib/content/reference-data.ts`, and the hover card in `web/lib/asm/instruction-docs.ts` |

### The site and the playground

All paths below are under `web/`.

| To change | Edit |
| --- | --- |
| A theme's colours | its block in `lib/theme/tokens.ts`, the one place a colour is written; `tailwind.config.ts` turns each block into `[data-theme]` custom properties, and the editor and terminal colours come from the same blocks through `lib/theme/editor-themes.ts` |
| The list of themes, their names and order | `lib/theme/themes.ts` |
| How the theme is picked and stored | `lib/hooks/use-theme.ts`, `components/chrome/ThemeControl.tsx`, and `lib/theme/pre-paint.ts`, the script `app/layout.tsx` runs to set the theme before the page paints |
| What a watch expression accepts | `lib/emulator/watch-expr.ts` (its header lists the grammar); the panel is `components/panels/WatchPanel.tsx` |
| A panel | `components/panels/`, one file per panel; the register panel's view and stored settings are in `register-view-state.ts` and `register-panel-settings.ts` |
| The playground's layout | `components/playground/FullLayout.tsx` picks `ResizableLayout.tsx` on a wide screen or `PhoneLayout.tsx` on a phone; `EmbedLayout.tsx` lays out the editors in lessons and exercises |
| How a program loads, runs, and steps | `lib/emulator/use-emulator.ts`, which `components/playground/EmbeddableCore.tsx` owns |
| What a step of a recorded run says | `lib/run-words/words.ts` (its header has the rules, and its table names the pattern of each instruction); a pattern's sentence has a case in `lib/test/run-words/instructions.test.ts` |
| The drawing of a run | `lib/run-drawing/positions.ts` has every place and rule; `canvas.ts` paints from them on the page and `svg.ts` writes the same picture for the server's HTML, and a test holds the two together. `small.ts` is the drawing beside a lesson |
| The sheet a program stands on, with its run drawn beside it | `components/playground/Sheet.tsx` (see [The sheet](#the-sheet)) |
| When the program is built while it is typed | `lib/playground/use-live-build.ts` |
| The full debugger on `/playground` | `components/playground/FullChromeSurface.tsx` and its hooks: `use-workspace-import.ts`, `use-full-chrome-run.ts`, `use-active-file.ts`, `use-debug-panes.tsx` |
| The editor | `components/playground/Editor.tsx`; Monaco's language, completion, and hover setup is `monaco-setup.ts`; phones use `TouchEditor.tsx`. That one and the text that is only read (`StaticCodeView.tsx`) are both `PlainListing.tsx` |
| A keyboard shortcut | `app/playground/page.tsx`, the command palette's rows in `lib/playground/palette-commands.ts`, and the help list in `components/playground/ShortcutsHelp.tsx` |
| The menu and the page list | `lib/content/site.ts` |
| What works offline | `lib/playground/sw.js` and `scripts/write-precache-list.js` (see [Offline](#offline)) |

## One playground component

`web/components/playground/EmbeddablePlayground.tsx` is the emulator on every
page: the full playground, the home page's program, and every lesson and
exercise editor. On `/playground` it mounts `EmbeddableCore.tsx` at once.
Elsewhere it draws a still frame and mounts the core when the reader first
presses a control. The core owns the one
`useEmulator()` hook (`web/lib/emulator/use-emulator.ts`). A fix to how
programs load or run reaches every page at once.

The full debugger's panels and dialogs live in `FullChromeSurface.tsx`, which
`next/dynamic` loads only on `/playground` (`lazy-full-chrome.tsx`). The
Monaco editor is loaded the same way (`lazy-editor.tsx`), on the home page and
in a lesson only once the reader touches the program. Both lazy parts
wait for the web fonts before they appear, so a late font swap cannot shift the
page after it has drawn.

## The sheet

`Sheet.tsx` draws a program and its run on ruled paper, on every page that has
the component above. Under the top line (the files, the switch for the machine
code, the timeline) every layer has 20px rows: the ruling, the marker, the text,
the machine code, the drawing. One of three texts stands between the layers. A
plain copy (`StaticCodeView.tsx`) stands there until the editor can be written
in, so a page shows its program in its first paint. On a wide screen Monaco
takes its place, and tells the sheet how far it is scrolled in the same turn. On
a touch screen `TouchEditor.tsx` does, and there the layers lie in the text's own
scroller, so they cannot come apart from it.

What is drawn is read off `web/lib/playground/page-run.ts`, one `PageRun` for
each component. It has the recording of the program the machine holds and answers
which step the page is at. It keeps no step of its own: it reads the step off
the recording and the machine's count, which are two different numbers (see
[below](#recording-a-run-and-going-to-a-step)). **step**, **back** and the
timeline are all `goTo`, which finds the machine's count at a step and has the
hub `seek` it. **run** is the machine's own run. The pen draws what it did once
it is over, and the registers and the console show the end at once.

`use-live-build.ts` builds the program 220 ms after the last key. It asks
`try_build` first, which leaves the machine alone. A text that does not build
changes nothing but a mark on its line: the drawing fades and stays, and the
machine keeps the program that is drawn. A text that builds is assembled, given
the input the last one had, and taken to the step the student was at. The hub
and the sheet show the old program until the new one stands there.

The home page and the lessons come with their run drawn.
`web/lib/content/run-pictures.ts` runs the program while the site is built, and
`svg.ts` writes the drawing into the page at the places the canvas uses. Nothing
of the emulator or of Monaco loads until the reader touches the program.

The `/learn` and `/practice` index pages receive a short summary row for each
lesson and exercise (`LessonIndexRow`, `ExerciseIndexRow`), not the whole file,
so prompts, starters, and answers stay off the index pages.

## From source to a running program

1. The student presses **assemble**, or stops typing. `use-emulator.ts` calls the
   backend's `assemble`, which reaches `Emulator::assemble_and_load` in
   `emulator/src/lib.rs`.
2. `detect_hosted_mode` picks the path. Source with any directive the parser
   knows, an m4 `define(`, or a `bl` to a library function goes through the
   section-aware pipeline in `emulator/src/frontend/`. Anything else goes
   through the older one-pass assembler in `assembler.rs`, which loads a
   single `.text` section for bare-metal programs.
3. `Cpu::reset` clears the registers, output, input, files, and memory. The
   loader writes each section at its base address and puts the address of a
   return stub in `lr`, so the `ret` that ends `main` stops the program with
   `w0` as the exit code.
4. **step** and **run** call `cpu.step()`, which reports whether the program
   advanced, halted, exited, is waiting for input, or is sleeping. A run
   pauses while it waits for input and carries on when the console sends a
   line.
5. After each call the backend sends a `StateSnapshot`, and React applies it
   in one update.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/assemble-pipeline-dark.svg">
  <img src="diagrams/assemble-pipeline-light.svg" alt="Assemble pipeline. The editor's files become one source string. detect_hosted_mode sends source that uses directives, m4 macros, or library calls through m4.rs, lexer.rs, parser.rs, and pipeline.rs in frontend/, and sends bare-metal source to assembler.rs, which pipeline.rs also sends one line at a time to get back its instruction word. cpu/loader.rs writes the result into memory. Error lines and the line map go back to the editor.">
</picture>

The pipeline runs m4 (`m4.rs`, which hands a program it cannot run line by
line to `m4_gnu.rs`, GNU m4's own order), the lexer, and the parser, groups
the lines by section, and links (`pipeline.rs`). Linking places the labels,
and places them again while a size waits for a name further down. Then it
writes the bytes, builds the pool that `ldr xN, =label` loads from, and plants
a two-instruction jump for each library function a program calls. Every error
keeps the line number from before m4 ran, so the editor marks the line the
student wrote.

The terminal's `gcc -c` and `as` go through the same code by `try_build` in
`lib.rs`. It leaves the machine alone and says whether a file builds, which
names it leaves to the linker, and which it has for other files. The
terminal's link (`web/lib/terminal/build.ts`) checks those names and assembles
the joined files as **assemble** does.

## Encoding and decoding

`encode_line` in `assembler.rs` is one large `match` on the mnemonic. Each
arm passes the constants its instruction needs (opcode bits, operand rules,
the flag-setting variant) to an encoder in `assembler/`, so the encoder for
any instruction is one search away and the compiler still checks every arm.
Pseudo-instructions such as `mov`, `cmp`, and `cset` become the real
instruction they stand for, so the executor only sees real encodings. The
Advanced SIMD lane families are the exception: two checks ahead of the
`match` recognize a vector line by its operands and look its row up by name
in a table in `decoder/simd.rs` or `decoder/simd_fp.rs`.

Facts that more than one module needs have one home and a test that walks
them: the condition codes and the register aliases (`sp`, `xzr`, `fp`, `lr`)
in `registers.rs`; the directives in `frontend/directives.rs`; the load and store
extend keywords, access sizes, and scalar floating-point opcodes in
`decoder.rs`; and every SIMD encoding class in `decoder/simd.rs`,
`decoder/simd_fp.rs`, and `decoder/load_store.rs`. The SIMD tables serve both
directions, so an instruction is encoded, decoded, and printed from the same
row.

`decode` in `decoder.rs` picks the instruction class from bits 28 to 25 and
hands the word to that class's file in `decoder/`, which checks
`(word & mask) == pattern` from the most specific pattern to the least and
returns a typed `Instruction`. A word that matches no supported encoding,
including a reserved one inside a class that does match, decodes as unknown,
so the program stops on it instead of running some other instruction.
`execute` in `executor.rs` sends each `Instruction` to the file in
`executor/` for its class.

## Memory

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/address-space-dark.svg">
  <img src="diagrams/address-space-light.svg" alt="Address space, highest address at the top: the host stubs at 0xFFFF_0000 (4 KiB), the 8 MiB stack from 0x7F80_0000 up to 0x8000_0000, the 16 MiB heap at 0x0090_0000, the libc globals at 0x0080_1000 (8 KiB), argv at 0x0080_0000 (4 KiB), then .bss, .data, .rodata, and .text in 1 MiB windows from 0x0070_0000 down to 0x0040_0000, and the null page at 0, where any load or store faults. Not to scale.">
</picture>

Memory is a `HashMap<u64, Rc<Vec<u8>>>` of 4 KiB pages. The first write to an
address maps its page, and `malloc` maps a block's pages when it hands the
block out. A load from a page nothing has mapped stops the program, except in a
data section's own pages, which read as zeros. A named save shares pages with
the live machine, and a page is copied only when it is written while a save
still holds it. Step back does not copy pages at all: each step logs the bytes
its writes replaced.

Unaligned loads and stores work, as they do for Linux programs. Two alignment
rules stop the program with the bus error Linux gives: a load or store through
`sp`, or a library call, while `sp` is not a multiple of 16, and a jump to an
address that is not a multiple of 4, where no instruction can start. A load or
store in the first page (a null pointer) stops it with a segmentation fault. So
does any store, a library call's included, into `.text`, `.rodata` or outside
the program's sections, heap and stack, and any jump outside `.text` and
`.rodata`. A store just outside that memory may still land, because the course
server keeps the linker's and the C library's own bytes there
(`layout::writable`). A system call told to store where a store would fault
returns -14 (`EFAULT`), as on Linux, and the program runs on.

The `memoryMap` export in `lib.rs` lists the address bands, built from the
same constants the loader uses, so the memory panel's labels cannot drift
from the real layout.

## Library calls and system calls

`svc` reads the system call number from `x8` and runs it in
`emulator/src/hosted/syscalls.rs`. A `bl` to a library function goes through
the jump the linker planted to a stub address at `0xFFFF_0000` and up, where
Rust code in `emulator/src/hosted/` answers the call. Both lists are in
[instruction-reference.md](instruction-reference.md).

An assemble empties the machine's files, so on `/playground` the page keeps
them in IndexedDB and puts copies back before the program can start: the
student's own (`web/lib/playground/vfs-persist.ts`), each time as they were put
there, and the ones programs wrote (`written-files.ts`). The comment at the top
of `written-files.ts` has the one rule for when a run's file takes the place of
the kept one.

A stub reads its arguments the standard AArch64 way (AAPCS64), writes the
result to `x0` or `d0`, and returns to `lr`. On the way back it fills every
register a called function may change (`x0` to `x18`, `v0` to `v7` and `v16`
to `v31`, the top half of `v8` to `v15`, and the flags) with
`0xDEADBEEFDEADBEEF`, apart from the one holding the result, because real
glibc leaves its own values there. If the program then reads one of those
registers before writing it, the console names the call and the register.

Stepping into a library call takes three steps on addresses the student never
wrote: the two instructions of the jump, then the stub. The `hostCallContext`
export finds the `bl` that made the call from `lr`, so the debugger can name
the call and keep the student's `bl` line highlighted. It has to work this out
while the program runs, because one jump serves every call to that function.

## Limits

The site runs programs from strangers, so the emulator enforces its limits
itself, however the program arrived: at most 10 million instructions per run,
an 8 MiB stack, a 16 MiB heap, and 4 MiB of output. Assembling has
its own: m4 stops once the text its rounds build, over the whole source,
passes 32 MiB (in GNU m4's order, on the same budget, 1 KiB for each macro
call plus the text it builds or, when longer, the body it reads, and 8 bytes
for each token read), and filled `.space` and `.skip` lines are refused at
the line that would take a section past its 1 MiB window. Each one stops
the program with a plain message, never a crash, except the heap's, where
`malloc` returns NULL. Three more caps keep the tab answering without
stopping the program: the check that runs when a program loads keeps
at most 1,000 warnings, a run hands control back to the page once its
library calls have done 16 MiB of work, and step back's records of large
writes share 32 MiB. [security.md](security.md) lists them all.

## Step back and save states

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/step-back-dark.svg">
  <img src="diagrams/step-back-light.svg" alt="Step back. Each step pushes a frame that holds what the step overwrote onto a ring of the last 128 steps, and back undoes the newest frame. The call stack's part of each frame is a FrameUndo: the depth before the step, each record the step popped, and the old fields of each record a call, a return, or a write changed. Back hands it to CallStack::undo, which puts them back, the list of calls so far included. Named saves are whole copies kept beside the ring, the call stack too, and loading one clears the ring.">
</picture>

Each step records a frame in a ring of the last 128 steps: what the step
changed in the registers, memory, the heap, the call stack, and the files, and
the state of input. **back** undoes the newest frame. The ring stops recording,
and clears, while a terminal program has the keyboard in raw mode or runs live
in the terminal pane, once a frame's input state passes 4 KiB (the paths of open
files and the `qsort` and `bsearch` calls in flight count toward it), and at a
step that writes over more than 4 KiB of a file, so step back never
jumps over steps it did not record. A frame whose memory record passes 64 KiB,
a step such as a `memset` over a large buffer, counts against a 32 MiB budget
the ring's large records share. Past it the oldest frames go, so step back
reaches fewer steps behind such calls. The output is never rolled
back, but the count of bytes shown is, so the console trims itself to what
the restored frame had printed. Input sent after a step goes into that step's
frame too, so **back** never drops a line that was typed. Named save states live
beside the ring, so stepping never pushes one out. Each also holds where its
program ends, its labels, and the library calls it links, so it runs on as that
program after another one was assembled.

The page keeps the rest of a save: the hub the files its program was built from
and the console, `use-saves.ts` the args, the open tab, the breakpoints, and the
checks. When the editor holds other code, loading a save puts its program there
the way every other load does. A program the terminal built has its files there
and not in the editor, so its save holds the code the editor had at that moment.
When the machine holds another program, the save's own is assembled first, which
gives the line map, the machine code list, and the frame layout, and then the
machine goes back.

## Recording a run and going to a step

Nothing a program does depends on the clock or on chance: the clock is
virtual and the random numbers are seeded. A program given the same input and
files at the same steps therefore makes the same run again.
`web/lib/emulator/run-recorder.ts` keeps that log for the program on the page,
and uses it for the two requests that the sheet makes.

`record` makes the run again on a machine of its own and returns what every
step did: its line, the registers and flags before and after, the bytes it
left in memory, what it printed, and how deep in calls it was. A library call is
one step with its `bl`. The whole recording is one array of numbers
(`emulator/src/record.rs` writes it, `web/lib/emulator/recording.ts` reads
it), so it crosses from the worker without a copy. It holds 2,500 steps; of a
longer run it holds the stretch around the step asked for. It says why it
ends: the program's end, a fault, one of the limits above, a read with no
input yet, a program that takes over the terminal, or a run longer than a
million steps past the one asked for. The last two leave the run's length
unknown, and the recording says how far it looked instead.

A recording counts the program's steps, and so does everything the page says of
them. The machine counts its own, more of them, since a library call is several:
that is the count a bookmark goes back to, and the one `seek` takes. `ranAt` and
`stepAt` in `recording.ts` go from one to the other.

`seek` puts the page's machine at any step of the run, back or forward. A
second machine runs there from the program's start, and the two change places,
so the page never shows a step in between. Each start is the whole program: its
state, its labels, its library calls and where its code ends. So the second
machine makes the right run whatever program it changed places with last, also
after a named save brought back an older one. Breakpoints, named saves, and what
the console already shows stay with the page.

At a read, `seek` stands before the input the run got there. Run or step gives
the program the same input again at that step and the later input at its own;
anything the student gives it instead drops the later input, and the run goes
another way from there. When input or a file comes while a recording or a seek is
being made, it is made again with that.

Each answer belongs to the ask it was made for. The newest seek and the newest
recording count, and an older one says so ("newer"), as one does whose run an
assemble, a reset or a named save replaced ("changed"). The newest press wins
(`web/lib/emulator/newest-press.ts`). One that says where the program is to
stand, a jump or an assemble, begins at once, and what an older one still waits
for changes nothing any more when it comes. One that goes on from where the
program stands, a step or a run, waits in a line for the one before it. Input, a
file or a save keeps its place in that line whatever else is dropped; Pause drops
the steps and runs in it; another program drops everything.

Without a worker the page loads `run-recorder.ts` in a file of its own, on every
page with the emulator, and both requests run on the page's thread in turns of
10 ms.

## The words of a recorded run

`web/lib/run-words/` turns a recording into what a student reads beside it: a
short sentence and a label for each step (`words.ts`), and the registers in
groups (`registers.ts`). It is made of plain functions, and a page loads them
with the drawing's, in one file (`web/lib/playground/drawn-program.ts`), once
its first program is built. It makes one `ProgramText` of the program it
assembled, one `readRun` of each recording, and asks for the words of the steps
it shows, since a long run has thousands that nobody looks at.

A recording has only numbers, so `trace.ts` follows an address back to the
line that made it to call it `nums[1]` or `a_s`. Where that gives no name, the
sentence has the register or the brackets as the student wrote them.

A sentence that says how a result was made (a sum, whole or float, a
conversion, a shift, a choice, a comparison) is worked out again from the
values the step found, and held to what the register or the flags then had.
When the two differ, the sentence is only `x9 = 42`, or `sets the flags`. A
float instruction is told by the bits it read, as it read them, so 15 that was
never converted is `7.4e−323` in a sum. What a library call wrote is told as
the call's work, never as the line's own.

## Keeping the page in step

`use-emulator.ts` owns an `EmulatorBackend` and applies each `StateSnapshot`
(defined in `web/lib/worker/protocol.ts`) in one update. A snapshot carries
the registers and which of them changed, the floating-point and vector
registers, new output, the exit code, whether the program is waiting for
input, the library call a paused program is inside, the memory ranges written,
the files, the call stack as numbers (`frames`), the `printf` or `scanf` call
the last step ran (`callCard`), and a frame counter. The register panel works
out which vector lanes changed by comparing two snapshots itself.

What the machine is doing is one value, `activity`, such as `running`,
`waiting` for input, or `stopped` at a breakpoint. `use-emulator.ts` moves it by
the one table in `web/lib/emulator/activity.ts`, and the controls, the console,
and the terminal go by it.

Panels read memory through `getMemory(addr, len)`. A cached range answers at
once; a miss fetches the bytes and redraws when they arrive. The cache clears
on every new frame.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/run-loop-dark.svg">
  <img src="diagrams/run-loop-light.svg" alt="Run sequence. Pressing run sends runUntilBreak to the worker with a budget of 1,000,000 steps. The worker loops in run-loop.ts: the emulator runs 10,000 steps, each of which updates the call stack through track_call_or_return and watch_frame_records, and returns a RunResult. The worker yields and stops if the run was paused or reset, asks the emulator for frames(), the call stack as numbers, and sends a StateSnapshot at most every 50 ms, which updates the panels and the console during the run. The loop ends on a halt, an error, a breakpoint, a read with no input, a sleep, or the budget. The final reply redraws the panels. If the run stopped to wait for input, sending a line pushes it to stdin and starts the run again.">
</picture>

The emulator runs in a Web Worker so a long run cannot freeze the page.
`web/lib/worker/` holds the message types (`protocol.ts`), the worker
(`emulator.worker.ts`), the page's side of it (`client.ts`), and the check
for an error that left the wasm unusable (`dead-instance.ts`). `pickBackend()`
in `web/lib/emulator/backend.ts` uses the worker when the browser has one and
runs the emulator on the page otherwise. Both run the same loop
(`web/lib/emulator/run-loop.ts`): 10,000 steps at a time, checking for pause
between chunks. Snapshots during the run keep the panels live. The worker
sends one at most every 50 ms, because each is a `postMessage` and too many
flood the page. The main-thread backend calls its listeners directly, so it
sends one after every chunk.

## The stack frames view

The playground's stack frames, the stack view in lesson and exercise editors, the
terminal's `bt` and `info frame`, and the frame drawing exercises all read one
call stack, which the emulator keeps while the program runs. Three parts meet
in the picture a student sees:

- The call stack (`emulator/src/frames.rs`): one record per call the program
  is inside, pushed by a `bl` or `blr` into the program's own code and popped
  by the `ret` that comes back. It skips calls to library functions.
- The frame chain: the saved `fp` values in memory, walked from `x29` once per
  snapshot and checked against the records.
- The static layout (`emulator/src/frames/layout.rs`): for each function, the
  stack slots its code reaches through `x29`, worked out once per assemble
  from the decoded instructions and named from the operands the student
  wrote (`a_s` in `str w9, [fp, a_s]`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="diagrams/frames-view-dark.svg">
  <img src="diagrams/frames-view-light.svg" alt="How the frames view is built. In the Rust interpreter, the call stack in frames.rs keeps one record per call: a bl or blr into the program's own code pushes it and its ret pops it, checked on every step. The frame chain (chain_matches) follows each saved fp from x29 to the caller's record and checks the saved lrs against the call stack. The static layout in frames/layout.rs names each function's slots off x29 from the operands the student wrote, once per assemble. frames() runs frame_view once per snapshot and lays out the drawn calls as numbers, chainOk among them; frame_layout() and frame_names() carry the layout. The worker passes both on raw, frames in each StateSnapshot and frameLayout once per assemble. stack-frames.ts decodes them, reads the drawn frames' bytes through getMemory and the step's writes from dirtyAddrs, and hands FramesView.tsx one box per saved register, slot, and gap. The picture students see, as minmax stores the lowest value: main, 32 bytes, with padding at fp + 24, hi_s = 0 at fp + 20, lo_s = -3 at fp + 16 with the amber bar of the step's write, the saved lr at fp + 8 and the saved fp at fp + 0; then minmax, 32 bytes, called from line 72, with [fp, 24] = 0, mm_save = 0, a saved lr going back to line 74, and a saved fp naming main's frame, where sp and fp point. The names, sizes, and gaps come from the static layout, the values from the stack's bytes, the frames with their sizes and callers from the call stack, and the record's words are the links the chain walk follows.">
</picture>

### Where the call stack hooks in

`Cpu::step` (`cpu.rs`) passes each instruction it runs to
`track_call_or_return`:

- A `bl` or `blr` calls `CallStack::on_call`. It notes where the caller's
  frame record sits and whether `lr` went out unsaved, then pushes the callee
  if the target is the program's own code.
- A `ret` or `br x30` (a `ret` below), or a `br` through another register that
  lands in the program, calls `on_return`. A return gives the caller back its
  `sp` and `x29` as at the `bl`, so `on_return` ends the call whose return
  address, entry `sp` and entry `x29` the return leaves; a `ret` with no such
  call ends the nearest one by return address alone. A `ret` that reaches no
  return address is recorded as a bad return. So is one that ends more than
  the innermost call, unless the last bad return came from the innermost
  call. A `ret` that reaches no return address still ends its own call when
  that call is not `main`, stored `lr`, and put `sp` and `x29` back, unless
  the `ret` returns to the instruction after that call's own latest `bl` or
  `blr`. A `br` through another register ends a call only on the full match,
  and is a bad return only when that match lies below the innermost call.
- A library function that a `b` reached ends the function that made the `b`
  when it returns (`dispatch_host_stub` in `cpu/system.rs`), on the full
  match only, and that return is a bad return only when the match lies below
  the innermost call.
- A store of `x30` (`str` or `stp`) calls `on_lr_store`.

Every other instruction passes straight through. `watch_frame_records` then
checks the step's memory writes against each caller's saved `fp` and `lr` and
keeps the latest write that changed one, with its step and its instruction.
When `qsort` or `bsearch` calls the program's comparator, `cpu/system.rs`
pushes a record too. A reset clears the call stack, and loading a program
(`cpu/loader.rs`) starts it again with one record for the entry point.

The crate holds numbers only (addresses, steps, register masks). The web
turns them into words, because every string in the crate ships in the wasm.

### What a snapshot carries

`frames()` in `emulator/src/lib.rs` runs once per snapshot. Its `frame_view`
walks the chain and flattens each drawn frame into numbers (`view_numbers`):
its entry, the call and return addresses, `sp` and `fp` at entry, its low end,
its record, its state, its flags, and the latest writes that changed its saved
`fp` and `lr`. It uses the layout only to tell a just-entered call from a leaf,
to name the array element such a write reached, and to read how wide each
call's argument is for the call tree; `stack-frames.ts` on the
page places the layout's slots in each frame. A header comes first: the step
count, the calls past the record's cap, the calls folded between `main` and
the innermost 63 (with their function when they share one), whether the frame
chain matched (`chainOk`), any return to no caller, and how many frame rows
and leftover registers follow.
Then come one row per drawn frame (`main` and the innermost 63), the
callee-saved registers a returning call left changed, and the call tree. The
backend puts these numbers in the `StateSnapshot`'s `frames` field.
`frame_layout()` and `frame_names()` cross once per assemble.
The exercise checker's runs ask at every call and return with `frames(true)`,
which sends only a few of the drawn frames' rows: `main`, its own call (not
drawn past 64 calls, so not sent there), the innermost one, and any other with
`sp` off 16 or a saved word written over. It leaves out the chain and the call
tree.

`web/lib/emulator/frame-data.ts` reads these exports and passes the numbers
on raw. `stack-frames.ts` decodes them, together with the stack's bytes read
through `getMemory`, into the boxes `FramesView.tsx` draws. Only code that
loads on demand imports the decoder, so none of a page's own scripts carries
it.

### How Back restores it

The call stack is machine state, so step back covers it like the registers.
Before each step, `CallStack::record_undo` opens a `FrameUndo` in that step's
ring frame. The step's call, return, or write fills it with what it changed:
the stack's depth, each record it removed, and the old values of each record
it changed. **back** hands the frame to `CallStack::undo`, which puts those
back, the call tree included. A named save holds a whole copy of the call
stack, and loading one restores that copy. After either, the next snapshot
draws the frames as they stood at that step.

## Where errors show

- A program that does not build has the word at fault underlined in the
  editor, on a tinted line, and one message under the controls: what is wrong
  and what goes there, then the server's own words where they are known. All of
  it is one record, made in `mistake.rs`. The passes stop at the first error
  each of them finds, so it looks for the one the server prints first, finds
  the word on the line as the student wrote it, and for a name nothing defines
  offers the nearest ones that are there. A fix is one word for the word at
  fault, and only when the whole program builds with it and with no other. The
  terminal pane prints the same record with the server's words first, as gcc
  does.
- A runtime error, such as an unknown instruction, a bad memory access, a
  misaligned `sp`, or a stack overflow, stops the program, marks the line and
  appears under the controls. `error-explain.ts` adds a cause and a fix to it.
- If the wasm fails to load, the playground shows the error in place of the
  loading screen.
- A file that a page loads on demand, the emulator's worker and wasm included,
  and that does not come is asked for again after 1, 3 and 6 seconds
  (`web/lib/until-it-comes.ts`). Only then does the panel or the page that
  needs it show an error. When the server answers 404 the error comes at once,
  except for the worker's script, whose address the browser does not tell.
- A page that throws while drawing shows `web/app/error.tsx` (or
  `global-error.tsx` when the root layout fails), with a retry button and a
  short report to copy.

## Offline

The service worker's source is `web/lib/playground/sw.js`; it is served as
`/sw.js` and registers only over HTTPS or on `localhost`.

- `npm run build` ends with `scripts/write-precache-list.js`, which reads the
  build and writes `web/public/sw.js` (not tracked): the build id, the core
  set (the playground, the `/offline` page, every file under `/_next/static/`,
  the example programs, the icons, and the manifest), and every other
  prerendered page, followed by the worker's source. The list is part of the
  worker itself, so every build's worker is different bytes and a browser's
  update check always sees the new build.
- On install the worker saves the core set in a cache named after the build
  id, all or nothing. Files under `/_next/static/` are named after their
  content, so a copy an older build saved is reused instead of downloaded. A
  new build's worker waits until no page of the old build is open, then
  deletes every other cache, so a page never loads files from another build.
- Pages come from the network first. Offline, a saved page comes from the
  cache, and an unsaved one gets the `/offline` page under its own address.
  The router's page-data requests are not cached; offline they get an empty
  204, so Next drops a prefetch and turns a link click into a full page load.
- **Save every page for offline** (the phone menu, the iPhone install tip, and
  the footer) asks the worker to save the other pages too. A later build saves
  them again on install.
- Only a 2xx answer is stored, and a page only when it carries the worker's
  build id, so the host's bot challenge (a 429) or a newer deploy's page never
  replaces a saved one. A failed update check leaves the installed worker
  serving.

Security headers and input checks are in [security.md](security.md), tests in
[TESTING.md](TESTING.md), and known traps in
[CONTRIBUTING.md](CONTRIBUTING.md#known-traps).
