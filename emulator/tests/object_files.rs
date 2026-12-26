//! `gcc -c`: what one file leaves to the linker and what it has for others.
//! object-files.txt has what GNU as 2.42 and nm make of each program: the names
//! it lacks and the global ones it defines, or the line as refuses it at (0
//! where as names none). A script wrote it, and no line of it is edited by hand.

use std::time::{Duration, Instant};

use aarch64_emulator::errors::EmuError;
use aarch64_emulator::frontend::pipeline::{compile, Object};
use aarch64_emulator::hosted::HostTable;
use aarch64_emulator::mistake::read_object;

fn object(source: &str) -> Result<Object, EmuError> {
    compile(source, &HostTable::new())
}

/// The words for a file that is refused, with its line.
fn refusal(source: &str) -> (usize, String) {
    let error = object(source).expect_err(source);
    let mistake = read_object(source, &HostTable::new(), error);
    (mistake.line, mistake.printed())
}

#[test]
fn a_file_needs_and_offers_the_names_nm_lists() {
    let host = HostTable::new();
    // The C library's names are nobody's to look for here.
    let ours = |name: &str| host.lookup(name).is_none() && name != "stdout";
    let mut wrong = Vec::new();
    let table = include_str!("object-files.txt").replace("\r\n", "\n");
    for row in table.lines() {
        let columns: Vec<&str> = row.split('|').collect();
        let source = format!("{}\n", columns[0].trim_end().replace(" ~ ", "\n"));
        let names = |column: usize| -> Vec<String> {
            columns[column].split_whitespace().filter(|name| ours(name)).map(String::from).collect()
        };
        let fits = match (object(&source), columns[1].trim().strip_prefix("refused at ")) {
            (Ok(object), None) => {
                let mut needs: Vec<String> = object.needs.into_iter().map(|(name, _)| name).collect();
                needs.sort();
                (needs, object.offers) == (names(1), names(2))
            }
            (Err(_), Some(line)) => line == "0" || line == refusal(&source).0.to_string(),
            _ => false,
        };
        if !fits {
            wrong.push((row, object(&source)));
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
    assert!(table.lines().count() > 80);
}

#[test]
fn each_name_comes_with_the_first_line_that_asks_for_it() {
    let source = "        .data\nat:     .dword b, a\n        .text\n        bl      c\n        bl      a\nX = d\n        bl      c\n";
    // In the order of the sections, .text first, and then what names are made of.
    let needs = [("c", 4), ("a", 5), ("b", 2), ("d", 6)].map(|(name, line)| (name.to_string(), line));
    assert_eq!(object(source).unwrap().needs, needs);
    // The line is the editor's, below a macro of two lines too.
    let source = "define(two, `nop\nnop')\n        two\n        bl      far\n";
    assert_eq!(object(source).unwrap().needs, [("far".to_string(), 4)]);
}

#[test]
fn a_name_that_is_only_marked_global_is_not_asked_for() {
    assert_eq!(object("        .global far\n        nop\n"), Ok(Object::default()));
}

#[test]
fn a_line_that_needs_a_number_is_told_of_the_name_it_lacks() {
    // With a label in the name's place it would be an address that no `*` takes.
    let (line, words) = refusal("COLS = 4\nSIZE = ROWS * 8\n        mov     x0, SIZE\n        bl      far\n");
    assert_eq!(line, 2);
    assert!(words.starts_with("There is no `ROWS` in this program."), "{words}");
    let (line, words) = refusal("        bl      far\n        mov     x0, ROWS\n");
    assert_eq!(line, 2);
    assert!(words.starts_with("undefined symbol ROWS used as an immediate value\n"), "{words}");
}

#[test]
fn a_distance_the_linker_cannot_know_is_refused_in_the_assemblers_words() {
    let (line, words) = refusal("        .data\nsizes:  .word   4\n        .word   far - near\n        .text\n        bl      far\n");
    assert_eq!(line, 3);
    assert!(words.starts_with("can't resolve far - near\n"), "{words}");
}

#[test]
fn a_mistake_is_found_among_any_number_of_missing_names() {
    let calls: String = (0..400).map(|i| format!("        bl      far{i}\n")).collect();
    let (line, words) = refusal(&format!("{calls}        movq    x0, 1\n        ret\n"));
    assert_eq!(line, 401);
    assert!(words.starts_with("unknown mnemonic `movq'"), "{words}");
    // The one the server prints first, though a later pass finds it.
    let (line, _) = refusal(&format!("        movq    x0, 1\n{calls}        .data\n        .word   \"a\"\n"));
    assert_eq!(line, 1);
}

#[test]
fn thousands_of_missing_names_take_a_pass_or_two() {
    let started = Instant::now();
    let calls: String = (0..20_000).map(|i| format!("        bl      far{i}\n")).collect();
    assert_eq!(object(&calls).unwrap().needs.len(), 20_000);
    let sums: String = (0..20_000).map(|i| format!("        .global a{i}\na{i} = b{i} + 1\n")).collect();
    assert_eq!(object(&sums).unwrap().needs.len(), 20_000);
    assert!(started.elapsed() < Duration::from_secs(20), "{:?}", started.elapsed());
}
