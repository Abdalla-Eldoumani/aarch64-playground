//! Which lines the page has something to say of: those with a text after a `;`.
//! What the text is, a statement or a comment, is for tests/statements.rs.
//! semicolons.txt has what GNU m4 1.4.19 and as 2.42 make of each program: `code`
//! when as finds something after a `;` of what m4 writes, `-` when it does not.
//! A script wrote it from their answers, and no line of it is edited by hand.

use std::time::{Duration, Instant};

use aarch64_emulator::assembler::{assemble, build_bare};
use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::detect_hosted_mode;
use aarch64_emulator::frontend::m4::expand;
use aarch64_emulator::frontend::pipeline::build_hosted;

/// The editor lines, from 1, that have a text after a `;` for as, as an assemble
/// tells them.
fn semicolons(source: &str) -> Vec<u32> {
    let told = if detect_hosted_mode(source) {
        build_hosted(source, &Cpu::new().host).map(|built| built.semicolons)
    } else {
        build_bare(source).map(|built| built.semicolons)
    };
    // m4's own refusal leaves nothing to tell.
    let mut lines: Vec<u32> = told.unwrap_or_default().iter().map(|one| one.line as u32).collect();
    lines.dedup();
    lines
}

/// The defines above every program of the table.
const HEAD: &str = "define(none,)\ndefine(one, zzq)\ndefine(sum_r, w19)\ndefine(two, `nop ; zzq')\ndefine(semi, `;')\n\
                    define(arg, `$1')\ndefine(tail, `; $1')\ndefine(note, `// $1')\ndefine(lines, `nop\nnop ; zzq\nnop')\n";

#[test]
fn a_text_is_warned_of_exactly_when_gnu_as_reads_something_after_a_semicolon() {
    let shown = [('\u{2424}', "\n"), ('\u{2409}', "\t"), ('\u{240d}', "\r"), ('\u{240c}', "\x0c"), ('\u{240b}', "\x0b"), ('\u{237d}', "\u{a0}")];
    let mut wrong = Vec::new();
    let table = include_str!("semicolons.txt").replace("\r\n", "\n");
    for row in table.lines() {
        let (verdict, program) = row.split_at(5);
        let source = shown.iter().fold(program.to_string(), |text, (sign, c)| text.replace(*sign, c));
        if semicolons(&format!("{HEAD}{source}\n")).is_empty() == (verdict == "code ") {
            wrong.push(row);
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
    assert!(table.lines().count() > 180);
}

#[test]
fn a_text_is_told_by_the_editor_line_that_brings_it() {
    for (source, lines) in [
        ("nop ; one\nnop ; one ; two // note\r\nnop\nnop ; b", vec![1, 2, 4]),
        // `#` hides a name from m4, and a statement goes on past a comment of two lines.
        ("nop /* a\n; b */ ; c\n", vec![2]),
        // A define of two lines is one line of what m4 writes, and a `dnl` line none.
        ("define(i_r,\nw19)\ndnl gone\nnop ; i_r\n", vec![4]),
        // Each line that uses a macro with a text in its body, and once if it has several.
        ("define(two, `nop ; a')\ntwo\nnop\ntwo\n", vec![2, 4]),
        ("define(three, `nop ; a\nnop ; b')\nthree\n", vec![3]),
        // Each file ends at its own `.end`.
        ("nop\n.end\n; a\n# 1 \"b.s\"\nnop ; b\n", vec![5]),
        // The playground's m4 has no `eval`, so the program is read as it is written.
        ("nop ; a // eval(1)\nnop ; // eval(1)\n", vec![1]),
    ] {
        assert_eq!(semicolons(source), lines, "{source:?}");
    }
}

#[test]
fn a_text_after_a_semicolon_runs_or_stays_a_comment() {
    assert_eq!(assemble("mov w0, 1 ; mov w0, 7\n"), assemble("mov w0, 1\nmov w0, 7\n"));
    assert_eq!(assemble("mov w0, 1 ; the count\n"), assemble("mov w0, 1\n"));
}

#[test]
fn the_terminals_m4_leaves_the_text_for_gcc_to_warn_of() {
    for (source, text) in [
        ("define(i_r, w19)\n mov i_r, 1 ; the i_r // a note\n nop ; // a note\n", "\n mov w19, 1 ; the w19 \n nop ; "),
        ("define(two, `nop ; b')\ntwo\nnop\n", "\nnop ; b\nnop"),
        ("define(lines, `nop\nnop ; b\nnop')\nlines\nnop ; c\n", "\nnop\nnop ; b\nnop\nnop ; c"),
        (".string \"a;b\" // c\n", ".string \"a;b\" "),
        ("nop ; a ; b // c\n", "nop ; a ; b "),
    ] {
        assert_eq!(expand(source).as_ref().map(|expanded| &expanded.text[..]), Ok(text), "{source:?}");
        assert_eq!(semicolons(text).is_empty(), semicolons(source).is_empty(), "{source:?}");
    }
}

/// `define(fp, x29)` in two files makes x29 stand for itself, which m4 never
/// finishes. The program is read as it is written, and at once.
#[test]
fn a_name_that_two_files_define_takes_no_time() {
    let source = "define(fp, x29)\n# 1 \"b.s\"\ndefine(fp, x29)\nadd fp, fp, 0 ; a\nnop // b ; c\n";
    let started = Instant::now();
    for _ in 0..2000 {
        assert_eq!(semicolons(source), [4]);
    }
    assert!(started.elapsed() < Duration::from_secs(10), "{:?}", started.elapsed());
}

/// A program of half a megabyte, half of what the page takes, is read in time that
/// follows its length, whatever it is made of.
#[test]
fn a_large_program_is_read_in_time_in_line_with_its_length() {
    let define = "define(two, `nop ; a')\n".to_string();
    for (what, start, unit) in [
        ("a text on each line", String::new(), "nop ; a\n"),
        ("one line", String::new(), "; a "),
        ("a `;` with blanks", String::new(), ";    "),
        ("a macro on each line", define.clone(), "two\n"),
        ("a macro at the end of a long line", format!("{define}define(x, `\nnop ; b')\n"), "zz x "),
        ("a define on each line", String::new(), "define(a, `; b')\n"),
        ("an open comment", String::new(), "; /* "),
        ("labels", String::new(), "a: "),
    ] {
        let source = start + &unit.repeat(1024 * 1024 / unit.len() / 2);
        let started = Instant::now();
        semicolons(&source);
        assert!(started.elapsed() < Duration::from_secs(10), "{what}: {:?}", started.elapsed());
    }
}
