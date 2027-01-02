//! What each directive does. `TABLE` is the one list of them: a row says what
//! the directive reads after its name, and the code below has one piece for
//! each kind of operand, shared by every directive that takes it. The first
//! line of a refusal is GNU as's own, and the next says what to write.

use super::expr::{evaluate, leftover};
use super::lexer::{describe, Token, TokenKind};
use super::parser::{err, stringify_tokens_space};
use super::sections::{Common, Item, Program, SectionKind, SymbolValue};
use super::unwind::{expression, parse_unwind, Operand, Unwind};
use crate::errors::EmuError;

/// What a directive does with the rest of its line.
#[derive(Clone, Copy)]
enum Directive {
    /// The lines below go to this section.
    Section(SectionKind),
    /// `.section NAME, "flags", @type`.
    NamedSection,
    Global,
    /// Names, as `.global` takes them. A label is its file's own already.
    Local,
    /// The rest is read and dropped. What follows an `.end` is gone before
    /// the parser runs (`m4::expand`).
    Ignored,
    /// Takes nothing and places nothing.
    // shortcut: the pool stays after .text, so a `. - label` span across a
    // .ltorg misses the pool GAS places there and code that runs into one
    // keeps going; revisit if a program depends on either.
    Nothing,
    Arch,
    Sized(Sizing),
    /// `.comm`, or `.lcomm`, whose name no other file sees.
    Common { local: bool },
    /// Strings, each with these bytes after it.
    Strings(&'static [u8]),
    /// Strings too, which go to a note beside the program.
    Ident,
    /// `.file "plain.c"`, or with a number before the name.
    File,
    Integers(usize),
    Floats(usize),
    Equate,
    Unwind(Unwind),
}

/// A register, and how far from the frame it was saved.
const SAVED: Directive = Directive::Unwind(Unwind::Reads(&[Operand::Register, Operand::Number(Sizing::Saved)]));
const ONE_REGISTER: Directive = Directive::Unwind(Unwind::Reads(&[Operand::Register]));
const REGISTERS: Directive = Directive::Unwind(Unwind::Reads(&[Operand::Registers]));
const FRAME: Directive = Directive::Unwind(Unwind::Reads(&[Operand::Number(Sizing::Frame)]));
const ALONE: Directive = Directive::Unwind(Unwind::Reads(&[]));

/// Every directive, aliases included. `detect_hosted_mode` in lib.rs finds the
/// rows through `.ltorg` anywhere in a source, and a later one only where a
/// statement starts, so a row added last moves no program that runs already.
const TABLE: &[(&str, Directive)] = &[
    (".text", Directive::Section(SectionKind::Text)),
    (".data", Directive::Section(SectionKind::Data)),
    (".bss", Directive::Section(SectionKind::Bss)),
    (".section", Directive::NamedSection),
    (".global", Directive::Global),
    (".globl", Directive::Global),
    (".type", Directive::Ignored),
    (".size", Directive::Ignored),
    (".balign", Directive::Sized(Sizing::Balign)),
    (".align", Directive::Sized(Sizing::Align)),
    (".p2align", Directive::Sized(Sizing::Align)),
    (".skip", Directive::Sized(Sizing::Space)),
    (".zero", Directive::Sized(Sizing::Space)),
    (".space", Directive::Sized(Sizing::Space)),
    (".string", Directive::Strings(b"\0")),
    (".asciz", Directive::Strings(b"\0")),
    (".ascii", Directive::Strings(b"")),
    (".byte", Directive::Integers(1)),
    (".hword", Directive::Integers(2)),
    (".short", Directive::Integers(2)),
    (".2byte", Directive::Integers(2)),
    (".word", Directive::Integers(4)),
    (".4byte", Directive::Integers(4)),
    (".quad", Directive::Integers(8)),
    // The spelling course files write; gcc writes `.xword`.
    (".dword", Directive::Integers(8)),
    (".xword", Directive::Integers(8)),
    (".8byte", Directive::Integers(8)),
    (".double", Directive::Floats(8)),
    (".float", Directive::Floats(4)),
    (".single", Directive::Floats(4)),
    (".equ", Directive::Equate),
    (".set", Directive::Equate),
    (".arch", Directive::Arch),
    (".ltorg", Directive::Nothing),
    (".long", Directive::Integers(4)),
    (".int", Directive::Integers(4)),
    (".fill", Directive::Sized(Sizing::Fill)),
    (".comm", Directive::Common { local: false }),
    (".lcomm", Directive::Common { local: true }),
    (".extern", Directive::Ignored),
    (".local", Directive::Local),
    (".end", Directive::Ignored),
    (".file", Directive::File),
    (".ident", Directive::Ident),
    (".cfi_startproc", Directive::Unwind(Unwind::Start)),
    (".cfi_endproc", Directive::Unwind(Unwind::End)),
    (".cfi_def_cfa_offset", FRAME),
    (".cfi_offset", SAVED),
    (".cfi_restore", REGISTERS),
    (".cfi_def_cfa_register", ONE_REGISTER),
    (".cfi_def_cfa", Directive::Unwind(Unwind::Reads(&[Operand::Register, Operand::Number(Sizing::Frame)]))),
    (".cfi_remember_state", Directive::Unwind(Unwind::Remember)),
    (".cfi_restore_state", Directive::Unwind(Unwind::Restore)),
    (".cfi_adjust_cfa_offset", FRAME),
    (".cfi_rel_offset", SAVED),
    (".cfi_val_offset", SAVED),
    (".cfi_register", Directive::Unwind(Unwind::Reads(&[Operand::Register, Operand::Register]))),
    (".cfi_undefined", REGISTERS),
    (".cfi_same_value", ONE_REGISTER),
    (".cfi_return_column", ONE_REGISTER),
    (".cfi_signal_frame", ALONE),
    (".cfi_window_save", ALONE),
    (".cfi_negate_ra_state", ALONE),
    (".cfi_b_key_frame", ALONE),
    (".cfi_escape", Directive::Unwind(Unwind::Reads(&[Operand::Bytes]))),
    (".cfi_sections", Directive::Unwind(Unwind::Sections)),
    (".cfi_personality", Directive::Unwind(Unwind::Pointer)),
    (".cfi_lsda", Directive::Unwind(Unwind::Pointer)),
    (".cfi_personality_id", Directive::Unwind(Unwind::Elsewhere)),
    (".cfi_inline_lsda", Directive::Unwind(Unwind::Elsewhere)),
    (".cfi_fde_data", Directive::Unwind(Unwind::Elsewhere)),
];

/// The names in `TABLE`, in its order.
pub const DIRECTIVES: &[&str] = &{
    let mut names = [""; TABLE.len()];
    let mut row = 0;
    while row < TABLE.len() {
        names[row] = TABLE[row].0;
        row += 1;
    }
    names
};

/// The rows detection finds anywhere in a source.
pub const DIRECTIVES_DETECTED_ANYWHERE: usize = 34;

const _: () = assert!(
    matches!(DIRECTIVES[DIRECTIVES_DETECTED_ANYWHERE - 1].as_bytes(), b".ltorg"),
    "DIRECTIVES_DETECTED_ANYWHERE ends at .ltorg"
);

/// The directives whose operands say how many bytes to leave or to fill. A
/// name in one may stand for a number only the linker's walk knows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sizing {
    /// `.skip size, fill`.
    Space,
    /// `.fill count, size, value`.
    Fill,
    /// `.align power, fill, max`.
    Align,
    /// `.balign bytes, fill, max`.
    Balign,
    /// A number in a `.cfi_` line, which places nothing.
    Frame,
    /// One that has to be a multiple of 8.
    Saved,
}

impl Sizing {
    /// Whether GAS puts operand `i` off when it names something defined
    /// further down. It has to know every other one on its line.
    pub fn waits(self, i: usize) -> bool {
        self == Sizing::Space || self == Sizing::Fill && i == 0
    }

    /// The item a line comes to once its operands are numbers, `None` for one
    /// that is left out. A count or a size below 0 places nothing.
    pub fn item(self, section: SectionKind, values: &[Option<i64>], line: usize) -> Result<Item, EmuError> {
        let value = |i: usize| values.get(i).copied().flatten().unwrap_or(0);
        let bss = section == SectionKind::Bss;
        let unit = match self {
            Sizing::Saved if value(0) % 8 != 0 => {
                return Err(err(line, "register save offset not a multiple of 8\na saved register takes 8 bytes of the frame"));
            }
            Sizing::Frame | Sizing::Saved => return Ok(Item::Reserve(0)),
            Sizing::Space if bss => vec![0],
            // GAS writes a fill past a byte one `.byte` at a time.
            Sizing::Space if value(0) < 0 && !is_fill(value(1)) => {
                return Err(err(line, &format!(
                    "size value for space directive too large: {:016x}\n\
                     the count is below 0: write how many bytes to leave",
                    value(0)
                )));
            }
            Sizing::Space => vec![value(1) as u8],
            Sizing::Fill => {
                // No unit is over 8 bytes, and 4 of them are the value's.
                let size = if values.len() > 1 { value(1).clamp(0, 8) as usize } else { 1 };
                u64::from(value(2) as u32).to_le_bytes()[..size].to_vec()
            }
            Sizing::Align | Sizing::Balign => {
                let bytes = match value(0) {
                    n if self == Sizing::Align => u32::try_from(n).ok().filter(|n| *n <= 32).map(|n| 1 << n),
                    n => u64::try_from(n).ok().map(|n| n.max(1)).filter(|n| n.is_power_of_two()),
                };
                let Some(bytes) = bytes else {
                    return Err(err(line, if self == Sizing::Align {
                        "`.align` and `.p2align` take a power of 2 from 0 to 32: `.align 3` starts at a multiple of 8 bytes"
                    } else {
                        "alignment not a power of 2\n`.balign` counts bytes, in powers of 2: write 2, 4, 8 or 16"
                    }));
                };
                return Ok(Item::AlignToBytes {
                    bytes,
                    max_skip: u64::try_from(value(2)).ok().filter(|max| *max > 0),
                    fill: values.get(1).copied().flatten().filter(|_| !bss).map(|fill| fill as u8),
                });
            }
        };
        let count = u64::try_from(value(0)).unwrap_or(0);
        if unit.iter().any(|byte| *byte != 0) && count > 0 {
            if bss {
                return Err(not_in_bss("fill section `.bss' with non-zero value", line));
            }
            return Ok(Item::Fill { unit, count });
        }
        Ok(Item::Reserve(count.saturating_mul(unit.len() as u64)))
    }
}

/// How many bytes each number under a directive takes, for one that takes
/// whole numbers.
pub(super) fn integer_width(name: &str) -> Option<usize> {
    TABLE.iter().find(|(known, _)| *known == name).and_then(|(_, directive)| match directive {
        Directive::Integers(width) => Some(*width),
        _ => None,
    })
}

/// Whether `.skip` fills with a number at once. GAS writes any other as
/// `.byte` would, one byte at a time.
pub(super) fn is_fill(value: i64) -> bool {
    (-0x80..0x100).contains(&value)
}

/// Whether a number loses bits in `width` bytes. GAS keeps the low ones with
/// a warning when it has the number while it reads the line, and refuses one
/// that a name from further down brings.
pub(super) fn is_cut(value: i64, width: usize) -> bool {
    width < 8 && value.unsigned_abs() >> (8 * width) != 0
}

/// Where a number goes that is cut in `width` bytes.
pub(super) fn wider(width: usize) -> &'static str {
    if width < 4 { ".word" } else { ".dword" }
}

/// `.bss` has a size in the program's file and no bytes.
pub(super) fn not_in_bss(attempt: &str, line: usize) -> EmuError {
    err(line, &format!("attempt to {attempt}\n`.bss` holds only zeros: put a value the program starts with under `.data`"))
}

/// `tokens` is the line from the directive's `name` on.
pub(super) fn parse_directive(
    name: &str,
    tokens: &[Token],
    prog: &mut Program,
    current: &mut SectionKind,
) -> Result<(), EmuError> {
    let (Token { line, col, .. }, rest) = (&tokens[0], &tokens[1..]);
    let line = *line;
    // GAS reads the name in capitals too.
    let row = TABLE.iter().find(|(known, _)| known.eq_ignore_ascii_case(name));
    match row.map(|(_, directive)| *directive) {
        Some(Directive::Section(kind)) => {
            nothing_after(name, rest, line)?;
            *current = kind;
            prog.section_name = kind.name().to_string();
            prog.section_or_insert(kind);
        }
        Some(Directive::NamedSection) => {
            (*current, prog.section_name) = section_named(rest, line)?;
            prog.section_or_insert(*current);
        }
        Some(Directive::Nothing) => nothing_after(name, rest, line)?,
        Some(Directive::Ignored) => {}
        Some(directive @ (Directive::Global | Directive::Local)) => {
            let global = matches!(directive, Directive::Global);
            let mut names = rest.split(is_comma).peekable();
            let mut first = true;
            while let Some(symbol) = names.next() {
                // The comma at the end of a list may stay.
                if symbol.is_empty() && !first && names.peek().is_none() {
                    break;
                }
                first = false;
                let missing = if global { "expected symbol name" } else { "Missing symbol name in directive" };
                let (symbol, after) = symbol_name(symbol, missing, line)?;
                if let Some(next) = after.first() {
                    let advice = if matches!(next.kind, TokenKind::Colon) {
                        "the colon goes where the label itself is, and not here".to_string()
                    } else {
                        "names have a comma between them, as in `.global main, helper`".to_string()
                    };
                    return Err(junk(next, &advice));
                }
                if global {
                    prog.globals.insert(symbol);
                } else {
                    prog.locals.insert(symbol);
                }
            }
        }
        Some(Directive::Sized(sizing)) => {
            let most = if sizing == Sizing::Space { 2 } else { 3 };
            let operands = operands(name, rest, line, most)?;
            let item = if rest.iter().any(names_something) {
                Item::Sized { sizing, operands: operands.into_iter().map(<[Token]>::to_vec).collect() }
            } else {
                let number = |tokens: &&[Token]| match tokens.is_empty() {
                    true => Ok(None),
                    false => evaluate(tokens, &|_| None, 0, line).map(Some),
                };
                let values = operands.iter().map(number).collect::<Result<Vec<_>, _>>()?;
                if sizing == Sizing::Space && matches!(values[..], [_, Some(fill)] if !is_fill(fill)) {
                    let index = prog.section(*current).map_or(0, |section| section.items.len());
                    prog.by_byte.insert((*current, index));
                }
                sizing.item(*current, &values, line)?
            };
            prog.push(*current, line, item);
        }
        Some(Directive::Common { local }) => {
            let (symbol, rest) = symbol_name(rest, "expected symbol name", line)?;
            // GAS reads the size with or without a comma before it.
            let rest = if rest.first().is_some_and(is_comma) { &rest[1..] } else { rest };
            let operands = operands(name, rest, line, if local { 1 } else { 2 })?;
            if operands.first().is_none_or(|size| size.is_empty()) {
                return Err(err(line, &format!("missing size expression\nsay how many bytes, as in `{name} {symbol}, 64`")));
            }
            prog.section_or_insert(SectionKind::Bss);
            prog.symbols.insert(symbol.clone(), SymbolValue::Address { section: SectionKind::Bss, offset: 0 });
            prog.commons.push(Common {
                hidden: local || prog.locals.contains(&symbol),
                name: symbol,
                operands: operands.into_iter().map(<[Token]>::to_vec).collect(),
                local,
                original_line: line,
            });
        }
        Some(strings @ (Directive::Strings(_) | Directive::Ident)) => {
            let end = if let Directive::Strings(end) = strings { end } else { b"" };
            let mut bytes = Vec::new();
            if rest.is_empty() && matches!(strings, Directive::Strings(_)) {
                return Err(err(line, &format!("write the text in double quotes, as in `{name} \"hi\"`")));
            }
            if let Some(Token { kind: TokenKind::StringLit(text), col: at, .. }) = rest.first() {
                if *at == col + name.len() {
                    let first = text.first().map_or('"', |byte| *byte as char);
                    let message = format!("junk at end of line, first unrecognized character is `{first}'\nput a space after `{name}`");
                    return Err(err(line, &message));
                }
            }
            for group in rest.split(is_comma).filter(|group| !group.is_empty()) {
                for token in group {
                    let TokenKind::StringLit(text) = &token.kind else {
                        return Err(junk(token, &format!("text goes in double quotes, as in `{name} \"hi\"`, and `//` before a note")));
                    };
                    bytes.extend_from_slice(text);
                }
                bytes.extend_from_slice(end);
            }
            if matches!(strings, Directive::Strings(_)) {
                place_bytes(prog, *current, bytes, "store non-empty string in section `.bss'", line)?;
            }
        }
        Some(Directive::File) => {
            let how = "write the name in double quotes, as in `.file \"plain.c\"`";
            let wrong = |words: &str| Err(err(line, &format!("{words}\n{how}")));
            // `.file"a.c"`
            let touching = rest.first().is_some_and(|next| next.col == col + name.len());
            let (number, rest) = expression(rest)?;
            if touching || number.iter().any(names_something) {
                return wrong("bad or irreducible absolute expression");
            }
            if !matches!(number, [] | [Token { kind: TokenKind::StringLit(_), .. }])
                && evaluate(number, &|_| None, 0, line)? < 0
            {
                return wrong("file number less than one");
            }
            // With no number before it, the name is where a number would be.
            let after = match (number, rest) {
                ([Token { kind: TokenKind::StringLit(_), .. }], after) => after,
                ([_, ..], [Token { kind: TokenKind::StringLit(_), .. }, after @ ..]) => after,
                _ => return wrong("missing string"),
            };
            if let Some(next) = after.first() {
                return Err(junk(next, how));
            }
        }
        Some(Directive::Unwind(unwind)) => {
            parse_unwind(unwind, row.map_or(name, |(known, _)| known), rest, prog, *current, line)?
        }
        Some(Directive::Integers(width)) => emit_int_list(rest, prog, *current, line, width)?,
        Some(Directive::Floats(width)) => emit_float_list(rest, prog, *current, line, width)?,
        // GAS reads both as `NAME = expression`, so they share its item.
        Some(Directive::Equate) => match rest {
            [Token { kind: TokenKind::Ident(symbol) | TokenKind::DirectiveIdent(symbol), .. }, Token { kind: TokenKind::Comma, .. }, body @ ..]
                if !body.is_empty() =>
            {
                whole(&[body], ONE_NUMBER)?;
                let body = stringify_tokens_space(body);
                prog.push(*current, line, Item::SymbolAssignment { name: symbol.clone(), body, original_line: line });
            }
            // `.equ SIZE = 5`
            [Token { kind: TokenKind::Ident(symbol) | TokenKind::DirectiveIdent(symbol), .. }, ..] => {
                let advice = format!("a comma and a value go after the name, as in `{name} {symbol}, 8`");
                return Err(err(line, &format!("expected comma after \"{symbol}\"\n{advice}")));
            }
            _ => return Err(err(line, &format!("expected symbol name\nwrite a name and its value, as in `{name} SIZE, 8`"))),
        },
        // gcc opens every file with `.arch armv8-a`. The playground runs that
        // base set and no extension, so another name is refused.
        Some(Directive::Arch) => match rest {
            [Token { kind: TokenKind::Ident(base), .. }, Token { kind: TokenKind::Minus, .. }, Token { kind: TokenKind::Ident(profile), .. }]
                if base == "armv8" && profile == "a" => {}
            _ => {
                return Err(err(
                    line,
                    "the playground runs the base instruction set only, which is `.arch armv8-a`",
                ))
            }
        },
        // GAS names .text, .data and .bss for you, and no other section.
        None if name == ".rodata" => {
            return Err(err(
                line,
                "unknown pseudo-op: `.rodata'\nonly `.text`, `.data` and `.bss` stand alone: write \
                 `.section .rodata`",
            ))
        }
        None if is_of_gas(name) => {
            return Err(err(
                line,
                &format!("There is no directive called `{name}` here, though the server's assembler has one: {IN_USE}"),
            ))
        }
        None => {
            return Err(err(
                line,
                &format!(
                    "unknown pseudo-op: `{name}'\nThere is no directive called `{name}` here. Check the spelling: {IN_USE}"
                ),
            ))
        }
    }
    Ok(())
}

const IN_USE: &str = "the course programs use .text, .data, .bss, .global, .balign, .string, .word and .skip";

/// Whether GAS 2.42 knows a directive that the playground does not have, so
/// that "unknown pseudo-op" is not what it says of it.
fn is_of_gas(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let families = [".if", ".dc", ".ds", ".stab", ".tlsdesc", ".vtable_", ".balign", ".p2align", ".string"];
    let others = ".abort .altmacro .arch_extension .bfloat16 .cfi_label .cfi_val_encoded_addr .common .cpu .debug .eject .else \
         .elsec .elseif .endc .endfunc .endif .endm .endr .equiv .eqv .err .error .even .exitm .fail .float16 .format .func .gnu_attribute .hidden \
         .incbin .include .inst .internal .irep .irepc .irp .irpc .lflags .linefile .linkonce .list .llen .loc \
         .loc_mark_labels .lsym .macro .mexit .mri .name .noaltmacro .noformat .nolist .nop .nops .octa .offset .org .page \
         .plen .pool .popsection .previous .print .protected .psize .purgem .pushsection .reloc .rep .rept .req .rva .sbttl \
         .sect .sect.s .sleb128 .spc .struct .subsection .symver .title .ttl .uleb128 .unreq .variant_pcs .version .warning \
         .weak .weakref .xcom .xdef .xref .xstabs";
    families.iter().any(|family| name.starts_with(family)) || others.split(' ').any(|other| other == name)
}

pub(super) fn is_comma(token: &Token) -> bool {
    matches!(token.kind, TokenKind::Comma)
}

/// A name or `.`, whose value only the linker knows.
pub(super) fn names_something(token: &Token) -> bool {
    matches!(token.kind, TokenKind::Ident(_) | TokenKind::DirectiveIdent(_) | TokenKind::Dot)
}

/// GAS's words for what is left where a line should end.
pub(super) fn junk(next: &Token, plain: &str) -> EmuError {
    let first = match &next.kind {
        TokenKind::StringLit(_) => '"',
        TokenKind::FloatLit(_) => '.',
        TokenKind::CharLit(_) => '\'',
        kind => describe(kind).chars().nth(1).unwrap_or(' '),
    };
    err(next.line, &format!("junk at end of line, first unrecognized character is `{first}'\n{plain}"))
}

fn nothing_after(name: &str, rest: &[Token], line: usize) -> Result<(), EmuError> {
    if !rest.is_empty() {
        return Err(err(line, &format!("{name} takes no arguments")));
    }
    Ok(())
}

/// The operands of a line, an empty one for each that is left out.
fn operands<'a>(name: &str, rest: &'a [Token], line: usize, most: usize) -> Result<Vec<&'a [Token]>, EmuError> {
    if rest.is_empty() {
        return Ok(Vec::new());
    }
    let operands: Vec<_> = rest.split(is_comma).collect();
    if operands.len() > most {
        let comma = Token { kind: TokenKind::Comma, line, col: 0 };
        return Err(junk(&comma, &format!("`{name}` takes at most {most} operand{}", if most == 1 { "" } else { "s" })));
    }
    whole(&operands, ONE_NUMBER)?;
    Ok(operands)
}

pub(super) const ONE_NUMBER: &str = "one whole number goes here";
pub(super) const NO_HASH: &str = "bad expression\nnumbers here are written without the `#`";

/// Refuses a list with more than one whole number between two commas.
pub(super) fn whole(list: &[&[Token]], advice: &str) -> Result<(), EmuError> {
    if let Some(hash) = list.iter().filter_map(|tokens| tokens.first()).find(|t| matches!(t.kind, TokenKind::Hash)) {
        return Err(err(hash.line, NO_HASH));
    }
    match list.iter().find_map(|tokens| leftover(tokens)) {
        Some(next) => Err(junk(next, advice)),
        None => Ok(()),
    }
}

/// The name an operand starts with, and what comes after it.
fn symbol_name<'a>(tokens: &'a [Token], missing: &str, line: usize) -> Result<(String, &'a [Token]), EmuError> {
    match tokens {
        [Token { kind: TokenKind::Ident(name) | TokenKind::DirectiveIdent(name), .. }, rest @ ..] => {
            Ok((name.clone(), rest))
        }
        _ => Err(err(line, &format!("{missing}\nwrite the name of a label here, as in `.global main`"))),
    }
}

/// The section of `.section NAME, "flags", @type`, its name in quotes or not, and that name.
/// Only the name chooses it: `.rodata.str1.8` is part of `.rodata`, as ld has it.
fn section_named(rest: &[Token], line: usize) -> Result<(SectionKind, String), EmuError> {
    let how = "write the section's name, then its flags in quotes if it has any, as in `.section .rodata, \"a\"`";
    let mut groups = rest.split(is_comma);
    let (name, tail, touching) = match groups.next() {
        Some([Token { kind: TokenKind::DirectiveIdent(name) | TokenKind::Ident(name), col, .. }, after @ ..]) => {
            // The lexer cuts `.rodata.str1.8` at its dots, and a blank ends the
            // name. GAS puts a `#` and what follows it into the name.
            let more = |next: &Token| next.col == col + name.len() || matches!(next.kind, TokenKind::Hash);
            (name.clone(), stringify_tokens_space(after), after.first().is_none_or(more))
        }
        Some([Token { kind: TokenKind::StringLit(name), .. }, after @ ..]) => {
            (String::from_utf8_lossy(name).into_owned(), String::new(), after.is_empty())
        }
        _ => return Err(err(line, &format!("missing name\n{how}"))),
    };
    if !touching {
        return Err(junk(&rest[1], how));
    }
    match groups.next() {
        None | Some([]) => {}
        Some([Token { kind: TokenKind::StringLit(flags), .. }, after @ ..]) => {
            if let Some(next) = after.first().or_else(|| groups.flatten().find(|t| matches!(t.kind, TokenKind::Hash))) {
                return Err(junk(next, how));
            }
            if !flags.iter().all(|flag| b"aeowxMSGTR?0123456789".contains(flag)) {
                return Err(err(
                    line,
                    &format!("unrecognized .section attribute: want a,e,o,w,x,M,S,G,T or number\n{how}"),
                ));
            }
        }
        Some([first, ..]) => return Err(junk(first, how)),
    }
    let kind = match name.trim_start_matches('.').split('.').next().unwrap_or("") {
        "text" => SectionKind::Text,
        "data" => SectionKind::Data,
        "rodata" => SectionKind::Rodata,
        "bss" => SectionKind::Bss,
        _ => return Err(err(line, &format!("unsupported section `{name}`"))),
    };
    Ok((kind, name + &tail))
}

/// Put bytes in a section. `attempt` is what GAS calls it in `.bss`, where
/// only zeros go, and not a floating-point one.
fn place_bytes(
    prog: &mut Program,
    section: SectionKind,
    bytes: Vec<u8>,
    attempt: &str,
    line: usize,
) -> Result<(), EmuError> {
    if section == SectionKind::Bss && bytes.iter().any(|byte| *byte != 0 || attempt == FLOAT_IN_BSS) {
        return Err(not_in_bss(attempt, line));
    }
    prog.push(section, line, Item::Bytes(bytes));
    Ok(())
}

pub(super) const NON_ZERO_IN_BSS: &str = "store non-zero value in section `.bss'";
const FLOAT_IN_BSS: &str = "store float in section `.bss'";

fn emit_int_list(
    rest: &[Token],
    prog: &mut Program,
    current: SectionKind,
    line: usize,
    width: usize,
) -> Result<(), EmuError> {
    // Catch a doubled/leading/trailing comma here, where the directive is
    // known, instead of letting the evaluator (or the linker, for deferred
    // symbol lists) report a baffling "end of input" for a file that ends
    // nowhere near this line.
    let exprs = values(rest, line)?;
    let advice = "one whole number goes here: put a comma between two, and a number with a point under `.double` or `.float`";
    whole(&exprs, advice)?;
    // A value naming a label or `.` waits for the linker, which alone knows
    // addresses (`.dword label_january, ...`; `.quad .L2` lexes as a
    // DirectiveIdent). The whole list waits so its slots stay together;
    // an all-constant list becomes bytes here and reports errors here.
    if rest.iter().any(names_something) {
        let exprs = exprs.into_iter().map(<[Token]>::to_vec).collect();
        prog.push(current, line, Item::DataExprs { exprs, width, original_line: line });
        return Ok(());
    }
    let mut out = Vec::with_capacity(exprs.len() * width);
    for expr in exprs {
        let value = evaluate(expr, &|_| None, 0, line)?;
        // The whole value, of which the slot may hold a part that is 0.
        if current == SectionKind::Bss && value != 0 {
            return Err(not_in_bss(NON_ZERO_IN_BSS, line));
        }
        out.extend_from_slice(&value.to_le_bytes()[..width]);
    }
    prog.push(current, line, Item::Bytes(out));
    Ok(())
}

/// The values of a data directive's list, refusing the empty slots a doubled,
/// leading, or trailing comma leaves and naming the fix.
fn values(rest: &[Token], line: usize) -> Result<Vec<&[Token]>, EmuError> {
    if rest.is_empty() {
        return Ok(Vec::new());
    }
    let values: Vec<_> = rest.split(is_comma).collect();
    if values.iter().any(|value| value.is_empty()) {
        return Err(err(line, "there is nothing between two of the commas here: take one out"));
    }
    Ok(values)
}

fn emit_float_list(
    rest: &[Token],
    prog: &mut Program,
    current: SectionKind,
    line: usize,
    width: usize,
) -> Result<(), EmuError> {
    let mut out = Vec::new();
    for expr in values(rest, line)? {
        out.extend_from_slice(&single_float(expr, width, line)?.to_le_bytes()[..width]);
    }
    place_bytes(prog, current, out, FLOAT_IN_BSS, line)
}

/// The bits of one number of `width` bytes: `1.5`, `0r1.5`, `2`, `inf` or
/// `nan`, with a sign or without one.
fn single_float(tokens: &[Token], width: usize, line: usize) -> Result<u64, EmuError> {
    let (sign, number) = match tokens {
        [Token { kind: TokenKind::Minus, .. }, number] => (1, Some(&number.kind)),
        [Token { kind: TokenKind::Plus, .. }, number] | [number] => (0, Some(&number.kind)),
        _ => (0, None),
    };
    let bits = |value: f64| if width == 8 { value.to_bits() } else { u64::from((value as f32).to_bits()) };
    let infinity = bits(f64::INFINITY);
    let bits = match number {
        Some(TokenKind::FloatLit(v)) => bits(*v),
        // The lexer keeps a number past `i64::MAX` as the bits of a `u64`.
        Some(TokenKind::IntLit(v)) => bits(*v as u64 as f64),
        Some(TokenKind::Ident(name)) if ["inf", "infinity"].iter().any(|word| name.eq_ignore_ascii_case(word)) => {
            return Ok(infinity | sign << (8 * width - 1));
        }
        // GAS sets every bit but the sign.
        Some(TokenKind::Ident(name)) if name.eq_ignore_ascii_case("nan") => (1 << (8 * width - 1)) - 1,
        _ => return Err(err(
            line,
            "`.double` and `.float` take numbers, such as 3.14 or -2.5, with a comma between two",
        )),
    };
    if bits == infinity {
        return Err(err(line, "cannot create floating-point number\nthis number is too large: write a smaller one, or `inf`"));
    }
    Ok(bits | sign << (8 * width - 1))
}
