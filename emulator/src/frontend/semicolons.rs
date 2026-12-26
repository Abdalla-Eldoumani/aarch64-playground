//! The text after a `;`. The playground reads it as a comment
//! (`m4::strip_comment`), and GNU as as another statement, so the page warns
//! of each one. as reads what m4 wrote, and so does this: a macro's body can
//! bring a `;`, or put nothing in the place of the name behind one.

use std::ops::Range;

use super::m4::{self, opens_with, starts_file};
use super::m4_gnu;
use crate::errors::EmuError;

/// A line, from 0, and where its text stands in the source, from the `;` on.
type Text = (usize, Range<usize>);

/// Every line of `source` where GNU as finds something after a `;` other than
/// blanks, a comment or another `;`.
fn texts(source: &str) -> Vec<Text> {
    let bytes = source.as_bytes();
    let next = |at: usize| bytes.get(at).copied().unwrap_or(b'\n');
    let mut found: Vec<Text> = Vec::new();
    // The line, the `;` its text is behind, and the text's end or 0.
    let (mut line, mut semicolon, mut end) = (0, None, 0);
    // The last byte that is no blank or comment.
    let mut last = b'\n';
    // The `"` of an open string, the `*` of an open comment, or neither.
    let mut inside = 0;
    let mut ended = false;
    let mut at = 0;
    while at <= bytes.len() {
        let (from, c) = (at, next(at));
        at += 1;
        if c == b'\n' {
            if let (Some(semicolon), 1..) = (semicolon, end) {
                found.push((line, semicolon..end));
            }
            (line, semicolon, end) = (line + 1, None, 0);
            // A statement goes on past a comment of several lines.
            if inside == 0 {
                last = c;
            }
            continue;
        }
        match c {
            _ if inside == b'*' => {
                if c == b'*' && next(at) == b'/' {
                    (inside, at) = (0, at + 1);
                }
                continue;
            }
            b'"' => inside ^= c,
            b'\\' if inside == b'"' => at += usize::from(next(at) != b'\n'),
            _ if inside == b'"' => {}
            b' ' | b'\t' | b'\r' | b'\x0c' => continue,
            b'/' if next(at) == b'*' => {
                (inside, at) = (b'*', at + 1);
                continue;
            }
            b'/' | b'#' if if c == b'/' { next(at) == c } else { matches!(last, b'\n' | b';' | b':') } => {
                while next(at) != b'\n' {
                    at += 1;
                }
                ended &= !starts_file(&source[from..at]);
                continue;
            }
            // One character follows a `'`, and a closing `'` may.
            b'\'' => {
                at += usize::from(next(at) == b'\\');
                at += usize::from(next(at) != b'\n');
                at += usize::from(next(at) == b'\'');
            }
            _ => {}
        }
        // GNU as reads a file no further than its `.end`.
        ended |= inside == 0 && matches!(last, b'\n' | b';') && opens_with(&source[from..], ".end");
        last = c;
        if c != b';' || inside != 0 {
            if semicolon.is_some() && !ended {
                end = at;
            }
        } else if end == 0 {
            semicolon = Some(from);
        }
    }
    found
}

/// A program that holds a `;` as m4 writes it, and the editor line of each of
/// its lines.
/// shortcut: one that `m4_gnu` refuses is read as it is written; revisit when it
/// runs more of m4. It refuses a part of m4 the playground does not have, macros
/// that never end or pass a limit (`define(fp, x29)` in two files makes x29 stand
/// for itself), an open quote, comment or call, and a NUL.
fn after_m4(source: &str) -> (String, Vec<usize>) {
    if !source.contains(';') {
        return Default::default();
    }
    match m4_gnu::scan(source) {
        Ok(scan) => (scan.text, scan.lines),
        Err(_) => (source.to_string(), Vec::new()),
    }
}

/// The editor lines, from 1, that have a text after a `;` for as. One that a
/// macro writes is on the line that uses the macro.
pub fn semicolons(source: &str) -> Vec<u32> {
    let (text, lines) = after_m4(source);
    let mut found = Vec::new();
    for (at, _) in texts(&text) {
        let line = lines.get(at).map_or(at + 1, |line| *line) as u32;
        if found.last() != Some(&line) {
            found.push(line);
        }
    }
    found
}

/// What `m4 prog.asm` prints: the program without its comments, but for the
/// texts after a `;`, which gcc warns of when it builds that file.
pub fn m4_text(source: &str) -> Result<String, EmuError> {
    let expanded = m4::expand(source)?;
    let (text, _) = after_m4(source);
    let texts = texts(&text);
    let mut out = String::new();
    let mut told = 0;
    for (at, line) in expanded.text.split('\n').enumerate() {
        if at > 0 {
            out.push('\n');
        }
        out.push_str(line);
        if let Some((_, place)) = texts.get(told).filter(|(there, _)| *there == at) {
            out.push_str(&text[place.clone()]);
            told += 1;
        }
    }
    Ok(out)
}
