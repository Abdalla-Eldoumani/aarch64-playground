//! The assembler and linker for hosted CPSC 355 source: parses, gives every
//! label an address, builds the literal pool for `ldr xN, =expr`, and
//! returns a `LinkedImage` the CPU loader writes into memory as-is.
//!
//! Ordinary instructions go back through `assembler::encode_line_absolute`
//! as their post-m4 source line, so every encoding the older assembler
//! knows keeps working. `ldr xN, =expr` is handled here because that
//! encoder does not accept `=` in an operand.

use std::borrow::Cow;
use std::cell::{OnceCell, RefCell};
use std::collections::{hash_map::Entry, HashMap, HashSet};
use std::ops::Range;

use crate::assembler::{self, Named};
use crate::cpu::{CODE_BASE, HOST_STUB_BASE, SECTION_WINDOW};
use crate::errors::{editor_line, EmuError};
use crate::frontend::directives::{is_cut, is_fill, not_in_bss, wider, Sizing, NON_ZERO_IN_BSS};
use crate::frontend::expr::{evaluate, evaluate_placed, is_object, no_arithmetic, right_operand, Placed};
use crate::frontend::lexer::{lex, parse_char_literal, Token, TokenKind};
use crate::frontend::linker::encode_ldr_literal;
use crate::frontend::lint::split_functions;
use crate::frontend::m4::{self, Expanded};
use crate::frontend::names::{name_of, Fault, Names, Place};
use crate::frontend::parser::parse_program;
use crate::frontend::sections::{align_padding, Common, Item, Program, SectionKind, SymbolValue};
use crate::frontend::statements::{contradictions, settle, Given, Meaning, Refusals, Semicolon, Settled};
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
    /// 1-based line in the editor (`assemble_hosted` maps m4's back). The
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
    /// Where the instruction at each address stands on its editor line, in
    /// bytes: only for a line that holds several statements.
    pub on_the_line: Vec<(u64, Range<usize>)>,
    /// The names that start a function, as the lint reads them, in their order.
    pub functions: Vec<String>,
}

impl LinkedImage {
    /// The text of the instruction at `pc` on `line`, its editor line.
    pub fn statement<'a>(&self, pc: u64, line: &'a str) -> &'a str {
        let place = self.on_the_line.binary_search_by_key(&pc, |(at, _)| *at).ok();
        place.and_then(|i| line.get(self.on_the_line[i].1.clone())).unwrap_or(line)
    }
}

/// A program read and built.
pub struct Built {
    pub image: Result<LinkedImage, EmuError>,
    pub semicolons: Vec<Semicolon>,
    /// What m4 wrote, a line for each statement and without the comments.
    pub program: Expanded,
}

pub fn assemble_hosted(source: &str, host: &HostTable) -> Result<LinkedImage, EmuError> {
    build_hosted(source, host)?.image
}

/// `assemble_hosted`, and what became of the text after each `;`. m4's refusal
/// leaves nothing to tell.
pub fn build_hosted(source: &str, host: &HostTable) -> Result<Built, EmuError> {
    let mut image = None;
    let settled = settle(m4::expand(source)?, source, &mut |program| {
        image = Some(link(&parse_program(program)?, host)?);
        Ok(())
    });
    let Settled { program, places, semicolons, refusal } = settled;
    let image = refusal.map_or(Ok(()), Err).map(|()| {
        let mut image = image.expect("a program refused for no line is built");
        for (pc, line) in &mut image.line_map {
            let row = *line as usize;
            *line = editor_line(&program.line_map, row) as u32;
            if let Some(place) = places.get(row - 1).cloned().flatten() {
                image.on_the_line.push((*pc, place));
            }
        }
        image.functions = split_functions(&program).into_iter().map(|function| function.name).collect();
        image
    });
    Ok(Built { image, semicolons, program })
}

/// What `gcc -c` makes of a source.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Object {
    /// Each name it leaves to the linker, with the first line that asks for it:
    /// the ones instructions and data ask for in their sections' order, and then
    /// the ones its own names are made of.
    pub needs: Vec<(String, usize)>,
    /// The names it has for other files: the ones it marks global.
    pub offers: Vec<String>,
}

/// The names nothing in an object file defines, as `(name, line)`.
#[derive(Default)]
struct Left {
    /// The ones that stand as labels at the end of `.text` for now, `LENT` bytes
    /// apart.
    lent: Vec<String>,
    /// What its instructions and its data ask for.
    asked: RefCell<Vec<(String, usize)>>,
    /// What the names it sets with `=` are made of.
    made_of: RefCell<Vec<(String, usize)>>,
}

const LENT: usize = 16;

/// Assemble one file and link nothing: every name it leaves to the linker, or
/// the assembler's own error.
pub fn compile(source: &str, host: &HostTable) -> Result<Object, EmuError> {
    build_object(source, host)?.0
}

/// `compile`, and what became of the text after each `;`. One that lacks a name
/// is a statement as far as this file goes.
pub fn build_object(source: &str, host: &HostTable) -> Result<(Result<Object, EmuError>, Vec<Semicolon>), EmuError> {
    let mut object = Object::default();
    let settled = settle(m4::expand(source)?, source, &mut |program| {
        object = make_object(program, host)?;
        Ok(())
    });
    for (_, line) in &mut object.needs {
        *line = editor_line(&settled.program.line_map, *line);
    }
    Ok((settled.refusal.map_or(Ok(object), Err), settled.semicolons))
}

fn make_object(program: &Expanded, host: &HostTable) -> Result<Object, Refusals> {
    let mut program = Cow::Borrowed(program);
    let mut made_of: Vec<(String, usize)> = Vec::new();
    // The names in `made_of`, and then in `needs`, to list each once.
    let mut names: HashSet<String> = HashSet::new();
    let mut lent = Vec::new();
    loop {
        let prog = parse_program(&program)?;
        let left = Left { lent: std::mem::take(&mut lent), ..Left::default() };
        let compiled = lay_out(&prog, host, Some(&left)).and_then(|mut layout| {
            emit(&prog, &mut layout)?;
            Ok(offers(&prog, &layout))
        });
        // `SIZE = ROWS * 8` needs to know what `ROWS` is. The second time round it
        // is a label in a file of its own, as it may be one in another file.
        let found = left.made_of.take();
        if made_of.is_empty() && !found.is_empty() {
            let program = program.to_mut();
            program.file_starts.push(program.text.split('\n').count() + 1);
            for (name, _) in &found {
                if names.insert(name.clone()) {
                    program.text.push_str(&format!("\n{name}: .skip {LENT}"));
                    lent.push(name.clone());
                }
            }
            made_of = found;
            continue;
        }
        // What is wrong with the label is not what is wrong with the line.
        let of_the_line = |e: EmuError| {
            let missing = made_of.iter().find(|(_, at)| Some(*at) == e.line());
            missing.map_or(e, |(name, at)| no_value((*at, Fault::Undefined(name.clone()))))
        };
        let mut offers = compiled.map_err(|Refusals(refusals)| Refusals(refusals.into_iter().map(of_the_line).collect()))?;
        offers.retain(|name| !names.contains(name));
        names.clear();
        let mut needs = left.asked.take();
        needs.append(&mut made_of);
        needs.retain(|(name, _)| names.insert(name.clone()));
        return Ok(Object { needs, offers });
    }
}

/// The global names a file defines.
fn offers(prog: &Program, layout: &Layout) -> Vec<String> {
    let common = prog.commons.iter().filter(|common| !common.hidden).map(|common| &common.name);
    let has_value = |name: &str| layout.names.at(name, usize::MAX).is_some_and(|value| layout.lent(value).is_none());
    let marked = prog.globals.iter().filter(|name| layout.label_lines.contains_key(*name) || has_value(name));
    let mut names: Vec<String> = common.chain(marked).cloned().collect();
    names.sort();
    names.dedup();
    names
}

/// Link a parsed program. With something after a `;` in it, a pass refuses all
/// the lines it can tell, so that they go together (`statements`), and else
/// the first one ends it.
fn link(prog: &Program, host: &HostTable) -> Result<LinkedImage, Refusals> {
    let mut layout = lay_out(prog, host, None)?;
    let (pool, emission) = emit(prog, &mut layout)?;
    // A program with no instructions would assemble and then die on step 1
    // with `unknown instruction 0x00000000`; real ld rejects it.
    if emission.instruction_count == 0 {
        return Err(EmuError::LinkError {
            line: 0,
            message: "the program has no instructions. If a comment or a \
                      missing .text swallowed your code, put it back under \
                      `.text`"
                .into(),
        }
        .into());
    }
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
        on_the_line: Vec::new(),
        functions: Vec::new(),
    })
}

fn emit(prog: &Program, layout: &mut Layout) -> Result<(Pool, Emission), Refusals> {
    let pool = size_literal_pool(prog, layout)?;
    let emission = emit_image(prog, layout, &pool)?;
    Ok((pool, emission))
}

/// Give every label its place and every name its value. An object file being
/// made notes what it leaves to the linker in `left`.
fn lay_out<'a>(prog: &'a Program, host: &HostTable, left: Option<&'a Left>) -> Result<Layout<'a>, Refusals> {
    check_meanings(prog)?;
    // A `.skip N` with `N = 8` further down has no size until the walk is
    // over, so the next walk takes the sizes this one ended with, as GAS goes
    // round until no address moves.
    let mut sizes = Sizes::new();
    let mut walks = 0;
    let mut layout = loop {
        let mut layout = collect_and_place(prog, &sizes)?;
        layout.left = left;
        seed_host_names(&mut layout, host);
        layout.finish_names();
        let settled = layout.settle().or_else(|e| layout.check_names(prog).and(Err(e.into())))?;
        if settled == sizes {
            break layout;
        }
        walks += 1;
        if walks == MAX_WALKS {
            let moves = |waiting: &&Waiting| prog.tails.is_empty() || settled.get(&waiting.at) != sizes.get(&waiting.at);
            let mut lines: Vec<usize> = layout.waiting.iter().filter(moves).map(|waiting| waiting.line).collect();
            if lines.is_empty() {
                lines.push(0);
            }
            let words = "Infinite loop encountered whilst attempting to compute the addresses of symbols\n\
                         this size counts bytes that the line itself moves: write the number";
            return Err(Refusals(lines.into_iter().map(|line| err(line, words)).collect()));
        }
        sizes = settled;
    };
    layout.check_names(prog)?;
    layout.finish_fills()?;
    Ok(layout)
}

/// Refuse the texts after a `;` that give a name another meaning than another
/// line does, as `statements` has the rule. The walk refuses first statements.
fn check_meanings(prog: &Program) -> Result<(), Refusals> {
    if prog.tails.is_empty() {
        return Ok(());
    }
    let mut given = Vec::new();
    for section in &prog.sections {
        // How many lines that take room stand above tells two places apart.
        let mut above = (section.kind as u64) << 32;
        for item in &section.items {
            let (name, meaning, line) = match item {
                Item::Label { name, original_line } => (name, Meaning::Label(above), *original_line),
                Item::SymbolAssignment { name, original_line, .. } => (name, Meaning::Number, *original_line),
                _ => {
                    above += 1;
                    continue;
                }
            };
            given.push(Given { name, meaning, line });
        }
    }
    contradictions(&prog.tails, &given)
}

/// How often the layout is walked for sizes that wait on names from further
/// down. Each walk settles at least one more, and a program has few.
const MAX_WALKS: usize = 16;

/// The operands of the lines that wait on a name from further down, by the
/// line's section and its place there, and at the start of a file's part the
/// widest alignment that a line in it writes with a name.
type Sizes = HashMap<(SectionKind, usize), Vec<Option<i64>>>;

fn seed_host_names(layout: &mut Layout, host: &HostTable) {
    // Host-stub addresses so `bl printf` (via a literal-pool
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
struct Waiting {
    /// The line's section and its place there.
    at: (SectionKind, usize),
    operands: Vec<Option<Placed>>,
    line: usize,
}

/// Where everything landed, worked out before a single byte is emitted.
/// The layout passes fill it in and pass 2 walks the identical layout from
/// it, so the two can never disagree about a size or an address.
#[derive(Default)]
struct Layout<'a> {
    /// Flat name -> absolute address for labels, host stubs, trampoline
    /// labels, and each equate's first value, for readers that treat it as a
    /// plain map (`looks_like_expression`, `LinkedImage.symbols`, the older
    /// encoder's label lookup).
    symbols: HashMap<String, u64>,
    /// What each `name = expr` is worth, by the line that uses it.
    names: Names,
    /// First-definition lines, for duplicate-label errors that name both
    /// sites. GAS rejects a redefined label; accepting one lets the last
    /// definition win silently, so branches jump to the wrong copy.
    label_lines: HashMap<String, usize>,
    /// Each label's place in its own section. GAS resolves a defined
    /// label used as an instruction immediate (`ldr x19, [fp, a_local]`,
    /// `add x1, fp, a_local`, `cmp x0, a_local`) to this section-relative
    /// value at assembly time, with no relocation (verified against
    /// aarch64 GAS on the course servers). The absolute address in `symbols`
    /// stays the answer everywhere else (branches, `ldr =`, adr, .quad).
    labels: HashMap<String, Place>,
    /// What each `Item::Sized` came to in the placement walk, for pass 2.
    sized: HashMap<(SectionKind, usize), Item>,
    /// The widest of the alignments among them, by the start of the file's
    /// part they are in.
    widest: Sizes,
    waiting: Vec<Waiting>,
    /// The `.skip` lines that fill with a value GAS has no byte for on the
    /// line, by their places, with what each read.
    late_fills: Vec<((SectionKind, usize), Placed, usize)>,
    /// What the values of each section's `Item::DataExprs` read, in order.
    data: [Vec<Placed>; 4],
    /// The size and the alignment of each of the program's `commons`.
    commons: Vec<(i64, Option<i64>)>,
    /// Absolute address of each `.text` instruction, in emission order.
    /// Pass 1d needs it to size a per-site literal pool slot for
    /// `ldr xN, =. + k`, and taking it from the placement walk is what
    /// keeps the three passes' layouts from drifting apart.
    text_instr_pcs: Vec<u64>,
    /// Byte length of each section. `.text`'s fixes where the trampolines,
    /// the literal pool and the image's fall-through boundary sit.
    sizes: [u64; 4],
    /// For a message that names a second line.
    editor_lines: &'a [usize],
    tails: &'a [bool],
    /// What the pass under way has refused so far.
    refused: Vec<EmuError>,
    /// Where an object file being made notes the names it lacks.
    left: Option<&'a Left>,
}

impl<'a> Layout<'a> {
    /// A name that nothing in an object file defines is no error yet: it is
    /// noted, and a 0 goes in its place.
    fn or_left(&self, e: EmuError) -> Result<i64, EmuError> {
        if let (Some(left), EmuError::AssemblyError { line, message }) = (self.left, &e) {
            let asked = message.strip_prefix("undefined reference to `").and_then(|rest| rest.split_once('\''));
            if let Some((name, _)) = asked {
                left.asked.borrow_mut().push((name.to_string(), *line));
                return Ok(0);
            }
        }
        Err(e)
    }

    /// The missing name whose label for now a value is counted from: GAS has no
    /// number for it.
    fn lent(&self, (value, base): Placed) -> Option<&String> {
        let lent = &self.left?.lent;
        let first = self.labels.get(lent.first()?)?;
        let into = usize::try_from(value - first.section - first.offset).ok()?;
        lent.get(into / LENT).filter(|_| base == first.section)
    }

    /// What a name stands for in an instruction on `line`: a number, or an
    /// address with the start of its section.
    fn place(&self, name: &str, line: usize) -> Option<Placed> {
        self.names.at(name, line).or_else(|| match self.labels.get(name) {
            Some(place) => Some((place.section + place.offset, place.section)),
            None => self.symbols.get(name).map(|address| (*address as i64, 0)),
        })
    }

    /// Read an expression as GAS does on its line, for `names` to finish.
    fn read(&mut self, tokens: &[Token], here: Place, line: usize) -> Result<Placed, EmuError> {
        let Layout { names, labels, .. } = self;
        names.read(tokens, &|name| labels.get(name).copied(), here, line)
    }

    /// The value of an expression in the instruction at `pc`.
    fn evaluate(&self, tokens: &[Token], pc: u64, line: usize) -> Result<Placed, EmuError> {
        evaluate_placed(tokens, &|name| self.place(name, line), (pc as i64, CODE_BASE as i64), line)
    }

    /// Whether GAS has the value of an expression by `line`: every name is
    /// defined there or above, and no address is compared, which it puts off.
    /// It needs a shift amount that early, and leaves other numbers for later.
    fn knows(&self, tokens: &[Token], line: usize) -> bool {
        if compares(tokens) && tokens.iter().any(|t| is_address(t, self, line)) {
            return false;
        }
        tokens.iter().filter_map(name_of).all(|name| self.known(name, line))
    }

    /// Whether GAS has the value of a name by `line`. It has none for `A = N`
    /// with `N` further down, however far below both `A` is used.
    fn known(&self, name: &str, line: usize) -> bool {
        self.names.known(name, line).unwrap_or_else(|| self.label_lines.get(name).is_some_and(|at| *at <= line))
    }

    /// Whether nothing in the program gives a name a value or an address. One
    /// that only has none by `line` waits for it.
    fn is_unknown(&self, name: &str, line: usize) -> bool {
        self.place(name, line).is_none() && !self.names.sets(name)
    }

    /// The first such name in an expression.
    fn unknown(&self, tokens: &[Token], line: usize) -> Option<String> {
        tokens.iter().filter_map(name_of).find(|name| self.is_unknown(name, line)).map(str::to_string)
    }

    /// The value of a slot of `width` bytes at `here`, from what the line read.
    fn slot_value(&self, read: Placed, here: Placed, width: usize, line: usize) -> Result<i64, EmuError> {
        // The fault can be of an older line, which only this one reads.
        let own = |(set, fault)| no_linked_value((if self.is_tail(line) { line } else { set }, fault));
        let (value, start) = self.names.in_data(read, here, line).map_err(own)?;
        if start > 0 && width < 4 || start != 0 && width == 1 {
            return Err(address_too_wide(width, line));
        }
        if is_cut(value, width) && is_object(read.1) {
            return Err(too_large(value, width, line));
        }
        Ok(value)
    }

    /// GAS divides by 1 in place of a 0 it has while it reads the line, and
    /// gives up on one that a name from further down brings.
    fn no_zero_below(&self, tokens: &[Token], line: usize) -> Result<(), EmuError> {
        for (at, token) in tokens.iter().enumerate() {
            let divisor = &tokens[at + 1..];
            if matches!(token.kind, TokenKind::Slash | TokenKind::Percent)
                && right_operand(divisor, &|name| self.place(name, line)) == Some(0)
                && right_operand(divisor, &|name| self.place(name, line).filter(|_| self.known(name, line))) != Some(0)
            {
                let later = divisor.iter().filter_map(name_of).find(|name| !self.known(name, line));
                return Err(no_value((line, Fault::Zero(later.unwrap_or("0").to_string()))));
            }
        }
        Ok(())
    }

    /// Every label has its place, so every name gets its value.
    fn finish_names(&mut self) {
        let symbols = &self.symbols;
        self.names.finish(&|name| symbols.get(name).map(|address| *address as i64));
        for (name, value) in self.names.first_values() {
            self.symbols.insert(name.clone(), value as u64);
        }
    }

    /// Refuse the program for the names with no value. A size that is not
    /// settled yet can make a divisor 0, so this comes after them all.
    fn check_names(&self, prog: &Program) -> Result<(), Refusals> {
        if let Some(left) = self.left {
            left.made_of.borrow_mut().extend(self.names.undefined().map(|(name, line)| (name.clone(), *line)));
        }
        // A name for one that nothing defines is most often a typo (`SIZE =
        // CUONT`), but not in the note `max = a`.
        let mut faults = self.names.faults(|line| self.is_tail(line));
        // An older definition with no value counts where a line reads it.
        if faults.is_empty() && self.names.has_faults() {
            for item in prog.sections.iter().flat_map(|section| &section.items) {
                let Item::Instruction { tokens, original_line } = item else { continue };
                // The `x0` of an instruction is the register, whatever `x0 = x1` says.
                let mut names = tokens.iter().skip(1).filter_map(name_of).filter(|name| !is_register_or_shift_keyword(name));
                if let Some((set, fault)) = names.find_map(|name| self.names.fault_at(name, *original_line)) {
                    faults.push((if self.is_tail(*original_line) { *original_line } else { *set }, fault.clone()));
                    if self.tails.is_empty() {
                        break;
                    }
                }
            }
        }
        let Some(first) = (0..faults.len()).min_by_key(|&at| faults[at].0) else { return Ok(()) };
        faults.swap(0, first);
        Err(Refusals(faults.into_iter().map(no_value).collect()))
    }

    /// Refuse a line, which ends a program with nothing after a `;`. In any
    /// other the pass goes on to tell the rest of them.
    fn refuse(&mut self, refusal: EmuError) -> Result<(), Refusals> {
        self.refused.push(refusal);
        if self.tails.is_empty() { self.end_pass() } else { Ok(()) }
    }

    fn end_pass(&mut self) -> Result<(), Refusals> {
        if self.refused.is_empty() { Ok(()) } else { Err(Refusals(std::mem::take(&mut self.refused))) }
    }

    /// The bytes that wait for their value: GAS writes each as `.byte` would.
    fn finish_fills(&mut self) -> Result<(), EmuError> {
        for &(at, read, line) in &self.late_fills {
            if let Some(Item::Reserve(count @ 1..)) = self.sized.get(&at) {
                let (count, base) = (*count, at.0.default_base() as i64);
                let unit = vec![self.slot_value(read, (base, base), 1, line)? as u8];
                self.sized.insert(at, Item::Fill { unit, count });
            }
        }
        Ok(())
    }

    /// The operands of the lines that waited, now that every name has a value.
    fn settle(&self) -> Result<Sizes, EmuError> {
        let mut sizes = self.widest.clone();
        for Waiting { at, operands, line } in &self.waiting {
            let value = |read: &Option<Placed>| {
                let e = match read.map(|read| self.names.size(read, *line)) {
                    None => return Ok(None),
                    Some(Ok((value, 0))) => return Ok(Some(value)),
                    Some(Ok(_)) => err(*line, "a label is an address and no size: write the number of bytes"),
                    Some(Err((_, fault))) => no_value((*line, fault)),
                };
                Err(no_number(SIZE, e))
            };
            sizes.insert(*at, operands.iter().map(value).collect::<Result<_, _>>()?);
        }
        Ok(sizes)
    }

    /// Of two lines that cannot both have a name, the one to refuse: what
    /// stands after a `;` gives way, and else the later one.
    fn one_too_many(&self, line: usize, other: usize) -> usize {
        match (self.is_tail(line), self.is_tail(other)) {
            (true, false) => line,
            (false, true) => other,
            _ => line.max(other),
        }
    }

    fn is_tail(&self, line: usize) -> bool {
        self.tails.get(line.wrapping_sub(1)) == Some(&true)
    }

    /// Give a name an address. A name has one in the whole program, and GAS
    /// takes it twice in one place.
    fn define(&mut self, name: &str, place: Place, line: usize) -> Result<(), EmuError> {
        if self.labels.insert(name.to_string(), place) == Some(place) {
            return Ok(());
        }
        if let Some(&other) = self.label_lines.get(name) {
            let first = editor_line(self.editor_lines, line.min(other));
            return Err(assembler::defined_twice(self.one_too_many(line, other), name, first));
        }
        if self.names.sets(name) {
            return Err(label_and_equate(name, line));
        }
        self.label_lines.insert(name.to_string(), line);
        self.symbols.insert(name.to_string(), (place.section + place.offset) as u64);
        self.names.define(name, place, line);
        Ok(())
    }

    /// Work out the size and the alignment of a `.lcomm` or a `.comm` on its line.
    fn size_common(&mut self, common: &Common) -> Result<(), EmuError> {
        let here = self.names.place(SectionKind::Bss.default_base() as i64, 0);
        let line = common.original_line;
        let mut number = |tokens: &Vec<Token>| {
            let read = self.read(tokens, here, line).map_err(|e| no_number(ABSOLUTE, e))?;
            self.names.now(read).ok_or_else(|| no_number_yet(line))
        };
        let size = number(&common.operands[0])?;
        let align = common.operands.get(1).map(number).transpose()?;
        self.commons.push((size, align));
        Ok(())
    }

    /// Place what `.lcomm` and `.comm` name after the rest of `.bss`.
    fn place_commons(&mut self, prog: &'a Program) -> Result<(), EmuError> {
        let base = SectionKind::Bss.default_base();
        // One entry for a name, as ld keeps one: the largest any file asks for.
        let mut places: Vec<(&Common, u64, u64)> = Vec::new();
        let mut seen: HashMap<&str, usize> = HashMap::new();
        for local in [true, false] {
            for (common, &(size, align)) in prog.commons.iter().zip(&self.commons).filter(|(common, _)| common.local == local) {
                // GAS leaves the name out when its size is below 0.
                let Ok(size) = u64::try_from(size) else { continue };
                let align = match u64::try_from(align.unwrap_or(0)) {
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
            let place = self.names.place(base as i64, offset as i64);
            self.define(&common.name, place, line)?;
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

/// Why a name, or a value made of some, has none.
fn no_value((line, fault): (usize, Fault)) -> EmuError {
    err(line, &match fault {
        Fault::Undefined(name) => {
            // The expression parser has the words for it.
            let token = Token { kind: TokenKind::Ident(name), line, col: 0 };
            return evaluate(&[token], &|_| None, 0, line).unwrap_err();
        }
        Fault::Operands(op, left, right) => return no_arithmetic(op, left, right, line),
        Fault::Zero(name) => format!(
            "division by zero\n`{name}` has its value from a line further down, which makes this a division \
             by 0: divide by another number"
        ),
        Fault::Circle(name) => format!(
            "symbol definition loop encountered at `{name}'\n`{name}` is made of itself: give one of the names \
             it goes through a number"
        ),
        Fault::Copy(name) => format!(
            "attempt to get value of unresolved symbol `{name}'\n`{name}` is a second name for what another line \
             sets, and only the first one can be taken away here: write that one"
        ),
        Fault::TooLong => "these names take too long to work out: set each one below the names it is made of".to_string(),
    })
}

/// The same for a line whose names ld looks up.
fn no_linked_value(fault: (usize, Fault)) -> EmuError {
    match fault {
        (line, Fault::Undefined(name)) => assembler::undefined_label(line, &name),
        fault => no_value(fault),
    }
}

/// GAS's words for an operand that is no number where it has to be one, and
/// for a size.
const ABSOLUTE: &str = "bad or irreducible absolute expression";
const SIZE: &str = ".space, .nops or .fill specifies non-absolute value";

/// Such a refusal, with what is wrong in the operand.
fn no_number(words: &str, mut why: EmuError) -> EmuError {
    if let EmuError::ParseError { message, .. } | EmuError::AssemblyError { message, .. } = &mut why {
        *message = format!("{words}\n{message}");
    }
    why
}

/// The refusal of an operand that has to be a number on its own line.
fn no_number_yet(line: usize) -> EmuError {
    let why = "this has to be a number the lines above give: write it out, or set its name above, as in `SIZE = 8`";
    no_number(ABSOLUTE, err(line, why))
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
    /// The slot of each load, in the order of their lines.
    slots: Vec<u64>,
    values: Vec<u64>,
    /// Host functions that need a trampoline, in emission order, each with
    /// the slot of its address: trampoline `i` sits at `tramp_base + i * 8`.
    trampolines: Vec<String>,
    tramp_slots: Vec<u64>,
    tramp_addr: HashMap<String, u64>,
    tramp_base: u64,
    base: u64,
}

/// What pass 2 produced: the byte writes in emission order, the
/// authoritative address -> line map, and the number of
/// instruction words that landed.
struct Emission {
    writes: Vec<(u64, Vec<u8>)>,
    line_map: Vec<(u64, u32)>,
    instruction_count: usize,
    data_spans: Vec<(u64, u64)>,
}

/// Pass 1a: walk the program in the order it was written and give each label
/// its section base plus the section's size so far, and record each `name =
/// expr` with the address it sits at, so `. - msg - 1` means that spot. What
/// a sized line comes to is kept so pass 2 walks the same layout. `sizes` has
/// the operands that an earlier walk could not read yet.
fn collect_and_place<'a>(prog: &'a Program, sizes: &Sizes) -> Result<Layout<'a>, Refusals> {
    let items = SectionKind::ALL.map(|kind| prog.section(kind).map_or(&[][..], |section| &section.items));
    let mut each = items.map(|items| items.iter());
    let sets = prog.order.iter().filter_map(|&(section, line)| match each[section as usize].next()? {
        Item::SymbolAssignment { name, .. } => Some((line, name.as_str())),
        _ => None,
    });
    let names = Names::new(sets, &prog.file_starts);
    let mut layout = Layout { names, editor_lines: &prog.editor_lines, tails: &prog.tails, ..Layout::default() };
    let mut next = [0; 4];
    // The line that took .text off a multiple of 4.
    let mut off_four = 0;
    let mut commons = prog.commons.iter().peekable();
    // Whether the last thing in .text is data, for which GAS has code start
    // on a stretch of its own.
    let mut after_data = false;
    for &(section, line) in &prog.order {
        while let Some(common) = commons.next_if(|common| common.original_line < line) {
            layout.size_common(common)?;
        }
        let at = section as usize;
        let key = (section, next[at]);
        next[at] += 1;
        let base = section.default_base();
        let offset = layout.sizes[at];
        let here = layout.names.place(base as i64, offset as i64);
        // Whether GAS has to work out the size, and whether each byte of a
        // `.skip` is a line of its own, as a `.byte` is.
        let (mut late, mut by_byte) = (false, section != SectionKind::Bss && prog.by_byte.contains(&key));
        let sized;
        let written = &items[at][key.1];
        let item = if let Item::Sized { sizing, operands } = written {
            let mut values = Vec::with_capacity(operands.len());
            let mut read = Vec::with_capacity(operands.len());
            let mut waits = false;
            for (i, tokens) in operands.iter().enumerate() {
                if tokens.is_empty() {
                    values.push(None);
                    read.push(None);
                    continue;
                }
                let words = if sizing.waits(i) { SIZE } else { ABSOLUTE };
                let placed = layout.read(tokens, here, line).map_err(|e| no_number(words, e))?;
                late |= i == 0 && is_object(placed.1);
                if *sizing == Sizing::Space && i == 1 && section != SectionKind::Bss {
                    by_byte = is_object(placed.1) || !is_fill(placed.0);
                }
                if by_byte {
                    // Then it takes the size on the line too.
                    values[0] = match read[0].map(|size| layout.names.now(size)) {
                        Some(None) => {
                            return Err(err(
                                line,
                                "unsupported variable size or fill value\nthe size or the byte to fill with has to be \
                                 a number the lines above give: set its name above, as in `SIZE = 8`",
                            )
                            .into())
                        }
                        size => size.flatten(),
                    };
                    waits = false;
                    layout.late_fills.push((key, placed, line));
                    // Past a byte too, for a count below 0.
                    values.push(Some(0x100));
                    continue;
                }
                read.push(Some(placed));
                values.push(if sizing.waits(i) && is_object(placed.1) {
                    waits = true;
                    sizes.get(&key).map_or(Some(0), |settled| settled[i])
                } else {
                    Some(layout.names.now(placed).ok_or_else(|| no_number_yet(line))?)
                });
            }
            if waits {
                layout.waiting.push(Waiting { at: key, operands: read, line });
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
                    return Err(label_and_equate(name, line).into());
                }
                let tokens = lex(body, line)?;
                let Layout { names, labels, .. } = &mut layout;
                names.set(name, &tokens, &|name| labels.get(name).copied(), here, line)?;
                0
            }
            Item::Instruction { tokens, .. } => {
                layout.names.read_instruction(tokens, line);
                if section == SectionKind::Text {
                    layout.text_instr_pcs.push(base + offset);
                    if after_data {
                        layout.names.start_stretch(base as i64, offset as i64, false);
                    }
                }
                // Data emitted into .text above this point knocked every
                // following instruction off its 4-byte boundary; report
                // it here, where the line is known, instead of letting
                // the linker blame an internal literal-pool offset.
                if section == SectionKind::Text && !offset.is_multiple_of(4) {
                    // A text after a `;` that did this gives way to the instruction.
                    layout.refuse(err(
                        if layout.is_tail(off_four) { off_four } else { line },
                        &format!(
                            "this instruction lands at a misaligned address: {} byte(s) of \
                             data sit in .text above it. Move the data under `.data` or \
                             `.section .rodata`, or add `.balign 4` between the data and the code",
                            offset % 4
                        ),
                    ))?;
                }
                // The `ldr reg, label` literal load lowers to two
                // words (pass 2); every walk must agree on the size
                // or the layouts drift apart.
                if extract_ldr_label_load(tokens, prog).is_some() { 8 } else { 4 }
            }
            Item::DataExprs { exprs, width, .. } => {
                // `.` is the slot a value goes in.
                for (i, tokens) in exprs.iter().enumerate() {
                    let here = layout.names.place(base as i64, (offset + (i * width) as u64) as i64);
                    let read = layout.read(tokens, here, line)?;
                    layout.data[at].push(read);
                }
                (exprs.len() * width) as u64
            }
            Item::Sized { .. } => unreachable!("a sized line became its item above"),
        };
        let end = offset.saturating_add(bytes);
        layout.sizes[at] = end;
        if section == SectionKind::Text && offset.is_multiple_of(4) {
            off_four = line;
        }
        layout.check_window(section, line)?;
        match item {
            _ if prog.parts[at].contains(&key.1) => layout.names.start_part(base as i64, end as i64),
            Item::AlignToBytes { bytes: 2.., .. } => layout.names.start_stretch(base as i64, end as i64, false),
            Item::Reserve(_) | Item::Fill { .. } if !by_byte && (late || bytes > 0) => {
                layout.names.start_stretch(base as i64, end as i64, !late);
            }
            _ => {}
        }
        if section == SectionKind::Text {
            after_data = match item {
                Item::Bytes(_) | Item::Reserve(_) | Item::Fill { .. } | Item::DataExprs { .. } => true,
                Item::Instruction { .. } | Item::AlignToBytes { bytes: 2.., .. } => false,
                _ => after_data,
            };
        }
    }
    for common in commons {
        layout.size_common(common)?;
    }
    layout.place_commons(prog)?;
    layout.end_pass()?;
    Ok(layout)
}

/// The alignment that opens a file's part, when an earlier walk found one in
/// the part that is written with a name.
fn widened(item: &Item, sizes: &Sizes, at: &(SectionKind, usize)) -> Option<u64> {
    let Item::AlignToBytes { bytes, .. } = item else { return None };
    let widest = sizes.get(at)?.first().copied().flatten()?;
    Some((*bytes).max(widest as u64))
}

/// Pass 1d: scan .text for `ldr xN, =expr` to size the literal pool, and
/// for `bl <libc function>` calls, which need a trampoline because BL
/// cannot reach the 0xFFFF_0000 host-stub range. Loads with one text and one
/// value share a slot. The text alone would not do: `. + 8` differs from line
/// to line, and so does a name that is set again.
fn size_literal_pool(prog: &Program, layout: &mut Layout) -> Result<Pool, Refusals> {
    let mut shared: HashMap<(String, u64), u64> = HashMap::new();
    let mut slots: Vec<u64> = Vec::new();
    let mut pool_values: Vec<u64> = Vec::new();
    // The slot, and whether this load is the first to ask for it.
    let mut slot_of = |text: String, value: u64| match shared.entry((text, value)) {
        Entry::Occupied(slot) => (*slot.get(), false),
        Entry::Vacant(slot) => {
            pool_values.push(value);
            (*slot.insert((pool_values.len() as u64 - 1) * 8), true)
        }
    };
    let mut host_trampolines: Vec<String> = Vec::new();
    let mut host_trampoline_set: HashMap<String, ()> = HashMap::new();
    let mut text_pcs = std::mem::take(&mut layout.text_instr_pcs).into_iter();
    for section in &prog.sections {
        if section.kind != SectionKind::Text {
            continue;
        }
        for item in &section.items {
            if let Item::Instruction { tokens, original_line } = item {
                let pc = text_pcs
                    .next()
                    .expect("pass 1a records one pc per .text instruction");
                match pool_load(prog, layout, tokens, pc, *original_line) {
                    Err(refusal) => layout.refuse(refusal)?,
                    Ok(Some((text, value, label))) => {
                        let (slot, first) = slot_of(text, value);
                        slots.push(slot);
                        // shortcut: a load whose label an `ldr xN, =label` above names is looked at only after a `;`,
                        // and ld refuses it too; look at each one when the programs that do this have a `.balign`.
                        let looked_at = first || layout.is_tail(*original_line);
                        if let Err(refusal) = off_a_word(label.filter(|_| looked_at), *original_line) {
                            layout.refuse(refusal)?;
                        }
                    }
                    Ok(None) => {}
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

    layout.end_pass()?;

    // Each trampoline is `LDR X16, <pool slot>; BR X16`, 8 bytes, placed
    // between .text and the pool so both the BL and the LDR reach. `+ 8`
    // (not `+ 7`) leaves at least 4 bytes after the last instruction, so
    // running off the end of .text is told apart from a `bl printf`; with
    // plain 8-alignment it would fall into the first trampoline.
    let tramp_base = CODE_BASE + ((layout.sizes[SectionKind::Text as usize] + 8) & !7);
    let tramp_bytes = (host_trampolines.len() as u64) * 8;
    let pool_base = tramp_base + tramp_bytes;

    // Each trampoline needs a pool slot that holds the host stub's real
    // 64-bit address. Pre-allocate those slots and wire the per-name
    // trampoline address into the symbol table so `bl printf` can route
    // through a synthetic `__tramp_printf` label.
    let mut tramp_addr: HashMap<String, u64> = HashMap::new();
    let mut tramp_slots: Vec<u64> = Vec::new();
    for (idx, name) in host_trampolines.iter().enumerate() {
        let addr = tramp_base + (idx as u64) * 8;
        tramp_addr.insert(name.clone(), addr);
        layout.symbols.insert(format!("__tramp_{name}"), addr);
        let host_addr = *layout.symbols.get(name).expect("host target in symbols");
        tramp_slots.push(slot_of(name.clone(), host_addr).0);
    }

    // The trampolines and literal pool are appended after .text; bound the
    // whole .text image (not just its instructions) against the 1 MiB window
    // so a large .text plus its pool cannot silently spill into .rodata.
    let image_end = pool_base + pool_values.len() as u64 * 8;
    if image_end > CODE_BASE + SECTION_WINDOW {
        return Err(EmuError::AssemblyError {
            line: 0,
            message: format!(
                ".text plus its literal pool and libc trampolines reaches {} bytes, past \
                 the 1 MiB code window. Shrink .text, or reduce the `ldr xN, =...` \
                 constants and libc calls",
                image_end - CODE_BASE
            ),
        }
        .into());
    }

    Ok(Pool {
        slots,
        values: pool_values,
        trampolines: host_trampolines,
        tramp_slots,
        tramp_addr,
        tramp_base,
        base: pool_base,
    })
}

/// What an instruction loads from the pool, if it does: the text and the value
/// its slot goes by, and for `ldr xN, label` where the label is.
fn pool_load(
    prog: &Program,
    layout: &Layout,
    tokens: &[Token],
    pc: u64,
    line: usize,
) -> Result<Option<(String, u64, Option<Placed>)>, EmuError> {
    if let Some((operand, dest)) = extract_ldr_eq_operand(tokens) {
        if dest.fp && !is_literal(operand, pc, layout, line) {
            return Err(no_literal(prog, tokens, line));
        }
        layout.no_zero_below(tokens, line).map_err(|_| no_literal(prog, tokens, line))?;
        let value = evaluate_linked(operand, layout, pc, line).or_else(|e| layout.or_left(e))? as u64;
        return Ok(Some((stringify_tokens(operand), value, None)));
    }
    let Some((_, _, text)) = extract_ldr_label_load(tokens, prog) else { return Ok(None) };
    layout.no_zero_below(tokens, line)?;
    // The label's address goes into the pool like an `ldr xN, =label`
    // constant would; the two forms share a slot when both appear.
    if let Some(name) = layout.unknown(&tokens[3..], line) {
        layout.or_left(assembler::undefined_label(line, &name))?;
        return Ok(Some((text, 0, None)));
    }
    // For its refusals: no linker can double an address.
    let placed = try_evaluate_operand(&text, pc, layout, line)?;
    let value = evaluate_linked(&tokens[3..], layout, pc, line)? as u64;
    Ok(Some((text, value, placed)))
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
fn emit_image(prog: &Program, layout: &Layout, pool: &Pool) -> Result<Emission, Refusals> {
    // Name the pieces this pass reads, so the emission below says
    // `pool_base` the way the pass that produced it does.
    let Pool { slots, values: pool_values, tramp_slots, .. } = pool;
    let tramp_base = pool.tramp_base;
    let pool_base = pool.base;

    let mut slots = slots.iter();
    let mut writes: Vec<(u64, Vec<u8>)> = Vec::new();
    let mut line_map: Vec<(u64, u32)> = Vec::new();
    let mut instruction_count: usize = 0;
    let mut data_spans: Vec<(u64, u64)> = Vec::new();
    let expanded_lines: Vec<&str> = prog.expanded_source.lines().collect();
    let written_lines = OnceCell::new();
    // Each with whether it is only for code outside of .text.
    let mut refusals = Vec::new();

    for section in &prog.sections {
        let base = section.kind.default_base();
        let mut offset: u64 = 0;
        let mut data = layout.data[section.kind as usize].iter();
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
                    // fall-through executes cleanly, after zeros up to the
                    // first whole word; data sections stay zero-filled by
                    // the fresh pages. Pad words are not student
                    // instructions, so they get no line-map entry and no
                    // instruction_count bump.
                    if let Some(fill) = fill {
                        writes.push((base + offset, vec![*fill; pad as usize]));
                    } else if section.kind == SectionKind::Text && pad >= 4 {
                        let nops = crate::decoder::NOP_WORD.to_le_bytes().repeat((pad / 4) as usize);
                        writes.push((base + offset + pad - nops.len() as u64, nops));
                    }
                    offset += pad;
                }
                Item::SymbolAssignment { .. } => {}
                Item::DataExprs { exprs, width, original_line } => {
                    // Deferred data slots: every label now has an address, so
                    // what each value read on its line has a value too.
                    let mut bytes = Vec::with_capacity(exprs.len() * width);
                    for (i, read) in data.by_ref().take(exprs.len()).enumerate() {
                        let here = base + offset + (i * width) as u64;
                        let here = (here as i64, base as i64);
                        let value = match layout.slot_value(*read, here, *width, *original_line) {
                            // No linker puts an address in one byte.
                            Err(e) if *width > 1 => layout.or_left(e).and_then(|zero| {
                                if layout.names.can_link(*read, here, *original_line) {
                                    return Ok(zero);
                                }
                                let what = crate::frontend::parser::stringify_tokens_space(&exprs[i]);
                                let advice = "the linker adds a number to a name of another file, or takes a label of the line's own section away";
                                Err(err(*original_line, &format!("can't resolve {what}\n{advice}")))
                            }),
                            Ok(value) if section.kind == SectionKind::Bss && value != 0 => Err(not_in_bss(NON_ZERO_IN_BSS, *original_line)),
                            value => value,
                        };
                        let value = match value {
                            Err(refusal) if !prog.tails.is_empty() => {
                                refusals.push((false, refusal));
                                0
                            }
                            value => value?,
                        };
                        bytes.extend_from_slice(&value.to_le_bytes()[..*width]);
                    }
                    writes.push((base + offset, bytes));
                    offset += (exprs.len() * width) as u64;
                }
                Item::Instruction { tokens, original_line } => {
                    let pc = base + offset;
                    let encoded = encode(prog, layout, pool, section.kind, (&expanded_lines, &written_lines), &mut slots, (tokens, *original_line, pc));
                    let (word, second) = match encoded.or_else(|e| layout.or_left(e).map(|zero| (zero as u32, None))) {
                        Err(refusal) if !prog.tails.is_empty() => {
                            refusals.push((section.kind != SectionKind::Text, refusal));
                            (0, extract_ldr_label_load(tokens, prog).map(|_| 0))
                        }
                        encoded => encoded?,
                    };
                    // Record the authoritative pc -> line entry for
                    // every instruction (all are .text, as `encode` sees to);
                    // trampolines and the literal pool are emitted
                    // separately below and intentionally get no entries.
                    for word in [Some(word), second].into_iter().flatten() {
                        writes.push((base + offset, word.to_le_bytes().to_vec()));
                        line_map.push((base + offset, *original_line as u32));
                        offset += 4;
                        instruction_count += 1;
                    }
                }
            }
        }
        if section.kind != SectionKind::Text {
            data_spans.push((base, base + layout.sizes[section.kind as usize]));
        }
    }

    if !refusals.is_empty() {
        // GAS takes that code, and a text that is refused here may have brought the `.data` above it.
        if refusals.iter().any(|(outside, refusal)| !outside && refusal.line().is_some_and(|line| layout.is_tail(line))) {
            refusals.retain(|(outside, _)| !outside);
        }
        return Err(Refusals(refusals.into_iter().map(|(_, refusal)| refusal).collect()));
    }

    // Emit host-call trampolines. Each is `LDR X16, <pool slot>; BR X16`
    // with the pool slot holding the real host stub address. Two
    // instructions per trampoline = 8 bytes.
    for (idx, slot) in tramp_slots.iter().enumerate() {
        let addr = tramp_base + (idx as u64) * 8;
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

    Ok(Emission {
        writes,
        line_map,
        instruction_count,
        data_spans,
    })
}

/// The word of an instruction, and the second one of a load from a label.
/// `lines` are the program's, `written` the same before their constants were
/// folded, split only for a refusal, and `slots` the literal pool's for the
/// loads still to come.
fn encode<'a>(
    prog: &'a Program,
    layout: &Layout,
    pool: &Pool,
    section: SectionKind,
    (lines, written): (&[&str], &OnceCell<Vec<&'a str>>),
    slots: &mut impl Iterator<Item = &'a u64>,
    (tokens, line, pc): (&[Token], usize, u64),
) -> Result<(u32, Option<u32>), EmuError> {
    // Pass 1d only scans .text, so code elsewhere has no pool
    // slot or trampoline (`ldr xN, =sym` would panic, `bl
    // printf` would branch to garbage). The course toolchain
    // faults at run time; here we say so while the line is known.
    let quoted = || written_line(written.get_or_init(|| prog.written_source.lines().collect()), tokens);
    if section != SectionKind::Text {
        assembler::check_mnemonic(&quoted(), line)?;
        return Err(EmuError::AssemblyError {
            line,
            message: format!(
                "this instruction is under `{}`, where the data goes: `.text` goes on a line above the first instruction",
                section.name()
            ),
        });
    }
    if let Some((load, reg, _)) = extract_ldr_label_load(tokens, prog) {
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
        let slot_addr = pool.base + slots.next().expect("the pool has a slot for each load");
        let word1 =
            encode_ldr_literal(true, addr_reg, slot_addr as i64 - pc as i64)?;
        let word2 = assembler::encode_line_absolute(
            &format!("{load} {reg}, [x{addr_reg}]"),
            pc + 4,
            &layout.symbols,
            line,
        )?;
        return Ok((word1, Some(word2)));
    }
    let word = if let Some((_, dest)) = extract_ldr_eq_operand(tokens) {
        let slot_addr = pool.base + slots.next().expect("the pool has a slot for each load");
        let byte_offset = slot_addr as i64 - pc as i64;
        let v = if dest.fp { 1 << 26 } else { 0 };
        encode_ldr_literal(dest.opc == 1, dest.idx, byte_offset)? | v
    } else {
        // Rewrite `bl <hostname>` to hop through the
        // trampoline so the out-of-range synthetic host
        // address becomes reachable. Operating on the
        // tokens directly handles tab whitespace and
        // trailing token noise.
        let mut tokens_owned = tokens.to_vec();
        let redirected =
            redirect_bl_to_trampoline_tokens(&mut tokens_owned, &pool.tramp_addr);
        let raw = lines.get(line - 1).copied().unwrap_or("");
        let stripped = strip_leading_labels(raw);
        if stripped.is_empty() {
            return Err(EmuError::AssemblyError {
                line,
                message: "nothing to assemble on this line: a \
                          label needs a `:` after it, and an \
                          instruction needs a mnemonic"
                    .into(),
            });
        }
        let encode = |text: &str| {
            assembler::encode_line_absolute(text, pc, &layout.symbols, line)
        };
        let as_written = |e: EmuError, encoded: &str| assembler::quote_as_written(e, encoded, &stripped, &quoted());
        // Resolve aliases and constant expressions into
        // plain numeric literals so the legacy encoder
        // sees `[sp, -32]!` instead of `[sp, alloc]!`.
        let line_text = if let Some(name) =
            extract_bl_target(&tokens_owned)
                .filter(|name| tokens_owned.len() == 2 && !layout.names.sets(name))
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
                &|operand| named_operand(operand, prog, layout, pc, line),
                line,
            )
            .map_err(|e| as_written(e, &stripped))?;
            layout.no_zero_below(tokens, line)?;
            // GAS looks the instruction up before it reads what follows.
            lower_operands(&stripped, pc, layout, line)
                .map_err(|e| assembler::check_mnemonic(&stripped, line).err().unwrap_or(e))?
        };
        encode(&line_text)
            .or_else(|e| match address_as_zero(&line_text, tokens, layout, line) {
                Some(text) => encode(&text),
                None => Err(e),
            })
            .map_err(|e| as_written(e, &line_text))?
    };
    Ok((word, None))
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
        "`main` is here, but the code that starts a program (gcc has its own `_start`) cannot see it: \
         `.global main` goes on the line above `main:`"
    } else if main_is_global {
        "`.global main` is here, but no line is called `main`: `main:` goes above main's first instruction"
    } else {
        "every program starts at `main`, and no line here is called that: `.global main` and then `main:` go \
         above the first instruction"
    };
    format!("{UNDEFINED_MAIN}\n{guidance}")
}

/// Return the operand of an `ldr xN, =<expr>` pseudo and the destination, or None if the instruction is something else. A pool slot is
/// 8 bytes, so a q register keeps its encoder's error.
fn extract_ldr_eq_operand(
    tokens: &[crate::frontend::lexer::Token],
) -> Option<(&[Token], LdrDest)> {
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
    let operand = &tokens[4 + hash..];
    (!runs_on(operand)).then_some((operand, dest))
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

/// Evaluate a value the linker fills in: a literal-pool constant or an
/// address operand. GAS leaves a name nothing defines to ld there, so the
/// error opens with ld's line, as it does on the servers.
fn evaluate_linked(
    tokens: &[crate::frontend::lexer::Token],
    layout: &Layout,
    here: u64,
    line: usize,
) -> Result<i64, EmuError> {
    let missing = std::cell::Cell::new(None);
    evaluate(
        tokens,
        &|name| {
            let value = layout.place(name, line).map(|(value, _)| value);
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
fn resolve_relocatable_operand(text: &str, layout: &Layout, here: u64, line: usize) -> Result<u64, EmuError> {
    let tokens = lex(text, line)?;
    Ok(evaluate_linked(&tokens, layout, here, line)? as u64)
}

/// True when an operand is a plain label name with no expression around
/// it.
fn is_bare_identifier(s: &str) -> bool {
    !s.is_empty()
        && s.chars()
            .all(|c| c.is_alphanumeric() || c == '_' || c == '.' || c == '$')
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
        let is_label = is_bare_identifier(last) && last != "." && !layout.names.sets(last);
        // An address or a shift there is the encoder's to refuse.
        if !is_label && !tail.contains('[') && !assembler::is_modifier(last, false) {
            let number = if adrp { last } else { last.trim_start_matches('#') };
            let value = resolve_relocatable_operand(number, layout, pc, ln)? as i64;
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
    if let Some(name) = value.and_then(|value| layout.lent(value)) {
        return Some(Named::Unknown(name.clone()));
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
    assembler::quote_as_written(e, &checked, &checked, &written_line(&prog.written_source.lines().collect::<Vec<_>>(), tokens))
}

/// An instruction as it stands in the source's lines, which GNU as quotes back.
fn written_line(written: &[&str], tokens: &[Token]) -> String {
    strip_leading_labels(written.get(tokens[0].line - 1).copied().unwrap_or(""))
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
        let value = resolve_relocatable_operand(name, layout, pc, ln)?;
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
        let is_name = is_plain_ident(body) && !is_register_or_shift_keyword(body) && !assembler::is_condition(body);
        if is_name && layout.is_unknown(body, ln) {
            return Err(assembler::undefined_symbol(ln, body, body));
        }
        return Ok(trimmed.to_string());
    }
    let value = try_evaluate_operand(body, pc, layout, ln).map_err(|e| {
        let unknown = lex(body, ln).ok().and_then(|tokens| layout.unknown(&tokens, ln));
        unknown.map_or(e, |name| assembler::undefined_symbol(ln, &name, body))
    })?;
    if let Some(name) = value.and_then(|value| layout.lent(value)) {
        return Err(assembler::undefined_symbol(ln, name, body));
    }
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

pub(super) fn is_register_or_shift_keyword(s: &str) -> bool {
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
/// line comments so the underlying encoder doesn't see them.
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
        assert_eq!(strip_leading_labels("here: mov w3, ';' // a comment"), "mov w3, ';'");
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
