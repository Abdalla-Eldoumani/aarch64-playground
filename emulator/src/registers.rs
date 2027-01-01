use std::cell::Cell;

use crate::errors::EmuError;

/// ARM64 condition codes used by B.cond and conditional select.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Condition {
    EQ = 0b0000,
    NE = 0b0001,
    HS = 0b0010, // CS
    LO = 0b0011, // CC
    MI = 0b0100,
    PL = 0b0101,
    VS = 0b0110,
    VC = 0b0111,
    HI = 0b1000,
    LS = 0b1001,
    GE = 0b1010,
    LT = 0b1011,
    GT = 0b1100,
    LE = 0b1101,
    AL = 0b1110,
}

/// Condition codes: primary spelling, aliases, and the 4-bit encoding. The
/// one list the assembler, the hosted pipeline, and the drift tests all
/// read. NV (0b1111) is left out: GAS rejects it in the dotless branch and
/// the cset family, the few forms that take it (`b.nv`, `ccmp`, `fcsel`)
/// spell it on their own paths, and `from_u8` runs it as AL, as the
/// hardware does.
pub const CONDITIONS: &[(&str, &[&str], u8)] = &[
    ("EQ", &[], 0b0000),
    ("NE", &[], 0b0001),
    ("HS", &["CS"], 0b0010),
    ("LO", &["CC"], 0b0011),
    ("MI", &[], 0b0100),
    ("PL", &[], 0b0101),
    ("VS", &[], 0b0110),
    ("VC", &[], 0b0111),
    ("HI", &[], 0b1000),
    ("LS", &[], 0b1001),
    ("GE", &[], 0b1010),
    ("LT", &[], 0b1011),
    ("GT", &[], 0b1100),
    ("LE", &[], 0b1101),
    ("AL", &[], 0b1110),
];

/// Register names without an `x`/`w` and a number: the alias, the register
/// it names, and whether it is the 64-bit view. GNU as predefines them,
/// so a prologue using bare `fp`/`lr` assembles without `define(fp, x29)`.
/// The one list the assembler, the hosted pipeline, and the linter read.
/// Spellings are uppercase; `one_case_eq` compares them.
pub const REG_ALIASES: &[(&str, u8, bool)] = &[
    ("SP", 31, true),
    ("WSP", 31, false),
    ("XZR", 31, true),
    ("WZR", 31, false),
    ("FP", 29, true),
    ("LR", 30, true),
];

/// Resolve a register alias spelling. `None` means the text is not an
/// alias: the caller falls back to the `xN`/`wN` form.
pub fn reg_alias(name: &str) -> Option<(u8, bool)> {
    REG_ALIASES
        .iter()
        .find(|(alias, _, _)| one_case_eq(name, alias))
        .map(|(_, num, sf)| (*num, *sf))
}

/// Whether `word` spells `name` in small letters or in capitals. GNU as
/// knows its registers, shifts and conditions by those two spellings, and
/// reads `Sp` or `Lsl` as a name the program made up.
pub fn one_case_eq(word: &str, name: &str) -> bool {
    word.eq_ignore_ascii_case(name)
        && !(word.bytes().any(|b| b.is_ascii_lowercase()) && word.bytes().any(|b| b.is_ascii_uppercase()))
}

impl Condition {
    /// Decode a 4-bit condition field. NV (0b1111) folds onto AL, matching
    /// hardware: cond 1111 executes as always, so `b.nv` is taken.
    pub fn from_u8(val: u8) -> Result<Self, EmuError> {
        match val & 0xF {
            0b0000 => Ok(Self::EQ),
            0b0001 => Ok(Self::NE),
            0b0010 => Ok(Self::HS),
            0b0011 => Ok(Self::LO),
            0b0100 => Ok(Self::MI),
            0b0101 => Ok(Self::PL),
            0b0110 => Ok(Self::VS),
            0b0111 => Ok(Self::VC),
            0b1000 => Ok(Self::HI),
            0b1001 => Ok(Self::LS),
            0b1010 => Ok(Self::GE),
            0b1011 => Ok(Self::LT),
            0b1100 => Ok(Self::GT),
            0b1101 => Ok(Self::LE),
            0b1110 | 0b1111 => Ok(Self::AL),
            _ => unreachable!(),
        }
    }

    /// Invert a condition (flip the low bit). Used by CSET encoding.
    pub fn invert(self) -> Self {
        let bits = self as u8;
        // AL inverted is still AL
        if bits >= 0b1110 {
            return Self::AL;
        }
        Self::from_u8(bits ^ 1).expect("invert always produces a valid condition")
    }
}

/// Barrel shifter type used in data-processing and addressing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShiftType {
    LSL = 0,
    LSR = 1,
    ASR = 2,
    ROR = 3,
}

impl ShiftType {
    /// Decode from the 2-bit shift field in instruction encodings.
    pub fn from_u8(val: u8) -> Self {
        match val & 0x3 {
            0 => Self::LSL,
            1 => Self::LSR,
            2 => Self::ASR,
            3 => Self::ROR,
            _ => unreachable!(),
        }
    }
}

/// Apply a shift operation. `sf` controls 32-bit vs 64-bit semantics.
pub fn apply_shift(value: u64, shift: ShiftType, amount: u8, sf: bool) -> u64 {
    let bits: u32 = if sf { 64 } else { 32 };
    let amount = (amount as u32) % bits;
    let mask: u64 = if sf { u64::MAX } else { 0xFFFF_FFFF };

    let val = value & mask;
    let result = match shift {
        ShiftType::LSL => val << amount,
        ShiftType::LSR => val >> amount,
        ShiftType::ASR => {
            // arithmetic right shift: sign-extend based on operand width
            if sf {
                ((val as i64) >> amount) as u64
            } else {
                ((val as u32 as i32) >> amount) as u32 as u64
            }
        }
        ShiftType::ROR => {
            if amount == 0 {
                val
            } else if sf {
                val.rotate_right(amount)
            } else {
                (val as u32).rotate_right(amount) as u64
            }
        }
    };
    result & mask
}

/// NZCV condition flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct NzcvFlags {
    pub n: bool,
    pub z: bool,
    pub c: bool,
    pub v: bool,
}

impl NzcvFlags {
    /// Pack into a 4-bit value: N=bit3, Z=bit2, C=bit1, V=bit0.
    pub fn pack(&self) -> u8 {
        ((self.n as u8) << 3) | ((self.z as u8) << 2) | ((self.c as u8) << 1) | (self.v as u8)
    }

    /// Unpack a 4-bit value written as N=bit3, Z=bit2, C=bit1, V=bit0:
    /// the same layout `pack` produces, and the one CCMP's and CCMN's
    /// `#nzcv` literal carries.
    pub fn unpack(bits: u8) -> Self {
        Self {
            n: bits & 0b1000 != 0,
            z: bits & 0b0100 != 0,
            c: bits & 0b0010 != 0,
            v: bits & 0b0001 != 0,
        }
    }

    /// Evaluate a condition code against the current flags.
    pub fn check(&self, cond: Condition) -> bool {
        match cond {
            Condition::EQ => self.z,
            Condition::NE => !self.z,
            Condition::HS => self.c,
            Condition::LO => !self.c,
            Condition::MI => self.n,
            Condition::PL => !self.n,
            Condition::VS => self.v,
            Condition::VC => !self.v,
            Condition::HI => self.c && !self.z,
            Condition::LS => !self.c || self.z,
            Condition::GE => self.n == self.v,
            Condition::LT => self.n != self.v,
            Condition::GT => !self.z && (self.n == self.v),
            Condition::LE => self.z || (self.n != self.v),
            Condition::AL => true,
        }
    }
}

/// What a library call leaves in every register AAPCS64 lets it change,
/// so a program that trusted one to survive the call reads an obviously
/// wrong value, as it would on the servers.
pub const CLOBBER_PATTERN: u64 = 0xDEAD_BEEF_DEAD_BEEF;

/// The flags a library call leaves: the pattern's top nibble. N and Z are
/// never both set by an arithmetic result, so the panel shows it as junk.
pub const CLOBBER_NZCV: u8 = 0b1101;

/// A set of registers by bit: x0-x30 in `x`, and d0-d31 (the low 64 bits
/// of v0-v31) in `d`. Bit 31 of `x`, which no x register uses, is the
/// NZCV flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct RegMask {
    pub x: u32,
    pub d: u32,
}

impl RegMask {
    pub fn is_empty(&self) -> bool {
        self.x == 0 && self.d == 0
    }
}

/// The flags' number in the clobber bookkeeping, where `xN` is N and `dN`
/// is 32 + N.
pub const FLAGS_CODE: u8 = 31;
const FLAGS_BIT: u32 = 1 << FLAGS_CODE;

/// Where a register's leftovers came from, for the note that names them.
#[derive(Debug, Clone, Copy, Default)]
pub struct ClobberOrigin {
    /// The register the call overwrote (`FLAGS_CODE` numbering). A copy
    /// carries its source's.
    pub register: u8,
    /// The `bl` of that call.
    pub call_pc: u32,
    /// The copy that first read the leftovers, 0 until one did.
    pub copied_at: u32,
}

/// The 64-bit ARM register file.
///
/// Contains X0-X30, SP, PC, and the NZCV condition flags.
/// W-register access (32-bit) is handled by the `sf` parameter on
/// read/write methods: internally everything is stored as 64-bit.
#[derive(Debug)]
pub struct RegisterFile {
    gpr: [u64; 31],
    sp: u64,
    pc: u64,
    pub nzcv: NzcvFlags,
    /// V0..V31, the 128-bit SIMD&FP register file. The B/H/S/D/Q views are
    /// the low 8/16/32/64/128 bits of the same entry, so the scalar helpers
    /// below extract from and deposit into `u128` storage.
    fpr: [u128; 32],
    /// Registers still holding what the last library call left, until
    /// the program writes them again.
    clobbered: RegMask,
    /// Which clobbered registers were read since the last take. A Cell
    /// because every read path borrows the file shared.
    clobbered_reads: Cell<RegMask>,
    /// Per register (`FLAGS_CODE` numbering), where the leftovers in it
    /// came from; meaningful while its `clobbered` bit is set.
    clobber_origins: [ClobberOrigin; 64],
    /// Bit N set while xN's latest write was a 32-bit one (to wN), so a
    /// call's result can be read the way it was written: w0 or x0.
    narrow: u32,
    /// Registers written since `start_changes` (bit N for xN, 31 for sp,
    /// 32 + N for vN), each with its value at the first write, so a step's
    /// changed set compares only what the step wrote.
    written: u64,
    before_gpr: [u64; 32],
    before_fpr: [u128; 32],
    /// While `recording`, what the running step overwrote, so its
    /// step-back frame can put it back; between steps a spare buffer (see
    /// `record_undo`).
    undo: RegUndo,
    recording: bool,
}

/// One array entry a step overwrote, with the value it held.
#[derive(Debug, Clone, Copy)]
enum RegEdit {
    Gpr(u8, u64),
    Fpr(u8, u128),
    Origin(u8, ClobberOrigin),
}

/// What a step changed in the register file: the small fields as they
/// were before it, and each array entry it overwrote. Copying the whole
/// file (1.5 KB, mostly FP registers and clobber origins a step seldom
/// touches) into every step-back frame cost more than a simple step.
#[derive(Debug, Default)]
pub struct RegUndo {
    sp: u64,
    pc: u64,
    nzcv: NzcvFlags,
    clobbered: RegMask,
    clobbered_reads: RegMask,
    narrow: u32,
    edits: Vec<RegEdit>,
}

impl Clone for RegisterFile {
    /// A copy (a named save) is the registers alone: the undo log belongs
    /// to the running step, and between steps it is an empty spare.
    fn clone(&self) -> Self {
        Self {
            gpr: self.gpr,
            sp: self.sp,
            pc: self.pc,
            nzcv: self.nzcv,
            fpr: self.fpr,
            clobbered: self.clobbered,
            clobbered_reads: self.clobbered_reads.clone(),
            clobber_origins: self.clobber_origins,
            narrow: self.narrow,
            written: 0,
            before_gpr: [0; 32],
            before_fpr: [0; 32],
            undo: RegUndo::default(),
            recording: false,
        }
    }
}

impl RegisterFile {
    /// Fresh register file: all zeros, PC at zero.
    pub fn new() -> Self {
        Self {
            gpr: [0u64; 31],
            sp: 0,
            pc: 0,
            nzcv: NzcvFlags::default(),
            fpr: [0u128; 32],
            clobbered: RegMask::default(),
            clobbered_reads: Cell::new(RegMask::default()),
            clobber_origins: [ClobberOrigin::default(); 64],
            narrow: 0,
            written: 0,
            before_gpr: [0; 32],
            before_fpr: [0; 32],
            undo: RegUndo::default(),
            recording: false,
        }
    }

    /// Take the small fields into `slot`'s buffer (a recycled frame's) and
    /// start logging every array entry a write replaces. The buffer trades
    /// places with this file's spare until `finish_undo` trades it back.
    pub fn record_undo(&mut self, slot: &mut RegUndo) {
        std::mem::swap(&mut self.undo, slot);
        let log = &mut self.undo;
        log.sp = self.sp;
        log.pc = self.pc;
        log.nzcv = self.nzcv;
        log.clobbered = self.clobbered;
        log.clobbered_reads = self.clobbered_reads.get();
        log.narrow = self.narrow;
        log.edits.clear();
        self.recording = true;
    }

    /// Stop logging and trade the filled log back into `slot`.
    pub fn finish_undo(&mut self, slot: &mut RegUndo) {
        if std::mem::take(&mut self.recording) {
            std::mem::swap(&mut self.undo, slot);
        }
    }

    /// Put back every logged entry, newest first, and the small fields.
    pub fn undo(&mut self, log: RegUndo) {
        for edit in log.edits.into_iter().rev() {
            // Each index came from a write that succeeded, so it is in
            // range; the checks keep a bounds-check panic out of the wasm
            // all the same.
            match edit {
                RegEdit::Gpr(i, old) => {
                    if let Some(reg) = self.gpr.get_mut(usize::from(i)) {
                        *reg = old;
                    }
                }
                RegEdit::Fpr(i, old) => self.fpr[usize::from(i & 31)] = old,
                RegEdit::Origin(i, old) => self.clobber_origins[usize::from(i & 63)] = old,
            }
        }
        self.sp = log.sp;
        self.pc = log.pc;
        self.nzcv = log.nzcv;
        self.clobbered = log.clobbered;
        self.clobbered_reads.set(log.clobbered_reads);
        self.narrow = log.narrow;
    }

    /// Start a step's changed set.
    pub fn start_changes(&mut self) {
        self.written = 0;
    }

    /// Keep register `bit`'s value (numbered as in `written`) from before
    /// the step's first write to it. Every write a step can make to gpr, sp
    /// or fpr calls this first.
    fn note_write(&mut self, bit: u32) {
        if self.written & (1 << bit) == 0 {
            self.written |= 1 << bit;
            match bit {
                0..=30 => self.before_gpr[bit as usize] = self.gpr[bit as usize],
                31 => self.before_gpr[31] = self.sp,
                _ => {
                    let i = (bit - 32) as usize & 31;
                    self.before_fpr[i] = self.fpr[i];
                }
            }
        }
    }

    /// The registers written since `start_changes` that now hold another
    /// value, ascending: x0-x30 and sp (31) into `gpr`, v0-v31 into `fpr`.
    pub fn changed(&self, gpr: &mut Vec<u8>, fpr: &mut Vec<u8>) {
        gpr.clear();
        fpr.clear();
        let mut bits = self.written;
        while bits != 0 {
            let bit = bits.trailing_zeros() as usize;
            bits &= bits - 1;
            match bit {
                0..=30 if self.gpr[bit] != self.before_gpr[bit] => gpr.push(bit as u8),
                31 if self.sp != self.before_gpr[31] => gpr.push(31),
                32..=63 if self.fpr[(bit - 32) & 31] != self.before_fpr[(bit - 32) & 31] => {
                    fpr.push((bit - 32) as u8)
                }
                _ => {}
            }
        }
    }

    /// The registers written since `start_changes`, another value or not: bit
    /// N for xN, 31 for sp, 32 + N for vN.
    pub fn written(&self) -> u64 {
        self.written
    }

    /// What register `bit` (numbered as in `written`) held before the step's
    /// first write to it, when it wrote it, and what it holds now.
    pub fn before_and_now(&self, bit: usize) -> [u128; 2] {
        let i = bit & 31;
        match bit {
            0..=30 => [self.before_gpr[i].into(), self.gpr[i].into()],
            31 => [self.before_gpr[31].into(), self.sp.into()],
            _ => [self.before_fpr[i], self.fpr[i]],
        }
    }

    fn log(&mut self, edit: RegEdit) {
        if self.recording {
            self.undo.edits.push(edit);
        }
    }

    /// Note and log `fpr[index]` before a write replaces it.
    fn log_fpr(&mut self, index: u8) {
        self.note_write(32 + u32::from(index & 31));
        self.log(RegEdit::Fpr(index, self.fpr[usize::from(index & 31)]));
    }

    /// Overwrite everything AAPCS64 lets a called function change: x0-x18,
    /// v0-v7 and v16-v31, bits 127:64 of v8-v15, and NZCV. `keep_x0` and
    /// `keep_v0` spare the register the return value came back in.
    pub fn clobber_caller_saved(&mut self, keep_x0: bool, keep_v0: bool, call_pc: u64) {
        if self.recording {
            // Everything below may change, so all of it goes in the log:
            // a library call is one step among thousands.
            for i in 0..31 {
                self.log(RegEdit::Gpr(i, self.gpr[usize::from(i)]));
            }
            for i in 0..32 {
                self.log_fpr(i);
            }
            for i in 0..64 {
                self.log(RegEdit::Origin(i, self.clobber_origins[usize::from(i)]));
            }
        }
        let first = usize::from(keep_x0);
        for bit in (first as u32..=18).chain(32..64) {
            self.note_write(bit);
        }
        for reg in &mut self.gpr[first..=18] {
            *reg = CLOBBER_PATTERN;
        }
        let pattern = u128::from(CLOBBER_PATTERN);
        let mut d = 0u32;
        for (i, reg) in self.fpr.iter_mut().enumerate() {
            if i == 0 && keep_v0 {
                continue;
            }
            if (8..16).contains(&i) {
                *reg = (*reg & u128::from(u64::MAX)) | (pattern << 64);
            } else {
                *reg = (pattern << 64) | pattern;
                d |= 1 << i;
            }
        }
        self.nzcv = NzcvFlags::unpack(CLOBBER_NZCV);
        let x = (0x7_FFFF & !u32::from(keep_x0)) | FLAGS_BIT; // x0-x18, flags
        self.clobbered.x |= x;
        self.clobbered.d |= d;
        self.narrow &= !x; // the pattern fills all 64 bits
        let fresh = u64::from(x) | (u64::from(d) << 32);
        for (code, origin) in self.clobber_origins.iter_mut().enumerate() {
            if (fresh >> code) & 1 != 0 {
                // Every address the loader hands out fits in 32 bits.
                *origin = ClobberOrigin { register: code as u8, call_pc: call_pc as u32, copied_at: 0 };
            }
        }
    }

    /// Mark the callee-saved registers in `mask` (bit N for xN) as left
    /// changed by the call whose `ret` is at `ret_pc`, so the caller's first
    /// read of one is noted the way a library call's leftovers are. The
    /// origin's register (19 to 28) is what tells the two kinds of note
    /// apart.
    pub fn mark_callee_saved(&mut self, mask: u32, ret_pc: u64) {
        for code in 19..29u8 {
            if (mask >> code) & 1 != 0 {
                self.log(RegEdit::Origin(code, self.clobber_origins[usize::from(code)]));
                // Every address the loader hands out fits in 32 bits.
                self.clobber_origins[usize::from(code)] =
                    ClobberOrigin { register: code, call_pc: ret_pc as u32, copied_at: 0 };
            }
        }
        self.clobbered.x |= mask;
    }

    /// The callee-saved registers still holding what a returning call left
    /// in them, with the `ret` that left it.
    pub fn callee_leftovers(&self) -> Vec<(u8, u64)> {
        (19..29u8)
            .filter(|&r| (self.clobbered.x >> r) & 1 != 0)
            .map(|r| (r, self.clobber_origins[usize::from(r)]))
            // A copy takes the origin on for its note, but the call did not change the copy.
            .filter(|(r, origin)| origin.register == *r)
            .map(|(r, origin)| (r, u64::from(origin.call_pc)))
            .collect()
    }

    /// The clobbered registers read since the last take, emptied.
    pub fn take_clobbered_reads(&self) -> RegMask {
        self.clobbered_reads.take()
    }

    /// Where the leftovers in register `code` (`FLAGS_CODE` numbering)
    /// came from. The `& 63` here and below keeps a bounds-check panic out
    /// of the wasm.
    pub fn clobber_origin(&self, code: u8) -> ClobberOrigin {
        self.clobber_origins[usize::from(code & 63)]
    }

    /// A copy (`mov`, `fmov`) moves leftovers without using them: the
    /// destination takes over the source's origin, so a note waits for the
    /// read that uses the value and then names the copy.
    pub fn carry_clobber(&mut self, from: u8, to: u8, pc: u32) {
        let mut origin = self.clobber_origins[usize::from(from & 63)];
        if origin.copied_at == 0 {
            origin.copied_at = pc;
        }
        self.log(RegEdit::Origin(to, self.clobber_origins[usize::from(to & 63)]));
        self.clobber_origins[usize::from(to & 63)] = origin;
        if to < 32 {
            self.clobbered.x |= 1 << to;
        } else {
            self.clobbered.d |= 1 << (to - 32);
        }
    }

    /// Evaluate a condition, as a read of the flags.
    #[inline(never)]
    pub fn condition_holds(&self, cond: Condition) -> bool {
        if cond != Condition::AL {
            self.mark_flags_read();
        }
        self.nzcv.check(cond)
    }

    /// The carry flag, as `adc` and `sbc` read it.
    #[inline(never)]
    pub fn carry_flag(&self) -> bool {
        self.mark_flags_read();
        self.nzcv.c
    }

    /// Set the flags a conditional compare chose. Its literal is the one
    /// flags write that can spell the call's pattern, so the write also
    /// ends the flags' life as that call's leftovers.
    pub fn set_nzcv(&mut self, flags: NzcvFlags) {
        self.clobbered.x &= !FLAGS_BIT;
        self.nzcv = flags;
    }

    /// The executor sets the flags by assigning `nzcv` wherever an
    /// instruction writes them, so there is no one write to clear the mark
    /// on. The flags count as a call's leftovers while they still read as
    /// its pattern instead, which no compare produces; a conditional
    /// compare's literal can, so it writes through `set_nzcv`.
    fn mark_flags_read(&self) {
        if self.nzcv.pack() == CLOBBER_NZCV {
            self.mark_read(FLAGS_BIT, 0);
        }
    }

    /// Note which of these registers a read found still holding a call's
    /// leftovers.
    fn mark_read(&self, x: u32, d: u32) {
        let (x, d) = (x & self.clobbered.x, d & self.clobbered.d);
        if x | d != 0 {
            let seen = self.clobbered_reads.get();
            self.clobbered_reads.set(RegMask { x: seen.x | x, d: seen.d | d });
        }
    }

    /// Read a general-purpose register. Index 31 returns zero (XZR/WZR).
    /// When `sf` is false the upper 32 bits are masked off.
    // The register accessors stay out of line: inlined into every executor
    // call site, the clobber bookkeeping pushed the wasm over its budget.
    #[inline(never)]
    pub fn read_gpr(&self, index: u8, sf: bool) -> u64 {
        let val = if index >= 31 {
            0
        } else {
            self.mark_read(1 << index, 0);
            self.gpr[index as usize]
        };
        if sf { val } else { val & 0xFFFF_FFFF }
    }

    /// Write a general-purpose register. Index 31 is a no-op (write to XZR).
    /// When `sf` is false the value is zero-extended from 32 bits.
    #[inline(never)]
    pub fn write_gpr(&mut self, index: u8, sf: bool, value: u64) {
        if index >= 31 {
            return;
        }
        self.clobbered.x &= !(1 << index);
        self.narrow = (self.narrow & !(1 << index)) | (u32::from(!sf) << index);
        self.note_write(u32::from(index));
        self.log(RegEdit::Gpr(index, self.gpr[index as usize]));
        self.gpr[index as usize] = if sf { value } else { value & 0xFFFF_FFFF };
    }

    /// The width xN's latest write had: 4 after a write to wN, else 8.
    pub fn write_width(&self, index: u8) -> u8 {
        if (self.narrow >> (index & 31)) & 1 != 0 { 4 } else { 8 }
    }

    /// Read the stack pointer.
    pub fn read_sp(&self) -> u64 {
        self.sp
    }

    /// Write the stack pointer.
    pub fn write_sp(&mut self, value: u64) {
        self.note_write(31);
        self.sp = value;
    }

    /// Read a register where index 31 means SP instead of XZR.
    pub fn read_gpr_or_sp(&self, index: u8, sf: bool) -> u64 {
        if index >= 31 {
            return if sf { self.sp } else { self.sp & 0xFFFF_FFFF };
        }
        self.read_gpr(index, sf)
    }

    /// Write a register where index 31 means SP instead of XZR.
    pub fn write_gpr_or_sp(&mut self, index: u8, sf: bool, value: u64) {
        if index >= 31 {
            self.note_write(31);
            self.sp = if sf { value } else { value & 0xFFFF_FFFF };
        } else {
            self.write_gpr(index, sf, value);
        }
    }

    /// Read the program counter.
    pub fn read_pc(&self) -> u64 {
        self.pc
    }

    /// Write the program counter.
    pub fn write_pc(&mut self, value: u64) {
        self.pc = value;
    }

    /// Snapshot all 31 GPRs + SP as a flat array (for change detection).
    pub fn snapshot(&self) -> [u64; 32] {
        let mut out = [0u64; 32];
        out[..31].copy_from_slice(&self.gpr);
        out[31] = self.sp;
        out
    }

    /// Read the low 64 bits of an FP register: the D view.
    #[inline(never)]
    pub fn read_fpr_bits(&self, index: u8) -> u64 {
        if index >= 32 {
            return 0;
        }
        self.mark_read(0, 1 << index);
        self.fpr[index as usize] as u64
    }

    /// Write the D view of an FP register. Like the hardware, a D write
    /// zeroes bits 127:64.
    #[inline(never)]
    pub fn write_fpr_bits(&mut self, index: u8, value: u64) {
        if index >= 32 {
            return;
        }
        self.unclobber_fpr(index);
        self.log_fpr(index);
        self.fpr[index as usize] = u128::from(value);
    }

    /// Read the whole 128-bit register: the Q (and V) view. Vector reads
    /// are not tracked: the lane engine reads whole registers, destinations
    /// included, for lanes an instruction never uses, so a note from here
    /// would be wrong as often as right.
    #[inline(never)]
    pub fn read_fpr_q(&self, index: u8) -> u128 {
        if index >= 32 {
            return 0;
        }
        self.fpr[index as usize]
    }

    /// Write the whole 128-bit register: the Q (and V) view.
    #[inline(never)]
    pub fn write_fpr_q(&mut self, index: u8, value: u128) {
        if index >= 32 {
            return;
        }
        self.unclobber_fpr(index);
        self.log_fpr(index);
        self.fpr[index as usize] = value;
    }

    /// A write of the low 64 bits replaces whatever a call left there.
    fn unclobber_fpr(&mut self, index: u8) {
        self.clobbered.d &= !(1 << index);
    }

    /// Write a B/H/S/D scalar view (1, 2, 4 or 8 bytes). Everything above
    /// the written width is zeroed, which is what a SIMD&FP scalar
    /// destination does on AArch64.
    #[inline(never)]
    pub fn write_fpr_scalar(&mut self, index: u8, bytes: u8, value: u64) {
        if index >= 32 {
            return;
        }
        self.unclobber_fpr(index);
        self.log_fpr(index);
        self.fpr[index as usize] = match bytes {
            1 => u128::from(value as u8),
            2 => u128::from(value as u16),
            4 => u128::from(value as u32),
            _ => u128::from(value),
        };
    }

    /// Read one lane of `esize_bytes` (1, 2, 4 or 8) as a zero-extended
    /// u64. An out-of-range lane or element size reads zero.
    #[inline(never)]
    pub fn read_fpr_lane(&self, index: u8, esize_bytes: u8, lane: u8) -> u64 {
        let (bits, shift) = match Self::lane_position(index, esize_bytes, lane) {
            Some(pos) => pos,
            None => return 0,
        };
        let mask = Self::lane_mask(bits);
        ((self.fpr[index as usize] >> shift) & mask) as u64
    }

    /// Write one lane of `esize_bytes` (1, 2, 4 or 8). Unlike a scalar
    /// write this leaves every other bit of the register alone.
    #[inline(never)]
    pub fn write_fpr_lane(&mut self, index: u8, esize_bytes: u8, lane: u8, value: u64) {
        let (bits, shift) = match Self::lane_position(index, esize_bytes, lane) {
            Some(pos) => pos,
            None => return,
        };
        // A lane in the low half counts as writing all of it: a narrow lane
        // leaves junk beside it, but a missed note beats a false one.
        if shift < 64 {
            self.unclobber_fpr(index);
        }
        let mask = Self::lane_mask(bits);
        self.log_fpr(index);
        let slot = &mut self.fpr[index as usize];
        *slot = (*slot & !(mask << shift)) | ((u128::from(value) & mask) << shift);
    }

    /// Element width in bits and its bit offset inside the register, or
    /// None when the lane does not exist.
    fn lane_position(index: u8, esize_bytes: u8, lane: u8) -> Option<(u32, u32)> {
        if index >= 32 || esize_bytes == 0 || esize_bytes > 8 {
            return None;
        }
        let bits = u32::from(esize_bytes) * 8;
        // lanes run 0..(128 / bits): a lane whose start fits but whose end
        // does not (lane 8 of a 16-byte-wide byte view is fine, lane 3 of
        // an 8-byte view is not) must read zero, not a truncated slice.
        if u32::from(lane) >= 128 / bits {
            return None;
        }
        Some((bits, u32::from(lane) * bits))
    }

    fn lane_mask(bits: u32) -> u128 {
        if bits >= 128 { u128::MAX } else { (1u128 << bits) - 1 }
    }

    /// Read an FP register as f64. The low 64 bits are interpreted as the
    /// IEEE double.
    pub fn read_fpr_f64(&self, index: u8) -> f64 {
        f64::from_bits(self.read_fpr_bits(index))
    }

    /// Write an FP register as f64. Bits 127:64 are zeroed.
    pub fn write_fpr_f64(&mut self, index: u8, value: f64) {
        self.write_fpr_bits(index, value.to_bits());
    }

    /// Read an FP register as f32: the S view is the low 32 bits of the
    /// same register the D view reads.
    pub fn read_fpr_f32(&self, index: u8) -> f32 {
        f32::from_bits(self.read_fpr_bits(index) as u32)
    }

    /// Write an FP register as f32. Like the hardware, an S write zeroes
    /// everything above the low 32 bits.
    pub fn write_fpr_f32(&mut self, index: u8, value: f32) {
        self.write_fpr_scalar(index, 4, u64::from(value.to_bits()));
    }
}

impl Default for RegisterFile {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn xzr_reads_zero() {
        let rf = RegisterFile::new();
        assert_eq!(rf.read_gpr(31, true), 0);
        assert_eq!(rf.read_gpr(31, false), 0);
    }

    #[test]
    fn xzr_write_is_noop() {
        let mut rf = RegisterFile::new();
        rf.write_gpr(31, true, 0xDEAD);
        assert_eq!(rf.read_gpr(31, true), 0);
    }

    #[test]
    fn w_register_truncates() {
        let mut rf = RegisterFile::new();
        rf.write_gpr(0, true, 0xFFFF_FFFF_1234_5678);
        assert_eq!(rf.read_gpr(0, false), 0x1234_5678);
    }

    #[test]
    fn w_register_write_zeros_upper() {
        let mut rf = RegisterFile::new();
        rf.write_gpr(0, true, 0xFFFF_FFFF_FFFF_FFFF);
        rf.write_gpr(0, false, 0x42);
        assert_eq!(rf.read_gpr(0, true), 0x42);
    }

    #[test]
    fn sp_via_index_31() {
        let mut rf = RegisterFile::new();
        rf.write_sp(0x8000_0000);
        assert_eq!(rf.read_gpr_or_sp(31, true), 0x8000_0000);
        rf.write_gpr_or_sp(31, true, 0x7FFF_FFF0);
        assert_eq!(rf.read_sp(), 0x7FFF_FFF0);
    }

    #[test]
    fn nzcv_pack() {
        let flags = NzcvFlags { n: true, z: false, c: true, v: false };
        assert_eq!(flags.pack(), 0b1010);
    }

    #[test]
    fn nzcv_unpack_is_the_inverse_of_pack() {
        // CCMP's literal path writes this nibble straight into the flags,
        // so the two directions of the same four bits cannot drift.
        for bits in 0..16u8 {
            assert_eq!(NzcvFlags::unpack(bits).pack(), bits);
        }
        let f = NzcvFlags::unpack(0b0100);
        assert!(f.z && !f.n && !f.c && !f.v, "bit 2 is Z");
    }

    #[test]
    fn condition_table_and_from_u8_agree_on_every_row() {
        for (primary, aliases, bits) in CONDITIONS {
            let cond = Condition::from_u8(*bits).unwrap();
            assert_eq!(
                cond as u8, *bits,
                "{primary}: the enum discriminant and the table bits diverged"
            );
            // Aliases share the primary's encoding; nothing else in the table
            // reuses it.
            for alias in *aliases {
                assert_ne!(*alias, *primary, "{primary} lists itself as an alias");
            }
            let same_bits = CONDITIONS.iter().filter(|(_, _, b)| b == bits).count();
            assert_eq!(same_bits, 1, "{primary}: encoding {bits:#06b} appears twice");
        }
        // Every enum value the decoder can produce has a table row.
        for bits in 0..=0b1110u8 {
            assert!(
                CONDITIONS.iter().any(|(_, _, b)| *b == bits),
                "encoding {bits:#06b} has no table row"
            );
        }
    }

    #[test]
    fn reserved_nv_encoding_folds_onto_al() {
        assert_eq!(Condition::from_u8(0b1111).unwrap(), Condition::AL);
    }

    #[test]
    fn condition_eq_ne() {
        let z_set = NzcvFlags { n: false, z: true, c: false, v: false };
        assert!(z_set.check(Condition::EQ));
        assert!(!z_set.check(Condition::NE));
    }

    #[test]
    fn condition_signed_comparisons() {
        // n=1, v=1 -> n==v -> GE true, LT false
        let nv = NzcvFlags { n: true, z: false, c: false, v: true };
        assert!(nv.check(Condition::GE));
        assert!(!nv.check(Condition::LT));

        // n=1, v=0 -> n!=v -> GE false, LT true
        let n_only = NzcvFlags { n: true, z: false, c: false, v: false };
        assert!(!n_only.check(Condition::GE));
        assert!(n_only.check(Condition::LT));
    }

    #[test]
    fn condition_gt_le() {
        // GT: !z && (n==v)
        let flags = NzcvFlags { n: false, z: false, c: false, v: false };
        assert!(flags.check(Condition::GT));
        assert!(!flags.check(Condition::LE));

        // LE: z || (n!=v)
        let z_set = NzcvFlags { n: false, z: true, c: false, v: false };
        assert!(!z_set.check(Condition::GT));
        assert!(z_set.check(Condition::LE));
    }

    #[test]
    fn condition_hi_ls() {
        // HI: c && !z
        let c_set = NzcvFlags { n: false, z: false, c: true, v: false };
        assert!(c_set.check(Condition::HI));
        assert!(!c_set.check(Condition::LS));
    }

    #[test]
    fn condition_al_always() {
        let any = NzcvFlags { n: true, z: true, c: true, v: true };
        assert!(any.check(Condition::AL));
        let none = NzcvFlags::default();
        assert!(none.check(Condition::AL));
    }

    #[test]
    fn condition_invert() {
        assert_eq!(Condition::EQ.invert(), Condition::NE);
        assert_eq!(Condition::NE.invert(), Condition::EQ);
        assert_eq!(Condition::GE.invert(), Condition::LT);
        assert_eq!(Condition::LT.invert(), Condition::GE);
        assert_eq!(Condition::AL.invert(), Condition::AL);
    }

    #[test]
    fn shift_lsl() {
        assert_eq!(apply_shift(1, ShiftType::LSL, 4, true), 16);
        assert_eq!(apply_shift(1, ShiftType::LSL, 31, false), 0x8000_0000);
    }

    #[test]
    fn shift_lsr() {
        assert_eq!(apply_shift(0x80, ShiftType::LSR, 4, true), 0x8);
        assert_eq!(apply_shift(0x8000_0000, ShiftType::LSR, 31, false), 1);
    }

    #[test]
    fn shift_asr_sign_extends() {
        // 64-bit: high bit set, ASR should sign-extend
        let val: u64 = 0x8000_0000_0000_0000;
        let result = apply_shift(val, ShiftType::ASR, 4, true);
        assert_eq!(result, 0xF800_0000_0000_0000);

        // 32-bit: bit 31 set, ASR should sign-extend within 32 bits
        let val32: u64 = 0x8000_0000;
        let result32 = apply_shift(val32, ShiftType::ASR, 4, false);
        assert_eq!(result32, 0x0000_0000_F800_0000);
    }

    #[test]
    fn shift_ror() {
        assert_eq!(apply_shift(1, ShiftType::ROR, 1, true), 0x8000_0000_0000_0000);
        assert_eq!(apply_shift(1, ShiftType::ROR, 1, false), 0x8000_0000);
    }

    #[test]
    fn snapshot_captures_sp() {
        let mut rf = RegisterFile::new();
        rf.write_gpr(0, true, 100);
        rf.write_sp(200);
        let snap = rf.snapshot();
        assert_eq!(snap[0], 100);
        assert_eq!(snap[31], 200);
    }

    #[test]
    fn shift_amount_zero_is_identity_for_all_types() {
        let val: u64 = 0x8000_0000_0000_0001;
        assert_eq!(apply_shift(val, ShiftType::LSL, 0, true), val);
        assert_eq!(apply_shift(val, ShiftType::LSR, 0, true), val);
        assert_eq!(apply_shift(val, ShiftType::ASR, 0, true), val);
        assert_eq!(apply_shift(val, ShiftType::ROR, 0, true), val);
    }

    #[test]
    fn shift_amount_63_at_the_64_bit_boundary() {
        assert_eq!(apply_shift(1, ShiftType::LSL, 63, true), 0x8000_0000_0000_0000);
        assert_eq!(apply_shift(0x8000_0000_0000_0000, ShiftType::LSR, 63, true), 1);
        assert_eq!(apply_shift(0x8000_0000_0000_0000, ShiftType::ASR, 63, true), u64::MAX);
        assert_eq!(apply_shift(1, ShiftType::ROR, 63, true), 2);
    }

    #[test]
    fn shift_amount_31_at_the_32_bit_boundary() {
        assert_eq!(apply_shift(0x8000_0000, ShiftType::ASR, 31, false), 0xFFFF_FFFF);
        assert_eq!(apply_shift(1, ShiftType::ROR, 31, false), 2);
    }

    #[test]
    fn shift_masks_the_operand_to_32_bits_when_sf_clear() {
        // the upper half of the input never leaks into a 32-bit shift
        assert_eq!(apply_shift(0xFFFF_FFFF_0000_00F0, ShiftType::LSL, 0, false), 0xF0);
        assert_eq!(apply_shift(0xFFFF_FFFF_8000_0000, ShiftType::LSR, 31, false), 1);
    }

    #[test]
    fn sp_access_masks_like_a_w_register_when_sf_clear() {
        let mut rf = RegisterFile::new();
        rf.write_sp(0x0000_0001_2345_6789);
        assert_eq!(rf.read_gpr_or_sp(31, false), 0x2345_6789);
        rf.write_gpr_or_sp(31, false, 0xFFFF_FFFF_0000_0010);
        assert_eq!(rf.read_sp(), 0x10);
    }

    #[test]
    fn fpr_index_past_31_reads_zero_and_ignores_writes() {
        let mut rf = RegisterFile::new();
        rf.write_fpr_bits(32, 0xDEAD);
        assert_eq!(rf.read_fpr_bits(32), 0);
    }

    #[test]
    fn scalar_writes_zero_everything_above_their_width() {
        let mut rf = RegisterFile::new();
        rf.write_fpr_q(3, u128::MAX);
        rf.write_fpr_bits(3, 0x1122_3344_5566_7788);
        assert_eq!(rf.read_fpr_q(3), 0x1122_3344_5566_7788);
        rf.write_fpr_q(3, u128::MAX);
        rf.write_fpr_f32(3, f32::from_bits(0xC0A0_0000));
        assert_eq!(rf.read_fpr_q(3), 0xC0A0_0000);
        rf.write_fpr_q(3, u128::MAX);
        rf.write_fpr_scalar(3, 1, 0xABCD);
        assert_eq!(rf.read_fpr_q(3), 0xCD);
        rf.write_fpr_scalar(3, 2, 0x00AB_CDEF);
        assert_eq!(rf.read_fpr_q(3), 0xCDEF);
    }

    #[test]
    fn lane_writes_leave_the_other_lanes_alone_and_out_of_range_lanes_read_zero() {
        let mut rf = RegisterFile::new();
        rf.write_fpr_q(7, 0x0f0e_0d0c_0b0a_0908_0706_0504_0302_0100);
        rf.write_fpr_lane(7, 1, 15, 0xEE);
        rf.write_fpr_lane(7, 4, 1, 0xFFFF_FFFF_AAAA_BBBB);
        assert_eq!(rf.read_fpr_q(7), 0xee0e_0d0c_0b0a_0908_aaaa_bbbb_0302_0100);
        assert_eq!(rf.read_fpr_lane(7, 1, 15), 0xEE);
        assert_eq!(rf.read_fpr_lane(7, 8, 1), 0xee0e_0d0c_0b0a_0908);
        assert_eq!(rf.read_fpr_lane(7, 8, 2), 0);
        assert_eq!(rf.read_fpr_lane(7, 4, 4), 0);
        assert_eq!(rf.read_fpr_lane(7, 1, 16), 0);
        rf.write_fpr_lane(7, 8, 2, 0x1234);
        assert_eq!(rf.read_fpr_q(7), 0xee0e_0d0c_0b0a_0908_aaaa_bbbb_0302_0100);
    }

    #[test]
    fn undo_puts_back_registers_flags_and_clobber_state() {
        let mut rf = RegisterFile::new();
        rf.write_gpr(3, true, 33);
        rf.write_fpr_q(4, 44);
        rf.write_sp(0x8000);
        rf.write_pc(0x40_0000);
        let mut log = RegUndo::default();
        rf.record_undo(&mut log);
        rf.write_gpr(3, true, 1);
        rf.write_gpr(3, false, 2);
        rf.write_fpr_lane(4, 1, 15, 0xFF);
        rf.write_fpr_scalar(5, 4, 7);
        rf.write_sp(0x7FF0);
        rf.write_pc(0x40_0004);
        rf.set_nzcv(NzcvFlags::unpack(0b0110));
        rf.clobber_caller_saved(false, false, 0x40_0010);
        rf.carry_clobber(0, 20, 0x40_0014);
        rf.finish_undo(&mut log);
        rf.undo(log);
        assert_eq!(rf.read_gpr(3, true), 33);
        assert_eq!(rf.read_fpr_q(4), 44);
        assert_eq!(rf.read_fpr_q(5), 0);
        assert_eq!(rf.read_sp(), 0x8000);
        assert_eq!(rf.read_pc(), 0x40_0000);
        assert_eq!(rf.nzcv, NzcvFlags::default());
        assert!(rf.clobbered.is_empty(), "no register holds a call's leftovers again");
        assert_eq!(rf.clobber_origin(20).call_pc, 0);
    }

    // No step calls write_sp today, so the step tests cannot see its note.
    #[test]
    fn a_write_to_sp_is_in_the_changed_set() {
        let mut rf = RegisterFile::new();
        rf.start_changes();
        rf.write_sp(0x7FF0);
        let (mut gpr, mut fpr) = (Vec::new(), Vec::new());
        rf.changed(&mut gpr, &mut fpr);
        assert_eq!(gpr, [31]);
        assert!(fpr.is_empty());
    }
}
