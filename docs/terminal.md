# Terminal pane

A small shell in the playground, beside the console. Open the **Terminal** tab
(on a phone, **terminal**). The console still works as before; use whichever
fits the task. Where its `gcc`, `as`, and gdb-lite differ from the course
server's tools, the README's [Stepping and the terminal pane](../README.md#stepping-and-the-terminal-pane)
says what to type instead.

## Commands

### Programs

| Command | Effect |
| --- | --- |
| `./program [args]` | Re-assemble the editor workspace (main.asm plus every file in the strip) with `args` and run it live in the pane. Here `program` is a literal name, not a placeholder: it always means the editor's own buffer. |
| `./name [args]` | Run an executable built with `gcc` under whatever name you gave it (see the toolchain below). |
| `./name < file` | Either form, with the named file from the playground's virtual filesystem (VFS) fed to stdin. The file is the whole input: stdin closes after it, so a read-until-EOF loop finishes instead of waiting. Only text goes in this way: bytes that are not UTF-8 reach the program as others, and a note says so. |
| `./name > file` | Either form, with stdout captured into the named VFS file, as text as well. |

A run prints the program's exit status when it finishes; a program that
stops without exiting (a fault, the step budget, a breakpoint) prints
`[no exit: the program did not finish]` instead of a made-up code. A
breakpoint set in the editor stops either form, and the line before that one
says where it is; `gdb c` goes on from there. A
compiled executable named `program` takes precedence over the editor-source
alias, matching a real shell's lookup.

### Interactive runs

A program run without a `>` capture owns the pane until it exits: output
streams in as it is produced, and your keystrokes are its stdin. Input
follows the terminal modes a real tty would apply:

- Canonical (scanf-style) programs get cooked-mode line editing: typed
  characters echo as you type, backspace edits the line, and the program
  receives the whole line when you press enter.
- A program that puts the terminal in raw mode (termios, like the snake
  game, the calculator, or deadzone) receives every byte as typed, with
  no echo: it draws its own screen.
- While you debug such a program, the pane has it whenever it runs or waits
  for a key, after **step over** or `gdb ni` as after **run**. The prompt is
  back once it stops, at a breakpoint or at the end of the step.
- Ctrl+C stops the program and returns the prompt.

A program that stops at a breakpoint, on **pause** or after 1,000,000 steps
gives the prompt back too, so gdb-lite can look at it. **run**, **step over**
or `gdb c` carries it on, and what it writes and reads then is in the pane
again. What it writes in single steps is in the console.

One command runs at a time. What you type while `gcc` or another command works
waits, as in a shell: a program that starts next reads those lines when it asks
for input, and the ones it leaves are the next commands. Ctrl+C ends the command
at work and takes the waiting lines back.

Seven examples (snake, the data structures visualizer, calc, temp-convert,
two-sum, deadzone, and flappy) can run in the terminal: choose **Terminal** under
**Run in**, beside the run buttons, and **Run** opens the Terminal tab, clears it,
and starts the program there. Step back is off while such a session runs and
comes back when it ends.

Calc, temp-convert, and two-sum each carry a second, plain-text face:
`./program console` here answers a line at a time with no colour or
cursor moves, and picking console on the run-mode control seeds that same
argument for you.

### Toolchain

The course workflow from the lab machines, replayed against the VFS:

```
upload                    # add lab5.asm to the VFS
m4 lab5.asm > lab5.s      # expand the m4 macros
gcc lab5.s -o lab5        # assemble and link
./lab5 12 34              # run
```

A program in several files is built in one line, or file by file:

```
gcc main.s clamp.s -o sensors      # assemble both and link them

gcc -c main.s                      # makes main.o
gcc -c clamp.s                     # makes clamp.o
gcc main.o clamp.o -o sensors      # link them
```

| Command | Effect |
| --- | --- |
| `m4 <file>` | Run the m4 pass over a VFS file and print the expansion. |
| `m4 <file> > out` | Same, captured into a VFS file. |
| `gcc <files> -o name` | Assemble the `.s` files, link them with the `.o` files, and make an executable named `name` (default `a.out`). The files can stand in any order. `-o ./name` builds the same one. |
| `gcc -c <file.s>` | Assemble only, into an object file named `file.o`, or the name after `-o`. Several files make one object file each. |
| `as <file.s> -o name.o` | The same with `as`. Without `-o` the object file is named `a.out`; several files make one object file together. |

Every command takes a `*` in a file name (`gcc *.o -o prog`, `rm *.o`), which
leaves what is in a folder alone (`rm out/*` names it); a
program gets its arguments as you typed them. `gcc` and `as` reject
`.asm` inputs and point you at the `m4` pass first, exactly like the real
toolchain would choke on unexpanded macros. A line holds one command, so a
`&&` or a `;` with another behind it is refused, and nothing on the line is
done. A program can go in a folder,
as in `-o bin/prod`, once a file is in that folder, or in the one above
(`-o ../prod`).

An error is told by the command that finds it on the server. A mistake in a
line stops `gcc -c` and `as`. A name that no file defines, a file that uses a
name another one does not mark `.global`, a missing `main`, and a symbol that
two files define pass them and stop the link. Each error names its file and
line, and leaves the editor's error markers alone: the build belongs to the
terminal's files, not whatever the editor happens to show. As on the server, a
link that fails takes the old program of that name with it, and a file that
does not assemble its old object file.

Under its own errors, or alone when the file builds, the command that reads a
`.s` file warns about the lines with a text after a `;`, which is a comment
here and code to the server's assembler; `m4` keeps those texts in what it
writes, and leaves the comments out.

An object file holds its source as it read when you made it. Edit `clamp.s`,
and `clamp.o` stays as it was until the next `gcc -c clamp.s`. Object files and
executables live as long as the page: `ls` lists them, `ls -l` with their kind
in place of a size, and `cp`, `mv` and `rm` take them. A visit to another page
of the site keeps them, a reload clears them, and they are in no saved program,
export or share link. An executable is assembled again on each run. `gcc`, `as`,
`cp` and `mv` never put one in place of a text file: they say so, and you pick
another name.

Other gcc flags are accepted and ignored, except that gdb-lite notes whether
the program was built with `-g` (see `gdb n` below); there is no C compiler
here. A link and a run reset the machine like any assemble, and the home
directory is re-seeded right after, so `ls` keeps showing your files and a
program run with `./name` can read them. `gcc -c` and `as` leave the machine as
it is. So does a link while the page runs its own program: that one goes on, the
new program is ready for `./name`, and `gcc` says that gdb-lite is still on the
page's.

After a link, **run** in the page starts the program in the editor, while
**step** and gdb-lite work on the one `gcc` built. Once that one has moved and
stands stopped, **run** carries it on, as it does the editor's own.

The editor marks the line where such a program stands, or where it stopped at a
fault, in the tab that holds its file. The code that `m4` made the file from
counts as that file, as long as no line went. Comments and blanks may differ; a
number or a name changed since the build makes it other code. When the editor
holds other code, or two tabs hold the same, it marks nothing, and `gdb bt`
names the file and the line.

### Filesystem

Files live in a small virtual filesystem (VFS). In the full playground the
VFS is your home directory: uploads, redirect outputs, and loaded example
fixtures persist in your browser (IndexedDB) across reloads, route changes,
and closed tabs, and they survive re-assembling. A file a program writes
stays too, for the next run of any program and in every tab: 16 of them, 1 MiB
together, the ones written, copied or moved last. The console tab names each
one that is not kept, and why.
`cp` and `mv` take such a file byte for byte, and the copy is a program's file
as well; after a loaded save or bookmark they leave the later file alone until
the next build, and say so. If a program writes over an upload, a redirect
output or a fixture, the next run gets the file back as you put it there. `rm`
removes a file for good. Embedded lesson and exercise players stay session-only
sandboxes.

| Command | Effect |
| --- | --- |
| `ls [names]` | List the VFS file names, and what `gcc` and `as` made: all of them, or the files and folders you name. |
| `ls -l` | List with byte counts, or `object` and `executable`. |
| `cat <files>` | Print the contents of VFS files, one after the other. |
| `cp <src> <dst>` | Copy a VFS file, one at a time. |
| `rm <files>` | Remove VFS files. It names each one that is not there; with `-f` it does not. |
| `mv <old> <new>` | Rename a VFS file, one at a time. `mv f f` refuses, like the real tool. |
| `upload` | Open the host file picker to add a file to the VFS. It is kept byte for byte, so a program can read doubles or records from it. |
| `clear` | Clear the terminal scrollback. |
| `reset` | Reset the emulator (memory, registers). Your files are back at the next build or run. |
| `help` | Show the command list. |

A command says so when it does not take an option or a word on its line, and
then does nothing. `>` keeps what a program or `m4` prints, and refuses the
rest.

### gdb-lite

| Command | Effect |
| --- | --- |
| `gdb help` | Show the gdb-lite command list. |
| `gdb n [N]`, `gdb s [N]` | Step one source line, which is what gdb's `next` and `step` mean in a program built with `gcc -g`. gdb's own `next` can instead run on past a label it reaches after a call (it takes the label for a new function), and at the `ret` of a comparator `qsort` calls both stop inside the library; gdb-lite stops on the label's line and on the program's next line. `n` runs a call on the line in one go; `s` stops at the first instruction of a call to the program's own code, and runs a library call such as `printf` whole. A line is an editor line, so an m4 macro that becomes two instructions, or `ldr x0, label`, is one step; where the pc has no line (inside a library call) they step as `ni` does. After `main`'s last line they stop once at its return, as gdb does, and the next one ends the program. `N` steps N lines and stops sooner at a breakpoint, an input wait or the end of the program; each stop prints where it stopped (`reached line 27`, `stopped at the breakpoint on line 18`, `the program exited with code 0`). A count of 0 or less does not move and says where; anything but a whole number is refused. On the course server `n` and `s` step by line only in a program built with `-g`, and without it they run to the end of the function, so the first `n` or `s` after a `gcc` line without `-g` says so, once a session. |
| `gdb si [N]` | Step one instruction, or N, into a call and through the library code of one such as `printf`. With a number it stops sooner as `n N` does and prints where (`reached line 27`, or `reached 0xffff0020 in scanf` inside a library call), and past 1,000,000 steps it pauses as **run** does. **back** takes the steps back one at a time. |
| `gdb ni [N]` | Step over, once or N times: run the call on this line in one go and stop on the next line. On any other instruction it steps one instruction. |
| `gdb finish` | Step out: run until this function returns to its caller. Out of `main`, it runs to the end of the program. |
| `gdb c` | Continue to halt or breakpoint. |
| `gdb b <label>` | Set a breakpoint at a label (resolved via the linker symbol table) and print its number, as gdb does (`breakpoint 1 at 0x0000000000400000 (quit)`); numbers are never given twice. Like gdb, it stays across a reset: the next assemble from the editor finds the label again in the program and sets it there. When the label is gone, the next `gdb` command says `gdb: error in re-setting breakpoint N: unknown label 'quit'`. A terminal build (`gcc`, `./name`) runs past it. Taking the last gutter dot off its instruction deletes it, as gdb's `clear` deletes every breakpoint on a line. |
| `gdb delete [N...]` | Delete breakpoints N..., or with no number every `gdb b` breakpoint. A number no breakpoint has says `gdb: no breakpoint number N`. A gutter breakpoint on the same instruction keeps its stop. |
| `gdb info breakpoints` | List the `gdb b` breakpoints: number, address and label (`pending` when the program in the machine has no such label). |
| `gdb p $xN` | Print a register in hex (`$x0`..`$x30`, `$sp`, `$pc`). |
| `gdb info registers` | Print every register. |
| `gdb x/Ni $pc` | Show N words of memory at the PC, or at the address in a register (`$x0`). N is at most 1024. |
| `gdb x/Ngx $sp` | Show N 8-byte words in hex, two to a line, from `$sp`, `$fp`, any register, or an address (`0x7ffffff0`). N is at most 1024. |
| `gdb bt` | The call stack: `#0` is the function the program is in and its line, `#1` its caller at the line of the call, and so on down to `main`. Past 20 frames the rest, apart from `main`, fold into one line (`... 3 more calls ...`). A program deeper than the 16,384 calls the playground records starts with one line for the calls it did not record (`(#0 to #4: 5 deeper frames, not recorded)`). |
| `gdb info frame` | This function's frame: its size and the addresses it spans, who called it, then each box from the top down (locals by name with their values, or by name with "reached only through its address" for a local the program only passes by address, such as a buffer for `scanf` or `read`; padding, the saved lr and what it returns to, the saved fp and whose frame it points at). |

`ni`, `finish`, `bt` and `info frame` read the same call stack the stack
tab's frames view draws. `ni` and `finish` stop early at a breakpoint, at a
read waiting for input, when the program ends, or at a `ret` that does not
go back to a caller (an overwritten saved lr), and print why they stopped.
After 1,000,000 steps they pause and say so; the same command again goes on
to the same place. Once the program has finished, `bt` and `info frame` say
so, even when it exited from inside a function (`bl exit`, or a `_start`
ending with `svc`) and left frames on the stack, and `c`, `n`, `s`, `si`,
`ni` and `finish` say `gdb: the program has finished` instead of doing
nothing. A program stopped by a fault has not finished: its stack stays.

`si` and `ni` are the instruction-level steps, and neither depends on `-g`.
Ctrl+C stops a program that a gdb-lite command is still running, as **pause**
does.

## Input handling

- A line wider than the terminal goes on in the next row, as in a shell. Ctrl+C at the prompt drops the line you are typing.
- History: ArrowUp and ArrowDown walk previously-submitted lines; repeated identical commands collapse.
- Tab completion: completes against the names `ls` lists. A unique prefix expands; an ambiguous one lists candidates.
- Paste: multi-line clipboard pastes split on any line-break style (`\r\n`, `\r`, or `\n`), and each line submits as a separate command.

Quoting works as it does in the **args** box: `"two words"` is one argument.
Only a bare `<` or `>` redirects; a quoted `">"` or an escaped `\>` is an
ordinary argument.

## Where the code lives

`web/lib/terminal/dispatch.ts` reads each command line and runs it, and
`web/lib/terminal/build.ts` is its `gcc` and `as`.
`web/lib/terminal/input-state.ts` holds the line being typed, the history, and
tab completion. `web/components/panels/TerminalPane.tsx` draws the terminal
with xterm.js, which loads only when the tab is first opened.
