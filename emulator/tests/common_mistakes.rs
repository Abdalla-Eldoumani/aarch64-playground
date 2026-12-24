//! What a student reads for the mistakes students make most. Each entry of
//! common-mistakes.txt changes one small program that works: `-` lines are
//! what it has, `+` lines what the student wrote. Below them stand the line
//! and the column of the word at fault, the word, what is wrong, the fix when
//! it is certain, and the first line the server prints for it (GNU m4 1.4.19,
//! as and ld 2.42). The last test holds the rule for a fix to slips nobody
//! wrote down, in every program the site ships.

use std::path::Path;

use aarch64_emulator::assembler::SUPPORTED_MNEMONICS;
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

/// The line at fault with the fix in the marked word's place.
fn mended(source: &str, mistake: &Mistake) -> Option<String> {
    let fix = mistake.fix.as_ref()?;
    let units: Vec<u16> = source.lines().nth(mistake.line - 1)?.encode_utf16().collect();
    let (before, rest) = units.split_at(mistake.column - 1);
    Some(String::from_utf16_lossy(before) + fix + &String::from_utf16_lossy(&rest[mistake.length..]))
}

/// `source` with another text for one line.
fn with_line(source: &str, line: usize, text: &str) -> String {
    (1..).zip(source.lines()).map(|(n, old)| if n == line { text } else { old }.to_string() + "\n").collect()
}

/// The refusal of a line, if it is one. A second mistake, on another line, may
/// show up next.
fn refusal_of(source: &str, line: usize) -> Option<String> {
    let error = build(source).err()?;
    (error.clone().into_line_and_message().0 == Some(line)).then(|| error.to_string())
}

#[test]
fn a_fix_put_in_the_words_place_builds() {
    let text = include_str!("common-mistakes.txt").replace("\r\n", "\n");
    let mut fixes = 0;
    for Entry { name, source, .. } in entries(&text) {
        let error = build(&source).expect_err(name);
        let mistake = mistake::read(&source, &HostTable::new(), error);
        let Some(line) = mended(&source, &mistake) else { continue };
        let refused = refusal_of(&with_line(&source, mistake.line, &line), mistake.line);
        assert_eq!(refused, None, "{name}: `{line}` does not mend it");
        fixes += 1;
    }
    assert!(fixes >= 20, "only {fixes} fixes");
}

/// Every program the site ships that builds on its own.
fn shipped() -> Vec<(String, String)> {
    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web");
    let mut programs = Vec::new();
    for folder in ["public/examples/cpsc355", "lib/test/content/exercise-solutions"] {
        for file in std::fs::read_dir(web.join(folder)).expect(folder) {
            let path = file.expect("a file").path();
            let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
            let text = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
            if name.ends_with(".s") && build(&text).is_ok() {
                programs.push((name, text));
            }
        }
    }
    programs
}

/// The names, numbers and texts of a line, whatever stands between them.
fn words(line: &str) -> Vec<String> {
    let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.');
    line.split(|c| !part(c)).filter(|word| !word.is_empty()).map(str::to_string).collect()
}

/// One line with a slip in it, and whether an operand is gone. The place moves
/// on from line to line, so every kind of word gets its turn.
fn slip(line: &str, n: usize) -> Option<(String, bool)> {
    let code = line.split("//").next().unwrap_or("").trim_end();
    let blank = code.trim_start().is_empty() || code.trim_start().starts_with(['*', '/', '#']);
    if blank || !line.is_ascii() {
        return None;
    }
    let commas: Vec<usize> = code.match_indices(',').map(|(at, _)| at).collect();
    if n.is_multiple_of(2) && !commas.is_empty() && !code.contains('"') {
        let gone = commas[n / 2 % commas.len()];
        let end = commas.iter().copied().find(|at| *at > gone).unwrap_or(code.len());
        // With its `[` gone too, the line is another one: `ldr x0, x1]`.
        let whole = !code[gone..end].contains('[');
        return whole.then(|| (format!("{}{}", &code[..gone], &code[end..]), true));
    }
    let places: Vec<usize> = code.match_indices(|c: char| !c.is_whitespace()).map(|(at, _)| at).collect();
    let at = places[n * 7 % places.len()];
    Some((format!("{}{}", &code[..at], &code[at + 1..]), false))
}

/// What is wrong with the record of one slip, or whether it had a fix.
fn broken(name: &str, source: &str, n: usize) -> Result<bool, String> {
    let original = source.lines().nth(n).unwrap_or("");
    let Some((typed, operand_gone)) = slip(original, n) else { return Ok(false) };
    let slipped = with_line(source, n + 1, &typed);
    let Err(error) = build(&slipped) else { return Ok(false) };
    let mistake = mistake::read(&slipped, &HostTable::new(), error);
    let told = |why: &str| Err(format!("{name}:{}: `{}`: {why}\n    {mistake:?}", n + 1, typed.trim()));
    // A line the advice says to write is one the assembler takes.
    let written = mistake.what.split_once("write `").and_then(|(_, after)| after.split_once('`'));
    let wrong = slipped.lines().nth(mistake.line.wrapping_sub(1)).unwrap_or("");
    if let Some((line, _)) = written.filter(|(line, after)| line.contains(' ') && !after.starts_with(", then")) {
        let first = line.split(' ').next().unwrap_or("");
        let label = wrong.split_once(':').filter(|(label, _)| !label.contains([' ', '"'])).map_or("", |(label, _)| label);
        let line = if label.is_empty() { line.to_string() } else { format!("{label}: {line}") };
        if SUPPORTED_MNEMONICS.iter().any(|name| name.eq_ignore_ascii_case(first)) {
            if let Some(refused) = refusal_of(&with_line(&slipped, mistake.line, &line), mistake.line) {
                return told(&format!("the line it says to write is refused: {refused}"));
            }
        }
    }
    let Some(line) = mended(&slipped, &mistake) else { return Ok(false) };
    if let Some(refused) = refusal_of(&with_line(&slipped, mistake.line, &line), mistake.line) {
        return told(&format!("the fix is refused: {refused}"));
    }
    if mistake.line != n + 1 {
        // The slip was in a name, and the line that uses it is asked to follow.
        let (before, after) = (words(wrong), words(&line));
        let changed = before.iter().zip(&after).filter(|(a, b)| a != b).count();
        return if before.len() == after.len() && changed == 1 { Ok(true) } else { told("the fix changes more than a name") };
    }
    if operand_gone {
        return told("the fix makes up for an operand the line does not have");
    }
    // The line as it was, or one name of it near the one that was meant.
    let (meant, got) = (words(original.split("//").next().unwrap_or("")), words(&line));
    let other = meant.iter().zip(&got).filter(|(a, b)| a != b).count();
    if meant.len() == got.len() && other <= 1 { Ok(true) } else { told("the fix is not the line that was meant") }
}

#[test]
fn a_certain_fix_in_a_shipped_program_is_the_line_that_was_meant() {
    let programs = shipped();
    assert!(programs.len() > 80, "{} programs", programs.len());
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get());
    // Every line of a short program, and some lines of the few long ones: a
    // record builds its program some twenty times.
    let places = |text: &str| (0..text.lines().count()).step_by(1 + text.len() * text.lines().count() / 2_000_000);
    let part = |mine: usize| {
        let of_mine = programs.iter().skip(mine).step_by(threads);
        of_mine.flat_map(|(name, text)| places(text).map(move |n| broken(name, text, n))).collect::<Vec<_>>()
    };
    let (mut fixes, mut wrong) = (0, Vec::new());
    std::thread::scope(|scope| {
        let running: Vec<_> = (0..threads).map(|mine| scope.spawn(move || part(mine))).collect();
        for found in running.into_iter().flat_map(|thread| thread.join().expect("no panic")) {
            match found {
                Ok(fixed) => fixes += usize::from(fixed),
                Err(text) => wrong.push(text),
            }
        }
    });
    assert!(wrong.is_empty(), "{} wrong beside {fixes} that hold:\n{}", wrong.len(), wrong.join("\n"));
    assert!(fixes > 1000, "only {fixes} fixes");
}
