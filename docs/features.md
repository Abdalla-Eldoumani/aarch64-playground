# Where each feature lives

An index from a feature to the files that implement it, for when you want to
change one thing without reading the whole tree. Paths are from the
repository root.

## Site pages

| Feature | Files |
| --- | --- |
| Home page (`/`) | `web/app/(site)/page.tsx`, `web/components/landing/Hero.tsx`, `FeatureCatalog.tsx`, `web/lib/content/landing-content.ts` |
| Home page demo, its finished run drawn in the page so `/` loads no emulator and no editor until it is used | `web/components/landing/HeroDemo.tsx`, `web/lib/content/run-pictures.ts` |
| Menu, footer, and page list | `web/lib/content/site.ts`, `web/components/chrome/SiteNav.tsx`, `SiteFooter.tsx`, `MobileNavDrawer.tsx` |
| GitHub star count in the menu (read once per build, hidden when it cannot be read) | `web/lib/content/github.ts`, `web/components/chrome/StarCount.tsx`, `.github/workflows/refresh-stars.yml` |
| Skip-to-content link | `web/app/layout.tsx`, `.skip-link` in `web/app/globals.css` |
| 404 and error pages, with a report to copy | `web/app/not-found.tsx`, `web/components/chrome/NotFound.tsx`, `web/app/error.tsx`, `web/app/global-error.tsx` |
| Lessons (`/learn`) | `web/app/(site)/learn/`, `web/components/learn/`, `web/lib/content/lessons.ts`, `lesson-schema.ts` |
| A lesson's practice links and its previous and next buttons | `web/components/learn/LessonNav.tsx` |
| Exercises (`/practice`): coding exercises, theory sets and frame drawings, each under its own heading | `web/app/(site)/practice/`, `web/components/practice/ExerciseIndex.tsx`, `ExerciseView.tsx`, `web/lib/content/exercises.ts`, `exercise-schema.ts`, `practice-topics.ts` |
| Quizzes, fill-in-the-blank sets, and prediction sets | `web/components/practice/InteractiveExerciseView.tsx`, `QuizBlock.tsx`, `BlanksBlock.tsx`, `PredictionBlock.tsx`, `FeedbackAlert.tsx`, `web/lib/content/theory-answers.ts` |
| Exercise checker (runs the program on the visible and hidden cases, and checks each call to the program's own functions for its frame and registers; no stored answer) | `web/lib/content/exercise-checker.ts`, `hidden-checker.ts`, `web/lib/emulator/headless-run.ts`, `shared-registers.ts` |
| Draw the frame: a program paused in one function, its frame drawn as the playground draws it with a number field for the size, each named slot's offset from fp, and the saved fp and lr; Check runs the program to the pause and marks each field right or wrong, a wrong one with its hint | `web/components/practice/FrameExerciseView.tsx`, `web/lib/content/frame-checker.ts`, `runToPause` in `web/lib/emulator/headless-run.ts` |
| Saved answers, solved marks, and the progress file | `web/lib/playground/exercise-answers.ts`, `solved-state.ts` |
| Reference (`/reference`) | `web/app/(site)/reference/`, `web/components/reference/`, `web/lib/content/reference-data.ts`, `pitfall-data.ts`, `pitfalls/` (one file of pitfall cards per group) |
| Instruction finder on the reference: the course's instructions first, a search that matches the mnemonic, the description, and the C and forgives small typos, group buttons, the closest rows when nothing matches, and the search kept in the address (`?q=`, `group=`, `show=all`) | `web/components/reference/InstructionReference.tsx`, `web/lib/content/instruction-finder.ts` |
| Which instructions the course uses, read at build time from the lessons, examples, exercise solutions, and pitfalls | `web/lib/content/course-instructions.ts` |
| The C equivalent of each instruction | `web/lib/asm/c-equivalents.ts` |
| Teaching diagrams (flag panel, condition codes, encodings, frame walk, stack alignment, register files) | `web/components/diagrams/` |
| Flag math behind the diagrams | `web/lib/emulator/flag-math.ts` |
| Search on the lesson and practice pages and the pitfalls tab, and the word match under the instruction finder (every word typed must start a word in the text) | `web/lib/content/search-words.ts` |
| Code listing with a copy button, and the "open in playground" button | `web/components/ui/CodeBlock.tsx`, `OpenInPlayground.tsx` |
| Page titles, snippets, structured data, and the sitemap | `web/lib/content/seo.ts`, `web/app/sitemap.ts`, `web/app/robots.ts` |
| Share card image | `web/public/og.png`, `SHARE_CARD_IMAGE` in `web/lib/content/site.ts` |
| Site summary for language models (`/llms.txt`) | `web/public/llms.txt` |

## The playground

| Feature | Files |
| --- | --- |
| The one emulator component used on every page | `web/components/playground/EmbeddablePlayground.tsx`, `EmbeddableCore.tsx` (owns the emulator hook), `use-embeddable-state.ts` |
| The full debugger's panels and dialogs, loaded only on `/playground` | `web/components/playground/FullChromeSurface.tsx`, `lazy-full-chrome.tsx`, `use-workspace-import.ts`, `use-full-chrome-run.ts`, `use-active-file.ts`, `use-debug-panes.tsx` |
| Lesson and exercise editors (run, step, back, reset, check, and step over, step out and run to cursor, behind an ellipsis button, **…**, on a phone) | `web/components/playground/EmbedLayout.tsx`, `StepGoals.tsx` |
| The registers or stack switch above a lesson or exercise editor's registers (on a phone a fourth view: code, registers, stack, console). Registers come first; the choice is kept in this browser and reaches every editor on the page | `web/components/playground/EmbedLayout.tsx`, `PaneSwitch.tsx` |
| The playground's stack, under the registers on a wide screen and a tab on a tablet: the frames view first, the raw bytes from `sp` or the calls alone one press away, the choice kept in this browser | `web/components/playground/StackTab.tsx` |
| Every step of the run as a sentence, beside the stack on a wide screen: a press goes to that step. Only the rows in sight are drawn, so a run's 2,500 recorded steps scroll as one list | `web/components/playground/StepsList.tsx` |
| Editor (Monaco), loaded on demand | `web/components/playground/Editor.tsx`, `monaco-setup.ts`, `lazy-editor.tsx` |
| Editor on touch screens | `web/components/playground/TouchEditor.tsx` |
| Suggestion list in the editor (`Ctrl+Space`): mnemonics, registers, directives, C library functions, and the program's own labels and names | `web/lib/asm/asm-completion.ts`, `web/components/playground/monaco-setup.ts` |
| Hover cards | `web/lib/asm/instruction-docs.ts` |
| Error messages: the word at fault marked, the name that was meant, what goes there, and the server's words | `emulator/src/mistake.rs`, `web/lib/emulator/mistake.ts`, `web/lib/asm/error-explain.ts` |
| The list of mnemonics behind the reference, hover cards, and highlighting | `web/lib/asm/mnemonics.ts`, `highlight-arm64.ts` |
| Source formatter (`Ctrl+Shift+F`) | `web/lib/asm/asm-formatter.ts` |
| Assemble, run, step, back, and reset, and what the last of them did | `web/components/playground/Controls.tsx`, `RunReport.tsx`, `web/lib/emulator/use-emulator.ts` |
| The tabs under the program (console, terminal, memory, watches, memory watches, converter, saves, checks, disassembly) | `web/components/playground/RightTabs.tsx` |
| The playground's one line over the code: a shared program was loaded, the store is full, where the code that was here went | `web/components/playground/FullChromeSurface.tsx` |
| Breakpoints | `web/components/playground/Editor.tsx`, `web/lib/emulator/use-breakpoints.ts` |
| Step over (`Ctrl+F10`: run the call on this line in one go), step out (`Ctrl+Shift+F10`: run until this function returns) and run to cursor (`Ctrl+F9`: run until the caret's line), at run speed; each stops early at a breakpoint, a read waiting for input, the program's end, or a `ret` through an overwritten lr, and says why it stopped; after 1,000,000 steps one pauses, and pressing it again goes on to the same place. On a phone they sit behind the ellipsis button, **…** (read out as "more ways to step"), in the run row | `run_until` in `emulator/src/cpu/control.rs`, `run_to` in `emulator/src/lib.rs`, `runUntil` in `web/lib/emulator/use-emulator.ts`, `web/lib/emulator/stop-reason.ts`, `web/components/playground/Controls.tsx` |
| Step back, to the program's start; the last 128 instructions where a run is not recorded (a program that has the terminal) | `web/lib/playground/page-run.ts`, `emulator/src/snapshot.rs` |
| The run drawn beside the code, one value a step, with the line that runs next marked | `web/components/playground/Sheet.tsx`, `RunDrawing.tsx`, `web/lib/playground/page-run.ts`, `web/lib/run-drawing/` |
| Timeline over the drawing: a slider to any step of the run, by mouse, finger or keyboard, with the step said in words | `web/components/playground/StepSlider.tsx`, `web/lib/playground/page-run.ts`, `web/lib/run-words/words.ts` |
| "Machine code" switch: the address and machine code of each line, on from the start on a screen of 1600px or more | `web/components/playground/Sheet.tsx`, `web/lib/playground/row-codes.ts` |
| The program built and drawn again as it is typed, at the step the student was at | `web/lib/playground/use-live-build.ts`, `try_build` in `emulator/src/lib.rs` |
| Save states (each brings its program's code back too) and bookmarks | `web/components/panels/SavesPanel.tsx`, `web/components/playground/use-saves.ts`, `web/lib/playground/named-saves.ts`, `web/lib/hooks/use-named-saves.ts` |
| Diagnostic bundle (a report and a link to reopen the run) | `web/components/playground/DiagnosticBundle.tsx`, `web/lib/playground/diagnostic-bundle.ts`, `bundle-markdown.ts` |
| Stepping through a library call (names the call, keeps the `bl` line marked) | `host_call_context` in `emulator/src/lib.rs`, `web/components/panels/DecodeStrip.tsx` |
| What a printf or scanf call just did, under the console's output in the playground and in lesson and exercise editors: the format as written, then each conversion with its register and value and the text it printed, or the value it stored and where (a stack slot as `a_s (fp + 16)`, a `.data` or `.bss` label), and what went wrong (no argument register left, a `%s` with no string address, a scanf given a value instead of an address, input that does not fit or ends first) | `call_card` in `emulator/src/lib.rs`, `CallRecord` in `emulator/src/hosted/mod.rs`, `web/lib/emulator/call-cards.ts`, `web/components/panels/CallCard.tsx` |
| Note when a program reads a register a library call overwrote | `clobber_caller_saved` in `emulator/src/registers.rs`, `web/lib/emulator/clobber-note.ts` |
| Interface walkthrough (`?walkthrough`) | `web/components/playground/InterfaceWalkthrough.tsx`, `web/lib/playground/walkthrough.ts` |
| Tutorials | `web/components/playground/TutorialRunner.tsx`, `web/lib/content/tutorials.ts` |
| Command palette (`Ctrl+K`) and keyboard shortcut help (`?`) | `web/components/playground/CommandPalette.tsx`, `ShortcutsHelp.tsx`, `web/lib/playground/palette-commands.ts`, `web/app/playground/page.tsx` |
| Example menu | `web/components/playground/ExampleLoader.tsx`, `web/public/examples/cpsc355/` |
| Loading a program from a link, an example, or the last session | `web/lib/playground/playground-handoff.ts`, `web/lib/hooks/use-deep-link.ts` |
| Console or terminal choice for the interactive examples (`?run=`) | `web/components/playground/RunModeControl.tsx`, `web/lib/playground/playground-handoff.ts` |
| Recent programs, each with its files and args | `web/components/playground/RecentPrograms.tsx`, `web/components/playground/use-workspace-import.ts`, `web/lib/playground/recent-programs.ts`, `web/lib/playground/saved-work.ts`, `web/lib/playground/auto-save.ts` |
| The notice that the browser's storage is full and the program on screen is not saved | `web/lib/playground/use-unsaved-notice.ts` |
| Checks: a program's own test cases (stdin, args, expected output and exit code), run on the headless machine the exercise checker also uses, not the one being debugged | `web/components/playground/ChecksPanel.tsx`, `web/lib/playground/program-checks.ts`, `check-runner.ts`, `web/lib/emulator/headless-run.ts` |

## Panels

| Feature | Files |
| --- | --- |
| Registers: the ones the program uses, under the student's names for them, or all of them; the value the last step wrote over, struck out; `x`, `d`, and `v` views, decimal or hex, vector lanes. Pointing at one, or going to it with the arrow keys, dims the rest of the drawing | `web/components/playground/RegistersInUse.tsx`, `use-pointing.ts`, `web/lib/run-words/registers.ts`, `web/components/panels/RegisterPanel.tsx`, `RegisterRow.tsx`, `DRegisterRow.tsx`, `VRegisterRow.tsx`, `register-view-state.ts`, `register-panel-settings.ts`, `reveal-rows.ts`, `web/lib/emulator/vector-lanes.ts` |
| The next line, with its 32 bits cut into fields and what it does; a press on the machine code names every part | `web/components/playground/NextLine.tsx`, `web/components/panels/DecodeStrip.tsx`, `web/lib/emulator/decode-fields.ts`, `web/lib/asm/explain-line.ts` |
| Disassembly | `web/components/panels/InstructionView.tsx` |
| Memory, with labels from the emulator's address map | `web/components/panels/MemoryPanel.tsx`, `web/lib/emulator/memory-map.ts` |
| What memory holds under each of the program's data labels, beside the dump | `web/components/panels/DataNames.tsx`, `web/lib/emulator/data-names.ts` |
| The stack's bytes view, with frame labels | `web/components/panels/StackPanel.tsx`, `web/lib/emulator/frame-labels.ts` |
| The stack frames view: one frame per call the program is inside, main at the top, each headed by its name, its size, and the line that called it. Each saved `fp`, saved `lr`, local, array element, and gap is a row, high addresses first, at its offset from `fp` (or from `sp` before `fp` is set), with `sp` and `fp` marked where they point. The last step's write is on the marker. It loads in its own chunk, only where the stack can show | `emulator/src/frames.rs` (the call stack, followed through each `bl`, `blr`, and `ret`), `emulator/src/frames/layout.rs` (each function's slots, named from the source), `web/lib/emulator/frame-data.ts`, `stack-frames.ts`, `web/components/panels/FramesView.tsx`, `FrameSlot.tsx`, `web/components/playground/lazy-frames.tsx` |
| The stack explanations under the frames, naming the line and the step: a write over a caller's saved `fp` or `lr`, a `ret` that went to no caller or skipped its caller (ending that call too), and a caller reading `x19` to `x28` after a call left one changed. When a fault follows such a `ret`, or step over, step out, or run to cursor stops at one, the error line says the same | `web/lib/emulator/frame-cards.ts`, `web/components/panels/FramesView.tsx`, `surfaceRuntimeError` in `web/lib/emulator/use-emulator.ts` |
| Pointer chips: an `x` register that points into a drawn frame names the slot and whose frame it is (`a_s in main's frame`); pressing the chip opens the stack and brings the slot into view | `web/components/panels/PointerChips.tsx`, `slot-pointer.ts`, `web/lib/emulator/frame-boxes.ts` |
| The frame check before a run, as warnings in the editor: in a function on the course's frame pattern, named slots that overlap, a store outside the frame, a slot on the saved `fp` or `lr`, an 8-byte slot off a multiple of 8, and a frame size that leaves `sp` off a multiple of 16 | `emulator/src/frames/check.rs`, `web/lib/emulator/frame-check.ts`, `web/components/playground/Editor.tsx` |
| The warning for a text after a `;`, a comment here and code to the course server: an assemble marks each one in the editor, and says it once in the console, to a screen reader, and under the messages of `gcc` in the terminal | `emulator/src/frontend/semicolons.rs`, `web/lib/emulator/semicolon-note.ts`, `web/components/playground/Editor.tsx`, `web/lib/terminal/dispatch.ts` |
| The calls made so far, above the frames in the playground's stack from the second call on, and alone under Calls: main first with each call's own calls under it, the current call marked (past 12 levels no row is marked, and the words that count the rest name the current call), a returned call dimmed with the value it returned (read as w0 when the last write to x0 before the `ret` was a 32-bit one, as x0 when it was a 64-bit one, and in hex when that is an address), `fact(4)` when the list can tell from the function's opening instructions that it reads its argument from w0 or x0, and the name alone when it can't, a run of one function folded after its first four calls with a count of every call in it, however deep the recursion goes (`rec × 7,940`), past 12 levels the rest counted in words, and past 200 rows the latest calls kept, the current one among them, with about 100 of the oldest returned calls dropped at once and counted as earlier calls | `emulator/src/frames/tree.rs`, `web/lib/emulator/call-tree.ts`, `web/components/panels/CallTree.tsx` |
| Console, with input for `scanf` and `read` | `web/components/panels/ConsolePanel.tsx` |
| Terminal, with gdb-lite (`ni`, `si`, `finish`, `bt`, `info frame`, `x/Ngx`) | `web/components/panels/TerminalPane.tsx`, `web/lib/terminal/`, `web/lib/playground/terminal-context.ts`, `web/lib/playground/use-terminal-drive.ts` ([terminal.md](terminal.md)) |
| Watch expressions | `web/components/panels/WatchPanel.tsx`, `web/lib/emulator/watch-expr.ts` |
| Memory watches | `web/components/panels/MemoryWatches.tsx` |
| Number converter (binary, octal, decimal, hex, IEEE-754) | `web/components/panels/BaseConverter.tsx`, `web/lib/asm/base-convert.ts`, `ieee754.ts` |
| Files that persist between visits (IndexedDB): the student's own, and the ones programs write | `web/lib/playground/vfs-persist.ts`, `written-files.ts` |

## Files, sharing, and import

| Feature | Files |
| --- | --- |
| More than one source file | `web/components/playground/MultiFileTabs.tsx`, `web/lib/playground/file-map.ts` |
| Share links (`#p2=`), with the checks when there are any | `web/lib/playground/share.ts`, `web/components/playground/ShareDialog.tsx` |
| Import and export (`.asm`, `.s`, workspace `.json`) | `web/components/playground/ImportExport.tsx`, `web/lib/playground/workspace-bundle.ts` |
| Command-line arguments | `web/components/playground/ArgsInput.tsx`, `web/lib/playground/args.ts` |
| Upload size limits | `web/lib/playground/upload-guard.ts` |

## Layout

| Feature | Files |
| --- | --- |
| The program with its tabs under it and the machine's column beside it, each split dragged, moved with the arrow keys and remembered | `web/components/playground/ResizableLayout.tsx`, `web/lib/hooks/use-layout-persistence.ts` |
| Phone layout, the menu sheet, and the run status line | `web/components/playground/PhoneLayout.tsx`, `MoreSheet.tsx`, `RunStatus.tsx` |
| Ten themes (dark, light, high contrast, midnight, ember, forest, dusk, paper, glacier, rose) and the theme picker | `web/lib/theme/themes.ts`, `web/lib/theme/tokens.ts`, `web/lib/hooks/use-theme.ts`, `web/components/chrome/ThemeControl.tsx` |
| Zoom a panel (`Ctrl+Wheel`) | `web/lib/hooks/use-zoom.ts`, `web/components/ui/ZoomControl.tsx` |

## Offline and install

| Feature | Files |
| --- | --- |
| Web app manifest | `web/app/manifest.ts` |
| Service worker and its build-time file list | `web/lib/playground/sw.js`, `scripts/write-precache-list.js`, `web/lib/playground/register-sw.ts`, `web/components/chrome/RegisterSW.tsx` |
| Save every page for offline | `web/components/chrome/SaveOffline.tsx`, `web/lib/playground/offline-status.ts` |
| The page an unsaved address shows offline | `web/app/(site)/offline/page.tsx` |
| Offline badge and the iPhone install tip | `web/components/chrome/OfflineBadge.tsx`, `InstallHint.tsx` |

## The emulator

| Feature | Files |
| --- | --- |
| m4, lexer, parser, sections, and linker | `emulator/src/frontend/` |
| Encoder: the mnemonic list and dispatch, then one file per instruction class | `emulator/src/assembler.rs`, `emulator/src/assembler/` |
| Decoder and the encoding tables, one file per instruction class | `emulator/src/decoder.rs`, `emulator/src/decoder/` |
| What each instruction does, in the decoder's classes | `emulator/src/executor.rs`, `emulator/src/executor/`, `fpu.rs` |
| Registers, memory, and the run loop | `emulator/src/registers.rs`, `memory.rs`, `cpu.rs`, `emulator/src/cpu/` |
| Library calls and system calls | `emulator/src/hosted/` |
| The call stack, each function's frame layout, the frame check, and the call tree behind the stack | `emulator/src/frames.rs`, `emulator/src/frames/` |
| The functions the site calls | `emulator/src/lib.rs` |
| The web side of the emulator (backend, worker) | `web/lib/emulator/backend.ts`, `web/lib/worker/` |
| Response headers | `web/next.config.mjs`, `vercel.json` |
