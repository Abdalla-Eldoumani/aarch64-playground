//! The directives against GNU as and ld. directives.txt holds a few hundred
//! short programs, each with what the two make of it: the words they refuse
//! it with, or the bytes of every section and the place of every name. A row
//! is `program | answer | warnings`, with `~` between the program's lines,
//! and the program comes after `HEAD`. The tests below the table are for what
//! it cannot hold: a program in several files, what a crafted line may cost,
//! and `fgetc` and `svc` at run time.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::errors::EmuError;
use aarch64_emulator::frontend::lint::lint;
use aarch64_emulator::frontend::pipeline::{assemble_hosted, LinkedImage};
use aarch64_emulator::layout::{BSS_BASE, CODE_BASE, DATA_BASE, RODATA_BASE};
use std::time::{Duration, Instant};

/// Rows both refuse, with words of the playground's own.
const OWN_WORDS: [&str; 13] = [
    ".data ~ .skip \"a\"",
    ".data ~ a: .byte 9 ~ .fill \"a\" ~ b:",
    ".text foo",
    ".text # c",
    ".data # c",
    ".data , ~ a:",
    ".data ~ .double +-1.5",
    ".data ~ .double nano",
    "mov x0, 1 # c",
    "mov x0, #1 # c",
    "add x0, x1, x2 #c",
    "mov #5",
    "svc foo",
];

const HEAD: &str = "        .text\n        .global main\nmain:   ret\n";

/// "assembly error at line 4: ..." is the crate's own opening.
fn message(error: &EmuError) -> String {
    let text = error.to_string();
    text.split_once(": ").map_or(text.clone(), |(_, message)| message.to_string())
}

fn build(source: &str) -> Result<(LinkedImage, Cpu), String> {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).map_err(|e| message(&e))?;
    cpu.load_linked_image(&image).expect("load");
    Ok((image, cpu))
}

/// The message of a program that is refused, and nothing for one that builds.
fn refusal(source: &str) -> String {
    build(source).err().unwrap_or_default()
}

fn base_of(section: &str) -> u64 {
    match section {
        ".text" => CODE_BASE,
        ".data" => DATA_BASE,
        // A `#` note after the name is part of it there, which the README says.
        ".rodata" | ".rodata#note" => RODATA_BASE,
        ".bss" => BSS_BASE,
        other => panic!("the table names a section {other}"),
    }
}

/// What differs from the server's answer, if anything does.
fn difference(program: &str, answer: &str) -> Option<String> {
    let built = build(&format!("{HEAD}{}\n", program.replace(" ~ ", "\n")));
    let (image, cpu) = match (built, answer.strip_prefix("refused: ")) {
        (Err(message), Some(words)) => {
            // ld and the assembler go on to quote the section; the first words are the reason.
            let first = message.lines().next().unwrap_or("");
            let same = words.starts_with(first) || first.starts_with(words) || OWN_WORDS.contains(&program);
            return (!same).then(|| format!("says `{first}`, not `{words}`"));
        }
        (Err(message), None) => return Some(format!("refused here: {message}")),
        (Ok(_), Some(words)) => return Some(format!("builds here, refused there: {words}")),
        (Ok(built), None) => built,
    };
    let mut commons: Vec<(u64, u64)> = Vec::new();
    let mut reserved = 0;
    for fact in answer.split_whitespace() {
        let (name, value) = fact.split_once('=').unwrap();
        // A load from a label is two words here, and the table keeps a name's
        // last value where this one keeps its first.
        if value.starts_with(".text+") && program.contains("ldr") || name == ".text" && program.contains("ldr") || name == "M" {
            continue;
        }
        if let (true, Some(size)) = (name == ".bss", value.parse().ok()) {
            reserved = size;
            continue;
        }
        if name.starts_with('.') && !value.starts_with("common:") {
            let bytes = cpu.mem.read_bytes(base_of(name), value.len() / 2).unwrap();
            let here: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
            if here != value {
                return Some(format!("{name} is {here}, not {value}"));
            }
            continue;
        }
        let Some(&here) = image.symbols.get(name) else { return Some(format!("no `{name}` here")) };
        if let Some(common) = value.strip_prefix("common:") {
            let (size, align) = common.split_once(':').unwrap();
            let (size, align): (u64, u64) = (size.parse().unwrap(), align.parse().unwrap());
            if !here.is_multiple_of(align.next_power_of_two()) || here < BSS_BASE {
                return Some(format!("`{name}` is at {here:#x}, off its alignment {align}"));
            }
            commons.push((here, size));
        } else if let Some((section, offset)) = value.split_once('+') {
            let there = base_of(section) + offset.parse::<u64>().unwrap();
            if here != there {
                return Some(format!("`{name}` is at {here:#x}, not {there:#x}"));
            }
        } else if here as i64 != value.parse::<i64>().unwrap() {
            return Some(format!("`{name}` is {}, not {value}", here as i64));
        }
    }
    commons.sort();
    let mut end = BSS_BASE + reserved;
    for (at, size) in commons {
        if at < end {
            return Some(format!("a common name at {at:#x} shares bytes with what ends at {end:#x}"));
        }
        end = at + size;
    }
    let here = image.data_spans.iter().find(|(from, _)| *from == BSS_BASE).map_or(BSS_BASE, |(_, to)| *to);
    (here != end).then(|| format!(".bss ends at {here:#x}, not {end:#x}"))
}

#[test]
fn every_program_of_the_table_builds_or_is_refused_as_gnu_as_and_ld_do() {
    let mut wrong = Vec::new();
    let mut read = 0;
    for row in include_str!("directives.txt").lines().filter(|l| !l.starts_with("# What")) {
        let mut cells = row.split(" | ");
        let (program, answer) = (cells.next().unwrap(), cells.next().unwrap());
        read += 1;
        if let Some(difference) = difference(program, answer) {
            wrong.push(format!("{program}\n    {difference}"));
        }
        // What GNU as warns about, the editor does. m4 names have warnings of their own.
        let warned = !lint(&format!("{HEAD}{}\n", program.replace(" ~ ", "\n"))).is_empty();
        if warned != cells.next().is_some() && !program.contains("define(") && !answer.starts_with("refused") {
            wrong.push(format!("{program}\n    warns here: {warned}, and not there"));
        }
    }
    assert!(wrong.is_empty(), "{} programs differ:\n{}", wrong.len(), wrong.join("\n"));
    assert!(read > 900, "the table was not read whole: {read}");
}

/// gcc-output.s is what gcc 13.3 `-S` writes for an `int twice(int n)` and a
/// `main` that prints `twice(21)`, and the number is what qemu prints.
#[test]
fn a_file_gcc_wrote_builds_as_it_stands() {
    let (_, mut cpu) = build(include_str!("gcc-output.s")).unwrap();
    assert!(cpu.run_until_break(10_000).unwrap().halted);
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "42\n");
}

/// GAS reads each file by itself, and does not say where the open one starts.
#[test]
fn a_procedure_ends_in_the_file_it_starts_in() {
    let refused = |source: &str| assemble_hosted(source, &Cpu::new().host).err().map(|error| error.to_string());
    let (start, end) = (format!("{HEAD}        .cfi_startproc\n"), "        .cfi_endproc\n");
    let second = "# 1 \"helper.s\"\n";
    for source in [start.clone(), format!("{start}{second}{end}"), format!("{start}{second}        .cfi_startproc\n{end}")] {
        let error = refused(&source).expect(&source);
        assert!(error.contains("line 4: open CFI at the end of file"), "{error}\n{source}");
    }
    assert_eq!(refused(&format!("{start}{end}{second}        .cfi_startproc\n{end}")), None);
}

/// The server's linker starts each file's part of a section at the widest
/// alignment in it, and reads each file from `.text` and as far as its
/// `.end`. The number is what the two files print under qemu.
#[test]
fn a_file_of_a_program_starts_as_a_file_does() {
    let main = "        .section .rodata\nfmt:    .string \"%d\\n\"\n        .text\n        .balign 4\n        .global main\n\
                main:   stp     x29, x30, [sp, -16]!\n        bl      last\n        mov     w1, w0\n        ldr     x0, =fmt\n        \
                bl      printf\n        mov     w0, 0\n        ldp     x29, x30, [sp], 16\n        ret\n        .data\n\
                name:   .string \"abcd\"\n        .end\nNotes, which don't assemble: \"quote\n";
    // No `.text` line of its own, and a record that starts where the first file's five bytes end.
    let helper = "        .global last\nlast:   ldr     x9, =copies\n        mov     w10, 77\n        str     w10, [x9, rec_size + 4]\n        \
                  ldr     w0, [x9, rec_size + 4]\n        adrp    x9, after\n        ldr     x10, [x9, :lo12:after]\n        \
                  add     x0, x10, w0, uxtw\n        ret\n        .data\nrec:    .hword  1\n        .balign 4\n        .word   2\n\
                  rec_size = . - rec\n        .balign 8\ncopies: .skip   2 * rec_size\nafter:  .dword  1000\n";
    let (image, mut cpu) = build(&format!("{main}# 1 \"helper.s\"\n{helper}")).unwrap();
    assert_eq!(image.symbols["rec_size"], 8);
    assert_eq!(image.symbols["rec"] % 8, 0);
    let run = cpu.run_until_break(10_000).unwrap();
    assert!(run.halted, "the program did not end");
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "1077\n");
    // A line that only looks like the start of a file changes nothing.
    for line in ["# 1 helper.s", "# 2 \"helper.s\"", "// ---- helper.s ----"] {
        let source = format!("{HEAD}        .data\n        .byte 1\n{line}\nv:      .byte 2\n        .balign 8\n");
        assert_eq!(build(&source).unwrap().0.symbols["v"], DATA_BASE + 1, "{line}");
    }
}

/// The same with the alignment written as a name. GNU as and ld put `last` at
/// a multiple of 32 and `rec_size` at 12.
#[test]
fn an_alignment_written_with_a_name_counts_for_its_files_part() {
    let main = format!("{HEAD}        .data\n        .byte 1, 2, 3, 4, 5\n");
    let helper = "A = 4\nP = 5\n        .data\nrec:    .byte 1\n        .balign A\n        .word 2, 3\nrec_size = . - rec\n";
    let third = "        .data\nlast:   .byte 1\n        .align 3, A\n        .align P\n";
    let (image, _) = build(&format!("{main}# 1 \"helper.s\"\n{helper}# 1 \"last.s\"\n{third}")).unwrap();
    assert_eq!(["rec", "rec_size", "last"].map(|name| image.symbols[name]), [DATA_BASE + 8, 12, DATA_BASE + 32]);
}

/// GNU as takes a `#` note where a statement could start and nowhere else, so
/// after a whole line the message says how to write one, whatever the note's
/// own words would be refused for.
#[test]
fn a_hash_note_after_a_directive_or_an_equate_says_to_write_it_with_slashes() {
    for line in [
        ".word 5", ".byte 1, 'b'", ".double 1.5", ".string \"a # b\"", ".skip 8", ".fill 2, 4, 1", ".balign 4", ".global main",
        ".comm a, 8", ".data", ".section .rodata, \"a\"", ".arch armv8-a", ".equ N, 5", "N = 5", "N = . - main", "lab: .word 5",
    ] {
        for note in [" # five", " # it's \"five", "\t# five?", " #five", "# 5% of N"] {
            let refused = refusal(&format!("{HEAD}{line}{note}\n"));
            let words = "character is `#'\na `#` opens a note only at the start of a line: write the note with `//`";
            assert!(refused.contains(words), "{line}{note}: {refused}");
        }
    }
    // A number with a `#`, and a line that is wrong before the note, keep their own words.
    for (line, words) in [(".word #5", "without the `#`"), ("N = #5", "without the `#`"), (".wrod 5 # five", "unknown pseudo-op")] {
        let refused = refusal(&format!("{HEAD}{line}\n"));
        assert!(refused.contains(words), "{line}: {refused}");
    }
}

#[test]
fn a_load_from_the_second_byte_says_byte() {
    let refused = refusal(&format!("{HEAD}        ldr     w0, n + 1\n        .data\nn:      .word   1, 2\n"));
    assert!(refused.contains("\nthis loads from 1 byte into `.data`"), "{refused}");
}

#[test]
fn a_zero_from_further_down_is_named() {
    for line in ["mov x0, 10/(SIZE*N)", "A = 10%-N", ".word 10/N"] {
        let refused = refusal(&format!("SIZE = 4\n{HEAD}{line}\nN = 0\n"));
        assert!(refused.starts_with("division by zero\n`N` has its value from a line further down"), "{line}: {refused}");
    }
    // The 0 comes through `A`, which waits for it, however far below both it is used.
    for line in ["mov x0, 10/A", "mov x0, #10%(A*2)", "Q = 10/A", ".data\n.word 1, 10/A", ".data\n.byte 10%-A"] {
        for lines in [format!("A = N\nN = 0\n{line}\n"), format!("A = N\n{line}\nN = 0\n"), format!("{line}\nA = N\nN = 0\n")] {
            let refused = refusal(&format!("{HEAD}{lines}"));
            assert!(refused.starts_with("division by zero\n`A` has its value from a line further down"), "{lines}: {refused}");
        }
    }
}

/// All that one macro call writes is on one line of the editor. The first of
/// these was built as a division by 1, and the other two took the value that
/// stands last and the one from below. GNU as answers as written here.
#[test]
fn what_one_macro_call_writes_keeps_its_order() {
    let words = |body: &str, before: &str, after: &str| {
        let (image, cpu) = build(&format!("define(call, `{body}')dnl\n        .text\n        .global main\nmain:\n{before}call\n{after}ret\n"))?;
        Ok::<_, String>(cpu.mem.read_bytes(image.symbols["main"], 4).unwrap())
    };
    let mov = |value: u32| Ok((0x5280_0000 | value << 5).to_le_bytes().to_vec());
    let refused = words("mov w0, 10/B\nB = 0", "", "").unwrap_err();
    assert!(refused.starts_with("division by zero\n`B` has its value from a line further down"), "{refused}");
    assert_eq!(words("A = N\nA = 3", "", "mov w0, A\nN = 5\n"), mov(3));
    assert_eq!(words("mov w0, B\nB = 7", "B = 4\n", ""), mov(4));
}

/// `{}` is an expression over the names, in every place that reads one.
const PLACES: [&str; 44] = [
    "mov x0, {}", "movz w0, {}", "movk x0, 5, lsl {}", "add x0, x1, {}", "sub w0, w1, #{}", "cmp x0, {}", "and x0, x1, {}",
    "lsl x0, x1, {}", "lsr w0, w1, {}", "asr x0, x1, {}", "ror x0, x1, {}", "add x0, x1, x2, lsl {}", "orr x0, x1, x2, lsr {}",
    "add x0, x1, w2, sxtw {}", "ubfx x0, x1, {}, 4", "ubfx x0, x1, 4, {}", "sbfiz x0, x1, {}, 1", "bfi w0, w1, {}, 1",
    "ccmp x0, {}, 0, eq", "ccmp x0, 1, {}, eq", "tbz x0, {}, main", "ldr x0, [x1, {}]", "ldr x0, [x1, x2, lsl {}]",
    "ldr w0, [x1, w2, sxtw {}]", "str x0, [x1], {}", "ldr x0, ={}", "ldr w0, start + {}", "fcvtzs x0, d0, {}", "svc {}",
    "Q = {}\nmov x0, Q", ".data\n.byte {}", ".data\n.hword {}, 1", ".data\n.word {}", ".data\n.dword {}", ".data\n.skip {}",
    ".data\n.skip 4, {}", ".data\n.fill {}, 2, 1", ".data\n.fill 2, {}, 1", ".data\n.fill 1, 2, {}", ".data\n.balign {}",
    ".data\n.byte 1\n.align {}", ".comm c, {}", ".comm c, 8, {}", ".lcomm c, {}",
];

/// Three names, and a line that reads them: what one macro call writes is what
/// the same lines are without it, whether the line stands below the call, in
/// it below the names, or in it above them.
#[test]
fn names_that_one_macro_call_sets_are_the_names_its_lines_set() {
    let host = Cpu::new().host;
    let ask = |source: String| match assemble_hosted(&source, &host) {
        Ok(image) => Ok((image.writes, image.symbols, image.data_spans)),
        Err(e) => Err(message(&e)),
    };
    let bodies = ["N", "N*150", "(end - start)/4", "0", "2", "300", "A+1"];
    let (mut wrong, mut built) = (Vec::new(), 0);
    // Every two bodies meet in each pair of the three names.
    for (i, j) in (0..6).flat_map(|i| (0..7).map(move |j| (i, j))) {
        let [a, b, c] = [bodies[i], bodies[j], bodies[(i + j) % 7]];
        // Half of the places at a time, and every place in half of the rounds.
        for (k, place) in PLACES.iter().enumerate().skip((i + j) % 2).step_by(2) {
            let n = (i + k / 2) % 2 * 2;
            for value in ["A", "B", "C", "A*2+B-C", "10/A", "10/B", "10%C"] {
                let line = place.replace("{}", value);
                let names = "A = $1\nB = $2\nC = $3";
                let tail = format!("\n.data\nstart: .word 1, 2, 3\nend:\nN = {n}\n");
                let below = format!("\n{line}");
                for (body, rest) in [(names, below.as_str()), (&format!("{names}\n{line}"), ""), (&format!("{line}\n{names}"), "")] {
                    let lines = body.replace("$1", a).replace("$2", b).replace("$3", c);
                    let plain = ask(format!("{HEAD}{lines}{rest}{tail}"));
                    let call = ask(format!("define(three, `{body}')dnl\n{HEAD}three({a}, {b}, {c}){rest}{tail}"));
                    built += usize::from(plain.is_ok());
                    if plain != call {
                        let [plain, call] = [plain, call].map(|answer| answer.err().unwrap_or_default());
                        wrong.push(format!("{lines:?}{rest:?}, N = {n}: `{plain}` in lines, `{call}` in a call"));
                    }
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} programs differ:\n{}", wrong.len(), wrong[..wrong.len().min(40)].join("\n"));
    assert!(built > 5000, "only {built} programs build");
}

#[test]
fn a_crafted_line_can_ask_for_exabytes_and_costs_nothing() {
    let huge = "0x7fffffffffffffff";
    let many = |line: &str| line.repeat(20_000);
    let programs = [
        format!(".data\n.fill {huge}, 8, 1\n"),
        format!(".data\n.fill {huge}, 8\n"),
        ".data\n.fill 1048577, 1, 1\n".to_string(),
        format!(".data\n.space {huge}, 1\n"),
        format!(".comm a, {huge}\n"),
        format!(".comm a, 1\n.comm b, 1, {huge}\n"),
        format!(".lcomm a, {huge}\n"),
        ".bss\n.skip 1\n.lcomm a, 1048576\n".to_string(),
        many(".data\n.fill 1048576, 1, 1\n"),
        format!(".data\n{}", many(".fill 100, 8, 1\n")),
        format!(".data\n.skip N\n{}N = 1\n", many(".skip N, 1\n.fill N, 8, 1\n")),
        (0..20_000).map(|k| format!(".comm c{k}, 100\n")).collect(),
    ];
    let started = Instant::now();
    let zeros: String = (0..20_000).map(|k| format!("+N{k}-N{k}")).collect();
    let names: String = (0..20_000).map(|k| format!("N{k} = 1\n")).collect();
    let divisors = format!(".word 1/(0{zeros}){}, 1/N\nN = 0\n{names}", ", 1/(1/(1/(M)))".repeat(20_000));
    assert!(refusal(&format!("{HEAD}M = 1\n{divisors}")).starts_with("division by zero"));
    assert!(started.elapsed() < Duration::from_secs(5), "the divisors took {:?}", started.elapsed());
    for program in programs {
        let started = Instant::now();
        let refused = build(&format!("{HEAD}{program}")).err();
        let spent = started.elapsed();
        let head: String = program.chars().take(50).collect();
        // The last but one fits: 20,000 lines of 9 bytes.
        let fits = program.contains(".skip N");
        assert_eq!(refused.is_none(), fits, "{head}: {refused:?}");
        assert!(refused.is_none_or(|e| e.contains("1 MiB window")), "{head}");
        assert!(spent < Duration::from_secs(5), "{head} took {spent:?}");
    }
}

/// What qemu prints with the same input, for a file whose bytes are 0xff and `B`.
#[test]
fn fgetc_reads_stdin_and_a_file_as_glibc_does() {
    let source = r#"
        .section .rodata
fmt:    .string "[%d %lx]"
rd:     .string "%d"
name:   .string "in.txt"
mode:   .string "r"
        .bss
        .balign 4
n:      .skip 4
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        stp     x19, x20, [sp, 16]
        ldr     x19, =stdin
        ldr     x19, [x19]
        mov     x0, x19
        bl      fgetc
        bl      show
        ldr     x0, =rd
        ldr     x1, =n
        bl      scanf
        ldr     x1, =n
        ldr     w0, [x1]
        bl      show
        bl      getchar
        bl      show
        mov     w20, 5
1:      mov     x0, x19
        bl      fgetc
        bl      show
        subs    w20, w20, 1
        b.ne    1b
        ldr     x0, =name
        ldr     x1, =mode
        bl      fopen
        mov     x19, x0
        mov     w20, 3
1:      mov     x0, x19
        bl      fgetc
        bl      show
        subs    w20, w20, 1
        b.ne    1b
        mov     w0, 0
        ldp     x19, x20, [sp, 16]
        ldp     x29, x30, [sp], 32
        ret
show:   stp     x29, x30, [sp, -16]!
        mov     x2, x0
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        ldp     x29, x30, [sp], 16
        ret
"#;
    let (_, mut cpu) = build(source).unwrap();
    cpu.vfs.insert("in.txt".into(), vec![0xff, b'B']);
    cpu.push_stdin(b"A 42\nxy\n");
    cpu.close_stdin();
    let run = cpu.run_until_break(100_000).unwrap();
    assert!(run.halted, "the program did not end: {:?}", run.error);
    assert_eq!(
        String::from_utf8_lossy(&cpu.take_stdout()),
        "[65 41][42 2a][10 a][120 78][121 79][10 a][-1 ffffffff][-1 ffffffff][255 ff][66 42][-1 ffffffff]"
    );
}

#[test]
fn a_call_that_is_given_no_stream_is_named_as_it_was_written() {
    for call in ["fgetc", "getc", "fputc", "putc"] {
        let (_, mut cpu) = build(&format!("{HEAD}        mov     x0, 0\n        mov     x1, 0\n        bl      {call}\n").replace("main:   ret", "main:")).ok().unwrap();
        let run = cpu.run_until_break(100).unwrap();
        assert!(run.error.as_ref().is_some_and(|e| e.contains(&format!("{call} was given 0x0"))), "{call}: {:?}", run.error);
    }
}

#[test]
fn svc_makes_the_call_in_x8_whatever_its_number() {
    let source = r#"
        .data
msg:    .ascii  "hi\n"
        .text
        .balign 4
        .global main
main:   mov     x0, 1
        ldr     x1, =msg
        mov     x2, 3
        mov     x8, 64
        svc     1
        mov     x0, 1
        svc     65535
        mov     x0, 1
        svc     lab
        mov     x0, 7
        mov     x8, 93
        svc     0x80
lab:    ret
"#;
    let (_, mut cpu) = build(source).unwrap();
    cpu.run_until_break(1000).unwrap();
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "hi\nhi\nhi\n");
    assert_eq!(cpu.exit_code(), Some(7));
}
