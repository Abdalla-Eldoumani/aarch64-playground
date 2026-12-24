//! The assembler and linker for hosted CPSC 355 source: parses, gives every
//! label an address, builds the literal pool for `ldr xN, =expr`, and
//! returns a `LinkedImage` the CPU loader writes into memory as-is.
//!
//! Ordinary instructions go back through `assembler::encode_line_absolute`
//! as their post-m4 source line, so every encoding the older assembler
//! knows keeps working. `ldr xN, =expr` is handled here because that
//! encoder does not accept `=` in an operand.

use std::collections::{HashMap, HashSet};

use crate::assembler::{self, Named};
use crate::cpu::{CODE_BASE, HOST_STUB_BASE, SECTION_WINDOW};
use crate::errors::EmuError;
use crate::frontend::directives::{is_cut, not_in_bss, wider, NON_ZERO_IN_BSS};
use crate::frontend::expr::{evaluate, evaluate_placed, right_operand, Placed};
use crate::frontend::lexer::{lex, parse_char_literal, Token, TokenKind};
use crate::frontend::linker::encode_ldr_literal;
use crate::frontend::parser::parse;
use crate::frontend::sections::{align_padding, Common, Item, Program, SectionKind, SymbolValue};
use crate::hosted::HostTable;
use crate::layout::HOST_STUB_WINDOW;

/// Result of a hosted-assembly run. `writes` is an ordered list of
/// (address, bytes) pairs that the loader applies verbatim.
#[derive(Debug, Clone)]
pub struct LinkedImage {
    pub writes: Vec<(u64, Vec<u8>)>,
    pub entry_point: u64,
    pub instruction_count: usize,
    /// Absolute address of the first instruction in `.text`, for debugger
    /// decoration.
    pub text_base: u64,
    /// First address past the last real `.text` byte. Execution arriving
    /// here fell off the end of the program (a `main` with no ret/exit);
    /// the trampolines start at least 4 bytes later, so this address is
    /// never a legitimate branch target.
    pub text_end: u64,
    /// Label -> absolute address for every label the linker saw, plus the
    /// `__tramp_<libc>` trampolines. The terminal's `gdb b <label>` reads it.
    pub symbols: HashMap<String, u64>,
    /// `(pc, line)` for every `.text` instruction, where `line` is the
    /// 1-based line in the editor (the parser maps m4's lines back). The
    /// debugger marker, the disassembly and breakpoints key off this; counting
    /// non-label source lines instead drifts on data, macro and directive
    /// lines. Trampolines and the literal pool get no entries.
    pub line_map: Vec<(u64, u32)>,
    /// Address of the first host-call trampoline, and the stub each 8-byte
    /// slot jumps to in emission order (slot `i` lives at
    /// `trampoline_base + i * 8`). One trampoline serves every call site of
    /// the same function, so these two only say WHICH libc function a pc
    /// inside the range belongs to; LR says which call site it came from.
    /// Zero and empty for a program that calls nothing hosted.
    pub trampoline_base: u64,
    pub trampoline_names: Vec<String>,
    /// Each data section's `[start, end)`. Only the bytes a directive
    /// wrote land in `writes`; the loader has the rest read as zeros, the
    /// way Linux maps a whole `.bss`.
    pub data_spans: Vec<(u64, u64)>,
}

/// Literal-pool slot identity: the operand text, plus the address of the
/// LDR when the expression names the current address (`ldr xN, =. + k`).
/// Everything else deduplicates by text alone, the way GAS pools do.
type PoolKey = (String, Option<u64>);

/// Every value a `name = expr` equate takes, keyed by name, as
/// `(1-based source line, value)` pairs in the order they were recorded,
/// in runs whose lines never go down: a run ends only where a later round
/// of the linker goes back up the file, so a lookup binary-searches a few
/// runs. GAS treats `=` as `.set`, which is
/// positional: a use takes the nearest definition above it, or the first
/// one when it sits above them all (verified against aarch64-linux-gnu-as).
/// So two files in one workspace can each write `len = . - msg`. Labels
/// stay file-wide, as in GAS. The value of `p = label` is an address, as the
/// label is.
type EquateDefs = HashMap<String, Vec<Vec<(usize, Placed)>>>;

/// The value `name` holds at 1-based source `line`. Equates resolve
/// positionally; labels, host stubs and trampolines come from the flat
/// table, where they are visible from anywhere.
fn symbol_at(
    name: &str,
    line: usize,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
) -> Option<i64> {
    match equates.get(name) {
        Some(runs) => equate_at(runs, line).map(|(value, _)| value),
        None => symbols.get(name).map(|v| *v as i64),
    }
}

/// What the definitions of one equate make of it at 1-based source `line`.
fn equate_at(runs: &[Vec<(usize, Placed)>], line: usize) -> Option<Placed> {
    definition_at(runs, line).map(|(_, value)| value)
}

/// The definition a use at `line` takes, with its own line.
fn definition_at(runs: &[Vec<(usize, Placed)>], line: usize) -> Option<(usize, Placed)> {
    // The last definition at or above `line` in each run; among runs, the
    // nearest line, and on a tie the later run, as it was recorded later.
    let mut best: Option<(usize, Placed)> = None;
    for run in runs {
        let i = run.partition_point(|(at, _)| *at <= line);
        if let Some(&(at, value)) = i.checked_sub(1).map(|i| &run[i]) {
            if best.is_none_or(|(chosen, _)| at >= chosen) {
                best = Some((at, value));
            }
        }
    }
    // Above every definition: GAS resolves a forward reference to the
    // first binding the symbol receives.
    best.or_else(|| first_equate(runs))
}

/// The definition recorded first on the lowest line a name is defined on.
fn first_equate(runs: &[Vec<(usize, Placed)>]) -> Option<(usize, Placed)> {
    runs.iter().map(|run| run[0]).min_by_key(|(at, _)| *at)
}

/// What a name stands for at 1-based source `line`: a number, or an address
/// with the start of its section.
fn place(
    name: &str,
    line: usize,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    label_offsets: &HashMap<String, u64>,
) -> Option<Placed> {
    if let Some(runs) = equates.get(name) {
        return equate_at(runs, line);
    }
    let at = *symbols.get(name)? as i64;
    Some((at, label_offsets.get(name).map_or(0, |offset| at - *offset as i64)))
}

/// Record one resolved equate definition. The flat table keeps the FIRST
/// value so that every reader that treats it as a plain map
/// (`looks_like_expression`'s membership test, `LinkedImage.symbols`, the
/// legacy encoder's label lookup) sees one value per name.
fn record_equate(
    name: &str,
    line: usize,
    value: Placed,
    symbols: &mut HashMap<String, u64>,
    equates: &mut EquateDefs,
) {
    symbols.entry(name.to_string()).or_insert(value.0 as u64);
    let runs = equates.entry(name.to_string()).or_default();
    match runs.last_mut() {
        Some(run) if run.last().is_some_and(|(at, _)| *at <= line) => run.push((line, value)),
        _ => runs.push(vec![(line, value)]),
    }
}

pub fn assemble_hosted(source: &str, host: &HostTable) -> Result<LinkedImage, EmuError> {
    let prog = parse(source)?;
    link(&prog, host)
}

fn link(prog: &Program, host: &HostTable) -> Result<LinkedImage, EmuError> {
    // A `.skip N` with `N = 8` further down has no size until the walk is
    // over, so the next walk takes the sizes this one ended with, as GAS goes
    // round until no address moves.
    let mut sizes = Sizes::new();
    let mut walks = 0;
    let mut layout = loop {
        let mut layout = collect_and_place(prog, &sizes)?;
        seed_host_names(&mut layout, host);
        resolve_equates(&mut layout)?;
        let settled = layout.settle()?;
        if settled == sizes {
            break layout;
        }
        walks += 1;
        if walks == MAX_WALKS {
            return Err(err(
                layout.waiting.first().map_or(0, |waiting| waiting.line),
                "Infinite loop encountered whilst attempting to compute the addresses of symbols\n\
                 this size counts bytes that the line itself moves: write the number",
            ));
        }
        sizes = settled;
    };
    let pool = size_literal_pool(prog, &mut layout)?;
    let emission = emit_image(prog, &layout, &pool)?;
    let entry_point = resolve_entry_point(prog, &layout)?;

    Ok(LinkedImage {
        writes: emission.writes,
        entry_point,
        instruction_count: emission.instruction_count,
        text_base: CODE_BASE,
        text_end: CODE_BASE + layout.sizes[SectionKind::Text as usize],
        symbols: layout.symbols,
        line_map: emission.line_map,
        // `tramp_base` is a real address even with nothing to put there;
        // report 0 so a caller can tell "no host calls" from "trampolines
        // start here" without consulting the name list.
        trampoline_base: if pool.trampolines.is_empty() { 0 } else { pool.tramp_base },
        trampoline_names: pool.trampolines,
        data_spans: emission.data_spans,
    })
}

/// How often the layout is walked for sizes that wait on names from further
/// down. Each walk settles at least one more, and a program has few.
const MAX_WALKS: usize = 16;

/// The operands of the lines that wait on a name from further down, by the
/// line's section and its place there, and at the start of a file's part the
/// widest alignment that a line in it writes with a name.
type Sizes = HashMap<(SectionKind, usize), Vec<Option<i64>>>;

fn seed_host_names(layout: &mut Layout, host: &HostTable) {
    // Pass 1b: host-stub addresses so `bl printf` (via a literal-pool
    // trampoline) and any direct-label lookups can find them.
    for name in host.names() {
        if let Some(addr) = host.lookup(name) {
            layout.symbols.entry(name.to_string()).or_insert(addr);
        }
    }

    // The three standard streams, as glibc exposes them: a symbol naming
    // a loader-written word that holds the FILE*, so `ldr x0, =stderr`
    // followed by `ldr x0, [x0]` reaches the handle fprintf wants. Seeded
    // like the host stubs above, so a program with its own `stdout` label
    // keeps it.
    for (i, name) in ["stdin", "stdout", "stderr"].iter().enumerate() {
        layout
            .symbols
            .entry((*name).to_string())
            .or_insert(crate::hosted::stdio::STDIO_GLOBALS_BASE + (i as u64) * 8);
    }
}

/// An `Item::Sized` line with a name nothing above it defines.
struct Waiting<'a> {
    /// The line's section and its place there.
    at: (SectionKind, usize),
    operands: &'a [Vec<Token>],
    here: Placed,
    line: usize,
}

/// Where everything landed, worked out before a single byte is emitted.
/// The layout passes fill it in and pass 2 walks the identical layout from
/// it, so the two can never disagree about a size or an address.
#[derive(Default)]
struct Layout<'a> {
    /// Flat name -> absolute address for labels, host stubs, trampoline
    /// labels, and each equate's first value.
    symbols: HashMap<String, u64>,
    /// Every value each `name = expr` equate takes, for the positional
    /// resolution `symbol_at` does.
    equates: EquateDefs,
    /// First-definition lines, for duplicate-label errors that name both
    /// sites. GAS rejects a redefined label; accepting one lets the last
    /// definition win silently, so branches jump to the wrong copy.
    label_lines: HashMap<String, usize>,
    /// Each label's offset within its own section. GAS resolves a defined
    /// label used as an instruction immediate (`ldr x19, [fp, a_local]`,
    /// `add x1, fp, a_local`, `cmp x0, a_local`) to this section-relative
    /// value at assembly time, with no relocation (verified against
    /// aarch64 GAS on the course servers). The absolute address in `symbols`
    /// stays the answer everywhere else (branches, `ldr =`, adr, .quad).
    label_offsets: HashMap<String, u64>,
    /// What each `Item::Sized` came to in the placement walk, for pass 2.
    sized: HashMap<(SectionKind, usize), Item>,
    /// The widest of the alignments among them, by the start of the file's
    /// part they are in.
    widest: Sizes,
    waiting: Vec<Waiting<'a>>,
    /// Absolute address of each `.text` instruction, in emission order.
    /// Pass 1d needs it to size a per-site literal pool slot for
    /// `ldr xN, =. + k`, and taking it from the placement walk is what
    /// keeps the three passes' layouts from drifting apart.
    text_instr_pcs: Vec<u64>,
    /// Byte length of each section. `.text`'s fixes where the trampolines,
    /// the literal pool and the image's fall-through boundary sit.
    sizes: [u64; 4],
    /// `name = expr` assignments still waiting on a symbol, as
    /// (name, body, the address the line sits at, 1-based source line).
    assignments: Vec<(String, String, u64, usize)>,
    /// The lines of the assignments that waited.
    /// shortcut: one macro call can write several equates on a line, and all of
    /// them count as waiting; keep the names too to know anything but a zero
    /// divisor by it.
    late: HashSet<usize>,
}

impl<'a> Layout<'a> {
    fn place(&self, name: &str, line: usize) -> Option<Placed> {
        place(name, line, &self.symbols, &self.equates, &self.label_offsets)
    }

    /// The value of an expression in the instruction at `pc`.
    fn evaluate(&self, tokens: &[Token], pc: u64, line: usize) -> Result<Placed, EmuError> {
        evaluate_placed(tokens, &|name| self.place(name, line), (pc as i64, CODE_BASE as i64), line)
    }

    /// Whether GAS has the value of an expression by `line`: every name is
    /// defined there or above, and no address is compared, which it puts off.
    /// It needs a shift amount that early, and leaves other numbers for later.
    /// A name that waits for one further down counts as defined here, where GAS
    /// has no value for it; the README lists what that lets through.
    fn knows(&self, tokens: &[Token], line: usize) -> bool {
        if compares(tokens) && tokens.iter().any(|t| is_address(t, self, line)) {
            return false;
        }
        tokens.iter().filter_map(name_of).all(|name| self.defined_above(name, line).is_some())
    }

    /// The line at or above `line` that defines a name.
    fn defined_above(&self, name: &str, line: usize) -> Option<usize> {
        let at = match self.equates.get(name) {
            Some(runs) => definition_at(runs, line).map(|(at, _)| at),
            None => self.label_lines.get(name).copied(),
        };
        at.filter(|at| *at <= line)
    }

    /// Whether GAS has the value of a divisor's name by `line`. It has none for
    /// `A = N` with `N` further down, however far below both `A` is used.
    fn divides_by(&self, name: &str, line: usize) -> bool {
        self.defined_above(name, line).is_some_and(|at| !self.late.contains(&at))
    }

    /// The first name in an expression that nothing defines.
    fn unknown(&self, tokens: &[Token], line: usize) -> Option<String> {
        tokens.iter().filter_map(name_of).find(|name| self.place(name, line).is_none()).map(str::to_string)
    }

    /// A number a directive at `here` needs while GAS reads its line.
    fn absolute(&self, tokens: &[Token], here: Placed, line: usize) -> Result<i64, EmuError> {
        let plain = match evaluate_placed(tokens, &|name| self.place(name, line), here, line) {
            Ok((value, 0)) if self.knows(tokens, line) => return Ok(value),
            Err(EmuError::ParseError { message, .. }) if self.knows(tokens, line) => message,
            _ => "this has to be a number the lines above give: write it out, or set its name above, as in `SIZE = 8`"
                .to_string(),
        };
        Err(err(line, &format!("bad or irreducible absolute expression\n{plain}")))
    }

    /// GAS divides by 1 in place of a 0 it has while it reads the line, and
    /// gives up on one that a name from further down brings.
    fn no_zero_below(&self, tokens: &[Token], line: usize) -> Result<(), EmuError> {
        for (at, token) in tokens.iter().enumerate() {
            let divisor = &tokens[at + 1..];
            if matches!(token.kind, TokenKind::Slash | TokenKind::Percent)
                && right_operand(divisor, &|name| self.place(name, line)) == Some(0)
                && right_operand(divisor, &|name| self.place(name, line).filter(|_| self.divides_by(name, line))) != Some(0)
            {
                let later = divisor.iter().filter_map(name_of).find(|name| !self.divides_by(name, line));
                return Err(err(
                    line,
                    &format!(
                        "division by zero\n`{}` has its value from a line further down, which makes this a division \
                         by 0: divide by another number",
                        later.unwrap_or("0")
                    ),
                ));
            }
        }
        Ok(())
    }

    /// The operands of the lines that waited, now that every name has a value.
    fn settle(&self) -> Result<Sizes, EmuError> {
        let mut sizes = self.widest.clone();
        for Waiting { at, operands, here, line } in &self.waiting {
            let value = |tokens: &Vec<Token>| {
                if tokens.is_empty() {
                    return Ok(None);
                }
                let plain = match evaluate_placed(tokens, &|name| self.place(name, *line), *here, *line) {
                    Ok((value, 0)) => return Ok(Some(value)),
                    Ok(_) => "a label is an address and no size: write the number of bytes".to_string(),
                    Err(EmuError::ParseError { message, .. }) => message,
                    Err(e) => return Err(e),
                };
                Err(err(*line, &format!(".space, .nops or .fill specifies non-absolute value\n{plain}")))
            };
            sizes.insert(*at, operands.iter().map(value).collect::<Result<_, _>>()?);
        }
        Ok(sizes)
    }

    /// Give a name an address. A name has one in the whole program.
    fn define(&mut self, name: &str, address: Placed, line: usize) -> Result<(), EmuError> {
        if let Some(&other) = self.label_lines.get(name) {
            return Err(assembler::defined_twice(line.max(other), name, line.min(other)));
        }
        if self.symbols.contains_key(name) {
            return Err(label_and_equate(name, line));
        }
        self.label_lines.insert(name.to_string(), line);
        self.symbols.insert(name.to_string(), address.0 as u64);
        self.label_offsets.insert(name.to_string(), (address.0 - address.1) as u64);
        Ok(())
    }

    /// Place what `.lcomm` and `.comm` name after the rest of `.bss`.
    fn place_commons(&mut self, prog: &'a Program) -> Result<(), EmuError> {
        let base = SectionKind::Bss.default_base();
        // One entry for a name, as ld keeps one: the largest any file asks for.
        let mut places: Vec<(&Common, u64, u64)> = Vec::new();
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for local in [true, false] {
            for common in prog.commons.iter().filter(|common| common.local == local) {
                let line = common.original_line;
                let number = |tokens: &Vec<Token>| self.absolute(tokens, (base as i64, base as i64), line);
                // GAS leaves the name out when its size is below 0.
                let Ok(size) = u64::try_from(number(&common.operands[0])?) else { continue };
                let align = match common.operands.get(1) {
                    Some(align) => number(align)?,
                    None => 0,
                };
                let align = match u64::try_from(align) {
                    _ if local => 1 << size.max(1).ilog2().min(3),
                    Ok(align @ 1..) => align.min(1 << 32).next_power_of_two(),
                    _ => size.clamp(1, 16).next_power_of_two(),
                };
                match seen.get(common.name.as_str()) {
                    Some(&at) if !local && !places[at].0.local => {
                        places[at].1 = places[at].1.max(size);
                        places[at].2 = places[at].2.max(align);
                    }
                    _ => {
                        seen.insert(&common.name, places.len());
                        places.push((common, size, align));
                    }
                }
            }
        }
        for (common, size, align) in places {
            let line = common.original_line;
            // `.comm` only asks for a name. A label of another file has it, and
            // so does one further down in this one.
            let label = self.label_lines.get(&common.name);
            if !common.local && label.is_some_and(|&at| at > line || prog.globals.contains(&common.name)) {
                continue;
            }
            let end = &mut self.sizes[SectionKind::Bss as usize];
            let offset = *end + align_padding(*end, align, None);
            *end = offset.saturating_add(size);
            self.define(&common.name, ((base + offset) as i64, base as i64), line)?;
            self.check_window(SectionKind::Bss, line)?;
        }
        Ok(())
    }

    /// Sections sit one `cpu::SECTION_WINDOW` apart, so one that outgrows it
    /// would silently share addresses with the next.
    fn check_window(&self, section: SectionKind, line: usize) -> Result<(), EmuError> {
        let size = self.sizes[section as usize];
        if size <= SECTION_WINDOW {
            return Ok(());
        }
        Err(err(
            line,
            &format!(
                "{} has grown past its 1 MiB window ({size} bytes so far) and would \
                 overlap the next section's addresses. Shrink the data or .skip \
                 reservations (check any `NAME = ...` size for a typo)",
                section.name()
            ),
        ))
    }
}

/// The number GAS puts in where an instruction takes one. No relocation
/// exists for those bits, so an address is its distance from its section's
/// start (verified against the course servers). A label of another section
/// less one of this is counted from the line, which is at `pc`.
fn in_place((value, base): Placed, pc: u64) -> i64 {
    let from_line = if (1..CODE_BASE as i64).contains(&base) { pc - CODE_BASE } else { 0 };
    value - base + from_line as i64
}

/// The name a token of an expression is, dotted (`.L2`) or not.
fn name_of(token: &Token) -> Option<&str> {
    match &token.kind {
        TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) => Some(name),
        _ => None,
    }
}

/// Whether an expression compares two values or asks whether one is 0.
fn compares(tokens: &[Token]) -> bool {
    use TokenKind::{Bang, Equals, Greater, Less};
    tokens.iter().any(|t| matches!(t.kind, Less | Greater | Equals | Bang))
}

/// The literal pool and the libc trampolines, sized and placed. A slot is
/// a byte offset from `base`; `tramp_addr` names the trampoline each
/// hosted `bl` is redirected through.
struct Pool {
    slots: HashMap<PoolKey, u64>,
    values: Vec<u64>,
    /// Host functions that need a trampoline, in emission order:
    /// trampoline `i` sits at `tramp_base + i * 8`.
    trampolines: Vec<String>,
    tramp_addr: HashMap<String, u64>,
    tramp_base: u64,
    base: u64,
}

/// What pass 2 produced: the byte writes in emission order, the
/// authoritative address -> editor-line map, and the number of
/// instruction words that landed.
struct Emission {
    writes: Vec<(u64, Vec<u8>)>,
    line_map: Vec<(u64, u32)>,
    instruction_count: usize,
    data_spans: Vec<(u64, u64)>,
}

/// Pass 1a: walk the program in the order it was written and give each label
/// its section base plus the section's size so far, and record each `name =
/// expr` with the address it sits at, so `. - msg - 1` means that spot. An
/// assignment that already resolves is folded now, since `.skip STACKSIZE *
/// 4` needs it during this walk; the rest wait for pass 1c. What a sized line
/// comes to is kept so pass 2 walks the same layout. `sizes` has the operands
/// that an earlier walk could not read yet.
fn collect_and_place<'a>(prog: &'a Program, sizes: &Sizes) -> Result<Layout<'a>, EmuError> {
    let mut layout = Layout::default();
    let items = SectionKind::ALL.map(|kind| prog.section(kind).map_or(&[][..], |section| &section.items));
    let mut next = [0; 4];
    for &(section, line) in &prog.order {
        let at = section as usize;
        let key = (section, next[at]);
        next[at] += 1;
        let base = section.default_base();
        let offset = layout.sizes[at];
        let here = ((base + offset) as i64, base as i64);
        let sized;
        let written = &items[at][key.1];
        let item = if let Item::Sized { sizing, operands } = written {
            let mut values = Vec::with_capacity(operands.len());
            let mut waits = false;
            for (i, tokens) in operands.iter().enumerate() {
                values.push(match layout.absolute(tokens, here, line) {
                    _ if tokens.is_empty() => None,
                    Ok(value) => Some(value),
                    Err(_) if sizing.waits(i) => {
                        waits = true;
                        sizes.get(&key).map_or(Some(0), |settled| settled[i])
                    }
                    Err(e) => return Err(e),
                });
            }
            if waits {
                layout.waiting.push(Waiting { at: key, operands, here, line });
            }
            sized = sizing.item(section, &values, line)?;
            let parts = &prog.parts[at];
            if let (Item::AlignToBytes { bytes, .. }, Some(part)) =
                (&sized, parts.partition_point(|start| *start < key.1).checked_sub(1))
            {
                let widest = layout.widest.entry((section, parts[part])).or_default();
                *widest = vec![(Some(*bytes as i64)).max(widest.first().copied().flatten())];
            }
            layout.sized.insert(key, sized.clone());
            &sized
        } else if let Some(bytes) = widened(written, sizes, &key) {
            sized = Item::AlignToBytes { bytes, max_skip: None, fill: None };
            layout.sized.insert(key, sized.clone());
            &sized
        } else {
            written
        };
        let bytes = match item {
            Item::Label { name, .. } => {
                layout.define(name, here, line)?;
                0
            }
            Item::Bytes(b) => b.len() as u64,
            Item::Reserve(n) => *n,
            Item::Fill { unit, count } => count.saturating_mul(unit.len() as u64),
            Item::AlignToBytes { bytes, max_skip, .. } => align_padding(offset, *bytes, *max_skip),
            Item::SymbolAssignment { name, body, .. } => {
                if layout.label_lines.contains_key(name) {
                    return Err(label_and_equate(name, line));
                }
                // Every definition is folded and recorded, not just the
                // first: a redefined name has one value per site and
                // each use takes the one above it. Folding here rather
                // than waiting for pass 1c is what lets `.skip
                // STACKSIZE * 4` size during this very walk.
                let Layout { symbols, equates, label_offsets, .. } = &mut layout;
                match try_evaluate_at(body, here.0 as u64, symbols, equates, label_offsets, line) {
                    Some(v) => record_equate(name, line, v, symbols, equates),
                    None => layout.assignments.push((name.clone(), body.clone(), here.0 as u64, line)),
                }
                0
            }
            Item::Instruction { tokens, .. } => {
                if section == SectionKind::Text {
                    layout.text_instr_pcs.push(here.0 as u64);
                }
                // Data emitted into .text above this point knocked every
                // following instruction off its 4-byte boundary; report
                // it here, where the line is known, instead of letting
                // the linker blame an internal literal-pool offset.
                if section == SectionKind::Text && !offset.is_multiple_of(4) {
                    return Err(err(
                        line,
                        &format!(
                            "this instruction lands at a misaligned address: {} byte(s) of \
                             data sit in .text above it. Move the data under `.data` or \
                             `.section .rodata`, or add `.balign 4` between the data and the code",
                            offset % 4
                        ),
                    ));
                }
                // The `ldr reg, label` literal load lowers to two
                // words (pass 2); every walk must agree on the size
                // or the layouts drift apart.
                if extract_ldr_label_load(tokens, prog).is_some() { 8 } else { 4 }
            }
            Item::DataExprs { exprs, width, .. } => (exprs.len() * width) as u64,
            Item::Sized { .. } => unreachable!("a sized line became its item above"),
        };
        layout.sizes[at] = offset.saturating_add(bytes);
        layout.check_window(section, line)?;
    }
    layout.place_commons(prog)?;
    Ok(layout)
}

/// The alignment that opens a file's part, when an earlier walk found one in
/// the part that is written with a name.
fn widened(item: &Item, sizes: &Sizes, at: &(SectionKind, usize)) -> Option<u64> {
    let Item::AlignToBytes { bytes, .. } = item else { return None };
    let widest = sizes.get(at)?.first().copied().flatten()?;
    Some((*bytes).max(widest as u64))
}

/// Pass 1c: evaluate each `name = expr` assignment using its recorded
/// `.` address. Do multiple rounds since later assignments can depend
/// on earlier ones or on labels defined later in the same section.
fn resolve_equates(layout: &mut Layout) -> Result<(), EmuError> {
    // Sixteen rounds: each round resolves at least one more equate, and no
    // course file chains that many.
    for _ in 0..16 {
        let mut changed = false;
        let mut remaining: Vec<(String, String, u64, usize)> = Vec::new();
        for (name, body, here, line) in &layout.assignments {
            // A pending assignment whose name turned out to be a label
            // (defined after it) must not vanish silently. Checked against
            // `label_lines` rather than the folded-symbol table, because a
            // name bound by an earlier equate is no longer a reason to
            // skip this definition: each one has its own value.
            if layout.label_lines.contains_key(name) {
                return Err(label_and_equate(name, *line));
            }
            if let Some(v) =
                try_evaluate_at(body, *here, &layout.symbols, &layout.equates, &layout.label_offsets, *line)
            {
                layout.no_zero_below(&lex(body, *line)?, *line)?;
                layout.late.insert(*line);
                record_equate(
                    name,
                    *line,
                    v,
                    &mut layout.symbols,
                    &mut layout.equates,
                );
                changed = true;
            } else {
                remaining.push((name.clone(), body.clone(), *here, *line));
            }
        }
        layout.assignments = remaining;
        if !changed {
            break;
        }
    }

    // Whatever is still pending is permanently broken: a typo'd symbol,
    // a missing parenthesis, a cycle. Re-run the evaluation WITHOUT the
    // `.ok()` so its own error (which names the cause at the assignment's
    // line) surfaces. Dropping it silently blames the USE site with
    // "invalid immediate".
    if let Some((_, body, here, line)) = layout.assignments.first() {
        let tokens = lex(body, *line)?;
        evaluate(
            &tokens,
            &|name| symbol_at(name, *line, &layout.symbols, &layout.equates),
            *here as i64,
            *line,
        )?;
        // Unreachable in practice: the rounds above already failed this
        // assignment against the same symbol table.
    }

    // Pin each equate's flat-table value to its first definition by source
    // line. The passes above fill the table in section order, not source
    // order, and the readers that ignore position (`LinkedImage.symbols`,
    // the older encoder's label lookup) read only this table.
    for (name, runs) in &layout.equates {
        if let Some((_, (value, _))) = first_equate(runs) {
            layout.symbols.insert(name.clone(), value as u64);
        }
    }

    Ok(())
}

/// Pass 1d: scan .text for `ldr xN, =expr` to size the literal pool, and
/// for `bl <libc function>` calls, which need a trampoline because BL
/// cannot reach the 0xFFFF_0000 host-stub range. A slot is keyed by the
/// operand text plus, for a `.`-relative expression, the LDR's own address:
/// `ldr x0, =. + 8` is a different constant at every site.
fn size_literal_pool(prog: &Program, layout: &mut Layout) -> Result<Pool, EmuError> {
    let mut pool_slots: HashMap<PoolKey, u64> = HashMap::new();
    let mut pool_values: Vec<u64> = Vec::new();
    let mut host_trampolines: Vec<String> = Vec::new();
    let mut host_trampoline_set: HashMap<String, ()> = HashMap::new();
    let mut text_pcs = layout.text_instr_pcs.iter();
    for section in &prog.sections {
        if section.kind != SectionKind::Text {
            continue;
        }
        for item in &section.items {
            if let Item::Instruction { tokens, original_line } = item {
                let pc = *text_pcs
                    .next()
                    .expect("pass 1a records one pc per .text instruction");
                if let Some((target_text, dot_relative, dest)) = extract_ldr_eq_operand(tokens) {
                    let value = tokens.splitn(2, |t| matches!(t.kind, TokenKind::Equals)).nth(1).unwrap_or_default();
                    if dest.fp && !is_literal(value, pc, layout, *original_line) {
                        return Err(no_literal(prog, tokens, *original_line));
                    }
                    layout
                        .no_zero_below(tokens, *original_line)
                        .map_err(|_| no_literal(prog, tokens, *original_line))?;
                    let here = if dot_relative { Some(pc) } else { None };
                    if let std::collections::hash_map::Entry::Vacant(slot) =
                        pool_slots.entry((target_text, here))
                    {
                        let value = resolve_relocatable_operand(
                            &slot.key().0,
                            &layout.symbols,
                            &layout.equates,
                            here.unwrap_or(0),
                            *original_line,
                        )?;
                        slot.insert(pool_values.len() as u64 * 8);
                        pool_values.push(value);
                    }
                    continue;
                }
                if let Some((_, _, label_text)) = extract_ldr_label_load(tokens, prog) {
                    layout.no_zero_below(tokens, *original_line)?;
                    // The label's address goes into the pool like an
                    // `ldr xN, =label` constant would; the two forms
                    // share a slot when both appear.
                    if let std::collections::hash_map::Entry::Vacant(slot) =
                        pool_slots.entry((label_text, None))
                    {
                        if let Some(name) = layout.unknown(&tokens[3..], *original_line) {
                            return Err(assembler::undefined_label(*original_line, &name));
                        }
                        // For its refusals: no linker can double an address.
                        let placed = try_evaluate_operand(&slot.key().0, pc, layout, *original_line)
                            .map_err(|e| assembler::name_spare(e, &stringify_tokens(tokens)))?;
                        off_a_word(placed, *original_line)?;
                        let value = resolve_relocatable_operand(
                            &slot.key().0,
                            &layout.symbols,
                            &layout.equates,
                            0,
                            *original_line,
                        )?;
                        slot.insert(pool_values.len() as u64 * 8);
                        pool_values.push(value);
                    }
                    continue;
                }
                if let Some(target) = extract_call_target(tokens, true) {
                    if let Some(addr) = layout.symbols.get(&target) {
                        if is_host_address(*addr)
                            && !host_trampoline_set.contains_key(&target)
                        {
                            host_trampoline_set.insert(target.clone(), ());
                            host_trampolines.push(target);
                        }
                    }
                }
            }
        }
    }

    // Each trampoline is `LDR X16, <pool slot>; BR X16`, 8 bytes, placed
    // between .text and the pool so both the BL and the LDR reach. `+ 8`
    // (not `+ 7`) leaves at least 4 bytes after the last instruction, so
    // running off the end of .text is told apart from a `bl printf`; with
    // plain 8-alignment it would fall into the first trampoline.
    let tramp_base = CODE_BASE + ((layout.sizes[SectionKind::Text as usize] + 8) & !7);
    let tramp_bytes = (host_trampolines.len() as u64) * 8;
    let pool_base = tramp_base + tramp_bytes;

    // The trampolines and literal pool are appended after .text; bound the
    // whole .text image (not just its instructions) against the 1 MiB window
    // so a large .text plus its pool cannot silently spill into .rodata.
    let max_pool_slots = pool_values.len() as u64 + host_trampolines.len() as u64;
    let image_end = pool_base + max_pool_slots * 8;
    if image_end > CODE_BASE + SECTION_WINDOW {
        return Err(EmuError::AssemblyError {
            line: 0,
            message: format!(
                ".text plus its literal pool and libc trampolines reaches {} bytes, past \
                 the 1 MiB code window. Shrink .text, or reduce the `ldr xN, =...` \
                 constants and libc calls",
                image_end - CODE_BASE
            ),
        });
    }

    // Each trampoline needs a pool slot that holds the host stub's real
    // 64-bit address. Pre-allocate those slots and wire the per-name
    // trampoline address into the symbol table so `bl printf` can route
    // through a synthetic `__tramp_printf` label.
    let mut tramp_addr: HashMap<String, u64> = HashMap::new();
    for (idx, name) in host_trampolines.iter().enumerate() {
        let addr = tramp_base + (idx as u64) * 8;
        tramp_addr.insert(name.clone(), addr);
        layout.symbols.insert(format!("__tramp_{name}"), addr);
        // Reserve a literal pool slot holding the real host-stub address,
        // if one isn't already there under the host name.
        let host_addr = *layout.symbols.get(name).expect("host target in symbols");
        pool_slots
            .entry((name.clone(), None))
            .or_insert_with(|| {
                let slot = pool_values.len() as u64 * 8;
                pool_values.push(host_addr);
                slot
            });
    }

    Ok(Pool {
        slots: pool_slots,
        values: pool_values,
        trampolines: host_trampolines,
        tramp_addr,
        tramp_base,
        base: pool_base,
    })
}

/// An address needs more room than a `.byte` or a `.hword` has.
fn address_too_wide(width: usize, line: usize) -> EmuError {
    let words = match width {
        1 => "cannot represent BFD_RELOC_8 relocation in this object file format",
        _ => "relocation truncated to fit: R_AARCH64_ABS16",
    };
    err(line, &format!("{words}\na label is an address, which takes 8 bytes: write it with `.dword`"))
}

/// The refusal of a number from further down that does not fit its slot. GAS
/// writes one over 1000 in hex.
fn too_large(value: i64, width: usize, line: usize) -> EmuError {
    let shown = if value as u64 > 1000 { format!("{value:016x}") } else { value.to_string() };
    let (s, wider) = (if width == 1 { "" } else { "s" }, wider(width));
    err(
        line,
        &format!(
            "value of {shown} too large for field of {width} byte{s}\n\
             a line further down makes this number too large: make it smaller, or write it under `{wider}`"
        ),
    )
}

/// Pass 2: emit bytes for every section, then the literal pool.
fn emit_image(prog: &Program, layout: &Layout, pool: &Pool) -> Result<Emission, EmuError> {
    // Name the pieces this pass reads, so the emission below says
    // `symbols` and `pool_base` the way the passes that produced them do.
    let Layout { symbols, equates, .. } = layout;
    let Pool {
        slots: pool_slots,
        values: pool_values,
        trampolines: host_trampolines,
        tramp_addr,
        ..
    } = pool;
    let tramp_base = pool.tramp_base;
    let pool_base = pool.base;

    let mut writes: Vec<(u64, Vec<u8>)> = Vec::new();
    let mut line_map: Vec<(u64, u32)> = Vec::new();
    let mut instruction_count: usize = 0;
    let mut data_spans: Vec<(u64, u64)> = Vec::new();
    let expanded_lines: Vec<&str> = prog.expanded_source.lines().collect();

    for section in &prog.sections {
        let base = section.kind.default_base();
        let mut offset: u64 = 0;
        for (idx, item) in section.items.iter().enumerate() {
            let item = match item {
                Item::Sized { .. } | Item::AlignToBytes { .. } => layout.sized.get(&(section.kind, idx)).unwrap_or(item),
                _ => item,
            };
            match item {
                Item::Label { .. } => {}
                Item::Bytes(b) => {
                    writes.push((base + offset, b.clone()));
                    offset += b.len() as u64;
                }
                // Pages arrive zero-filled.
                Item::Reserve(n) => offset += n,
                Item::Fill { unit, count } => {
                    // The walk has checked that it fits the window.
                    let bytes = unit.repeat(*count as usize);
                    offset += bytes.len() as u64;
                    writes.push((base + offset - bytes.len() as u64, bytes));
                }
                Item::Sized { .. } => unreachable!("a sized line became its item above"),
                Item::AlignToBytes { bytes, max_skip, fill } => {
                    let pad = align_padding(offset, *bytes, *max_skip);
                    // GAS fills a .text alignment gap with NOPs so a
                    // fall-through executes cleanly; data sections stay
                    // zero-filled by the fresh pages. Pad words are not
                    // student instructions, so they get no line-map entry
                    // and no instruction_count bump.
                    if let Some(fill) = fill {
                        writes.push((base + offset, vec![*fill; pad as usize]));
                    } else if section.kind == SectionKind::Text && offset.is_multiple_of(4) {
                        let words = (pad / 4) as usize;
                        if words > 0 {
                            let mut nops = Vec::with_capacity(words * 4);
                            for _ in 0..words {
                                nops.extend_from_slice(&crate::decoder::NOP_WORD.to_le_bytes());
                            }
                            writes.push((base + offset, nops));
                        }
                    }
                    offset += pad;
                }
                Item::SymbolAssignment { .. } => {}
                Item::DataExprs { exprs, width, original_line } => {
                    // Deferred data slots: every label now has an absolute
                    // address, so evaluate each value against the full
                    // symbol table. `.` means the address of the slot being
                    // filled, matching GAS.
                    let mut bytes = Vec::with_capacity(exprs.len() * width);
                    for (i, group) in exprs.iter().enumerate() {
                        layout.no_zero_below(group, *original_line)?;
                        let here = base + offset + (i * width) as u64;
                        let value =
                            evaluate_linked(group, symbols, equates, here, *original_line)?;
                        if section.kind == SectionKind::Bss && value != 0 {
                            return Err(not_in_bss(NON_ZERO_IN_BSS, *original_line));
                        }
                        if *width < 4 {
                            let names = |name: &str| layout.place(name, *original_line);
                            let placed = evaluate_placed(group, &names, (here as i64, base as i64), *original_line);
                            if placed.is_ok_and(|(_, start)| start != 0) {
                                return Err(address_too_wide(*width, *original_line));
                            }
                        }
                        if is_cut(value, *width) && !layout.knows(group, *original_line) {
                            return Err(too_large(value, *width, *original_line));
                        }
                        bytes.extend_from_slice(&value.to_le_bytes()[..*width]);
                    }
                    writes.push((base + offset, bytes));
                    offset += (exprs.len() * width) as u64;
                }
                Item::Instruction { tokens, original_line } => {
                    // Pass 1d only scans .text, so code elsewhere has no pool
                    // slot or trampoline (`ldr xN, =sym` would panic, `bl
                    // printf` would branch to garbage). The course toolchain
                    // faults at run time; here we say so while the line is known.
                    if section.kind != SectionKind::Text {
                        assembler::check_mnemonic(&written_line(prog, tokens), *original_line)?;
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            message: format!(
                                "this instruction is under `{}`, where the data goes: write `.text` on a line above \
                                 the first instruction",
                                section.kind.name()
                            ),
                        });
                    }
                    let pc = base + offset;
                    if let Some((load, reg, label_text)) = extract_ldr_label_load(tokens, prog) {
                        // GAS encodes `ldr reg, label` as one LDR (literal),
                        // which works on the servers because ld packs the
                        // sections a few KB apart. Here .data and .bss sit
                        // 2-3 MiB from .text, past its 1 MiB reach, so it
                        // becomes two words: load the label's address from
                        // the literal pool, then load through it. X/W
                        // destinations hold the address themselves; xzr and
                        // the s/d forms borrow x16, as the libc trampolines do.
                        let addr_reg: u8 = match parse_ldr_dest(&reg) {
                            Some(LdrDest { idx, fp: false, .. }) if idx < 31 => idx,
                            _ => 16,
                        };
                        let slot = *pool_slots
                            .get(&(label_text.clone(), None))
                            .ok_or_else(|| EmuError::LinkError {
                                line: *original_line,
                                message: format!(
                                    "`{label_text}` could not be placed in the \
                                     literal pool: the pool only covers code in \
                                     `.text`, so move this instruction under a \
                                     `.text` directive"
                                ),
                            })?;
                        let slot_addr = pool_base + slot;
                        let word1 =
                            encode_ldr_literal(true, addr_reg, slot_addr as i64 - pc as i64)?;
                        let word2 = assembler::encode_line_absolute(
                            &format!("{load} {reg}, [x{addr_reg}]"),
                            pc + 4,
                            symbols,
                            *original_line,
                        )?;
                        writes.push((pc, word1.to_le_bytes().to_vec()));
                        writes.push((pc + 4, word2.to_le_bytes().to_vec()));
                        line_map.push((pc, *original_line as u32));
                        line_map.push((pc + 4, *original_line as u32));
                        offset += 8;
                        instruction_count += 2;
                        continue;
                    }
                    let word = if let Some((target_text, dot_relative, dest)) =
                        extract_ldr_eq_operand(tokens)
                    {
                        let here = if dot_relative { Some(pc) } else { None };
                        let slot = *pool_slots.get(&(target_text.clone(), here)).ok_or_else(
                            || EmuError::LinkError {
                                line: *original_line,
                                message: format!(
                                    "`{target_text}` could not be placed in the \
                                     literal pool: the pool only covers code in \
                                     `.text`, so move this instruction under a \
                                     `.text` directive"
                                ),
                            },
                        )?;
                        let slot_addr = pool_base + slot;
                        let byte_offset = slot_addr as i64 - pc as i64;
                        let v = if dest.fp { 1 << 26 } else { 0 };
                        encode_ldr_literal(dest.opc == 1, dest.idx, byte_offset)? | v
                    } else {
                        // Rewrite `bl <hostname>` to hop through the
                        // trampoline so the out-of-range synthetic host
                        // address becomes reachable. Operating on the
                        // tokens directly handles tab whitespace and
                        // trailing token noise.
                        let mut tokens_owned = tokens.clone();
                        let redirected =
                            redirect_bl_to_trampoline_tokens(&mut tokens_owned, tramp_addr);
                        // By the token's line, not the editor's: a macro
                        // body spanning lines puts several on one.
                        let raw = expanded_lines
                            .get(tokens[0].line - 1)
                            .copied()
                            .unwrap_or("");
                        let stripped = strip_leading_labels(raw);
                        if stripped.is_empty() {
                            return Err(EmuError::AssemblyError {
                                line: *original_line,
                                message: "nothing to assemble on this line: a \
                                          label needs a `:` after it, and an \
                                          instruction needs a mnemonic"
                                    .into(),
                            });
                        }
                        let encode = |line: &str| {
                            assembler::encode_line_absolute(line, pc, symbols, *original_line)
                        };
                        let as_written = |e: EmuError, encoded: &str| {
                            assembler::quote_as_written(e, encoded, &stripped, &written_line(prog, tokens))
                        };
                        // Resolve aliases and constant expressions into
                        // plain numeric literals so the legacy encoder
                        // sees `[sp, -32]!` instead of `[sp, alloc]!`.
                        let line_text = if let Some(name) =
                            extract_bl_target(&tokens_owned)
                                .filter(|name| tokens_owned.len() == 2 && !equates.contains_key(name))
                        {
                            // Token redirect already produced the final
                            // mnemonic+target; bypass the string path so
                            // tab-separated lines reach the encoder
                            // correctly.
                            format!("bl {name}")
                        } else if let Some(name) =
                            extract_call_target(&tokens_owned, true)
                                .filter(|_| redirected && tokens_owned.len() == 2)
                        {
                            // A tail call into libc: the same hop through
                            // the trampoline, with no return address set.
                            format!("b {name}")
                        } else {
                            // `.` inside an instruction immediate folds
                            // section-relative, exactly like a label: GAS
                            // gives `add x1, x1, . - main` the distance 8,
                            // not an absolute address. Instructions only
                            // exist in .text, so the section offset is
                            // pc - CODE_BASE.
                            assembler::check_line(
                                &stripped,
                                &|operand| named_operand(operand, prog, layout, pc, *original_line),
                                *original_line,
                            )
                            .map_err(|e| as_written(e, &stripped))?;
                            layout.no_zero_below(tokens, *original_line)?;
                            // GAS looks the instruction up before it reads
                            // what follows.
                            lower_operands(&stripped, pc, layout, *original_line).map_err(|e| {
                                assembler::check_mnemonic(&stripped, *original_line)
                                    .err()
                                    .unwrap_or_else(|| assembler::name_spare(e, &stripped))
                            })?
                        };
                        encode(&line_text)
                            .or_else(|e| match address_as_zero(&line_text, tokens, layout, *original_line) {
                                Some(line) => encode(&line),
                                None => Err(e),
                            })
                            .map_err(|e| as_written(e, &line_text))?
                    };
                    writes.push((pc, word.to_le_bytes().to_vec()));
                    // Record the authoritative pc -> editor-line entry for
                    // every instruction (all are .text by the guard above);
                    // trampolines and the literal pool are emitted
                    // separately below and intentionally get no entries.
                    line_map.push((pc, *original_line as u32));
                    offset += 4;
                    instruction_count += 1;
                }
            }
        }
        if section.kind != SectionKind::Text {
            data_spans.push((base, base + layout.sizes[section.kind as usize]));
        }
    }

    // Emit host-call trampolines. Each is `LDR X16, <pool slot>; BR X16`
    // with the pool slot holding the real host stub address. Two
    // instructions per trampoline = 8 bytes.
    for (idx, name) in host_trampolines.iter().enumerate() {
        let addr = tramp_base + (idx as u64) * 8;
        let slot = pool_slots[&(name.clone(), None)];
        let slot_addr = pool_base + slot;
        let byte_offset = slot_addr as i64 - addr as i64;
        let ldr_word = encode_ldr_literal(true, 16, byte_offset)?;
        // BR X16 = 0xD61F_0200 | (rn << 5) with rn = 16
        let br_word: u32 = 0xD61F_0000 | (16u32 << 5);
        writes.push((addr, ldr_word.to_le_bytes().to_vec()));
        writes.push((addr + 4, br_word.to_le_bytes().to_vec()));
    }

    // Emit pool bytes.
    for (i, value) in pool_values.iter().enumerate() {
        let addr = pool_base + (i as u64) * 8;
        writes.push((addr, value.to_le_bytes().to_vec()));
    }

    // A program with no instructions would assemble and then die on step 1
    // with `unknown instruction 0x00000000`; real ld rejects it.
    if instruction_count == 0 {
        return Err(EmuError::LinkError {
            line: 0,
            message: "the program has no instructions. If a comment or a \
                      missing .text swallowed your code, put it back under \
                      `.text`"
                .into(),
        });
    }

    Ok(Emission {
        writes,
        line_map,
        instruction_count,
        data_spans,
    })
}

/// The first line of what ld prints when gcc's startup code finds no
/// `main` to call. Every missing-entry error opens with it, so the
/// playground and the course servers say the same thing.
pub(crate) const UNDEFINED_MAIN: &str = "undefined reference to `main'";

/// The address execution starts at. gcc links a startup file whose
/// `_start` calls `main`, so `main` has to be a label AND global. A program
/// that defines its own `_start` is built with as + ld instead, where
/// nothing calls main, so neither rule applies to it; it runs from `main`
/// when it has one, as it always has here, and from `_start` otherwise.
fn resolve_entry_point(prog: &Program, layout: &Layout) -> Result<u64, EmuError> {
    // An entry point has to be a LABEL. `main = 5` also lands in `symbols`,
    // and taking it would start execution at address 5 with no diagnostic.
    let main_line = layout.label_lines.get("main").copied();
    let start_is_label = layout.label_lines.contains_key("_start");
    let main_is_global = prog.globals.contains("main");

    // A `.global main` beside `_start:` with no `main:` still links: ld does
    // not mind an undefined global that nothing references.
    if start_is_label {
        return Ok(layout.symbols[if main_line.is_some() { "main" } else { "_start" }]);
    }
    if main_line.is_some() && main_is_global {
        return Ok(layout.symbols["main"]);
    }
    Err(EmuError::LinkError {
        line: main_line.unwrap_or(0),
        message: undefined_main(main_line.is_some(), main_is_global),
    })
}

/// ld's line for a program gcc's startup code finds no global `main` in,
/// then what to add. Both load paths refuse with it.
pub(crate) fn undefined_main(main_is_label: bool, main_is_global: bool) -> String {
    let guidance = if main_is_label {
        // A local label is invisible to the startup code in another
        // object file, so ld reports main as undefined even though the
        // label is right there.
        "`main` is here, but the code that starts a program (gcc has its own `_start`) cannot see it: write \
         `.global main` on the line above `main:`"
    } else if main_is_global {
        "`.global main` is here, but no line is called `main`: write `main:` above main's first instruction"
    } else {
        "every program starts at `main`, and no line here is called that: write `.global main` and then `main:` \
         above the first instruction"
    };
    format!("{UNDEFINED_MAIN}\n{guidance}")
}

/// Return the textual key for an `ldr xN, =<expr>` pseudo, whether the
/// expression names the current address, and the destination, or None if the
/// instruction is something else. `.` makes the constant depend on where the
/// LDR sits, so the caller has to key its pool slot per site rather than by
/// text. A pool slot is 8 bytes, so a q register keeps its encoder's error.
fn extract_ldr_eq_operand(
    tokens: &[crate::frontend::lexer::Token],
) -> Option<(String, bool, LdrDest)> {
    if tokens.len() < 4 {
        return None;
    }
    let TokenKind::Ident(mn) = &tokens[0].kind else {
        return None;
    };
    if !mn.eq_ignore_ascii_case("ldr") {
        return None;
    }
    // tokens: ident(ldr), ident(reg), comma, equals, ... GAS takes a `#`
    // before the `=`.
    let hash = usize::from(matches!(tokens[3].kind, TokenKind::Hash));
    let (TokenKind::Ident(reg), TokenKind::Comma, Some(TokenKind::Equals)) =
        (&tokens[1].kind, &tokens[2].kind, tokens.get(3 + hash).map(|t| &t.kind))
    else {
        return None;
    };
    let dest = parse_ldr_dest(reg).filter(|dest| dest.opc < 2)?;
    // The operand text is everything after the '='; stringify tokens.
    let operand = &tokens[4 + hash..];
    if operand.is_empty() || runs_on(operand) {
        return None;
    }
    let dot_relative = operand.iter().any(|t| matches!(t.kind, TokenKind::Dot));
    Some((stringify_tokens(operand), dot_relative, dest))
}

/// Whether an operand is over before its tokens are: `fmt / the text`, which
/// `assembler::check_line` refuses.
fn runs_on(tokens: &[Token]) -> bool {
    let is_name = |t: &Token| matches!(t.kind, TokenKind::Ident(_) | TokenKind::IntLit(_));
    tokens.windows(2).any(|pair| is_name(&pair[0]) && (is_name(&pair[1]) || matches!(pair[1].kind, TokenKind::Hash)))
}

/// Recognize the GAS `ldr <reg>, <label-expr>` literal-load form (no
/// brackets, no `=`, no `#`): load the value AT the label's address.
/// `ldrsw` has it too. Returns the mnemonic, the destination register text
/// and the operand's textual key.
/// Bare-register tails (`ldr x0, x1`, unless a label has that name),
/// addressing modes, `=expr` pool loads, and `#imm` all keep their existing
/// paths and their existing errors; so does any destination the lowering
/// cannot emit.
fn extract_ldr_label_load(
    tokens: &[crate::frontend::lexer::Token],
    prog: &Program,
) -> Option<(&'static str, String, String)> {
    if tokens.len() < 4 {
        return None;
    }
    let TokenKind::Ident(mn) = &tokens[0].kind else {
        return None;
    };
    let load = ["ldr", "ldrsw"].into_iter().find(|load| mn.eq_ignore_ascii_case(load))?;
    let TokenKind::Ident(reg) = &tokens[1].kind else {
        return None;
    };
    if !matches!(tokens[2].kind, TokenKind::Comma) {
        return None;
    }
    let tail = &tokens[3..];
    let first = tail.first()?;
    if !matches!(
        first.kind,
        TokenKind::Ident(_) | TokenKind::DirectiveIdent(_)
    ) {
        return None;
    }
    if runs_on(tail) || compares(tail) || tail.iter().any(|t| matches!(t.kind, TokenKind::LBracket | TokenKind::Hash)) {
        return None;
    }
    if let TokenKind::Ident(first_name) = &first.kind {
        let is_label = matches!(prog.symbols.get(first_name), Some(SymbolValue::Address { .. }));
        if is_register_or_shift_keyword(first_name) && !is_label {
            return None;
        }
    }
    parse_ldr_dest(reg).filter(|dest| load == "ldr" || dest.opc == 1 && !dest.fp)?;
    Some((load, reg.clone(), stringify_tokens(tail)))
}

/// Refuses a load from a label's place that is no multiple of 4, which the
/// instruction cannot reach. `.bss` is left out: on the servers its start is
/// not known here.
fn off_a_word(placed: Option<Placed>, line: usize) -> Result<(), EmuError> {
    let Some((value, base)) = placed else { return Ok(()) };
    let section = match SectionKind::ALL.into_iter().find(|kind| kind.default_base() as i64 == base) {
        Some(section) if section != SectionKind::Bss && (value - base) % 4 != 0 => section,
        _ => return Ok(()),
    };
    let server = if section == SectionKind::Text {
        "pc-relative load offset not word aligned".to_string()
    } else {
        format!("relocation truncated to fit: R_AARCH64_LD_PREL_LO19 against `{}'", section.name())
    };
    Err(err(
        line,
        &format!(
            "{server}\nthis loads from {} byte{} into `{}`, and such a load needs a multiple of 4: put `.balign 4` \
             above the data, or load its address with `ldr x9, =label` and then from `[x9]`",
            value - base,
            if value - base == 1 { "" } else { "s" },
            section.name()
        ),
    ))
}

/// The destination of a literal load. `opc` is the encoding's width field:
/// 0 for w and s, 1 for x and d, 2 for q.
struct LdrDest {
    idx: u8,
    opc: u8,
    fp: bool,
}

/// Parse the destination register of an `ldr reg, =value` or an `ldr reg,
/// label`. Anything else (sp, b, h) returns None, so the caller leaves the
/// line to `check_line` and the encoder for their diagnostics.
fn parse_ldr_dest(reg: &str) -> Option<LdrDest> {
    if let Some((idx, x)) = crate::registers::reg_alias(reg) {
        let is_sp = reg.ends_with(['p', 'P']) && idx == 31;
        return (!is_sp).then_some(LdrDest { idx, opc: u8::from(x), fp: false });
    }
    let (opc, fp) = match reg.as_bytes()[0].to_ascii_lowercase() {
        b'w' => (0, false),
        b'x' => (1, false),
        b's' => (0, true),
        b'd' => (1, true),
        b'q' => (2, true),
        _ => return None,
    };
    let idx: u8 = reg[1..].parse().ok()?;
    (idx <= if fp { 31 } else { 30 }).then_some(LdrDest { idx, opc, fp })
}

/// Render a token slice back to source text. The match has no catch-all
/// arm on purpose: one once dropped `.Lmsg` (a DirectiveIdent), leaving an
/// empty operand, so two operands shared one literal-pool key. A new token
/// kind is now a compile error here.
///
/// Spacing follows GAS, so `{v0.16b, v1.16b}` and the range form
/// `{v0.16b-v3.16b}` come back out as they went in.
fn stringify_tokens(tokens: &[crate::frontend::lexer::Token]) -> String {
    let mut out = String::new();
    let mut brace_depth: usize = 0;
    for (position, t) in tokens.iter().enumerate() {
        match &t.kind {
            TokenKind::Ident(s) => out.push_str(s),
            // Dotted local labels (`ldr x0, =.Lmsg`) ride through like any
            // other symbol; dropping them leaves an empty operand.
            TokenKind::DirectiveIdent(s) => out.push_str(s),
            TokenKind::IntLit(v) => out.push_str(&format!("{v}")),
            TokenKind::FloatLit(v) => out.push_str(&format!("{v}")),
            TokenKind::CharLit(v) => out.push_str(&format!("{v}")),
            // Re-quote the bytes so the result lexes back to this same
            // literal. Non-printables use the OCTAL escape, which is
            // capped at three digits: `\x` runs greedily, so a `\x01`
            // followed by a printable hex digit would merge into one byte.
            TokenKind::StringLit(bytes) => {
                out.push('"');
                for &b in bytes {
                    match b {
                        b'"' => out.push_str("\\\""),
                        b'\\' => out.push_str("\\\\"),
                        0x20..=0x7E => out.push(b as char),
                        _ => out.push_str(&format!("\\{b:03o}")),
                    }
                }
                out.push('"');
            }
            TokenKind::Comma => out.push(','),
            TokenKind::Plus => out.push('+'),
            TokenKind::Minus => out.push('-'),
            TokenKind::Star => out.push('*'),
            TokenKind::Slash => out.push('/'),
            TokenKind::Percent => out.push('%'),
            TokenKind::Amp => out.push('&'),
            TokenKind::Pipe => out.push('|'),
            TokenKind::Caret => out.push('^'),
            TokenKind::Tilde => out.push('~'),
            TokenKind::Bang => out.push('!'),
            TokenKind::LShift => out.push_str("<<"),
            TokenKind::RShift => out.push_str(">>"),
            TokenKind::Less => out.push('<'),
            TokenKind::Greater => out.push('>'),
            TokenKind::LParen => out.push('('),
            TokenKind::RParen => out.push(')'),
            TokenKind::LBracket => out.push('['),
            TokenKind::RBracket => out.push(']'),
            TokenKind::LBrace => out.push('{'),
            TokenKind::RBrace => out.push('}'),
            TokenKind::Colon => out.push(':'),
            TokenKind::Equals => out.push('='),
            TokenKind::Dot => out.push('.'),
            TokenKind::Hash => out.push('#'),
        }
        match &t.kind {
            TokenKind::LBrace => brace_depth += 1,
            TokenKind::RBrace => brace_depth = brace_depth.saturating_sub(1),
            _ => {}
        }
        let opens = matches!(t.kind, TokenKind::LBracket | TokenKind::LBrace);
        let closes_next = matches!(
            tokens.get(position + 1).map(|n| &n.kind),
            Some(TokenKind::RBracket) | Some(TokenKind::RBrace) | Some(TokenKind::Comma)
        );
        let inside_list = brace_depth > 0 && !matches!(t.kind, TokenKind::Comma);
        // `ld1 {v3.b}[3], [x0]`: the lane index binds to the list it
        // follows, so no space goes between the `}` and its `[`.
        let lane_index_next = matches!(t.kind, TokenKind::RBrace)
            && matches!(
                tokens.get(position + 1).map(|n| &n.kind),
                Some(TokenKind::LBracket)
            );
        if !opens && !closes_next && !inside_list && !lane_index_next {
            out.push(' ');
        }
    }
    out.trim().to_string()
}

/// Evaluate a value the linker fills in: a literal-pool constant, a data
/// slot, or an address operand. GAS leaves a name nothing defines to ld
/// there, so the error opens with ld's line, as it does on the servers.
fn evaluate_linked(
    tokens: &[crate::frontend::lexer::Token],
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    here: u64,
    line: usize,
) -> Result<i64, EmuError> {
    let missing = std::cell::Cell::new(None);
    evaluate(
        tokens,
        &|name| {
            let value = symbol_at(name, line, symbols, equates);
            if value.is_none() {
                missing.set(Some(name.to_string()));
            }
            value
        },
        here as i64,
        line,
    )
    .map_err(|e| match missing.take() {
        Some(name) => assembler::undefined_label(line, &name),
        None => e,
    })
}

/// Resolve a relocatable expression operand (a bare symbol, or a symbol
/// plus or minus a constant: `msg+8`, `.LC0 + 19`, `end-start`) to an
/// absolute address, for the `=expr`, `adrp` and `:lo12:` forms alike.
/// `here` is the address of the instruction that asked, which is what GAS
/// resolves `.` to: passing 0 makes `ldr x0, =. + 8` load 8.
fn resolve_relocatable_operand(
    text: &str,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    here: u64,
    line: usize,
) -> Result<u64, EmuError> {
    let tokens = lex(text, line)?;
    let value = evaluate_linked(&tokens, symbols, equates, here, line)?;
    Ok(value as u64)
}

/// True when an operand is a plain label name with no expression around
/// it.
fn is_bare_identifier(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '.' || c == '$')
}

/// Evaluate an assignment body at a specific point in the section walk,
/// using the symbol table accumulated so far. `here` is the absolute
/// address the assignment line appears at; expressions using `.` resolve
/// against that. Arithmetic GAS would refuse on an address leaves a number.
fn try_evaluate_at(
    body: &str,
    here: u64,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    label_offsets: &HashMap<String, u64>,
    line: usize,
) -> Option<Placed> {
    let tokens = lex(body, line).ok()?;
    let start = here & !(SECTION_WINDOW - 1);
    let names = |name: &str| place(name, line, symbols, equates, label_offsets);
    let number = || evaluate(&tokens, &|name| names(name).map(|(value, _)| value), here as i64, line);
    evaluate_placed(&tokens, &names, (here as i64, start as i64), line).or_else(|_| number().map(|n| (n, 0))).ok()
}

/// How deep `[`...`]` nesting may go before an operand is refused.
/// `rewrite_operand` and `rewrite_operand_list` recurse once per level, and
/// a wasm stack overflow cannot be recovered from (every later call fails),
/// so depth is capped as `expr::MAX_EXPR_DEPTH` caps expressions. Real
/// addressing modes nest one level.
const MAX_OPERAND_DEPTH: usize = 32;

/// Rewrite each operand expression that resolves to a constant as a plain
/// number, so the older assembler's `parse_immediate` can read it.
/// Registers and shift keywords (LSL, SXTW) pass through unchanged.
fn lower_operands(line: &str, pc: u64, layout: &Layout, ln: usize) -> Result<String, EmuError> {
    let trimmed = line.trim();
    let split = trimmed
        .find(|c: char| c.is_whitespace())
        .unwrap_or(trimmed.len());
    let mnemonic = &trimmed[..split];
    let tail = trimmed[split..].trim_start();
    if tail.is_empty() {
        return Ok(mnemonic.to_string());
    }
    // A branch and ADR/ADRP end in a label, which the encoder resolves
    // against the absolute symbol table. Anything else (`lab + 4`, `.`, an
    // equate) is resolved here and handed over as a number, which for all
    // but ADRP is a distance from this instruction. (`:lo12:` operands are
    // handled per-operand below.)
    let adrp = mnemonic.eq_ignore_ascii_case("adrp");
    if adrp || mnemonic.eq_ignore_ascii_case("adr") || is_branch_mnemonic(mnemonic) {
        let (head, last) = tail.rsplit_once(',').unwrap_or(("", tail));
        let last = last.trim();
        let mut target = last.to_string();
        let is_label = is_bare_identifier(last) && last != "." && !layout.equates.contains_key(last);
        // An address or a shift there is the encoder's to refuse.
        if !is_label && !tail.contains('[') && !assembler::is_modifier(last, false) {
            let number = if adrp { last } else { last.trim_start_matches('#') };
            let value = resolve_relocatable_operand(number, &layout.symbols, &layout.equates, pc, ln)? as i64;
            let base = try_evaluate_operand(number, pc, layout, ln)?.map_or(0, |(_, base)| base);
            if adrp && (base < 0 || compares(&lex(number, ln)?)) {
                return Err(err(ln, &format!("`{number}` is no address, and adrp needs one: write a label")));
            }
            target = (if base >= CODE_BASE as i64 && !adrp { value - pc as i64 } else { value }).to_string();
        }
        if head.is_empty() {
            return Ok(format!("{mnemonic} {target}"));
        }
        let head = rewrite_operand_list(head, pc, layout, ln, 0)?;
        return Ok(format!("{mnemonic} {head}, {target}"));
    }
    let rewritten = rewrite_operand_list(tail, pc, layout, ln, 0)?;
    Ok(format!("{mnemonic} {rewritten}"))
}

/// What an operand that names something is to GNU as while it reads the line,
/// `None` for a number it knows by then.
fn named_operand(operand: &str, prog: &Program, layout: &Layout, pc: u64, line: usize) -> Option<Named> {
    let tokens = lex(operand.trim_start_matches('#'), line).ok()?;
    if tokens.iter().any(|t| matches!(t.kind, TokenKind::FloatLit(_))) {
        return None; // the encoder's to read
    }
    let addresses: Vec<&Token> = tokens.iter().filter(|t| is_address(t, layout, line)).collect();
    if addresses.is_empty() {
        if layout.knows(&tokens, line) {
            return None;
        }
        return Some(layout.unknown(&tokens, line).map_or(Named::Later, Named::Unknown));
    }
    let value = layout.evaluate(&tokens, pc, line).ok();
    if value.is_some_and(|(_, base)| base == 0) {
        return (!layout.knows(&tokens, line)).then_some(Named::Later);
    }
    // Where a global label is, only ld says.
    let is_global = matches!(addresses[..], [label] if name_of(label).is_some_and(|name| prog.globals.contains(name)));
    Some(Named::Address(value.map(|value| if is_global { 0 } else { in_place(value, pc) as u64 })))
}

/// Whether a token of an expression is a label, a name for one, or `.`.
fn is_address(token: &Token, layout: &Layout, line: usize) -> bool {
    match name_of(token) {
        Some(name) => layout.place(name, line).is_some_and(|(_, base)| base != 0),
        None => matches!(token.kind, TokenKind::Dot),
    }
}

/// A line whose last operand is an address that became a number its
/// instruction has no room for, with 0 in that place, for the three that lose
/// nothing by it: Linux ignores svc's number, GNU as reads `.` beside fcmp as
/// 0.0, and `mov sp` then leaves sp alone. The number is a distance from the start of the
/// section, which the program's joined files may move here, so it is no
/// reason to refuse the line.
fn address_as_zero(line: &str, tokens: &[Token], layout: &Layout, ln: usize) -> Option<String> {
    let (head, number) = line.rsplit_once(' ')?;
    number.parse::<i64>().ok()?;
    let head = head.to_ascii_lowercase();
    match head.as_str() {
        _ if !tokens.iter().any(|t| is_address(t, layout, ln)) => None,
        "mov sp," => Some("mov xzr, 0".to_string()),
        _ => (head == "svc" || head.starts_with("fcmp")).then(|| format!("{head} 0")),
    }
}

/// Whether GNU as can put a value in the literal pool: a number it knows by
/// this line, or one name with a number added.
fn is_literal(tokens: &[Token], pc: u64, layout: &Layout, line: usize) -> bool {
    match layout.evaluate(tokens, pc, line) {
        // More labels than one for an address are a distance to be known by now.
        Ok((_, base)) => {
            let address = base >= CODE_BASE as i64;
            let labels = tokens.iter().filter(|t| is_address(t, layout, line)).count();
            (address || base == 0) && (labels == usize::from(address) || layout.knows(tokens, line))
        }
        // A name nothing defines, which ld refuses.
        Err(_) => tokens.iter().filter_map(name_of).any(|name| layout.place(name, line).is_none()),
    }
}

/// The refusal of any other. GNU as has the same words for an x register,
/// where the playground still puts the value it works out.
fn no_literal(prog: &Program, tokens: &[Token], line: usize) -> EmuError {
    let checked = strip_leading_labels(prog.expanded_source.lines().nth(tokens[0].line - 1).unwrap_or(""));
    let e = assembler::no_constant(&checked, line);
    assembler::quote_as_written(e, &checked, &checked, &written_line(prog, tokens))
}

/// An instruction as it stands in the source, which GNU as quotes back.
fn written_line(prog: &Program, tokens: &[Token]) -> String {
    strip_leading_labels(prog.written_source.lines().nth(tokens[0].line - 1).unwrap_or(""))
}

pub(super) fn is_branch_mnemonic(mn: &str) -> bool {
    let lower = mn.to_ascii_lowercase();
    // Unconditional and link branches, conditional branches (both the
    // `b.cond` and dotless `bcond` spellings), CBZ/CBNZ and TBZ/TBNZ
    // families; all take a label in their last operand slot. A missing
    // dotless spelling rewrites `bne loop` to a section offset that
    // encode_bcond then reads as a pc-relative displacement, so the branch
    // lands at pc + (loop - .text base) with no error.
    matches!(lower.as_str(), "b" | "bl" | "cbz" | "cbnz" | "tbz" | "tbnz")
        || lower.starts_with("b.")
        || is_dotless_bcond(&lower)
}

/// `b<cc>` for any condition spelling in the shared table. The whole tail
/// must be a condition, which keeps `bl`, `blr` and `bic` out.
fn is_dotless_bcond(lower: &str) -> bool {
    lower.strip_prefix('b').is_some_and(|tail| {
        crate::registers::CONDITIONS.iter().any(|(primary, aliases, _)| {
            primary.eq_ignore_ascii_case(tail)
                || aliases.iter().any(|a| a.eq_ignore_ascii_case(tail))
        })
    })
}

fn rewrite_operand_list(
    s: &str,
    pc: u64,
    layout: &Layout,
    ln: usize,
    depth: usize,
) -> Result<String, EmuError> {
    let mut out: Vec<String> = Vec::new();
    let segments = split_top_level_commas(s);
    for seg in segments {
        out.push(rewrite_operand(seg.trim(), pc, layout, ln, depth)?);
    }
    Ok(out.join(", "))
}

fn split_top_level_commas(s: &str) -> Vec<&str> {
    let mut out: Vec<&str> = Vec::new();
    let mut depth: i32 = 0;
    let mut start: usize = 0;
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        // A char literal's comma or bracket is a value, not syntax: `','`.
        // The lexer has already refused a malformed one.
        if bytes[i] == b'\'' {
            if let Ok((_, len)) = parse_char_literal(&s[i..], 0) {
                i += len;
                continue;
            }
        }
        match bytes[i] {
            b'[' | b'(' | b'{' => depth += 1,
            b']' | b')' | b'}' => depth -= 1,
            b',' if depth == 0 => {
                out.push(&s[start..i]);
                start = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    out.push(&s[start..]);
    out
}

fn rewrite_operand(
    s: &str,
    pc: u64,
    layout: &Layout,
    ln: usize,
    depth: usize,
) -> Result<String, EmuError> {
    if depth > MAX_OPERAND_DEPTH {
        return Err(EmuError::AssemblyError {
            line: ln,
            message: format!("addressing operand nests deeper than {MAX_OPERAND_DEPTH} brackets"),
        });
    }
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(String::new());
    }
    // GAS relocation specifier `:lo12:SYM` (the second half of an
    // `adrp`/`add :lo12:` address pair) resolves to the low 12 bits of the
    // symbol's address so the legacy `add` encoder sees a plain immediate.
    // GAS takes it with or without the `#` an immediate may carry.
    let unhashed = trimmed.strip_prefix('#').unwrap_or(trimmed).trim_start();
    if let Some(sym) = unhashed
        .strip_prefix(":lo12:")
        .or_else(|| unhashed.strip_prefix(":LO12:"))
    {
        let name = sym.trim();
        if is_bare_identifier(name) && name != "." {
            return match layout.symbols.get(name) {
                Some(addr) => Ok(format!("{}", addr & 0xFFF)),
                None => Err(assembler::undefined_label(ln, name)),
            };
        }
        // A relocatable expression, not just a bare symbol: gcc writes
        // `:lo12:.LC0+19` when it addresses the middle of an object. The
        // addend folds into the address BEFORE the low-12 mask, which is
        // the whole reason this cannot be a lookup plus an add.
        let value = resolve_relocatable_operand(name, &layout.symbols, &layout.equates, pc, ln)?;
        return Ok(format!("{}", value & 0xFFF));
    }
    // A brace register list (`{v3.16b, v4.16b}`, the range form, and the
    // `{v3.b}[3]` lane spelling) holds register names and a literal lane
    // index and nothing else, so there is no expression in it to fold.
    // It has to be recognized rather than fall through, because the `.`
    // of an arrangement reads as the current-address symbol and the
    // evaluator then refuses the `{`.
    if trimmed.starts_with('{') {
        return Ok(trimmed.to_string());
    }
    // Bracketed operand [Xn, <expr>] or [Xn, <expr>]!: rewrite the inside
    // recursively and preserve the trailing characters (whitespace, !).
    if trimmed.starts_with('[') {
        let close = find_matching_bracket(trimmed).ok_or_else(|| EmuError::AssemblyError {
            line: ln,
            message: "unbalanced bracket in the address: count the `[` and `]` on \
                      this line. Pre-indexed forms end `]!`, and post-indexed forms \
                      close the `]` before the comma, as in `[x20], 8`"
                .into(),
        })?;
        let inside = &trimmed[1..close];
        let trailer = &trimmed[close..];
        let rewritten_inside =
            rewrite_operand_list(inside, pc, layout, ln, depth + 1)?;
        return Ok(format!("[{rewritten_inside}{trailer}"));
    }
    // `lsl SIZE - 1`, `sxtw #ONE`: the amount is an expression of its own.
    let (keyword, amount) = assembler::split_keyword(trimmed);
    if !amount.is_empty()
        && (keyword.eq_ignore_ascii_case("msl") || assembler::is_modifier(keyword, true))
        && !layout.symbols.contains_key(trimmed)
    {
        let amount = amount.strip_prefix('#').unwrap_or(amount).trim();
        if !looks_like_expression(amount, &layout.symbols) {
            return Ok(trimmed.to_string());
        }
        return match try_evaluate_operand(amount, pc, layout, ln)? {
            Some((value, 0)) if layout.knows(&lex(amount, ln)?, ln) => Ok(format!("{keyword} {value}")),
            Some(_) => Err(err(
                ln,
                &format!(
                    "`{amount}` cannot be a shift amount: the assembler needs a number it knows on this line, so \
                     write the number, or a name set to one with `name = 8` above this line"
                ),
            )),
            None => Ok(trimmed.to_string()),
        };
    }
    // Strip a leading `#` while evaluating; the legacy encoder accepts
    // either form, so we emit the decimal literal without the hash.
    let body = trimmed.strip_prefix('#').unwrap_or(trimmed).trim();
    if !looks_like_expression(body, &layout.symbols) {
        if is_plain_ident(body) && !is_register_or_shift_keyword(body) && !assembler::is_condition(body) {
            return Err(assembler::undefined_symbol(ln, body, body));
        }
        return Ok(trimmed.to_string());
    }
    let value = try_evaluate_operand(body, pc, layout, ln).map_err(|e| {
        let unknown = lex(body, ln).ok().and_then(|tokens| layout.unknown(&tokens, ln));
        unknown.map_or(e, |name| assembler::undefined_symbol(ln, &name, body))
    })?;
    Ok(value.map_or(trimmed.to_string(), |value| in_place(value, pc).to_string()))
}

fn find_matching_bracket(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth: i32 = 0;
    for (i, &b) in bytes.iter().enumerate() {
        match b {
            b'[' => depth += 1,
            b']' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

/// Quick filter: is this operand body something we should try to
/// evaluate? True if it contains arithmetic/operator characters, or if
/// it's a bare identifier that resolves against the symbol table.
fn looks_like_expression(body: &str, symbols: &HashMap<String, u64>) -> bool {
    if body.is_empty() {
        return false;
    }
    // Contains any expression operator or `.`-current-address. A `=` that
    // comes first is a literal's.
    let has_op = body.char_indices().any(|(i, c)| {
        matches!(c, '+' | '-' | '*' | '/' | '&' | '|' | '^' | '~' | '!' | '(' | ')' | '.' | '<' | '>' | '%')
            || c == '=' && i > 0
    });
    if has_op {
        return true;
    }
    // Bare identifier that we know about (alias resolved to a constant).
    // Skip things that look like registers or shift keywords; leave those
    // alone even if a user happened to define a symbol with the same name.
    if is_register_or_shift_keyword(body) {
        return false;
    }
    if is_plain_ident(body) && symbols.contains_key(body) {
        return true;
    }
    false
}

fn is_plain_ident(s: &str) -> bool {
    let mut it = s.chars();
    match it.next() {
        Some(c) if c.is_ascii_alphabetic() || c == '_' || c == '.' => {}
        _ => return false,
    }
    it.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.')
}

fn is_register_or_shift_keyword(s: &str) -> bool {
    if assembler::plain_register(s).is_some() {
        return true;
    }
    let lower = s.to_ascii_lowercase();
    // A vector operand carries its arrangement or its lane in the same
    // word (`v0.16b`, `v0.b[3]`), which the lexer keeps in one token; the
    // register name is the part before the dot.
    if let Some((head, tail)) = lower.split_once('.') {
        if let Some(rest) = head.strip_prefix('v') {
            if !tail.is_empty() && !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    // Register prefixes followed by digits (or zr). `v` is the vector
    // view of the same file the b/h/s/d/q names view scalar slices of.
    for prefix in ["x", "w", "v", "d", "s", "q", "h", "b"] {
        if let Some(rest) = lower.strip_prefix(prefix) {
            if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                return true;
            }
        }
    }
    // The bare-name registers come from the shared alias table; the tail is
    // this recognizer's own: shift and extend keywords are operands here,
    // not registers.
    if crate::registers::reg_alias(s).is_some() {
        return true;
    }
    matches!(
        lower.as_str(),
        "lsl" | "lsr" | "asr" | "ror" |
        "sxtw" | "sxtx" | "uxtw" | "uxtx" |
        "sxtb" | "sxth" | "uxtb" | "uxth"
    )
}

/// Evaluate an operand body that looked like an expression. `Ok(None)`
/// means "not an integer expression, hand the text to the encoder" (float
/// immediates, shift-modifier operands); a genuine broken expression
/// propagates its own diagnosis: swallowing it into the encoder's
/// "invalid immediate" hides `unknown symbol \`SZIE\`` behind a message
/// about immediate ranges when a macro name is typo'd. `pc` is where the
/// instruction is, which is what `.` stands for.
fn try_evaluate_operand(body: &str, pc: u64, layout: &Layout, ln: usize) -> Result<Option<Placed>, EmuError> {
    // A shift modifier's keyword-plus-amount shape (`lsl #(1 + 1)`) is an
    // encoder operand, never an expression.
    let first_word = body.split_whitespace().next().unwrap_or("");
    if is_register_or_shift_keyword(first_word) {
        return Ok(None);
    }
    let Ok(tokens) = lex(body, ln) else {
        return Ok(None);
    };
    // A float immediate (`fmov d0, #1.5`) must reach the FP encoder as
    // written; the evaluator only speaks integers.
    if tokens
        .iter()
        .any(|t| matches!(t.kind, TokenKind::FloatLit(_)))
    {
        return Ok(None);
    }
    layout.evaluate(&tokens, pc, ln).map(Some)
}

/// If this instruction is `bl <ident>`, return the target identifier.
fn extract_bl_target(tokens: &[crate::frontend::lexer::Token]) -> Option<String> {
    extract_call_target(tokens, false)
}

/// The target of `bl <ident>`, or with `tail` also of `b <ident>`: gcc
/// ends a function whose last act is a libc call with `b printf`, which
/// needs the same trampoline a `bl` does.
fn extract_call_target(tokens: &[crate::frontend::lexer::Token], tail: bool) -> Option<String> {
    if tokens.len() < 2 {
        return None;
    }
    let TokenKind::Ident(mn) = &tokens[0].kind else {
        return None;
    };
    if !(mn.eq_ignore_ascii_case("bl") || tail && mn.eq_ignore_ascii_case("b")) {
        return None;
    }
    let TokenKind::Ident(name) = &tokens[1].kind else {
        return None;
    };
    Some(name.clone())
}

fn is_host_address(addr: u64) -> bool {
    (HOST_STUB_BASE..HOST_STUB_BASE + HOST_STUB_WINDOW).contains(&addr)
}

/// Point `bl <name>` (or the tail call `b <name>`) at `__tramp_<name>` when
/// `name` has a trampoline; true when it did. It works on tokens, so a tab
/// after `bl` cannot break the match the way the old string version did.
pub(crate) fn redirect_bl_to_trampoline_tokens(
    tokens: &mut [crate::frontend::lexer::Token],
    tramp_addr: &HashMap<String, u64>,
) -> bool {
    let Some(name) = extract_call_target(tokens, true) else {
        return false;
    };
    if !tramp_addr.contains_key(&name) {
        return false;
    }
    let new_name = format!("__tramp_{name}");
    tokens[1].kind = TokenKind::Ident(new_name);
    true
}

/// Old string-based BL redirect. Kept under `#[cfg(test)]` only as a
/// regression baseline against the token form; production code uses
/// `redirect_bl_to_trampoline_tokens` exclusively.
#[cfg(test)]
fn redirect_bl_to_trampoline(line: &str, tramp_addr: &HashMap<String, u64>) -> String {
    let trimmed = line.trim_start();
    let rest = match trimmed.strip_prefix("bl ").or_else(|| trimmed.strip_prefix("BL ")) {
        Some(r) => r,
        None => return line.to_string(),
    };
    let target = rest.trim().trim_end_matches(|c: char| c.is_whitespace() || c == '\t');
    if tramp_addr.contains_key(target) {
        format!("bl __tramp_{target}")
    } else {
        line.to_string()
    }
}

fn label_and_equate(name: &str, line: usize) -> EmuError {
    err(
        line,
        &format!(
            "symbol `{name}' is already defined\n\
             `{name}` is a label and the name of a number, as in `{name} = 8`: rename one of them"
        ),
    )
}

fn err(line: usize, message: &str) -> EmuError {
    EmuError::AssemblyError {
        line,
        message: message.to_string(),
    }
}

/// Remove any leading `ident:` labels from a raw source line, since
/// `encode_line_absolute` expects just the instruction. Multiple labels
/// can appear in a row (`fn: main: stp fp, lr, ...`). Also strips `//`
/// and `;` line comments so the underlying encoder doesn't see them.
fn strip_leading_labels(line: &str) -> String {
    let mut s = line.trim_start();
    loop {
        let bytes = s.as_bytes();
        let mut end = 0;
        while end < bytes.len() {
            let b = bytes[end];
            let ok = b.is_ascii_alphanumeric() || b == b'_' || b == b'.' || b == b'$';
            if !ok {
                break;
            }
            end += 1;
        }
        // GAS allows blanks before the colon.
        let Some(rest) = s[end..].trim_start().strip_prefix(':').filter(|_| end > 0) else {
            break;
        };
        s = rest.trim_start();
    }
    // Literal-aware: a `;` inside a character or string literal is
    // content, and cutting there truncated `mov w1, ';'` mid-operand.
    crate::frontend::m4::strip_comment(s).trim().to_string()
}

#[cfg(test)]
mod tests {
    use super::{
        is_branch_mnemonic, is_host_address, redirect_bl_to_trampoline_tokens,
        split_top_level_commas, stringify_tokens, strip_leading_labels,
    };
    use crate::frontend::lexer::{lex, TokenKind};
    use std::collections::HashMap;

    #[test]
    fn an_equate_redefined_line_after_line_assembles_in_time_in_line_with_the_lines() {
        // Each `x = x + 1` reads the definition above it, and `x = y + 1`
        // reads a name defined once. A lookup that walks every earlier
        // definition of x makes the first quadratic in the line count while
        // the second stays linear, so the two must stay close at every size.
        let host = crate::cpu::Cpu::new().host;
        let time = |body: &str, n: usize| {
            let lines = format!("x = {body}\n").repeat(n);
            let src = format!(".data\ny = 0\nx = 0\n{lines}.text\n.global main\nmain: ret\n");
            let started = std::time::Instant::now();
            super::assemble_hosted(&src, &host).expect("assembles");
            started.elapsed()
        };
        let mut slow = Vec::new();
        for n in [20_000, 40_000, 80_000] {
            let (own, other) = (time("x + 1", n), time("y + 1", n));
            if own > other * 5 + std::time::Duration::from_millis(100) {
                slow.push((n, own, other));
            }
        }
        assert!(slow.is_empty(), "(lines, reading x, reading y) {slow:?}");
    }

    #[test]
    fn a_host_address_is_anywhere_in_the_64_kib_window_above_the_stubs() {
        // 0xFFFF_1000 is past the 4 KiB stub table yet inside the window.
        assert!(!is_host_address(0xFFFE_FFFF));
        assert!(is_host_address(0xFFFF_0000));
        assert!(is_host_address(0xFFFF_1000));
        assert!(is_host_address(0xFFFF_FFFF));
        assert!(!is_host_address(0x1_0000_0000));
    }

    #[test]
    fn every_label_taking_mnemonic_is_recognised_as_a_branch() {
        // A conditional-branch spelling the recognizer misses gets its label
        // rewritten to a section offset and encodes as a wrong-target branch
        // with no error, so walk the whole set.
        for mn in ["b", "bl", "cbz", "cbnz", "tbz", "tbnz"] {
            assert!(is_branch_mnemonic(mn), "{mn}");
        }
        for (primary, aliases, _) in crate::registers::CONDITIONS {
            for cc in std::iter::once(primary).chain(aliases.iter()) {
                for spelling in [
                    format!("b.{cc}"),
                    format!("b{cc}"),
                    format!("B.{cc}"),
                    format!("B{cc}"),
                ] {
                    assert!(is_branch_mnemonic(&spelling), "{spelling}");
                }
            }
        }
        for mn in ["blr", "br", "bic", "bfi", "bfxil", "add", "ldr"] {
            assert!(!is_branch_mnemonic(mn), "{mn} is not a label-taking branch");
        }
    }

    #[test]
    fn strip_leading_labels_keeps_literal_semicolons() {
        // An unconditional cut at the first `;` truncates a
        // character-literal operand mid-quote.
        assert_eq!(strip_leading_labels("mov w3, ';'"), "mov w3, ';'");
        assert_eq!(strip_leading_labels("here: mov w3, ';' ; a comment"), "mov w3, ';'");
        assert_eq!(strip_leading_labels(".string \"a;b\" // trailing"), ".string \"a;b\"");
    }

    #[test]
    fn operand_split_keeps_char_literals_whole() {
        assert_eq!(split_top_level_commas("w1, ','"), vec!["w1", " ','"]);
        assert_eq!(split_top_level_commas("w0, w1, '\\''"), vec!["w0", " w1", " '\\''"]);
        assert_eq!(split_top_level_commas("w0, '\\\\', 1"), vec!["w0", " '\\\\'", " 1"]);
        assert_eq!(split_top_level_commas("w1, '(', 0, eq"), vec!["w1", " '('", " 0", " eq"]);
        assert_eq!(
            split_top_level_commas("w0, w1, ''', lsl 12"),
            vec!["w0", " w1", " '''", " lsl 12"]
        );
    }

    #[test]
    fn stringify_carries_every_token_kind() {
        // A catch-all arm drops FloatLit, StringLit, brackets, braces,
        // `:` and `=` without a word, so two different operands could
        // collapse onto one literal-pool key. Round-tripping through the
        // lexer proves nothing is lost.
        let source = r#"foo .Lbar 42 3.5 'A' "hi\n" , + - * / % & | ^ ~ ! << >> ( ) [ ] { } : = . #"#;
        let tokens = lex(source, 1).unwrap();
        let rendered = stringify_tokens(&tokens);
        let relexed = lex(&rendered, 1).unwrap();
        // A char literal deliberately renders as its numeric value, which
        // is what the expression evaluator on the other side wants; every
        // other kind has to come back exactly as it went in.
        let expected: Vec<TokenKind> = tokens
            .iter()
            .map(|t| match &t.kind {
                TokenKind::CharLit(v) => TokenKind::IntLit(i64::from(*v)),
                other => other.clone(),
            })
            .collect();
        assert_eq!(
            relexed.iter().map(|t| t.kind.clone()).collect::<Vec<_>>(),
            expected,
            "rendered as: {rendered}"
        );
    }

    #[test]
    fn stringify_reproduces_vector_operands_and_register_lists() {
        // The inventory spellings are the contract: whatever the encoder
        // is handed has to read back as the text GAS accepts.
        for text in [
            "v0.16b",
            "v0.b[3]",
            "{v0.16b, v1.16b}",
            "{v0.16b-v3.16b}",
            "[x0, 8]",
            "[x0, x1, lsl 3]",
        ] {
            let tokens = lex(text, 1).unwrap();
            assert_eq!(stringify_tokens(&tokens), text);
        }
    }

    #[test]
    fn stringified_strings_survive_the_greedy_hex_escape() {
        // `\x` runs until the first non-hex byte, so escaping a
        // non-printable as `\x01` next to a printable '4' would re-lex as
        // one 0x14. The octal escape is capped at three digits.
        let tokens = lex("\"\\001 4\"", 1).unwrap();
        let relexed = lex(&stringify_tokens(&tokens), 1).unwrap();
        assert_eq!(relexed[0].kind, TokenKind::StringLit(vec![1, b' ', b'4']));
    }

    #[test]
    fn strips_single_label() {
        assert_eq!(strip_leading_labels("main: mov x0, 1"), "mov x0, 1");
    }

    #[test]
    fn strips_stacked_labels() {
        assert_eq!(
            strip_leading_labels("start: main: mov x0, 1"),
            "mov x0, 1"
        );
    }

    #[test]
    fn leaves_naked_instruction_alone() {
        assert_eq!(strip_leading_labels("  mov x0, 1"), "mov x0, 1");
    }

    #[test]
    fn strips_line_comments() {
        assert_eq!(strip_leading_labels("main: mov x0, 1 // hi"), "mov x0, 1");
        assert_eq!(strip_leading_labels("main: mov x0, 1 ; hi"), "mov x0, 1");
    }

    #[test]
    fn ignores_colon_inside_operand() {
        // No leading ident:, just pass through.
        assert_eq!(strip_leading_labels("ldr x0, [x1, :lo12:foo]"), "ldr x0, [x1, :lo12:foo]");
    }

    fn tramp_with_printf() -> HashMap<String, u64> {
        let mut t = HashMap::new();
        t.insert("printf".to_string(), 0x0040_1000u64);
        t
    }

    #[test]
    fn token_redirect_rewrites_plain_bl() {
        let mut tokens = lex("bl printf", 1).unwrap();
        let rewritten = redirect_bl_to_trampoline_tokens(&mut tokens, &tramp_with_printf());
        assert!(rewritten);
        assert_eq!(stringify_tokens(&tokens), "bl __tramp_printf");
    }

    #[test]
    fn token_redirect_handles_trailing_comment_after_m4_strip() {
        // m4 strips `// call libc` before the lexer sees it, so the
        // instruction tokens are exactly the same as the no-comment case.
        // The token-based redirect must succeed where the string version
        // could fail when fed an unstripped line.
        let mut tokens = lex("bl printf", 1).unwrap();
        let rewritten = redirect_bl_to_trampoline_tokens(&mut tokens, &tramp_with_printf());
        assert!(rewritten);
        assert_eq!(stringify_tokens(&tokens), "bl __tramp_printf");
    }

    #[test]
    fn token_redirect_handles_tab_whitespace() {
        // The string version does `strip_prefix("bl ")` (literal space)
        // and silently leaves `bl\tprintf` unrewritten. The lexer treats
        // tabs and spaces identically, so the token form succeeds here.
        let mut tokens = lex("bl\tprintf", 1).unwrap();
        let rewritten = redirect_bl_to_trampoline_tokens(&mut tokens, &tramp_with_printf());
        assert!(rewritten);
        assert_eq!(stringify_tokens(&tokens), "bl __tramp_printf");
    }

    #[test]
    fn token_redirect_leaves_string_literal_alone() {
        // `.string "bl printf"` lexes as a directive plus a single string
        // literal token; tokens[0] is not `Ident("bl")` so the function
        // must return false and not mutate the stream.
        let mut tokens = lex(".string \"bl printf\"", 1).unwrap();
        let before = tokens.clone();
        let rewritten = redirect_bl_to_trampoline_tokens(&mut tokens, &tramp_with_printf());
        assert!(!rewritten);
        assert_eq!(tokens, before);
    }

    #[test]
    fn token_redirect_returns_false_for_unknown_target() {
        let mut tokens = lex("bl my_local_label", 1).unwrap();
        let before = tokens.clone();
        let rewritten = redirect_bl_to_trampoline_tokens(&mut tokens, &tramp_with_printf());
        assert!(!rewritten);
        assert_eq!(tokens, before);
    }

    #[test]
    fn legacy_string_redirect_misses_tab_whitespace() {
        // Regression baseline: the old string-based version handles a
        // plain space-separated `bl printf` but silently leaves
        // `bl\tprintf` unrewritten because it does
        // `strip_prefix("bl ")` against a literal space. Pinned here so a
        // revival of the string form fails this test.
        use super::redirect_bl_to_trampoline;
        let tramp = tramp_with_printf();
        assert_eq!(
            redirect_bl_to_trampoline("bl printf", &tramp),
            "bl __tramp_printf"
        );
        assert_eq!(redirect_bl_to_trampoline("bl\tprintf", &tramp), "bl\tprintf");
    }
}
