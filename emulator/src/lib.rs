pub mod argv;
pub mod assembler;
pub mod cpu;
pub mod decoder;
pub mod errors;
pub mod executor;
pub mod fpu;
pub mod frames;
pub mod frontend;
pub mod hosted;
pub mod layout;
pub mod memory;
pub mod mistake;
pub mod registers;
pub mod snapshot;
#[cfg(test)]
mod test_support;

#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;
use serde::Serialize;

#[allow(unused_imports)]
use cpu::{Cpu, StepOutcome};
use frontend::directives::{DIRECTIVES, DIRECTIVES_DETECTED_ANYWHERE};
use frontend::m4::{self, opens_with};
use frontend::statements::Semicolon;

/// Decide whether the source uses the hosted cpsc 355 feature set
/// (sections, `.global main`, libc BLs, m4 defines). The bare-metal
/// examples hit none of these so they keep the legacy single-`.text`
/// path. Single source of truth: TypeScript callers go through the
/// wasm-bindgen wrapper rather than maintaining their own list.
pub fn detect_hosted_mode(source: &str) -> bool {
    // Strip // and # comments, and what follows a `;`, so fragments inside
    // them don't trigger. That text counts only where it is a statement of
    // the hosted set, below.
    let clean: String = source
        .lines()
        .map(|l| {
            let without_line_comment = match l.find("//") {
                Some(p) => &l[..p],
                None => l,
            };
            match without_line_comment.find(';') {
                Some(p) => &without_line_comment[..p],
                None if l.trim_start().starts_with('#') => "",
                None => without_line_comment,
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let lower = clean.to_lowercase();
    // The directive set is the parser's own table, not a second hand-kept
    // list beside it. A hand-kept second list drifts: `.section`,
    // `.dword`, `.type` and `.size` are directives the parser understands,
    // and a file whose only directive is one of them would take the legacy
    // path. `define(` stays an extra term because m4 runs before the
    // directives are parsed. A row added since counts only as a statement:
    // a bare program may have a label like `.end_loop`.
    let (anywhere, as_statement) = DIRECTIVES.split_at(DIRECTIVES_DETECTED_ANYWHERE);
    if anywhere.iter().any(|directive| lower.contains(directive))
        || lower.contains("define(")
        || lower.lines().any(|line| as_statement.iter().any(|directive| opens_with(line, directive)))
        || source.contains(';') && source.lines().any(|line| m4::statements_on(line)[1..].iter().any(|text| is_hosted_statement(text)))
    {
        return true;
    }
    // Collapse whitespace runs so `bl   printf` and `bl\tprintf` detect the
    // same as `bl printf`. A `bl` to one of the stubs detection reads needs
    // the hosted pipeline; a stub added after them is never read, so it
    // cannot move a program that already runs from one path to the other.
    let normalized = lower.split_whitespace().collect::<Vec<_>>().join(" ");
    for stub in hosted::STUBS[..hosted::ROWS_DETECTED_ANYWHERE].iter().filter(|stub| stub.callable) {
        let pat = format!("bl {}", stub.name);
        if normalized.contains(&pat) {
            return true;
        }
    }
    false
}

/// Whether a text after a `;` is a directive, a define or a call to a stub
/// that detection reads, and no note with a word of theirs in it.
fn is_hosted_statement(text: &str) -> bool {
    let calls = |stub: &hosted::Stub| stub.callable && text.split_whitespace().eq(["bl", stub.name]);
    let directive = DIRECTIVES.iter().any(|directive| opens_with(text, directive));
    directive && frontend::statements::may_start(text)
        || text.trim_start().starts_with("define(")
        || hosted::STUBS[..hosted::ROWS_DETECTED_ANYWHERE].iter().any(calls)
}

/// Wasm-bindgen wrapper. The TS frontend imports this through the WASM
/// module so it never has to maintain a parallel list of directives or
/// libc names.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(js_name = detectHostedMode)]
pub fn detect_hosted_mode_js(source: &str) -> bool {
    detect_hosted_mode(source)
}

/// One band of the emulator's address space as the memory panel labels it.
/// `start` is inclusive and `end` exclusive; both are u32 per the boundary
/// convention `flatten_line_map` documents.
#[derive(Serialize)]
pub struct MemoryRegionJs {
    pub name: &'static str,
    pub start: u32,
    pub end: u32,
}

/// The address bands a program can touch, in address order. Each row is the
/// band's full fixed window (the heap row is the whole malloc range, not how
/// far malloc has reached), since the panel labels an address by the band it
/// falls in. Built outside the wasm boundary so a native test can pin every
/// row to the loader constant it comes from.
pub fn memory_map() -> Vec<MemoryRegionJs> {
    let section = |name, base: u64| MemoryRegionJs {
        name,
        start: base as u32,
        end: (base + cpu::SECTION_WINDOW) as u32,
    };
    vec![
        section(".text", cpu::CODE_BASE),
        section(".rodata", cpu::RODATA_BASE),
        section(".data", cpu::DATA_BASE),
        section(".bss", cpu::BSS_BASE),
        MemoryRegionJs {
            name: "argv",
            start: argv::ARGV_BASE as u32,
            end: (argv::ARGV_BASE + argv::ARGV_MAX_BYTES as u64) as u32,
        },
        MemoryRegionJs {
            name: "heap",
            start: hosted::heap::HEAP_BASE as u32,
            end: hosted::heap::HEAP_LIMIT as u32,
        },
        MemoryRegionJs {
            name: "stack",
            start: cpu::STACK_FLOOR as u32,
            end: cpu::STACK_BASE as u32,
        },
        MemoryRegionJs {
            name: "host stubs",
            start: cpu::HOST_STUB_BASE as u32,
            end: (cpu::HOST_STUB_BASE + cpu::HOST_STUB_COUNT * cpu::HOST_STUB_STRIDE) as u32,
        },
    ]
}

/// Wasm-bindgen wrapper, mirroring `detectHostedMode`: the map is fixed for
/// the life of the module, so the caller reads it once at init and keeps it
/// rather than maintaining a parallel copy of the layout in TypeScript.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen(js_name = memoryMap)]
pub fn memory_map_js() -> JsValue {
    serde_wasm_bindgen::to_value(&memory_map()).unwrap()
}

/// The external call a paused pc sits inside: which libc function, and the
/// call site it was reached from. A hosted call takes three steps (two
/// trampoline words, then the synthetic stub address), none of which is a
/// line the student wrote, so the stepping UI reads this to name the call
/// and hold the marker on the `bl`.
pub struct HostCallContext {
    pub name: String,
    pub call_site_pc: u64,
    /// Editor line of the call site, when the line map resolves it.
    pub call_site_line: Option<u32>,
}

/// The external call the cpu's pc sits inside, or `None` when the pc is an
/// instruction the program itself holds. `line_map` is the flat
/// `[addr, line, ...]` map the wasm wrapper carries.
///
/// The call site is LR-4 (LR holds the return address, so the word before
/// it is the `bl`), read at run time because one trampoline serves every
/// call site of a function.
pub fn host_call_context(cpu: &Cpu, line_map: &[u32]) -> Option<HostCallContext> {
    let name = cpu.host_call_name(cpu.regs.read_pc())?.to_string();
    // Not `HostTable::call_site`: the two trampoline words are inside the call too.
    let call_site_pc = cpu.regs.read_gpr(30, true).wrapping_sub(4);
    let call_site_line = line_at(line_map, call_site_pc);
    Some(HostCallContext { name, call_site_pc, call_site_line })
}

/// Editor line of `pc` in the flat `[addr, line, ...]` map.
fn line_at(line_map: &[u32], pc: u64) -> Option<u32> {
    let target = pc as u32;
    line_map
        .as_chunks::<2>()
        .0
        .iter()
        .find(|pair| pair[0] == target)
        .map(|pair| pair[1])
}

/// `call_card`'s header length, and its numbers per conversion: the
/// conversion's place in the format, where its argument came from, what
/// went wrong, the argument and what scanf stored there (each as low and
/// high 32 bits), how many bytes it stored or its %s read, its place in the
/// text, and the length of the data label the argument falls in (0 for
/// none) with how far into it.
pub const CALL_HEADER: usize = 11;
pub const CALL_ROW: usize = 13;

/// The printf or scanf call the last step ran, as the call card's numbers:
/// a header (kind, step, the branch that made the call, w0 as a signed
/// number, whether the call stopped the program, rows, conversions, format
/// bytes kept (`CallRecord::fmt`) and in all, text bytes kept and in all),
/// `CALL_ROW` numbers
/// per row, then the format's bytes, the text's, and each row's label name
/// followed, on a printf row, by the first `MAX_CALL_BYTES` its %s read
/// (its `size` says how many it read).
/// Empty when the last step ran neither.
pub fn call_card(cpu: &Cpu) -> Vec<f64> {
    let call = cpu.last_call();
    if call.kind == 0 || call.step != cpu.steps_taken() {
        return Vec::new();
    }
    let mut out = vec![
        call.kind.into(),
        call.step as f64,
        call.call_pc as f64,
        call.result as i32 as f64,
        u8::from(call.failed).into(),
        call.rows.len() as f64,
        call.conversions as f64,
        call.fmt.len() as f64,
        call.fmt_len as f64,
        call.text.len() as f64,
        call.text_len as f64,
    ];
    let mut row_bytes = Vec::new();
    let mut strings = call.strings.as_slice();
    for row in &call.rows {
        let (label, into) = data_label(&cpu.symbols, row.arg).unwrap_or(("", 0));
        row_bytes.extend_from_slice(label.as_bytes());
        if call.kind == hosted::CALL_PRINTF {
            let (read, rest) = strings.split_at((row.size as usize).min(hosted::MAX_CALL_BYTES));
            row_bytes.extend_from_slice(read);
            strings = rest;
        }
        out.extend_from_slice(&[
            row.fmt_start as f64,
            row.fmt_end as f64,
            row.source as f64,
            row.code.into(),
            f64::from(row.arg as u32),
            f64::from((row.arg >> 32) as u32),
            f64::from(row.stored as u32),
            f64::from((row.stored >> 32) as u32),
            row.size as f64,
            row.text_start as f64,
            row.text_end as f64,
            label.len() as f64,
            into as f64,
        ]);
    }
    for &b in call.fmt.iter().chain(&call.text).chain(&row_bytes) {
        out.push(b.into());
    }
    out
}

/// The label in .rodata, .data or .bss at or below `addr` in its section,
/// and how far past it `addr` is. Of two labels at one address, the one
/// first in the alphabet, so the answer does not hang on hash order.
fn data_label(symbols: &std::collections::HashMap<String, u64>, addr: u64) -> Option<(&str, u64)> {
    let base = [cpu::RODATA_BASE, cpu::DATA_BASE, cpu::BSS_BASE]
        .into_iter()
        .find(|base| (*base..base + cpu::SECTION_WINDOW).contains(&addr))?;
    symbols
        .iter()
        .filter(|&(_, &at)| (base..=addr).contains(&at))
        .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
        .map(|(name, &at)| (name.as_str(), addr - at))
}

#[cfg(target_arch = "wasm32")]
fn outcome_to_js(outcome: &StepOutcome) -> (&'static str, Option<i64>) {
    match outcome {
        StepOutcome::Advance => ("advance", None),
        StepOutcome::Halted => ("halted", None),
        StepOutcome::WaitingForInput => ("waiting", None),
        StepOutcome::Sleeping(_) => ("sleeping", None),
        StepOutcome::Exited(code) => ("exited", Some(*code)),
    }
}


/// WASM-exposed emulator wrapping the core CPU.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub struct Emulator {
    cpu: Cpu,
    /// Flat `[addr, line, ...]` map from address to editor line, from the
    /// most recent hosted assemble. Empty on the bare-metal path and after a
    /// failed assemble, which tells the web layer to count source lines
    /// instead. Kept here rather than on `cpu` because it is not execution
    /// state.
    line_map: Vec<u32>,
    /// The slots each function names, from the same assemble: what the
    /// frames view draws inside each activation. Empty beside an empty
    /// line map.
    frame_layout: frames::layout::FrameLayout,
}

/// Flatten the linker's `(addr, line)` pairs into the flat `[addr, line,
/// ...]` array the TS boundary consumes. Every cpsc 355 address fits in
/// u32 (the host-stub range tops out at `0xFFFF_FFFF`), matching the
/// `take_dirty_addrs` convention.
#[cfg(target_arch = "wasm32")]
fn flatten_line_map(pairs: &[(u64, u32)]) -> Vec<u32> {
    let mut out = Vec::with_capacity(pairs.len() * 2);
    for (addr, line) in pairs {
        out.push(*addr as u32);
        out.push(*line);
    }
    out
}

/// pc crosses as an f64 here and in the run results: serde refuses a u64
/// above 2^53 (a `ret` to an lr a %s overrun filled with ASCII), and the
/// `.unwrap()` then traps the wasm.
#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct StepResultJs {
    pc: f64,
    halted: bool,
    error: Option<String>,
    /// Editor line of the instruction the error names, when the line map
    /// can resolve it. None when there is no error or no mapping.
    error_line: Option<u32>,
    /// "advance" | "halted" | "waiting" | "sleeping" | "exited"
    outcome: &'static str,
    /// Populated when outcome == "exited".
    exit_code: Option<i64>,
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct RunResultJs {
    pc: f64,
    halted: bool,
    steps_executed: u32,
    hit_breakpoint: bool,
    error: Option<String>,
    /// Editor line of the instruction the error names (see StepResultJs).
    error_line: Option<u32>,
    /// Milliseconds the program's last nanosleep asked to pause, when the
    /// run stopped for one. A real-time runner waits this out then calls
    /// run again; a batch runner just calls run again immediately.
    sleep_ms: Option<f64>,
}

/// `run_to`'s result: RunResultJs's fields plus the goal's two stops.
#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct RunToJs {
    pc: f64,
    halted: bool,
    steps_executed: u32,
    hit_breakpoint: bool,
    error: Option<String>,
    error_line: Option<u32>,
    sleep_ms: Option<f64>,
    reached: bool,
    bad_return: bool,
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct LintWarningJs {
    line: usize,
    message: String,
}

/// One `frames::check` finding as `lint_source` hands it over: `check` is
/// the rule, the frame's bytes, then each slot's offset and width (0 and 0
/// for none); `names` the function's and the slots' names as written ("" for
/// none).
#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct FrameCheckJs<'a> {
    line: u32,
    check: [f64; 6],
    names: [&'a str; 3],
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
#[serde(untagged)]
enum LintJs<'a> {
    Lint(LintWarningJs),
    Frame(FrameCheckJs<'a>),
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct M4ResultJs {
    success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_line: Option<u32>,
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct RegistersJs {
    /// X0-X30 as hex strings (BigInt-safe)
    gpr: Vec<String>,
    sp: String,
    pc: String,
    nzcv: u8,
}

#[cfg(target_arch = "wasm32")]
#[derive(Serialize)]
struct HostCallJs {
    name: String,
    call_site_pc: u32,
    call_site_line: Option<u32>,
}

#[cfg(target_arch = "wasm32")]
#[derive(Default, Serialize)]
struct AssembleResultJs {
    success: bool,
    /// The refusal as a terminal prints it, and its line: what `mistake` has
    /// in parts.
    error: Option<String>,
    error_line: Option<usize>,
    instruction_count: usize,
    mistake: Option<mistake::Mistake>,
    /// `[line, column, runs]` for the text after each `;` (`Semicolon`), left
    /// out with the next for a program with none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    semicolons: Vec<u32>,
    /// `[pc, start, end]` for each instruction of a line with a `;`: the
    /// columns its text is on, from 1 in UTF-16 units, the end left out.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    statements: Vec<u32>,
    /// Of an object file (`frontend::pipeline::Object`).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    needs: Vec<(String, usize)>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    offers: Vec<String>,
}

#[cfg(target_arch = "wasm32")]
impl AssembleResultJs {
    fn refuse(&mut self, mistake: mistake::Mistake) {
        (self.error, self.error_line) = (Some(mistake.printed()), Some(mistake.line));
        self.mistake = Some(mistake);
    }
}

/// `Semicolon`s as the flat numbers the web reads.
pub fn semicolon_numbers(semicolons: &[Semicolon]) -> Vec<u32> {
    semicolons.iter().flat_map(|one| [one.line as u32, one.column as u32, u32::from(one.runs)]).collect()
}

/// `LinkedImage::on_the_line` in columns of the source, blanks left out.
pub fn statement_columns(source: &str, line_map: &[(u64, u32)], on_the_line: &[(u64, std::ops::Range<usize>)]) -> Vec<u32> {
    if on_the_line.is_empty() {
        return Vec::new();
    }
    let lines: Vec<&str> = source.lines().collect();
    let units = |text: &str| text.encode_utf16().count() as u32;
    let mut out = Vec::with_capacity(on_the_line.len() * 3);
    // The line, and how much of it is counted: a line can hold them all.
    let mut counted = (0, 0, 0);
    for (pc, place) in on_the_line {
        let at = frames::layout::line_at(line_map, *pc) as usize;
        let Some(line) = at.checked_sub(1).and_then(|at| lines.get(at)) else { continue };
        if counted.0 != at || counted.1 > place.start {
            counted = (at, 0, 0);
        }
        counted = (at, place.start, counted.2 + units(&line[counted.1..place.start]));
        let text = &line[place.clone()];
        let start = counted.2 + units(text) - units(text.trim_start()) + 1;
        out.extend([*pc as u32, start, start + units(text.trim())]);
    }
    out
}

/// The D view of the register file, as `get_fp_registers` hands it to
/// the UI: the low 64 bits of each entry, `0x` plus 16 hex digits.
pub fn fp_register_strings(regs: &registers::RegisterFile) -> Vec<String> {
    (0..32)
        .map(|i| format!("0x{:016x}", regs.read_fpr_bits(i)))
        .collect()
}

/// The whole register file, as `get_vector_registers` hands it to the
/// UI: all 128 bits of each entry, `0x` plus 32 hex digits.
pub fn vector_register_strings(regs: &registers::RegisterFile) -> Vec<String> {
    (0..32)
        .map(|i| format!("0x{:032x}", regs.read_fpr_q(i)))
        .collect()
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
impl Emulator {
    /// Create a fresh emulator with default memory layout.
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        // install panic hook so Rust panics surface as readable JS errors
        console_error_panic_hook::set_once();
        Self { cpu: Cpu::new(), line_map: Vec::new(), frame_layout: Default::default() }
    }

    /// Assemble source text and load the resulting program. Sources that
    /// reach for hosted features (`.text`/`.data`/`.bss`/`.rodata`, or
    /// `.global main`, or any `bl <libc>`) go through the section-aware
    /// pipeline; everything else keeps the legacy single-`.text` path so
    /// the bare-metal examples retain their exact byte-for-byte layout.
    pub fn assemble_and_load(&mut self, source: &str) -> JsValue {
        self.load(source, &[])
    }

    /// `assemble_and_load`, plus argc/argv written at `argv::ARGV_BASE` for
    /// `main(int argc, char **argv)`. `args` is argv[1..]: the loader
    /// supplies argv[0] (`./program`) itself. Bare-metal sources ignore
    /// args, since only a hosted `main` reads them.
    pub fn assemble_and_load_with_args(
        &mut self,
        source: &str,
        args: Vec<String>,
    ) -> JsValue {
        let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        self.load(source, &arg_refs)
    }

    /// Whether `source` builds, with the machine left as it is: as a program,
    /// in the words of `assemble_and_load`, or as an `object` file, which leaves
    /// the names it lacks to the linker and hands them over.
    pub fn try_build(&self, source: &str, object: bool) -> JsValue {
        let host = &self.cpu.host;
        let mut result = AssembleResultJs::default();
        let mut told = |semicolons: &[Semicolon]| result.semicolons = semicolon_numbers(semicolons);
        let built = if object {
            frontend::pipeline::build_object(source, host).and_then(|(object, semicolons)| {
                told(&semicolons);
                object.map(|object| (0, object))
            })
        } else if detect_hosted_mode(source) {
            frontend::pipeline::build_hosted(source, host).and_then(|built| {
                told(&built.semicolons);
                built.image.map(|image| (image.instruction_count, Default::default()))
            })
        } else {
            assembler::build_bare(source).and_then(|built| {
                told(&built.semicolons);
                built.code.map(|code| (code.len(), Default::default()))
            })
        };
        match built {
            Ok((count, object)) => {
                (result.success, result.instruction_count) = (true, count);
                (result.needs, result.offers) = (object.needs, object.offers);
            }
            Err(e) if object => result.refuse(mistake::read_object(source, host, e)),
            Err(e) => result.refuse(mistake::read(source, host, e)),
        }
        serde_wasm_bindgen::to_value(&result).unwrap()
    }

    /// Both load exports' one body, so a hosted change lands once.
    fn load(&mut self, source: &str, args: &[&str]) -> JsValue {
        // Each assemble replaces the line map; clear it up front so a
        // failed assemble or the bare-metal path leaves it empty and the
        // web layer falls back to the legacy line-count heuristic.
        self.line_map.clear();
        self.frame_layout = Default::default();
        let mut result = AssembleResultJs::default();
        let built = if detect_hosted_mode(source) {
            self.cpu.reset();
            self.load_hosted(source, args, &mut result)
        } else {
            self.load_bare(source, &mut result)
        };
        if let Err(e) = built {
            result.refuse(mistake::read(source, &self.cpu.host, e));
        }
        serde_wasm_bindgen::to_value(&result).unwrap()
    }

    /// Build and load a hosted program. What the build refuses is for
    /// `mistake` to word.
    fn load_hosted(&mut self, source: &str, args: &[&str], result: &mut AssembleResultJs) -> Result<(), errors::EmuError> {
        let built = frontend::pipeline::build_hosted(source, &self.cpu.host)?;
        result.semicolons = semicolon_numbers(&built.semicolons);
        let image = built.image?;
        self.line_map = flatten_line_map(&image.line_map);
        result.statements = statement_columns(source, &image.line_map, &image.on_the_line);
        match self.cpu.load_linked_image_with_args(&image, args) {
            Ok(()) => {
                self.frame_layout = frames::layout::frame_layout(source, &image, &self.cpu.mem);
                (result.success, result.instruction_count) = (true, image.instruction_count);
            }
            Err(e) => result.error = Some(e.to_string()),
        }
        Ok(())
    }

    /// The same for a bare-metal program.
    fn load_bare(&mut self, source: &str, result: &mut AssembleResultJs) -> Result<(), errors::EmuError> {
        let built = assembler::build_bare(source)?;
        result.semicolons = semicolon_numbers(&built.semicolons);
        let code = built.code?;
        self.line_map = flatten_line_map(&built.line_map);
        result.statements = statement_columns(source, &built.line_map, &built.on_the_line);
        self.cpu.reset();
        self.cpu.load_program(&code);
        (result.success, result.instruction_count) = (true, code.len());
        Ok(())
    }

    /// Resolve the editor line for a runtime stop. The calm-halt boundary
    /// leaves PC on the faulting instruction; a fault raised inside a host
    /// stub (printf, scanf, a syscall helper) reports the CALL site instead,
    /// recovered from LR-4, because stub addresses are synthetic and never
    /// appear in the line map.
    fn error_line_for(&self, pc: u64) -> Option<u32> {
        // The fell-off-the-end halt stops one word past the image; point
        // the marker at the LAST mapped instruction line, the place the
        // missing ret belongs.
        if self.cpu.text_end() == Some(pc) {
            return self.line_map.chunks_exact(2).last().map(|pair| pair[1]);
        }
        let target = self.cpu.host.call_site(pc, self.cpu.regs.read_gpr(30, true)) as u32;
        let line = |pc: u32| self.line_map.chunks_exact(2).find(|pair| pair[0] == pc).map(|pair| pair[1]);
        // A jump out of the program is the work of the `ret` or `br` it ran last.
        line(target).or_else(|| line(self.cpu.last_program_pc() as u32))
    }

    /// Execute one instruction.
    pub fn step(&mut self) -> JsValue {
        match self.cpu.step() {
            Ok(result) => {
                let (outcome, exit_code) = outcome_to_js(&result.outcome);
                let error_line = result
                    .error
                    .as_ref()
                    .and_then(|_| self.error_line_for(result.pc));
                serde_wasm_bindgen::to_value(&StepResultJs {
                    pc: result.pc as f64,
                    halted: result.halted,
                    error: result.error,
                    error_line,
                    outcome,
                    exit_code,
                })
                .unwrap()
            }
            Err(e) => serde_wasm_bindgen::to_value(&StepResultJs {
                pc: self.cpu.regs.read_pc() as f64,
                halted: true,
                error: Some(e.to_string()),
                error_line: self.error_line_for(self.cpu.regs.read_pc()),
                outcome: "error",
                exit_code: None,
            })
            .unwrap(),
        }
    }

    /// Step one instruction backward using the snapshot ring. Returns
    /// the same tagged result shape as `step` so the JS side can share
    /// its handler; `outcome` is whatever state the CPU landed in after
    /// restoring the previous frame.
    pub fn step_back(&mut self) -> JsValue {
        let outcome = self.cpu.step_back();
        let (outcome_str, exit_code) = outcome_to_js(&outcome);
        serde_wasm_bindgen::to_value(&StepResultJs {
            pc: self.cpu.regs.read_pc() as f64,
            halted: self.cpu.is_halted(),
            error: None,
            error_line: None,
            outcome: outcome_str,
            exit_code,
        })
        .unwrap()
    }

    /// Whether `step_back` would have a frame to restore.
    pub fn can_step_back(&self) -> bool {
        self.cpu.can_step_back()
    }

    /// Save the current CPU state under `name`. Overwrites any existing
    /// save with the same name; named saves survive `reset()`.
    pub fn save_state(&mut self, name: &str) {
        self.cpu.save_state(name.to_string());
    }

    /// Restore a previously-saved state. Returns `true` on success,
    /// `false` when no save by that name exists.
    pub fn load_state(&mut self, name: &str) -> bool {
        self.cpu.load_state(name)
    }

    /// Delete a named save. Returns `true` when a save existed.
    pub fn delete_state(&mut self, name: &str) -> bool {
        self.cpu.delete_state(name)
    }

    /// Sorted list of every named save currently held.
    pub fn list_states(&self) -> Vec<String> {
        self.cpu.state_names()
    }

    /// Run until breakpoint, halt, error, or max_steps reached.
    pub fn run_until_break(&mut self, max_steps: u32) -> JsValue {
        match self.cpu.run_until_break(max_steps) {
            Ok(result) => {
                let error_line = result
                    .error
                    .as_ref()
                    .and_then(|_| self.error_line_for(result.pc));
                let sleep_ms = self
                    .cpu
                    .take_pending_sleep_ns()
                    .map(|ns| ns as f64 / 1_000_000.0);
                serde_wasm_bindgen::to_value(&RunResultJs {
                    pc: result.pc as f64,
                    halted: result.halted,
                    steps_executed: result.steps_executed,
                    hit_breakpoint: result.hit_breakpoint,
                    error: result.error,
                    error_line,
                    sleep_ms,
                }).unwrap()
            }
            Err(e) => serde_wasm_bindgen::to_value(&RunResultJs {
                pc: self.cpu.regs.read_pc() as f64,
                halted: true,
                steps_executed: 0,
                hit_breakpoint: false,
                error: Some(e.to_string()),
                error_line: self.error_line_for(self.cpu.regs.read_pc()),
                sleep_ms: None,
            }).unwrap(),
        }
    }

    /// `run_until_break` with a goal: stop once the call stack is `depth`
    /// deep or shallower back in the program's own code, or once the pc is
    /// `pc`; a negative number leaves that half off. `lo` and `hi`, when
    /// given, are the editor line gdb's next and step leave (`Until::range`),
    /// and `into` makes it step (`Until::into`).
    pub fn run_to(
        &mut self,
        max_steps: u32,
        depth: f64,
        pc: f64,
        lo: Option<f64>,
        hi: Option<f64>,
        into: Option<bool>,
    ) -> JsValue {
        let until = cpu::Until {
            depth: (depth >= 0.0).then_some(depth as u64),
            pc: (pc >= 0.0).then_some(pc as u64),
            range: lo.zip(hi).map(|(lo, hi)| (lo as u64, hi as u64)),
            into: into == Some(true),
        };
        let (result, error_line) = match self.cpu.run_until(max_steps, until) {
            Ok(result) => {
                let line = result.error.as_ref().and_then(|_| self.error_line_for(result.pc));
                (result, line)
            }
            Err(e) => {
                let pc = self.cpu.regs.read_pc();
                let result = cpu::RunResult {
                    pc,
                    halted: true,
                    steps_executed: 0,
                    hit_breakpoint: false,
                    error: Some(e.to_string()),
                    reached: false,
                    bad_return: false,
                };
                (result, self.error_line_for(pc))
            }
        };
        let sleep_ms = self.cpu.take_pending_sleep_ns().map(|ns| ns as f64 / 1_000_000.0);
        serde_wasm_bindgen::to_value(&RunToJs {
            pc: result.pc as f64,
            halted: result.halted,
            steps_executed: result.steps_executed,
            hit_breakpoint: result.hit_breakpoint,
            error: result.error,
            error_line,
            sleep_ms,
            reached: result.reached,
            bad_return: result.bad_return,
        })
        .unwrap()
    }

    /// Reset CPU to initial state (keeps breakpoints).
    pub fn reset(&mut self) {
        self.cpu.reset();
    }

    /// Read the program counter.
    pub fn get_pc(&self) -> u64 {
        self.cpu.regs.read_pc()
    }

    /// Read a single general-purpose register (0-30). Index 31 returns 0 (XZR).
    pub fn get_register(&self, index: u8) -> u64 {
        self.cpu.regs.read_gpr(index, true)
    }

    /// Set a general-purpose register (0-30) before a run. The loader leaves
    /// x19 to x28 at 0, where a register put back from the wrong place looks
    /// kept: the practice checker runs once more with a value in each.
    pub fn set_register(&mut self, index: u8, value: u64) {
        self.cpu.regs.write_gpr(index, true, value);
    }

    /// Read the stack pointer.
    pub fn get_sp(&self) -> u64 {
        self.cpu.regs.read_sp()
    }

    /// Read NZCV flags packed into a u8: N=bit3, Z=bit2, C=bit1, V=bit0.
    pub fn get_nzcv(&self) -> u8 {
        self.cpu.regs.nzcv.pack()
    }

    /// Get all registers as a serialized JS object with hex strings.
    pub fn get_all_registers(&self) -> JsValue {
        let gpr: Vec<String> = (0..31)
            .map(|i| format!("0x{:016x}", self.cpu.regs.read_gpr(i, true)))
            .collect();

        serde_wasm_bindgen::to_value(&RegistersJs {
            gpr,
            sp: format!("0x{:016x}", self.cpu.regs.read_sp()),
            pc: format!("0x{:016x}", self.cpu.regs.read_pc()),
            nzcv: self.cpu.regs.nzcv.pack(),
        }).unwrap()
    }

    /// Read a range of memory as a byte array. Unmapped bytes read as
    /// zero; a length past the whole page budget returns empty (the only
    /// error `read_bytes` produces).
    pub fn get_memory_range(&self, addr: u32, len: u32) -> Vec<u8> {
        self.cpu.mem
            .read_bytes(addr as u64, len as usize)
            .unwrap_or_default()
    }

    /// Whether every page in `[addr, addr + len)` is mapped. The watch
    /// panel needs this to tell "reads as zero" from "was never mapped":
    /// `get_memory_range` deliberately zero-fills unmapped bytes for the
    /// hex dump, so the bytes alone cannot express a fault.
    pub fn is_range_mapped(&self, addr: u32, len: u32) -> bool {
        if len == 0 {
            return self.cpu.mem.is_mapped(addr as u64);
        }
        let start = addr as u64;
        let end = start + (len as u64) - 1;
        let mut page = start & !0xFFF;
        while page <= end {
            if !self.cpu.mem.is_mapped(page) {
                return false;
            }
            page += 0x1000;
        }
        true
    }

    /// Indices of registers that changed during the last step (0-31, where 31=SP).
    pub fn get_changed_registers(&self) -> Vec<u8> {
        self.cpu.changed_registers().to_vec()
    }

    /// The 32 FP registers (d0-d31) as raw IEEE-754 bit patterns, hex-encoded
    /// ("0x..."), so the UI can render both the decimal double and the raw bits
    /// without a lossy float round-trip at the boundary.
    pub fn get_fp_registers(&self) -> Vec<String> {
        fp_register_strings(&self.cpu.regs)
    }

    /// The 32 SIMD&FP registers (v0-v31) at their full 128-bit width,
    /// hex-encoded ("0x" + 32 digits). `get_fp_registers` is the low-64
    /// view of the same file.
    pub fn get_vector_registers(&self) -> Vec<String> {
        vector_register_strings(&self.cpu.regs)
    }

    /// Indices of FP registers (0-31 for v0-v31) that changed during the last step.
    pub fn get_changed_fp_registers(&self) -> Vec<u8> {
        self.cpu.changed_fp_registers().to_vec()
    }

    /// Pre-assembly structural lint: advisory warnings, each with a line
    /// and a one-line remedy, as `{ line, message }`, then the playground's
    /// own frame check (`frames::check`, on a copy assembled aside) as
    /// `FrameCheckJs` rows for the web to word. Never blocks assembling and
    /// touches no machine state.
    pub fn lint_source(&self, source: &str) -> JsValue {
        let read = if detect_hosted_mode(source) {
            frontend::pipeline::build_hosted(source, &self.cpu.host)
                .map(|built| (built.program, built.semicolons, built.image.ok()))
        } else {
            assembler::build_bare(source).map(|built| (built.program, built.semicolons, None))
        };
        // The assemble that follows reports what m4 refuses.
        let Ok((program, semicolons, image)) = read else {
            return serde_wasm_bindgen::to_value(&[(); 0]).unwrap();
        };
        let (check, names) = image.map_or_else(Default::default, |image| frames::check::check_image(source, &image));
        let name = |i: Option<u32>| i.and_then(|i| names.get(i as usize)).map_or("", String::as_str);
        let slot = |s: Option<frames::layout::NamedSlot>| s.map_or([0.0; 2], |s| [s.offset as f64, f64::from(s.width)]);
        let rows: Vec<LintJs> = frontend::lint::lint_program(source, &program, &semicolons)
            .into_iter()
            .map(|w| LintJs::Lint(LintWarningJs { line: w.line, message: w.message }))
            .chain(check.findings.into_iter().map(|f| {
                let ([a, b], [c, d]) = (slot(f.first), slot(f.second));
                LintJs::Frame(FrameCheckJs {
                    line: f.line,
                    check: [f64::from(f.rule), f.frame_bytes as f64, a, b, c, d],
                    names: [name(f.function), name(f.first.map(|s| s.name)), name(f.second.map(|s| s.name))],
                })
            }))
            .collect();
        serde_wasm_bindgen::to_value(&rows).unwrap()
    }

    /// Run only the m4 pass, as `assemble_and_load` would, for the terminal's
    /// `m4 file.asm > file.s` step. Each `define()` leaves one blank line, as
    /// GNU m4 does, so `gcc file.s` names the lines the server's gcc names.
    /// Returns `{ success, text?, error?, error_line? }`.
    pub fn m4_expand(&self, source: &str) -> JsValue {
        match frontend::m4::expand(source) {
            Ok(expanded) => serde_wasm_bindgen::to_value(&M4ResultJs {
                success: true,
                text: Some(expanded.text),
                error: None,
                error_line: None,
            })
            .unwrap(),
            Err(err) => {
                let (line, message) = err.into_line_and_message();
                serde_wasm_bindgen::to_value(&M4ResultJs {
                    success: false,
                    text: None,
                    error: Some(message),
                    error_line: line.map(|line| line as u32),
                })
                .unwrap()
            }
        }
    }

    /// The wasm boundary carries addresses as u32: every reachable band
    /// sits below 4 GiB, and JS numbers hand u32 across losslessly where
    /// u64 would arrive as BigInt.
    pub fn set_breakpoint(&mut self, address: u32) {
        self.cpu.set_breakpoint(address as u64);
    }

    pub fn clear_breakpoint(&mut self, address: u32) {
        self.cpu.clear_breakpoint(address as u64);
    }

    /// Whether the CPU has halted (SVC executed).
    pub fn is_halted(&self) -> bool {
        self.cpu.is_halted()
    }

    /// Get the code base address (where assembled programs are loaded).
    pub fn code_base(&self) -> u32 {
        cpu::CODE_BASE as u32
    }

    /// The address-to-editor-line map from the most recent hosted assemble,
    /// as flat `[addr, line, ...]`. The web layer places the current-line
    /// marker, the disassembly text, and breakpoints from it, and counts
    /// source lines instead when it is empty (the bare-metal path).
    pub fn get_line_map(&self) -> Vec<u32> {
        self.line_map.clone()
    }

    /// The external call the pc sits inside as
    /// `{ name, call_site_pc, call_site_line }`, or JS `null` when the pc is
    /// an instruction the program holds. The stepping UI uses it to name the
    /// call and its `bl` line instead of showing a stub address with no
    /// source line. Reads state only.
    #[wasm_bindgen(js_name = hostCallContext)]
    pub fn host_call_context(&self) -> JsValue {
        match host_call_context(&self.cpu, &self.line_map) {
            Some(ctx) => serde_wasm_bindgen::to_value(&HostCallJs {
                name: ctx.name,
                call_site_pc: ctx.call_site_pc as u32,
                call_site_line: ctx.call_site_line,
            })
            .unwrap(),
            None => JsValue::NULL,
        }
    }

    /// The caller-saved registers the program read after a library call
    /// overwrote them, as `[register, read_by, call_pc, read_pc]` rows (see
    /// `Cpu::take_clobber_notes`), drained: each arrives once. A line can
    /// hold several instructions, so the rows name addresses.
    pub fn take_clobber_notes(&mut self) -> Vec<u32> {
        self.cpu.take_clobber_notes()
    }

    /// The printf or scanf call the last step ran, as the numbers
    /// `call_card` lays out; empty when it ran neither.
    pub fn last_call(&self) -> Vec<f64> {
        call_card(&self.cpu)
    }

    /// The call stack as the program stands, as the flat numbers
    /// `frames::view_numbers` lays out; worked out on each call, so the
    /// web asks once per snapshot. `rows` asks for the few that a run which
    /// looks at every call and return needs (`frames::frame_rows`).
    pub fn frames(&self, rows: Option<bool>) -> Vec<f64> {
        let view = if rows == Some(true) { frames::frame_rows } else { frames::frame_view };
        frames::view_numbers(&view(&self.cpu, &self.frame_layout))
    }

    /// The last assemble's frame layout as the flat numbers
    /// `FrameLayout::numbers` lays out. Changes only on assemble.
    pub fn frame_layout(&self) -> Vec<f64> {
        self.frame_layout.numbers()
    }

    /// The program's own names the layout refers to by index.
    pub fn frame_names(&self) -> Vec<String> {
        self.frame_layout.names.clone()
    }

    // -- hosted runtime --

    /// Drain accumulated stdout as a UTF-8 string.
    pub fn take_stdout(&mut self) -> String {
        String::from_utf8_lossy(&self.cpu.take_stdout()).into_owned()
    }

    /// Drain accumulated stderr as a UTF-8 string.
    pub fn take_stderr(&mut self) -> String {
        String::from_utf8_lossy(&self.cpu.take_stderr()).into_owned()
    }

    /// Push bytes onto the stdin buffer. Clears the blocked flag so a
    /// paused read/scanf resumes on the next step. Nothing is echoed:
    /// this is the redirect path (fixtures, scripted terminal drives, the
    /// exercise checker), and a redirect prints nothing.
    pub fn push_stdin(&mut self, s: &str) {
        self.cpu.push_stdin(s.as_bytes());
    }

    /// Push a line the student typed at a prompt. Same queue as
    /// `push_stdin`, but the first read that touches the line echoes it to
    /// stdout, so the console transcript reads "Enter score 1: 10" like a
    /// cooked-mode terminal, instead of hiding the answer. A program in
    /// raw mode echoes nothing: it owns its own screen.
    pub fn push_stdin_interactive(&mut self, s: &str) {
        self.cpu.push_stdin_interactive(s.as_bytes());
    }

    /// Bytes ever written to stdout, echoed input included. Step-back and
    /// a named restore roll this back to the frame's value, so the host
    /// can unprint what an undone step wrote. Returned as an f64 rather
    /// than a u64 to stay a JS number instead of a BigInt; the output wall
    /// caps the total near 8 MiB, far under 2^53.
    pub fn stdout_seen(&self) -> f64 {
        self.cpu.stdout_seen() as f64
    }

    /// Bytes ever written to stderr. See `stdout_seen`.
    pub fn stderr_seen(&self) -> f64 {
        self.cpu.stderr_seen() as f64
    }

    /// Remove every breakpoint. The UI calls this when a different
    /// program loads or the source is re-assembled, then re-arms the
    /// surviving gutter lines through the fresh line map: the CPU's
    /// address set otherwise outlives the assembly it belonged to.
    pub fn clear_all_breakpoints(&mut self) {
        self.cpu.clear_all_breakpoints();
    }

    /// Signal end-of-input (ctrl-d / a fully-queued `< file` redirect):
    /// getchar answers -1, read answers 0, scanf answers its matched
    /// count or -1, so read-until-EOF loops can terminate.
    pub fn close_stdin(&mut self) {
        self.cpu.close_stdin();
    }

    /// Pause or resume the step-back snapshot ring. The terminal pane's
    /// foreground drive pauses it for live sessions: stepping back into
    /// the middle of a live session has no meaning. Cleared by load and
    /// reset.
    pub fn set_snapshots_paused(&mut self, paused: bool) {
        self.cpu.snapshots_paused = paused;
    }

    /// The terminal pane waits out every sleep in real time: the lifetime
    /// refund caps become four hours' worth and a refund is charged only
    /// what it credits. Off by default; cleared by load and reset.
    pub fn set_real_time(&mut self, on: bool) {
        self.cpu.real_time = on;
    }

    /// The terminal pane's columns and rows, sent when a program takes the
    /// pane over and on every resize; (0, 0) takes the size away. Load and
    /// reset clear it, and TIOCGWINSZ answers it only while the ring is
    /// paused.
    pub fn set_window_size(&mut self, cols: u16, rows: u16) {
        self.cpu.set_window_size(cols, rows);
    }

    /// True once the running program has put the terminal in raw mode
    /// (ioctl TCSETS clearing ICANON/ECHO): the UI treats it as a
    /// terminal program and hands it the terminal pane.
    pub fn wants_terminal(&self) -> bool {
        self.cpu.term.raw_mode
    }

    /// Whether the CPU is paused waiting for stdin.
    pub fn is_blocked(&self) -> bool {
        self.cpu.is_blocked()
    }

    /// Current exit code, if `exit` ran.
    pub fn get_exit_code(&self) -> Option<i64> {
        self.cpu.exit_code()
    }

    /// Register a virtual file. Subsequent `openat(path, ...)` finds it.
    /// Returns false when the upload would breach a VFS wall (per-file,
    /// whole-VFS, or file count); the web guards use matching caps.
    pub fn upload_vfs_file(&mut self, path: &str, data: &[u8]) -> bool {
        self.cpu
            .upload_vfs_file(path.to_string(), data.to_vec())
    }

    /// Names of every file currently in the virtual filesystem.
    pub fn list_vfs_files(&self) -> Vec<String> {
        let mut names: Vec<String> = self.cpu.vfs.keys().cloned().collect();
        names.sort();
        names
    }

    /// Read a VFS file's bytes. Returns an empty array when the path is
    /// absent so the JS side can distinguish "missing" from "empty file"
    /// via `list_vfs_files()` if it cares.
    pub fn read_vfs_file(&self, path: &str) -> Vec<u8> {
        self.cpu.vfs.get(path).cloned().unwrap_or_default()
    }

    /// Remove a VFS file. Returns `true` when an entry actually went
    /// away. No-ops if the path was never registered.
    pub fn delete_vfs_file(&mut self, path: &str) -> bool {
        self.cpu.vfs.remove(path).is_some()
    }

    /// Resolve a label name to its absolute address. Powers
    /// `gdb b <label>` in the terminal pane. Returns the address as a
    /// `u64` (`None` -> JS `undefined`).
    pub fn resolve_label(&self, name: &str) -> Option<u64> {
        self.cpu.resolve_label(name)
    }

    /// Drain the `(addr, len)` of every memory write since the last call, as
    /// a flat `[addr, len, ...]`, so the UI can highlight changed cells. u32
    /// is enough: the highest address is the stub range's `0xFFFF_FFFF`.
    pub fn take_dirty_addrs(&mut self) -> Vec<u32> {
        let mut out = Vec::new();
        for (addr, len) in self.cpu.mem.take_dirty() {
            out.push(addr as u32);
            out.push(len as u32);
        }
        out
    }

    /// Clear stdout/stderr scrollback without resetting CPU state.
    pub fn clear_console(&mut self) {
        self.cpu.clear_console();
    }
}

#[cfg(test)]
mod memory_map_tests {
    use super::{memory_map, MemoryRegionJs};
    use crate::argv::{ARGV_BASE, ARGV_MAX_BYTES};
    use crate::cpu::{
        BSS_BASE, CODE_BASE, DATA_BASE, HOST_STUB_BASE, HOST_STUB_COUNT, HOST_STUB_STRIDE,
        RODATA_BASE, SECTION_WINDOW, STACK_BASE, STACK_FLOOR,
    };
    use crate::hosted::heap::{HEAP_BASE, HEAP_LIMIT};

    fn row<'a>(rows: &'a [MemoryRegionJs], name: &str) -> &'a MemoryRegionJs {
        rows.iter()
            .find(|region| region.name == name)
            .unwrap_or_else(|| panic!("the map has a `{name}` row"))
    }

    #[test]
    fn every_row_sits_at_its_fixed_address() {
        // Literals, because the tests below read the same constants the map does.
        let map = memory_map();
        let rows: Vec<(&str, u32, u32)> =
            map.iter().map(|region| (region.name, region.start, region.end)).collect();
        assert_eq!(
            rows,
            vec![
                (".text", 0x0040_0000, 0x0050_0000),
                (".rodata", 0x0050_0000, 0x0060_0000),
                (".data", 0x0060_0000, 0x0070_0000),
                (".bss", 0x0070_0000, 0x0080_0000),
                ("argv", 0x0080_0000, 0x0080_1000),
                ("heap", 0x0090_0000, 0x0190_0000),
                ("stack", 0x7F80_0000, 0x8000_0000),
                ("host stubs", 0xFFFF_0000, 0xFFFF_1000),
            ],
        );
    }

    #[test]
    fn section_rows_span_their_window_from_the_loader_bases() {
        let rows = memory_map();
        for (name, base) in [
            (".text", CODE_BASE),
            (".rodata", RODATA_BASE),
            (".data", DATA_BASE),
            (".bss", BSS_BASE),
        ] {
            let region = row(&rows, name);
            assert_eq!(region.start, base as u32, "{name} starts at its loader base");
            assert_eq!(
                region.end,
                (base + SECTION_WINDOW) as u32,
                "{name} ends one section window later",
            );
        }
    }

    #[test]
    fn runtime_rows_span_their_owning_constants() {
        let rows = memory_map();

        let argv = row(&rows, "argv");
        assert_eq!(argv.start, ARGV_BASE as u32);
        assert_eq!(argv.end, (ARGV_BASE + ARGV_MAX_BYTES as u64) as u32);

        // The heap row is the whole malloc window, not the live frontier.
        let heap = row(&rows, "heap");
        assert_eq!(heap.start, HEAP_BASE as u32);
        assert_eq!(heap.end, HEAP_LIMIT as u32);

        // The stack grows down from the base toward the floor, so the row
        // reads low-to-high like every other.
        let stack = row(&rows, "stack");
        assert_eq!(stack.start, STACK_FLOOR as u32);
        assert_eq!(stack.end, STACK_BASE as u32);

        // The stub row is the table's capacity, not the registered count:
        // registering another stub must not move the band.
        let stubs = row(&rows, "host stubs");
        assert_eq!(stubs.start, HOST_STUB_BASE as u32);
        assert_eq!(
            stubs.end,
            (HOST_STUB_BASE + HOST_STUB_COUNT * HOST_STUB_STRIDE) as u32,
        );
    }

    #[test]
    fn rows_are_in_address_order_and_never_overlap() {
        let rows = memory_map();
        let names: Vec<&str> = rows.iter().map(|region| region.name).collect();
        assert_eq!(
            names,
            vec![".text", ".rodata", ".data", ".bss", "argv", "heap", "stack", "host stubs"],
            "the map is emitted in address order",
        );
        for pair in rows.windows(2) {
            assert!(
                pair[0].end <= pair[1].start,
                "`{}` (ends {:#x}) must not reach into `{}` (starts {:#x})",
                pair[0].name,
                pair[0].end,
                pair[1].name,
                pair[1].start,
            );
        }
        for region in &rows {
            assert!(
                region.start < region.end,
                "`{}` spans at least one byte",
                region.name,
            );
        }
    }
}

#[cfg(test)]
mod hosted_mode_tests {
    use super::detect_hosted_mode;

    #[test]
    fn detects_hosted_via_section_directive() {
        assert!(detect_hosted_mode(".text\nmain:\n  mov x0, 1\n"));
        assert!(detect_hosted_mode(".data\nmsg: .word 0\n"));
        assert!(detect_hosted_mode(".bss\nbuf: .skip 16\n"));
        assert!(detect_hosted_mode(".rodata\nfmt: .string \"hi\"\n"));
    }

    #[test]
    fn detects_hosted_via_global_main() {
        assert!(detect_hosted_mode(".global main\nmain: mov x0, 0\n"));
        assert!(detect_hosted_mode(".globl main\nmain: mov x0, 0\n"));
    }

    #[test]
    fn detects_hosted_via_libc_call() {
        assert!(detect_hosted_mode("main: bl printf\n"));
        assert!(detect_hosted_mode("main: BL exit\n"));
        assert!(detect_hosted_mode("main: bl strlen\n"));
        assert!(detect_hosted_mode("main: bl atoi\n"));
        assert!(detect_hosted_mode("main: bl srand\n"));
        assert!(detect_hosted_mode("main: bl rand\n"));
        // multiple spaces / tabs between bl and the name still detect.
        assert!(detect_hosted_mode("main:\n    bl   printf\n"));
        assert!(detect_hosted_mode("main:\n\tbl\tputs\n"));
    }

    #[test]
    fn detects_hosted_via_m4_define() {
        assert!(detect_hosted_mode("define(REG, w19)\nmov REG, 1\n"));
    }

    #[test]
    fn bare_metal_program_is_not_hosted() {
        // Five classics should all stay on the legacy path.
        let factorial = "mov x0, 5\nmov x1, 1\nloop: mul x1, x1, x0\nsubs x0, x0, 1\nb.ne loop\nsvc 0\n";
        assert!(!detect_hosted_mode(factorial));
    }

    #[test]
    fn fragments_in_comments_do_not_trigger() {
        // The comment mentions .data but the program is bare-metal.
        let src = "// uses .data section in some other example\nmov x0, 1\nsvc 0\n";
        assert!(!detect_hosted_mode(src));
        let semi = "mov x0, 1 ; .global main is unrelated here\nsvc 0\n";
        assert!(!detect_hosted_mode(semi));
    }

    #[test]
    fn a_statement_after_a_semicolon_counts_and_a_note_does_not() {
        for hosted in ["; .data", "; .global main", "; define(i_r, w19)", ";bl printf", "; nop ; .balign 4"] {
            assert!(detect_hosted_mode(&format!("_start: mov x0, 1 {hosted}\n")), "{hosted}");
        }
        for bare in ["; the .data section", "; bl atol", "; bl printf prints it", "; mov x1, 2", "// ; .data", "; # .data"] {
            assert!(!detect_hosted_mode(&format!("_start: mov x0, 1 {bare}\n")), "{bare}");
        }
    }

    #[test]
    fn every_callable_stub_is_detected_as_hosted() {
        // Every name a program calls through the rows detection reads routes
        // `bl <name>` to the hosted pipeline (a missed one would resolve to
        // nothing on the bare-metal path); the runtime's own two entries and
        // the later rows do not. Detection lowercases the source, so this
        // also catches a name it never matches.
        for (row, stub) in crate::hosted::STUBS.iter().enumerate() {
            let src = format!("main:\n    bl {}\n    ret\n", stub.name);
            let read = row < crate::hosted::ROWS_DETECTED_ANYWHERE;
            assert_eq!(detect_hosted_mode(&src), stub.callable && read, "`bl {}`", stub.name);
        }
    }

    #[test]
    fn detection_covers_every_directive_the_parser_knows() {
        // Detection derives from the parser's table, so a directive the
        // parser understands routes to the hosted path even when it is the
        // only one in the file. These four are the ones a hand-kept list
        // beside the parser is most likely to miss; each case below carries
        // no other directive, so it is the named one doing the work.
        assert!(detect_hosted_mode(".section .rodata\n"));
        assert!(detect_hosted_mode("table: .dword 1, 2, 3\n"));
        assert!(detect_hosted_mode(".type main, %function\n"));
        assert!(detect_hosted_mode(".size main, 4\n"));
        // And the whole table, so a directive added later cannot be
        // recognized by the parser and missed by detection.
        for directive in crate::DIRECTIVES {
            assert!(
                detect_hosted_mode(&format!("{directive} 1\n")),
                "`{directive}` must detect as hosted"
            );
        }
    }

    #[test]
    fn a_label_that_only_starts_like_a_new_directive_keeps_a_bare_program_bare() {
        for bare in [
            "_start: mov x0, 1\nb .end_loop\n.end_loop: svc 0\n",
            "_start: mov x0, 1\n.end: svc 0\n",
            "_start: b .interval\n.interval: svc 0\n",
            "# .data and .global main\n_start: svc 0\n",
        ] {
            assert!(!detect_hosted_mode(bare), "{bare}");
        }
        for hosted in ["_start: svc 0\n.end\n", "_start: .long 0xd4000001\n", "\t.extern printf\n_start: svc 0\n"] {
            assert!(detect_hosted_mode(hosted), "{hosted}");
        }
    }

    #[test]
    fn a_bare_metal_program_still_takes_the_legacy_path() {
        // The widening must not swallow the directive-free programs the
        // legacy single-.text path exists for.
        assert!(!detect_hosted_mode("main:\n    mov x0, 1\n    ret\n"));
        assert!(!detect_hosted_mode("loop:\n    add x0, x0, 1\n    b loop\n"));
    }

    #[test]
    fn fragment_in_string_literal_still_triggers_via_directive() {
        // A `.string ".text"` line still has the literal `.string`
        // directive so detection fires on the directive itself, which
        // is the desired behavior (any program with a string literal
        // is using the hosted pipeline).
        assert!(detect_hosted_mode(".rodata\nmsg: .string \".text\"\n"));
    }

    #[test]
    fn the_two_register_views_read_the_same_file_at_two_widths() {
        // The D view is the low 64 bits and keeps its 16-digit shape, so
        // the panel that parses it is unaffected by the widening; the
        // vector view is the whole 128 bits.
        let mut regs = crate::registers::RegisterFile::new();
        regs.write_fpr_q(1, 0x0011_2233_4455_6677_8899_aabb_ccdd_eeffu128);
        regs.write_fpr_bits(2, 0x1234_5678_9abc_def0);

        let d = crate::fp_register_strings(&regs);
        let v = crate::vector_register_strings(&regs);
        assert_eq!(d.len(), 32);
        assert_eq!(v.len(), 32);
        assert_eq!(d[0], "0x0000000000000000");
        assert_eq!(v[0], "0x00000000000000000000000000000000");
        assert_eq!(d[1], "0x8899aabbccddeeff");
        assert_eq!(v[1], "0x00112233445566778899aabbccddeeff");
        // A D write zeroes bits 127:64, so both views agree afterwards.
        assert_eq!(d[2], "0x123456789abcdef0");
        assert_eq!(v[2], "0x0000000000000000123456789abcdef0");
    }
}
