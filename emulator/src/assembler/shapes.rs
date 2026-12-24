//! Which operands an instruction takes, judged as GNU as judges them: the
//! registers of one width, `sp` or `xzr` where register 31 can mean it, an
//! address based on an x register, a plain number where a label cannot go.
//! `check_line` runs before a line is encoded, since the encoders read a
//! register as a number and a width and would build a word for each of
//! these. A refusal opens with GNU as's own words and adds one line on what
//! to write instead. tests/operand_shapes.rs holds the words to a table
//! read from GNU as.

use super::*;
use crate::registers::one_case_eq;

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
    /// A number GNU as does not know yet on this line.
    Later,
    /// A bracketed address, a vector operand, a register list, a shift.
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
        matches!(self, Kind::Value | Kind::Later | Kind::Label)
    }
}

/// What an operand is that names something GNU as cannot make a number of
/// while it reads the line.
pub(crate) enum Named {
    /// An address, and the number GNU as puts in for it where a number goes:
    /// how far it is from the start of its section, or 0 where it is left to
    /// ld. `None` for arithmetic no address can have done to it.
    Address(Option<u64>),
    /// A number that needs a name from further down, or one nothing defines.
    Later,
}

/// The operand slots of each instruction whose operands follow one pattern;
/// add, sub and the logical operations have rules of their own below.
/// `z`: a register, all of them one width. `a`: a register of either width.
/// `x`, `w`: a register of that width. `s`: a register like `z`, or a
/// number. `n`: a number, which may be left out. `r`: a general or a SIMD&FP
/// register. `v`: a general register or a vector. `m`: an address. `.`: left
/// to the encoder.
/// The commonest instructions stand first, since each line of a program is
/// looked for from the top.
const SLOTS: &[(&str, &str)] = &[
    ("b bl", "."),
    ("ldr str ldur stur", "rm"),
    ("ldp stp ldnp stnp", "rrm"),
    ("adc adcs sbc sbcs mul mneg udiv sdiv csel csinc csinv csneg lslv lsrv asrv rorv", "zzz"),
    ("madd msub", "zzzz"),
    ("smull umull smnegl umnegl", "xww"),
    ("smaddl smsubl umaddl umsubl", "xwwx"),
    ("smulh umulh", "xxx"),
    ("cinc cinv cneg clz cls rbit rev rev16 rev32 ngc ngcs", "zz"),
    ("cset csetm cbz cbnz movz movk movn umov smov", "z"),
    ("tbz tbnz", "zn"),
    ("lsl lsr asr ror", "zzs"),
    ("extr", "zzzn"),
    ("ubfx sbfx bfi bfxil ubfiz sbfiz", "zznn"),
    ("bfc", "znn"),
    ("ccmp ccmn", "zsn"),
    ("sxtb sxth uxtb uxth uxtw", "aw"),
    ("sxtw", "xw"),
    ("br blr adr adrp", "x"),
    ("ldrb strb ldrh strh ldurb sturb ldurh sturh", "wm"),
    ("ldrsb ldrsh ldursb ldursh", "am"),
    ("ldrsw ldursw", "xm"),
    ("ldpsw", "xxm"),
    ("ld1 ld2 ld3 ld4 st1 st2 st3 st4 ld1r ld2r ld3r ld4r", ".m"),
    ("scvtf ucvtf", ".rn"),
    ("fcvtzs fcvtzu fcvtns fcvtnu fcvtas fcvtau fcvtms fcvtmu fcvtps fcvtpu", "r.n"),
    ("dup ins", ".v"),
    (
        "shl sshr ushr ssra usra srshr urshr srsra ursra sli sri sqshl uqshl sqshlu sshll sshll2 ushll ushll2 \
         shll shll2 shrn shrn2 rshrn rshrn2 sqshrn sqshrn2 uqshrn uqshrn2 sqrshrn sqrshrn2 uqrshrn uqrshrn2 \
         sqshrun sqshrun2 sqrshrun sqrshrun2",
        "..n",
    ),
    ("ext", "...n"),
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
    ("ands bics", "expected an integer or predicate register"),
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
const TRAILING: &str = "unexpected characters following instruction";
const NO_SHIFT: &str = "shift operator expected";
const NOT_FLOAT: &str = "invalid floating-point constant";
const MISMATCH: &str = "operand mismatch";
// GNU as finds this one after it has read the line, so it quotes no line.
const LOGICAL_LABEL: &str = "invalid immediate";

// The advice under them. `{name}` is the mnemonic, `{a}` and `{b}` what
// `Line::refuse` is given beside it, `{x}` and `{w}` a register the line does
// not name. A line it says to write has to build and do what the refused one
// meant.
const NO_SP: &str = "{name} cannot use sp here: work in another register, and copy with mov \
     (`mov {x}, sp` to read sp, `mov sp, {x}` to set it)";
const NO_ZERO: &str = "beside a number or an extend, {name} reads register 31 as sp, so `{a}` cannot \
     stand there: use a numbered register, after `mov {x}, 0` if you need the 0";
const NO_LABEL: &str = "`{a}` is an address, and {name} needs a plain number here: write the number, \
     or a name set to one with `name = 8`";
const NOT_YET: &str = "`{a}` is no number the assembler knows on this line, and {name} needs one here: write the \
     number, or a name set to one with `name = 8` above this line";

/// The second column of the row whose space-separated names hold `name`.
fn row(table: &[(&'static str, &'static str)], name: &str) -> Option<&'static str> {
    let holds = |names: &str| names.as_bytes().split(|b| *b == b' ').any(|n| n == name.as_bytes());
    table.iter().find(|(names, _)| holds(names)).map(|(_, value)| *value)
}

/// Refuse a line whose operands GNU as refuses. `named` says what an operand
/// that names something is, and `None` for a number known by then. The hosted
/// pipeline calls this before it turns names into numbers, while a label is
/// still known to be one.
///
/// `ret`, `svc` and `nop` have no shape but how many operands they take.
pub(crate) fn check_line(
    line: &str, named: &dyn Fn(&str) -> Option<Named>, ln: usize,
) -> Result<(), EmuError> {
    let (mnemonic, operands) = split_mnemonic(line);
    // Folded as `encode_line` folds it, so no spelling it takes slips past.
    let name = mnemonic.to_uppercase().to_ascii_lowercase();
    let line = Line { ops: split_operands(operands), name, named, ln };
    line.low12()?;
    line.one_case()?;
    match line.name.as_str() {
        "add" | "adds" | "sub" | "subs" | "cmp" | "cmn" | "neg" | "negs" => line.arithmetic(),
        "and" | "ands" | "tst" | "orr" | "eor" | "bic" | "bics" | "orn" | "eon" | "mvn" => line.logical(),
        "mov" => line.mov(),
        "fmov" | "fcmp" | "fcmpe" => line.float(),
        "ret" => line.count().and_then(|()| line.slots("x")),
        "svc" | "nop" => line.count(),
        name => row(SLOTS, name).map_or(Ok(()), |slots| line.slots(slots)),
    }
}

/// Whether an operand is a shift or an extend: `lsl 2`, `sxtw`. After the
/// registers (`last`) `lsl2` is a shift too; anywhere else it is a name.
pub(crate) fn is_modifier(op: &str, last: bool) -> bool {
    let (word, _) = split_keyword(op);
    (last || op[word.len()..].is_empty() || op[word.len()..].starts_with([' ', '\t', '#']))
        && (shift_field(word).is_some() || parse_extend_modifier(word).is_some())
}

struct Line<'a> {
    /// Lowercase, as GNU as quotes it.
    name: String,
    ops: Vec<&'a str>,
    named: &'a dyn Fn(&str) -> Option<Named>,
    ln: usize,
}

impl Line<'_> {
    fn kind(&self, op: &str) -> Kind {
        let op = op.trim();
        if is_sp_name(op) {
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
        } else if op.starts_with(['[', '{', '=']) || is_modifier(op, false) {
            Kind::Other
        } else {
            match (self.named)(op) {
                Some(Named::Address(_)) => Kind::Label,
                _ if register || parse_vec_operand(op).is_some() => Kind::Other,
                Some(Named::Later) => Kind::Later,
                None => Kind::Value,
            }
        }
    }

    /// The server's words, for `operand` when it is not 0, and the advice.
    /// The one place that builds a refusal: a `format!` at each would add
    /// kilobytes to the wasm.
    fn refuse(&self, words: &str, operand: usize, advice: &str, a: &str, b: &str) -> Result<(), EmuError> {
        let advice = advice.replace("{name}", &format!("`{}`", self.name)).replace("{a}", a).replace("{b}", b);
        let spare = |x| spare_register(&self.ops, x);
        let advice = advice.replace("{x}", &spare(true)).replace("{w}", &spare(false));
        if words == LOGICAL_LABEL {
            return asm_err(self.ln, &format!("{words}\n{advice}"));
        }
        let at = if operand > 0 { format!(" at operand {operand}") } else { String::new() };
        Err(gas_refusal(self.ln, &format!("{words}{at}"), &self.name, &self.ops, &advice))
    }

    /// Whether the number GNU as puts in for a label is one a logical
    /// instruction can hold. Arithmetic on an address is refused as such.
    fn is_mask(&self, label: &str, x: bool) -> bool {
        let holds = |n| encode_log_imm_fields(0, 0, n, x, 0).is_some();
        matches!((self.named)(label), Some(Named::Address(n)) if n.is_none_or(holds))
    }

    /// A number or an address as operand `i`, which has to be a register.
    fn no_number(&self, i: usize, x: bool) -> Result<(), EmuError> {
        let number = self.ops[i].trim_start_matches('#');
        let spare = if x { "{x}" } else { "{w}" };
        // mov takes 16 bits, and `=` any number or address.
        let fits_mov = self.kind(number) != Kind::Label
            && parse_immediate(number, self.ln).map_or(true, |n| (-0x1_0000..0x1_0000).contains(&n));
        let (load, sign) = if fits_mov { ("mov", "") } else { ("ldr", "=") };
        let advice = "{name} takes a register, not a number: write `{a}`, then `{b}`";
        let operands = [&self.ops[..i], &[spare], &self.ops[i + 1..]].concat().join(", ");
        let first = format!("{load} {spare}, {sign}{number}");
        self.refuse(NUMBER_FOR_REGISTER, i + 1, advice, &first, &format!("{} {operands}", self.name))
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
        let advice = "`{a}` is a 64-bit register and `{b}` a 32-bit one, and {name} works on registers of \
             one width: write them all as x registers (`sxtw {x}, {w}` first widens a signed value), \
             or all as w registers";
        self.refuse(MISMATCH, 0, advice, x, w)
    }

    /// The same register in the other width: x19 for w19, wzr for xzr, and
    /// sp for wsp.
    fn other_width(&self, op: &str) -> String {
        let (num, x) = parse_register(op, self.ln).unwrap_or_default();
        match num {
            31 if is_sp_name(op) => "sp".to_string(),
            31 => format!("{}zr", if x { 'w' } else { 'x' }),
            _ => format!("{}{num}", if x { 'w' } else { 'x' }),
        }
    }

    /// A shift, an extend or a condition in mixed case, such as `Lsl 2`:
    /// GNU as knows them in small letters and in capitals only.
    fn one_case(&self) -> Result<(), EmuError> {
        for (i, op) in self.ops.iter().enumerate().skip(1) {
            // Nearly every operand is in one case.
            if !op.bytes().any(|b| b.is_ascii_uppercase()) || !op.bytes().any(|b| b.is_ascii_lowercase()) {
                continue;
            }
            // In an address the shift is the last thing before the bracket.
            let (word, amount) = split_keyword(op.rsplit(',').next().unwrap_or_default());
            let lower = word.to_ascii_lowercase();
            if one_case_eq(word, &lower) {
                continue;
            }
            let after = self.ops[i - 1];
            let (words, operand) = if is_modifier(&lower, true) || lower == "msl" {
                match self.name.as_str() {
                    // `add x0, x1, Lsl` names a number called Lsl.
                    _ if amount.is_empty() && i < 3 => continue,
                    _ if op.starts_with('[') => (NO_SHIFT, i + 1),
                    _ if self.kind(after).is_x().is_none() => (NO_SHIFT, i),
                    "add" | "adds" | "sub" | "subs" | "cmp" | "cmn" => (REGISTER_FOR_NUMBER, i),
                    "and" | "orr" | "eor" | "bic" => (REGISTER_FOR_NUMBER, i),
                    "mov" if !self.kind(self.ops[0]).is_zero() && !self.kind(after).is_zero() => (TRAILING, i),
                    _ => (NO_SHIFT, i),
                }
            } else if self.name.starts_with(['c', 'f']) && parse_condition_allowing_nv(&lower, self.ln).is_ok() {
                ("invalid condition", i + 1)
            } else {
                continue;
            };
            let advice = "write `{a}` in small letters or in capitals, not in a mix: `{b}`";
            return self.refuse(words, operand, advice, word, &lower);
        }
        Ok(())
    }

    /// The instructions with one operand at most.
    fn count(&self) -> Result<(), EmuError> {
        let takes = usize::from(self.name != "nop");
        if self.name == "ret" && self.ops.first().is_some_and(|op| self.kind(op).is_x().is_none()) {
            return Ok(()); // the encoder's to refuse
        }
        if self.ops.len() > takes {
            let advice = "{name} takes {a}: end the line there";
            return self.refuse(TRAILING, takes, advice, if takes == 0 { "no operand" } else { "one operand" }, "");
        }
        if self.name == "svc" && self.ops.is_empty() {
            return self.refuse("missing immediate expression", 1, "write `svc 0`", "", "");
        }
        Ok(())
    }

    /// `:lo12:label`, the low half of an address, goes in an add and in a
    /// load or store with a plain offset, and nowhere else.
    fn low12(&self) -> Result<(), EmuError> {
        let Some(at) = self.ops.iter().position(|op| op.contains(":lo12:")) else {
            return Ok(());
        };
        let mut operand = at + 1;
        let words = match self.name.as_str() {
            _ if at > 0 && self.ops[at - 1].starts_with('[') => {
                operand = at;
                "invalid expression in the address"
            }
            "ldp" | "stp" | "ldpsw" | "ldnp" | "stnp" => "relocation not allowed",
            name if name.starts_with("ldur") || name.starts_with("stur") => "relocation not allowed",
            _ if self.ops[at].ends_with('!') => "relocation not allowed",
            "movz" | "movk" | "movn" => "this relocation modifier is not allowed on this instruction",
            "adds" | "sub" | "subs" | "cmp" | "cmn" | "mov" => "bad expression",
            "and" | "ands" | "orr" | "eor" | "tst" => "bad expression",
            _ => return Ok(()),
        };
        let advice = "{name} cannot take :lo12: here: put the whole address in a register first, \
             with `adrp {x}, {a}` and then `add {x}, {x}, :lo12:{a}`, and use {x}";
        let label = self.ops[at].split_once(":lo12:").map_or("", |(_, label)| label);
        self.refuse(words, operand, advice, label.split(']').next().unwrap_or_default().trim(), "")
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
                ('n' | 's', Kind::Later) => return self.refuse(NOT_CONSTANT, i + 1, NOT_YET, op, ""),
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
                    let advice = "`{a}` is a floating-point register, and {name} takes {b}";
                    let takes = match slot {
                        'x' => "an x register there, such as {x}",
                        'w' => "a w register there, such as {w}",
                        _ => "an x or w register there, such as {x}",
                    };
                    return self.refuse(first.unwrap_or(INTEGER_REGISTER), i + 1, advice, op, takes);
                }
                // Below 0 is out of a shift's range, which its encoder says.
                ('s', Kind::Value) if !op.trim_start_matches('#').starts_with('-') => continue,
                ('.' | 'v', _) | ('r', Kind::Fp) => continue,
                // A bit field can be 64 bits wide.
                ('n', Kind::Value)
                    if parse_immediate(op, self.ln)
                        .map_or(true, |n| (0..64).contains(&n) || n == 64 && slots == "zznn") =>
                {
                    continue
                }
                ('n', _) => return Ok(()), // the encoder's to refuse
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
        // GNU as names the widths last. A mistake in the operand after the
        // slots (a condition, or adr's label, which can be called `lsl`) comes
        // first, for the encoder to name.
        let after = self.ops.get(slots.len()).filter(|_| wrong_width.is_some() && !slots.ends_with('m'));
        if after.is_some_and(|op| match slots.len() {
            1 => {
                let is_name = op.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.');
                self.name.starts_with("adr") && self.kind(op) == Kind::Other && !is_name
            }
            _ => parse_condition_allowing_nv(op, self.ln).is_err(),
        }) {
            return Ok(());
        }
        match wrong_width {
            Some((op, Some(first))) => self.mixed(first, op),
            Some((op, None)) => {
                let advice = if self.kind(op).is_x() == Some(true) {
                    "`{a}` is a 64-bit register, and {name} takes a w one there: write `{b}`"
                } else {
                    "`{a}` is a 32-bit register, and {name} takes an x one there: write `{b}`"
                };
                let mut right = self.name.clone();
                for (i, op) in self.ops.iter().enumerate() {
                    right.push_str(if i == 0 { " " } else { ", " });
                    match (slots.as_bytes().get(i), self.kind(op).is_x()) {
                        (Some(b'x'), Some(false)) | (Some(b'w'), Some(true)) => right.push_str(&self.other_width(op)),
                        _ => right.push_str(op),
                    }
                }
                self.refuse(MISMATCH, 0, advice, op, &right)
            }
            None => Ok(()),
        }
    }

    /// `ldr` from something that is no address: a label for a register of a
    /// width with no such form, or a register, which GNU as takes for a label
    /// and leaves to ld.
    fn no_brackets(&self, op: &str) -> Result<bool, EmuError> {
        let to = self.ops[0];
        // ldrsw has no w form, which GNU as names first.
        let takes_label = self.name == "ldr" || self.kind(to).is_x() == Some(true);
        if let Some(x) = self.kind(op).is_x().filter(|_| takes_label) {
            let address = if x { op.to_string() } else { self.other_width(op) };
            let message = format!(
                "undefined reference to `{op}'\n`{op}` without brackets is read as a label: to load from \
                 the address in it, write `{} {to}, [{address}]`",
                self.name
            );
            return asm_err(self.ln, &message);
        }
        if self.kind(to) == Kind::Fp && to.starts_with(['b', 'h', 'B', 'H']) {
            let advice = "ldr takes a label only with an x, w, s, d or q register: write `ldr {x}, ={b}`, \
                 then `ldr {a}, [{x}]`";
            self.refuse(MISMATCH, 0, advice, to, op.trim_start_matches(['=', ' ']))?;
        }
        Ok(false)
    }

    /// `[base, index]` in operand `i`: the base is an x register or sp, and
    /// the index is never sp. `false` when the address has another mistake,
    /// which GNU as names before the widths and the encoder names here.
    fn address(&self, i: usize) -> Result<bool, EmuError> {
        let op = self.ops[i].trim();
        let Some(inside) = op.strip_prefix('[') else {
            return if matches!(self.name.as_str(), "ldr" | "ldrsw") && i == 1 { self.no_brackets(op) } else { Ok(false) };
        };
        let mut parts = inside.split([',', ']']).map(str::trim);
        let base = parts.next().unwrap_or_default();
        match self.kind(base) {
            Kind::Zero { .. } => {
                let advice = "`{a}` always holds 0, so no address starts from it: put the address in \
                     an x register first, as in `ldr {x}, =label`";
                self.refuse("invalid base register", i + 1, advice, base, "")?;
            }
            Kind::Gpr { x: false } | Kind::Sp { x: false } => {
                let advice = "an address is 64 bits, so its base is an x register or sp: write \
                     `{b}`, not `{a}`";
                let right = self.ops[i].replacen(base, &self.other_width(base), 1);
                self.refuse("expected a 64-bit base register", i + 1, advice, self.ops[i], &right)?;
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
        Ok(!by_register || i == 1 && parse_addressing_mode(&self.ops[i..].join(","), self.ln).is_ok())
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
                 of them, after `mov {x}, 0` or `mov {x}, sp`";
            return self.refuse(words, 2, advice, zero, "");
        }
        let modifier = self.ops.get(last).copied().unwrap_or_default();
        let extend = parse_extend_modifier(modifier).is_some();
        let (keyword, amount) = split_keyword(modifier);
        let keyword = keyword.to_ascii_lowercase();
        let zero = if rn.is_zero() { source } else { to };
        if rm.is_sp() {
            return if sp_form {
                self.refuse(REGISTER_FOR_NUMBER, last, NO_SP, "", "")
            } else {
                self.no_sp(last)
            };
        }
        if rm.is_number() {
            return if negate {
                self.no_number(last - 1, rd_x)
            } else if !sp_form {
                self.refuse(NUMBER_FOR_REGISTER, last, NO_ZERO, zero, "")
            } else if rd_x != rn_x && (modifier.is_empty() || keyword == "lsl") {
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
                "{name} takes lsl, lsr or asr after its register, not an extend: widen the register \
                 on a line of its own first, as in `sxtw {x}, w1`, and use {x}"
            } else {
                NO_ZERO
            };
            return self.refuse(NO_EXTEND, last, advice, zero, "");
        }
        if !modifier.is_empty() && !is_modifier(modifier, true) {
            return Ok(()); // the encoder's to refuse, as GNU as names the widths last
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
        // An extend carries a left shift of 0 to 4 and no other.
        let operands = self.ops[..last - 1].join(", ");
        if amount.is_empty() || keyword == "lsl" && matches!(parse_immediate(amount, self.ln), Ok(0..=4)) {
            let advice = "the last register is 32 bits and the others are 64, so say how to widen it: write \
                 `{a}`, or uxtw in place of sxtw if the value is unsigned";
            let widened = format!("{} {operands}, {register}, sxtw {amount}", self.name);
            return self.refuse(words, last, advice, widened.trim_end(), "");
        }
        let advice = "the last register is 32 bits and the others are 64, so widen it and shift it first: \
             write `sxtw {a}`, or uxtw in place of sxtw if the value is unsigned, then `{b}`";
        let shifted = format!("{keyword} {{x}}, {{x}}, {amount}`, then `{} {operands}, {{x}}", self.name);
        self.refuse(words, last, advice, &format!("{{x}}, {register}"), &shifted)
    }

    /// and, orr, eor, bic and their aliases: with a number last the destination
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
        let takes_number = !matches!(self.name.as_str(), "orn" | "eon" | "mvn" | "bics");
        let sets_flags = matches!(self.name.as_str(), "ands" | "tst");
        if rd.is_sp() && (sets_flags || !takes_number) {
            return self.no_sp(1);
        }
        if rn.is_sp() {
            return self.no_sp(last - 1);
        }
        let number_form = takes_number && (sets_flags || !rd.is_zero());
        if rm.is_number() && !number_form {
            return if takes_number {
                self.refuse(NUMBER_FOR_REGISTER, last, NO_ZERO, to, "")
            } else {
                self.no_number(last - 1, rd_x)
            };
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
            || modifier.is_some_and(|m| rm.is_number() || !is_modifier(m, true) || parse_extend_modifier(m).is_some())
        {
            return Ok(());
        }
        if rd_x != rn_x {
            return self.mixed(to, source);
        }
        if rm.is_x().is_some_and(|x| x != rd_x) {
            return self.mixed(to, register);
        }
        if rm == Kind::Label && !self.is_mask(register, rd_x) {
            return self.refuse(LOGICAL_LABEL, 0, NO_LABEL, register, "");
        }
        Ok(())
    }

    fn mov(&self) -> Result<(), EmuError> {
        let [to, from] = self.ops[..] else {
            return self.mov_shifted();
        };
        let (rd, rm) = (self.kind(to), self.kind(from));
        let lane = parse_vec_operand(from);
        let to_lane = parse_vec_operand(to).is_some_and(|to| to.lane.is_some());
        let words = if rd.is_sp() && (rm.is_zero() || lane.is_some()) {
            INTEGER_OR_SP
        } else if rm.is_sp() && (rd.is_zero() || to_lane) {
            INTEGER_OR_VECTOR
        } else if rd.is_x().is_some() && lane.is_some_and(|lane| lane.lane.is_some() && lane.esize < 4) {
            // umov reads a b or h lane; its alias mov stops at s and d.
            let advice = "mov reads only an s or a d lane: write `umov {a}, {b}`";
            let to = if rd.is_x() == Some(true) { self.other_width(to) } else { to.to_string() };
            return self.refuse(MISMATCH, 0, advice, &to, from);
        } else {
            return Ok(());
        };
        let advice = "mov has no form for `{a}` with `{b}`: go through another register, such as {x}";
        self.refuse(words, 2, advice, to, from)
    }

    /// `mov w0, w1, lsl 2`: two registers of one width, neither of them sp.
    fn mov_shifted(&self) -> Result<(), EmuError> {
        let [to, from, shift, ..] = self.ops[..] else {
            return Ok(());
        };
        let (rd, rm) = (self.kind(to), self.kind(from));
        if rd.is_x().is_none() {
            return Ok(()); // the encoder's to refuse
        }
        let registers = [rd, rm].iter().all(|kind| kind.is_x().is_some() && !kind.is_sp());
        let (keyword, amount) = split_keyword(shift);
        let is_shift = is_modifier(shift, true) && shift_field(keyword).is_some() && !amount.is_empty();
        if self.ops.len() > 3 || !registers || !is_shift {
            let extended = (rd.is_zero() || rm.is_zero()) && registers && parse_extend_modifier(shift).is_some();
            let advice = "only a shift can follow, and only after a register that is not sp, as in \
                 `mov w0, w1, lsl 2`";
            return self.refuse(if extended { NO_EXTEND } else { TRAILING }, 2, advice, "", "");
        }
        if rd.is_x() != rm.is_x() { self.mixed(to, from) } else { Ok(()) }
    }

    /// fmov and fcmp, whose number is a literal: neither a name nor a sum.
    fn float(&self) -> Result<(), EmuError> {
        let [to, from] = self.ops[..] else {
            return Ok(());
        };
        let (rd, rm) = (self.kind(to), self.kind(from));
        let compare = self.name != "fmov";
        let vector = parse_vec_operand(to).filter(|_| !compare);
        if rd.is_sp() && !compare {
            return self.refuse(UNEXPECTED_REGISTER, 1, NO_SP, "", "");
        }
        if rm.is_sp() && vector.is_some_and(|to| to.lane.is_some() && to.esize == 8) {
            return self.no_sp(2);
        }
        if rm.is_sp() && rd == Kind::Fp && !compare {
            return self.refuse(NOT_FLOAT, 2, NO_SP, "", "");
        }
        if !rm.is_number() || !(rd == Kind::Fp || vector.is_some_and(|to| to.lane.is_none())) {
            return Ok(());
        }
        // GNU as skips a plus, and the spaces round a sign.
        let number = from.trim_start_matches(['#', '+', ' ']);
        let negative = number.starts_with('-');
        let number = number.trim_start_matches(['-', ' ']);
        let digits = number.starts_with(|c: char| c.is_ascii_digit() || c == '.');
        // What it has read when a sum goes on.
        let first = number.split(['+', '-', '*', '/', '%', '<', '>', '=', '!', '&', '|', '^', '(']).next().unwrap_or_default();
        // A lone `.` is an address, and beside fcmp that one is 0.0.
        let one_number = digits && (number.parse::<f64>().is_ok() || first == number && rm != Kind::Label);
        if (one_number || compare && number == ".") && !(compare && negative) {
            return Ok(()); // for the encoder to read
        }
        // Of `1b`, which is named `.L1_fb1` by now, it has read the 1.
        let digit = first.strip_prefix(".L").and_then(|name| name.split_once("_fb"));
        let first = digit.map_or(first, |(digit, _)| digit);
        let words = match first.trim_end().parse::<f64>().ok().filter(|_| digits) {
            Some(n) if compare && n == 0.0 && !negative => TRAILING,
            Some(n) if !compare && fmov_imm8(n).is_some() => TRAILING,
            None if compare && !negative && !number.starts_with('\'') => TRAILING,
            _ if compare => "immediate zero expected",
            _ => NOT_FLOAT,
        };
        let advice = if compare {
            "{name} compares with a register or with zero, written `0.0`: put any other number in a \
             register first"
        } else if rm == Kind::Label {
            "`{a}` is an address: to load the number stored there, write `ldr {x}, ={a}`, then load \
             from `[{x}]` with ldr"
        } else {
            "{name} takes a number written out, as in `8.0`, not a name or a sum"
        };
        self.refuse(words, 2, advice, from, "")
    }
}
