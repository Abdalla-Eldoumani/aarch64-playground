//! Which operands an instruction takes, held to GNU as. operand-shapes.txt
//! groups a few thousand lines under the answer GNU as gives each one:
//! `[builds]`, or its error. A line GNU as takes must build here, and a line
//! it refuses must be refused here with the same words, followed by one line
//! of advice, and the code that line says to write must build. The refusals
//! the table cannot hold, which come from a directive or turn on a name, and
//! the lines that must not be refused, are the tests below it.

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
        ("add x1, x2, w3, lsl5", "then `lsl x9, x9, 5`, then `add x1, x2, x9`"),
        ("cmp x2, w3, LSL2", "write `cmp x2, w3, sxtw 2`"),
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
    let source = |line: &str| format!("SIZE = 8\n        .text\n        .global main\nmain:\n1:      {line}\n1:      ret\n");
    for line in ["fmov d0, SIZE", "fmov s0, -SIZE", "fmov v0.2d, SIZE"] {
        let words = format!("invalid floating-point constant at operand 2 -- `{}'", quoted(line));
        assert_refused(&source(line), &words, "a number written out");
    }
    for (words, lines) in [
        ("invalid floating-point constant", ["fmov d0, - SIZE", "fmov d0, 0-0", "fmov d0, ."]),
        ("unexpected characters following instruction", ["fcmp d0, SIZE", "fcmp d0, 0-0", "fcmp d0, .+4"]),
        ("immediate zero expected", ["fcmp d0, -SIZE", "fcmp d0, - 0", "fcmp d0, 'a'"]),
    ] {
        for line in lines {
            let echo = quoted(line).replace("- ", "-");
            let advice = if line.starts_with("fcmp") { "with zero, written `0.0`" } else { "" };
            assert_refused(&source(line), &format!("{words} at operand 2 -- `{echo}'"), advice);
        }
    }
    // GNU as reads the 1 of a numeric label, and stops at its letter.
    for (line, words) in [
        ("fcmp d0, 1b", "immediate zero expected"),
        ("fcmp d0, 1f", "immediate zero expected"),
        ("fmov d0, 1b", "unexpected characters following instruction"),
    ] {
        assert_refused(&source(line), &format!("{words} at operand 2 -- `{}'", quoted(line)), "");
    }
    for line in [
        "fmov d0, 8", "fmov d0, -1.5", "fmov s0, +1", "fmov d0, 1e1", "fmov v0.2d, 1.0", "fmov d0, - 1", "fcmp d0, 0",
        "fcmp d0, #0.0", "fcmp d0, + 0",
    ] {
        build(&source(line)).unwrap();
    }
    // GNU as takes the space before 2.0 and the playground does not: no words of the server's, then.
    let message = build(&source("fmov d0, - 2.0")).unwrap_err();
    assert!(!message.contains(" -- `"), "{message}");
}

/// GNU as says `operand mismatch` only of a line with no other mistake. Of
/// each of these it names the other one, so the refusal is the playground's
/// own line, with no words that are not the server's.
#[test]
fn a_line_with_a_second_mistake_quotes_no_words() {
    for line in [
        "csel w2, w4, x1, w2", "extr x1, w2, x3, 70000", "add x1, w4, x1, v1.4s", "add x1, w2, lsl 2", "and x1, w4, x1, x2",
        "adr w2, [x1]", "adr w2, =lab", "bfi w4, x3, d1, w4", "ubfx w4, x1, w4, lab", "stp w4, x3, [x1, x2]", "lsl w4, x3, lsl 2", "tst x1, =lab",
    ] {
        let message = build(&program(line)).expect_err(line);
        assert!(!message.contains(" -- `") && !message.starts_with("invalid immediate\n"), "`{line}`: {message}");
    }
}

/// `ret` reads one operand, and nothing after it hides that one's width.
#[test]
fn a_ret_from_a_w_register_is_refused_whatever_follows() {
    for line in ["ret w2, lsl 2", "ret w2, [x1]", "ret w2, sxtw 3", "ret w2, =lab"] {
        build(&program(line)).expect_err(line);
    }
}

/// After the registers `lsl2` is the shift `lsl 2`. In a register's, a
/// number's or a label's place it is a name, as `lsl` is. The verdicts and
/// words are GNU as 2.42's.
#[test]
fn a_name_spelled_like_a_shift_is_still_a_name() {
    let source = |line: &str| {
        format!(
            "lsl2 = 5\nror3    .req x3\n        .text\n        .balign 4\n        .global main\nmain:   {line}\n\
             lsr1:   nop\nasr_t:  nop\nlsl:    ret\n"
        )
    };
    for line in ["add x1, x2, lsl2", "cmp w1, lsl2", "lsr w1, w2, lsl2", "add x1, x2, ror3", "adr x2, lsr1", "adr x2, asr_t", "adr x2, lsl"] {
        build(&source(line)).unwrap_or_else(|e| panic!("`{line}`: {e}"));
    }
    for line in ["add x1, w2, lsl2", "lsr w1, x2, lsl2", "add w1, x2, ror3", "adr w2, lsr1", "adr w2, asr_t", "adr w2, lsl"] {
        assert_refused(&source(line), &format!("operand mismatch -- `{}'", quoted(line)), "");
    }
    let words = |line: &str| format!("'LSL' operator not allowed at operand 3 -- `{}'", quoted(line));
    for line in ["add x1, x2, w3, lsl2", "add x1, x2, w3, lsl lsl2"] {
        assert_refused(&source(line), &words(line), "widen");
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

/// The exit code of a program whose files are joined as the web joins them,
/// one line between two.
fn exit_code(files: &[&str]) -> Option<i64> {
    let mut cpu = Cpu::new();
    let source = files.join("\n// ---- helper.s ----\n");
    let image = assemble_hosted(&source, &cpu.host).unwrap_or_else(|e| panic!("{e}\n{source}"));
    cpu.load_linked_image(&image).unwrap();
    cpu.run_until_break(10_000).unwrap();
    cpu.exit_code()
}

/// ld refuses a load or store at an address off its size, but where a label
/// lands there turns on the file it is in, and here the files are joined. So
/// the playground lets every one through, and the README lists it. gcc 13.3
/// with ld 2.42 builds each pair here, and each ends with 42 under qemu.
#[test]
fn a_low12_access_is_never_refused_for_its_alignment() {
    let main = |data: &str| {
        format!(
            "{data}        .text\n        .balign 4\n        .global main\nmain:   stp x29, x30, [sp, -16]!\n        \
             bl get\n        ldp x29, x30, [sp], 16\n        ret\n"
        )
    };
    let load = |r: &str| {
        format!("        .text\n        .balign 4\n        .global get\nget:    adrp x9, total\n        ldr {r}, [x9, :lo12:total]\n        ret\n")
    };
    let store = load("x0").replace("        ldr", "        mov x0, 42\n        str x0, [x9, :lo12:total]\n        ldr");
    let one_byte = main("        .data\n        .balign 8\nflag:   .byte 1\n");
    for (first, helper) in [
        // An alignment below the data, whose block opens the file's part of the section.
        (one_byte.clone(), format!("        .data\ntotal:  .dword 42\n        .balign 8\nlist:   .skip 24\n{}", load("x0"))),
        (
            main("        .section .rodata\n        .balign 8\nfmt:    .string \"ab\"\n"),
            format!("        .section .rodata\ntotal:  .dword 42\n        .balign 8\nlist:   .skip 24\n{}", load("x0")),
        ),
        (main("        .bss\n        .balign 8\nflag:   .skip 1\n"), format!("        .bss\ntotal:  .skip 8\n        .balign 8\nlist:   .skip 24\n{store}")),
        // GNU as starts a file in .text, whatever section the last one ended in.
        (format!("{}        .data\n        .balign 8\nflag:   .byte 1", main("")), format!("total:  .dword 42\n{}", load("x0"))),
        // m4 drops the line break after `dnl`, and with it the line between the files.
        (format!("dnl the program\n{}        .data\n        .balign 8\nflag:   .byte 1 dnl one byte", main("")), format!("total:  .dword 42\n{}", load("x0"))),
        // A record measured with `. - rec`, and room for copies of it by that size: its padding turns on where it starts.
        (one_byte.clone(), format!("{MEASURED}        .balign 8\ncopy:   .skip rec_size\ntotal:  .dword 42\n{}", load("x0"))),
        (one_byte.clone(), format!("{MEASURED}        .balign 8\nroom:   .skip 2 * rec_size\ntotal:  .dword 42\n{}", load("x0"))),
        (one_byte.clone(), format!("{MEASURED}        .balign 4\ncopy:   .skip rec_size\ntotal:  .word 42\n{}", load("w0"))),
        (one_byte, format!("{MEASURED}        .bss\n        .balign 8\ncopy:   .skip rec_size\ntotal:  .skip 8\n{store}")),
    ] {
        assert_eq!(exit_code(&[&first, &helper]), Some(42), "{first}\n{helper}");
    }
    // In one file, ld refuses this one: relocation truncated to fit.
    let off = main("        .data\n        .balign 8\n        .byte 1\ntotal:  .dword 42\n") + &load("x0");
    assert_eq!(exit_code(&[&off]), Some(42));
}

/// Eight bytes from an even start, and less or more from an odd one.
const MEASURED: &str = "        .data\nrec:    .byte 1\n        .balign 4\n        .word 5\nrec_size = . - rec\n";

/// A label is a number that turns on where its file's part of the section
/// starts, so these are never refused for it. GNU as 2.42 builds the lines at
/// an offset it can use, and `.` beside fcmp at any.
#[test]
fn an_address_is_no_reason_to_refuse_svc_fcmp_or_mov_sp() {
    use aarch64_emulator::assembler::assemble;
    let source = |line: &str| format!("        .data\nq:      .dword 1\nlab:    .word 2, 3, 4\nodd:    .word 5\neq = lab\n        .text\n        .global main\nmain:   {line}\n        ret\n");
    for line in ["mov sp, lab", "mov sp, odd", "mov sp, q", "mov sp, .", "svc lab", "svc eq", "fcmp d1, .", "fcmp d1, #."] {
        build(&source(line)).unwrap_or_else(|e| panic!("`{line}`: {e}"));
    }
    assert_eq!(exit_code(&[&source("mov x8, 93\n        mov x0, 5\n        svc eq")]), Some(5), "Linux ignores svc's number");
    let image = assemble_hosted(&source("nop\n        fcmp d1, .\n        mov sp, odd"), &Cpu::new().host).unwrap();
    let words = [assemble("fcmp d1, 0.0").unwrap()[0], assemble("mov xzr, 0").unwrap()[0]];
    for (word, at) in words.into_iter().zip([4, 8]) {
        assert!(image.writes.contains(&(image.text_base + at, word.to_le_bytes().to_vec())), "the word at {at}");
    }
    // A number, by a name or not, is still held to what the instruction takes.
    for line in ["mov sp, 5", "svc 70000", "fcmp d1, 4"] {
        build(&source(line)).unwrap_err();
    }
}

/// In a number's place GNU as puts a label's distance from the start of its
/// section, so a logical instruction takes the label when that distance is a
/// mask. A global label has none until ld runs, and ld cannot fill it in.
#[test]
fn a_label_is_a_mask_when_its_offset_is_one() {
    let source = |before: u32, global: &str, line: &str| {
        format!("        .data\n{global}        .skip {before}\nm:      .dword 1\n        .text\n        .global main\nmain:   {line}\n        ret\n")
    };
    for line in ["and x1, x3, m", "ands w1, w3, m", "orr sp, x3, m", "eor x1, x3, m", "tst x3, m", "and w1, w3, m-16"] {
        build(&source(8, "", line)).unwrap();
        for (before, global) in [(0, ""), (20, ""), (8, "        .global m\n")] {
            if !(line.ends_with("16") && global.is_empty()) {
                assert_refused(&source(before, global, line), "invalid immediate", "is an address");
            }
        }
    }
}
