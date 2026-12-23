//! Which operands an instruction takes, judged as GNU as judges them: the
//! registers of one width, `sp` or `xzr` where register 31 can mean it, an
//! address based on an x register, a plain number where a label cannot go.
//! `check_line` runs before a line is encoded, since the encoders read a
//! register as a number and a width and would build a word for each of
//! these. A refusal opens with GNU as's own words and adds one line on what
//! to write instead. tests/operand_shapes.rs holds the words to a table
//! read from GNU as.

use super::*;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// x0 to x30, or w0 to w30.
    Gpr { x: bool },
    Zero { x: bool },
    Sp { x: bool },
    /// A b, h, s, d or q register.
    Fp,
    /// A label, or a label plus or minus a number: an address.
    Label,
    /// A number, a character, or a name that stands for a number.
    Value,
    /// A bracketed address, a vector operand, a register list.
    Other,
}

impl Kind {
    /// Whether a general register is 64 bits wide, `None` for anything else.
    fn is_x(self) -> Option<bool> {
        match self {
            Kind::Gpr { x } | Kind::Zero { x } | Kind::Sp { x } => Some(x),
            _ => None,
        }
    }

    fn is_sp(self) -> bool {
        matches!(self, Kind::Sp { .. })
    }

    fn is_zero(self) -> bool {
        matches!(self, Kind::Zero { .. })
    }

    fn is_number(self) -> bool {
        matches!(self, Kind::Value | Kind::Label)
    }
}

/// The operand slots of each instruction whose operands follow one pattern;
/// add, sub and the logical operations have rules of their own below.
/// `z`: a register, all of them one width. `a`: a register of either width.
/// `x`, `w`: a register of that width. `s`: a register like `z`, or a
/// number. `n`: a number, which may be left out. `r`: a general or a SIMD&FP
/// register. `v`: a general register or a vector. `m`: an address. `.`: left
/// to the encoder.
const SLOTS: &[(&str, &str)] = &[
    ("adc adcs sbc sbcs mul mneg udiv sdiv csel csinc csinv csneg", "zzz"),
    ("madd msub", "zzzz"),
    ("smull umull smnegl umnegl", "xww"),
    ("smaddl smsubl umaddl umsubl", "xwwx"),
    ("smulh umulh", "xxx"),
    ("cinc cinv cneg clz cls rbit rev rev16 rev32", "zz"),
    ("cset csetm cbz cbnz tbz tbnz movz movk movn umov smov", "z"),
    ("lsl lsr asr ror", "zzs"),
    ("extr", "zzzn"),
    ("ubfx sbfx bfi bfxil ubfiz sbfiz", "zznn"),
    ("ccmp ccmn", "zsn"),
    ("sxtb sxth uxtb uxth uxtw", "aw"),
    ("sxtw", "xw"),
    ("br blr ret adr adrp", "x"),
    ("ldrb strb ldrh strh", "wm"),
    ("ldrsb ldrsh", "am"),
    ("ldrsw", "xm"),
    ("ldr str ldur stur", "rm"),
    ("ldp stp ldnp stnp", "rrm"),
    ("ldpsw", "xxm"),
    ("ld1 ld2 ld3 ld4 st1 st2 st3 st4 ld1r ld2r ld3r ld4r", ".m"),
    ("scvtf ucvtf", ".rn"),
    ("fcvtzs fcvtzu fcvtns fcvtnu fcvtas fcvtau fcvtms fcvtmu fcvtps fcvtpu", "r.n"),
    ("dup ins", ".v"),
];

/// GNU as words a register it cannot take in operand 1 by every kind of
/// register the mnemonic has a form for, its SVE forms included.
const FIRST_REGISTER: &[(&str, &str)] = &[
    (
        "eon udiv sdiv smulh umulh lsl lsr asr sxtb sxth sxtw uxtb uxth uxtw adr",
        "expected an integer register or SVE vector register",
    ),
    ("mul clz cls rbit", "expected an integer or vector register"),
    ("mvn smull umull rev16 rev32", INTEGER_OR_VECTOR),
    ("orn", "expected an integer, vector or predicate register"),
    ("ands", "expected an integer or predicate register"),
    ("neg rev", UNEXPECTED_REGISTER),
];

// GNU as's words, without the operand number and the echo of the line.
const INTEGER_REGISTER: &str = "expected an integer or zero register";
const INTEGER_OR_SP: &str = "expected an integer or stack pointer register";
const INTEGER_OR_VECTOR: &str = "expected an integer register or Advanced SIMD vector register";
const UNEXPECTED_REGISTER: &str = "unexpected register type";
const REGISTER_FOR_NUMBER: &str = "unexpected register in the immediate operand";
const NUMBER_FOR_REGISTER: &str = "integer register expected in the extended/shifted operand register";
const NOT_CONSTANT: &str = "constant expression required";
const NO_EXTEND: &str = "extending shift is not permitted";
const MISMATCH: &str = "operand mismatch";
// GNU as finds these two after it has read the line, so it quotes no line.
pub(super) const SP_NUMBER: &str = "immediate cannot be moved by a single instruction";
const LOGICAL_LABEL: &str = "invalid immediate";

// The advice under them. `{name}` is the mnemonic, `{a}` and `{b}` what
// `Line::refuse` is given beside it.
const NO_SP: &str = "{name} cannot use sp here: work in another register, and copy with mov \
     (`mov x9, sp` to read sp, `mov sp, x9` to set it)";
const NO_ZERO: &str = "beside a number or an extend, {name} reads register 31 as sp, so `{a}` cannot \
     stand there: use a numbered register, after `mov x9, 0` if you need the 0";
const NO_LABEL: &str = "`{a}` is an address, and {name} needs a plain number here: write the number, \
     or a name set to one with `name = 8`";
const NO_NUMBER: &str =
    "{name} takes a register, not a number: put the number in one first, as in `mov x9, -5`";

/// The second column of the row whose space-separated names hold `name`.
fn row(table: &[(&'static str, &'static str)], name: &str) -> Option<&'static str> {
    table.iter().find(|(names, _)| names.split(' ').any(|n| n == name)).map(|(_, value)| *value)
}

/// Refuse a line whose operands GNU as refuses. `is_label` says whether an
/// operand's text is an address. The hosted pipeline calls this before it
/// turns names into numbers, since it holds the labels and the echo has to
/// quote the line as it was written.
pub(crate) fn check_line(
    line: &str, is_label: &dyn Fn(&str) -> bool, ln: usize,
) -> Result<(), EmuError> {
    let (mnemonic, operands) = split_mnemonic(line);
    // Folded as `encode_line` folds it, so no spelling it takes slips past.
    let name = mnemonic.to_uppercase().to_ascii_lowercase();
    let line = Line { ops: split_operands(operands), name, is_label, ln };
    line.low12()?;
    match line.name.as_str() {
        "add" | "adds" | "sub" | "subs" | "cmp" | "cmn" | "neg" | "negs" => line.arithmetic(),
        "and" | "ands" | "tst" | "orr" | "eor" | "bic" | "orn" | "eon" | "mvn" => line.logical(),
        "mov" => line.mov(),
        "fmov" => line.fmov(),
        name => row(SLOTS, name).map_or(Ok(()), |slots| line.slots(slots)),
    }
}

struct Line<'a> {
    /// Lowercase, as GNU as quotes it.
    name: String,
    ops: Vec<&'a str>,
    is_label: &'a dyn Fn(&str) -> bool,
    ln: usize,
}

impl Line<'_> {
    fn kind(&self, op: &str) -> Kind {
        let op = op.trim();
        if op.eq_ignore_ascii_case("sp") || op.eq_ignore_ascii_case("wsp") {
            return Kind::Sp { x: op.len() == 2 };
        }
        // Asked first: the parsers write out a message for what is no register,
        // and every number and label of a long program would pay for one.
        let register = looks_like_register(op);
        if register {
            match parse_register(op, self.ln) {
                Ok((31, x)) => return Kind::Zero { x },
                Ok((_, x)) => return Kind::Gpr { x },
                Err(_) if parse_fp_register(op, self.ln).is_ok() => return Kind::Fp,
                Err(_) => {}
            }
        }
        if op.trim_start_matches(['#', '-']).bytes().all(|b| b.is_ascii_digit()) {
            Kind::Value
        } else if (self.is_label)(op) {
            Kind::Label
        } else if register || op.starts_with(['[', '{', '=']) || parse_vec_operand(op).is_some() {
            Kind::Other
        } else {
            Kind::Value
        }
    }

    /// The server's words, for `operand` when it is not 0, and the advice.
    /// The one place that builds a refusal: a `format!` at each would add
    /// kilobytes to the wasm.
    fn refuse(&self, words: &str, operand: usize, advice: &str, a: &str, b: &str) -> Result<(), EmuError> {
        let advice = advice.replace("{name}", &self.name).replace("{a}", a).replace("{b}", b);
        if words == SP_NUMBER || words == LOGICAL_LABEL {
            return asm_err(self.ln, &format!("{words}\n{advice}"));
        }
        let at = if operand > 0 { format!(" at operand {operand}") } else { String::new() };
        Err(gas_refusal(self.ln, &format!("{words}{at}"), &self.name, &self.ops, &advice))
    }

    /// `sp` where the instruction has no form for it.
    fn no_sp(&self, operand: usize) -> Result<(), EmuError> {
        let first = if operand == 1 { row(FIRST_REGISTER, &self.name) } else { None };
        self.refuse(first.unwrap_or(INTEGER_REGISTER), operand, NO_SP, "", "")
    }

    /// Registers of two widths in an instruction that has one. `a` and `b`
    /// are the two operands that differ.
    fn mixed(&self, a: &str, b: &str) -> Result<(), EmuError> {
        let (x, w) = if self.kind(a).is_x() == Some(true) { (a, b) } else { (b, a) };
        // sp has no 32-bit spelling here, so only x registers go beside it.
        let advice = if self.kind(x).is_sp() {
            "`{a}` is 64 bits wide and `{b}` 32, and {name} works on registers of one width: write \
             them all as x registers"
        } else {
            "`{a}` is a 64-bit register and `{b}` a 32-bit one, and {name} works on registers of \
             one width: write them all as x registers, or all as w registers"
        };
        self.refuse(MISMATCH, 0, advice, x, w)
    }

    /// The same register in the other width: x19 for w19, wzr for xzr, and
    /// sp for wsp.
    fn other_width(&self, op: &str) -> String {
        let Ok((num, x)) = parse_register(op, self.ln) else {
            return "sp".to_string();
        };
        let letter = if x { 'w' } else { 'x' };
        if num == 31 { format!("{letter}zr") } else { format!("{letter}{num}") }
    }

    /// `:lo12:label`, the low half of an address, goes in an add and in a
    /// load or store with a plain offset, and nowhere else.
    fn low12(&self) -> Result<(), EmuError> {
        let Some(at) = self.ops.iter().position(|op| op.contains(":lo12:")) else {
            return Ok(());
        };
        let words = match self.name.as_str() {
            "ldp" | "stp" | "ldpsw" | "ldnp" | "stnp" | "ldur" | "stur" => "relocation not allowed",
            _ if self.ops[at].ends_with('!') => "relocation not allowed",
            "movz" | "movk" | "movn" => "this relocation modifier is not allowed on this instruction",
            "adds" | "sub" | "subs" | "cmp" | "cmn" | "mov" => "bad expression",
            "and" | "ands" | "orr" | "eor" | "tst" => "bad expression",
            _ => return Ok(()),
        };
        let advice = "{name} cannot take :lo12: here: make the whole address first, as in \
             `add x9, x9, :lo12:label`, and use x9";
        self.refuse(words, at + 1, advice, "", "")
    }

    /// The walk over `SLOTS`. As in GNU as, an operand of the wrong kind is
    /// named first, whatever the widths; only then do the widths have to fit.
    fn slots(&self, slots: &str) -> Result<(), EmuError> {
        if self.ops.len() < slots.trim_end_matches('n').len() {
            return Ok(()); // the encoder says how many operands it takes
        }
        let first_is_fp = self.kind(self.ops[0]) == Kind::Fp;
        // The first register of a `z` or `s` slot, which the others must match.
        let mut one_width: Option<&str> = None;
        let mut wrong_width: Option<(&str, Option<&str>)> = None;
        for (i, (slot, op)) in slots.chars().zip(&self.ops).enumerate() {
            if slot == 'm' {
                if self.address(i)? {
                    continue;
                }
                return Ok(());
            }
            let kind = self.kind(op);
            match (slot, kind) {
                ('n' | 's', Kind::Label) => return self.refuse(NOT_CONSTANT, i + 1, NO_LABEL, op, ""),
                ('s', Kind::Sp { .. }) => return self.refuse(NOT_CONSTANT, i + 1, NO_SP, "", ""),
                // ins writes one lane, dup a whole register.
                ('v', Kind::Sp { .. })
                    if parse_vec_operand(self.ops[0])
                        .is_some_and(|to| to.lane.is_some() == (self.name == "ins")) =>
                {
                    return self.refuse(INTEGER_OR_VECTOR, i + 1, NO_SP, "", "");
                }
                // scvtf's first operand is an s or d register, and a pair is two
                // registers of one kind: anything else is another form.
                ('r', _) if i == 1 && first_is_fp != (slots.starts_with('.') || kind == Kind::Fp) => {
                    return Ok(());
                }
                ('r', Kind::Sp { .. }) if i == 0 || slots.starts_with('.') => {
                    return self.refuse(UNEXPECTED_REGISTER, i + 1, NO_SP, "", "");
                }
                ('z' | 'a' | 'x' | 'w' | 'r', Kind::Sp { .. }) => return self.no_sp(i + 1),
                ('x' | 'w' | 'a', Kind::Fp) => {
                    let first = if i == 0 { row(FIRST_REGISTER, &self.name) } else { None };
                    let advice = "{name} works on x and w registers, and `{a}` is a floating-point one";
                    return self.refuse(first.unwrap_or(INTEGER_REGISTER), i + 1, advice, op, "");
                }
                // Below 0 is out of a shift's range, which its encoder says.
                ('s', Kind::Value) if !op.trim_start_matches('#').starts_with('-') => continue,
                ('.' | 'n' | 'v', _) | ('r', Kind::Fp) => continue,
                _ => {}
            }
            let Some(x) = kind.is_x() else {
                return Ok(()); // not a register: the encoder's to refuse
            };
            let fits = match slot {
                'a' => true,
                'x' => x,
                'w' => !x,
                _ => self.kind(one_width.get_or_insert(op)).is_x() == Some(x),
            };
            if !fits && wrong_width.is_none() {
                wrong_width = Some((op, one_width));
            }
        }
        match wrong_width {
            Some((op, Some(first))) => self.mixed(first, op),
            Some((op, None)) => {
                let advice = if self.kind(op).is_x() == Some(true) {
                    "{name} takes a w register there: write `{b}`, not `{a}`"
                } else {
                    "{name} takes an x register there: write `{b}`, not `{a}`"
                };
                self.refuse(MISMATCH, 0, advice, op, &self.other_width(op))
            }
            None => Ok(()),
        }
    }

    /// `[base, index]` in operand `i`: the base is an x register or sp, and
    /// the index is never sp. `false` when the address has another mistake,
    /// which GNU as names before the widths and the encoder names here.
    fn address(&self, i: usize) -> Result<bool, EmuError> {
        let Some(inside) = self.ops[i].trim().strip_prefix('[') else {
            return Ok(false);
        };
        let mut parts = inside.split([',', ']']).map(str::trim);
        let base = parts.next().unwrap_or_default();
        match self.kind(base) {
            Kind::Zero { .. } => {
                let advice = "`{a}` always holds 0, so no address starts from it: put the address in \
                     an x register first, as in `ldr x9, =label`";
                self.refuse("invalid base register", i + 1, advice, base, "")?;
            }
            Kind::Gpr { x: false } | Kind::Sp { x: false } => {
                let advice = "an address is 64 bits, so its base is an x register or sp: write \
                     `{b}`, not `{a}`";
                let right = self.other_width(base);
                self.refuse("expected a 64-bit base register", i + 1, advice, base, &right)?;
            }
            Kind::Gpr { .. } | Kind::Sp { .. } => {}
            _ => return Ok(false),
        }
        let index = parts.next().unwrap_or_default();
        // A pair takes no index at all, which its encoder says.
        if i == 1 && self.kind(index).is_sp() {
            let advice = "sp can be the base of an address, not its index: write it first, as in \
                 `[sp, x1]`";
            self.refuse("invalid offset register", i + 1, advice, "", "")?;
        }
        let after = self.ops.get(i + 1).copied().unwrap_or_default();
        let by_register = [index, after].iter().any(|op| looks_like_register(op) || self.kind(op).is_sp());
        Ok(!by_register || parse_addressing_mode(&self.ops[i..].join(","), self.ln).is_ok())
    }

    /// add, sub and their aliases. Two encodings read register 31 as sp (a
    /// number or an extended register last), one reads it as xzr (a plain or
    /// shifted register last), and no line can ask for both.
    fn arithmetic(&self) -> Result<(), EmuError> {
        let compare = matches!(self.name.as_str(), "cmp" | "cmn");
        let negate = matches!(self.name.as_str(), "neg" | "negs");
        let last = if compare || negate { 2 } else { 3 };
        if self.ops.len() < last {
            return Ok(());
        }
        // cmp writes no destination and neg no first source, so the two are
        // one operand here.
        let (to, source, register) = (self.ops[0], self.ops[last - 2], self.ops[last - 1]);
        let (rd, rn, rm) = (self.kind(to), self.kind(source), self.kind(register));
        let (Some(rd_x), Some(rn_x)) = (rd.is_x(), rn.is_x()) else {
            return Ok(());
        };
        let sets_flags = compare || self.name.ends_with('s');
        let destination_fits = if sets_flags { compare || !rd.is_sp() } else { !rd.is_zero() };
        let sp_form = !negate && !rn.is_zero() && destination_fits;
        let beside_sp = rd.is_sp() || rn.is_sp();
        if !sp_form && beside_sp {
            if rd.is_sp() && (sets_flags || negate) {
                return self.no_sp(1);
            }
            let (words, zero) = if rd.is_sp() { (INTEGER_OR_SP, source) } else { (INTEGER_REGISTER, to) };
            let advice = "no form of {name} takes both sp and `{a}`: use a numbered register for one \
                 of them, after `mov x9, 0` or `mov x9, sp`";
            return self.refuse(words, 2, advice, zero, "");
        }
        let modifier = self.ops.get(last).copied().unwrap_or_default();
        let extend = parse_extend_modifier(modifier).is_some();
        let keyword = modifier.get(..3).unwrap_or(modifier).to_ascii_lowercase();
        let zero = if rn.is_zero() { source } else { to };
        if rm.is_sp() {
            return if sp_form {
                self.refuse(REGISTER_FOR_NUMBER, last, NO_SP, "", "")
            } else {
                self.no_sp(last)
            };
        }
        if rm.is_number() {
            return if !sp_form {
                let advice = if negate { NO_NUMBER } else { NO_ZERO };
                self.refuse(NUMBER_FOR_REGISTER, last, advice, zero, "")
            } else if rd_x != rn_x && matches!(keyword.as_str(), "" | "lsl") {
                self.mixed(to, source)
            } else {
                Ok(()) // the encoder checks the number and its shift
            };
        }
        // Not a register, or a shift add never takes: the encoder says which.
        let Some(rm_x) = rm.is_x().filter(|_| !(beside_sp && keyword == "ror")) else {
            return Ok(());
        };
        if extend && !sp_form {
            let advice = if negate {
                "{name} takes lsl, lsr or asr after its register, not an extend: widen it first, as \
                 in `sxtw x9, w1`"
            } else {
                NO_ZERO
            };
            return self.refuse(NO_EXTEND, last, advice, zero, "");
        }
        if rd_x != rn_x {
            return self.mixed(to, source);
        }
        if rm_x == rn_x || (rn_x && extend) {
            return Ok(());
        }
        // A w register beside x ones: only the sp form can widen it, and
        // beside sp itself GNU as does so without a keyword.
        if !rn_x || !sp_form {
            return self.mixed(to, register);
        }
        let words = match keyword.as_str() {
            _ if beside_sp => return Ok(()),
            "" => "missing extend operator",
            "lsl" => "'LSL' operator not allowed",
            "lsr" | "asr" => "extend operator expected",
            _ => return Ok(()), // no modifier of add's: the encoder names it
        };
        let advice = "the last register is 32 bits and the others are 64, so say how to widen it: sxtw \
             for a signed value, uxtw for an unsigned one, then a shift of 0 to 4 if you need it, as \
             in `{name} {a}, sxtw{b}`";
        // An lsl keeps its amount when an extend can carry it.
        let amount = if keyword == "lsl" { &modifier[3..] } else { "" };
        let amount = if matches!(parse_immediate(amount, self.ln), Ok(0..=4)) { amount } else { "" };
        self.refuse(words, last, advice, &self.ops[..last].join(", "), amount)
    }

    /// and, orr, eor and their aliases: with a number last the destination
    /// may be sp and not xzr; with a register last it is the other way round.
    fn logical(&self) -> Result<(), EmuError> {
        let last = if matches!(self.name.as_str(), "tst" | "mvn") { 2 } else { 3 };
        if self.ops.len() < last {
            return Ok(());
        }
        let (to, source, register) = (self.ops[0], self.ops[last - 2], self.ops[last - 1]);
        let (rd, rn, rm) = (self.kind(to), self.kind(source), self.kind(register));
        let (Some(rd_x), Some(rn_x)) = (rd.is_x(), rn.is_x()) else {
            return Ok(());
        };
        let takes_number = !matches!(self.name.as_str(), "orn" | "eon" | "mvn");
        let sets_flags = matches!(self.name.as_str(), "ands" | "tst");
        if rd.is_sp() && (sets_flags || !takes_number) {
            return self.no_sp(1);
        }
        if rn.is_sp() {
            return self.no_sp(last - 1);
        }
        let number_form = takes_number && (sets_flags || !rd.is_zero());
        if rm.is_number() && !number_form {
            let advice = if takes_number { NO_ZERO } else { NO_NUMBER };
            return self.refuse(NUMBER_FOR_REGISTER, last, advice, to, "");
        }
        if number_form && (rm.is_sp() || (rd.is_sp() && rm.is_x().is_some())) {
            return self.refuse(REGISTER_FOR_NUMBER, last, NO_SP, "", "");
        }
        if rm.is_sp() {
            return self.no_sp(last);
        }
        // A shift beside a number, and an extend beside a register, are the
        // encoder's to refuse, and so is a register of another kind.
        let modifier = self.ops.get(last);
        if !(rm.is_number() || rm.is_x().is_some())
            || modifier.is_some_and(|m| rm.is_number() || parse_extend_modifier(m).is_some())
        {
            return Ok(());
        }
        if rd_x != rn_x {
            return self.mixed(to, source);
        }
        if rm.is_x().is_some_and(|x| x != rd_x) {
            return self.mixed(to, register);
        }
        if rm == Kind::Label {
            return self.refuse(LOGICAL_LABEL, 0, NO_LABEL, register, "");
        }
        Ok(())
    }

    fn mov(&self) -> Result<(), EmuError> {
        let [to, from] = self.ops[..] else {
            return Ok(());
        };
        let (rd, rm) = (self.kind(to), self.kind(from));
        let lane = parse_vec_operand(from);
        if rd.is_sp() && rm == Kind::Label {
            return self.refuse(SP_NUMBER, 0, NO_LABEL, from, "");
        }
        let to_lane = parse_vec_operand(to).is_some_and(|to| to.lane.is_some());
        let words = if rd.is_sp() && (rm.is_zero() || lane.is_some()) {
            INTEGER_OR_SP
        } else if rm.is_sp() && (rd.is_zero() || to_lane) {
            INTEGER_OR_VECTOR
        } else if rd.is_x().is_some() && lane.is_some_and(|lane| lane.lane.is_some() && lane.esize < 4) {
            // umov reads a b or h lane; its alias mov stops at s and d.
            let advice = "mov reads only an s or a d lane: write `umov {a}, {b}`";
            return self.refuse(MISMATCH, 0, advice, to, from);
        } else {
            return Ok(());
        };
        let advice = "mov has no form for `{a}` with `{b}`: go through another register, such as x9";
        self.refuse(words, 2, advice, to, from)
    }

    fn fmov(&self) -> Result<(), EmuError> {
        let [to, from] = self.ops[..] else {
            return Ok(());
        };
        if self.kind(to).is_sp() {
            return self.refuse(UNEXPECTED_REGISTER, 1, NO_SP, "", "");
        }
        let vector = parse_vec_operand(to);
        if self.kind(from).is_sp() && vector.is_some_and(|to| to.lane.is_some() && to.esize == 8) {
            return self.no_sp(2);
        }
        let takes_number = self.kind(to) == Kind::Fp || vector.is_some_and(|to| to.lane.is_none());
        if takes_number && self.kind(from) == Kind::Label {
            let advice = "`{a}` is an address: to load the number stored there, write `ldr x9, ={a}` \
                 and then `ldr d0, [x9]`";
            return self.refuse("invalid floating-point constant", 2, advice, from, "");
        }
        Ok(())
    }
}
