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
//! them in its place, and the ones it is refused for are taken out, until it
//! is refused for none. A program the server takes is built once.
//!
//! A text may be refused only for one that is a comment in the end: `ret`
//! below `; b nowhere ; .data` stands under `.data` as long as nothing has
//! refused the branch. It is then put back and built again.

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

/// How much source is built again to find the comments of a program that is
/// refused as it stands, in bytes, and how often.
const BUDGET: usize = 2 * 1024 * 1024;
const ROUNDS: u32 = 60;

#[derive(Clone, Copy, PartialEq)]
enum State {
    In,
    /// A text that could be nothing else, or that stands behind one.
    Comment,
    /// One that a build refused, or behind one.
    Refused,
    /// A refused line that is no comment, without its statement and then
    /// without its labels too. What follows a `;` elsewhere is still told.
    LabelsOnly,
    Out,
}

/// A statement of the program.
#[derive(Clone)]
struct Row {
    /// The line of m4's output it is on, from 0, and its place there.
    line: usize,
    range: Range<usize>,
    /// How many `;` the line has before it.
    nth: usize,
    state: State,
    /// The rounds that built it, a bit for each, and the last that refused it.
    built: u64,
    refused: u32,
}

impl Row {
    fn text<'a>(&self, lines: &[&'a str]) -> &'a str {
        &lines[self.line][self.range.clone()]
    }

    /// Whether the page draws it as a comment.
    fn is_note(&self) -> bool {
        matches!(self.state, State::Comment | State::Refused)
    }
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
/// takes to tell the comments. `build` keeps what it makes. `to_the_end` goes
/// on past a refused line, for a program whose notes are told as it is typed.
pub fn settle(
    mut program: Expanded,
    source: &str,
    to_the_end: bool,
    build: &mut dyn FnMut(&Expanded) -> Result<(), Refusals>,
) -> Settled {
    if !has_tails(&program.text) {
        let refusal = build(&program).err().and_then(|Refusals(refusals)| refusals.into_iter().next());
        let refusal = refusal.map(|e| e.in_the_editor(&program.line_map));
        return Settled { program, places: Vec::new(), semicolons: Vec::new(), refusal };
    }
    let written = std::mem::take(&mut program.text);
    let lines: Vec<&str> = written.lines().collect();
    let mut rows = cut(&lines);
    let starts: Vec<usize> = program.file_starts.iter().map(|start| rows.partition_point(|row| row.line + 1 < *start) + 1).collect();
    program.file_starts = starts;
    program.line_map = rows.iter().map(|row| editor_line(&program.line_map, row.line + 1)).collect();
    program.tails = rows.iter().map(|row| row.nth > 0).collect();
    // The refusals of lines that are no comment, and all that is known of the
    // program as it stood when nothing after a `;` was refused.
    let mut hard: Vec<(Option<usize>, EmuError)> = Vec::new();
    let mut settled = None;
    let mut left = BUDGET;
    for round in 0.. {
        program.text = text_of(&rows, &lines);
        program.blank_after_end();
        let refusals = build(&program).err().map_or(Vec::new(), |Refusals(refusals)| refusals);
        left = left.saturating_sub(program.text.len());
        let last = round + 1 >= ROUNDS || left == 0;
        rows.iter_mut().filter(|row| row.state == State::In).for_each(|row| row.built |= 1 << round.min(ROUNDS));
        let at = |error: &EmuError| error.line().and_then(|line| line.checked_sub(1)).filter(|at| *at < rows.len());
        let found: Vec<Option<usize>> = refusals.iter().map(at).collect();
        let mut told = false;
        for at in found.iter().copied().flatten().filter(|at| program.tails[*at]) {
            // One that stands behind another refused one went with it.
            if rows[at].state == State::In {
                to_comment(&mut rows, at, round);
                told = true;
            }
        }
        if told {
            if last {
                match settled.take() {
                    Some(known) => (rows, hard) = known,
                    // The server refuses the program, so nothing here is owed to it.
                    None => rows.iter_mut().filter(|row| row.nth > 0).for_each(|row| row.state = State::Refused),
                }
            }
            continue;
        }
        let clean = refusals.is_empty();
        hard.extend(found.iter().copied().zip(refusals));
        // A text that is not refused yet may be what the line is refused for.
        let open = rows.iter().zip(&program.tails).any(|(row, tail)| *tail && row.state == State::In && (to_the_end || bears(row.text(&lines))));
        if !last && !clean && open && found.iter().all(Option::is_some) {
            for at in found.into_iter().flatten() {
                let row = &mut rows[at];
                (row.state, row.refused) = (if row.state == State::In { State::LabelsOnly } else { State::Out }, round);
            }
            continue;
        }
        if last {
            break;
        }
        let known = (rows.clone(), hard.clone());
        if !put_back(&mut rows, &lines, round + 1) {
            break;
        }
        settled = Some(known);
        hard.retain(|(at, _)| at.is_some_and(|at| rows[at].state != State::In));
    }
    let refusal = hard.into_iter().next().map(|(_, error)| error);
    if refusal.is_some() {
        // The lint reads the refused lines too.
        rows.iter_mut().filter(|row| !row.is_note()).for_each(|row| row.state = State::In);
        program.text = text_of(&rows, &lines);
        program.blank_after_end();
    }
    program.assignments = m4::assignments(&program.text);
    let places = places(&rows, &lines, &program.line_map, source);
    let semicolons = tell(&rows, &places, &program, source);
    Settled { refusal: refusal.map(|e| e.in_the_editor(&program.line_map)), places, semicolons, program }
}

/// Whether any line has a `;` that ends a statement.
fn has_tails(text: &str) -> bool {
    text.contains(';') && text.lines().any(|line| !m4::before_tail(line).1.is_empty())
}

/// The statements of a program in their order, with a comment wherever a text
/// after a `;` cannot be anything else.
fn cut(lines: &[&str]) -> Vec<Row> {
    let mut rows = Vec::with_capacity(lines.len());
    for (line, text) in lines.iter().enumerate() {
        let mut comment = false;
        for (nth, range) in m4::statements(text).enumerate() {
            if nth == 0 || !text[range.clone()].trim().is_empty() {
                comment |= nth > 0 && !may_start(&text[range.clone()]);
                rows.push(Row { line, range, nth, state: if comment { State::Comment } else { State::In }, built: 0, refused: 0 });
            }
        }
    }
    rows
}

/// Whether a text could be a statement by its first word and its marks. Most
/// notes could not, and this spares the program a build for each of them.
pub(crate) fn may_start(text: &str) -> bool {
    let is_word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$');
    let mut rest = text.trim();
    loop {
        let (word, after) = rest.split_at(rest.find(|c| !is_word(c)).unwrap_or(rest.len()));
        let after = after.trim_start();
        match after.strip_prefix(':') {
            Some(next) if !word.is_empty() => rest = next.trim_start(),
            _ => {
                let opens = rest.is_empty()
                    || word.starts_with('.')
                    || crate::assembler::is_mnemonic(word)
                    || !word.is_empty() && (after.starts_with('=') || after.to_ascii_lowercase().starts_with(".req"));
                return opens && (parser::reads(rest) || names_a_near_label(rest));
            }
        }
    }
}

/// Whether a text has a `1b` or a `1f` in it, which only the program around
/// it can give a meaning.
fn names_a_near_label(text: &str) -> bool {
    text.split(|c: char| !c.is_ascii_alphanumeric()).any(|word| {
        let digits = word.trim_end_matches(['b', 'f']);
        word.len() == digits.len() + 1 && digits.bytes().all(|c| c.is_ascii_digit())
    })
}

/// What a row refuses is a comment from there to the end of its line.
fn to_comment(rows: &mut [Row], at: usize, round: u32) {
    rows[at].refused = round;
    on_from(rows, at).iter_mut().for_each(|row| row.state = State::Refused);
}

/// A row and those behind it on its line that could be statements.
fn on_from(rows: &mut [Row], at: usize) -> &mut [Row] {
    let line = rows[at].line;
    let count = rows[at..].iter().take_while(|row| row.line == line && row.state != State::Comment).count();
    &mut rows[at..at + count]
}

/// Whether other lines may read a statement another way for it: it is a
/// directive, or gives a name.
fn bears(text: &str) -> bool {
    m4::after_labels(text).starts_with('.') || !gives(text).is_empty()
}

fn words(text: &str) -> impl Iterator<Item = &str> {
    text.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$'))).filter(|word| !word.is_empty())
}

/// The names a statement gives: its labels, and `x` of `x = 1`, `x .req x0`
/// and `.equ x, 1`.
fn gives(text: &str) -> Vec<&str> {
    let rest = m4::after_labels(text);
    let mut names: Vec<&str> = words(&text[..text.len() - rest.len()]).collect();
    let name = words(rest).nth(usize::from(rest.starts_with('.'))).unwrap_or("");
    let after = rest.strip_prefix(name).unwrap_or(rest).trim_start().to_ascii_lowercase();
    if !name.is_empty() && (rest.starts_with('.') || after.starts_with('=') || after.starts_with(".req")) {
        names.push(name);
    }
    names
}

/// Put back what was refused beside statements that do not stand as they did
/// then, and say whether there was any. One that others are read by goes
/// alone, so that no two of them are out and in by turns.
fn put_back(rows: &mut [Row], lines: &[&str], rounds: u32) -> bool {
    let every = (1 << rounds) - 1;
    // The rounds in which a row stood another way than now.
    let changed = |row: &Row| row.built ^ if row.state == State::In { every } else { 0 };
    let in_rounds = |set: u64| (0..rounds).filter(move |round| set >> round & 1 == 1);
    // By round: the first such directive, and how many give each name.
    let mut directive = vec![usize::MAX; rounds as usize];
    let mut given: HashMap<(&str, u32), usize> = HashMap::new();
    for (at, row) in rows.iter().enumerate().filter(|(_, row)| changed(row) != 0) {
        let text = row.text(lines);
        for round in in_rounds(changed(row)) {
            if m4::after_labels(text).starts_with('.') {
                directive[round as usize] = directive[round as usize].min(at);
            }
            gives(text).into_iter().for_each(|name| *given.entry((name, round)).or_default() += 1);
        }
    }
    let is_first = |at: usize| at == 0 || rows[at - 1].line != rows[at].line || rows[at - 1].state != State::Refused;
    let refused = |at: usize| match rows[at].state {
        State::Refused => is_first(at),
        State::LabelsOnly | State::Out => true,
        _ => false,
    };
    let stood_otherwise = |at: usize| {
        let round = rows[at].refused;
        // What stands behind it on its line goes out and comes back with it.
        let own = |name: &str| {
            let behind = rows[at..].iter().take_while(|row| row.line == rows[at].line);
            behind.filter(|row| changed(row) >> round & 1 == 1).flat_map(|row| gives(row.text(lines))).filter(|own| *own == name).count()
        };
        directive[round as usize] < at
            || words(rows[at].text(lines)).any(|word| given.get(&(word, round)).is_some_and(|count| *count > own(word)))
    };
    let mut again: Vec<usize> = (0..rows.len()).filter(|at| refused(*at) && stood_otherwise(*at)).collect();
    let bears_on_none = |at: &usize| {
        let line = rows[*at].line;
        !rows[*at..].iter().take_while(|row| row.line == line).any(|row| bears(row.text(lines)))
    };
    if again.iter().any(bears_on_none) {
        again.retain(bears_on_none);
    } else {
        again.truncate(1);
    }
    for at in &again {
        on_from(rows, *at).iter_mut().for_each(|row| row.state = State::In);
    }
    !again.is_empty()
}

fn text_of(rows: &[Row], lines: &[&str]) -> String {
    let mut text = String::with_capacity(lines.iter().map(|line| line.len() + 1).sum());
    for row in rows {
        let statement = row.text(lines);
        text.push_str(match row.state {
            State::In => statement,
            State::LabelsOnly => &statement[..statement.len() - m4::after_labels(statement).len()],
            State::Comment | State::Refused | State::Out => "",
        });
        text.push('\n');
    }
    text.pop();
    text
}

/// What the page is told: of each of the editor's lines the first `;` that
/// starts a statement, and the one that opens a comment.
fn tell(rows: &[Row], places: &[Option<Range<usize>>], program: &Expanded, source: &str) -> Vec<Semicolon> {
    let source: Vec<&str> = source.lines().collect();
    let mut told: Vec<Semicolon> = Vec::new();
    let mut ended = false;
    for (at, (row, text)) in rows.iter().zip(program.text.split('\n')).enumerate() {
        let runs = !row.is_note();
        // Nothing reads a file further than its `.end`.
        ended &= program.file_starts.binary_search(&(at + 1)).is_err();
        let below = ended;
        ended |= m4::opens_with(text, ".end");
        if row.nth == 0 || below {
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
/// One with fewer or more of them than m4 wrote for it has some from a macro,
/// and no places.
fn places(rows: &[Row], lines: &[&str], line_map: &[usize], source: &str) -> Vec<Option<Range<usize>>> {
    let bare = m4::strip_block_comments(source, true).unwrap_or_default();
    let bare: Vec<&str> = bare.lines().map(m4::strip_comment).collect();
    let mut places = vec![None; rows.len()];
    let mut from = 0;
    while from < rows.len() {
        let end = from + line_map[from..].iter().take_while(|line| **line == line_map[from]).count();
        let here: Vec<Range<usize>> = m4::statements(bare.get(line_map[from] - 1).copied().unwrap_or("")).collect();
        // The `;` that m4 wrote on the lines before each row's own.
        let mut before = 0;
        let mut nth = Vec::with_capacity(end - from);
        for at in from..end {
            if at > from && rows[at].line != rows[at - 1].line {
                before += m4::statements(lines[rows[at - 1].line]).count() - 1;
            }
            nth.push(before + rows[at].nth);
        }
        if here.len() > 1 && before + m4::statements(lines[rows[end - 1].line]).count() == here.len() {
            for (at, nth) in (from..end).zip(nth) {
                places[at] = Some(here[nth].clone());
            }
        }
        from = end;
    }
    places
}
