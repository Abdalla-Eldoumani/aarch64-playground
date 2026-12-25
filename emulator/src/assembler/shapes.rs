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

/// Without data in any of them, so that each comes back in a register: `kind`
/// is asked all over this file.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    /// x0 to x30.
    X,
    /// w0 to w30.
    W,
    Xzr,
    Wzr,
    Sp,
    Wsp,
    /// A b, h, s, d or q register.
    Fp,
    /// A label, or a label plus or minus a number: an address.
    Label,
    /// A number, a character, or a name that stands for a number.
    Value,
    /// A number GNU as does not know yet on this line.
    Later,
    /// A name nothing defines.
    Unknown,
    /// x31, w40, d32: a register's letter with a number past the last one.
    NoSuch,
    /// A bracketed address, a vector operand, a register list, a shift.
    Other,
}

impl Kind {
    /// Whether a general register is 64 bits wide, `None` for anything else.
    fn is_x(self) -> Option<bool> {
        match self {
            Kind::X | Kind::Xzr | Kind::Sp => Some(true),
            Kind::W | Kind::Wzr | Kind::Wsp => Some(false),
            _ => None,
        }
    }

    fn is_sp(self) -> bool {
        matches!(self, Kind::Sp | Kind::Wsp)
    }

    fn is_zero(self) -> bool {
        matches!(self, Kind::Xzr | Kind::Wzr)
    }

    fn is_number(self) -> bool {
        matches!(self, Kind::Value | Kind::Later | Kind::Label | Kind::Unknown)
    }
}

/// What an operand is that names something GNU as cannot make a number of
/// while it reads the line.
pub(crate) enum Named {
    /// An address, and the number GNU as puts in for it where a number goes:
    /// how far it is from the start of its section, or 0 where it is left to
    /// ld. `None` for arithmetic no address can have done to it.
    Address(Option<u64>),
    /// A number that needs a name from further down.
    Later,
    /// The first name in it that nothing defines.
    Unknown(String),
}

/// The operand slots of each instruction whose operands follow one pattern;
/// add, sub and the logical operations have rules of their own below.
/// `z`: a register, all of them one width. `a`: a register of either width.
/// `x`, `w`: a register of that width. `s`: a register like `z`, or a
/// number. `n`: a number. `r`: a general or a SIMD&FP register. `f`: a SIMD&FP
/// register, all of them one width. `v`: a general register or a vector.
/// `g`: the same, whatever the width. `m`: an address, which a number can
/// follow. `l`: a label. `c`: a condition. `i`: a number of the encoder's.
/// `.`: left to the encoder. `o`: a number that may be left out. `*`: the
/// encoder takes the rest.
/// The commonest instructions stand first, since each line of a program is
/// looked for from the top.
const SLOTS: &[(&str, &str)] = &[
    ("b bl", "l"),
    ("ldr str ldur stur", "rm"),
    ("ldp stp ldnp stnp", "rrm"),
    ("adc adcs sbc sbcs mul mneg udiv sdiv lslv lsrv asrv rorv", "zzz"),
    ("csel csinc csinv csneg", "zzzc"),
    ("madd msub", "zzzz"),
    ("smull umull smnegl umnegl", "xww"),
    ("smaddl smsubl umaddl umsubl", "xwwx"),
    ("smulh umulh", "xxx"),
    ("clz cls rbit rev rev16 rev32 ngc ngcs", "zz"),
    ("cinc cinv cneg", "zzc"),
    ("cset csetm", "zc"),
    ("cbz cbnz", "zl"),
    ("umov smov", "z."),
    ("movz movk movn", "zi*"),
    ("tbz tbnz", "znl"),
    ("lsl lsr asr ror", "zzs"),
    ("extr", "zzzn"),
    ("ubfx sbfx bfi bfxil ubfiz sbfiz", "zznn"),
    ("bfc", "znn"),
    ("ccmp ccmn", "zsnc"),
    ("sxtb sxth uxtb uxth uxtw", "aw"),
    ("sxtw", "xw"),
    ("br blr", "x"),
    ("adr", "xl"),
    ("adrp", "x."),
    ("ldrb strb ldrh strh ldurb sturb ldurh sturh", "wm"),
    ("ldrsb ldrsh ldursb ldursh", "am"),
    ("ldrsw ldursw", "xm"),
    ("ldpsw", "xxm"),
    ("ld1 ld2 ld3 ld4 st1 st2 st3 st4 ld1r ld2r ld3r ld4r", ".m"),
    ("fadd fsub fmul fdiv fnmul fmax fmin fmaxnm fminnm", "fff"),
    ("fmadd fmsub fnmadd fnmsub", "ffff"),
    ("fneg fabs fsqrt frinta frinti frintm frintn frintp frintx frintz", "ff"),
    ("fcvt", "gg"),
    ("fcsel", "fffc"),
    ("fccmp fccmpe", "ffnc"),
    ("scvtf ucvtf", "gro"),
    ("fcvtzs fcvtzu", "rgo"),
    ("fcvtns fcvtnu fcvtas fcvtau fcvtms fcvtmu fcvtps fcvtpu", "rg"),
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

/// GNU as words an operand that is no register of any kind by the registers
/// the instruction has a form for there, its SVE forms included. The number
/// after a name is the operand's.
const NO_REGISTER: &[(&str, &str)] = &[
    (
        "add1 mov1 fmax1 fmin1 fmaxnm1 fminnm1 scvtf1 ucvtf1 fcvtzs1 fcvtzu1",
        "expected a register or register list",
    ),
    (
        "sub1 cmp1 cmn1 neg1 and1 orr1 eor1 bic1 rev1 ldr1 str1 ldur1 stur1 ldp1 stp1 ldnp1 stnp1 fadd1 fsub1 \
         fmul1 fdiv1 fmov1 fneg1 frinta1 frinti1 frintm1 frintn1 frintp1 frintx1 frintz1 fabs1 fsqrt1 fcvt1 \
         fcvtns1 fcvtnu1 fcvtas1 fcvtau1 fcvtms1 fcvtmu1 fcvtps1 \
         fcvtpu1 add2 adds2 sub2 subs2 scvtf2 ucvtf2 fmov2 fmul3",
        "expected a register",
    ),
    ("neg2 negs2 mvn2 bics3 orn3 eon3", NUMBER_FOR_REGISTER),
    ("dup2 ins2", INTEGER_OR_VECTOR),
];

/// How the everyday instructions go, with `_` for the name.
const FORMS: &[(&str, &str)] = &[
    ("add adds sub subs and ands orr eor bic lsl lsr asr ror", "`_ w0, w1, w2` or `_ w0, w1, 4`"),
    ("mul sdiv udiv smulh umulh orn eon", "`_ x0, x1, x2`"),
    ("madd msub", "`_ w0, w1, w2, w3`"),
    ("mov cmp cmn tst", "`_ w0, w1` or `_ w0, 4`"),
    ("neg mvn", "`_ w0, w1`"),
    ("sxtw", "`_ x0, w1`"),
    ("ldr str ldrsw ldrsb ldrsh", "`_ x0, [x1]` or `_ x0, [x1, 8]`"),
    ("ldrb strb ldrh strh", "`_ w0, [x1]` or `_ w0, [x1, 8]`"),
    ("ldp", "`_ x0, x1, [sp, 16]` or, to move sp after it, `_ x0, x1, [sp], 16`"),
    ("stp", "`_ x0, x1, [sp, 16]` or, to move sp before it, `_ x0, x1, [sp, -16]!`"),
    ("cbz cbnz", "`_ w0, label`"),
    ("tbz tbnz", "`_ w0, 3, label`"),
    ("b bl b.eq b.ne b.lt b.le b.gt b.ge", "`_ label`"),
    ("adr adrp", "`_ x0, label`"),
    ("csel", "`_ w0, w1, w2, lt`"),
    ("fcsel", "`_ d0, d1, d2, lt`"),
    ("ubfx sbfx bfi", "`_ w0, w1, 4, 2`"),
    ("cset", "`_ w0, lt`"),
    ("fadd fsub fmul fdiv", "`_ d0, d1, d2`"),
    ("fmov fcmp fneg fabs fsqrt", "`_ d0, d1`"),
    ("scvtf ucvtf", "`_ d0, w1`"),
    ("fcvtzs", "`_ w0, d1`"),
    ("fcvt", "`_ d0, s1`"),
];

/// The floating-point instruction that does what one for whole numbers does.
const FLOAT_TWINS: &[(&str, &str)] = &[
    ("mov", "fmov"),
    ("mul", "fmul"),
    ("sdiv udiv", "fdiv"),
    ("cmp", "fcmp"),
    ("csel", "fcsel"),
    ("madd", "fmadd"),
    ("msub", "fmsub"),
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
const NO_COMMA: &str = "comma expected between operands";
const MISMATCH: &str = "operand mismatch";
// GNU as finds these after it has read the line, so it quotes no line.
const LOGICAL_LABEL: &str = "invalid immediate";
const OUT_OF_RANGE: &str = "immediate out of range";
const UNDEFINED: &str = "undefined symbol ";

// The advice under them. `{name}` is the mnemonic, and `{a}`, `{b}` and `{c}`
// are the texts `Line::refuse` is given beside it. It says what is wrong and
// what the instruction takes. Only a word for the word at fault is given as
// what to write, at the end, and `mistake` takes that off when it is not
// certain. A register to work in is never named: this file sees one line, and
// another may need that register.
const NO_SP: &str = "{name} cannot use sp here: `mov` copies sp to or from a free register";
const NO_ZERO: &str = "beside a number or an extend, {name} reads register 31 as sp, so `{a}` cannot \
     stand there: a free register that holds 0 can";
const NO_BRACKETS: &str = "an address goes in square brackets{a}";
const NO_LABEL: &str = "`{a}` is an address, and {name} needs a plain number here: write the number, \
     or a name set to one with `name = 8`";
pub(super) const NO_NAME: &str = "There is no `{a}` in this program. Give a number that name with a line such as \
     `{a} = 8`, or write the number itself";
const NOT_YET: &str = "`{a}` is no number the assembler knows on this line, and {name} needs one here: write the \
     number, or a name set to one with `name = 8` above this line";

fn count(operands: usize) -> String {
    format!("{operands} operand{}", if operands == 1 { "" } else { "s" })
}

/// GNU as's words for a name it finds no number for, which quote no line.
fn undefined(name: &str) -> String {
    format!("{UNDEFINED}{name} used as an immediate value")
}

/// The second column of the row whose space-separated names hold `name`.
fn row(table: &[(&'static str, &'static str)], name: &str) -> Option<&'static str> {
    table.iter().find(|(names, _)| listed(names, name)).map(|(_, value)| *value)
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
    Line { ops: split_operands(operands), name, named, ln }.check()
}

/// Whether an instruction goes to the line its last operand names.
pub(crate) fn is_branch(name: &str) -> bool {
    listed("b bl cbz cbnz tbz tbnz", name) || name.starts_with('b') && bcond_condition(&name.to_uppercase()).is_some()
}

/// Where an operand is over and something else goes on: a word after a word,
/// or anything at all after a register.
fn runs_on(op: &str) -> Option<usize> {
    let bytes = op.as_bytes();
    // Nearly every operand is one word, or an address.
    let goes_on = |b: &u8| matches!(b, b' ' | b'\t' | b'#' | b'(' | b':' | b'/');
    let is_address = op.starts_with('[') && op.trim_end_matches('!').ends_with(']');
    if is_address || !bytes.iter().skip(1).any(goes_on) || op.trim_start_matches('#').starts_with(':') {
        return None;
    }
    let (keyword, _) = split_keyword(op);
    let mut at = if is_modifier(op, false) { keyword.len() } else { 0 };
    // What was read last: a whole value or not, and whether it was a register.
    let (mut whole, mut register, mut slash) = (false, false, None);
    while at < bytes.len() {
        let (from, c, rest) = (at, bytes[at], &op[at..]);
        let word = rest.find(|c| !is_word(c)).unwrap_or(rest.len());
        let closes = match c {
            b'[' => Some(']'),
            b'(' => Some(')'),
            b'{' => Some('}'),
            b'"' => Some('"'),
            _ => None,
        };
        at += match closes {
            Some(end) => rest.rfind(end).map_or(rest.len(), |end| end + 1),
            None if c == b'\'' => {
                crate::frontend::lexer::parse_char_literal(rest, 0).map_or(rest.len(), |(_, len)| len)
            }
            None => word.max(rest.chars().next().map_or(1, char::len_utf8)),
        };
        let touches = from > 0 && !bytes[from - 1].is_ascii_whitespace();
        // A lane is part of its register, and a `!` of its address.
        let lane = c == b'[' && whole && !register && touches;
        if c.is_ascii_whitespace() || lane || c == b'!' && op[..from].ends_with(']') {
            continue;
        }
        let value = word > 0 || closes.is_some() || c == b'\'';
        if whole && (value || register || matches!(c, b'#' | b':' | b')' | b']')) {
            return slash.or(Some(from));
        }
        slash = if value { slash } else { (c == b'/').then_some(from) };
        whole = value;
        register = word > 0 && parse_register(&rest[..word], 0).is_ok();
    }
    None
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
    fn check(&self) -> Result<(), EmuError> {
        if let Some(i) = self.ops.iter().position(|op| op.is_empty()) {
            let advice = match i {
                0 => "a comma comes right after the instruction's name",
                _ if i + 1 == self.ops.len() => "nothing comes after the last comma",
                _ => "nothing stands between two of the commas",
            };
            return self.refuse("", 0, advice, &[]);
        }
        self.ops.iter().try_for_each(|op| self.dotted(op))?;
        self.low12()?;
        self.one_case()?;
        match self.name.as_str() {
            "add" | "adds" | "sub" | "subs" => self.takes(2, 3).and_then(|()| self.arithmetic()),
            "and" | "ands" | "orr" | "eor" | "bic" | "bics" | "orn" | "eon" => {
                self.takes(2, 3).and_then(|()| self.logical())
            }
            "cmp" | "cmn" | "neg" | "negs" => self.takes(1, 2).and_then(|()| self.arithmetic()),
            "tst" | "mvn" => self.takes(1, 2).and_then(|()| self.logical()),
            "mov" => self.takes(1, 2).and_then(|()| self.mov()),
            "fmov" | "fcmp" | "fcmpe" => self.takes(1, 2).and_then(|()| self.float()),
            "ret" if !self.ops.is_empty() => self.count().and_then(|()| self.slots("x")),
            "svc" | "nop" => self.count(),
            name => match row(SLOTS, name) {
                Some(slots) => self.slots(slots),
                None if is_branch(name) => self.slots("l"),
                None => Ok(()),
            },
        }
    }

    /// Whether the mnemonic is one of these.
    fn is(&self, names: &str) -> bool {
        listed(names, &self.name)
    }

    /// Whether an operand is a general register, and if so a 64-bit one.
    fn width(&self, op: &str) -> Option<bool> {
        self.kind(op).is_x()
    }

    fn kind(&self, op: &str) -> Kind {
        let op = op.trim();
        if let Some((_, x)) = plain_register(op) {
            return if x { Kind::X } else { Kind::W };
        }
        if is_sp_name(op) {
            return if op.len() == 2 { Kind::Sp } else { Kind::Wsp };
        }
        // Asked first: the parsers write out a message for what is no register,
        // and every number and label of a long program would pay for one.
        let register = looks_like_register(op);
        if register {
            match parse_register(op, self.ln) {
                Ok((31, x)) => return if x { Kind::Xzr } else { Kind::Wzr },
                Ok((_, x)) => return if x { Kind::X } else { Kind::W },
                Err(_) if parse_fp_register(op, self.ln).is_ok() => return Kind::Fp,
                Err(_) if op.starts_with(any_of("vV")) => return Kind::Other,
                Err(_) => {}
            }
        }
        if op.trim_start_matches(['#', '-']).bytes().all(|b| b.is_ascii_digit()) {
            Kind::Value
        } else if op.starts_with(any_of("[{=\"")) || is_modifier(op, false) {
            Kind::Other
        } else {
            match (self.named)(op) {
                Some(Named::Address(_)) => Kind::Label,
                _ if register => Kind::NoSuch,
                _ if parse_vec_operand(op).is_some() => Kind::Other,
                Some(Named::Later) => Kind::Later,
                Some(Named::Unknown(_)) => Kind::Unknown,
                None => Kind::Value,
            }
        }
    }

    /// The server's words, for `operand` when it is not 0, and the advice with
    /// `texts` in it. The one place that builds a refusal: a `format!` at each
    /// would add kilobytes to the wasm.
    fn refuse(&self, words: &str, operand: usize, advice: &str, texts: &[&str]) -> Result<(), EmuError> {
        let mut advice = advice.replace("{name}", &format!("`{}`", self.name));
        for (mark, text) in ["{a}", "{b}", "{c}"].iter().zip(texts) {
            advice = advice.replace(mark, text);
        }
        if words.is_empty() || !self.is_plain(if operand > 0 { operand } else { self.ops.len() }) {
            return asm_err(self.ln, &advice);
        }
        if matches!(words, LOGICAL_LABEL | OUT_OF_RANGE) || words.starts_with(UNDEFINED) {
            return asm_err(self.ln, &format!("{words}\n{advice}"));
        }
        let at = if operand > 0 { format!(" at operand {operand}") } else { String::new() };
        Err(gas_refusal(self.ln, &format!("{words}{at}"), &self.name, &self.ops, &advice))
    }

    /// Whether each operand up to the one GNU as names is one value, a shift, or
    /// an address in its place. Of any other line it may have read more or less
    /// than is judged here, so its words are left out.
    fn is_plain(&self, named: usize) -> bool {
        let memory = row(SLOTS, &self.name).and_then(|slots| slots.find('m'));
        self.ops.iter().take(named).enumerate().all(|(i, op)| {
            let address = op.strip_prefix('[').and_then(|op| op.trim_end_matches('!').strip_suffix(']'));
            let inside = address.filter(|_| Some(i) == memory).unwrap_or("[");
            let ends = *op == "." || !op.ends_with(any_of(".!#")) && !op.contains("! ") && runs_on(op).is_none();
            // To GNU as z0 and p1 are registers, and w00 is none.
            let number = |letters| op.strip_prefix(any_of(letters)).and_then(|rest| rest.split('.').next()).unwrap_or("p");
            let is_number = |text: &str| !text.is_empty() && text.bytes().all(|b| b.is_ascii_digit());
            let other = is_number(number("zZpP")) || number("xXwW").strip_prefix('0').is_some_and(is_number);
            let value = ends && !other && !op.contains(any_of("[]{}\":,")) && (self.name == "ldr" || !op.starts_with('='));
            value && (i > 1 || !is_modifier(op, false)) || inside.chars().all(|c| is_word(c) || ", #+-*'".contains(c))
        })
    }

    /// Whether the number GNU as puts in for a label is one a logical
    /// instruction can hold. Arithmetic on an address is refused as such.
    fn is_mask(&self, label: &str, x: bool) -> bool {
        let holds = |n| encode_log_imm_fields(0, 0, n, x, 0).is_some();
        matches!((self.named)(label), Some(Named::Address(n)) if n.is_none_or(holds))
    }

    /// The words GNU as has for operand `i` when it is no register.
    fn register_words(&self, i: usize) -> &'static str {
        let first = self.kind(self.ops.first().copied().unwrap_or_default());
        if i == 1 && self.is("add sub") && first.is_sp() {
            return INTEGER_OR_SP;
        }
        let row_of = if i == 0 { row(FIRST_REGISTER, &self.name) } else { None };
        let float = self.name.starts_with('f') || i > 0 && first == Kind::Fp && self.is("ldp stp ldnp stnp");
        row(NO_REGISTER, &format!("{}{}", self.name, i + 1)).or(row_of).unwrap_or(if float {
            "expected a scalar SIMD or floating-point register"
        } else {
            INTEGER_REGISTER
        })
    }

    /// The first `all` operands have to be there, and the first `registers`
    /// of them to be registers. GNU as reads a line up to its first mistake.
    fn takes(&self, registers: usize, all: usize) -> Result<(), EmuError> {
        if self.ops.first().is_some_and(|op| parse_vec_operand(op).is_some()) {
            return Ok(()); // a vector form, with operands of its own
        }
        for i in 0..all {
            let Some(op) = self.ops.get(i) else { return self.wrong_count(all) };
            self.over(i)?;
            if i < registers && self.is_stray(op, self.kind(op)) {
                return self.no_register(i, all);
            }
        }
        Ok(())
    }

    /// Whether an operand is no register of any kind.
    fn is_stray(&self, op: &str, kind: Kind) -> bool {
        kind.is_number() || kind == Kind::NoSuch || kind == Kind::Other && op.starts_with(any_of("[=#"))
    }

    /// Operand `i` has something after its end: a second operand with no comma
    /// between them, a note, or a mark that does not belong there.
    fn over(&self, i: usize) -> Result<(), EmuError> {
        self.ends(self.ops[i])
    }

    fn ends(&self, op: &str) -> Result<(), EmuError> {
        // `fcmp d0 < d1`. For any other instruction d0 can be a name.
        let first = op.find(' ').filter(|at| self.name.starts_with('f') && self.kind(&op[..*at]) == Kind::Fp);
        let at = first.or(runs_on(op)).unwrap_or(op.len());
        let (kept, rest) = (op[..at].trim_end(), op[at..].trim());
        let dotted = kept.strip_suffix('.').filter(|kept| kept.ends_with(is_word) && !self.name.starts_with('f'));
        // `loop.` can be the name of a line too.
        if let Some(kept) = dotted.filter(|_| !matches!((self.named)(kept), Some(Named::Address(Some(_))))) {
            return self.refuse("", 0, "the `.` after `{a}` does not belong there", &[kept]);
        }
        if rest.is_empty() {
            return Ok(());
        }
        self.stray(kept, rest)?;
        if rest.starts_with('(') && is_branch(&self.name) {
            let advice = "{name} takes a plain label, with no `+` or `-` offset; branch to the label directly";
            return self.refuse("", 0, advice, &[]);
        }
        let advice = "`{a}` comes right after `{b}`: a comma goes between two operands, no blank inside a name, and `//` \
             before a note";
        let last = kept.rsplit(' ').next().unwrap_or(kept);
        self.refuse("", 0, advice, &[rest.trim_start_matches(any_of("/# ")), last])
    }

    /// A full stop after a register, a shift or a character, whatever the
    /// instruction: `ldr x0. =fmt`, `add v0.4s. v1.4s, v2.4s`.
    fn dotted(&self, op: &str) -> Result<(), EmuError> {
        // `ldr x0, [x1.8]`, unless a line has such a name.
        if let Some((kept, _)) = op.split_once('.').filter(|_| !matches!((self.named)(op), Some(Named::Address(Some(_))))) {
            let kind = self.kind(kept);
            if kind == Kind::Fp || kind.is_x().is_some() {
                return self.stray(kept, ".");
            }
        }
        let known = |kept: &str| parse_vec_operand(kept).is_some() || is_modifier(kept, true) || kept.ends_with('\'');
        let mut ends = [op, op.split(' ').next().unwrap_or(op)].into_iter().filter_map(|text| text.strip_suffix('.'));
        ends.find(|kept| known(kept)).map_or(Ok(()), |kept| self.stray(kept, "."))
    }

    /// A mark at the start of `rest` that goes nowhere: `[sp]. 32`.
    fn stray(&self, kept: &str, rest: &str) -> Result<(), EmuError> {
        let mark = &rest[..rest.len() - rest.trim_start_matches(any_of(".;:")).len()];
        if mark.is_empty() {
            return Ok(());
        }
        self.refuse("", 0, "the `{b}` after `{a}` does not belong there", &[kept, mark])
    }

    /// The line has more operands or fewer than the `all` it takes. The server
    /// counts the one that is missing, or the last one that is not too many.
    fn wrong_count(&self, all: usize) -> Result<(), EmuError> {
        let i = self.ops.len().min(all);
        let words = match self.name.as_str() {
            _ if i == all => TRAILING,
            name if name.starts_with('b') && all == 1 && name != "br" && name != "blr" => "invalid address",
            _ if i == 0 => self.register_words(0),
            _ => NO_COMMA,
        };
        self.takes_so_many(words, if i == all { all } else { i + 1 }, all)
    }

    fn takes_so_many(&self, words: &str, operand: usize, all: usize) -> Result<(), EmuError> {
        self.refuse(words, operand, "{name} takes {a}{b}", &[&count(all), &self.form()])
    }

    /// How the instruction goes, for one that has an entry in `FORMS`.
    fn form(&self) -> String {
        row(FORMS, &self.name).map(|form| format!(", as in {}", form.replace("_", &self.name))).unwrap_or_default()
    }

    /// Operand `i` is no register, and the instruction takes nothing else
    /// there.
    fn no_register(&self, i: usize, all: usize) -> Result<(), EmuError> {
        let (op, words, kind) = (self.ops[i], self.register_words(i), self.kind(self.ops[i]));
        // `add w20, 1` may lack the first of its registers or the last value, and
        // `cbz w9done` its comma, of which GNU as says other things.
        if self.ops.len() < all {
            return self.takes_so_many(if kind == Kind::Value { words } else { "" }, i + 1, all);
        }
        if matches!(kind, Kind::NoSuch | Kind::Unknown) {
            return self.no_such_register(words, i + 1, op);
        }
        let first = if kind.is_number() { ". A number or an address goes into a free register first" } else { "" };
        self.refuse(words, i + 1, "`{a}` is no register, and {name} takes one there{b}{c}", &[op, &self.form(), first])
    }

    /// A general register where a SIMD&FP one goes.
    fn no_fp_register(&self, i: usize, op: &str) -> Result<(), EmuError> {
        let words = match (i, self.register_words(i)) {
            (0, words) if !words.contains("floating-point") => UNEXPECTED_REGISTER,
            (2, _) if self.name == "fmul" => UNEXPECTED_REGISTER,
            (_, words) => words,
        };
        let advice = if i == 0 {
            "expected a b, h, s, d or q register, or a v one with an arrangement (v3.16b), got: `{a}`"
        } else {
            "`{a}` holds a whole number, and {name} takes a floating-point register there: `scvtf` turns one into the \
             other"
        };
        self.refuse(words, i + 1, advice, &[op])
    }

    /// `mul d0, d0, d1`: an instruction for whole numbers with registers that
    /// hold the other kind.
    fn float_twin(&self) -> Result<(), EmuError> {
        // `mov d1, v2.d[1]` is right as it stands.
        let other = |op: &&str| self.width(op).is_some() || parse_vec_operand(op).is_some();
        let floats = self.kind(self.ops[0]) == Kind::Fp && !self.ops.iter().any(other);
        let Some(twin) = row(FLOAT_TWINS, &self.name).filter(|_| floats) else { return Ok(()) };
        let words = match self.name.as_str() {
            "mov" => "",
            "cmp" => UNEXPECTED_REGISTER,
            _ => self.register_words(0),
        };
        self.refuse(words, 1, "{name} works on whole numbers, and `{a}` on floating-point ones: write `{a}`", &[twin])
    }

    /// Operand `i` is where a branch goes, or the address adr takes.
    fn label(&self, i: usize) -> Result<(), EmuError> {
        let op = self.ops[i];
        if !op.starts_with(any_of("[=\"")) {
            return Ok(());
        }
        self.refuse("", 0, "{name} takes the name of a line there, and `{a}` is not one", &[op])
    }

    /// A register nobody has, or a name nothing defines where one goes.
    fn no_such_register(&self, words: &str, operand: usize, op: &str) -> Result<(), EmuError> {
        let advice = match op {
            _ if parse_condition_allowing_nv(op, self.ln).is_ok() => "`{a}` is a condition, and a register goes there",
            _ if self.kind(op) == Kind::Unknown => {
                "There is no register called `{a}`. A `define` above this line gives a register a name"
            }
            "x31" | "w31" | "X31" | "W31" => {
                "There is no register called `{a}`. The one that is always 0 is xzr or wzr, and the stack pointer is sp"
            }
            _ if op.starts_with(any_of("xwXW")) => {
                "There is no register called `{a}`. The numbers stop at 30: x0 to x30, or w0 to w30 for 32 bits"
            }
            _ => "There is no register called `{a}`. The numbers of these stop at 31",
        };
        self.refuse(words, operand, advice, &[op])
    }

    /// `sp` where the instruction has no form for it.
    fn no_sp(&self, operand: usize) -> Result<(), EmuError> {
        let first = if operand == 1 { row(FIRST_REGISTER, &self.name) } else { None };
        self.refuse(first.unwrap_or(INTEGER_REGISTER), operand, NO_SP, &[])
    }

    /// Registers of two widths in an instruction that has one. `a` and `b`
    /// are the two operands that differ.
    fn mixed(&self, a: &str, b: &str) -> Result<(), EmuError> {
        let (x, w) = if self.width(a) == Some(true) { (a, b) } else { (b, a) };
        let advice = "`{a}` is a 64-bit register and `{b}` a 32-bit one, and {name} works on registers of \
             one width: all x registers (`sxtw` first widens a signed value), or all w registers";
        self.refuse(MISMATCH, 0, advice, &[x, w])
    }

    /// A double beside a float, as `op` is beside the first operand.
    fn one_precision(&self, op: &str) -> Result<(), EmuError> {
        let first = self.ops[0];
        let (a, b) = if first.starts_with(any_of("dD")) { (first, op) } else { (op, first) };
        if !(a.starts_with(any_of("dD")) && b.starts_with(any_of("sS"))) {
            return Ok(()); // one precision, or a half the encoder reads
        }
        let advice = "`{b}` holds a float and `{a}` a double, and {name} works on one kind: `fcvt` turns one into \
             the other";
        self.refuse(MISMATCH, 0, advice, &[a, b])
    }

    /// The name in an operand that nothing defines.
    fn unknown(&self, op: &str) -> String {
        match (self.named)(op) {
            Some(Named::Unknown(name)) => name,
            _ => op.to_string(),
        }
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
            return self.refuse(words, operand, advice, &[word, &lower]);
        }
        Ok(())
    }

    /// The instructions with one operand at most.
    fn count(&self) -> Result<(), EmuError> {
        let takes = usize::from(self.name != "nop");
        if let ("ret", [first, more @ ..]) = (self.name.as_str(), &self.ops[..]) {
            // An x register is the address to go to.
            return match self.width(first) {
                None if runs_on(first).is_some() => self.over(0),
                None => self.no_value(INTEGER_REGISTER, 1),
                _ if !more.is_empty() => self.no_value(TRAILING, 1),
                Some(false) => self.no_value(MISMATCH, 0),
                Some(true) => Ok(()),
            };
        }
        if self.ops.len() > takes {
            let advice = "{name} takes {a}, and the line ends there";
            let words = if self.name != "nop" && !self.kind(self.ops[0]).is_number() { "" } else { TRAILING };
            return self.refuse(words, takes, advice, &[if takes == 0 { "no operand" } else { "one operand" }]);
        }
        if self.name != "svc" {
            return Ok(());
        }
        if self.ops.is_empty() {
            return self.refuse("missing immediate expression", 1, "{name} takes a number, as in `svc 0`", &[]);
        }
        self.over(0)
    }

    /// `ret w0`, as C returns a value.
    fn no_value(&self, words: &str, operand: usize) -> Result<(), EmuError> {
        let advice = "`{a}` does not go after {name}: what a function gives back is what is in w0 or x0";
        self.refuse(words, operand, advice, &[self.ops[0].trim_matches(any_of("() "))])
    }

    /// `:lo12:label`, the low half of an address, goes in an add and in a
    /// load or store with a plain offset, and nowhere else.
    fn low12(&self) -> Result<(), EmuError> {
        let Some(at) = self.ops.iter().position(|op| op.contains("lo12:") || op.contains(":lo12")) else {
            return Ok(());
        };
        if !self.ops[at].contains(":lo12:") {
            return self.refuse("", 0, "`:lo12:` has a colon on both sides, as in `:lo12:label`", &[]);
        }
        // `add x0, x0 :lo12:msg`
        if self.name == "add" && self.ops.len() < 3 && !self.ops[at].starts_with(any_of(":#")) {
            return self.wrong_count(3);
        }
        let mut operand = at + 1;
        let words = match self.name.as_str() {
            _ if at > 0 && self.ops[at - 1].starts_with('[') => {
                operand = at;
                if self.ops[at - 1].contains(',') { "" } else { "invalid expression in the address" }
            }
            "ldp" | "stp" | "ldpsw" | "ldnp" | "stnp" => "relocation not allowed",
            name if name.starts_with("ldur") || name.starts_with("stur") => "relocation not allowed",
            _ if self.ops[at].ends_with('!') => "relocation not allowed",
            "adr" | "adrp" | "movz" | "movk" | "movn" => "this relocation modifier is not allowed on this instruction",
            "adds" | "sub" | "subs" | "cmp" | "cmn" | "mov" => "bad expression",
            "and" | "ands" | "orr" | "eor" | "tst" => "bad expression",
            _ => return Ok(()),
        };
        let advice = "{name} cannot take :lo12: here: `adrp` and then `add` with `:lo12:` put the whole address in a \
             register, and {name} works with that";
        self.refuse(words, operand, advice, &[])
    }

    /// The walk over `SLOTS`. As in GNU as, an operand that is missing or of the
    /// wrong kind is named first, whatever the widths; only then do the widths
    /// have to fit.
    fn slots(&self, slots: &str) -> Result<(), EmuError> {
        let all = slots.trim_end_matches(any_of("o*")).len();
        // The first register of a `z` or `s` slot, which the others must match.
        let mut one_width: Option<&str> = None;
        let mut wrong_width: Option<(&str, Option<&str>)> = None;
        for (i, slot) in slots.chars().enumerate() {
            let Some(op) = self.ops.get(i) else {
                if i < all {
                    return self.wrong_count(all);
                }
                break;
            };
            if slot == '*' {
                break;
            }
            if slot == 'm' {
                if self.address(i)? {
                    continue;
                }
                return Ok(());
            }
            self.over(i)?;
            if slot == 'l' {
                self.label(i)?;
                continue;
            }
            let kind = self.kind(op);
            match (slot, kind) {
                // `tbz w0, done`
                ('n' | 's', Kind::Label | Kind::Later | Kind::Unknown | Kind::NoSuch) if self.ops.len() < all => {
                    return self.takes_so_many(NOT_CONSTANT, i + 1, all);
                }
                ('n' | 'o' | 's', Kind::Label) => return self.refuse(NOT_CONSTANT, i + 1, NO_LABEL, &[op]),
                ('n' | 'o' | 's', Kind::Later) => return self.refuse(NOT_CONSTANT, i + 1, NOT_YET, &[op]),
                ('n' | 'o' | 's', Kind::Unknown | Kind::NoSuch) => {
                    return self.refuse(NOT_CONSTANT, i + 1, NO_NAME, &[&self.unknown(op)]);
                }
                ('s', Kind::Sp | Kind::Wsp) => return self.refuse(NOT_CONSTANT, i + 1, NO_SP, &[]),
                ('n' | 'o' | 's' | 'i', Kind::Other) => {
                    self.not_a_value(i)?;
                    return Ok(()); // the encoder's to refuse
                }
                ('i', Kind::NoSuch) => return self.no_such_register(&undefined(op), 0, op),
                ('z' | 'a' | 'x' | 'w' | 'r' | 'f' | 'g' | 'v', _) if self.is_stray(op, kind) => {
                    return self.no_register(i, all);
                }
                ('c', _) if parse_condition_allowing_nv(op, self.ln).is_err() => {
                    let advice = "`{a}` is not a condition, which is one of eq, ne, lt, le, gt and ge, or for unsigned \
                         numbers lo, ls, hi and hs";
                    return self.refuse("invalid condition", i + 1, advice, &[op]);
                }
                // ins writes one lane, dup a whole register.
                ('v', Kind::Sp | Kind::Wsp)
                    if parse_vec_operand(self.ops[0])
                        .is_some_and(|to| to.lane.is_some() == (self.name == "ins")) =>
                {
                    return self.refuse(INTEGER_OR_VECTOR, i + 1, NO_SP, &[]);
                }
                // scvtf's first operand is an s or d register, and a pair is two
                // registers of one kind: anything else is another form.
                ('r', _)
                    if i == 1
                        && (self.kind(self.ops[0]) == Kind::Fp) != (slots.starts_with('g') || kind == Kind::Fp) =>
                {
                    return Ok(());
                }
                ('r', Kind::Sp | Kind::Wsp) if i == 0 || slots.starts_with('g') => {
                    return self.refuse(UNEXPECTED_REGISTER, i + 1, NO_SP, &[]);
                }
                ('z' | 'a' | 'x' | 'w' | 'r', Kind::Sp | Kind::Wsp) => return self.no_sp(i + 1),
                ('x' | 'w' | 'a', Kind::Fp) => {
                    let first = if i == 0 { row(FIRST_REGISTER, &self.name) } else { None };
                    let takes = match slot {
                        'x' => "an x register",
                        'w' => "a w register",
                        _ => "an x or w register",
                    };
                    let advice = "`{a}` is a floating-point register, and {name} takes {b} there";
                    return self.refuse(first.unwrap_or(INTEGER_REGISTER), i + 1, advice, &[op, takes]);
                }
                // Below 0 is out of a shift's range, which its encoder says.
                ('s', Kind::Value) if !op.trim_start_matches('#').starts_with('-') => continue,
                ('f', Kind::Fp) => {
                    if self.ops.len() <= slots.len() {
                        self.one_precision(op)?;
                    }
                    continue;
                }
                ('f' | 'g', _) if kind.is_x().is_some() => return self.no_fp_register(i, op),
                ('.' | 'c' | 'i' | 'v', _) | ('r' | 'g', Kind::Fp) => continue,
                // A bit field can be 64 bits wide.
                ('n' | 'o', Kind::Value)
                    if parse_immediate(op, self.ln)
                        .map_or(true, |n| (0..64).contains(&n) || n == 64 && slots == "zznn") =>
                {
                    continue
                }
                ('n' | 'o', _) => return Ok(()), // the encoder's to refuse
                _ => {}
            }
            let Some(x) = kind.is_x() else {
                return self.float_twin(); // or a vector, or a form of its own
            };
            let fits = match slot {
                'a' => true,
                'x' => x,
                'w' => !x,
                _ => self.width(one_width.get_or_insert(op)) == Some(x),
            };
            if !fits && wrong_width.is_none() {
                wrong_width = Some((op, one_width));
            }
        }
        if self.ops.len() > slots.len() && !slots.contains(any_of("*m.vo")) {
            if self.name == "bl" {
                let advice = "{name} takes only the name of a function: what the function needs goes in x0, x1 and so \
                     on before this line";
                return self.refuse(TRAILING, all, advice, &[]);
            }
            return self.wrong_count(all);
        }
        // From one floating-point register to another, both hold the same width.
        if let (true, [a, b, ..]) = (slots.contains('g') && slots != "gg", &self.ops[..]) {
            let width = |op: &str| op.as_bytes()[0].to_ascii_lowercase();
            if self.kind(a) == Kind::Fp && self.kind(b) == Kind::Fp && width(a) != width(b) {
                let advice = "`{a}` and `{b}` are of two widths, and {name} between two of these registers takes one: \
                     two d or two s registers";
                return self.refuse(MISMATCH, 0, advice, &[a, b]);
            }
        }
        // GNU as names the widths last. A mistake in adr's label, which can be
        // called `lsl`, comes first, for the encoder to name.
        if wrong_width.is_some() && self.name.starts_with("adr") {
            let label = self.ops[1];
            let is_name = label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.');
            if self.kind(label) == Kind::Other && !is_name {
                return Ok(());
            }
        }
        match wrong_width {
            Some((op, Some(first))) => self.mixed(first, op),
            Some((op, None)) => {
                let advice = if self.width(op) == Some(true) {
                    "`{a}` is a 64-bit register, and {name} takes a w one there: write `{b}`"
                } else {
                    "`{a}` is a 32-bit register, and {name} takes an x one there: write `{b}`"
                };
                self.refuse(MISMATCH, 0, advice, &[op, &self.other_width(op)])
            }
            None => Ok(()),
        }
    }

    /// `ldr` from something that is no address: a label for a register of a
    /// width with no such form, or a register, which GNU as takes for a label
    /// and leaves to ld.
    fn no_brackets(&self, op: &str) -> Result<bool, EmuError> {
        let to = self.ops[0];
        if op.starts_with('(') {
            self.refuse("", 0, NO_BRACKETS, &[&self.form()])?;
        }
        // ldrsw has no w form, which GNU as names first.
        let takes_label = self.name == "ldr" || self.width(to) == Some(true);
        if self.width(op).is_some() && takes_label && self.ops.len() > 2 {
            self.refuse("", 0, NO_BRACKETS, &[&self.form()])?;
        }
        if self.width(op).is_some() && takes_label {
            let message = format!(
                "undefined reference to `{op}'\n`{op}` without brackets is read as a label: to load from the address \
                 in a register, put brackets round it, as in `[x1]`"
            );
            return asm_err(self.ln, &message);
        }
        if op.starts_with('=') && (self.name == "ldrsw" || to.starts_with(any_of("qQ"))) {
            return asm_err(self.ln, "the playground reads `=` only after `ldr` and an x, w, s or d register");
        }
        if self.kind(to) == Kind::Fp && to.starts_with(any_of("bhBH")) {
            self.refuse(MISMATCH, 0, "{name} takes a label only with an x, w, s, d or q register", &[])?;
        }
        if self.name == "ldr" && self.kind(op) == Kind::Value && !op.contains('.') && self.ops.len() == 2 {
            let advice = "`{a}` is a number and no address: `ldr` puts a number in a register with an `=` before it, as \
                 in `ldr x0, =5000`";
            self.refuse("", 0, advice, &[op])?;
        }
        Ok(false)
    }

    /// `[base, index]` in operand `i`: the base is an x register or sp, and
    /// the index is never sp. `false` when the address has another mistake,
    /// which GNU as names before the widths and the encoder names here.
    fn address(&self, i: usize) -> Result<bool, EmuError> {
        let op = self.ops[i].trim();
        let Some(inside) = op.strip_prefix('[') else {
            if self.is("ldr ldrsw") && i == 1 {
                return self.no_brackets(op);
            }
            return self.refuse("", 0, NO_BRACKETS, &[&self.form()]).map(|()| false);
        };
        if let Some((inside, after)) = inside.split_once(']') {
            self.stray(&op[..inside.len() + 2], after)?;
            // `[sp, -32!]` and `[sp], -32!`
            if [Some(&inside), self.ops.get(i + 1)].iter().flatten().any(|text| text.ends_with('!')) {
                let advice = "a `!` goes only after a `]`: `[sp, -16]!` moves sp before the access, and `[sp], 16` after it";
                self.refuse("", 0, advice, &[])?;
            }
            let plain = |part: &&str| !part.contains(':') && !is_modifier(part, true);
            for part in inside.split(',').map(str::trim).filter(plain) {
                self.dotted(part)?;
                self.ends(part)?;
            }
            if after == "!" && !inside.contains(',') {
                let advice = "a `!` moves the register by the number before it, as in `[sp, -16]!`, and there is none here";
                self.refuse("missing offset in the pre-indexed address", i + 1, advice, &[])?;
            }
        }
        let mut parts = inside.split(any_of(",]")).map(str::trim);
        let base = parts.next().unwrap_or_default();
        match self.kind(base) {
            Kind::Xzr | Kind::Wzr => {
                let advice = "`{a}` always holds 0, so no address starts from it: the address goes into a free x \
                     register first, as in `ldr x0, =label`";
                self.refuse("invalid base register", i + 1, advice, &[base])?;
            }
            Kind::W | Kind::Wsp => {
                let advice = "`{a}` is 32 bits and an address is 64, so its base is an x register or sp: write `{b}`";
                self.refuse("expected a 64-bit base register", i + 1, advice, &[base, &self.other_width(base)])?;
            }
            Kind::X | Kind::Sp => {}
            Kind::NoSuch | Kind::Unknown if op.contains(']') => {
                self.no_such_register("invalid base register", i + 1, base)?;
            }
            _ => return Ok(false),
        }
        let index = parts.next().unwrap_or_default();
        // A pair takes no index at all, which its encoder says.
        if i == 1 && self.kind(index).is_sp() {
            let advice = "sp can be the base of an address, not its index, as in `[sp, x1]`";
            self.refuse("invalid offset register", i + 1, advice, &[])?;
        }
        let after = self.ops.get(i + 1).copied().unwrap_or_default();
        let by_register = [index, after].iter().any(|op| looks_like_register(op) || self.kind(op).is_sp());
        Ok(!by_register || i == 1 && parse_addressing_mode(&self.ops[i..].join(","), self.ln).is_ok())
    }

    /// add, sub and their aliases. Two encodings read register 31 as sp (a
    /// number or an extended register last), one reads it as xzr (a plain or
    /// shifted register last), and no line can ask for both.
    fn arithmetic(&self) -> Result<(), EmuError> {
        let compare = self.is("cmp cmn");
        let negate = self.is("neg negs");
        let last = if compare || negate { 2 } else { 3 };
        if self.ops.len() < last {
            return Ok(()); // a vector form
        }
        // cmp writes no destination and neg no first source, so the two are
        // one operand here.
        let (to, source, register) = (self.ops[0], self.ops[last - 2], self.ops[last - 1]);
        let (rd, rn, rm) = (self.kind(to), self.kind(source), self.kind(register));
        let (Some(rd_x), Some(rn_x)) = (rd.is_x(), rn.is_x()) else {
            return self.float_twin();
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
            let advice = "no form of {name} takes both sp and `{a}`: copy one of them into a free register first";
            return self.refuse(words, 2, advice, &[zero]);
        }
        let modifier = self.ops.get(last).copied().unwrap_or_default();
        let extend = parse_extend_modifier(modifier).is_some();
        let keyword = split_keyword(modifier).0.to_ascii_lowercase();
        let zero = if rn.is_zero() { source } else { to };
        if rm.is_sp() {
            return if sp_form {
                self.refuse(REGISTER_FOR_NUMBER, last, NO_SP, &[])
            } else {
                self.no_sp(last)
            };
        }
        if matches!(rm, Kind::Other | Kind::NoSuch) || rm == Kind::Value && register.contains('.') && !negate {
            self.not_a_value(last - 1)?;
        }
        if rm.is_number() {
            return if negate {
                self.no_register(last - 1, last)
            } else if !sp_form {
                self.refuse(NUMBER_FOR_REGISTER, last, NO_ZERO, &[zero])
            } else if rd_x != rn_x && (modifier.is_empty() || keyword == "lsl") {
                self.mixed(to, source)
            } else if modifier.is_empty()
                && parse_immediate(register, self.ln)
                    .is_ok_and(|n| n.unsigned_abs() > 4095 && (n % 4096 != 0 || n.unsigned_abs() > 0xFF_F000))
            {
                let advice = "`{a}` is too big for {name}, which takes a number up to 4095: a bigger one goes into a \
                     free register first";
                self.refuse(OUT_OF_RANGE, last, advice, &[register])
            } else {
                Ok(()) // the encoder checks the number and its shift
            };
        }
        // A register of another kind, or a shift add never takes.
        let Some(rm_x) = rm.is_x().filter(|_| !(beside_sp && keyword == "ror")) else {
            return Ok(());
        };
        if extend && !sp_form {
            let advice = if negate {
                "{name} takes lsl, lsr or asr after its register, not an extend: `sxtw` on a line of its own widens \
                 the register first"
            } else {
                NO_ZERO
            };
            return self.refuse(NO_EXTEND, last, advice, &[zero]);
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
        let advice = "`{a}` is a 32-bit register beside 64-bit ones: its x form goes there, or `sxtw` after it to widen \
             a signed value (`uxtw` for an unsigned one)";
        self.refuse(words, last, advice, &[register])
    }

    /// and, orr, eor, bic and their aliases: with a number last the destination
    /// may be sp and not xzr; with a register last it is the other way round.
    fn logical(&self) -> Result<(), EmuError> {
        let last = if self.is("tst mvn") { 2 } else { 3 };
        if self.ops.len() < last {
            return Ok(()); // a vector form
        }
        let (to, source, register) = (self.ops[0], self.ops[last - 2], self.ops[last - 1]);
        let (rd, rn, rm) = (self.kind(to), self.kind(source), self.kind(register));
        let (Some(rd_x), Some(rn_x)) = (rd.is_x(), rn.is_x()) else {
            return Ok(());
        };
        let takes_number = !self.is("orn eon mvn bics");
        let sets_flags = self.is("ands tst");
        if rd.is_sp() && (sets_flags || !takes_number) {
            return self.no_sp(1);
        }
        if rn.is_sp() {
            return self.no_sp(last - 1);
        }
        let number_form = takes_number && (sets_flags || !rd.is_zero());
        if rm.is_number() && !number_form {
            return if takes_number {
                self.refuse(NUMBER_FOR_REGISTER, last, NO_ZERO, &[to])
            } else {
                self.no_register(last - 1, last)
            };
        }
        if number_form && (rm.is_sp() || (rd.is_sp() && rm.is_x().is_some())) {
            return self.refuse(REGISTER_FOR_NUMBER, last, NO_SP, &[]);
        }
        if rm.is_sp() {
            return self.no_sp(last);
        }
        if matches!(rm, Kind::Other | Kind::NoSuch) {
            self.not_a_value(last - 1)?;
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
            return self.refuse(LOGICAL_LABEL, 0, NO_LABEL, &[register]);
        }
        Ok(())
    }

    /// What is in memory, an `=` or a text as operand `i`, where a register or
    /// a number goes.
    fn not_a_value(&self, i: usize) -> Result<(), EmuError> {
        let op = self.ops[i];
        if self.kind(op) == Kind::NoSuch {
            // GNU as takes it for a name where a number can stand.
            let words = row(NO_REGISTER, &format!("{}{}", self.name, i + 1)).filter(|words| *words == NUMBER_FOR_REGISTER);
            let operand = if words.is_some() { i + 1 } else { 0 };
            return self.no_such_register(words.unwrap_or(&undefined(op)), operand, op);
        }
        if op.contains('.') && op.trim_start_matches('#').parse::<f64>().is_ok() {
            let advice = "{name} takes whole numbers, and `{a}` has a point: such a number goes in a d or an s register";
            return self.refuse(TRAILING, i + 1, advice, &[op]);
        }
        let advice = match op.as_bytes()[0] {
            b'"' => "`{a}` is a text: a character goes in single quotes, as in `'A'`, and a text under `.data`",
            b'[' => "`{a}` is an address, and only a load such as `ldr` reads memory",
            b'=' => "only `ldr` takes an `=`",
            _ => return Ok(()),
        };
        self.refuse("", 0, advice, &[op])
    }

    fn mov(&self) -> Result<(), EmuError> {
        let [to, from] = self.ops[..] else {
            return self.mov_shifted();
        };
        let (rd, rm) = (self.kind(to), self.kind(from));
        if rd.is_x().is_some() && (matches!(rm, Kind::Other | Kind::NoSuch) || rm == Kind::Value && from.contains('.')) {
            self.not_a_value(1)?;
        }
        self.float_twin()?;
        let lane = parse_vec_operand(from);
        let to_lane = parse_vec_operand(to).is_some_and(|to| to.lane.is_some());
        let words = if rd.is_sp() && (rm.is_zero() || lane.is_some()) {
            INTEGER_OR_SP
        } else if rm.is_sp() && (rd.is_zero() || to_lane) {
            INTEGER_OR_VECTOR
        } else if rd.is_x().is_some() && lane.is_some_and(|lane| lane.lane.is_some() && lane.esize < 4) {
            // umov reads a b or h lane; its alias mov stops at s and d.
            return self.refuse(MISMATCH, 0, "{name} reads only an s or a d lane: `umov` reads the others, into a w register", &[]);
        } else {
            return Ok(());
        };
        let advice = "{name} has no form for `{a}` with `{b}`: go through a free register";
        self.refuse(words, 2, advice, &[to, from])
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
            let words = match extended {
                true => NO_EXTEND,
                _ if rd.is_zero() || rm.is_zero() => "",
                _ => TRAILING,
            };
            return self.refuse(words, 2, advice, &[]);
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
            return self.refuse(UNEXPECTED_REGISTER, 1, NO_SP, &[]);
        }
        if rd.is_x().is_some() && self.is_stray(from, rm) && !compare {
            return self.no_register(1, 2);
        }
        if compare && rd.is_x().is_some() {
            return self.no_fp_register(0, to);
        }
        if compare && rm == Kind::Fp {
            return self.one_precision(from);
        }
        if compare && rm.is_x().is_some() && !rm.is_sp() {
            return self.no_fp_register(1, from);
        }
        if rm.is_sp() && vector.is_some_and(|to| to.lane.is_some() && to.esize == 8) {
            return self.no_sp(2);
        }
        if rm.is_sp() && rd == Kind::Fp && !compare {
            return self.refuse(NOT_FLOAT, 2, NO_SP, &[]);
        }
        if rd == Kind::Fp && from.starts_with(any_of("[=")) {
            self.not_a_value(1)?;
        }
        if !rm.is_number() || !(rd == Kind::Fp || vector.is_some_and(|to| to.lane.is_none())) {
            return Ok(());
        }
        // GNU as skips a plus, and the spaces round a sign.
        let number = from.trim_start_matches(any_of("#+ "));
        let negative = number.starts_with('-');
        let number = number.trim_start_matches(any_of("- "));
        let digits = number.starts_with(|c: char| c.is_ascii_digit() || c == '.');
        // What it has read when a sum goes on.
        let first = number.split(any_of("+-*/%<>=!&|^(")).next().unwrap_or_default();
        // A lone `.` is an address, and beside fcmp that one is 0.0.
        let one_number = digits && (number.parse::<f64>().is_ok() || first == number && rm != Kind::Label);
        if (one_number || compare && number == ".") && !(compare && negative) {
            let value = number.parse::<f64>().ok().filter(|n| !compare && fmov_imm8(*n).is_none());
            if value.is_some() && rd == Kind::Fp && !from.contains("0x") {
                let advice = "{name} holds only a few numbers, such as 0.5, 1.0, 2.5 and 31.0. Any other goes in .data, \
                     as in `num: .double 0.1` (`.float` for an s register), and `ldr` loads it from there. 0 comes from \
                     xzr, or from wzr for an s register";
                return self.refuse(NOT_FLOAT, 2, advice, &[]);
            }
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
            "{name} compares with a register or with zero, written `0.0`: any other number goes in a register first"
        } else {
            "{name} takes a number written out, as in `8.0`, not a name or a sum"
        };
        self.refuse(words, 2, advice, &[from])
    }
}
