//! Which operands an instruction takes, held to GNU as. operand-shapes.txt
//! groups a few thousand lines under the answer GNU as gives each one:
//! `[builds]`, or its error. A line GNU as takes must build here, and a line
//! it refuses must be refused here with the same words, followed by one line
//! of advice. The refusals the table cannot hold, which come from the linker
//! or a directive, are the tests below it.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;

fn build(source: &str) -> Result<(), String> {
    assemble_hosted(source, &Cpu::new().host).map(|_| ()).map_err(|e| {
        let text = e.to_string();
        // "assembly error at line 4: ..." is the crate's own opening.
        text.split_once(": ").map_or(text.clone(), |(_, message)| message.to_string())
    })
}

/// One line of the table as a program of its own, where `lab` is a label.
fn program(line: &str) -> String {
    format!("        .text\n        .balign 4\n        .global main\nmain:   {line}\nlab:    ret\n")
}

/// The line as GNU as quotes it: no space after a comma, a character as its
/// number.
fn quoted(line: &str) -> String {
    line.replace(", ", ",").replace("'a'", "97")
}

/// The server's words first, then one line that is the playground's own.
#[track_caller]
fn assert_refused(source: &str, words: &str, advice: &str) {
    let message = build(source).expect_err(&format!("must be refused with `{words}`:\n{source}"));
    let lines: Vec<&str> = message.lines().collect();
    assert_eq!(lines.len(), 2, "the server's words, then one line of advice: {message}");
    assert_eq!(lines[0], words);
    assert!(lines[1].contains(advice), "the advice does not say `{advice}`: {message}");
}

#[test]
fn every_operand_shape_gets_the_answer_gnu_as_gives() {
    let host = Cpu::new().host;
    let mut answer = "";
    let mut counts = (0, 0);
    let mut wrong: Vec<String> = Vec::new();
    for line in include_str!("operand-shapes.txt").lines().filter(|l| !l.starts_with('#')) {
        if let Some(group) = line.strip_prefix('[').and_then(|l| l.strip_suffix(']')) {
            answer = group;
            continue;
        }
        let got = assemble_hosted(&program(line), &host).map(|_| ()).map_err(|e| e.to_string());
        if answer == "builds" {
            counts.0 += 1;
            if let Err(message) = got {
                wrong.push(format!("`{line}` builds on the server, and here: {message}"));
            }
            continue;
        }
        counts.1 += 1;
        let words = answer.replace("...", &quoted(line));
        match got {
            Ok(()) => wrong.push(format!("`{line}` builds here, and the server says: {words}")),
            Err(message) => {
                let mut lines = message.lines();
                let first = lines.next().unwrap_or_default();
                let advice = lines.next().unwrap_or_default();
                if !first.ends_with(&format!(": {words}")) || advice.is_empty() || lines.next().is_some() {
                    wrong.push(format!("`{line}`: the server says: {words}\n    here: {message}"));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} shapes differ:\n{}", wrong.len(), wrong[..wrong.len().min(40)].join("\n"));
    assert!(counts.0 > 1500 && counts.1 > 1500, "the table was not read whole: {counts:?}");
}

/// The advice for each mistake names what to write, with the operands the
/// student wrote where that is possible.
#[test]
fn the_advice_says_what_to_write_instead() {
    for (line, advice) in [
        ("cmp x3, w21", "as in `cmp x3, w21, sxtw`"),
        ("add x24, x21, w20, lsl 3", "as in `add x24, x21, w20, sxtw 3`"),
        ("cmp w1, x22", "write them all as x registers, or all as w registers"),
        ("ldr w19, [w19]", "write `x19`, not `w19`"),
        ("ldrb x1, [x0]", "write `w1`, not `x1`"),
        ("str x1, [xzr]", "`ldr x9, =label`"),
        ("br w2", "write `x2`, not `w2`"),
        ("sxtw x1, xzr", "write `wzr`, not `xzr`"),
        ("sxtw w1, w2", "takes an x register there: write `x1`, not `w1`"),
        ("add w0, sp, w1", "write them all as x registers"),
        ("and sp, sp, -16", "`mov x9, sp` to read sp, `mov sp, x9` to set it"),
        ("mov sp, 5", "write `mov x9, 5`, then `mov sp, x9`"),
        ("add x1, xzr, 5", "`mov x9, 0`"),
        ("neg x1, 5", "takes a register, not a number"),
        ("svc 70000", "write `svc 0`"),
        ("lsl x1, x2, lab", "`lab` is an address"),
        ("mov w2, v1.b[1]", "write `umov w2, v1.b[1]`"),
    ] {
        let message = build(&program(line)).expect_err(line);
        let given = message.lines().nth(1).unwrap_or_default();
        assert!(given.contains(advice), "`{line}`: the advice does not say `{advice}`: {given}");
    }
}

/// The echo quotes the line as the student wrote it, not the number a name
/// stands for.
#[test]
fn a_refusal_quotes_the_names_the_line_was_written_with() {
    let source = "SIZE = 8\ndefine(count, w19)\n        .text\n        .global main\nmain:   add x1, count, SIZE\n        ret\n";
    assert_refused(source, "operand mismatch -- `add x1,w19,SIZE'", "`x1` is a 64-bit register and `w19` a 32-bit one");
}

/// The distance between two labels is a plain number; a label alone is not.
#[test]
fn a_distance_between_labels_is_a_number() {
    let line = |operand: &str| {
        format!("        .text\n        .global main\nmain:   nop\n        nop\nend:    lsl x1, x2, {operand}\n        ret\n")
    };
    build(&line("(end - main)")).unwrap();
    assert_refused(&line("end"), "constant expression required at operand 3 -- `lsl x1,x2,end'", "`end` is an address");
}

/// `mov sp, 4096` and its kind have one encoding, and it writes sp. The words
/// are GNU as 2.42's.
#[test]
fn a_bitmask_number_moves_into_sp_itself() {
    use aarch64_emulator::assembler::assemble;
    for (line, word) in [("mov sp, 4096", 0xB274_03FFu32), ("mov sp, -16", 0xB27C_EFFF)] {
        assert_eq!(assemble(line).unwrap(), [word], "{line}");
    }
}

#[test]
fn a_bare_rodata_line_is_refused_and_the_named_section_builds() {
    let source = |section: &str| format!("        {section}\nfmt:    .string \"hi\"\n        .text\n        .global main\nmain:   ret\n");
    assert_refused(&source(".rodata"), "unknown pseudo-op: `.rodata'", "`.section .rodata`");
    build(&source(".section .rodata")).unwrap();
}

#[test]
fn balign_takes_powers_of_two_only() {
    let source = |bytes: &str| format!("        .data\n        .balign {bytes}\nv:      .byte 1\n        .text\n        .global main\nmain:   ret\n");
    for bytes in ["3", "6", "12", "100"] {
        assert_refused(&source(bytes), "alignment not a power of 2", "2, 4, 8 or 16");
    }
    for bytes in ["1", "2", "8", "4096"] {
        build(&source(bytes)).unwrap();
    }
}

/// ld's answer to `access` when `v` sits `before` bytes past a `.balign 16`,
/// or past the section's start when nothing aligns it.
fn low12(section: &str, align: &str, before: u32, access: &str) -> String {
    format!(
        "        {section}\n{align}        .skip {before}\nv:      .skip 16\n        .text\n        .balign 4\n        \
         .global main\nmain:   adrp x9, v\n        {access}\n        ret\n"
    )
}

/// The rows are what gcc 13.3 with ld 2.42 says to each program.
#[test]
fn a_low12_access_off_its_size_is_refused_as_ld_refuses_it() {
    let aligned = "        .balign 16\n";
    for (before, access, bits) in [
        (1, "ldr x1, [x9, :lo12:v]", 64),
        (4, "ldr x1, [x9, :lo12:v]", 64),
        (4, "str x1, [x9, :lo12:v]", 64),
        (4, "ldr d1, [x9, :lo12:v]", 64),
        (2, "ldr w1, [x9, #:lo12:v]", 32),
        (2, "ldrsw x1, [x9, :lo12:v]", 32),
        (1, "ldrh w1, [x9, :lo12:v]", 16),
        (8, "ldr q1, [x9, :lo12:v]", 128),
        (0, "ldr x1, [x9, :lo12:v+4]", 64),
    ] {
        for (section, name) in [(".data", ".data"), (".section .rodata", ".rodata"), (".bss", ".bss")] {
            let words = format!("relocation truncated to fit: R_AARCH64_LDST{bits}_ABS_LO12_NC against `{name}'");
            assert_refused(&low12(section, aligned, before, access), &words, &format!("`.balign {}`", bits / 8));
        }
    }
    for (before, access) in [(8, "ldr x1, [x9, :lo12:v]"), (4, "ldr w1, [x9, :lo12:v]"), (1, "ldrb w1, [x9, :lo12:v]"), (1, "add x1, x9, :lo12:v")] {
        build(&low12(".data", aligned, before, access)).unwrap();
    }
}

#[test]
fn a_global_label_is_named_in_the_linkers_words() {
    let source = low12(".data", "        .balign 8\n        .global v\n", 1, "ldr x1, [x9, :lo12:v]");
    let words = "relocation truncated to fit: R_AARCH64_LDST64_ABS_LO12_NC against symbol `v' defined in .data section";
    assert_refused(&source, words, "`ldr x9, =v`");
}

/// With nothing to align it, .data starts on 8 bytes on the server, .rodata on
/// 4 or 8 by the length of the code, and .bss anywhere: only a remainder no
/// start could make up for is refused.
#[test]
fn a_low12_access_that_may_link_on_the_server_builds() {
    let load = "ldr x1, [x9, :lo12:v]";
    build(&low12(".section .rodata", "", 4, load)).unwrap();
    build(&low12(".bss", "", 1, load)).unwrap();
    for (section, before) in [(".data", 4), (".section .rodata", 1)] {
        assert!(build(&low12(section, "", before, load)).is_err(), "{section} {before}");
    }
}
