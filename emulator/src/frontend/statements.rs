//! What a `;` is. This is the one place that says it.
//!
//! In GAS a `;` ends a statement, and what follows it on the line is another
//! one. In many other assemblers it opens a comment, and notes are written
//! after it out of habit. So a program runs here as it runs on the server,
//! and a note there does not stop one:
//!
//! - m4 comes first, and a `;` is text to it: names after one expand, and a
//!   macro's body or an argument can hold one. Then the comments go. What
//!   is said below is about the lines m4 writes.
//! - A `;` in a string or a character is a part of it. One with nothing
//!   after it, or only a comment, does nothing.
//! - A text after a `;` is a statement when GAS and ld take it where it
//!   stands, whatever it was meant to be: `; ret`, `; b done` with a line
//!   `done:` in the program, `; count = 0`, `; done:`.
//! - Any other text after a `;` is a comment, and so is the rest of its
//!   line. The server refuses the line, unless the text is an instruction or
//!   a directive that the playground does not have.
//! - The text before the first `;` is never a comment.
//!
//! Whether a text is taken turns on the whole program: on the names in it,
//! and on the other texts after a `;`. So the program is built with each of
//! them in its place (`settle`). The texts that a build refuses are comments
//! from there on, all of them together, and the program is built again, until
//! a build refuses none. A program the server takes is built once. No text
//! comes back, so there are never more of these builds than texts, and the
//! order of the lines does not change which texts run.
//!
//! That makes a comment of a text too that was refused only beside another
//! one, such as `; j = 5 * i` below `; i = a * b`. The server refuses that
//! program, so nothing it runs is lost.
//!
//! Two lines may give one name meanings that do not go together: a label at
//! two places, a label and a number, or `n == 1` and any other value. One of
//! them goes by this rule (`contradictions`), whichever stands first: a text
//! after a `;` gives way to a line's first statement, and `==`, which in a
//! note asks a question, to `=` and to a label. Of texts that are alike in
//! this all go.

use std::collections::HashMap;
use std::ops::Range;

use super::m4::{self, Expanded};
use super::parser;
use crate::errors::{editor_line, EmuError};

/// What came of the text after a `;`, for the page: from `column` of the
/// editor's `line` on, the line holds more statements (`runs`) or a comment.
/// The column counts from 1 in UTF-16 units, and is 0 when a macro wrote the
/// `;`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Semicolon {
    pub line: usize,
    pub column: usize,
    pub runs: bool,
}

impl Semicolon {
    /// The line up to it, or up to its first `;` when a macro wrote this one.
    pub fn before<'a>(&self, line: &'a str) -> &'a str {
        let Some(mut units) = self.column.checked_sub(1) else { return m4::before_tail(line).0 };
        let end = line.char_indices().find(|(_, c)| {
            let here = units == 0;
            units = units.saturating_sub(c.len_utf16());
            here
        });
        &line[..end.map_or(line.len(), |(at, _)| at)]
    }
}

/// The lines a build refuses a program for, the one to tell first.
pub struct Refusals(pub Vec<EmuError>);

impl From<EmuError> for Refusals {
    fn from(error: EmuError) -> Self {
        Refusals(vec![error])
    }
}

/// How often a program may be built, and how many bytes of source in all,
/// before it is refused. The texts of a real one are told in a few builds.
/// It takes both, so a long program has its builds too.
const BUILDS: usize = 16;
const BUDGET: usize = 8 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq)]
enum State {
    In,
    /// A text after a `;` that a build refused, that could be nothing else,
    /// or that stands behind one.
    Comment,
    /// A refused line that is no comment, without its statement and then
    /// without its labels too, so that the texts after a `;` are still told.
    LabelsOnly,
    Out,
}

/// A statement of the program.
struct Row<'a> {
    text: &'a str,
    /// The line of m4's output it is on, from 0.
    line: usize,
    /// How many `;` m4 wrote before it for the editor's line.
    nth: usize,
    is_tail: bool,
    state: State,
}

/// A program cut at its `;`.
pub struct Settled {
    /// It with every statement on a line of its own, and no comments.
    pub program: Expanded,
    /// Where each of its lines stands on the editor's line, in bytes, for a
    /// line with a `;` that no macro wrote.
    pub places: Vec<Option<Range<usize>>>,
    pub semicolons: Vec<Semicolon>,
    /// The refusal of a line that is no comment.
    pub refusal: Option<EmuError>,
}

/// Build a program with every statement on a line of its own, as often as it
/// takes to tell the comments. `build` keeps what it makes, and refuses all
/// the lines it can tell at once.
pub fn settle(mut program: Expanded, source: &str, build: &mut dyn FnMut(&Expanded) -> Result<(), Refusals>) -> Settled {
    if !has_tails(&program.text) {
        let refusal = build(&program).err().and_then(|Refusals(refusals)| refusals.into_iter().next());
        let refusal = refusal.map(|e| e.in_the_editor(&program.line_map));
        return Settled { program, places: Vec::new(), semicolons: Vec::new(), refusal };
    }
    let written = std::mem::take(&mut program.text);
    let mut rows: Vec<Row> = Vec::new();
    let (mut starts, mut line_map) = (Vec::new(), Vec::new());
    // How many `;` m4 wrote for each of the editor's lines.
    let mut semicolons = vec![0; source.lines().count().max(written.lines().count()) + 1];
    for (line, text) in written.lines().enumerate() {
        if program.file_starts.contains(&(line + 1)) {
            starts.push(rows.len() + 1);
        }
        let editor = editor_line(&program.line_map, line + 1);
        let mut state = State::In;
        for (nth, range) in m4::statements(text).into_iter().enumerate() {
            let text = &text[range];
            semicolons[editor] += usize::from(nth > 0);
            if nth > 0 && m4::trim_blanks(text).is_empty() {
                continue;
            }
            // Behind a comment there is nothing else.
            if nth > 0 && state == State::In && !may_start(text) {
                state = State::Comment;
            }
            rows.push(Row { text, line, nth: semicolons[editor], is_tail: nth > 0, state });
            line_map.push(editor);
        }
    }
    program.file_starts = starts;
    program.line_map = line_map;
    program.tails = rows.iter().map(|row| row.is_tail).collect();
    // What the program is refused for with all its lines, and whether some
    // of them are out.
    let mut refusal = None;
    let mut aside = false;
    let (mut builds, mut built) = (0, 0);
    loop {
        write(&mut program, &rows);
        let refusals = build(&program).err().map_or(Vec::new(), |Refusals(refusals)| refusals);
        (builds, built) = (builds + 1, built + program.text.len());
        // Not every refusal is of a line.
        let found: Vec<usize> = refusals.iter().map(|e| e.line().unwrap_or(0).wrapping_sub(1)).collect();
        if !aside {
            refusal = refusals.into_iter().next();
        }
        // The texts it refuses, each with the rest of its line.
        let mut again = false;
        for &at in &found {
            if rows.get(at).is_some_and(|row| row.is_tail) {
                again = true;
                let line = rows[at].line;
                rows[at..].iter_mut().take_while(|row| row.line == line).for_each(|row| row.state = State::Comment);
            }
        }
        if again {
            // A line may have been refused only for one of those texts.
            all_in(&mut rows);
            aside = false;
        } else if rows.iter().any(|row| row.is_tail && row.state == State::In) {
            // One that is not refused yet may be what the line is refused for.
            for at in found {
                if let Some(Row { state: state @ (State::In | State::LabelsOnly), .. }) = rows.get_mut(at) {
                    *state = if *state == State::In { State::LabelsOnly } else { State::Out };
                    (again, aside) = (true, true);
                }
            }
        }
        if !again {
            break;
        }
        if builds >= BUILDS && built >= BUDGET {
            if !aside {
                refusal = Some(EmuError::AssemblyError {
                    line: rows.iter().take_while(|row| !row.is_tail).count() + 1,
                    message: "too many of the texts after a `;` turn on each other: a comment starts with `//`".to_string(),
                });
            }
            rows.iter_mut().filter(|row| row.is_tail).for_each(|row| row.state = State::Comment);
            break;
        }
    }
    if refusal.is_some() {
        // The lint reads the refused lines too.
        all_in(&mut rows);
        write(&mut program, &rows);
    }
    program.assignments = m4::assignments(&program.text);
    let places = places(&rows, &semicolons, &program.line_map, source);
    let semicolons = tell(&rows, &places, &program, source);
    Settled { refusal: refusal.map(|e| e.in_the_editor(&program.line_map)), places, semicolons, program }
}

/// Put the lines back that were refused and are no comment.
fn all_in(rows: &mut [Row]) {
    rows.iter_mut().filter(|row| row.state != State::Comment).for_each(|row| row.state = State::In);
}

/// The program with each of its statements on a line of its own.
fn write(program: &mut Expanded, rows: &[Row]) {
    program.text.clear();
    for Row { text, state, .. } in rows {
        program.text.push_str(match state {
            State::In => text,
            State::LabelsOnly => &text[..text.len() - m4::after_labels(text).len()],
            State::Comment | State::Out => "",
        });
        program.text.push('\n');
    }
    program.text.pop();
    program.blank_after_end();
}

/// What a line gives a name. A label carries its place, and a number the file
/// it counts in.
#[derive(Clone, Copy, PartialEq)]
pub enum Meaning {
    Label(u64),
    Number(usize),
    /// `n == 1`, which no other line may change.
    ForGood(usize),
}
use Meaning::{ForGood, Label, Number};

/// A line that gives a name a meaning.
#[derive(Clone, Copy)]
pub struct Given<'a> {
    pub name: &'a str,
    pub meaning: Meaning,
    pub line: usize,
}

impl Given<'_> {
    /// Whether another line may give the name its meaning too.
    fn goes_with(&self, other: &Given) -> bool {
        match (self.meaning, other.meaning) {
            // GAS takes a label twice at one place.
            (Label(a), Label(b)) => a == b,
            (Number(_), Number(_)) => true,
            (Number(a) | ForGood(a), Number(b) | ForGood(b)) => a != b || self.line == other.line,
            _ => false,
        }
    }
}

/// Refuse the lines that lose a name to another line, by the rule above.
/// `tails` says whether a line came after a `;`. Of two lines that did not,
/// only `==` is looked at here.
pub fn contradictions(tails: &[bool], given: &[Given]) -> Result<(), Refusals> {
    // The lines of a higher rank give way.
    let rank = |one: &Given| match one.meaning {
        _ if tails.get(one.line.wrapping_sub(1)) != Some(&true) => 0,
        ForGood(_) => 2,
        _ => 1,
    };
    // By name, enough of its lines to compare each with: of those that are
    // alike the first, and one that does not go with that.
    let mut kept: HashMap<&str, Vec<Given>> = HashMap::new();
    for one in given {
        let kept = kept.entry(one.name).or_default();
        let mut alike = kept.iter().filter(|other| {
            rank(one) == rank(other) && (one.meaning == other.meaning || matches!((one.meaning, other.meaning), (Label(_), Label(_))))
        });
        if alike.next().is_none_or(|first| !first.goes_with(one) && alike.next().is_none()) {
            kept.push(*one);
        }
    }
    let loses = |one: &Given, up_to: u8| {
        kept[one.name].iter().any(|other| {
            let is_told = match rank(one) {
                0 => rank(other) == 0 && other.line < one.line && [one, other].iter().any(|line| matches!(line.meaning, ForGood(_))),
                own => rank(other) <= own.min(up_to),
            };
            is_told && !one.goes_with(other)
        })
    };
    let mut refusals = Vec::new();
    for one in given {
        // What gives way to a better one is out before two alike are looked at.
        let up_to = (0..2).find(|up_to| kept[one.name].iter().any(|other| loses(other, *up_to)));
        if loses(one, up_to.unwrap_or(2)) {
            let message = format!(
                "symbol `{}' is already defined\n`==` gives a name its one value: write `=` to give it another further down",
                one.name
            );
            refusals.push(EmuError::AssemblyError { line: one.line, message });
        }
    }
    if refusals.is_empty() { Ok(()) } else { Err(Refusals(refusals)) }
}

/// Whether any line has a `;` that ends a statement.
fn has_tails(text: &str) -> bool {
    text.contains(';') && text.lines().any(|line| !m4::before_tail(line).1.is_empty())
}

/// Whether a text could be a statement by its first word and its marks. Most
/// notes could not, and this spares the program a build for each of them.
pub(crate) fn may_start(text: &str) -> bool {
    let is_word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$');
    let mut rest = m4::trim_blanks(text);
    let (word, after) = loop {
        let (word, after) = rest.split_at(rest.find(|c| !is_word(c)).unwrap_or(rest.len()));
        let after = after.trim_start();
        match after.strip_prefix(':') {
            // A label, `1:` too.
            Some(next) if !word.is_empty() => rest = next.trim_start(),
            _ => break (word, after),
        }
    };
    let sets = !word.is_empty() && (after.starts_with('=') || after.to_ascii_lowercase().starts_with(".req"));
    let opens = rest.is_empty() || word.starts_with('.') || crate::assembler::is_mnemonic(word) || sets;
    // Only the program around it can give a `1b` a meaning.
    let is_near_label = |word: &str| {
        word.strip_suffix(['b', 'f']).is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit()))
    };
    opens && (parser::reads(rest) || rest.split(|c| !is_word(c)).any(is_near_label))
}

/// What the page is told: of each of the editor's lines the first `;` that
/// starts a statement, and the one that opens a comment.
fn tell(rows: &[Row], places: &[Option<Range<usize>>], program: &Expanded, source: &str) -> Vec<Semicolon> {
    let source: Vec<&str> = source.lines().collect();
    let mut told: Vec<Semicolon> = Vec::new();
    let mut ended = false;
    for (at, (row, text)) in rows.iter().zip(program.text.split('\n')).enumerate() {
        let runs = row.state != State::Comment;
        // Nothing reads a file further than its `.end`.
        ended &= program.file_starts.binary_search(&(at + 1)).is_err();
        let below = ended;
        ended |= m4::opens_with(text, ".end");
        if !row.is_tail || below {
            continue;
        }
        let line = program.line_map[at];
        if told.iter().rev().take_while(|one| one.line == line).any(|one| one.runs == runs) {
            continue;
        }
        let column = places[at].as_ref().map_or(0, |place| source[line - 1][..place.start].encode_utf16().count());
        told.push(Semicolon { line, column, runs });
    }
    told
}

/// Where each row's text stands on the editor's line, for a line with a `;`.
/// One with fewer or more of them than m4 wrote for it (`semicolons`) has some
/// from a macro, and no places.
fn places(rows: &[Row], semicolons: &[usize], line_map: &[usize], source: &str) -> Vec<Option<Range<usize>>> {
    let bare = m4::strip_block_comments(source, true).unwrap_or_default();
    let bare: Vec<&str> = bare.lines().collect();
    let mut places = Vec::with_capacity(rows.len());
    // The editor's line the last row was on, and its statements.
    let (mut of, mut here) = (0, Vec::new());
    for (row, &line) in rows.iter().zip(line_map) {
        if of != line {
            (of, here) = (line, m4::statements(m4::strip_comment(bare.get(line - 1).copied().unwrap_or(""))));
        }
        let is_whole = here.len() > 1 && here.len() == semicolons[line] + 1;
        places.push(if is_whole { here.get(row.nth).cloned() } else { None });
    }
    places
}
