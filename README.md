# AArch64 Playground

An AArch64 (ARMv8) assembly emulator and visual debugger that runs in your
browser, built for students learning ARM assembly in CPSC 355 at the
University of Calgary (not an official university project). Paste a course
program, assemble it, and step through it while the registers, stack, memory,
and output change. There is nothing to install, and your code stays in the
browser tab.

Use it at <https://aarch64-playground.com>, or run your own copy with the
steps in [Run it locally](#run-it-locally).

## What you can do

- Write or paste a program, assemble it, and run it. `printf`, `scanf`,
  command-line arguments, and files work as they do on the course server,
  apart from the [known differences](#known-differences-from-the-course-server).
- Step one instruction at a time, step back, and set breakpoints while the
  registers, the stack, and memory update. Step over a call, step out of a
  function, or run to the line the cursor is on.
- Watch each function's stack frame being built, used, and torn down, drawn
  the way the course draws it: one box per saved register and local, with
  its offset from `fp`. Under the frames, the playground explains a write
  over a saved `fp` or `lr`, a `ret` that goes back to no caller, and a
  caller reading one of `x19` to `x28` after a call left it changed.
- Use a terminal pane that runs the course workflow (`m4`, `gcc`, `./program`)
  on files kept in the browser.
- Write checks for your own program in the playground's **checks** tab. Each
  check gives the program some input and arguments and says what it should
  print, and optionally the exit code. **run checks** runs them all without
  touching the program you are debugging. Checks are not saved: they last
  until you load another program or leave or reload the page, and a share link
  carries them.
- Read 32 lessons, each with programs you can run in place. Every lesson ends
  with buttons to the previous and next lessons, and first links the
  exercises that practice it.
- Practice with 68 coding exercises, checked by running your program on hidden
  inputs, and 68 sets of quizzes, fill-in-the-blank questions, and output
  predictions. Three frame drawings ask you to fill in a paused function's
  stack frame.
- Look up every instruction the emulator accepts, with its syntax, an example,
  the C it matches, and the flags it sets. The list starts with the ones the
  course uses, and you can search it in plain words, such as `multiply` or
  `load a byte`. The reference also walks through the calling convention and
  lists 36 common mistakes, each a program you can run.
- Send a program as a link, with its checks if it has any. Everything is
  inside the link, so no server stores it.
- Install the site as an app. After one visit the playground works offline,
  and **Save every page for offline** keeps the lessons, practice, and
  reference too.

## What it does not do

- It follows one course server's toolchain (GNU `as`, glibc, and GNU m4 on
  AArch64 Linux), not every system, and it does not match that server in
  every case. [Known differences from the course server](#known-differences-from-the-course-server)
  lists the differences known today and links to how they are checked.
- It runs user programs only, with no operating system underneath. System
  registers (`MRS`, `MSR`), barriers and hints (`DMB`, `DSB`, `ISB`, `PRFM`,
  `WFI`, `YIELD`), atomics and exclusive loads and stores (`LDXR`,
  `STXR`, `LDAR`, `STLR`, `SWP`, `CAS`), SVE, and SME are not supported. The
  base Advanced SIMD (vector) set works; its optional extensions (AES, SHA,
  dot product, half-precision arithmetic, and the rest) do not.
- Library calls such as `printf`, `malloc`, and `fopen` do not run glibc's
  code. The emulator answers them and returns what glibc would, apart from
  the [known differences](#known-differences-from-the-course-server). `time` returns
  a fixed value and the clock moves only when a program sleeps, so the same
  input always gives the same run.
- Only some system calls exist (`read`, `write`, `openat`, `close`, `lseek`,
  `exit`, and a few that terminal programs use). Files live in a small virtual
  filesystem in the browser: at most 32 files and 4 MiB.
- The m4 pass handles `define`, macros with arguments, and `undefine`, line
  by line, and refuses `ifdef`, `ifelse`, and `forloop`. A program that uses
  `dnl`, `divert`, `undivert`, `divnum`, `changecom`, or m4 quotes, and that
  this pass refuses or leaves with `divert`, `undivert`, `divnum`,
  `changecom`, or `changequote` where an instruction goes, goes through m4
  in GNU m4's own order instead, as on the course servers, unless this pass
  already spent the whole work budget, which keeps its refusal. That order runs
  `dnl`, `divert` (to 0 or a negative number), `divnum`, `changecom`, and
  quotes, and refuses the other GNU builtins (`undivert`, `include`,
  `changequote`, and the rest) and numbered diversions such as `divert(1)`.
  Line by line, a macro's arguments must close on the line that uses it.
- Output from `gcc -S` may need an edit before it assembles. The
  [instruction reference](docs/instruction-reference.md#gcc-output-compatibility)
  lists the gcc flags that help and what is left to change.
- The terminal's `gcc` only assembles and links. There is no C compiler in the
  browser.
- It counts instructions, not clock cycles, so it cannot tell you how fast code
  runs on a real chip.
- Limits stop a runaway program instead of freezing the tab: 10 million
  instructions per run, an 8 MiB stack, a 16 MiB heap (`malloc` returns 0
  past it), 4 MiB of output, and 32 MiB of text built by m4, counting every
  round of every line (in GNU m4's order, on the same budget, 1 KiB for each
  macro call plus the text it builds or, when longer, the body it reads, and
  8 bytes for each token m4 reads or text it puts back). Step back reaches
  the last 128 instructions, fewer behind steps that write more than 64 KiB,
  such as a `memset` over a large buffer: the records of those steps share
  32 MiB. The editor shows at most
  1,000 warnings and counts the rest on one line.
- Your programs, files, and exercise progress are saved in this browser only.
  There are no accounts, and clearing the site's data deletes them. The
  practice page can export your progress to a file and import it elsewhere.
- A share link holds up to 16 KiB of compressed text. Send a longer program as
  a file: pick **workspace .json** from the playground's **export** menu. The
  file does not carry checks.

## Known differences from the course server

The playground follows one CPSC 355 course server (GNU `as`, gcc, glibc, and
GNU m4 on AArch64 Linux).
[Compare with the course server](docs/TESTING.md#compare-with-the-course-server)
says how it is checked against that server and what the checks find. Where the
two disagree, the server is right. These are the differences known today, with
what to write instead where you can. The list is not complete. If your program
does something else on the server and no entry here says why, please
[report it](#reporting-a-problem).

The m4 entries below are about programs the playground's m4 reads line by
line, which is most of them. A program that goes through GNU m4's own order
instead (the m4 line under [What it does not do](#what-it-does-not-do) says
which) has its m4 read as the server reads it, apart from two cases: the GNU
builtins that order refuses, which the same line names, and a program in
several files, which the playground reads as one file while the server runs
m4 on each.

### Builds here, refused on the server

- **A text after a `;`.** It is a comment here and a statement there. The
  server's assembler reads `;` as the end of one statement and the start of
  another, so `mov w19, 7 ; load the counter` does not build there, and
  `mov w19, 1 ; mov w19, 7` runs both instructions there but only the first
  here. The playground warns about each such line when you assemble. Write
  comments with `//`.
- **A load or store straight from a label with no `.balign` above it.** The
  server's linker refuses two kinds with `relocation truncated to fit`: a
  `:lo12:` load or store at an address that is not a multiple of its size, and
  `ldr x19, n` with `n` off a multiple of 4. Many such lines build here. Even
  the first label of a section counts. Here each section starts on a multiple
  of 8, and on the server bytes of the C startup code come first, 4 in `.data`
  and 1 in `.bss`. So a `:lo12:` load of a `.dword` at the top of `.data`, or
  of a `.word` right after `.string "hello"`, does not build there. Put
  `.balign 8` above 8-byte data and `.balign 4` above 4-byte data, or load the
  address with `ldr x1, =label`.
- **A program with its own `_start`.** Here it runs from `main` when it has
  one and from `_start` when it does not. gcc on the server adds its own
  startup code, which has a `_start` and calls `main`, so a `.global _start`
  fails with ``multiple definition of `_start'`` and a program with no `main`
  fails with ``undefined reference to `main'``. In a program you build with
  gcc, write `.global main` and `main:`.
- **A number the server's assembler cannot work out at that line**, after
  `ldr x1, =` or as a shift amount. It refuses `ldr x1, =SIZE*2` above
  `SIZE = 8`, `ldr x1, =end-start` above `end:`, `ldr x1, =total*2` for any label
  `total`, `ldr w0, =big` above a `big` of more than 32 bits, and
  `lsl x0, x1, end-start` with a `.balign`, or data and then code, between the
  two labels. All of them build here, and `w0` gets the low 32 bits of `big`.
  Set each number above the lines that use it, and do arithmetic on addresses in
  registers.
- **A mistake in a `.type`, `.size`, `.comm` or `.lcomm` line.** The playground
  does not read `.type` and `.size`, so `.type main, %func` and
  `.size main .-main` build here. It lets a `.comm` share a name that the same
  file marks `.global` and defines, and leaves out a `.lcomm` whose size is a
  name for a number below 0. The server's assembler refuses these four. Leave
  `.type` and `.size` out, and define each name once. Of the lines gcc writes
  for a debugger it lets three mistakes pass: one `.file` number with two
  names, a `.cfi_sections` that changes after a function, and a
  `.cfi_return_column` over 255.
- **The math functions.** `pow`, `sqrt`, `sin`, `cos`, `tan`, `sincos`, `exp`,
  `log`, `log10`, `floor`, `fabs`, and `fmod` link here with no flag. On the
  server gcc needs `-lm` at the end of the line (`gcc calc.s -o calc -lm`), or
  the link fails with ``undefined reference to `pow'``. The playground does not
  have the others, such as `ceil` and `round`.
- **A name one file takes from another.** Run and `./program` join a program's
  files into one source. So a label links here without `.global`, a `define`
  reaches the files after its own, and a number such as `SIZE = 8` reaches them
  all. On the server each file goes through m4 and the assembler on its own: the
  label fails with ``undefined reference to `name'``, and the other two are
  unknown in the other files. The terminal pane's `gcc` assembles each file on
  its own too, and says the same. Mark every label another file uses with
  `.global`, and put the defines and numbers a file uses in that file.
- **m4 text in a `.s` file.** The terminal pane's `gcc` and `as` read `define`
  lines themselves. On the server they do not, and stop with
  ``unknown mnemonic `define'``. Run `m4 prog.asm > prog.s` first, and build
  `prog.s`.
- **A name defined twice without quotes.** Line by line, a second `define`
  replaces the first here. GNU m4 on the server expands the name before it
  defines it again, and says nothing. After `define(SIZE, 4)` and
  `define(SIZE, 8)`, `SIZE` is still 4 there. After `define(i_r, w19)` and
  `define(i_r, w20)`, every `w19` below them becomes `w20`. After
  `define(fp, x29)` twice, m4 may never finish once it meets `x29` again. To
  define a name again, quote it (``define(`fp', x29)``) or remove it first with
  ``undefine(`fp')``.
- **A macro name, a backtick, or `dnl` in a `//` or `/* */` comment.** Line by
  line, the playground takes comments out before m4 reads the program, so these
  build here and do nothing special. GNU m4 on the server reads those comments
  as text. It expands a macro named there, so in a `//` comment the later
  lines of a macro whose body spans lines land in the code; a backtick starts
  a quote that runs to the next `'`; in a quoted define body, a `'` in a
  `/* */` comment on a later line ends the quote there; and `dnl` deletes the
  rest of its line and the line break, so the next line joins the comment and
  drops out of the program. The program may then not build there, or build
  without that line. Keep macro names, backticks, apostrophes, and `dnl` out
  of comments.
- **m4 builtin names and nested quotes outside comments.** Line by line, a
  label named `dnl` or `traceon`, a `.string` holding `len(abc)` or `divnum`,
  and a quoted define body with another quote inside it
  (``define(abc, `a `b' c')``) build here as written. GNU m4 on the server
  runs those builtins, which deletes or replaces the words, and drops the
  inner quotes. Keep m4 builtin names out of labels and strings, and do not
  nest quotes in a define body.
- **A file saved as "UTF-8 with BOM"**, a choice in some Windows editors. It
  starts with three bytes you do not see. The playground leaves them out. The
  server's assembler reads them as part of line 1, and the program does not
  build, mostly with `unknown mnemonic`. Save the file as plain UTF-8.

### Refused here, builds on the server

- **Code outside `.text`, or just after a string.** The playground refuses an
  instruction in `.data` or `.rodata`, and one that lands off a multiple of 4
  because of the bytes above it. On the server, code in `.rodata` builds and
  runs. Code in `.data` builds, and the program ends with `Segmentation fault`
  when it gets there. A `main` right after `.string "hello"` builds too and
  ends with `Illegal instruction`; a branch to a label that lands so is refused
  there as well. Put `.text` above your code, and `.balign 4` between data and
  code.
- **`adr` to a label in another section**, such as `adr x0, fmt` with `fmt` in
  `.data`. The playground places its sections too far apart for `adr`
  (`ADR/ADRP target out of +/-1MiB`), all but the first labels of `.rodata`.
  Write `ldr x0, =fmt`, or `adrp` with `add :lo12:`.
- **A `:lo12:` load or store from data that is unaligned only here.** The bytes
  the server puts before your data can also move it onto a multiple of 8: with
  no `.balign`, a `.dword` 260 bytes into `.data` is on one there and 4 bytes
  off here. Past the first 255 bytes of a 4096-byte page no load reaches such
  an address, so the playground refuses the line. Put `.balign 8` right above
  the data, or load its address with `ldr x1, =total`.
- **The same label in two files of a program**, such as a `fmt:` in each. The
  playground reads the files as one source and refuses the second one
  (``symbol `fmt' is already defined``), and so does the terminal pane's `gcc`
  when it links them, or when a label of one file is a number in another
  (`step:` and `step = 4`). On the server a name is its own file's unless
  `.global` marks it. Give the two different names.
- **Some directives.** The playground refuses the assembler's own macros, loops
  and conditions (`.macro`, `.rept`, `.if`; write m4 macros), `.weak`, `.org`,
  `.include`, a `.section` with a name of your own, and the rest that the
  [instruction reference](docs/instruction-reference.md#directives) does not
  list. In the ones it takes, it refuses a name with a `$` in it or in quotes,
  a subsection number, as in `.text 1`, and a `.comm` or `.lcomm` for a name
  that is already a number. It also refuses a character with no closing quote,
  as in `.byte 'a` or `mov w0, 'a` (write `'a'`).
- **Lines the server builds with a warning.** The playground refuses an operand
  left out of an expression, as in `mov w0, 1 *`, a value left out of a list,
  as in `.word 1,,2` (the server puts 0 for both), a number of more than 64
  bits in a `.dword` or after `ldr x0, =`, a `/*` comment left open at the end
  of the file, and a string with no closing quote. On the server such a string
  takes in the lines below it, so a `k: .word 5` there becomes text. If `main`
  or another string is below it, the program does not build there either. Write
  the whole expression and every value, and close every `/*` and every `"`.
- **A label with the name of a number set above it**, such as `total:` below
  `total = 4`. On the server the lines above the label read the number, and the
  lines below it read the label. Give the two different names.
- **A number made from a name nothing defines, when no line reads it**, such as
  a `SIZE = CUONT` or `SIZE = CUONT+4` that is never used. The server's
  assembler says nothing of these two, though it refuses `CUONT*4` and
  `16-CUONT`. Here all are refused, because the name is most often a typo.
  Correct it.
- **A size, an alignment or a shift amount made from names set further down.**
  Most of these come out the same in both places. The ones known not to:
  - `lsl x0, x1, end-end` above `end:` builds only on the server.
  - With `A = s+N`, `N = 4` and then `C = A`, `.balign A-s` builds only on the
    server. So does a `.balign` with `A == A` in it after such a copy of `A`.
    The size of a `.comm`, `.lcomm` or `.fill` goes the same way.
  - With `a = u`, `e = a-u+8` and `u = 4` last, the second of `.balign e`,
    `c = e`, `.balign e` builds only here.
  - From `d1 = s+n-s` above `n = 8`, the server takes how far `s` is from the
    last `.balign` or `.skip`. It refuses `.balign d1` when `s` is one byte into
    `.data`, and a `.skip d1` with a fill byte can leave another number of bytes
    there.
  - After `mov x0, gap-gap`, with `gap` a distance to a label further down, a
    copy of `gap` can have another value there.

  Write the number, or set each name above the lines that use it.
- **A library function the playground does not have**, such as `ungetc`. The
  playground refuses the call by name; gcc on the server links it. The
  [instruction reference](docs/instruction-reference.md#c-library-functions)
  lists the functions the playground has.
- **Some operands.** The playground refuses gcc's `:got:` operands (write
  `ldr x0, =stdin`), a `q` register or `ldrsw` with `=` (write
  `ldr x9, =5` and move or extend it from there), a load from a bare multiple of
  4 such as `ldr x0, 64` (by a name for the number, `ldr x0, SIZE` builds and
  then stops the program, also with a `SIZE` such as 5, which the server
  refuses) or from a sum with its label last, such as
  `ldr w0, 4+total` (write `ldr w0, total+4`), a branch to a place between two
  instructions, such as `b main+2`, and an `fmov` number written as its bits,
  such as `fmov d0, 0x4000000000000000` (write `fmov d0, 2.0`). The server
  wraps the offset of a load or store to 32 bits, so `[x1, 0xffffffff]` is
  `[x1, -1]` there (write `-1`). It also takes a lane number that is a name, as
  in `v0.s[LANE]` (write the number), and a lane after a whole arrangement, as
  in `v1.4s[0]` (write `v1.s[0]`).
- **m4 words and calls the playground's m4 does not run.** `ifelse`, `eval`,
  `incr` and others work on the server. The m4 line under
  [What it does not do](#what-it-does-not-do) says what runs here. Line by line,
  the playground also refuses three things that can build there:
  - A macro call whose arguments close on a later line, such as `jump_to(done`
    with its `)` on the line below. Close them on the line that calls the macro.
  - `divnum` as an operand, which is 0 there. Write the number.
  - `dnl` after an instruction, which deletes the rest of the line and the line
    break there. Put notes in `//` comments.

### Builds in both places, runs differently

- **Registers a library call may change.** After `printf`, `scanf`, `malloc`,
  or any other library call, the playground fills the registers the call may
  change (`x0` to `x18` other than a result in `x0`, most of the `v`
  registers, and the flags) with a fixed pattern, `0xdeadbeefdeadbeef` in
  the `x` registers, and its console notes the first read of each. On the
  server they hold whatever the library left there, which can change with the
  input. The same program may print another number there, crash, never
  finish, or seem to work, while a load or store at the pattern's address
  always stops here. Keep a value you need after a call in `x19` to `x28`, or
  on the stack.
- **Memory nothing has written.** On the server a load from it mostly goes
  through and gives whatever was there. Here it gives 0 in a small frame, in a
  new `malloc` block, and in `.data`, `.bss` and `.rodata` up to the end of the
  section's last page (4,096 bytes). These loads stop here with a memory fault
  and mostly go through there: from the low end of a local array of more than
  16 KB, past `main`'s frame, just before the first variable in `.data` or the
  first `malloc` block, well past the end of a block, and one element past an
  array that ends where a page does, such as 4,096 bytes at the start of
  `.data` or `.bss`. A load past the last variable can also go through here and
  stop there, where the page may end sooner. Store a value before you load it,
  and stay inside each array and block.
- **Text and input the C library holds.** On the server `printf` and `putchar`
  hold their text back. In a terminal it comes out at the end of a line, when
  `scanf`, `getchar` or `fgets` reads what you type, and at the end of the
  program. So a prompt with no `\n` comes too late for a `read` or `write`
  system call or a `usleep`, and is lost in a crash or an exit through `svc`.
  In a file or a pipe (`> out.txt`) whole lines are held and lost too, and so
  is what `fprintf` writes to a file, until `fclose`. `scanf`, `getchar` and
  `fgets` also take in the whole line you type, or all of a short input from a
  file or a pipe, so a `read` system call after them waits for the next line or
  gets nothing. Here nothing is held: text shows at once, and `read` gets what
  `scanf` left, such as the `\n` after a number. Call `fflush` with 0 in `x0`
  before a system call or a sleep, end the program with `ret` from `main` or
  `bl exit`, and do not mix `read` with `scanf`.
- **What `main` starts with.** Past the null after the last argument, the
  server's `argv` runs on into the environment, and `x2` to `x28` hold what
  the startup code left there. Here the words after the null are the
  arguments' own text, and those registers hold 0. A program that reads an
  argument it was not given may crash here and run on the server. Check
  `argc` (`x0` at `main`) before you read an argument, and set a register
  before you read it.
- **An exit status below 0 or over 255.** The playground shows the number as
  `main` returned it, such as `exit 300` or `exit -1`. On the server only its
  low 8 bits are left, so `echo $?` prints 44 and 255. Return a number from 0
  to 255.
- **A label with the name of a library function in one file of several**, such
  as `exit:` in a helper. The playground reads the files as one source, and so
  does the terminal pane's `gcc` when it links them. So `bl exit` in the other
  files goes to that label, and the program may never end. On the server the
  label is its own file's unless `.global` marks it, and the other files reach
  the library's `exit`. Give the label another name, such as `done:`.
- **A name given to a second register with `.req`.** After `count .req w19` and
  then `count .req w20`, `count` is `w20` here. The server's assembler keeps
  `w19` and only warns (`ignoring redefinition of register alias 'count'`).
  Give the second register a name of its own.
- **A `b` or `bl` to a number worked out from labels**, such as `b last-first`
  or `b 8-main`. Here it jumps, the first one by that many bytes past the line
  itself. The server's linker makes such a line do nothing. (`b.eq`, `cbz` and
  the like jump in both places.) And `bl x9` after a line `x9 = total` calls
  `total` on the server, and stops here with `Segmentation fault`. Branch to a
  label.
- **`svc` with 0 in `x8`.** It ends the program here. On the server it is a
  system call that returns an error, and the program goes on. Put 93 in `x8`
  to end a program.
- **A whole number in hex, binary or with a leading 0 after `.double` or
  `.float`**, such as `.double 0x10`. Here it is 16. The server's assembler
  drops the `0x` and reads 10, and it refuses `.double 0x1F`. Write the number
  in decimal.
- **A section's name without its dot, or `.section .rodata # note`.** Here
  `.section rodata`, `data`, `bss` and `text` are the sections whose names have
  the dot, and the note is a note. The server's assembler makes a section named
  `rodata`, or `.rodata#note`, which is never loaded, so the program prints
  nothing or stops with `Segmentation fault`. After a note of two words or more
  it refuses the line. Write `.section .rodata`, `.data`, `.bss` or `.text`,
  with `//` before a note.
- **A label where an instruction takes a number**, such as `mov x9, total` or
  `add x1, x1, total`. Neither place gives the label's address: both put in how
  far it is from the start of its section. On the server that is the part of
  the section the label's own file wrote, and 0 for a label marked `.global`;
  here it is the whole section. `and`, `orr`, `eor`, and `tst` build only when
  that number is a valid mask, and so does `mov sp, total` on the server, so a
  line may build in one place alone. Here `mov sp, total` always builds, and
  leaves `sp` as it was when the number is no mask. Load an address with
  `ldr x9, =total`.
- **`sub wsp, wsp, 16`** and any other line that writes `wsp`. It clears the
  top half of `sp`, which is 0 here already and is not on the server, so the
  next load or store on the stack stops there with `Segmentation fault`. Write
  `sp`.
- **Printed addresses.** Here each section starts at a fixed address (`.data`
  at `0x600000`) and the stack starts just below `0x80000000`. On the server
  they sit elsewhere, so a printed address (`%p`, or a pointer printed as a
  number) differs. Print values, or an address minus the label it belongs to.
- **Rare `printf` and `scanf` conversions.** Here `printf` stops the program at
  `%a` and at a long double (`%Lf`), and prints only the first letter of a wide
  string (`%ls`). It does not know `%b`, `%n`, `%m`, `%C`, `%S`, `%w16d` or
  `%1$d`, and prints them as letters, such as `%b` for `%08b` and `%$d` for
  `%1$d`. `scanf` stops at a long double, `%b`, a string it allocates (`%ms`),
  `%C`, `%S`, `%'d`, `%w16d` or `%1$d`, and returns how many fields it read
  before that one. The server takes them all. Use `%d`, `%ld`, `%x`, `%f`
  (`%lf` in `scanf`), `%s` and `%c`.
- **`qsort` with elements of more than 32 bytes.** Your comparator gets the
  same two elements at each call in both places. The server moves such elements
  once, after the last call, and here they move while `qsort` sorts, so a
  comparator that prints the addresses it gets, or the whole array, can show
  something else there. Print what the two elements hold.
- **Memory a program may not use.** Some stores just outside the program's data
  or its first `malloc` block land here and stop on the server with
  `Segmentation fault`. The server keeps bytes of the linker's and the C
  library's own there, and how many depends on the program: about 32 before the
  first variable in `.data`, plus 8 for each library function the program
  calls, and at least 16 before the first `malloc` block. Here a store may land
  up to a page (4,096 bytes) before either. Past the last variable a store
  lands to the end of a page in both places, about two pages later here at
  most. In a program with a `.bss`, every store between the end of `.data` and
  `.bss` lands here too, up to 1 MiB on. A store far past the end of a `malloc`
  block lands here, up to the end of the 16 MiB heap, and stops on the server
  once it passes the memory glibc took. A store that lands on the server can
  still break a later library call there: write past a block, and a later
  `free` can stop the program with `Aborted`. `free` itself writes over the
  first 16 bytes of the block there and leaves them alone here, so a loop that
  frees a node and then loads `next` from it works here and can crash there.
  Load `next` before you free the node. The other way round, two stores stop
  here and can land on the server: one more than a page before `argv`, which is
  on the stack there, and one more than a page before the first `malloc` block,
  once `printf` or `scanf` has used a pipe or a file. A system call (`svc`)
  that reads from an address nothing covers, such as a `write` from
  `0x100000000`, stops with a memory fault here, where Linux returns -14 and
  the program goes on. Keep what the program changes in `.data` or `.bss`, and
  stay inside each array and block.
- **`.rodata` the program changes.** A store into it stops the program in both
  places, with two exceptions. `.section .rodata, "aw"` makes it writable on the
  server, whose assembler only warns about the flags; here the flags change
  nothing. And `qsort` on a table there that is already in order stops here when
  its elements have more than 32 bytes, where the server has nothing to move and
  goes on. Put what the program changes or sorts under `.data`.
- **The last function without a `ret`.** Here the program stops when it runs
  past its last instruction. On the server it runs on into whatever code the
  linker put after it. End every function with `ret`.
- **Some faults have other words here.** A load from an address nothing
  covers stops with `memory fault`, a load or store in the first 4,096 bytes
  of memory, where a null pointer points, with `stopped`, and a recursion that
  runs out of stack with `stack overflow`, where the server says
  `Segmentation fault` for all three. A word that is not an instruction, in
  `.text` or `.rodata`, stops with `unknown instruction`, where the server
  says `Illegal instruction`. A `free` of a pointer `malloc` did not return, or
  a second `free` of the same one, stops with `free(...)` and the reason, where
  the server says `Aborted`.
- **Files.** What a program finds and leaves differs in these ways:
  - There is no `mkdir` here, and a folder you made on the server is not here:
    for `out/scores.txt`, `openat` returns -2 and `fopen` returns 0 while no
    file is in `out`, even to create the file. Use a name with no folder in it,
    or put a file in the folder first, in the terminal pane:
    `cp a.txt out/a.txt`.
  - The folders above yours (`../x.txt`), the ones anyone can write to (`/tmp`,
    `/var/tmp`, `/dev/shm`, `/run/lock`) and any folder under `/home`, even one
    the server does not have, count as there; the server's other folders do not.
    Opening a folder itself, such as `.`, returns -2 here and a file descriptor
    on the server.
  - A file a program writes stays for every later run in the playground, as in
    your folder on the server, until `rm` removes it in the terminal pane, but
    only 16 stay, 1 MiB together: the ones written, copied or moved last. Your
    own uploads do not count among them. A file that grows past 1 MiB stays as
    it was when it last fit, which can be in the middle of a run. The console
    names each file that is not kept, and why. A lesson, an exercise and **run
    checks** start without the files programs wrote.
  - A program works on a copy of the files, made when it is built. What it
    writes goes into your folder only while the file there is still the one it
    started with. When a program in another tab has written to it since, that
    one stays, and the console says that this run's is not kept. On the server
    both write to the file itself, and with `O_APPEND` it holds what each added.
  - A run waits at most a second for the browser to hand out the files earlier
    runs wrote, and has room for 32 files, 4 MiB together, your own first. The
    console names each file it starts without, and what the run writes under
    such a name is not kept.
  - When the browser's storage is full or closed to the page, files last until
    you leave or reload the page. The console names them.
  - Once you load a save or a bookmark, nothing the program writes is kept until
    the next build, since a later run may have written more, and `cp` and `mv`
    leave the files programs wrote as they are. A bookmark runs its
    program again with the files as they are now, so it can take another way
    than it took when you made it.
  - A file you uploaded, an example's own file, one you made in the terminal
    pane with `>`, and a copy of any of these come back for each run as you put
    them there, whatever a program wrote over them; on the server that stays
    written over.
  - When you `rm` or `mv` a file that a program has open, its next write makes
    the old name again here, without what was in the file; on the server the
    name stays gone.
  - `/dev/null` and the server's other devices are plain files here: one keeps
    what a program writes to it, and opening it without `O_CREAT` returns -2
    before that. A name over 255 letters opens here, where the server returns
    -36.
  - `close` of 0, 1 or 2 returns -9 here and works on the server. In the flags
    of `openat`, access mode 3 opens for writing here, where the server's writes
    return -9; `O_PATH`, `O_DIRECTORY` and `O_TMPFILE` do nothing; and
    `O_CREAT|O_EXCL` on `./` returns -21, not -17.
  - A program that asks whether its output is a terminal is told yes here, even
    under `> file` in the terminal pane.
  - `<` and `>` in the terminal pane carry only text: the program, or the file,
    gets other bytes in place of those that are not UTF-8, and a note says so.
    Open or write such a file by its name, which keeps every byte.
- **Limits.** A program that needs more than 10 million instructions without
  sleeping stops here (the limits above list the rest), and each section holds
  at most 1 MiB. `time` returns a fixed value and `getrandom` the same bytes on
  every run, so a program that seeds `rand` with either prints the same numbers
  each time here.

### Stepping and the terminal pane

- **What `gcc` and `as` make** in the terminal pane is no file like the others.
  An object file or a program is there for `ls`, `cp`, `mv`, `rm`, `gcc` and
  `./name` until you close or reload the page; a visit to another page of the
  site and back keeps it. `cat` says it is machine code, and `ls -l` says what it
  is and not how long. When the name after `-o` is a text file of yours, gcc and
  as on the server write over it, and here they refuse.
- **`gcc` and `as` say less** in the pane. They name the first mistake of each
  file, where the server lists them all, and they ignore every flag but `-c`,
  `-o` and `-g`, so `-S` builds the program. `gcc main -o prog` builds here from
  a source file named `main`; on the server the name has to end in `.s`, or gcc
  hands the file to the linker, which refuses it.
- **The other commands** in the pane take less, and say so. One command goes on
  a line, so a `&&`, a `;` or a `|` is refused. `cp`, `mv` and `m4` take one
  file at a time, `rm` knows only `-f`, `ls` does not sort (`-t`, `-r`, `-S`), and
  `>` keeps what a program or `m4` prints and nothing else.
- **A program's own name.** `argv[0]` is `./program` here, whatever name `gcc`
  gave the program. On the server it is the name you type, such as `./sensors`.
- **gdb-lite's `n` and `s`** step one source line, even after a `gcc` line
  without `-g` (they say so once a session). In gdb on the server they step
  by line only in a program built with `gcc -g`, and without `-g` they run to
  the end of the function. gdb on the server counts the lines m4 writes, so a
  macro whose body spans two lines is two steps there and one here. gdb's own
  `next` can also run on past a label it
  reaches after a call, taking the label for a new function, and at the `ret`
  of a comparator `qsort` calls, both `next` and `step` stop inside the
  library; gdb-lite stops on the label's line and on the program's next line.
  On the server, build with `gcc -g` before you use them, or step one
  instruction at a time with `si` and `ni`.
- **gdb-lite's `c` after a fault** does nothing: the program stays stopped
  where it faulted. gdb on the server goes on, and the program ends with the
  signal (`Program terminated with signal SIGSEGV`). Read the fault where it
  stopped, then run the program again. The [terminal guide](docs/terminal.md#gdb-lite)
  says what each gdb-lite command does.
- **`ldr xN, label`** is two instructions here, because the playground loads
  the value through the literal pool, and one on the server, so `si` takes two
  steps on that line. The [instruction reference](docs/instruction-reference.md)
  notes this and a few smaller cases, such as `.ltorg`, beside the forms they
  concern.

## Run it locally

You need:

- Rust 1.99 or newer, installed through [rustup](https://rustup.rs/)
- [wasm-pack](https://wasm-bindgen.github.io/wasm-pack/) 0.15
- [Node.js](https://nodejs.org/) 24

From the repository root:

```bash
rustup target add wasm32-unknown-unknown
cargo install --locked --version 0.15.1 wasm-pack
wasm-pack build emulator --target web --out-dir ../web/lib/wasm
wasm-pack build emulator --target nodejs --out-dir ../web/lib/wasm-node
cd web
npm ci
npm run dev
```

Open <http://localhost:3000>. To use another port, pass it after `--`, as in
`npm run dev -- -p 3151`.

The first `wasm-pack` build is the emulator the site loads. The second is a
Node.js copy that the tests and `npm run build` need. `--out-dir` is relative
to `emulator/`. Rebuild both after you change anything under `emulator/`.

For a production build, run these in `web/`:

```bash
npm run build
npm run start
```

A local production server logs browser console errors for Vercel's two
analytics scripts, which exist only on Vercel. In Chrome, each script logs a
404 error and a refused-script error. The errors do not affect the site.

To run the tests, see [docs/TESTING.md](docs/TESTING.md). To change the code,
start with [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md). Every doc is listed in
[docs/README.md](docs/README.md).

## Privacy

The site has no accounts and asks for no personal data. Vercel Web Analytics
and Speed Insights count page views in aggregate; they set no cookies. Your
programs, uploaded files, the files your programs write, and arguments stay in
your browser's localStorage and IndexedDB, and clearing the site's data deletes
them.

## Reporting a problem

Open an issue with the program and what you expected. Report a security
problem privately through
[GitHub's advisory form](https://github.com/Abdalla-Eldoumani/aarch64-playground/security/advisories/new).

## License

AGPL-3.0. See [LICENSE](LICENSE) for the full text.

Copyright (C) 2026 Abdalla Eldoumani.
