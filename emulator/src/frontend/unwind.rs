//! The `.cfi_` lines gcc writes around and inside a function. They tell a
//! debugger how to unwind the stack and place no byte in the program, so they
//! are read and dropped: GNU as refuses a wrong one, and so does this, in the
//! same words.

use super::directives::{is_comma, junk, names_something, Sizing, NO_HASH};
use super::expr::{evaluate, leftover};
use super::lexer::{Token, TokenKind};
use super::parser::{err, HASH_NOTE};
use super::sections::{Item, Procedure, Program, SectionKind};
use crate::assembler::is_register;
use crate::errors::EmuError;

const ADVICE: &str =
    "the `.cfi_` lines are for a debugger and place no bytes: write this one as gcc does, or take all of them out";

/// What a `.cfi_` line does.
#[derive(Clone, Copy)]
pub(super) enum Unwind {
    Start,
    End,
    Remember,
    Restore,
    Sections,
    /// Reads these operands, with a comma between them.
    Reads(&'static [Operand]),
    /// Reads how a pointer is written, and the pointer.
    Pointer,
    /// GAS has the line for other machines.
    Elsewhere,
}

#[derive(Clone, Copy)]
pub(super) enum Operand {
    Register,
    /// One register or more.
    Registers,
    Number(Sizing),
    /// Numbers, or nothing.
    Bytes,
}

fn refuse(line: usize, words: &str) -> EmuError {
    err(line, &format!("{words}\n{ADVICE}"))
}

/// `name` is the directive's in `TABLE`, and `rest` what follows it.
pub(super) fn parse_unwind(
    unwind: Unwind,
    name: &str,
    rest: &[Token],
    prog: &mut Program,
    current: SectionKind,
    line: usize,
) -> Result<(), EmuError> {
    // GAS keeps one procedure open in each section.
    let open = prog.procedures.iter().position(|procedure| procedure.section == prog.section_name);
    match (unwind, open) {
        (Unwind::Elsewhere, _) => Err(refuse(line, &format!("{name} is not supported for this target"))),
        (Unwind::Sections, _) => sections(rest),
        (Unwind::Start, Some(_)) => Err(refuse(line, "previous CFI entry not closed (missing .cfi_endproc)")),
        (Unwind::Start, None) => {
            prog.procedures.push(Procedure { section: prog.section_name.clone(), line, remembered: 0 });
            let simple = rest.first().is_some_and(|token| word(token) == b"simple");
            nothing_more(&rest[usize::from(simple)..])
        }
        (Unwind::End, None) => Err(refuse(line, ".cfi_endproc without corresponding .cfi_startproc")),
        (Unwind::End, Some(open)) => {
            prog.procedures.remove(open);
            nothing_more(rest)
        }
        (_, None) => Err(refuse(line, "CFI instruction used without previous .cfi_startproc")),
        (Unwind::Remember, Some(open)) => {
            prog.procedures[open].remembered += 1;
            nothing_more(rest)
        }
        (Unwind::Restore, Some(open)) => {
            let remembered = &mut prog.procedures[open].remembered;
            *remembered = remembered
                .checked_sub(1)
                .ok_or_else(|| refuse(line, "CFI state restore without previous remember"))?;
            nothing_more(rest)
        }
        (Unwind::Pointer, Some(_)) => pointer(name, rest, line),
        (Unwind::Reads(operands), Some(_)) => read(operands, rest, prog, current, line),
    }
}

/// A file ends with every procedure closed.
pub(super) fn all_closed(prog: &Program) -> Result<(), EmuError> {
    prog.procedures.first().map_or(Ok(()), |open| {
        Err(refuse(open.line, "open CFI at the end of file; missing .cfi_endproc directive"))
    })
}

fn nothing_more(rest: &[Token]) -> Result<(), EmuError> {
    rest.first().map_or(Ok(()), |next| {
        Err(junk(next, if matches!(next.kind, TokenKind::Hash) { HASH_NOTE } else { ADVICE }))
    })
}

fn read(
    operands: &[Operand],
    mut rest: &[Token],
    prog: &mut Program,
    current: SectionKind,
    line: usize,
) -> Result<(), EmuError> {
    for (i, operand) in operands.iter().enumerate() {
        if i > 0 {
            rest = after_comma(rest).ok_or_else(|| refuse(line, "missing separator"))?;
        }
        rest = match operand {
            Operand::Register => register(rest, line)?,
            Operand::Registers => {
                rest = register(rest, line)?;
                while let Some(more) = after_comma(rest) {
                    rest = register(more, line)?;
                }
                rest
            }
            Operand::Number(sizing) => number(*sizing, rest, prog, current, line)?,
            Operand::Bytes => {
                for group in rest.split(is_comma) {
                    nothing_more(number(Sizing::Frame, group, prog, current, line)?)?;
                }
                &[]
            }
        };
    }
    nothing_more(rest)
}

/// Reads a number, leaving one with names in it to be worked out once they
/// have their values, and hands back what follows it.
fn number<'a>(
    sizing: Sizing,
    tokens: &'a [Token],
    prog: &mut Program,
    current: SectionKind,
    line: usize,
) -> Result<&'a [Token], EmuError> {
    let (number, after) = expression(tokens)?;
    let item = if number.iter().any(is_text) {
        return Err(refuse(line, NOT_ABSOLUTE));
    } else if number.iter().any(names_something) {
        Item::Sized { sizing, operands: vec![number.to_vec()] }
    } else {
        sizing.item(current, &[value(number, line)?], line)?
    };
    prog.push(current, line, item);
    Ok(after)
}

const NOT_ABSOLUTE: &str = "bad or irreducible absolute expression";

/// A name's letters, or a string's.
fn word(token: &Token) -> &[u8] {
    match &token.kind {
        TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) => name.as_bytes(),
        TokenKind::StringLit(text) => text,
        _ => b"",
    }
}

fn is_text(token: &Token) -> bool {
    matches!(token.kind, TokenKind::StringLit(_))
}

/// Whether an expression has neither a name nor a string in it.
fn is_number(expression: &[Token]) -> bool {
    !expression.iter().any(|token| names_something(token) || is_text(token))
}

fn after_comma(rest: &[Token]) -> Option<&[Token]> {
    rest.split_first().filter(|(first, _)| is_comma(first)).map(|(_, after)| after)
}

/// The expression `tokens` starts with, which may be empty, and what follows.
pub(super) fn expression(tokens: &[Token]) -> Result<(&[Token], &[Token]), EmuError> {
    let length = match tokens.first() {
        Some(Token { kind: TokenKind::Hash, line, .. }) => return Err(err(*line, NO_HASH)),
        Some(text) if is_text(text) => 1,
        Some(first) if !is_comma(first) => {
            let next = leftover(tokens).map(|next| next.col);
            tokens.iter().position(|token| Some(token.col) == next).unwrap_or(tokens.len())
        }
        _ => 0,
    };
    Ok(tokens.split_at(length))
}

/// `None` for an empty expression, which GAS takes as 0.
fn value(number: &[Token], line: usize) -> Result<Option<i64>, EmuError> {
    (!number.is_empty()).then(|| evaluate(number, &|_| None, 0, line)).transpose()
}

/// Reads a register, written as its name or as its DWARF number, and hands
/// back what follows it.
fn register(tokens: &[Token], line: usize) -> Result<&[Token], EmuError> {
    if let [Token { kind: TokenKind::Ident(name), .. }, after @ ..] = tokens {
        if is_register(name) && !name.to_ascii_lowercase().ends_with("zr") {
            return Ok(after);
        }
    }
    let (number, after) = expression(tokens)?;
    if is_number(number) && value(number, line)?.is_some_and(|number| number >= 0) {
        return Ok(after);
    }
    Err(refuse(line, "bad register expression"))
}

/// `.cfi_personality` and `.cfi_lsda`, which a language with exceptions has.
fn pointer(name: &str, rest: &[Token], line: usize) -> Result<(), EmuError> {
    let (encoding, after) = expression(rest)?;
    if !is_number(encoding) {
        return Err(refuse(line, NOT_ABSOLUTE));
    }
    let encoding = value(encoding, line)?.unwrap_or(0);
    // The value that says there is no pointer.
    if encoding == 0xff {
        return nothing_more(after);
    }
    let from_here = encoding & 0x70 == 0x10;
    if encoding & !0xff != 0 || encoding & 0x70 != 0 && !from_here || ![0, 2, 3, 4].contains(&(encoding & 7)) {
        return Err(refuse(line, &format!("invalid or unsupported encoding in {name}")));
    }
    let Some(target) = after_comma(after) else {
        return Err(refuse(line, &format!("{name} requires encoding and symbol arguments")));
    };
    let (target, after) = expression(target)?;
    if target.is_empty() || from_here && is_number(target) {
        return Err(refuse(line, &format!("wrong second argument to {name}")));
    }
    nothing_more(after)
}

fn sections(mut rest: &[Token]) -> Result<(), EmuError> {
    while let [name, after @ ..] = rest {
        if ![&b".eh_frame"[..], b".debug_frame", b".sframe"].contains(&word(name)) {
            break;
        }
        rest = match after_comma(after) {
            Some(more) if more.first().is_some_and(|next| !word(next).is_empty()) => more,
            _ => return nothing_more(after),
        };
    }
    nothing_more(rest)
}
