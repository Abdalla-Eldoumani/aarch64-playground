//! What a student reads for the mistakes students make most. Each entry of
//! common-mistakes.txt changes one small program that works: `-` lines are
//! what it has, `+` lines what the student wrote. Below them stand the line
//! and the column of the word at fault, the word, what is wrong, the fix when
//! it is certain, and the first line the server prints for it (GNU m4 1.4.19,
//! as and ld 2.42). The last tests make slips nobody wrote down, in every
//! program the site ships, and do to the letter what the record says.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::errors::EmuError;
use aarch64_emulator::frontend::pipeline::{assemble_hosted, LinkedImage};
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

#[test]
fn a_fix_put_in_the_words_place_builds() {
    let text = include_str!("common-mistakes.txt").replace("\r\n", "\n");
    let mut fixes = 0;
    for Entry { name, source, .. } in entries(&text) {
        let error = build(&source).expect_err(name);
        let mistake = mistake::read(&source, &HostTable::new(), error);
        let Some(line) = mended(&source, &mistake) else { continue };
        let left = build(&with_line(&source, mistake.line, &line)).err().and_then(|e| e.into_line_and_message().0);
        assert_ne!(left, Some(mistake.line), "{name}: `{line}` does not mend it");
        fixes += 1;
    }
    assert!(fixes >= 15, "only {fixes} fixes");
}

/// Every program of a folder that builds on its own.
fn programs(folder: &Path) -> Vec<(String, String)> {
    let mut programs = Vec::new();
    for file in std::fs::read_dir(folder).unwrap_or_else(|e| panic!("{}: {e}", folder.display())) {
        let path = file.expect("a file").path();
        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
        let text = std::fs::read_to_string(&path).unwrap_or_default().replace("\r\n", "\n");
        if name.ends_with(".s") && build(&text).is_ok() {
            programs.push((name, text));
        }
    }
    programs.sort();
    programs
}

/// The line of a program up to its comment, or nothing for one that is all
/// comment.
fn code(line: &str) -> &str {
    let mut quoted = false;
    let ends = |&(at, c): &(usize, char)| {
        quoted ^= c == '"';
        !quoted && line[at..].starts_with("//")
    };
    let end = line.char_indices().find(ends).map_or(line.len(), |(at, _)| at);
    let code = line[..end].trim_end();
    if code.trim_start().starts_with(['/', '*', '#']) { "" } else { code }
}

/// Every line that `code` becomes by one slip of the hand, with the kind of
/// slip.
fn slips(code: &str) -> Vec<(&'static str, String)> {
    const ROWS: [&str; 4] = ["1234567890-=", "qwertyuiop[]", "asdfghjkl;'", "zxcvbnm,./"];
    let mut slips = Vec::new();
    let put = |from: usize, to: usize, text: &str| format!("{}{text}{}", &code[..from], &code[to..]);
    let chars: Vec<(usize, char)> = code.char_indices().filter(|(_, c)| !c.is_whitespace()).collect();
    for &(at, c) in &chars {
        let end = at + c.len_utf8();
        slips.push(("a character left out", put(at, end, "")));
        slips.push(("a character twice", put(at, at, &c.to_string())));
        if let Some(next) = code[end..].chars().next() {
            slips.push(("two characters swapped", put(at, end + next.len_utf8(), &format!("{next}{c}"))));
            if !next.is_whitespace() {
                slips.push(("a blank put in", put(end, end, " ")));
            }
        }
        for row in ROWS {
            let Some(key) = row.find(c.to_ascii_lowercase()) else { continue };
            for near in [key.checked_sub(1), Some(key + 1)].into_iter().flatten().filter_map(|n| row.chars().nth(n)) {
                let near = if c.is_ascii_uppercase() { near.to_ascii_uppercase() } else { near };
                slips.push(("the key beside it", put(at, end, &near.to_string())));
            }
        }
        if matches!(c, ',' | '[' | ']' | '!' | '#' | '"' | '\'' | ':' | '(' | ')') {
            for other in [".", ";"] {
                slips.push(("a mark for another", put(at, end, other)));
            }
            // One place on, and one place back: over a word, or over one mark.
            let in_word = |c: char| c.is_alphanumeric() || c == '_';
            let after = code[end..].trim_start();
            let rest = after.trim_start_matches(in_word);
            let rest = if rest.len() < after.len() { rest } else { after.get(1..).unwrap_or("") };
            slips.push(("a mark moved", format!("{}{}{c}{rest}", &code[..at], &code[end..code.len() - rest.len()])));
            let before = code[..at].trim_end();
            let left = before.trim_end_matches(in_word);
            let left = if left.len() < before.len() { left } else { before.get(..before.len().max(1) - 1).unwrap_or("") };
            slips.push(("a mark moved", format!("{left}{c}{}{}", &code[left.len()..at], &code[end..])));
        }
    }
    let mut from = 0;
    while let Some(at) = code[from..].find(char::is_whitespace).map(|n| from + n) {
        let end = code.len() - code[at..].trim_start().len();
        if !code[..at].trim().is_empty() {
            slips.push(("a blank left out", put(at, end, "")));
        }
        from = end;
    }
    let commas: Vec<usize> = code.match_indices(',').map(|(at, _)| at).chain([code.len()]).collect();
    for pair in commas.windows(2) {
        slips.push(("an operand left out", put(pair[0], pair[1], "")));
    }
    let name = code.rfind(|c: char| c.is_whitespace()).filter(|_| commas.len() == 1);
    if let Some(first) = name.or_else(|| code[..commas[0]].rfind(char::is_whitespace)) {
        let end = (commas[0] + 1).min(code.len());
        slips.push(("an operand left out", put(first + 1, end, "")));
    }
    let part = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.');
    for (at, word) in code.split(|c| !part(c)).map(|word| (word.as_ptr() as usize - code.as_ptr() as usize, word)) {
        let end = at + word.len();
        let letter = word.chars().next().and_then(|c| "xwXWdsDS".find(c).map(|n| &"wxWXsdSD"[n..n + 1]));
        if let Some(letter) = letter.filter(|_| word.len() > 1 && word[1..].chars().all(|c| c.is_ascii_digit())) {
            slips.push(("the other width", put(at, at + 1, letter)));
        }
        if word.chars().any(|c| c.is_ascii_lowercase()) {
            slips.push(("capitals", put(at, end, &word.to_ascii_uppercase())));
            slips.push(("capitals", put(at, at + 1, &word[..1].to_ascii_uppercase())));
        }
    }
    slips.retain(|(_, line)| line != code);
    slips.sort();
    slips.dedup_by(|a, b| a.1 == b.1);
    slips
}

/// Whether two programs are one.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Same {
    /// Byte for byte.
    Image,
    /// What they print and how they end, for the same input.
    Run,
    No,
}

fn compare(meant: &str, followed: &str) -> Same {
    let host = HostTable::new();
    let (Ok(meant), Ok(followed)) = (assemble_hosted(meant, &host), assemble_hosted(followed, &host)) else { return Same::No };
    if (meant.entry_point, &meant.writes) == (followed.entry_point, &followed.writes) {
        return Same::Image;
    }
    let run = |image: &LinkedImage| {
        let mut cpu = Cpu::new();
        cpu.load_linked_image(image).expect("it loads");
        cpu.push_stdin(b"3\n4\n5\n");
        cpu.close_stdin();
        let end = cpu.run_until_break(300_000).map(|_| cpu.is_halted()).map_err(|e| e.to_string());
        (cpu.take_stdout(), end, cpu.exit_code)
    };
    if run(&meant) == run(&followed) { Same::Run } else { Same::No }
}

/// Every run of characters that can be a name.
fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !(c.is_alphanumeric() || c == '_')).filter(|word| !word.is_empty())
}

/// The name a line of code gives, and that line without what it does.
fn given(text: &str) -> Option<(&str, &str)> {
    let first = text.split([' ', '\t', ',']).next().unwrap_or("");
    if let Some((name, _)) = text.split_once(':').filter(|(name, _)| !name.contains([' ', '\t', '"', '('])) {
        return Some((name, &text[..=name.len()]));
    }
    if text.contains(".req") || text.split_once('=').is_some_and(|(name, _)| words(name).count() == 1 && !name.contains(['(', '"', '.'])) {
        return Some((words(text).next()?, text));
    }
    let gives = [".equ", ".set", ".global"].contains(&first) || text.starts_with("define(");
    gives.then(|| words(text).nth(1)).flatten().map(|name| (name, text))
}

fn is_section(code: &str) -> bool {
    [".text", ".data", ".bss", ".section"].iter().any(|section| code.trim_start().starts_with(section))
}

/// A long program as one line of it sees it, and where that line is then: the
/// other lines stay that give a name it uses, or a name spelt a little like
/// one, and two that use the name it gives. A record builds a program some
/// twenty times, and the longest here has 24,000 lines.
fn around(text: &str, line: usize, with_uses: bool) -> (String, usize) {
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() <= 150 {
        return (text.to_string(), line);
    }
    let like = |a: &str, b: &str| {
        let mut rest = b.to_lowercase().into_bytes();
        let mut has = |c: u8| rest.iter().position(|r| *r == c).map(|at| rest.swap_remove(at)).is_some();
        // One more than a record looks for: a short name is one letter away at most.
        let far = if a.len() <= 4 { 2 } else { 3 };
        a.len().abs_diff(b.len()) <= far && a.to_lowercase().bytes().filter(|c| !has(*c)).count() <= far
    };
    let codes: Vec<&str> = lines.iter().map(|line| code(line).trim()).collect();
    let own: Vec<&str> = words(codes[line - 1]).collect();
    let mut used: BTreeSet<&str> = own.iter().copied().chain(["main", "_start"]).collect();
    let mut kept = vec![""; lines.len()];
    if let Some((name, _)) = given(codes[line - 1]).filter(|_| with_uses) {
        for n in (0..lines.len()).filter(|n| n + 1 != line && words(codes[*n]).any(|word| word == name)).take(2) {
            kept[n] = codes[n];
            used.extend(words(codes[n]));
        }
    }
    loop {
        let before = used.len();
        for (kept, text) in kept.iter_mut().zip(&codes).filter(|(kept, text)| kept.is_empty() && !text.is_empty()) {
            if is_section(text) {
                *kept = text;
            } else if let Some((name, short)) = given(text) {
                if used.contains(name) || own.iter().any(|own| like(own, name)) {
                    *kept = short;
                    used.extend(words(short));
                }
            }
        }
        if used.len() == before {
            break;
        }
    }
    kept[line - 1] = lines[line - 1];
    // A section with nothing left in it goes too.
    let mut empty = true;
    for (n, text) in kept.iter_mut().enumerate().rev().filter(|(_, text)| !text.is_empty()) {
        if n + 1 != line && empty && is_section(text) {
            *text = "";
        } else {
            empty = is_section(text);
        }
    }
    let at = kept[..line].iter().filter(|text| !text.is_empty()).count();
    let mut kept: String = kept.iter().filter(|text| !text.is_empty()).map(|text| format!("{text}\n")).collect();
    kept.push_str("        .text\n        .balign 4\n        ret\n"); // a program has an instruction
    (kept, at)
}

/// How a record puts what to do.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Way {
    Fix,
    /// "write `...`", a line or several
    Told,
    /// "Did you mean `...`?" with one name and no fix
    Asked,
}

/// What the advice of a record makes of its line, done to the letter.
fn followed(source: &str, mistake: &Mistake) -> Option<(Way, String)> {
    if let Some(line) = mended(source, mistake) {
        return Some((Way::Fix, line));
    }
    if let Some((_, written)) = mistake.what.split_once("write `") {
        let mut written = written.split('`');
        let mut lines = vec![written.next()?];
        while written.next() == Some(", then ") {
            lines.extend(written.next());
        }
        let line = source.lines().nth(mistake.line.wrapping_sub(1)).unwrap_or("");
        let label = line.split_once(':').filter(|(label, _)| !label.contains([' ', '"'])).map_or("", |(label, _)| &line[..=label.len()]);
        return Some((Way::Told, format!("{label} {}", lines.join("\n"))));
    }
    let (name, after) = mistake.what.split_once("Did you mean `")?.1.split_once('`')?;
    let one = after.starts_with('?') || after.starts_with(", on line ");
    let asked = Mistake { fix: one.then(|| name.to_string()), ..mistake.clone() };
    Some((Way::Asked, mended(source, &asked)?))
}

/// The record of a program with line `n` as `typed`, followed: how it puts it,
/// what comes of it, and both in words. The first None is for a program that
/// builds, the second for a record that says nothing to do.
fn judge(text: &str, n: usize, typed: &str) -> Option<Option<(Way, Same, String)>> {
    let source = with_line(text, n, typed);
    let mistake = mistake::read(&source, &HostTable::new(), build(&source).err()?);
    Some(followed(&source, &mistake).map(|(way, now)| {
        let after = with_line(&source, mistake.line, &now);
        let same = compare(text, &after);
        let ends = if same == Same::No && build(&after).is_ok() { "another program" } else { "" };
        (way, same, format!("`{}` -> `{}` {ends}: {}", typed.trim(), now.trim(), mistake.what))
    }))
}

/// What came of the slips of one kind.
#[derive(Default)]
struct Tally {
    slips: usize,
    refused: usize,
    fixes: usize,
    told: usize,
    asked: usize,
    /// Fixes and advice that make another program.
    wrong: Vec<String>,
    /// Those that make one with other bytes that runs the same.
    alike: Vec<String>,
    /// Questions about another word than the right one.
    astray: Vec<String>,
}

/// Every slip `takes` lets through, on every distinct line of the programs.
fn tally(programs: &[(String, String)], takes: impl Fn(usize) -> bool + Sync) -> BTreeMap<&'static str, Tally> {
    let mut seen = BTreeSet::new();
    let mut places = Vec::new();
    for (name, text) in programs {
        let lines = (1..).zip(text.lines()).filter(|(_, line)| !code(line).is_empty() && seen.insert(code(line).trim()));
        places.extend(lines.map(|(n, line)| (name, text, n, line)));
    }
    let next = AtomicUsize::new(0);
    let work = || {
        let mut tallies: BTreeMap<&str, Tally> = BTreeMap::new();
        while let Some((name, whole, n, line)) = places.get(next.fetch_add(1, Ordering::Relaxed)) {
            let cut = [true, false].iter().map(|uses| around(whole, *n, *uses)).find(|(text, _)| build(text).is_ok());
            let Some((text, at)) = cut else {
                println!("left out, it needs more than the names of the other lines: {name}:{n}");
                continue;
            };
            for (_, (kind, typed)) in (n * 7..).zip(slips(code(line))).filter(|(at, _)| takes(*at)) {
                let one = tallies.entry(kind).or_default();
                one.slips += 1;
                let Some(told) = judge(&text, at, &typed) else { continue };
                one.refused += 1;
                let Some((way, mut same, mut words)) = told else { continue };
                if same != Same::Image && way != Way::Asked && text != **whole {
                    if let Some(Some(told)) = judge(whole, *n, &typed) {
                        (_, same, words) = told;
                    }
                }
                let words = format!("{name}:{n}: {words}");
                match way {
                    Way::Fix => one.fixes += 1,
                    Way::Told => one.told += 1,
                    Way::Asked => one.asked += 1,
                }
                match (way, same) {
                    (_, Same::Image) | (Way::Asked, Same::Run) => {}
                    (Way::Asked, _) => one.astray.push(words),
                    (_, Same::Run) => one.alike.push(words),
                    _ => one.wrong.push(words),
                }
            }
        }
        tallies
    };
    let threads = std::thread::available_parallelism().map_or(2, |n| n.get());
    let mut all: BTreeMap<&str, Tally> = BTreeMap::new();
    std::thread::scope(|scope| {
        let running: Vec<_> = (0..threads).map(|_| scope.spawn(work)).collect();
        for (kind, one) in running.into_iter().flat_map(|thread| thread.join().expect("no panic")) {
            let sum = all.entry(kind).or_default();
            sum.slips += one.slips;
            sum.refused += one.refused;
            sum.fixes += one.fixes;
            sum.told += one.told;
            sum.asked += one.asked;
            sum.wrong.extend(one.wrong);
            sum.alike.extend(one.alike);
            sum.astray.extend(one.astray);
        }
    });
    all
}

/// One slip in so many goes into the suite, from programs of a common length.
const PART: usize = 29;

fn shipped() -> Vec<(String, String)> {
    let web = Path::new(env!("CARGO_MANIFEST_DIR")).join("../web");
    let folders = ["public/examples/cpsc355", "lib/test/content/exercise-solutions"];
    folders.iter().flat_map(|folder| programs(&web.join(folder))).collect()
}

/// A program that is right, one slip, and the advice followed to the letter:
/// what comes out is the program that was right. One with other bytes that
/// runs the same is right by chance.
#[test]
fn advice_followed_to_the_letter_gives_the_program_back() {
    let mut programs = shipped();
    programs.retain(|(_, text)| text.lines().count() <= 150);
    assert!(programs.len() > 80, "{} programs", programs.len());
    let tallies = tally(&programs, |at| at.is_multiple_of(PART));
    let wrong: Vec<_> = tallies.values().flat_map(|one| one.wrong.iter().chain(&one.alike)).cloned().collect();
    assert!(wrong.is_empty(), "{} wrong:\n{}", wrong.len(), wrong.join("\n"));
    let fixes: usize = tallies.values().map(|one| one.fixes).sum();
    assert!(fixes > 300, "only {fixes} fixes");
}

/// The same for every slip on every line. SLIPS names one more folder of
/// programs, since the site's lessons keep theirs inside JSON. PART=10 takes
/// every tenth slip, from the first or from the one FROM names.
#[test]
#[ignore = "takes three minutes, and half an hour with SLIPS: run it after a change to what a fix is"]
fn no_slip_on_any_line_gets_advice_that_leads_elsewhere() {
    let mut programs_of = shipped();
    if let Some(folder) = std::env::var_os("SLIPS") {
        programs_of.extend(programs(Path::new(&folder)));
    }
    let number = |name: &str, or: usize| std::env::var(name).map_or(or, |n| n.parse().expect("a number"));
    let (part, from) = (number("PART", 1), number("FROM", 0));
    let mut wrong = 0;
    for (kind, one) in tally(&programs_of, |at| at % part == from) {
        let Tally { slips, refused, fixes, told, asked, .. } = one;
        println!("{kind}: {slips} slips, {refused} refused, {fixes} fixes, {told} told what to write, {} wrong", one.wrong.len());
        println!("{kind}: {asked} asked, {} astray", one.astray.len());
        for (what, lines) in [("wrong", &one.wrong), ("alike", &one.alike), ("astray", &one.astray)] {
            lines.iter().for_each(|line| println!("    {what} {line}"));
        }
        wrong += one.wrong.len() + one.alike.len();
    }
    assert_eq!(wrong, 0);
}
