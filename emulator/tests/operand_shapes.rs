//! Which operands an instruction takes, held to GNU as. operand-shapes.txt
//! groups a few thousand lines under the answer GNU as gives each one:
//! `[builds]`, or its error. A line GNU as takes must build here, and a line
//! it refuses must be refused here with the same words, followed by one line
//! of advice, and the code that line says to write must build. The refusals
//! the table cannot hold, which come from the linker or a directive or turn on
//! a name, are the tests below it.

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

/// The instructions a line of advice says to write, in the order it has them.
/// An address (`[x9]`), a name (`name = 8`) and a label that stands for the
/// student's own are left out.
fn suggested(advice: &str) -> String {
    let quoted = advice.split('`').skip(1).step_by(2);
    let code = quoted.filter(|c| c.contains(' ') && !c.starts_with('[') && !c.contains(" = ") && !c.ends_with("=label"));
    code.collect::<Vec<_>>().join("\n        ")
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
                let instead = suggested(advice);
                if let (false, Err(e)) = (instead.is_empty(), assemble_hosted(&program(&instead), &host)) {
                    wrong.push(format!("`{line}`: what the advice says to write does not build: {advice}\n    {e}"));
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
        ("cmp x3, w21", "write `cmp x3, w21, sxtw`"),
        ("add x24, x21, w20, lsl 3", "write `add x24, x21, w20, sxtw 3`"),
        ("add x1, x2, w3, lsl 5", "then `lsl x9, x9, 5`, then `add x1, x2, x9`"),
        ("add x1, x9, w3, lsr 2", "write `sxtw x10, w3`"),
        ("cmp w1, x22", "`sxtw x9, w9` first widens a signed value), or all as w registers"),
        ("ldr w19, [w19]", "write `[x19]`, not `[w19]`"),
        ("ldrb x1, [x0]", "takes a w one there: write `ldrb w1, [x0]`"),
        ("ldrb d1, [x1]", "`ldrb` takes a w register there, such as w9"),
        ("str x1, [xzr]", "`ldr x9, =label`"),
        ("br w2", "write `br x2`"),
        ("sxtw x1, xzr", "write `sxtw x1, wzr`"),
        ("sxtw w1, w1", "write `sxtw x1, w1`"),
        ("smull w1, x2, x3", "write `smull x1, w2, w3`"),
        ("add w0, sp, w1", "write them all as x registers"),
        ("and sp, sp, -16", "`mov x9, sp` to read sp, `mov sp, x9` to set it"),
        ("mov sp, 5", "write `mov x9, 5`, then `mov sp, x9`"),
        ("add x1, xzr, 5", "`mov x9, 0`"),
        ("neg x1, 5", "write `mov x9, 5`, then `neg x1, x9`"),
        ("mvn w1, 123456789", "write `ldr w9, =123456789`, then `mvn w1, w9`"),
        ("orn x1, x9, lab", "write `ldr x10, =lab`, then `orn x1, x9, x10`"),
        ("mov sp, main", "`ldr x9, =main`, then write `mov sp, x9`"),
        ("fcmp d1, 1-1", "with zero, written `0.0`"),
        ("svc 70000", "write `svc 0`"),
        ("lsl x1, x2, lab", "`lab` is an address"),
        ("mov w2, v1.b[1]", "write `umov w2, v1.b[1]`"),
        ("mov x2, v1.b[1]", "write `umov w2, v1.b[1]`"),
        ("ldp x1, x2, [x3, :lo12:lab]", "with `adrp x9, lab` and then `add x9, x9, :lo12:lab`"),
    ] {
        let message = build(&program(line)).expect_err(line);
        let given = message.lines().nth(1).unwrap_or_default();
        assert!(given.contains(advice), "`{line}`: the advice does not say `{advice}`: {given}");
    }
}

/// The echo is the line as it was written, spaced as GNU as spaces it, and
/// the advice uses the same words: an equate, a `.req` name and a numeric
/// label, but the register an m4 name became, since GNU as never sees that.
#[test]
fn a_refusal_quotes_the_line_as_it_was_written() {
    let source = |line: &str| {
        format!(
            "SIZE = 8\ndefine(count, w19)\nindex   .req w20\n        .text\n        .global main\nmain:   {line}\n1:      ret\n"
        )
    };
    for (line, words, advice) in [
        ("add x1, count, SIZE * 2", "operand mismatch -- `add x1,w19,SIZE*2'", "`w19` a 32-bit one"),
        ("add x1, index, x2", "operand mismatch -- `add x1,index,x2'", "`index` a 32-bit one"),
        ("ldrb x1, [ index , 8 ]", "expected a 64-bit base register at operand 2 -- `ldrb x1,[index,8]'", "write `[ x20 , 8 ]`"),
        ("str x1, [w9, 'a' + 1]", "expected a 64-bit base register at operand 2 -- `str x1,[w9,97+1]'", "write `[x9, 'a' + 1]`"),
        ("svc SIZE * 10000", "immediate value out of range 0 to 65535 at operand 1 -- `svc SIZE*10000'", "write `svc 0`"),
        ("lsl x1, x2, 1f", "constant expression required at operand 3 -- `lsl x1,x2,1f'", "`1f` is an address"),
        ("cmp x1, w20, lsl #SIZE", "'LSL' operator not allowed at operand 2 -- `cmp x1,index,lsl#SIZE'", ""),
    ] {
        let line = line.replace("w20", "index");
        assert_refused(&source(&line), words, advice);
        let message = build(&source(&line)).unwrap_err();
        build(&source(&suggested(message.lines().nth(1).unwrap()).replace("\n", "\n        "))).unwrap();
    }
}

/// A `.req` name can stand for more than one word, and then the line that
/// was written has fewer of them than the one that is checked.
#[test]
fn a_req_name_of_several_words_is_refused_calmly() {
    let source = "pair    .req x1,x2\n        .text\n        .global main\nmain:   add pair, w3\n        ret\n";
    assert_refused(source, "missing extend operator at operand 3 -- `add pair,w3'", "write `add x1, x2, w3, sxtw`");
}

/// fmov and fcmp read a number as it stands. The words are GNU as 2.42's.
#[test]
fn a_name_is_no_floating_point_number() {
    let source = |line: &str| format!("SIZE = 8\n        .text\n        .global main\nmain:   {line}\n        ret\n");
    for line in ["fmov d0, SIZE", "fmov s0, -SIZE", "fmov v0.2d, SIZE"] {
        let words = format!("invalid floating-point constant at operand 2 -- `{}'", quoted(line));
        assert_refused(&source(line), &words, "a number written out");
    }
    let words = "unexpected characters following instruction at operand 2 -- `fcmp d0,SIZE'";
    assert_refused(&source("fcmp d0, SIZE"), words, "with zero, written `0.0`");
    for line in ["fmov d0, 8", "fmov d0, -1.5", "fmov s0, +1", "fmov d0, 1e1", "fmov v0.2d, 1.0", "fcmp d0, 0", "fcmp d0, #0.0"] {
        build(&source(line)).unwrap();
    }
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
        (4, "ldrh w1, [x9, :lo12:v+1]", 16),
        (0, "ldr x1, [x9, :lo12:v+4]", 64),
    ] {
        for (section, name) in [(".data", ".data"), (".section .rodata", ".rodata"), (".bss", ".bss")] {
            let words = format!("relocation truncated to fit: R_AARCH64_LDST{bits}_ABS_LO12_NC against `{name}'");
            // No `.balign` moves an odd addend.
            let advice = if access.contains('+') { "`ldr x9, =v+".into() } else { format!("put `.balign {}` above `v`", bits / 8) };
            assert_refused(&low12(section, aligned, before, access), &words, &advice);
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

/// Each file's part of a section is aligned on its own, so only a `.balign`
/// that is surely in the label's own file says where the label lands. gcc
/// builds each of these, or may, by what comes before it.
#[test]
fn a_low12_access_that_may_link_on_the_server_builds() {
    let load = "ldr x1, [x9, :lo12:v]";
    for section in [".data", ".section .rodata", ".bss"] {
        for before in [1, 4] {
            build(&low12(section, "", before, load)).unwrap();
            build(&low12(section, "        .balign 8\n        .skip 1\n\n", before, load)).unwrap();
        }
    }
    let after_code = "        .text\n        .balign 8\n        .global main\nmain:   adrp x9, k\n        ldr x1, [x9, :lo12:k]\n        ret\nk:      .dword 5\n";
    build(after_code).unwrap();
}

/// The files of a program as the web joins them: one line between two.
fn joined(files: [&str; 2]) -> String {
    files.join("\n// ---- helper.s ----\n")
}

/// gcc 13.3 with ld 2.42 builds each pair, and the first one prints 42.
#[test]
fn a_low12_access_in_a_program_of_two_files_is_judged_by_its_own_file() {
    let main = |data: &str| format!("{data}        .text\n        .balign 4\n        .global main\nmain:   ret\n");
    let load = "        .balign 4\n        .global get\nget:    adrp x9, total\n        ldr x0, [x9, :lo12:total]\n        ret\n";
    for (section, value) in [(".data", ".dword 42"), (".section .rodata", ".dword 42"), (".bss", ".skip 8")] {
        let helper = format!("        {section}\ntotal:  {value}\n        .balign 8\nlist:   .skip 24\n        .text\n{load}");
        build(&joined([&main(&format!("        {section}\n        .balign 8\nflag:   .skip 1\n")), &helper])).unwrap();
    }
    // GNU as starts a file in .text, whatever section the last one ended in.
    let no_section = format!("total:  .dword 42\n        .text\n{load}");
    build(&joined([&format!("{}        .data\n        .balign 8\nflag:   .byte 1", main("")), &no_section])).unwrap();
    // m4 drops the line break after `dnl`, and with it the line between the files.
    let dnl = format!("dnl the program\n{}        .data\n        .balign 8\nflag:   .byte 1 dnl one byte", main(""));
    build(&joined([&dnl, &no_section])).unwrap();
    // Its own `.balign 8` leaves no doubt.
    let sure = format!("        .data\n        .balign 8\n        .byte 1\ntotal:  .dword 42\n        .text\n{load}");
    assert_refused(
        &joined([&main(""), &sure]),
        "relocation truncated to fit: R_AARCH64_LDST64_ABS_LO12_NC against `.data'",
        "put `.balign 8` above `total`",
    );
}

/// Past byte 255 of its page an address off its size has no encoding here,
/// whatever the server does with it, so the message is the advice alone.
#[test]
fn a_low12_access_no_offset_reaches_is_refused_with_the_way_out() {
    let source = |align: &str| {
        joined([
            "        .data\nbig:    .skip 301\n        .text\n        .global main\nmain:   ret\n",
            &format!(
                "        .data\n{align}total:  .dword 42\n        .balign 8\nlist:   .dword 1\n        .text\n        \
                 .global get\nget:    adrp x9, total\n        ldr x0, [x9, :lo12:total]\n        ret\n"
            ),
        ])
    };
    assert_eq!(
        build(&source("")).unwrap_err(),
        "`total` is not at a multiple of 8, the bytes this moves: put `.balign 8` above `total`, or load the \
         address with `ldr x9, =total` and use `[x9]`"
    );
    build(&source("        .balign 8\n")).unwrap();
}

/// In a number's place GNU as puts a label's distance from the start of its
/// section, so a logical instruction takes the label when that distance is a
/// mask. A global label has none until ld runs, and ld cannot fill it in.
#[test]
fn a_label_is_a_mask_when_its_offset_is_one() {
    let source = |before: u32, global: &str, line: &str| {
        format!("        .data\n{global}        .skip {before}\nm:      .dword 1\n        .text\n        .global main\nmain:   {line}\n        ret\n")
    };
    for line in ["and x1, x3, m", "ands w1, w3, m", "orr sp, x3, m", "eor x1, x3, m", "tst x3, m", "mov sp, m", "and w1, w3, m-16"] {
        build(&source(8, "", line)).unwrap();
        let words = if line.starts_with("mov") { "immediate cannot be moved by a single instruction" } else { "invalid immediate" };
        for (before, global) in [(0, ""), (20, ""), (8, "        .global m\n")] {
            if !(line.ends_with("16") && global.is_empty()) {
                assert_refused(&source(before, global, line), words, "is an address");
            }
        }
    }
}
