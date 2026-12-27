//! What a `;` is (`frontend::statements`), against GNU m4, as, ld and
//! qemu-aarch64. statements.txt holds a few hundred short programs, each with
//! what those make of it: `exit 7, comment 10.1` says that the text after the
//! first `;` of line 10 is refused there, by itself or beside another of the
//! program's texts, and that the program exits with 7 once every such text is
//! a comment. `register 10.1` is a text they take that gives the name of a
//! register, a shift or a condition a meaning, which is a comment here. The
//! lines `m`, `d` and `|` stand in `FRAME` above everything, under `.data` and
//! in `main`. statement-texts.txt holds single texts: formulas, and what the
//! site's comments say. The tests below the two are for what they cannot hold.

use aarch64_emulator::assembler::build_bare;
use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::lint::lint;
use aarch64_emulator::frontend::pipeline::{build_hosted, build_object, Built};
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
    build_hosted(source, &Cpu::new().host).unwrap_or_else(|e| panic!("{e}\n{source}"))
}

/// Run a built program to its end.
fn exit_of(built: &Built) -> Option<i64> {
    let mut cpu = Cpu::new();
    cpu.load_linked_image(built.image.as_ref().unwrap()).expect("load");
    cpu.run_until_break(100_000).expect("run");
    cpu.exit_code()
}

/// The lines a comment opens on after a `;`, each with the `;` it is.
fn comments(source: &str, semicolons: &[Semicolon]) -> String {
    let nth = |one: &Semicolon| {
        let line = source.lines().nth(one.line - 1).unwrap();
        // A `;` that a macro wrote has no column.
        line.encode_utf16().take(one.column).filter(|unit| *unit == u16::from(b';')).count().max(1)
    };
    semicolons.iter().filter(|one| !one.runs).map(|one| format!(" {}.{}", one.line, nth(one))).collect()
}

/// What the program does, in the table's words.
fn answer(source: &str) -> String {
    let built = build(source);
    match &built.image {
        Err(e) => format!("refused {}", e.line().unwrap_or(0)),
        Ok(_) => {
            let comments = comments(source, &built.semicolons);
            let exit = exit_of(&built).map_or("none".to_string(), |code| code.to_string());
            if comments.is_empty() { format!("exit {exit}") } else { format!("exit {exit}, comment{comments}") }
        }
    }
}

#[test]
fn every_program_of_the_table_does_what_the_course_tools_make_of_it() {
    let mut wrong = Vec::new();
    let mut read = 0;
    for row in include_str!("statements.txt").replace("\r\n", "\n").split("\n\n") {
        let under = |mark: &str| row.lines().filter_map(|line| line.strip_prefix(mark)).map(|line| format!("{line}\n")).collect::<String>();
        let source = FRAME
            .replace("MACROS", &under("m "))
            .replace("DATA", &under("d "))
            .replace("CODE", &under("| ").lines().map(|line| format!("        {line}\n")).collect::<String>());
        let there = under("> ");
        // Both refuse the line, and error_parity.rs holds the words.
        let there = if there.starts_with("refused") { there.split(':').next().unwrap().to_string() } else { there.trim_end().replace("register", "comment") };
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
/// one that they refuse. In a formula that turns on every name in it. A `*`
/// before one that they take and that gives a register's name a meaning.
#[test]
fn a_text_runs_only_when_the_course_tools_take_it() {
    let mut wrong = Vec::new();
    let mut read = 0;
    for row in include_str!("statement-texts.txt").lines() {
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
    let built = build_bare("_start: mov x0, 7 ; mov x8, 93 ; the exit call\n        svc 0 ; b nowhere\n").unwrap();
    assert_eq!(built.code.unwrap().len(), 3);
    assert_eq!(rows(&built.semicolons), [(1, 19, true), (1, 32, false), (2, 15, false)]);
    assert_eq!(built.line_map.iter().map(|(_, line)| *line).collect::<Vec<_>>(), [1, 1, 2]);
    assert_eq!(built.on_the_line.len(), 3);
    // A name twice at one place is one label, and twice at two is refused.
    let twice = |between: &str| build_bare(&format!("_start: {between}\n_start: svc 0\n")).unwrap().code;
    assert_eq!(twice("").unwrap().len(), 1);
    assert_eq!(twice("nop").unwrap_err().line(), Some(2));
    // As before for a program with none: the page counts its lines itself.
    let built = build_bare("_start: mov x0, 7 ; // seven\n        svc 0\n").unwrap();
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
    let typed = build_hosted(&source, &Cpu::new().host).unwrap();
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

/// Some texts in every order.
fn orders<'a>(texts: &[&'a str]) -> Vec<Vec<&'a str>> {
    let [first, rest @ ..] = texts else { return vec![Vec::new()] };
    let put_in = |order: Vec<&'a str>| {
        (0..=order.len()).map(move |at| {
            let mut order = order.clone();
            order.insert(at, *first);
            order
        })
    };
    orders(rest).into_iter().flat_map(put_in).collect()
}

#[test]
fn the_order_of_the_lines_does_not_change_which_texts_run() {
    let sets: [(&[&str], &[&str]); 7] = [
        // A question sets no name.
        (&["i == a * b", "i = 0", "j = i + 1", "mov w0, j"], &["i = 0", "j = i + 1", "mov w0, j"]),
        // Of two that say different things of a name none runs, nor what needs them.
        (&["spot: nop", "spot: mov w0, 7", "b spot", "k = 1"], &["k = 1"]),
        (&["k = 1", "k: nop", "mov w0, k", "b k"], &[]),
        // Names that need each other go, and one that only reads them does not.
        (&["i = j + 1", "j = i + 1", "k = i", "m = 2"], &["k = i", "m = 2"]),
        (&["i = i - k", "spot = i + 1", "nop"], &["nop", "spot = i + 1"]),
        // An operator that GAS refuses goes before the circle it is on is looked at.
        (&["done = i * n", "n = done + 1", "nop"], &["n = done + 1", "nop"]),
        // A second name for one that nothing defines is no mistake to GAS, and a sum with it is.
        (&["f = g", "h = g + f", "t = f - g", "k = h"], &["f = g", "k = h"]),
    ];
    for (texts, runs) in sets {
        for order in orders(texts) {
            let source = in_main(&order.iter().map(|text| format!("        nop ; {text}\n")).collect::<String>());
            let built = build(&source);
            assert!(built.image.is_ok(), "{order:?}");
            let line = |one: &Semicolon| order[one.line - 10];
            let mut here: Vec<&str> = built.semicolons.iter().filter(|one| one.runs).map(line).collect();
            here.sort_unstable();
            assert_eq!(here, runs, "{order:?}");
        }
    }
}

#[test]
fn a_note_costs_no_line_its_statement_in_any_order_of_the_notes() {
    let halve = "        .global main\nmain:   mov w19, 40 ; mov w20, 10\nloop:   add w20, w20, 1 ; A\n        lsr w19, w19, 1 ; B\n        cmp w19, 0 ; C\n        b.ne loop\n        mov w0, w20\n        ret ; D\n";
    for order in orders(&["loop:", "n = n / 2", "n == 0", "main:"]) {
        let source = ["A", "B", "C", "D"].iter().zip(&order).fold(halve.to_string(), |source, (at, text)| source.replace(&format!("; {at}"), &format!("; {text}")));
        assert_eq!(answer(&source), "exit 16, comment 3.1 4.1 5.1 8.1", "{source}");
    }
    let sum = "        .global main\nmain:   mov w0, 1\n        cmp w0, 9 ; A\n        mov w1, 0 ; B\n        add w2, w1, 1 ; C\n        mov w0, j\n        ret\n";
    for order in orders(&["i == a * b", "i = 0", "j = i + 1"]) {
        let source = ["A", "B", "C"].iter().zip(&order).fold(sum.to_string(), |source, (at, text)| source.replace(&format!("; {at}"), &format!("; {text}")));
        let asks = order.iter().position(|text| text.contains("==")).unwrap() + 3;
        assert_eq!(answer(&source), format!("exit 1, comment {asks}.1"), "{source}");
    }
}

/// A text gives way to a line's first statement, whichever stands first, and
/// takes nothing from it.
#[test]
fn a_text_after_a_semicolon_gives_way_to_the_first_statement_of_a_line() {
    for (first, text) in [
        ("spot: nop", "spot: mov w0, 7"),
        ("spot = 4", "spot: mov w0, 7"),
        ("spot: nop", "spot = 7"),
    ] {
        for (above, below, at) in [("", "\n", 10), ("\n", "", 11)] {
            let first = format!("        {first}\n");
            let line = format!("        nop ; {text}\n");
            let code = if at == 10 { line + below + &first } else { first + above.trim() + &line };
            assert_eq!(answer(&in_main(&code)), format!("exit 1, comment {at}.1"), "{code}");
        }
    }
    // Of two first statements the later one is refused, as in GAS.
    assert_eq!(answer(&in_main("        k: nop\n        nop ; nop\n        k: nop\n")), "refused 12");
}

/// GNU as takes each of these, and the playground none on a line of its own.
#[test]
fn a_statement_that_the_playground_does_not_have_is_a_comment_after_a_semicolon() {
    for text in ["dmb ish", ".octa 1", "i == 0", "mrs x9, nzcv"] {
        assert_eq!(answer(&in_main(&format!("        nop ; {text} ; mov w0, 7\n"))), "exit 1, comment 10.1", "{text}");
        assert!(build(&in_main(&format!("        {text}\n"))).image.is_err(), "{text}");
    }
}

/// What a program is refused for, or how it ends.
fn outcome(source: &str) -> String {
    let built = build(source);
    built.image.as_ref().map_or_else(|e| e.to_string(), |_| format!("exit {:?}", exit_of(&built)))
}

/// `bl x9` goes to `helper` on the server with `x9 = helper` on another line.
/// Here an operand reads such a word before it looks for a name, so the text is
/// a comment, and the program is what it is with a `//` in its place.
#[test]
fn a_text_gives_no_second_meaning_to_a_register_a_shift_or_a_condition() {
    let names = "x0 x9 x30 w9 X9 W30 sp SP wsp xzr WZR lr fp FP ip0 IP1 v0 v0.4s V1.16B q0 Q31 d8 s2 h3 b4 x31 w99 x09 lsl uxtw lo HI";
    let texts = ["N = helper", "N=7", ".set N, helper", ".EQU N, 7", "N:", "here: N: nop", "N: mov w0, 7", ".comm N, 8", ".lcomm N, 8", "N .req x3", "N = 7 ; mov w0, 7"];
    let uses = [
        "bl N", "b N", "cbz w0, N", "cbnz w0, N", "b.ne N", "tbz w0, 1, N", "adr x2, N", "adrp x2, N", "ldr x2, =N", "ldr w2, N",
        "mov x0, N", "cset w0, N", "add x0, x1, x2, N 1", "blr N",
    ];
    for name in names.split(' ') {
        for (text, line) in texts.map(|text| (text, uses[0])).into_iter().chain(uses.map(|line| (texts[0], line))) {
            let source = in_main(&format!("        ldr x9, =helper ; {text}\n        {line}\n").replace('N', name));
            let written_well = source.replacen(';', "//", 1);
            assert_eq!(outcome(&source), outcome(&written_well), "{source}");
            assert_eq!(rows(&build(&source).semicolons), [(10, 25, false)], "{source}");
        }
    }
    let refused = outcome(&in_main("        ldr x9, =helper ; x9 = helper\n        bl x9\n"));
    assert!(refused.contains("undefined reference to `x9'"), "{refused}");
    // One letter more is a name like any other.
    for name in ["x9a", "w9_", "sp1", "x_9", "lr2", "Sp", "r9", "hi_"] {
        for code in ["nop ; N = helper\n bl N", "nop ; N = 7\n mov w0, N", "b N\n nop ; N: mov w0, 7", "nop ; .set N, helper\n bl N", "nop ; N .req w0\n mov N, 7"] {
            let source = in_main(&format!(" {code}\n").replace('N', name));
            assert_eq!(answer(&source), "exit 7", "{source}");
        }
    }
}

/// A file, the names it leaves to the linker with their lines, the ones it
/// offers, and its comments.
type ObjectFile = (&'static str, &'static [(&'static str, usize)], &'static [&'static str], &'static str);

/// What GNU as 2.42 and nm make of each file with the comments cut out. as
/// refuses each comment that gives no register a meaning.
#[test]
fn an_object_file_leaves_the_names_after_a_semicolon_to_the_linker() {
    let files: [ObjectFile; 13] = [
        ("nop ; bl far", &[("far", 1)], &[], ""),
        ("nop ; bl far ; the call", &[("far", 1)], &[], " 1.2"),
        ("nop ; .global f\nnop ; f: ret", &[], &["f"], ""),
        ("nop ; .global f ; f: b near\nbl f", &[("near", 1)], &["f"], ""),
        ("nop ; .comm buffer, 8 ; .local size", &[], &["buffer"], ""),
        ("nop ; at = far\nldr x0, =at", &[("far", 1)], &[], ""),
        ("nop ; .data ; .dword far + 4\n.text", &[("far", 1)], &[], ""),
        ("nop ; .word far - near", &[], &[], " 1.1"),
        ("nop ; .byte far", &[], &[], " 1.1"),
        ("nop ; mov x0, far", &[], &[], " 1.1"),
        ("nop ; k = far * 2\nnop ; bl near", &[("near", 2)], &[], " 1.1"),
        ("nop ; bl to it\nnop ; b nowhere ; add w0, w0, k", &[("nowhere", 2)], &[], " 1.1 2.2"),
        ("nop ; x9 = far\nnop ; lr = near", &[], &[], " 1.1 2.1"),
    ];
    for (source, needs, offers, notes) in files {
        let (object, semicolons) = build_object(source, &Cpu::new().host).unwrap();
        let object = object.unwrap_or_else(|e| panic!("{e}\n{source}"));
        let needed: Vec<(&str, usize)> = object.needs.iter().map(|(name, line)| (name.as_str(), *line)).collect();
        assert_eq!((needed.as_slice(), object.offers), (needs, offers.iter().map(|name| name.to_string()).collect()), "{source}");
        assert_eq!(comments(source, &semicolons), notes, "{source}");
    }
    // A line's first statement is refused as ever, with what is said of the texts.
    let (object, semicolons) = build_object("nop ; bl far\nmovq x0, 1 ; the count\n", &Cpu::new().host).unwrap();
    assert_eq!(object.unwrap_err().line(), Some(2));
    assert_eq!(rows(&semicolons), [(1, 5, true), (2, 12, false)]);
}

#[test]
fn a_text_that_moves_the_code_off_its_place_gives_way_to_the_code() {
    // Three bytes above an instruction, which as does not align in .text.
    assert_eq!(answer(&in_main("        b 1f ; .byte 1, 2, 3\n1:      mov w0, 7\n")), "exit 7, comment 10.1");
    // The text that a value is refused for is the one that gave it.
    assert_eq!(answer(&in_main("        nop ; k = 9\n        nop ; .byte 1, k - nowhere\n        mov w0, 7\n")), "exit 7, comment 11.1");
}

#[test]
fn a_form_feed_is_a_blank_to_a_semicolon_too() {
    assert_eq!(answer(&in_main("        nop ;\u{c}mov w0, 7\u{c};\u{c}\n        nop\u{c}; the end\n")), "exit 7, comment 11.1");
}

#[test]
fn a_line_is_refused_for_no_text_that_is_a_comment() {
    // as refuses a 5 under .bss, and never comes to ld, which refuses the branch.
    let source = in_main("        nop ; b nowhere ; .bss\n        b 1f\n        .word 5\n1:      mov w0, 7\n");
    assert_eq!(answer(&source), "exit 7, comment 10.1");
    // With a name that nothing defines beside the 5, that is what is wrong.
    let source = in_main("        nop ; k = 3\n        nop ; b nowhere ; .bss\n        b 1f\n        .word 5, other\n1:      mov w0, 7\n");
    let refusal = build(&source).image.unwrap_err();
    assert_eq!(refusal.line(), Some(13));
    assert!(refusal.to_string().contains("other") && !refusal.to_string().contains(".bss"), "{refusal}");
}

/// A refused text may say what the lines below it are, until it is out.
#[test]
fn a_refused_line_is_the_one_told_whatever_stood_above_it() {
    let source = in_main("        nop ; b nowhere ; .data\n        add w0, w0, 1\n        ad w0, w0, 1\n        nop ; mov w0, 7\n");
    let built = build(&source);
    assert_eq!(rows(&built.semicolons), [(10, 13, false), (13, 13, true)]);
    assert_eq!(built.image.err().and_then(|e| e.line()), Some(12));
}

#[test]
fn a_name_of_a_macro_in_a_comment_is_no_use_of_it() {
    // m4 replaces it inside a string too, which the lint warns about.
    let warnings = |tail: &str| lint(&in_main(&format!("define(i_r, w19)\n        nop ; {tail}\n"))).len();
    assert_eq!(warnings(".ascii \"i_r \""), 1);
    assert_eq!(warnings("prints \"i_r \""), 0);
}

/// Each of these is refused for the last place that sets the name, and then
/// for the one above it. A long program with hundreds of them has no build to
/// spare for each.
#[test]
fn a_note_in_hundreds_of_places_takes_a_few_builds() {
    let lines = "        add w1, w1, 1\n".repeat(20);
    let with = |notes: &[&str]| in_main(&notes.iter().map(|note| format!("{lines}        add w1, w1, 1 ; {note}\n")).collect::<String>().repeat(400));
    for notes in [&["i = i + 1"][..], &["i = a * b"], &["n = n / 2"], &["sum = sum + i", "i = i + 1"], &["old = old * new", "new = new - 1"]] {
        let built = build(&with(notes));
        assert!(built.image.is_ok(), "{notes:?}");
        assert_eq!(built.semicolons.iter().filter(|one| !one.runs).count(), 400 * notes.len(), "{notes:?}");
    }
    // The value above them all stands.
    let code = "        i = 5\n".to_string() + &"        nop ; i = a * b\n".repeat(400) + "        mov w0, i\n";
    assert_eq!(exit_of(&build(&in_main(&code))), Some(5));
}

/// Each text needs the label that the next line gives up. It is a build for
/// each, which a short program may have.
#[test]
fn a_short_program_is_built_as_often_as_its_notes_need() {
    let chain: String = (0..60).map(|i| format!("        nop ; l{i}: b l{}\n", i + 1)).collect();
    let built = build(&in_main(&(chain + "        nop ; l60: the end\n")));
    assert_eq!((built.semicolons.iter().filter(|one| !one.runs).count(), exit_of(&built)), (61, Some(1)));
}

/// Sources that would take a build for every `;` they hold, were the builds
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
        let start = Instant::now();
        let built = build(&source);
        if let Ok(image) = &built.image {
            statement_columns(&source, &image.line_map, &image.on_the_line);
        }
        let took = start.elapsed();
        eprintln!("{what}: {took:?}");
        assert!(took < Duration::from_secs(20), "{what}: {took:?} for {} rows", built.semicolons.len());
        if what == "a chain of labels" {
            // Refused at its first text, and not run without some of them.
            let refusal = built.image.unwrap_err();
            assert!(refusal.line() == Some(10) && refusal.to_string().contains("a comment starts with `//`"), "{refusal}");
        }
    }
}
