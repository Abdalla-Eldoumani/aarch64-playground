//! Data types representing a parsed program: sections, items, symbols, and
//! the full `Program` the parser produces and the linker consumes.
//!
//! Sections are addressed at fixed base addresses (see
//! `SectionKind::default_base`). Overlap would be a bug; leaving big gaps between
//! them makes off-by-N memory bugs obvious in the panel.

use std::collections::{HashMap, HashSet};

use super::directives::Sizing;
use super::lexer::Token;
use crate::layout::{BSS_BASE, CODE_BASE, DATA_BASE, RODATA_BASE};

/// Which section an item lives in. `SectionKind::ALL` has them in this order,
/// so `kind as usize` finds a section's place in an array over `ALL`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SectionKind {
    Text,
    Data,
    Rodata,
    Bss,
}

impl SectionKind {
    pub const ALL: [SectionKind; 4] = [SectionKind::Text, SectionKind::Data, SectionKind::Rodata, SectionKind::Bss];

    /// Default base address for this section. The fixed per-section layout
    /// used by `Cpu::load_sections`.
    pub fn default_base(self) -> u64 {
        match self {
            SectionKind::Text => CODE_BASE,
            SectionKind::Rodata => RODATA_BASE,
            SectionKind::Data => DATA_BASE,
            SectionKind::Bss => BSS_BASE,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            SectionKind::Text => ".text",
            SectionKind::Rodata => ".rodata",
            SectionKind::Data => ".data",
            SectionKind::Bss => ".bss",
        }
    }
}

/// A section and its accumulated items, in source order.
#[derive(Debug, Clone)]
pub struct Section {
    pub kind: SectionKind,
    pub items: Vec<Item>,
}

impl Section {
    pub fn new(kind: SectionKind) -> Self {
        Section {
            kind,
            items: Vec::new(),
        }
    }
}

/// One thing a section contains. The linker walks these in order to compute
/// final offsets, emit bytes, and resolve references. Instructions are
/// stored as raw token slices because their encoding depends on the symbol
/// table the linker builds; holding unresolved tokens keeps parsing
/// forward-reference-friendly. `original_line` is a line of m4's output,
/// which holds one statement: `Program::editor_lines` has the editor's.
#[derive(Debug, Clone)]
pub enum Item {
    /// Raw bytes. Emitted by `.byte`, `.hword`/`.short`, `.word`, `.quad`,
    /// `.double`, `.float`, `.string`, `.asciz`, `.ascii`.
    Bytes(Vec<u8>),
    /// Reserve N zero-initialized bytes (no initial data, just a size).
    Reserve(u64),
    /// `count` copies of `unit`, kept as a count until the linker has checked
    /// that they fit: a short `.fill` line can ask for exabytes.
    Fill { unit: Vec<u8>, count: u64 },
    /// Realign the offset to a byte boundary. `.balign N` sets `N`;
    /// `.align N` and `.p2align N` convert to `2^N` for us, and their
    /// third argument is `max_skip`. Without a `fill` the padding is no-ops
    /// in `.text` and zeros elsewhere.
    AlignToBytes { bytes: u64, max_skip: Option<u64>, fill: Option<u8> },
    /// A label fixed at the current offset, captured during parsing. The
    /// line lets the linker reject a duplicate definition where it is
    /// discovered, naming both sites.
    Label {
        name: String,
        original_line: usize,
    },
    /// `name = expr` assignment encountered inline in a section. The body
    /// is evaluated at this point in the section's byte walk so `.` means
    /// the address where the assignment appears, not where the symbol is
    /// eventually used.
    SymbolAssignment {
        name: String,
        body: String,
        original_line: usize,
    },
    /// Raw token slice for an instruction line, encoded later by the linker.
    Instruction {
        tokens: Vec<Token>,
        original_line: usize,
    },
    /// A `.skip`, `.fill` or `.align` with a name in it (`.skip STACKSIZE *
    /// 4` with `STACKSIZE = 5` above it). The linker's layout walk knows the
    /// names, and puts `sizing.item(..)` in its place: every later offset in
    /// the section depends on it.
    Sized { sizing: Sizing, operands: Vec<Vec<Token>> },
    /// Integer data slots whose values name a label or `.`, one token group
    /// per comma-separated value (`.dword label_january, label_february`).
    /// Label addresses exist only once the linker has placed every section,
    /// so these wait for it. `width` is the slot size in bytes.
    DataExprs {
        exprs: Vec<Vec<Token>>,
        width: usize,
        original_line: usize,
    },
}

/// A name `.comm` or `.lcomm` gives some bytes of `.bss`. They come after all
/// the bytes the lines under `.bss` reserve, `.lcomm`'s first, so the linker
/// places them once it has walked the program.
#[derive(Debug, Clone)]
pub struct Common {
    pub name: String,
    /// The size, then for `.comm` the alignment.
    pub operands: Vec<Vec<Token>>,
    pub local: bool,
    /// A `.local` above it keeps the name to its own file.
    pub hidden: bool,
    pub original_line: usize,
}

/// The padding an `AlignToBytes` item adds at `offset`: up to the next
/// multiple of `bytes`, or nothing when that is more than `max_skip`, the
/// rule behind gcc's `.p2align 5,,15`.
pub fn align_padding(offset: u64, bytes: u64, max_skip: Option<u64>) -> u64 {
    let pad = if bytes == 0 { 0 } else { (bytes - offset % bytes) % bytes };
    if max_skip.is_some_and(|max| pad > max) {
        0
    } else {
        pad
    }
}

/// A `.cfi_startproc` whose `.cfi_endproc` is still to come.
#[derive(Debug, Clone)]
pub struct Procedure {
    pub section: String,
    pub line: usize,
    /// The `.cfi_remember_state` lines no `.cfi_restore_state` has used.
    pub remembered: usize,
}

/// Resolved or pending value for a named symbol.
#[derive(Debug, Clone)]
pub enum SymbolValue {
    /// `name = expr` where `expr` only referenced already-known constants.
    Constant(i64),
    /// `name = expr` containing a label-typed forward reference; the linker
    /// comes back to this after addresses settle.
    Pending {
        tokens: Vec<Token>,
        original_line: usize,
    },
    /// A label defined inside `section` at a byte offset from its base.
    Address { section: SectionKind, offset: u64 },
}

/// Output of the parser: sections (with items), symbols (labels and
/// assignments), aliases from m4 (so the UI can show register labels),
/// globals (names flagged with `.global`/`.globl`), and the m4 source map
/// so later errors point at the right pre-expansion line.
#[derive(Debug, Clone)]
pub struct Program {
    pub sections: Vec<Section>,
    /// The section and the line of every item, in the order they were written.
    pub order: Vec<(SectionKind, usize)>,
    /// The lines of m4's output where the files after the first start.
    pub file_starts: Vec<usize>,
    pub commons: Vec<Common>,
    pub procedures: Vec<Procedure>,
    /// The section the lines go to, as it is written: GAS keeps
    /// `.text.startup` apart from `.text`, and its procedures with it.
    pub section_name: String,
    /// Where each section's parts of the files after the first start:
    /// `start_file`'s items in it.
    pub parts: [Vec<usize>; 4],
    /// The `.skip` items whose fill is a number past a byte. GAS writes each
    /// byte of them as a `.byte` would.
    pub by_byte: HashSet<(SectionKind, usize)>,
    pub symbols: HashMap<String, SymbolValue>,
    pub aliases: HashMap<String, String>,
    pub globals: HashSet<String>,
    /// The names `.local` has kept to their file so far.
    pub locals: HashSet<String>,
    /// Post-m4-expansion source text, kept so the linker can reconstruct
    /// each instruction's original line for the legacy encoder.
    pub expanded_source: String,
    /// The same lines before `.req` names became registers and `1b` a label
    /// with a name, which is how GAS quotes them.
    pub written_source: String,
    /// The editor's line of each of them (`errors::editor_line`). Items have
    /// the line of m4's output.
    pub editor_lines: Vec<usize>,
}

impl Program {
    pub fn new() -> Self {
        Program {
            sections: Vec::new(),
            order: Vec::new(),
            file_starts: Vec::new(),
            commons: Vec::new(),
            procedures: Vec::new(),
            section_name: ".text".to_string(),
            parts: Default::default(),
            by_byte: HashSet::new(),
            symbols: HashMap::new(),
            aliases: HashMap::new(),
            globals: HashSet::new(),
            locals: HashSet::new(),
            expanded_source: String::new(),
            written_source: String::new(),
            editor_lines: Vec::new(),
        }
    }

    pub fn section(&self, kind: SectionKind) -> Option<&Section> {
        self.sections.iter().find(|s| s.kind == kind)
    }

    pub fn section_or_insert(&mut self, kind: SectionKind) -> &mut Section {
        if let Some(i) = self.sections.iter().position(|s| s.kind == kind) {
            return &mut self.sections[i];
        }
        self.sections.push(Section::new(kind));
        let last = self.sections.len() - 1;
        &mut self.sections[last]
    }

    /// Put the item of a line at the end of a section.
    pub fn push(&mut self, kind: SectionKind, line: usize, item: Item) {
        let part = self.parts[kind as usize].last().copied();
        let items = &mut self.section_or_insert(kind).items;
        if let (Item::AlignToBytes { bytes, .. }, Some(part)) = (&item, part) {
            if let Item::AlignToBytes { bytes: widest, .. } = &mut items[part] {
                *widest = (*widest).max(*bytes);
            }
        }
        items.push(item);
        self.order.push((kind, line));
    }

    /// The program's next file starts here. The server's linker starts each
    /// file's part of a section at the widest alignment the part asks for,
    /// so an item that pads to it opens the part, and `push` widens it.
    pub fn start_file(&mut self, line: usize) {
        for kind in SectionKind::ALL {
            if let Some(start) = self.section(kind).map(|section| section.items.len()) {
                let bytes = if kind == SectionKind::Text { 4 } else { 1 };
                self.push(kind, line, Item::AlignToBytes { bytes, max_skip: None, fill: None });
                self.parts[kind as usize].push(start);
            }
        }
    }
}

impl Default for Program {
    fn default() -> Self {
        Program::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn section_base_addresses_are_stable() {
        assert_eq!(SectionKind::Text.default_base(), 0x0040_0000);
        assert_eq!(SectionKind::Rodata.default_base(), 0x0050_0000);
        assert_eq!(SectionKind::Data.default_base(), 0x0060_0000);
        assert_eq!(SectionKind::Bss.default_base(), 0x0070_0000);
    }

    #[test]
    fn section_or_insert_is_idempotent() {
        let mut p = Program::new();
        p.section_or_insert(SectionKind::Text);
        p.section_or_insert(SectionKind::Text);
        assert_eq!(p.sections.len(), 1);
    }

    #[test]
    fn different_kinds_get_their_own_sections() {
        let mut p = Program::new();
        p.section_or_insert(SectionKind::Text);
        p.section_or_insert(SectionKind::Data);
        p.section_or_insert(SectionKind::Bss);
        assert_eq!(p.sections.len(), 3);
    }
}
