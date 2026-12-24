//! What a student reads for the mistakes students make most. Each entry of
//! common-mistakes.txt changes one small program that works: `-` lines are
//! what it has, `+` lines what the student wrote. Below them stand the line
//! and the column of the word at fault, the word, what is wrong, the fix when
//! it is certain, and the first line the server prints for it (GNU m4 1.4.19,
//! as and ld 2.42).

use aarch64_emulator::errors::EmuError;
use aarch64_emulator::frontend::pipeline::assemble_hosted;
use aarch64_emulator::hosted::HostTable;
use aarch64_emulator::mistake::{self, Mistake};

const PROGRAM: &str = "\
define(fp, x29)
define(lr, x30)
define(sum_r, w19)

        .data
nums:   .word   3, 4, 5
fmt:    .string \"sum = %d\\n\"

        .text
SIZE = 3
x_s = 16
        .balign 4
        .global main
main:   stp     fp, lr, [sp, -32]!
        mov     fp, sp
        mov     sum_r, 0
        mov     w20, 0
        ldr     x21, =nums
loop:   cmp     w20, SIZE
        b.ge    done
        ldr     w9, [x21, w20, sxtw 2]
        add     sum_r, sum_r, w9
        add     w20, w20, 1             // the next number
        b       loop
done:   str     sum_r, [fp, x_s]
        ldr     x0, =fmt
        ldr     w1, [fp, x_s]
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 32
        ret
";

/// One entry: its name, the source it makes, and the text below the change.
struct Entry<'a> {
    name: &'a str,
    source: String,
    said: String,
}

fn entries(text: &str) -> Vec<Entry<'_>> {
    text.split("\n\n")
        .filter_map(|block| block.trim_start().strip_prefix("# "))
        .map(|block| {
            let (name, rest) = block.split_once('\n').expect("a name on a line of its own");
            let mut source = PROGRAM.to_string();
            let (mut from, mut to) = (String::new(), String::new());
            let mut said = Vec::new();
            let mut lines = rest.lines().peekable();
            while let Some(line) = lines.next() {
                match line.split_at_checked(2) {
                    Some(("- ", old)) => from.push_str(&format!("{old}\n")),
                    Some(("+ ", new)) => to.push_str(&format!("{new}\n")),
                    _ => said.push(line),
                }
                if !to.is_empty() && lines.peek().is_none_or(|next| !next.starts_with("+ ")) {
                    let whole = format!("\n{from}");
                    assert_eq!(format!("\n{source}").matches(&whole).count(), 1, "{name}: `{from}` is in it once");
                    source = format!("\n{source}").replacen(&whole, &format!("\n{to}"), 1)[1..].to_string();
                    (from, to) = (String::new(), String::new());
                }
            }
            Entry { name, source, said: said.join("\n") }
        })
        .collect()
}

fn build(source: &str) -> Result<(), EmuError> {
    assemble_hosted(source, &HostTable::new()).map(drop)
}

/// The mistake as the file writes it.
fn worded(source: &str, mistake: &Mistake) -> String {
    let line: Vec<u16> = source.lines().nth(mistake.line.wrapping_sub(1)).unwrap_or("").encode_utf16().collect();
    let start = mistake.column.saturating_sub(1);
    let word = String::from_utf16_lossy(&line[start..start + mistake.length]);
    let mut said = format!("{}:{} `{word}`\n{}", mistake.line, mistake.column, mistake.what);
    if let Some(fix) = &mistake.fix {
        said.push_str(&format!("\nfix: `{fix}`"));
    }
    if let Some(server) = &mistake.server {
        said.push_str(&format!("\nserver: {server}"));
    }
    said
}

#[test]
fn every_common_mistake_is_marked_and_worded() {
    let text = include_str!("common-mistakes.txt").replace("\r\n", "\n");
    build(PROGRAM).expect("the program works");
    let entries = entries(&text);
    assert!(entries.len() >= 40, "{} entries", entries.len());
    let mut wrong = Vec::new();
    for Entry { name, source, said } in &entries {
        let Err(error) = build(source) else {
            wrong.push(format!("# {name}\nbuilds"));
            continue;
        };
        let mistake = mistake::read(source, &HostTable::new(), error);
        let now = worded(source, &mistake);
        if now != *said {
            wrong.push(format!("# {name}\n{now}"));
        }
    }
    assert!(wrong.is_empty(), "{} differ:\n{}", wrong.len(), wrong.join("\n\n"));
}

#[test]
fn a_fix_put_in_the_words_place_builds() {
    let text = include_str!("common-mistakes.txt").replace("\r\n", "\n");
    let mut fixes = 0;
    for Entry { name, source, .. } in entries(&text) {
        let error = build(&source).expect_err(name);
        let mistake = mistake::read(&source, &HostTable::new(), error);
        let Some(fix) = &mistake.fix else { continue };
        let fixed: Vec<String> = source
            .lines()
            .enumerate()
            .map(|(i, line)| {
                if i + 1 != mistake.line {
                    return line.to_string();
                }
                let units: Vec<u16> = line.encode_utf16().collect();
                let (before, rest) = units.split_at(mistake.column - 1);
                String::from_utf16_lossy(before) + fix + &String::from_utf16_lossy(&rest[mistake.length..])
            })
            .collect();
        // A second mistake, on another line, may show up next.
        if let Err(error) = build(&(fixed.join("\n") + "\n")) {
            assert_ne!(error.clone().into_line_and_message().0, Some(mistake.line), "{name}: `{fix}` does not mend it: {error}");
        }
        fixes += 1;
    }
    assert!(fixes >= 20, "only {fixes} fixes");
}
