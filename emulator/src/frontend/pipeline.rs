//! The assembler and linker for hosted CPSC 355 source: parses, gives every
//! label an address, builds the literal pool for `ldr xN, =expr`, and
//! returns a `LinkedImage` the CPU loader writes into memory as-is.
//!
//! Ordinary instructions go back through `assembler::encode_line_absolute`
//! as their post-m4 source line, so every encoding the older assembler
//! knows keeps working. `ldr xN, =expr` is handled here because that
//! encoder does not accept `=` in an operand.

use std::collections::HashMap;

use crate::assembler;
use crate::cpu::{CODE_BASE, HOST_STUB_BASE, SECTION_WINDOW};
use crate::errors::EmuError;
use crate::frontend::expr::evaluate;
use crate::frontend::lexer::{lex, parse_char_literal, Token, TokenKind};
use crate::frontend::linker::encode_ldr_literal;
use crate::frontend::parser::parse;
use crate::frontend::sections::{align_padding, Item, Program, SectionKind};
use crate::hosted::HostTable;
use crate::layout::{ARGV_BASE, HOST_STUB_WINDOW};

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
/// in runs whose lines never go down: a run ends only where a later
/// section or round of the linker goes back up the file, so a lookup
/// binary-searches a few runs. GAS treats `=` as `.set`, which is
/// positional: a use takes the nearest definition above it, or the first
/// one when it sits above them all (verified against aarch64-linux-gnu-as).
/// So two files in one workspace can each write `len = . - msg`. Labels
/// stay file-wide, as in GAS.
type EquateDefs = HashMap<String, Vec<Vec<(usize, u64)>>>;

/// The value `name` holds at 1-based source `line`. Equates resolve
/// positionally; labels, host stubs and trampolines come from the flat
/// table, where they are visible from anywhere.
fn symbol_at(
    name: &str,
    line: usize,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
) -> Option<i64> {
    let Some(runs) = equates.get(name) else {
        return symbols.get(name).map(|v| *v as i64);
    };
    // The last definition at or above `line` in each run; among runs, the
    // nearest line, and on a tie the later run, as it was recorded later.
    let mut best: Option<(usize, u64)> = None;
    for run in runs {
        let i = run.partition_point(|(at, _)| *at <= line);
        if let Some(&(at, value)) = i.checked_sub(1).map(|i| &run[i]) {
            if best.is_none_or(|(chosen, _)| at >= chosen) {
                best = Some((at, value));
            }
        }
    }
    match best {
        Some((_, value)) => Some(value as i64),
        // Above every definition: GAS resolves a forward reference to the
        // first binding the symbol receives.
        None => first_equate(runs).map(|v| v as i64),
    }
}

/// The value recorded first on the lowest line a name is defined on.
fn first_equate(runs: &[Vec<(usize, u64)>]) -> Option<u64> {
    runs.iter().map(|run| run[0]).min_by_key(|(at, _)| *at).map(|(_, v)| v)
}

/// Record one resolved equate definition. The flat table keeps the FIRST
/// value so that every reader that treats it as a plain map
/// (`looks_like_expression`'s membership test, `LinkedImage.symbols`, the
/// legacy encoder's label lookup) sees one value per name.
fn record_equate(
    name: &str,
    line: usize,
    value: u64,
    symbols: &mut HashMap<String, u64>,
    equates: &mut EquateDefs,
) {
    symbols.entry(name.to_string()).or_insert(value);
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
    let mut layout = collect_and_place(prog)?;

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

    resolve_equates(&mut layout)?;
    let pool = size_literal_pool(prog, &mut layout)?;
    let emission = emit_image(prog, &layout, &pool)?;
    let entry_point = resolve_entry_point(prog, &layout)?;

    Ok(LinkedImage {
        writes: emission.writes,
        entry_point,
        instruction_count: emission.instruction_count,
        text_base: CODE_BASE,
        text_end: CODE_BASE + layout.text_len,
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

/// Where everything landed, worked out before a single byte is emitted.
/// The layout passes fill it in and pass 2 walks the identical layout from
/// it, so the two can never disagree about a size or an address.
struct Layout {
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
    /// `.skip <expr>` byte counts, resolved during the placement walk and
    /// reused by pass 2 rather than evaluated a second time.
    reserve_sizes: HashMap<(SectionKind, usize), u64>,
    /// Absolute address of each `.text` instruction, in emission order.
    /// Pass 1d needs it to size a per-site literal pool slot for
    /// `ldr xN, =. + k`, and taking it from the placement walk is what
    /// keeps the three passes' layouts from drifting apart.
    text_instr_pcs: Vec<u64>,
    /// Byte length of `.text`, which fixes where the trampolines, the
    /// literal pool and the image's fall-through boundary sit.
    text_len: u64,
    /// `name = expr` assignments still waiting on a symbol, as
    /// (name, body, the address the line sits at, 1-based source line).
    assignments: Vec<(String, String, u64, usize)>,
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

/// Pass 1a: give each label its section base plus running offset, and
/// record each `name = expr` with the address it sits at, so `. - msg - 1`
/// means that spot. An assignment that already resolves is folded now,
/// since `.skip STACKSIZE * 4` needs it during this walk; the rest wait
/// for pass 1c. Reserve sizes are kept so pass 2 walks the same layout.
///
/// Sections sit one `cpu::SECTION_WINDOW` apart, so a section that
/// outgrows it would silently share addresses with the next one. The check
/// runs here, while the offending line is known.
fn collect_and_place(prog: &Program) -> Result<Layout, EmuError> {
    let mut symbols: HashMap<String, u64> = HashMap::new();
    let mut equates: EquateDefs = HashMap::new();
    let mut text_len: u64 = 0;
    let mut assignments: Vec<(String, String, u64, usize)> = Vec::new();
    let mut reserve_sizes: HashMap<(SectionKind, usize), u64> = HashMap::new();
    let mut label_lines: HashMap<String, usize> = HashMap::new();
    let mut label_offsets: HashMap<String, u64> = HashMap::new();
    let mut text_instr_pcs: Vec<u64> = Vec::new();
    for section in &prog.sections {
        let base = section.kind.default_base();
        let mut offset: u64 = 0;
        let mut last_line: usize = 0;
        for (idx, item) in section.items.iter().enumerate() {
            match item {
                Item::Label { name, original_line } => {
                    last_line = *original_line;
                    if let Some(first) = label_lines.get(name) {
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            // The first line is GAS's own wording, quotes included.
                            message: format!(
                                "symbol `{name}' is already defined\n\
                                 `{name}:` first appears on line {first}: give this one a \
                                 different name (labels are file-wide, not per-function)"
                            ),
                        });
                    }
                    if symbols.contains_key(name) {
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            message: format!(
                                "label `{name}` collides with the `{name} = ...` \
                                 constant defined earlier; rename one of them"
                            ),
                        });
                    }
                    label_lines.insert(name.clone(), *original_line);
                    symbols.insert(name.clone(), base + offset);
                    label_offsets.insert(name.clone(), offset);
                }
                Item::Bytes(b) => offset += b.len() as u64,
                Item::Reserve(n) => offset = offset.saturating_add(*n),
                Item::AlignToBytes { bytes, max_skip } => {
                    offset += align_padding(offset, *bytes, *max_skip);
                }
                Item::SymbolAssignment { name, body, original_line } => {
                    last_line = *original_line;
                    if let Some(first) = label_lines.get(name) {
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            message: format!(
                                "`{name} = ...` collides with the label `{name}:` \
                                 on line {first}; rename one of them"
                            ),
                        });
                    }
                    // Every definition is folded and recorded, not just the
                    // first: a redefined name has one value per site and
                    // each use takes the one above it. Folding here rather
                    // than waiting for pass 1c is what lets `.skip
                    // STACKSIZE * 4` size during this very walk.
                    if let Some(v) =
                        try_evaluate_at(body, base + offset, &symbols, &equates, *original_line)
                    {
                        record_equate(name, *original_line, v as u64, &mut symbols, &mut equates);
                        continue;
                    }
                    assignments.push((name.clone(), body.clone(), base + offset, *original_line));
                }
                Item::Instruction { tokens, original_line } => {
                    last_line = *original_line;
                    if section.kind == SectionKind::Text {
                        text_instr_pcs.push(base + offset);
                    }
                    // Data emitted into .text above this point knocked every
                    // following instruction off its 4-byte boundary; report
                    // it here, where the line is known, instead of letting
                    // the linker blame an internal literal-pool offset.
                    if section.kind == SectionKind::Text && !offset.is_multiple_of(4) {
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            message: format!(
                                "this instruction lands at a misaligned address: {} byte(s) of \
                                 data sit in .text above it. Move the data under `.data` or \
                                 `.section .rodata`, or add `.balign 4` between the data and the code",
                                offset % 4
                            ),
                        });
                    }
                    // The `ldr reg, label` literal load lowers to two
                    // words (pass 2); every walk must agree on the size
                    // or the layouts drift apart.
                    offset += if extract_ldr_label_load(tokens).is_some() {
                        8
                    } else {
                        4
                    };
                }
                Item::DataExprs { exprs, width, original_line } => {
                    last_line = *original_line;
                    offset += (exprs.len() * width) as u64;
                }
                Item::ReserveExpr { tokens, original_line } => {
                    last_line = *original_line;
                    let value = evaluate(
                        tokens,
                        &|name| symbol_at(name, *original_line, &symbols, &equates),
                        (base + offset) as i64,
                        *original_line,
                    )?;
                    if value < 0 {
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            message: ".skip needs a non-negative byte count".into(),
                        });
                    }
                    reserve_sizes.insert((section.kind, idx), value as u64);
                    offset = offset.saturating_add(value as u64);
                }
            }
            if offset > SECTION_WINDOW {
                return Err(EmuError::AssemblyError {
                    line: last_line,
                    message: format!(
                        "{} has grown past its 1 MiB window ({} bytes so far) and would \
                         overlap the next section's addresses. Shrink the data or .skip \
                         reservations (check any `NAME = ...` size for a typo)",
                        section.kind.name(),
                        offset
                    ),
                });
            }
        }
        if section.kind == SectionKind::Text {
            text_len = offset;
        }
    }

    Ok(Layout {
        symbols,
        equates,
        label_lines,
        label_offsets,
        reserve_sizes,
        text_instr_pcs,
        text_len,
        assignments,
    })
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
            if let Some(first) = layout.label_lines.get(name) {
                return Err(EmuError::AssemblyError {
                    line: *line,
                    message: format!(
                        "`{name} = ...` collides with the label `{name}:` \
                         on line {first}; rename one of them"
                    ),
                });
            }
            if let Some(v) =
                try_evaluate_at(body, *here, &layout.symbols, &layout.equates, *line)
            {
                record_equate(
                    name,
                    *line,
                    v as u64,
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
    // a division by zero, a cycle. Re-run the evaluation WITHOUT the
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
        if let Some(value) = first_equate(runs) {
            layout.symbols.insert(name.clone(), value);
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
                if let Some((target_text, dot_relative, _)) = extract_ldr_eq_operand(tokens) {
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
                if let Some((_, _, label_text)) = extract_ldr_label_load(tokens) {
                    // The label's address goes into the pool like an
                    // `ldr xN, =label` constant would; the two forms
                    // share a slot when both appear.
                    if let std::collections::hash_map::Entry::Vacant(slot) =
                        pool_slots.entry((label_text, None))
                    {
                        let Layout { symbols, equates, label_offsets, .. } = &layout;
                        // For its refusals: no linker can double an address.
                        try_evaluate_operand(&slot.key().0, 0, symbols, equates, label_offsets, *original_line)?;
                        let value = resolve_relocatable_operand(
                            &slot.key().0,
                            symbols,
                            equates,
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
    let tramp_base = CODE_BASE + ((layout.text_len + 8) & !7);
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

/// Pass 2: emit bytes for every section, then the literal pool.
fn emit_image(prog: &Program, layout: &Layout, pool: &Pool) -> Result<Emission, EmuError> {
    // Name the pieces this pass reads, so the emission below says
    // `symbols` and `pool_base` the way the passes that produced them do.
    let Layout { symbols, equates, label_offsets, reserve_sizes, .. } = layout;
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
            match item {
                Item::Label { .. } => {}
                Item::Bytes(b) => {
                    writes.push((base + offset, b.clone()));
                    offset += b.len() as u64;
                }
                Item::Reserve(n) => offset += n,
                Item::ReserveExpr { .. } => {
                    // Sized during pass 1a; pages arrive zero-filled, so
                    // reserving is just the same offset hop again.
                    offset += reserve_sizes[&(section.kind, idx)];
                }
                Item::AlignToBytes { bytes, max_skip } => {
                    let pad = align_padding(offset, *bytes, *max_skip);
                    // GAS fills a .text alignment gap with NOPs so a
                    // fall-through executes cleanly; data sections stay
                    // zero-filled by the fresh pages. Pad words are not
                    // student instructions, so they get no line-map entry
                    // and no instruction_count bump.
                    if section.kind == SectionKind::Text && offset.is_multiple_of(4) {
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
                        let here = base + offset + (i * width) as u64;
                        let value =
                            evaluate_linked(group, symbols, equates, here, *original_line)?;
                        let le = value.to_le_bytes();
                        bytes.extend_from_slice(&le[..*width]);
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
                        return Err(EmuError::AssemblyError {
                            line: *original_line,
                            message: format!(
                                "instruction in the {} section. Add a `.text` \
                                 directive above your code",
                                section.kind.name()
                            ),
                        });
                    }
                    let pc = base + offset;
                    if let Some((load, reg, label_text)) = extract_ldr_label_load(tokens) {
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
                            let written = prog.written_source.lines().nth(tokens[0].line - 1);
                            let written = strip_leading_labels(written.unwrap_or(""));
                            assembler::quote_as_written(e, encoded, &stripped, &written)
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
                                &|operand| label_offset(operand, prog, layout, pc, *original_line),
                                *original_line,
                            )
                            .map_err(|e| as_written(e, &stripped))?;
                            lower_operands(
                                &stripped,
                                pc - crate::cpu::CODE_BASE,
                                symbols,
                                equates,
                                label_offsets,
                                *original_line,
                            )?
                        };
                        encode(&line_text)
                            .or_else(|e| match address_as_zero(&line_text, tokens, prog, layout) {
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
            data_spans.push((base, base + offset));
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
const UNDEFINED_MAIN: &str = "undefined reference to `main'";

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
        "`main:` is here but not global, so the startup code \
         cannot see it: add `.global main` on the line above `main:`"
    } else if main_is_global {
        "`.global main` is declared but no line defines \
         the label: add `main:` above main's first instruction"
    } else {
        "no line defines `main:`, where every program starts: add `.global main` \
         and then `main:` above the first instruction"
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
    // tokens: ident(ldr), ident(reg), comma, equals, ...
    let (TokenKind::Ident(reg), TokenKind::Comma, TokenKind::Equals) =
        (&tokens[1].kind, &tokens[2].kind, &tokens[3].kind)
    else {
        return None;
    };
    let dest = parse_ldr_dest(reg).filter(|dest| dest.opc < 2)?;
    // The operand text is everything after the '='; stringify tokens.
    let operand = &tokens[4..];
    let dot_relative = operand.iter().any(|t| matches!(t.kind, TokenKind::Dot));
    Some((stringify_tokens(operand), dot_relative, dest))
}

/// Recognize the GAS `ldr <reg>, <label-expr>` literal-load form (no
/// brackets, no `=`, no `#`): load the value AT the label's address.
/// `ldrsw` has it too. Returns the mnemonic, the destination register text
/// and the operand's textual key.
/// Bare-register tails (`ldr x0, x1`), addressing modes, `=expr` pool
/// loads, and `#imm` all keep their existing paths and their existing
/// errors; so does any destination the lowering cannot emit.
fn extract_ldr_label_load(
    tokens: &[crate::frontend::lexer::Token],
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
    if tail.iter().any(|t| {
        matches!(
            t.kind,
            TokenKind::LBracket | TokenKind::Equals | TokenKind::Hash
        )
    }) {
        return None;
    }
    if let TokenKind::Ident(first_name) = &first.kind {
        if is_register_or_shift_keyword(first_name) {
            return None;
        }
    }
    parse_ldr_dest(reg).filter(|dest| load == "ldr" || dest.opc == 1 && !dest.fp)?;
    Some((load, reg.clone(), stringify_tokens(tail)))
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
/// against that.
fn try_evaluate_at(
    body: &str,
    here: u64,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    line: usize,
) -> Option<i64> {
    let tokens = lex(body, line).ok()?;
    evaluate(
        &tokens,
        &|name| symbol_at(name, line, symbols, equates),
        here as i64,
        line,
    )
    .ok()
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
fn lower_operands(
    line: &str,
    pc: u64,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    label_offsets: &HashMap<String, u64>,
    ln: usize,
) -> Result<String, EmuError> {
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
        let is_label = is_bare_identifier(last) && last != "." && !equates.contains_key(last);
        // An address or a shift there is the encoder's to refuse.
        if !is_label && !tail.contains('[') && !assembler::is_modifier(last, false) {
            let here = pc + CODE_BASE;
            let number = if adrp { last } else { last.trim_start_matches('#') };
            // For its refusals: no linker can double an address.
            try_evaluate_operand(number, pc, symbols, equates, label_offsets, ln)?;
            let value = resolve_relocatable_operand(number, symbols, equates, here, ln)? as i64;
            // Every address is at or past the start of the code.
            let is_address = !adrp && value >= CODE_BASE as i64;
            target = (if is_address { value - here as i64 } else { value }).to_string();
        }
        if head.is_empty() {
            return Ok(format!("{mnemonic} {target}"));
        }
        let head = rewrite_operand_list(head, pc, symbols, equates, label_offsets, ln, 0)?;
        return Ok(format!("{mnemonic} {head}, {target}"));
    }
    let rewritten = rewrite_operand_list(tail, pc, symbols, equates, label_offsets, ln, 0)?;
    Ok(format!("{mnemonic} {rewritten}"))
}

/// The number GNU as puts in for an operand that is an address, a label or
/// `.`, alone or with a number: how far it is from the start of its section.
/// For a global label it puts 0, since filling that in is left to ld. `None`
/// for an operand that is no address: the distance between two labels is not.
fn label_offset(operand: &str, prog: &Program, layout: &Layout, pc: u64, line: usize) -> Option<u64> {
    let operand = operand.trim_start_matches('#');
    let tokens = lex(operand, line).ok()?;
    let mut addresses = tokens.iter().filter_map(|t| match &t.kind {
        TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) if layout.label_offsets.contains_key(name) => {
            Some(prog.globals.contains(name))
        }
        TokenKind::Dot => Some(false),
        _ => None,
    });
    let (is_global, None) = (addresses.next()?, addresses.next()) else {
        return None;
    };
    if is_global {
        return Some(0);
    }
    let Layout { symbols, equates, label_offsets, .. } = layout;
    let value = try_evaluate_operand(operand, pc - CODE_BASE, symbols, equates, label_offsets, line);
    Some(value.ok().flatten().map_or(0, |(value, _)| value as u64))
}

/// A line whose last operand is an address that became a number, with 0 in
/// that place, for the three instructions that lose nothing by it: Linux
/// ignores svc's number, GNU as reads `.` beside fcmp as 0.0, and `mov sp`
/// then leaves sp alone. The number is a distance from the start of the
/// section, which the program's joined files may move here, so it is no
/// reason to refuse the line.
fn address_as_zero(line: &str, tokens: &[Token], prog: &Program, layout: &Layout) -> Option<String> {
    let (head, number) = line.rsplit_once(' ')?;
    number.parse::<i64>().ok()?;
    let head = head.to_ascii_lowercase();
    let is_address = |t: &Token| match &t.kind {
        TokenKind::Dot => true,
        TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) => {
            layout.label_offsets.contains_key(name) || head == "svc" && equate_of_label(name, prog, layout)
        }
        _ => false,
    };
    match head.as_str() {
        _ if !tokens.iter().any(is_address) => None,
        "mov sp," => Some("mov xzr, 0".to_string()),
        _ => (head == "svc" || head.starts_with("fcmp")).then(|| format!("{head} 0")),
    }
}

/// Whether `name = expr` gives a name to an address: its value is one, and
/// `expr` is more than a number.
fn equate_of_label(name: &str, prog: &Program, layout: &Layout) -> bool {
    let is_address = layout.symbols.get(name).is_some_and(|at| (CODE_BASE..ARGV_BASE).contains(at));
    is_address
        && prog.sections.iter().flat_map(|section| &section.items).any(|item| match item {
            Item::SymbolAssignment { name: defined, body, .. } => {
                defined == name && body.contains(|c: char| c.is_ascii_alphabetic() || matches!(c, '_' | '.'))
            }
            _ => false,
        })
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
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    label_offsets: &HashMap<String, u64>,
    ln: usize,
    depth: usize,
) -> Result<String, EmuError> {
    let mut out: Vec<String> = Vec::new();
    let segments = split_top_level_commas(s);
    for seg in segments {
        out.push(rewrite_operand(seg.trim(), pc, symbols, equates, label_offsets, ln, depth)?);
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
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    label_offsets: &HashMap<String, u64>,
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
        if is_bare_identifier(name) {
            return match symbols.get(name) {
                Some(addr) => Ok(format!("{}", addr & 0xFFF)),
                None => Err(assembler::undefined_label(ln, name)),
            };
        }
        // A relocatable expression, not just a bare symbol: gcc writes
        // `:lo12:.LC0+19` when it addresses the middle of an object. The
        // addend folds into the address BEFORE the low-12 mask, which is
        // the whole reason this cannot be a lookup plus an add.
        let value = resolve_relocatable_operand(name, symbols, equates, pc, ln)?;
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
            rewrite_operand_list(inside, pc, symbols, equates, label_offsets, ln, depth + 1)?;
        return Ok(format!("[{rewritten_inside}{trailer}"));
    }
    // `lsl SIZE - 1`, `sxtw #ONE`: the amount is an expression of its own.
    // The encoder refuses one that is an address, as it stands.
    let (keyword, amount) = assembler::split_keyword(trimmed);
    if !amount.is_empty()
        && (keyword.eq_ignore_ascii_case("msl") || assembler::is_modifier(keyword, true))
        && !symbols.contains_key(trimmed)
    {
        let amount = amount.strip_prefix('#').unwrap_or(amount).trim();
        let value = if looks_like_expression(amount, symbols) {
            try_evaluate_operand(amount, pc, symbols, equates, label_offsets, ln)?
        } else {
            None
        };
        return Ok(match value {
            Some((value, false)) => format!("{keyword} {value}"),
            _ => trimmed.to_string(),
        });
    }
    // Strip a leading `#` while evaluating; the legacy encoder accepts
    // either form, so we emit the decimal literal without the hash.
    let body = trimmed.strip_prefix('#').unwrap_or(trimmed).trim();
    if !looks_like_expression(body, symbols) {
        return Ok(trimmed.to_string());
    }
    match try_evaluate_operand(body, pc, symbols, equates, label_offsets, ln)? {
        Some((value, _)) => Ok(format!("{value}")),
        None => Ok(trimmed.to_string()),
    }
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
    // Contains any expression operator or `.`-current-address.
    let has_op = body
        .chars()
        .any(|c| matches!(c, '+' | '-' | '*' | '/' | '&' | '|' | '^' | '~' | '(' | ')' | '.' | '<' | '>' | '%'));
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
/// about immediate ranges when a macro name is typo'd. The value comes with
/// whether it is an address, given as its distance from its section's start.
fn try_evaluate_operand(
    body: &str,
    pc: u64,
    symbols: &HashMap<String, u64>,
    equates: &EquateDefs,
    label_offsets: &HashMap<String, u64>,
    ln: usize,
) -> Result<Option<(i64, bool)>, EmuError> {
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
    // A defined label names its section-relative offset here, the way GAS
    // resolves a label inside an instruction's immediate field (no
    // relocation exists for those bits, so GAS folds the symbol's raw
    // section offset, verified against the course servers). Equates and
    // everything else keep their absolute values from `symbol_at`.
    let value = evaluate(
        &tokens,
        &|name| match label_offsets.get(name) {
            Some(off) => Some(*off as i64),
            None => symbol_at(name, ln, symbols, equates),
        },
        pc as i64,
        ln,
    )?;
    let section = |t: &Token| match &t.kind {
        TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) if label_offsets.contains_key(name) => {
            symbols.get(name).map(|at| at & !(SECTION_WINDOW - 1))
        }
        TokenKind::Dot => Some(CODE_BASE),
        _ => None,
    };
    // An equate of a label holds the address itself, so a sum with one in it
    // says nothing here.
    let equate_of_address = |t: &Token| match &t.kind {
        TokenKind::Ident(name) if equates.contains_key(name) => {
            symbol_at(name, ln, symbols, equates).is_some_and(|at| at >= CODE_BASE as i64)
        }
        _ => false,
    };
    if !tokens.iter().any(|t| section(t).is_some()) || tokens.iter().any(equate_of_address) {
        return Ok(Some((value, false)));
    }
    // With the addresses themselves in place of the distances, an address
    // moves by its section's base. GAS can take away a label of the same
    // section as what stands before it, or one of this section, and has a
    // number then. Anything else did arithmetic on an address that no linker
    // can finish.
    let placed = evaluate(&tokens, &|name| symbol_at(name, ln, symbols, equates), (pc + CODE_BASE) as i64, ln)?;
    let moved = placed.wrapping_sub(value);
    // `8 - lab` or `end - lab`, but not `-lab`: the minus stands after a value.
    let less_address = || {
        let bare: Vec<&Token> = tokens.iter().filter(|t| !matches!(t.kind, TokenKind::LParen)).collect();
        bare.windows(3).any(|t| {
            let after_value = matches!(
                t[0].kind,
                TokenKind::Ident(_) | TokenKind::IntLit(_) | TokenKind::CharLit(_) | TokenKind::RParen
            );
            after_value && matches!(t[1].kind, TokenKind::Minus) && section(t[2]).is_some()
        })
    };
    let base = |moved: i64| SECTIONS.iter().any(|kind| kind.default_base() as i64 == moved);
    let is_number = moved == 0 || base(moved + CODE_BASE as i64) || moved == -(CODE_BASE as i64) && less_address();
    if is_number || base(moved) {
        return Ok(Some((value, !is_number)));
    }
    if moved < 0 && less_address() {
        // GAS says it "can't resolve" a symbol of its own making here.
        return Err(err(
            ln,
            "an address in another section cannot be taken away here: load it with `ldr x9, =label` and \
             subtract in registers",
        ));
    }
    Err(address_arithmetic(&tokens, &section, ln))
}

const SECTIONS: [SectionKind; 4] =
    [SectionKind::Text, SectionKind::Data, SectionKind::Rodata, SectionKind::Bss];

/// GAS's words for an operator with an address on one side or on both.
fn address_arithmetic(tokens: &[Token], section: &dyn Fn(&Token) -> Option<u64>, ln: usize) -> EmuError {
    let is_operator = |t: &Token| {
        !matches!(
            t.kind,
            TokenKind::Ident(_) | TokenKind::DirectiveIdent(_) | TokenKind::Dot | TokenKind::IntLit(_)
                | TokenKind::CharLit(_) | TokenKind::LParen | TokenKind::RParen
        )
    };
    let sums = |t: &Token| matches!(t.kind, TokenKind::Plus | TokenKind::Minus);
    let at = tokens
        .iter()
        .position(|t| is_operator(t) && !sums(t))
        .or_else(|| tokens.iter().rposition(is_operator))
        .unwrap_or(0);
    let name = |side: Option<u64>| {
        let kind = SECTIONS.iter().find(|kind| Some(kind.default_base()) == side);
        kind.map_or("*ABS*", |kind| kind.name())
    };
    let (before, after) = (&tokens[..at], &tokens[at + 1..]);
    let right = name(after.iter().find_map(section));
    let sides = if before.is_empty() {
        format!("operand ({right} section)")
    } else {
        format!("operands ({} and {right} sections)", name(before.iter().rev().find_map(section)))
    };
    let operator = stringify_tokens(&tokens[at..=at]);
    err(
        ln,
        &format!(
            "invalid {sides} for `{operator}'\nonly a number can be added to an address or taken from it \
             here: load the address with `ldr x9, =label` and do the arithmetic in registers"
        ),
    )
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
        if end == 0 || bytes.get(end) != Some(&b':') {
            break;
        }
        s = s[end + 1..].trim_start();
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
