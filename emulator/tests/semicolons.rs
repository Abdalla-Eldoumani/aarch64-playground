//! What a `;` is (`frontend::statements`), against GNU m4, as, ld and
//! qemu-aarch64. semicolons.txt holds a few hundred short programs, each with
//! what those make of it: `exit 7, comment 10.1` says that the text after the
//! first `;` of line 10 is refused there, and that the program exits with 7
//! once that text is a comment. The lines `m`, `d` and `|` stand in `FRAME`
//! above everything, under `.data` and in `main`. semicolon-texts.txt holds
//! single texts: formulas, and what the site's comments say. The tests below
//! the two are for what they cannot hold.

use aarch64_emulator::assembler::build_bare;
use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::lint::lint;
use aarch64_emulator::frontend::pipeline::{build_hosted, Built};
use aarch64_emulator::frontend::statements::Semicolon;
use aarch64_emulator::statement_columns;
use std::time::{Duration, Instant};

const FRAME: &str = "MACROS        .data
val:    .word 9
DATA        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w0, 1
        adr     x9, main
CODE        ldp     x29, x30, [sp], 16
        ret
helper: mov     w0, 7
        ret
";

/// A program of the frame's with these lines in `main`.
fn in_main(code: &str) -> String {
    FRAME.replace("MACROS", "").replace("DATA", "").replace("CODE", code)
}

fn build(source: &str) -> Built {
    build_hosted(source, &Cpu::new().host, false).unwrap_or_else(|e| panic!("{e}\n{source}"))
}

/// Run a built program to its end.
fn exit_of(built: &Built) -> Option<i64> {
    let mut cpu = Cpu::new();
    cpu.load_linked_image(built.image.as_ref().unwrap()).expect("load");
    cpu.run_until_break(100_000).expect("run");
    cpu.exit_code()
}

/// The lines a comment opens on after a `;`, each with the `;` it is.
fn comments(source: &str, built: &Built) -> String {
    let nth = |one: &Semicolon| {
        let line = source.lines().nth(one.line - 1).unwrap();
        // A `;` that a macro wrote has no column.
        line.encode_utf16().take(one.column).filter(|unit| *unit == u16::from(b';')).count().max(1)
    };
    built.semicolons.iter().filter(|one| !one.runs).map(|one| format!(" {}.{}", one.line, nth(one))).collect()
}

/// What the program does, in the table's words.
fn answer(source: &str) -> String {
    let built = build(source);
    match &built.image {
        Err(e) => format!("refused {}", e.line().unwrap_or(0)),
        Ok(_) => {
            let comments = comments(source, &built);
            let exit = exit_of(&built).map_or("none".to_string(), |code| code.to_string());
            if comments.is_empty() { format!("exit {exit}") } else { format!("exit {exit}, comment{comments}") }
        }
    }
}

#[test]
fn every_program_of_the_table_does_what_the_course_tools_make_of_it() {
    let mut wrong = Vec::new();
    let mut read = 0;
    for row in include_str!("semicolons.txt").replace("\r\n", "\n").split("\n\n") {
        let under = |mark: &str| row.lines().filter_map(|line| line.strip_prefix(mark)).map(|line| format!("{line}\n")).collect::<String>();
        let source = FRAME
            .replace("MACROS", &under("m "))
            .replace("DATA", &under("d "))
            .replace("CODE", &under("| ").lines().map(|line| format!("        {line}\n")).collect::<String>());
        let there = under("> ");
        // Both refuse the line, and error_parity.rs holds the words.
        let there = if there.starts_with("refused") { there.split(':').next().unwrap() } else { there.trim_end() };
        let here = answer(&source);
        read += 1;
        if here != there {
            wrong.push(format!("{row}\nhere: {here}\n"));
        }
    }
    assert!(wrong.is_empty(), "{} of {read} programs:\n{}", wrong.len(), wrong.join("\n"));
    assert!(read > 200, "{read} programs read");
}

/// A `+` before a text that GNU as and ld take after a `;`, and a `-` before
/// one that they refuse. In a formula that turns on every name in it.
#[test]
fn a_text_runs_only_when_the_course_tools_take_it() {
    let mut wrong = Vec::new();
    let mut read = 0;
    for row in include_str!("semicolon-texts.txt").lines() {
        let (taken, text) = row.split_at(2);
        let source = format!(
            "count = 3\nN = 4\n        .data\nval:    .word 5\n        .text\n        .balign 4\n        .global main\n\
             main:   mov w0, 1\nloop:   nop\n        nop ; {text}\n        nop\ndone:   ret\nsize = 8\nlast_m1 = size - 1\n"
        );
        let built = build(&source);
        let runs = built.semicolons.iter().all(|one| one.runs);
        read += 1;
        if built.image.is_err() || runs != (taken == "+ ") {
            wrong.push(row);
        }
    }
    assert!(wrong.is_empty(), "{} of {read} texts:\n{}", wrong.len(), wrong.join("\n"));
    assert!(read > 3_000, "{read} texts read");
}

/// The rows for the page of a program's text after each `;`: line, column, runs.
fn rows(semicolons: &[Semicolon]) -> Vec<(usize, usize, bool)> {
    semicolons.iter().map(|one| (one.line, one.column, one.runs)).collect()
}

#[test]
fn the_page_is_told_the_column_of_the_first_statement_and_of_the_comment_of_a_line() {
    // The first line's é is one unit of the page's columns and the clef two.
    let source = in_main("        nop /* \u{e9} \u{1d11e} */ ; nop ; mov w0, 7 ; the count ; ret\n        nop ; // nothing\n");
    let built = build(&source);
    let line = source.lines().position(|line| line.contains("the count")).unwrap() + 1;
    let text: Vec<u16> = source.lines().nth(line - 1).unwrap().encode_utf16().collect();
    let at: Vec<usize> = (1..=text.len()).filter(|at| text[at - 1] == u16::from(b';')).collect();
    assert_eq!(rows(&built.semicolons), [(line, at[0], true), (line, at[2], false)]);
    assert_eq!(exit_of(&built), Some(7));

    let image = built.image.unwrap();
    let columns = statement_columns(&source, &image.line_map, &image.on_the_line);
    let texts: Vec<String> = columns
        .as_chunks::<3>()
        .0
        .iter()
        .map(|&[_, start, end]| String::from_utf16(&text[start as usize - 1..end as usize - 1]).unwrap())
        .collect();
    assert_eq!(texts, ["nop /* \u{e9} \u{1d11e} */", "nop", "mov w0, 7", "nop"], "the last is the next line's");
}

#[test]
fn a_semicolon_that_a_macro_wrote_is_told_without_a_column() {
    let source = in_main("define(`two', `mov w0, 7 ; add w0, w0, $1 ; the sum')\n        two(1)\n        nop ; two(2)\n");
    let built = build(&source);
    // Two lines hold a comment each; of the second the student wrote a `;` too.
    assert_eq!(rows(&built.semicolons), [(11, 0, true), (11, 0, false), (12, 0, true), (12, 0, false)]);
    assert_eq!(exit_of(&built), Some(9));
    let image = built.image.unwrap();
    assert!(image.on_the_line.is_empty(), "no text of the editor's is any of these statements alone");
    // The macro writes a line and the start of the next one, which has as many `;` as the student's line.
    let built = build(&in_main("define(`pair', `nop ; nop\n')\n        pair ; nop ; mov w0, 7\n"));
    assert!(built.image.unwrap().on_the_line.is_empty());
}

#[test]
fn a_program_without_directives_reads_its_lines_the_same_way() {
    let built = build_bare("_start: mov x0, 7 ; mov x8, 93 ; the exit call\n        svc 0 ; b nowhere\n", false).unwrap();
    assert_eq!(built.code.unwrap().len(), 3);
    assert_eq!(rows(&built.semicolons), [(1, 19, true), (1, 32, false), (2, 15, false)]);
    assert_eq!(built.line_map.iter().map(|(_, line)| *line).collect::<Vec<_>>(), [1, 1, 2]);
    assert_eq!(built.on_the_line.len(), 3);
    // A name twice at one place is one label, and twice at two is refused.
    let twice = |between: &str| build_bare(&format!("_start: {between}\n_start: svc 0\n"), false).unwrap().code;
    assert_eq!(twice("").unwrap().len(), 1);
    assert_eq!(twice("nop").unwrap_err().line(), Some(2));
    // As before for a program with none: the page counts its lines itself.
    let built = build_bare("_start: mov x0, 7 ; // seven\n        svc 0\n", false).unwrap();
    assert!(built.semicolons.is_empty() && built.line_map.is_empty());
}

#[test]
fn a_function_may_start_and_end_on_a_shared_line() {
    let source = "        .text ; .balign 4 ; .global main\nseven: mov w0, 7 ; ret ; main: stp x29, x30, [sp, -16]! ; bl seven\n        ldp x29, x30, [sp], 16 ; ret\n";
    let built = build(source);
    assert_eq!(exit_of(&built), Some(7));
    let image = built.image.unwrap();
    assert_eq!(image.functions, ["seven", "main"]);
    let bl = image.line_map[3].0;
    assert_eq!(image.statement(bl, source.lines().nth(1).unwrap()).trim(), "bl seven");
    assert_eq!(lint(source), [], "the stp and the ldp of main balance");
}

#[test]
fn a_program_refused_for_another_line_still_tells_its_notes_as_it_is_typed() {
    // A branch is looked at only when every line reads, and it goes to the refused line's label.
    let source = in_main("        nop ; one\nhere:   mov w1, 'a\n        nop ; mov w0, 7\n        nop ; b nowhere\n        nop ; b here\n");
    let typed = build_hosted(&source, &Cpu::new().host, true).unwrap();
    assert_eq!(typed.image.as_ref().err().and_then(|e| e.line()), Some(11));
    assert_eq!(rows(&typed.semicolons), [(10, 13, false), (12, 13, true), (13, 13, false), (14, 13, true)]);
    // To GAS a character needs no closing quote, so this `;` is none.
    let typed = build(&in_main("        mov w1, 'a; the first letter\n"));
    assert_eq!((typed.image.is_err(), rows(&typed.semicolons)), (true, vec![(10, 19, false)]));
}

#[test]
fn nothing_is_told_below_an_end_up_to_the_next_file() {
    let main = in_main("        nop ; mov w0, 7\n").replace("        ret\nhelper:", "        ret ; .end\n        these are ; my notes\n");
    let source = format!("{main}# 1 \"helper.s\"\n        .global helper\nhelper: nop ; the helper\n        ret\n");
    let lines: Vec<usize> = build(&source).semicolons.iter().map(|one| one.line).collect();
    let at = |text: &str| source.lines().position(|line| line.contains(text)).unwrap() + 1;
    assert_eq!(lines, [at("mov w0, 7"), at("; .end"), at("the helper")]);
}

#[test]
fn a_file_of_a_program_reads_its_own_names_after_a_semicolon() {
    let main = in_main("        nop ; size = 3 ; nop\n        bl other\n");
    let source = format!("{main}# 1 \"other.s\"\n        .global other\nother:  mov w0, size\n        ret\nsize = 7\n");
    assert_eq!(exit_of(&build(&source)), Some(7), "the 7 its own file gives, and not the 3 above");
}

/// The linker tells all the instructions it refuses, so a program of many
/// notes does not run out of rounds.
#[test]
fn many_notes_that_read_as_statements_cost_no_other_line_its_statement() {
    let built = build(&in_main(&("        nop ; b nowhere\n".repeat(80) + "        nop ; mov w0, 7\n")));
    assert_eq!((built.semicolons.iter().filter(|one| !one.runs).count(), exit_of(&built)), (80, Some(7)));
}

#[test]
fn a_line_is_refused_for_no_text_that_is_a_comment() {
    // The `main` that is left starts the program.
    let source = "        .text\n        .balign 4\n        .global main\nfirst:  nop ; b nowhere ; main: nop\n        nop ; main: mov w0, 7 ; ret\n";
    assert_eq!(answer(source), "exit 7, comment 4.1");
    // as refuses a 5 under .bss, and never comes to ld, which refuses the branch.
    let source = in_main("        nop ; b nowhere ; .bss\n        b 1f\n        .word 5\n1:      mov w0, 7\n");
    assert_eq!(answer(&source), "exit 7, comment 10.1");
    // With a name that nothing defines beside the 5, that is what is wrong.
    let source = in_main("        nop ; k = 3\n        nop ; b nowhere ; .bss\n        b 1f\n        .byte 5, other\n1:      mov w0, 7\n");
    let refusal = build(&source).image.unwrap_err();
    assert_eq!(refusal.line(), Some(13));
    assert!(refusal.to_string().contains("other") && !refusal.to_string().contains(".bss"), "{refusal}");
}

/// A refused text may say what the lines below it are, until it is out.
#[test]
fn a_refused_line_is_the_one_told_whatever_stood_above_it() {
    let source = in_main("        nop ; b nowhere ; .data\n        add w0, w0, 1\n        ad w0, w0, 1\n        nop ; mov w0, 7\n");
    for to_the_end in [false, true] {
        let built = build_hosted(&source, &Cpu::new().host, to_the_end).unwrap();
        assert_eq!(built.image.err().and_then(|e| e.line()), Some(12), "{to_the_end}");
        if to_the_end {
            assert_eq!(rows(&built.semicolons), [(10, 13, false), (13, 13, true)]);
        }
    }
}

#[test]
fn a_name_of_a_macro_in_a_comment_is_no_use_of_it() {
    // m4 replaces it inside a string too, which the lint warns about.
    let warnings = |tail: &str| lint(&in_main(&format!("define(i_r, w19)\n        nop ; {tail}\n"))).len();
    assert_eq!(warnings(".ascii \"i_r \""), 1);
    assert_eq!(warnings("prints \"i_r \""), 0);
}

/// Sources that would take a build for every `;` they hold, were the rounds
/// not counted.
#[test]
fn a_source_of_many_semicolons_is_told_in_the_time_of_a_few_builds() {
    let many = 20_000;
    // Each text needs the label the line above it gives up.
    let chain: String = (0..many).map(|i| format!("nop ; l{i}: b l{}\n", i + 1)).collect();
    // Each name is one for the name below it, and the last has no value.
    let names: String = (0..many).map(|i| format!("nop ; n{i} = n{} + 1\n", i + 1)).collect();
    let sources = [
        ("notes that read as statements", "nop ; b nowhere\n".repeat(many)),
        ("a chain of labels", chain),
        ("a chain of names", names),
        ("one label again and again", "nop ; twice: nop\n".repeat(many)),
        ("one line", "nop ; ".repeat(10 * many)),
        ("one line of notes", "nop ; b nowhere ".repeat(2 * many)),
        ("bare semicolons", ";".repeat(8 * many)),
        ("English", "nop ; the count goes up by one here\n".repeat(many)),
        ("a refused line under each", "nop ; b nowhere\nad x0, x0, 1\n".repeat(many)),
    ];
    for (what, code) in sources {
        let source = in_main(&code);
        for to_the_end in [false, true] {
            let start = Instant::now();
            let built = build_hosted(&source, &Cpu::new().host, to_the_end).unwrap();
            if let Ok(image) = &built.image {
                statement_columns(&source, &image.line_map, &image.on_the_line);
            }
            let took = start.elapsed();
            assert!(took < Duration::from_secs(20), "{what}: {took:?} for {} rows", built.semicolons.len());
        }
    }
}
