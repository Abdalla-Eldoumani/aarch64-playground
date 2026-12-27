use std::fmt;

use crate::layout::{
    BSS_BASE, CODE_BASE, HEAP_BASE, HEAP_LIMIT, RODATA_BASE, SECTION_WINDOW, STACK_BASE, STACK_FLOOR,
};

/// How a faulting memory access was attempted.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MemAccess {
    Read,
    Write,
}

/// Every fallible operation in the emulator returns this.
#[derive(Clone, PartialEq, Eq)]
pub enum EmuError {
    /// Instruction word does not match any known encoding.
    UnknownInstruction(u32),
    /// Read or write to an unmapped address.
    MemoryFault {
        address: u64,
        access: MemAccess,
    },
    /// An instruction fetch the course servers kill: with a bus error from a
    /// pc that is not a multiple of 4, else a segmentation fault.
    JumpFault { address: u64 },
    /// SP moved below the stack floor (`cpu::STACK_FLOOR`).
    StackOverflow,
    /// The assembler could not parse the source.
    AssemblyError {
        line: usize,
        message: String,
    },
    /// m4 preprocessing failed (unsupported construct, recursion loop, ...).
    /// `line` is the 1-based line in the original (pre-expansion) source.
    PreprocError {
        line: usize,
        message: String,
    },
    /// Lexer or parser found bad source. `line` is the original line.
    ParseError {
        line: usize,
        message: String,
    },
    /// Linker could not resolve a reference or back-patch an offset.
    /// `line` is the original source line when one is available.
    LinkError {
        line: usize,
        message: String,
    },
    /// Combined argv pointer-table + string pool would exceed the 4 KiB
    /// page reserved at `ARGV_BASE`.
    ArgvTooLarge { bytes: usize },
    /// A load or store landed in the first page (address < 4096), which
    /// Linux never maps: the base register holds a small number instead
    /// of an address. Memory auto-maps on write here, so without this
    /// the store would silently succeed and the program would run to a
    /// wrong answer that the course servers kill with SIGSEGV.
    NullPointerAccess {
        address: u64,
        access: MemAccess,
    },
    /// A store the course servers kill with a segmentation fault: into the
    /// program's own code or .rodata (`read_only`), or where it has no
    /// memory (`layout::writable`). `call` is the library call that made
    /// it, None for an instruction.
    StoreFault {
        address: u64,
        read_only: bool,
        call: Option<&'static str>,
    },
    /// An SP-based load or store ran while SP was off the 16-byte
    /// boundary, or a libc call was made with SP misaligned. Linux sets
    /// SCTLR_EL1.SA0, so the course servers kill this with a bus error;
    /// `at_call` distinguishes the call-boundary wording.
    SpAlignmentFault {
        sp: u64,
        at_call: bool,
    },
    /// A runtime failure inside the hosted runtime (a libc stub or a
    /// syscall), already worded for the student. The editor line is
    /// resolved at the wasm boundary through the line map, so this
    /// variant carries no line of its own.
    RuntimeError { message: String },
}

/// The editor's line of a line of m4's output, which has more lines where a
/// macro's body spans several. `line_map` has one entry for each of them.
pub fn editor_line(line_map: &[usize], line: usize) -> usize {
    line_map.get(line.wrapping_sub(1)).copied().unwrap_or(line)
}

impl EmuError {
    /// The error at the editor's line, from the line of m4's output it has.
    pub fn in_the_editor(mut self, line_map: &[usize]) -> Self {
        if let Self::AssemblyError { line, .. }
        | Self::PreprocError { line, .. }
        | Self::ParseError { line, .. }
        | Self::LinkError { line, .. } = &mut self
        {
            *line = editor_line(line_map, *line);
        }
        self
    }

    /// The line a refusal is of.
    pub fn line(&self) -> Option<usize> {
        match self {
            Self::AssemblyError { line, .. }
            | Self::PreprocError { line, .. }
            | Self::ParseError { line, .. }
            | Self::LinkError { line, .. } => Some(*line),
            _ => None,
        }
    }

    /// The editor line and message an assemble result shows. The line
    /// already names where, so the four variants with one hand back their
    /// bare message; any other error is its whole text, with no line.
    pub fn into_line_and_message(self) -> (Option<usize>, String) {
        match self {
            Self::AssemblyError { line, message }
            | Self::PreprocError { line, message }
            | Self::ParseError { line, message }
            | Self::LinkError { line, message } => (Some(line), message),
            other => (None, other.to_string()),
        }
    }
}

/// What a read of an address with no memory behind it usually comes from: a
/// pointer that ran on from where it was good stays near there. `None` for an
/// address that is near nothing, which no pointer ever held.
pub(crate) fn why_unmapped(address: u64) -> Option<&'static str> {
    // A section fills its window from the start, so its end is just below the next one.
    let below = address % SECTION_WINDOW >= SECTION_WINDOW / 2;
    Some(if (CODE_BASE..BSS_BASE).contains(&address) && below {
        "before the start of the program's data. An index below 0 gets there, or a pointer that moved back past the \
         first element: check the first index the loop uses, and the last one if it counts down"
    } else if (RODATA_BASE..BSS_BASE + SECTION_WINDOW).contains(&address) {
        "past the end of the program's data. A loop that runs too long gets there: check its count, and the first \
         and the last index it uses"
    } else if (HEAP_BASE..HEAP_LIMIT).contains(&address) {
        "past what malloc has given out. Check the count of the loop, and that the pointer is the one malloc gave back"
    } else if (STACK_FLOOR..STACK_BASE).contains(&address) {
        "a part of the stack nothing has been written to. Fill the local array or variable before this line reads \
         it, and check its size and its offset"
    } else if (STACK_BASE..STACK_BASE + SECTION_WINDOW).contains(&address) {
        "above the whole stack. Check the offset against the size of the frame, and that sp was not moved back twice"
    } else {
        return None;
    })
}

const NO_ADDRESS: &str = "which no section covers. The first register inside the brackets, or a pointer given to the \
     call, holds no address: usually an `ldr xN, label` lost its `=` (it loads the value stored at the label), or a \
     `mov` was written where `ldr xN, =label` was meant";

impl fmt::Display for EmuError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownInstruction(word) => {
                write!(
                    f,
                    "unknown instruction 0x{word:08x}: execution probably branched \
                     into data rather than code. Check the branch that got here, \
                     and the return address if this followed a ret"
                )
            }
            Self::MemoryFault { address, access } => {
                let kind = match access {
                    MemAccess::Read => "read",
                    MemAccess::Write => "write",
                };
                let why = why_unmapped(*address).unwrap_or(NO_ADDRESS);
                write!(f, "memory fault: the program tried to {kind} 0x{address:016x}, {why}")
            }
            Self::JumpFault { address } => {
                let (signal, why) = if address.is_multiple_of(4) {
                    ("Segmentation fault", "where there is no code")
                } else {
                    ("Bus error", "which is not a multiple of 4, so no instruction starts there")
                };
                write!(
                    f,
                    "{signal}\nthe program jumped to 0x{address:x}, {why}. Usually a \
                     `ret` read a return address that a store overwrote on the stack, or \
                     a `br`/`blr` went through a register holding a number instead of a \
                     code address: keep each store inside its own variable, and load a \
                     function's address with `ldr xN, =label`"
                )
            }
            Self::StackOverflow => write!(
                f,
                "stack overflow: sp has moved more than 8 MiB below the stack base. \
                 Check the recursion's base case first, then check that every prologue \
                 has a matching epilogue with the same size, and that sp was never \
                 loaded from a register that had not been set up"
            ),
            Self::AssemblyError { line, message } => {
                write!(f, "assembly error at line {line}: {message}")
            }
            Self::PreprocError { line, message } => {
                write!(f, "preprocess error at line {line}: {message}")
            }
            Self::ParseError { line, message } => {
                write!(f, "parse error at line {line}: {message}")
            }
            Self::LinkError { line, message } => {
                write!(f, "link error at line {line}: {message}")
            }
            Self::ArgvTooLarge { bytes } => {
                write!(
                    f,
                    "the arguments need {bytes} bytes, more than the 4 KiB the \
                     playground reserves for argv. Shorten the args box above the \
                     editor, or pass fewer arguments"
                )
            }
            Self::NullPointerAccess { address, access } => {
                let kind = match access {
                    MemAccess::Read => "read from",
                    MemAccess::Write => "write to",
                };
                write!(
                    f,
                    "stopped: tried to {kind} address 0x{address:x}, which is not part of \
                     any program section (the servers kill this with a segmentation fault). \
                     The first register inside the brackets holds a small number, not an address: \
                     look for an `ldr xN, label` missing its `=`, a `mov` where `ldr xN, =label` \
                     was meant, or a `define` that names a register already in use"
                )
            }
            Self::StoreFault { address, read_only, call } => write!(
                f,
                "Segmentation fault\n{} tried to write to 0x{address:x}, {}",
                call.unwrap_or("this store"),
                match (read_only, call) {
                    (true, _) if *address < RODATA_BASE => {
                        "the program's own code: its label is in .text, or is the wrong one. \
                         Put each variable the program changes under .data or .bss"
                    }
                    (true, _) => {
                        "read-only data: its label is in .rodata, or is the wrong one. \
                         Put each string or variable the program changes under .data"
                    }
                    (_, None) => {
                        "which no section, heap or stack covers: a loop ran outside its \
                         array, or a register held a value where an address goes. Check the \
                         first and last index, or load the address with `ldr x1, =var` \
                         (`add x1, x29, offset` for a local)"
                    }
                    _ => {
                        "which no section, heap or stack covers: a register held a value where \
                         an address goes, or the call wrote more than the array holds. Load the \
                         address with `ldr x1, =var` (`add x1, x29, offset` for a local), or \
                         check the count or the string's length"
                    }
                }
            ),
            // "Bus error" is what the servers' shell prints for SIGBUS, the
            // signal this fault raises there; the fix is stated here once.
            Self::SpAlignmentFault { sp, at_call } => {
                let place = if *at_call { " at this call" } else { "" };
                write!(
                    f,
                    "Bus error\nsp is 0x{sp:x}{place}, which is not a multiple of 16: \
                     round the frame size above it up to a multiple of 16, or size it \
                     with `alloc = -(16 + locals) & -16`"
                )
            }
            Self::RuntimeError { message } => write!(f, "{message}"),
        }
    }
}

// A derived Debug would escape every message string, and the `expect`
// calls on an EmuError result would ship that code (about 1 kB
// compressed) for panic text no student sees.
impl fmt::Debug for EmuError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        fmt::Display::fmt(self, f)
    }
}

impl std::error::Error for EmuError {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stack_overflow_reads_in_full() {
        assert_eq!(
            EmuError::StackOverflow.to_string(),
            "stack overflow: sp has moved more than 8 MiB below the stack base. Check the \
             recursion's base case first, then check that every prologue has a matching \
             epilogue with the same size, and that sp was never loaded from a register that \
             had not been set up"
        );
    }

    #[test]
    fn the_sizes_the_messages_quote_are_the_layout_sizes() {
        // The text spells the sizes out rather than formatting them, so this keeps it true.
        let stack = crate::cpu::STACK_BASE - crate::cpu::STACK_FLOOR;
        assert_eq!(stack % (1024 * 1024), 0, "the stack is a whole number of MiB");
        let overflow = EmuError::StackOverflow.to_string();
        assert!(overflow.contains(&format!("more than {} MiB below", stack / (1024 * 1024))));

        let argv = crate::argv::ARGV_MAX_BYTES;
        assert_eq!(argv % 1024, 0, "the argv page is a whole number of KiB");
        let too_large = EmuError::ArgvTooLarge { bytes: 5035 }.to_string();
        assert!(too_large.contains(&format!("the {} KiB the", argv / 1024)));
    }

    #[test]
    fn an_assembly_error_hands_back_its_line_and_bare_message() {
        let e = EmuError::AssemblyError { line: 5, message: "MOV requires 2 operands".into() };
        assert_eq!(e.into_line_and_message(), (Some(5), "MOV requires 2 operands".to_string()));
    }

    #[test]
    fn a_preprocess_error_hands_back_its_line_and_bare_message() {
        let e = EmuError::PreprocError { line: 2, message: "unsupported m4 construct: ifdef".into() };
        assert_eq!(e.into_line_and_message(), (Some(2), "unsupported m4 construct: ifdef".to_string()));
    }

    #[test]
    fn a_parse_error_hands_back_its_line_and_bare_message() {
        let e = EmuError::ParseError { line: 7, message: "expected an expression, found end of input".into() };
        assert_eq!(
            e.into_line_and_message(),
            (Some(7), "expected an expression, found end of input".to_string())
        );
    }

    #[test]
    fn a_link_error_at_line_0_hands_back_line_0_and_bare_message() {
        let e = EmuError::LinkError { line: 0, message: "undefined reference to `main'".into() };
        assert_eq!(e.into_line_and_message(), (Some(0), "undefined reference to `main'".to_string()));
    }

    #[test]
    fn any_other_error_hands_back_its_whole_text_and_no_line() {
        let e = EmuError::ArgvTooLarge { bytes: 5035 };
        assert_eq!(
            e.into_line_and_message(),
            (
                None,
                "the arguments need 5035 bytes, more than the 4 KiB the playground reserves for \
                 argv. Shorten the args box above the editor, or pass fewer arguments"
                    .to_string()
            )
        );
    }
}
