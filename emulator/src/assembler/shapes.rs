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

/// How the everyday instructions go, with `_` for the name: what a line that
/// says too little to be mended is shown.
const FORMS: &[(&str, &str)] = &[
    ("add adds sub subs and ands orr eor bic lsl lsr asr ror", "`_ w0, w1, w2` or `_ w0, w1, 4`"),
    ("mul sdiv udiv smulh umulh orn eon", "`_ x0, x1, x2`"),
    ("madd msub", "`_ w0, w1, w2, w3`"),
    ("mov cmp cmn tst", "`_ w0, w1` or `_ w0, 4`"),
    ("neg mvn", "`_ w0, w1`"),
    ("sxtw", "`_ x0, w1`"),
    ("ldr str ldrsw ldrsb ldrsh", "`_ x0, [x1, 8]`"),
    ("ldrb strb ldrh strh", "`_ w0, [x1, 8]`"),
    ("ldp stp", "`_ x0, x1, [sp, 16]`"),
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
const NO_BRACKET: &str = "']' expected";
const NO_ADDRESS: &str = "invalid addressing mode";
const MISMATCH: &str = "operand mismatch";
// GNU as finds these after it has read the line, so it quotes no line.
const LOGICAL_LABEL: &str = "invalid immediate";
const NO_ARGUMENTS: &str = "{name} takes only the name of a function: what the function needs goes in x0, x1 and so on \
     before this line, so take out `{b}`";
const OUT_OF_RANGE: &str = "immediate out of range";
const UNDEFINED: &str = "undefined symbol ";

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
pub(super) const COMMENT: &str = "a comment starts with two slashes: write `// {a}`";
pub(super) const NO_NAME: &str = "There is no `{a}` in this program. Give a number that name with a line such as \
     `{a} = 8`, or write the number itself";
const NO_COMMA_YET: &str = "a comma is missing after `{a}`: write `{b}`";
const TWO_PLACES: &str = "`[{a}, {b}]` adds the number for this access, and `[{a}], {b}` also moves `{a}` by it, after \
     the access";
const MOVES_FIRST: &str = "`[{a}, {b}]` adds the number for this access, and `[{a}, {b}]!` also moves `{a}` by it, before \
     the access";
const ONLY_A_SHIFT: &str = "after its second register an address takes only a shift, as in `[x1, x2, lsl 3]`";
const NOT_YET: &str = "`{a}` is no number the assembler knows on this line, and {name} needs one here: write the \
     number, or a name set to one with `name = 8` above this line";

/// The instructions that read their first operand, as stores do.
const READS_FIRST: &[(&str, &str)] =
    &[("cmp cmn tst ccmp ccmn cbz cbnz tbz tbnz fcmp fcmpe fccmp fccmpe br blr ret", "")];

fn count(operands: usize) -> String {
    format!("{operands} operand{}", if operands == 1 { "" } else { "s" })
}

/// GNU as's words for a name it finds no number for, which quote no line.
fn undefined(name: &str) -> String {
    format!("{UNDEFINED}{name} used as an immediate value")
}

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
    line.ops.iter().position(|op| op.is_empty()).map_or_else(|| line.check(), |gap| line.gap(gap))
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

/// The label after a `:lo12:` that has lost a colon: `lo12:fmt`, `:lo12 fmt`.
fn nearly_low12(op: &str) -> Option<&str> {
    let word = op.trim_start_matches([':', '.']);
    let label = word.strip_prefix("lo12").or_else(|| word.strip_prefix("l012"))?.strip_prefix([':', ' ', '('])?;
    (!op.starts_with(":lo12:")).then_some(label.trim_end_matches(')').trim())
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
            "shl" | "movi" if self.ops.first().is_some_and(|op| self.kind(op).is_x().is_some()) => {
                let twin = if self.name == "shl" { "lsl" } else { "mov" };
                let advice = "{name} works on vectors: write `{a}`";
                self.refuse(UNEXPECTED_REGISTER, 1, advice, &format!("{twin} {}", self.ops.join(", ")), "")
            }
            "ret" if !self.ops.is_empty() => self.count().and_then(|()| self.slots("x")),
            "svc" | "nop" => self.count(),
            name => match row(SLOTS, name) {
                Some(slots) => self.slots(slots),
                None if name.starts_with('b') && bcond_condition(&name.to_uppercase()).is_some() => self.slots("l"),
                None => Ok(()),
            },
        }
    }

    /// Operand `i` is empty: `mov x0,, 5`, or a line cut off at its comma. A
    /// mistake before it on the line comes first.
    fn gap(&self, i: usize) -> Result<(), EmuError> {
        let refused = self.check();
        let mut words = refused.as_ref().err().map(|e| e.to_string()).unwrap_or_default();
        words = words.split_once(": ").map_or("", |(_, message)| message.lines().next().unwrap_or("")).to_string();
        let counted = words.split_once(" at operand ").and_then(|(_, after)| after.split(' ').next()?.parse().ok());
        if !words.starts_with(TRAILING) && counted.is_some_and(|operand: usize| operand <= i) {
            return refused;
        }
        let (too_many, too_few) = match i {
            0 => ("no comma goes after the instruction's name", "between the instruction's name and the comma"),
            _ if i + 1 == self.ops.len() => ("nothing comes after the last comma", "after the last comma"),
            _ => ("one comma goes between two operands", "between the two commas"),
        };
        let ops = self.ops.iter().copied().filter(|op| !op.is_empty()).collect();
        let short = Line { ops, name: self.name.clone(), named: self.named, ln: self.ln };
        // With one operand more it may be right as well: `ldp x29, x30, [sp],`.
        let more = |op| Line { ops: [&short.ops[..], &[op]].concat(), name: self.name.clone(), named: self.named, ln: self.ln };
        let whole = !short.ops.is_empty() && short.check().is_ok();
        let goes_on =
            whole && i > 0 && i + 1 == self.ops.len() && ["16", "lsl 2"].iter().any(|op| more(op).check().is_ok());
        let advice = if let (true, Some(address)) = (goes_on, short.ops.last().filter(|op| op.ends_with(']'))) {
            let base = address.trim_matches(['[', ']', ' ']);
            format!("after `{address},` goes the number that moves `{base}`, as in `{address}, 16`; without one the comma goes too")
        } else if goes_on {
            "the line ends in a comma: something is missing after it, or the comma goes too".to_string()
        } else if whole {
            format!("{too_many}: write `{} {}`", short.name, short.ops.join(", "))
        } else {
            format!("something is missing {too_few}")
        };
        if let Some((words, operand)) = self.gap_words(i) {
            return self.refuse(words, operand, &advice, "", "");
        }
        if i == 0 {
            let words = format!("unexpected comma after the mnemonic name `{}'", self.name);
            return self.refuse(&words, 0, &advice, "", "");
        }
        // GNU as takes a lone `fcmp d0,`.
        if self.name.starts_with("fcmp") {
            words.clear();
        } else if !words.is_empty() {
            words.push('\n');
        }
        asm_err(self.ln, &format!("{words}{advice}"))
    }

    /// What GNU as says when operand `i` is empty, and the operand it counts,
    /// where that hangs on the operand's place alone.
    fn gap_words(&self, i: usize) -> Option<(&'static str, usize)> {
        let before = i.checked_sub(1).map(|i| self.ops[i])?;
        if parse_vec_operand(self.ops[0]).is_some() {
            return None;
        }
        if self.name.starts_with(['l', 's']) && before.strip_suffix(']').is_some_and(|op| !op.contains(',')) {
            return Some(("invalid expression in the address", i));
        }
        let slot = row(SLOTS, &self.name).and_then(|slots| slots.as_bytes().get(i));
        let words = match (self.name.as_str(), i, slot) {
            ("add" | "adds" | "sub" | "subs" | "and" | "orr" | "eor" | "bic", 2, _) => "bad expression",
            ("cmp" | "cmn" | "mov" | "movz" | "movn" | "movk" | "adrp", 1, _) => "bad expression",
            ("ands", 2, _) | ("tst", 1, _) => "integer register expected in the extended/shifted operand register",
            ("fmov", 1, _) => NOT_FLOAT,
            ("fcmp" | "fcmpe", 1, _) if self.ops.len() > 2 => TRAILING,
            ("ldr" | "str", 1, _) | ("ldp" | "stp" | "ldnp" | "stnp", 2, _) | (_, _, Some(b'm')) => "invalid address",
            (_, _, Some(b's' | b'n' | b'o')) => "missing immediate expression",
            _ => return None,
        };
        Some((words, i + 1))
    }

    fn kind(&self, op: &str) -> Kind {
        let op = op.trim();
        if let Some((_, x)) = plain_register(op) {
            return Kind::Gpr { x };
        }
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
                Err(_) if op.starts_with(['v', 'V']) => return Kind::Other,
                Err(_) => {}
            }
        }
        if op.trim_start_matches(['#', '-']).bytes().all(|b| b.is_ascii_digit()) {
            Kind::Value
        } else if op.starts_with(['[', '{', '=', '"']) || is_modifier(op, false) {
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

    /// The server's words, for `operand` when it is not 0, and the advice.
    /// The one place that builds a refusal: a `format!` at each would add
    /// kilobytes to the wasm.
    fn refuse(&self, words: &str, operand: usize, advice: &str, a: &str, b: &str) -> Result<(), EmuError> {
        let advice = advice.replace("{name}", &format!("`{}`", self.name)).replace("{a}", a).replace("{b}", b);
        let spare = |x| spare_register(&self.ops, x);
        let advice = advice.replace("{x}", &spare(true)).replace("{w}", &spare(false));
        if words.is_empty() {
            return asm_err(self.ln, &advice); // GNU as takes it, or its words are not known
        }
        if matches!(words, LOGICAL_LABEL | OUT_OF_RANGE) || words.starts_with(UNDEFINED) {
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

    /// The words GNU as has for operand `i` when it is no register.
    fn register_words(&self, i: usize) -> &'static str {
        if i == 1 && matches!(self.name.as_str(), "add" | "sub") && self.kind(self.ops[0]).is_sp() {
            return INTEGER_OR_SP;
        }
        let first = if i == 0 { row(FIRST_REGISTER, &self.name) } else { None };
        row(NO_REGISTER, &format!("{}{}", self.name, i + 1)).or(first).unwrap_or(if self.name.starts_with('f') {
            "expected a scalar SIMD or floating-point register"
        } else {
            INTEGER_REGISTER
        })
    }

    /// The line with `op` as operand `i`.
    fn with(&self, i: usize, op: &str) -> String {
        format!("{} {}", self.name, [&self.ops[..i], &[op], &self.ops[i + 1..]].concat().join(", "))
    }

    /// The first `all` operands have to be there, and the first `registers`
    /// of them to be registers. GNU as reads a line up to its first mistake.
    fn takes(&self, registers: usize, all: usize) -> Result<(), EmuError> {
        if self.ops.first().is_some_and(|op| parse_vec_operand(op).is_some()) {
            return Ok(()); // a vector form, with operands of its own
        }
        for i in 0..all {
            let Some(op) = self.ops.get(i) else { return self.missing(i, all) };
            self.over(i, all, all, if i < registers { 'z' } else { '.' })?;
            if i < registers && self.is_stray(op, self.kind(op)) {
                return self.no_register(i, all, None);
            }
        }
        Ok(())
    }

    /// Whether an operand is no register of any kind.
    fn is_stray(&self, op: &str, kind: Kind) -> bool {
        kind.is_number() || kind == Kind::NoSuch || kind == Kind::Other && op.starts_with(['[', '=', '#'])
    }

    /// Operand `i`, of the `all` it takes and the `most` it can, is over before
    /// its text is. GNU as reads the `/` after a `number` as a division.
    /// `slot` is what it takes there, as in `SLOTS`.
    fn over(&self, i: usize, all: usize, most: usize, slot: char) -> Result<(), EmuError> {
        let op = self.ops[i];
        let Some(at) = runs_on(op) else { return Ok(()) };
        let (kept, rest) = (op[..at].trim_end(), &op[at..]);
        let text = rest.trim_start_matches(['/', '#', ' ']);
        let number = matches!(slot, 'n' | 'o' | 's');
        let register = matches!(slot, 'z' | 'a' | 'x' | 'w' | 'r' | 'f' | 'g' | 'v');
        let (words, operand) = match rest.as_bytes()[0] {
            _ if register && self.is_stray(kept, self.kind(kept.trim_end_matches('.'))) => (self.register_words(i), i + 1),
            b'/' if number && self.kind(kept).is_x().is_none() => (NOT_CONSTANT, i + 1),
            _ if i + 1 < most => (NO_COMMA, i + 2),
            _ => (TRAILING, i + 1),
        };
        if rest == ":" {
            let advice = "a colon goes after a name only where its line starts: write `{a}`";
            return self.refuse(words, operand, advice, &self.with(i, kept), "");
        }
        // The number that moves the register of an address after the access.
        let moves = kept.ends_with(']') && self.name.starts_with(['l', 's']) && parse_immediate(rest, self.ln).is_ok();
        // `add x0, x1, x2 lsl 2`.
        let shifts = self.kind(kept).is_x().is_some() && is_modifier(rest, true);
        let last = i + 1 == self.ops.len() && i + 1 >= all;
        if !(moves || shifts) {
            if let Some((_, text)) = op.split_once("--").filter(|(_, text)| last && text.contains(' ')) {
                return self.refuse(words, operand, COMMENT, text.trim_start_matches(['-', ' ']), "");
            }
            if rest.starts_with(['/', '#']) && !text.is_empty() || last && text.contains(' ') && text.starts_with(is_word) {
                return self.refuse(words, operand, COMMENT, text, "");
            }
        }
        // The `=` of `ldr x0 =fmt` is no comma's.
        let after = rest.trim_start_matches(|c| matches!(c, ':' | '<' | '>' | '=') && !self.name.starts_with("ldr"));
        let marked = after.len() < rest.len() && after.starts_with(' ');
        let dot = kept.strip_suffix('.').map(|register| (register, rest)).or(marked.then_some((kept, after)));
        if let Some((register, rest)) = dot.filter(|_| i + 1 < all) {
            let advice = "a comma goes after `{a}`, and no other mark: write `{b}`";
            return self.refuse(words, operand, advice, register, &self.with(i, &format!("{register}, {}", rest.trim())));
        }
        if rest.starts_with("- ") && i + 1 < all {
            let advice = "a comma goes after `{a}`, and a `-` only right before the number it belongs to";
            return self.refuse(words, operand, advice, kept, "");
        }
        if moves || shifts || i + 1 < all {
            return self.refuse(words, operand, NO_COMMA_YET, kept, &self.with(i, &format!("{kept}, {rest}")));
        }
        if self.name == "bl" {
            let rest = [&[rest], &self.ops[1..]].concat().join(", ");
            return self.refuse(words, operand, NO_ARGUMENTS, "", &rest);
        }
        self.refuse(words, operand, "`{a}` comes after the end of the instruction, which is `{b}`", rest, kept)
    }

    /// Operand `i` of the `all` it takes is not there.
    fn missing(&self, i: usize, all: usize) -> Result<(), EmuError> {
        let words = match self.name.as_str() {
            name if name.starts_with('b') && all == 1 && name != "br" && name != "blr" => "invalid address",
            _ if i == 0 => self.register_words(0),
            _ => NO_COMMA,
        };
        self.too_few(words, i + 1, all)
    }

    /// The line has fewer operands than the `all` it takes.
    fn too_few(&self, words: &str, operand: usize, all: usize) -> Result<(), EmuError> {
        if let (&[first, second], 3) = (&self.ops[..], all) {
            let (to, value) = (self.kind(first), self.kind(second));
            let number = matches!(self.name.as_str(), "add" | "adds" | "sub" | "subs" | "lsl" | "lsr" | "asr" | "ror");
            let mask = matches!(self.name.as_str(), "and" | "ands" | "orr" | "eor");
            let general = to.is_x().is_some() && to.is_x() == value.is_x() && !value.is_sp();
            let one_kind = matches!(row(SLOTS, &self.name), None | Some("zzz" | "fff" | "zzs"));
            // Which one is missing, the last value or the register for the
            // result, the line does not say.
            let itself = self.with(0, &format!("{first}, {first}"));
            let holds = |n: i64| encode_log_imm_fields(0, 0, n as u64, to.is_x() == Some(true), 0).is_some();
            let number = number || mask && value == Kind::Value && parse_immediate(second, self.ln).is_ok_and(holds);
            if one_kind && number && to.is_x().is_some() && value == Kind::Value {
                let advice = "{name} takes the register for the result, and then two values: to change `{a}` itself, \
                     write `{b}`";
                return self.refuse(words, operand, advice, first, &itself);
            }
            if one_kind && (general || to == Kind::Fp && value == to) {
                let last = if number || mask { "a register or a number" } else { "a register" };
                let advice = if first == second {
                    "{name} takes three operands, and the last one is missing: {a}"
                } else {
                    "{name} takes three operands: {a} is missing at the end, or, to change `{c}` itself, write `{b}`"
                };
                return self.refuse(words, operand, &advice.replace("{c}", first), last, &itself);
            }
        }
        self.wrong_count(words, operand, all)
    }

    /// The line has more operands or fewer than the `all` it takes.
    fn wrong_count(&self, words: &str, operand: usize, all: usize) -> Result<(), EmuError> {
        let form = row(FORMS, &self.name).map(|form| format!(", as in {}", form.replace('_', &self.name)));
        self.refuse(words, operand, "{name} takes {a}{b}", &count(all), &form.unwrap_or_default())
    }

    /// Operand `i` is no register, and the instruction takes nothing else
    /// there. `x` is the width it wants, when it wants one.
    fn no_register(&self, i: usize, all: usize, x: Option<bool>) -> Result<(), EmuError> {
        let (op, words) = (self.ops[i], self.register_words(i));
        let kind = self.kind(op);
        // The line is an operand short, and this one is its last.
        if self.ops.len() == 2 && all == 3 && i == 1 && kind == Kind::Value {
            return self.too_few(words, i + 1, all);
        }
        if matches!(kind, Kind::NoSuch | Kind::Unknown) {
            return self.no_such_register(words, i + 1, op);
        }
        if let ("ldp" | "stp", 0, [address, a, b]) = (self.name.as_str(), i, &self.ops[..]) {
            if address.starts_with('[') && self.kind(a).is_x().is_some() && self.kind(b).is_x().is_some() {
                let advice = "{name} takes the two registers first and the address after them: write `{a}`";
                return self.refuse(words, 1, advice, &format!("{} {a}, {b}, {address}", self.name), "");
            }
        }
        if self.name.contains('p') && self.name.starts_with(['l', 's']) && op.starts_with('[') {
            let advice = "{name} takes two registers and then the address: a second one goes before `{a}`";
            return self.refuse(words, i + 1, advice, op, "");
        }
        let is_name = op.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_');
        if matches!(self.name.as_str(), "br" | "blr") && is_name && kind != Kind::Fp {
            let advice = "{name} takes a register with an address in it: to go to a name, write `{b} {a}`";
            return self.refuse(words, i + 1, advice, op, self.name.trim_end_matches('r'));
        }
        if let ([address, register], 0) = (&self.ops[..], i) {
            let swapped = address.starts_with('[') && self.kind(register).is_x().is_some();
            if swapped && self.name == "ldr" {
                let advice = "{name} takes the register first: `ldr {b}, {a}` reads from the address, and `str {b}, {a}` \
                     writes to it";
                return self.refuse(words, 1, advice, address, register);
            }
            if swapped && self.name.starts_with("st") {
                let advice = "{name} takes the register first and the address after it: write `{a}`";
                return self.refuse(words, 1, advice, &format!("{} {register}, {address}", self.name), "");
            }
            if swapped && self.name == "mov" {
                let advice = "{name} does not reach memory, and `str` does: write `{a}`";
                return self.refuse(words, 1, advice, &format!("str {register}, {address}"), "");
            }
        }
        if i == 0 && !self.name.starts_with("st") && row(READS_FIRST, &self.name).is_none() {
            let advice = "the first operand of {name} is the register its result goes to, and `{a}` is not one";
            return self.refuse(words, i + 1, advice, op, "");
        }
        let number = op.trim_start_matches('#').parse::<f64>().ok().filter(|n| fmov_imm8(*n).is_some());
        if let (true, Some(size)) = (row(FORMS, &self.name).is_some_and(|form| form.contains("d0, d1")), self.ops[0].get(..1)) {
            if number.is_some() && i > 0 && self.name != "fcvt" {
                let spare = (16..32).map(|n| format!("{size}{n}")).find(|name| !self.ops.contains(&name.as_str()));
                let spare = spare.unwrap_or_default();
                let point = if op.contains('.') { "" } else { ".0" };
                let advice = "{name} takes only registers: write `{a}`, then `{b}`";
                let first = format!("fmov {spare}, {}{point}", op.trim_start_matches('#'));
                return self.refuse(words, i + 1, advice, &first, &self.with(i, &spare));
            }
        }
        if words.contains("floating-point") || self.name.starts_with('f') && !self.name.starts_with("fmov") {
            let advice = "{name} takes a floating-point register there, and `{a}` is not one: load the value \
                 into one first";
            return self.refuse(words, i + 1, advice, op, "");
        }
        if self.ops.len() < all {
            return self.wrong_count(words, i + 1, all);
        }
        self.through_register(words, i, x)
    }

    /// A general register where a SIMD&FP one goes.
    fn no_fp_register(&self, i: usize, op: &str) -> Result<(), EmuError> {
        let words = match (i, self.register_words(i)) {
            (0, words) if !words.contains("floating-point") => UNEXPECTED_REGISTER,
            (2, _) if self.name == "fmul" => UNEXPECTED_REGISTER,
            (_, words) => words,
        };
        if let ("scvtf" | "ucvtf", 0, [to, from]) = (self.name.as_str(), i, &self.ops[..]) {
            if self.kind(from) == Kind::Fp {
                let advice = "{name} makes a floating-point number of a whole one: the other way round it is `{a}`";
                return self.refuse(words, i + 1, advice, &format!("fcvtzs {to}, {from}"), "");
            }
        }
        let advice = "`{a}` holds a whole number, and {name} takes a floating-point register there: `scvtf` turns \
             one into the other, as in `scvtf d16, {x}`";
        self.refuse(words, i + 1, advice, op, "")
    }

    /// `mul d0, d0, d1`: an instruction for whole numbers with registers that
    /// hold the other kind.
    fn float_twin(&self) -> Result<(), EmuError> {
        let floats = self.kind(self.ops[0]) == Kind::Fp && self.ops.iter().all(|op| self.kind(op).is_x().is_none());
        let Some(twin) = row(FLOAT_TWINS, &self.name).filter(|_| floats) else { return Ok(()) };
        let words = if self.name == "cmp" { UNEXPECTED_REGISTER } else { self.register_words(0) };
        let advice = "{name} works on whole numbers, and {a} on floating-point ones: write `{b}`";
        self.refuse(words, 1, advice, &format!("`{twin}`"), &format!("{twin} {}", self.ops.join(", ")))
    }

    /// Operand `i` is where a branch goes, or the address adr takes.
    fn label(&self, i: usize) -> Result<(), EmuError> {
        let op = self.ops[i];
        let words = match op.bytes().next() {
            None => "invalid address",
            Some(b'[') if self.kind(op.trim_matches(['[', ']', ' '])).is_x().is_none() => "invalid base register",
            Some(b'[') => "invalid pc-relative address",
            Some(b'=') if i > 0 => "invalid use of \"=immediate\"",
            _ if self.name == "adr" => return Ok(()),
            _ if parse_immediate(op, self.ln).is_ok_and(|n| n % 4 != 0) => "immediate value must be a multiple of 4",
            _ => return Ok(()),
        };
        let name = op.trim_matches(['[', ']', '=', ' ']);
        if self.name.starts_with("adr") && op.starts_with('=') {
            let advice = "only `ldr` takes an `=`: write `{a}`";
            return self.refuse(words, i + 1, advice, &format!("ldr {}, ={name}", self.ops[0]), "");
        }
        if matches!(self.kind(name), Kind::Label) {
            let advice = "{name} takes the name of the line alone: write `{a}`";
            return self.refuse(words, i + 1, advice, &self.with(i, name), "");
        }
        self.refuse(words, i + 1, "{name} takes the name of a line there, and `{a}` is not one", op, "")
    }

    /// A register nobody has, or a name nothing defines where one goes.
    fn no_such_register(&self, words: &str, operand: usize, op: &str) -> Result<(), EmuError> {
        let advice = match op {
            _ if parse_condition_allowing_nv(op, self.ln).is_ok() => "`{a}` is a condition, and a register goes there",
            _ if self.kind(op) == Kind::Unknown => {
                "There is no register called `{a}`. To give one that name, write a line such as \
                 `define({a}, w19)` above"
            }
            "x31" | "w31" | "X31" | "W31" => {
                "There is no register called `{a}`. Write xzr or wzr for the register that is always 0, and sp \
                 for the stack pointer"
            }
            _ if op.starts_with(['x', 'w', 'X', 'W']) => {
                "There is no register called `{a}`. The numbers stop at 30: x0 to x30, or w0 to w30 for 32 bits"
            }
            _ => "There is no register called `{a}`. The numbers of these stop at 31",
        };
        self.refuse(words, operand, advice, op, "")
    }

    /// A number, an address, or what is in memory as operand `i`, which has to
    /// be a register: it goes into one first.
    fn through_register(&self, words: &str, i: usize, x: Option<bool>) -> Result<(), EmuError> {
        let op = self.ops[i];
        if self.kind(op) == Kind::Unknown {
            return self.no_such_register(words, i + 1, op);
        }
        let number = op.trim_start_matches('#');
        // An address is 64 bits.
        let x = x.or_else(|| self.ops.iter().find_map(|op| self.kind(op).is_x())).unwrap_or(self.kind(number) == Kind::Label);
        let spare = if x { "{x}" } else { "{w}" };
        // mov takes 16 bits, and `=` any number or address.
        let fits_mov = self.kind(number) != Kind::Label
            && parse_immediate(number, self.ln).map_or(true, |n| (-0x1_0000..0x1_0000).contains(&n));
        if self.name == "mov" && op.starts_with(['[', '=']) {
            let advice = "{name} copies a register or a number: write `{a}`";
            return self.refuse(words, i + 1, advice, &format!("ldr {}, {op}", self.ops[0]), "");
        }
        let too_big =
            format!("`{number}` is too big for {{name}}, which takes a number up to 4095: write `{{a}}`, then `{{b}}`");
        let (advice, first) = match op.as_bytes() {
            _ if words == OUT_OF_RANGE => (
                too_big.as_str(),
                if fits_mov { format!("mov {spare}, {number}") } else { format!("ldr {spare}, ={number}") },
            ),
            [b'[', ..] => {
                ("only a load, such as `ldr`, reads memory: write `{a}`, then `{b}`", format!("ldr {spare}, {op}"))
            }
            [b'=', ..] => ("only `ldr` takes an `=`: write `{a}`, then `{b}`", format!("ldr {spare}, {op}")),
            _ => (
                "{name} takes a register there, not a number: write `{a}`, then `{b}`",
                if fits_mov { format!("mov {spare}, {number}") } else { format!("ldr {spare}, ={number}") },
            ),
        };
        self.refuse(words, i + 1, advice, &first, &self.with(i, spare))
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

    /// A double beside a float, as `op` is beside the first operand.
    fn one_precision(&self, op: &str) -> Result<(), EmuError> {
        let first = self.ops[0];
        let (a, b) = if first.starts_with(['d', 'D']) { (first, op) } else { (op, first) };
        if !(a.starts_with(['d', 'D']) && b.starts_with(['s', 'S'])) {
            return Ok(()); // one precision, or a half the encoder reads
        }
        let advice = "`{b}` holds a float and `{a}` a double, and {name} works on one kind: `fcvt` turns one into \
             the other, as in `fcvt d1, s1`";
        self.refuse(MISMATCH, 0, advice, a, b)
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
            return self.refuse(words, operand, advice, word, &lower);
        }
        Ok(())
    }

    /// The instructions with one operand at most.
    fn count(&self) -> Result<(), EmuError> {
        let takes = usize::from(self.name != "nop");
        if let Some(text) = self.ops.first().filter(|op| op.starts_with(['/', '#']) && self.name == "ret") {
            return self.refuse(INTEGER_REGISTER, 1, COMMENT, text.trim_start_matches(['/', '#', ' ']), "");
        }
        if let ("ret", [first, more @ ..]) = (self.name.as_str(), &self.ops[..]) {
            // An x register is the address to go to.
            let address = first.split_whitespace().next().unwrap_or_default();
            return match self.kind(first).is_x() {
                None if self.kind(address).is_x() == Some(true) => self.over(0, 1, 1, 'x'),
                None => self.no_value(INTEGER_REGISTER, 1),
                _ if !more.is_empty() => self.no_value(TRAILING, 1),
                Some(false) => self.no_value(MISMATCH, 0),
                Some(true) => Ok(()),
            };
        }
        if self.ops.len() > takes {
            let advice = "{name} takes {a}: end the line there";
            return self.refuse(TRAILING, takes, advice, if takes == 0 { "no operand" } else { "one operand" }, "");
        }
        if self.name == "svc" && !self.ops.is_empty() {
            return self.over(0, 1, 1, '.');
        }
        if self.name == "svc" {
            return self.refuse("missing immediate expression", 1, "write `svc 0`", "", "");
        }
        Ok(())
    }

    /// `ret w0`, as C returns a value.
    fn no_value(&self, words: &str, operand: usize) -> Result<(), EmuError> {
        let value = self.ops[0].trim_matches(['(', ')', ' ']);
        let advice = match self.kind(value) {
            _ if matches!(value, "w0" | "x0") => "`{a}` does not go after {name}: what is in w0 is what a function gives back",
            Kind::Gpr { x: false } | Kind::Value => "`{a}` does not go after {name}: a function gives back what is in w0, so put \
                 it there first, with `mov w0, {a}`",
            _ => "`{a}` does not go after {name}: a function gives back what is in w0",
        };
        self.refuse(words, operand, advice, value, "")
    }

    /// `:lo12:label`, the low half of an address, goes in an add and in a
    /// load or store with a plain offset, and nowhere else.
    fn low12(&self) -> Result<(), EmuError> {
        if let Some((i, label)) = self.ops.iter().enumerate().find_map(|(i, op)| Some((i, nearly_low12(op)?))) {
            let words = if self.ops[i].starts_with(':') { "unknown relocation modifier" } else { TRAILING };
            let advice = "`:lo12:` has a colon on both sides: write `{a}`";
            return self.refuse(words, i + 1, advice, &self.with(i, &format!(":lo12:{label}")), "");
        }
        let Some(at) = self.ops.iter().position(|op| op.contains(":lo12:")) else {
            return Ok(());
        };
        let mut operand = at + 1;
        let words = match self.name.as_str() {
            _ if at > 0 && self.ops[at - 1].starts_with('[') => {
                operand = at;
                "invalid expression in the address"
            }
            "adr" | "adrp" => {
                let label = self.ops[at].replace(":lo12:", "");
                let advice = "{name} takes the name alone, and the `add` after it the `:lo12:`: write `{a}`";
                let words = "this relocation modifier is not allowed on this instruction";
                return self.refuse(words, at + 1, advice, &self.with(at, label.trim()), "");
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

    /// The walk over `SLOTS`. As in GNU as, an operand that is missing or of the
    /// wrong kind is named first, whatever the widths; only then do the widths
    /// have to fit.
    fn slots(&self, slots: &str) -> Result<(), EmuError> {
        let all = slots.trim_end_matches(['o', '*']).len();
        // The first register of a `z` or `s` slot, which the others must match.
        let mut one_width: Option<&str> = None;
        let mut wrong_width: Option<(&str, Option<&str>)> = None;
        for (i, slot) in slots.chars().enumerate() {
            let Some(op) = self.ops.get(i) else {
                if i < all {
                    return self.missing(i, all);
                }
                break;
            };
            if slot == '*' {
                let moves = matches!(self.name.as_str(), "movz" | "movk" | "movn");
                if moves && self.kind(op) == Kind::Unknown && !is_modifier(op, true) {
                    let advice = "after its number {name} takes only a shift, as in `{a}`";
                    return self.refuse(NO_SHIFT, i, advice, &self.with(i, "lsl 16"), "");
                }
                break;
            }
            if slot == 'm' {
                self.brackets(i)?;
            }
            self.over(i, all, slots.trim_end_matches('*').len(), slot)?;
            if slot == 'm' {
                if self.address(i)? {
                    continue;
                }
                return Ok(());
            }
            if slot == 'l' {
                self.label(i)?;
                continue;
            }
            let kind = self.kind(op);
            match (slot, kind) {
                ('n', Kind::Label) if self.ops.len() < all => return self.wrong_count(NOT_CONSTANT, i + 1, all),
                ('n' | 'o' | 's', Kind::Label) => return self.refuse(NOT_CONSTANT, i + 1, NO_LABEL, op, ""),
                ('n' | 'o' | 's', Kind::Later) => return self.refuse(NOT_CONSTANT, i + 1, NOT_YET, op, ""),
                ('n' | 'o' | 's', Kind::Unknown | Kind::NoSuch) => {
                    return self.refuse(NOT_CONSTANT, i + 1, NO_NAME, &self.unknown(op), "");
                }
                ('s', Kind::Sp { .. }) => return self.refuse(NOT_CONSTANT, i + 1, NO_SP, "", ""),
                ('n' | 'o' | 's', Kind::Other) if op.starts_with(['[', '=']) => {
                    if slot == 's' {
                        return self.through_register(NOT_CONSTANT, i, None);
                    }
                    let advice = "{name} takes a plain number there, and `{a}` is not one";
                    return self.refuse(NOT_CONSTANT, i + 1, advice, op, "");
                }
                ('i', Kind::Other) => {
                    self.not_a_value(i, true)?;
                    continue;
                }
                ('i', Kind::NoSuch) => return self.no_such_register(&undefined(op), 0, op),
                ('z' | 'a' | 'x' | 'w' | 'r' | 'f' | 'g' | 'v', _) if self.is_stray(op, kind) => {
                    let x = match slot {
                        'x' => Some(true),
                        'w' => Some(false),
                        _ => None,
                    };
                    return self.no_register(i, all, x);
                }
                ('c', _) if parse_condition_allowing_nv(op, self.ln).is_err() => {
                    let advice = "`{a}` is not a condition: write eq, ne, lt, le, gt or ge, or for unsigned \
                         numbers lo, ls, hi or hs";
                    return self.refuse("invalid condition", i + 1, advice, op, "");
                }
                // ins writes one lane, dup a whole register.
                ('v', Kind::Sp { .. })
                    if parse_vec_operand(self.ops[0])
                        .is_some_and(|to| to.lane.is_some() == (self.name == "ins")) =>
                {
                    return self.refuse(INTEGER_OR_VECTOR, i + 1, NO_SP, "", "");
                }
                // scvtf's first operand is an s or d register, and a pair is two
                // registers of one kind: anything else is another form.
                ('r', _)
                    if i == 1
                        && (self.kind(self.ops[0]) == Kind::Fp) != (slots.starts_with('g') || kind == Kind::Fp) =>
                {
                    return Ok(());
                }
                ('r', Kind::Sp { .. }) if i == 0 || slots.starts_with('g') => {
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
                ('f', Kind::Fp) => {
                    self.one_precision(op)?;
                    continue;
                }
                ('f' | 'g', Kind::Gpr { .. } | Kind::Zero { .. } | Kind::Sp { .. }) => {
                    return self.no_fp_register(i, op);
                }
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
                _ => self.kind(one_width.get_or_insert(op)).is_x() == Some(x),
            };
            if !fits && wrong_width.is_none() {
                wrong_width = Some((op, one_width));
            }
        }
        if self.ops.len() > slots.len() && !slots.contains(['*', 'm', '.', 'v', 'o']) {
            if self.name == "bl" {
                return self.refuse(TRAILING, all, NO_ARGUMENTS, "", &self.ops[all..].join(", "));
            }
            if let ("l", [a, b, to]) = (slots, &self.ops[..]) {
                let advice = "{name} goes by the last comparison: write `{a}`, then `{b}`";
                return self.refuse(TRAILING, all, advice, &format!("cmp {a}, {b}"), &format!("{} {to}", self.name));
            }
            if let ("cbz" | "cbnz", [a, zero, to]) = (self.name.as_str(), &self.ops[..]) {
                if self.kind(zero).is_zero() || parse_immediate(zero, self.ln).is_ok_and(|n| n == 0) {
                    let advice = "{name} compares with 0 by itself: write `{a}`";
                    return self.refuse(TRAILING, all, advice, &format!("{} {a}, {to}", self.name), "");
                }
                let branch = if self.name == "cbz" { "b.eq" } else { "b.ne" };
                let advice = "{name} compares with 0 and nothing else: write `{a}`, then `{b}`";
                return self.refuse(TRAILING, all, advice, &format!("cmp {a}, {zero}"), &format!("{branch} {to}"));
            }
            return self.wrong_count(TRAILING, all, all);
        }
        // From one floating-point register to another, both hold the same width.
        if let (true, [a, b, ..]) = (slots.contains('g') && slots != "gg", &self.ops[..]) {
            let width = |op: &str| op.as_bytes()[0].to_ascii_lowercase();
            if self.kind(a) == Kind::Fp && self.kind(b) == Kind::Fp && width(a) != width(b) {
                let advice = "`{a}` and `{b}` are of two widths, and {name} between two of these registers takes one: \
                     write two d or two s registers";
                return self.refuse(MISMATCH, 0, advice, a, b);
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
                if let ("xw", [to, from], Some(true)) = (slots, &self.ops[..], self.ops.get(1).and_then(|op| self.kind(op).is_x())) {
                    if self.kind(to).is_x() == Some(false) {
                        let advice = "{name} widens a w register into an x one, and the x one comes first, as in `{a}`";
                        return self.refuse(MISMATCH, 0, advice, &format!("{} {from}, {to}", self.name), "");
                    }
                }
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
        if let Some(value) = op.strip_prefix('=').filter(|_| self.name == "ldrsw" || to.starts_with(['q', 'Q'])) {
            let message = format!(
                "the playground reads `=` only after ldr and an x, w, s or d register: write `ldr {0}, ={value}`, then \
                 `{1} {to}, [{0}]`",
                spare_register(&self.ops, true),
                self.name
            );
            return asm_err(self.ln, &message);
        }
        if self.kind(to) == Kind::Fp && to.starts_with(['b', 'h', 'B', 'H']) {
            let advice = "ldr takes a label only with an x, w, s, d or q register: write `ldr {x}, ={b}`, \
                 then `ldr {a}, [{x}]`";
            self.refuse(MISMATCH, 0, advice, to, op.trim_start_matches(['=', ' ']))?;
        }
        let (kind, more) = (self.kind(op), self.ops.len() > 2);
        if op == "=" {
            return self.refuse("invalid address", 2, "a name or a number goes after the `=`, as in `ldr {x}, =label`", "", "").map(|()| false);
        }
        let advice = "the address is missing: it goes in brackets, as in `[x1]`";
        let words = match kind {
            _ if op == "#" => "invalid address",
            _ if more && !op.starts_with('=') => TRAILING,
            // GNU as takes it for a label, which ld does not find.
            Kind::Fp | Kind::NoSuch => return asm_err(self.ln, &format!("undefined reference to `{op}'\n{advice}")),
            Kind::Value if parse_immediate(op, self.ln).is_ok_and(|n| n % 4 != 0) => "immediate value must be a multiple of 4",
            _ if op.contains('.') && kind == Kind::Value || is_modifier(op, true) => TRAILING,
            Kind::Value => "",
            _ => return Ok(false),
        };
        if self.name == "ldr" && self.kind(to).is_x().is_some() && kind == Kind::Value && !more && !op.contains('.') {
            let advice = "`{a}` is a number and no address: write `{b}` to put it in the register";
            let number = op.trim_start_matches('#');
            return self.refuse(words, 2, advice, op, &format!("ldr {to}, ={number}")).map(|()| false);
        }
        self.refuse(words, 2, advice, "", "").map(|()| false)
    }

    /// Refuse the address from operand `i` on when a bracket of it is missing,
    /// is one too many or of another kind, or has the `!` inside. The advice
    /// says what to write where the line can only mean one address, and gives
    /// both where a number could move the base or not.
    fn brackets(&self, i: usize) -> Result<(), EmuError> {
        let op = self.ops[i].trim_end_matches(['!', ' ']);
        let twice = (op.starts_with("[[") || op.ends_with("]]")) && op.matches(['[', ']']).count() < 5;
        if op.starts_with('[') && op.ends_with(']') && !twice && !op.contains('!') {
            return Ok(());
        }
        let text = self.ops[i..].join(", ");
        let open = text.starts_with('[');
        let is_register = |name: &str| self.kind(name).is_x().is_some();
        let line = |address: &str| format!("{} {}, {address}", self.name, self.ops[..i].join(", "));
        let loads_label = matches!(self.name.as_str(), "ldr" | "ldrsw") && i == 1;
        let words = if loads_label { TRAILING } else { NO_ADDRESS };
        if twice {
            let right = line(&text.replace("]]", "]").replace("[[", "[").replace(", [", ", "));
            let advice = "one bracket is enough: write `{a}`";
            let inner = op.rsplit_once(", [").map(|(before, inner)| (before.contains(','), inner.trim_end_matches([']', ' '])));
            return match inner {
                Some((false, index)) if is_register(index) => self.refuse(&undefined(index), 0, advice, &right, ""),
                Some((true, _)) => self.refuse("shift expression expected", i + 1, ONLY_A_SHIFT, "", ""),
                _ if text.starts_with("[[") => self.refuse("expected a base register", i + 1, advice, &right, ""),
                _ => self.refuse(TRAILING, i + 1, advice, &right, ""),
            };
        }
        // `x_s[fp]` and `fp[x_s]`, as C writes the element of an array.
        if let Some((a, b)) = text.strip_suffix(']').and_then(|text| text.split_once('[')) {
            let (a, b) = (a.trim(), b.trim());
            let address = if is_register(a) { format!("[{a}, {b}]") } else { format!("[{b}, {a}]") };
            if !a.is_empty() && a.chars().all(is_word) && is_register(a) != is_register(b) {
                return self.refuse(words, i + 1, "the whole address goes in the brackets: write `{a}`", &line(&address), "");
            }
        }
        if !open && self.ops.get(i + 1).is_some_and(|next| next.starts_with('[')) {
            return self.wrong_count(words, i + 1, i + 1);
        }
        let body = text.trim_start_matches(['[', '(', '{', ' ']);
        let base = body.split(|c| !is_word(c)).next().unwrap_or_default();
        if !is_register(base) {
            return Ok(()); // a label, or a mistake in the base, which comes first
        }
        let bang = if body.contains('!') { "!" } else { "" };
        let body = body.replace('!', "");
        // The bracket that closes it is the first one that closes no other.
        let mut depth = 0;
        let close = body.char_indices().find(|(_, c)| {
            depth += i32::from(matches!(c, '[' | '(' | '{')) - i32::from(matches!(c, ']' | ')' | '}'));
            depth < 0
        });
        let (inside, after) = close.map_or((body.as_str(), ""), |(at, _)| (&body[..at], body[at + 1..].trim()));
        let inside = inside.trim();
        let index = inside.split_once(',').map(|(_, index)| index.trim());
        let wrong = match (open, close.is_some(), bang) {
            (true, true, "!") => "the `!` goes after the `]`",
            (true, false, "!") => "the `]` goes before the `!`",
            (true, false, _) => "the address is not closed",
            _ if text.contains(']') => "the address has no opening bracket",
            _ => "an address goes in square brackets",
        };
        // More than one number, or a register, stands inside the brackets.
        let inner = index.is_some_and(|index| is_register(index) || index.contains(','));
        let (advice, a, b) = match index {
            _ if close.is_some() && after.is_empty() => ("write `{a}`", line(&format!("[{inside}]{bang}")), ""),
            None if after.starts_with(',') && bang.is_empty() => ("write `{a}`", line(&format!("[{inside}]{after}")), ""),
            _ if close.is_some() => return Ok(()),
            None => ("`[{a}]`, or `[{a}, 16]` with a number to add", base.to_string(), ""),
            Some("") => ("a number and a `]` go after its comma, as in `[{a}, 16]`", base.to_string(), ""),
            Some(index) if index.ends_with(',') => match self.kind(index.trim_end_matches([',', ' '])).is_x() {
                Some(true) => ("a shift and a `]` go after its last comma, as in `[x1, x2, lsl 3]`", String::new(), ""),
                Some(false) => ("`sxtw` and a `]` go after its last comma, as in `[x1, w2, sxtw 2]`", String::new(), ""),
                None => ("a `]` goes where its last comma is, as in `[{a}, 16]`", base.to_string(), ""),
            },
            Some(index) if index.ends_with("lsl") => {
                ("a number and a `]` go after its `lsl`, as in `[x1, x2, lsl 3]`", String::new(), "")
            }
            Some(_) if inner || !bang.is_empty() => ("write `{a}`", line(&format!("[{inside}]{bang}")), ""),
            Some(number) if self.kind(base).is_sp() && self.name.starts_with("st") => (MOVES_FIRST, base.to_string(), number),
            Some(number) => (TWO_PLACES, base.to_string(), number),
        };
        // GNU as reads an expression from a `(`, and a `!` inside the brackets
        // as an operator: what it says then hangs on what stands round it.
        let words = match text.as_bytes()[0] {
            b'(' => "",
            b'{' => "invalid address",
            b'[' if close.is_some() && !bang.is_empty() => "",
            b'[' if index.is_some_and(|index| index.is_empty() || index.starts_with(',')) => "invalid expression in the address",
            b'[' if index.is_some_and(|index| index.ends_with("lsl")) => "missing shift amount",
            b'[' if index.is_some_and(|index| index.ends_with(',') && is_register(index.trim_end_matches([',', ' ']))) => {
                "shift expression expected"
            }
            b'[' if index.is_some_and(|index| self.kind(index).is_x() == Some(false)) => "invalid use of 32-bit register offset",
            b'[' => NO_BRACKET,
            // One register alone, which `no_brackets` words.
            _ if loads_label && close.is_none() && self.ops.len() == i + 1 => return Ok(()),
            _ => words,
        };
        let advice = format!("{wrong}: {advice}");
        self.refuse(words, i + 1, &advice, &a, b)
    }

    /// `[base, index]` in operand `i`: the base is an x register or sp, and
    /// the index is never sp. `false` when the address has another mistake,
    /// which GNU as names before the widths and the encoder names here.
    fn address(&self, i: usize) -> Result<bool, EmuError> {
        let op = self.ops[i].trim();
        let Some(inside) = op.strip_prefix('[') else {
            let loads_label = matches!(self.name.as_str(), "ldr" | "ldrsw") && i == 1;
            if op.contains(']') {
                let words = if loads_label { TRAILING } else { NO_ADDRESS };
                let advice = "the address has no opening bracket: a `[` goes before its register";
                return self.refuse(words, i + 1, advice, "", "").map(|()| false);
            }
            if loads_label {
                return self.no_brackets(op);
            }
            let advice =
                "an address goes in a register, and the register in brackets: `ldr {x}, =label` first, then `[{x}]`";
            let words = if op == "#" { "invalid address" } else { NO_ADDRESS };
            return self.refuse(words, i + 1, advice, op, "").map(|()| false);
        };
        let operand = i + 1;
        let mut parts = inside.split(']').next().unwrap_or_default().split(',').map(str::trim);
        let base = parts.next().unwrap_or_default();
        let register = base.split(|c| !is_word(c) || c == '.').next().unwrap_or_default();
        let more: String = base[register.len()..].split_whitespace().collect();
        if !more.is_empty() && self.kind(register).is_x().is_some() {
            let number = more.trim_start_matches(['+', ':', '.', ';']);
            let number = number.strip_prefix('-').filter(|rest| rest.starts_with('-')).unwrap_or(number);
            let right = self.with(i, &op.replacen(base, &format!("{register}, {number}"), 1));
            self.refuse(NO_BRACKET, operand, NO_COMMA_YET, register, &right)?;
        }
        match self.kind(base) {
            Kind::Zero { .. } => {
                let advice = "`{a}` always holds 0, so no address starts from it: put the address in \
                     an x register first, as in `ldr {x}, =label`";
                self.refuse("invalid base register", operand, advice, base, "")?;
            }
            Kind::Gpr { x: false } | Kind::Sp { x: false } => {
                let advice = "an address is 64 bits, so its base is an x register or sp: write \
                     `{b}`, not `{a}`";
                let right = self.ops[i].replacen(base, &self.other_width(base), 1);
                self.refuse("expected a 64-bit base register", operand, advice, self.ops[i], &right)?;
            }
            Kind::Gpr { .. } | Kind::Sp { .. } => {}
            Kind::NoSuch | Kind::Unknown => self.no_such_register("invalid base register", operand, base)?,
            Kind::Label | Kind::Later | Kind::Value | Kind::Other => {
                let named = base.starts_with(|c: char| c.is_ascii_alphabetic() || matches!(c, '_' | '.'));
                let words = if named { "invalid base register" } else { "expected a base register" };
                let advice = "a register goes first in the brackets, with the address in it: `ldr {x}, =label` \
                     puts one there";
                self.refuse(words, operand, advice, "", "")?;
            }
            Kind::Fp => return Ok(false),
        }
        if !op.contains(']') {
            self.refuse(NO_BRACKET, operand, "the address is not closed: a `]` goes at its end", "", "")?;
        }
        let index = parts.next().unwrap_or_default();
        // `[fp,, x_s]`
        if index.is_empty() && op.contains(',') {
            let kept = |part: &&str| !part.trim().is_empty();
            let one_each = op.split(',').filter(kept).map(str::trim).collect::<Vec<_>>().join(", ");
            let right = self.with(i, &one_each);
            self.refuse("invalid expression in the address", operand, "one comma goes between two operands: write `{a}`", &right, "")?;
        }
        // `[x20, w19 sxtw 2]`: GNU as has read the register by then.
        if let Some((register, shift)) = index.split_once(' ').map(|(register, shift)| (register, shift.trim())) {
            let x = self.kind(register).is_x().filter(|_| i == 1 && is_modifier(shift, true));
            if let Some(x) = x {
                let words = if x { NO_BRACKET } else { "invalid use of 32-bit register offset" };
                let right = self.with(i, &op.replacen(index, &format!("{register}, {shift}"), 1));
                self.refuse(words, operand, NO_COMMA_YET, register, &right)?;
            }
        }
        // A pair takes no index at all, which its encoder says.
        if i == 1 && self.kind(index).is_sp() {
            let advice = "sp can be the base of an address, not its index: write it first, as in \
                 `[sp, x1]`";
            self.refuse("invalid offset register", operand, advice, "", "")?;
        }
        let after = self.ops.get(i + 1).copied().unwrap_or_default();
        if let Some(number) = after.strip_suffix(']').filter(|number| !number.contains('[') && index.is_empty()) {
            let advice = format!("one `]` is too many: {TWO_PLACES}");
            self.refuse(TRAILING, operand, &advice, base, number.trim())?;
        }
        if !index.is_empty() && !after.is_empty() && op.ends_with(']') {
            let advice = format!("the number goes in one place: {TWO_PLACES}");
            self.refuse("cannot combine pre- and post-indexing", operand, &advice, base, after)?;
        }
        if index.is_empty() && op.ends_with("]!") {
            let advice = "the `!` moves `{a}` by the number in the brackets, and there is none: write one, as in \
                 `[{a}, 16]!`, or leave out the `!`";
            self.refuse("missing offset in the pre-indexed address", operand, advice, base, "")?;
        }
        if index == "#" || index.starts_with('=') {
            let advice = "a number or a register goes after the comma of an address, and `{a}` is neither";
            self.refuse("invalid expression in the address", operand, advice, index, "")?;
        }
        let more = parts.next();
        let shift = more.unwrap_or_default();
        if self.kind(index) == Kind::Unknown && is_modifier(shift, true) {
            self.no_such_register(NO_BRACKET, operand, index)?;
        }
        if i == 1 && more.is_some() && self.kind(index).is_x().is_some() && !is_modifier(shift, true) {
            let is_word = shift.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_');
            let words = if is_word { NO_SHIFT } else { "shift expression expected" };
            self.refuse(words, operand, ONLY_A_SHIFT, "", "")?;
        }
        let by_register = [index, after].iter().any(|op| looks_like_register(op) || self.kind(op).is_sp());
        if !by_register {
            return Ok(true);
        }
        if let (1, Some(x), true) = (i, self.kind(index).is_x(), after.is_empty()) {
            self.index(op, base, index, x, shift)?;
        }
        Ok(i == 1 && parse_addressing_mode(&self.ops[i..].join(","), self.ln).is_ok())
    }

    /// `[base, index, shift]`: a w index says how it is widened, and an x one
    /// is as wide as an address already.
    fn index(&self, op: &str, base: &str, index: &str, x: bool, shift: &str) -> Result<(), EmuError> {
        let (keyword, amount) = split_keyword(shift);
        let widens = matches!(keyword.to_ascii_lowercase().as_str(), "sxtw" | "uxtw");
        if x != widens || !is_modifier(shift, true) && !shift.is_empty() {
            return Ok(());
        }
        let bang = if op.ends_with('!') { "!" } else { "" };
        if x {
            let plain = if amount.is_empty() { String::new() } else { format!(", lsl {amount}") };
            let right = format!("[{base}, {index}{plain}]{bang}");
            let other = op.replacen(index, &self.other_width(index), 1);
            let advice = format!(
                "`{index}` is 64 bits, as an address is, and is not widened: it goes as `{{a}}`, and its w register as `{{b}}`"
            );
            return self.refuse("invalid use of 64-bit register offset", 2, &advice, &right, &other);
        }
        let right = format!("[{base}, {index}, {}]{bang}", format!("sxtw {amount}").trim_end());
        let advice = "`{a}` is 32 bits and an address is 64, so say how to widen it: `{b}`, or uxtw in place of sxtw if it is \
             never below 0";
        self.refuse("invalid use of 32-bit register offset", 2, advice, index, &right)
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
        // A number takes `lsl 12` at most.
        let shifted = is_modifier(modifier, true) && (extend || !amount.is_empty());
        let shifted = shifted && sp_form && (rd_x == rn_x || rm != Kind::Value);
        if shifted && keyword != "lsl" {
            self.before_shift("only 'LSL' shift is permitted", last, rd_x)?;
        } else if shifted && parse_immediate(amount, self.ln).is_ok_and(|n| n != 0 && n != 12) {
            self.before_shift("shift amount must be 0 or 12", last, rd_x)?;
        }
        if matches!(rm, Kind::Other | Kind::NoSuch) {
            self.not_a_value(last - 1, rd_x)?;
        }
        if rm == Kind::Value && register.contains('.') && !negate {
            self.not_a_value(last - 1, rd_x)?;
        }
        if rm.is_number() {
            return if negate {
                self.through_register(NUMBER_FOR_REGISTER, last - 1, Some(rd_x))
            } else if !sp_form {
                self.refuse(NUMBER_FOR_REGISTER, last, NO_ZERO, zero, "")
            } else if rd_x != rn_x && (modifier.is_empty() || keyword == "lsl") {
                self.mixed(to, source)
            } else if modifier.is_empty()
                && parse_immediate(register, self.ln)
                    .is_ok_and(|n| n.unsigned_abs() > 4095 && (n % 4096 != 0 || n.unsigned_abs() > 0xFF_F000))
            {
                self.through_register(OUT_OF_RANGE, last - 1, Some(rd_x))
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
                "{name} takes lsl, lsr or asr after its register, not an extend: widen the register \
                 on a line of its own first, as in `sxtw {x}, w1`, and use {x}"
            } else {
                NO_ZERO
            };
            return self.refuse(NO_EXTEND, last, advice, zero, "");
        }
        if !modifier.is_empty() && !is_modifier(modifier, true) {
            return self.no_shift(last, !negate); // GNU as names the widths last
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
            "" if self.ops.len() > last => REGISTER_FOR_NUMBER,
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

    /// Operand `last` stands before a shift that no number takes. A name
    /// nothing defines was to be a register there.
    fn before_shift(&self, words: &str, last: usize, x: bool) -> Result<(), EmuError> {
        let op = self.ops[last - 1];
        match self.kind(op) {
            Kind::Unknown | Kind::NoSuch => self.no_such_register(words, last, op),
            Kind::Other if op.starts_with('[') => self.through_register(words, last - 1, Some(x)),
            Kind::Value if op != "#" && !op.contains('.') => {
                self.refuse(words, last, "{name} takes no such shift after a number: write the number it comes to", "", "")
            }
            _ => Ok(()),
        }
    }

    /// What follows the last register, operand `last`, is no shift. GNU as reads
    /// that register as a number in an instruction that `takes_number`.
    fn no_shift(&self, last: usize, takes_number: bool) -> Result<(), EmuError> {
        let after = self.ops[last];
        let words = match self.kind(after) {
            _ if takes_number => REGISTER_FOR_NUMBER,
            Kind::Value => "shift expression expected",
            _ => NO_SHIFT,
        };
        let advice = "after `{a}` only a shift can follow, such as lsl 2, and `{b}` is not one";
        self.refuse(words, last, advice, self.ops[last - 1], after)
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
                self.through_register(NUMBER_FOR_REGISTER, last - 1, Some(rd_x))
            };
        }
        if number_form && (rm.is_sp() || (rd.is_sp() && rm.is_x().is_some())) {
            return self.refuse(REGISTER_FOR_NUMBER, last, NO_SP, "", "");
        }
        if rm.is_sp() {
            return self.no_sp(last);
        }
        let modifier = self.ops.get(last);
        if modifier.is_some_and(|m| is_modifier(m, true)) {
            let words = if sets_flags { NUMBER_FOR_REGISTER } else { "unexpected shift operator" };
            self.before_shift(words, last, rd_x)?;
        }
        if matches!(rm, Kind::Other | Kind::NoSuch) {
            self.not_a_value(last - 1, rd_x)?;
        }
        if rm.is_x().is_some() && modifier.is_some_and(|m| !is_modifier(m, true)) {
            return self.no_shift(last, matches!(self.name.as_str(), "and" | "orr" | "eor" | "bic"));
        }
        // A shift beside a number, and an extend beside a register, are the
        // encoder's to refuse, and so is a register of another kind.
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
        if rm == Kind::Label && !self.is_mask(register, rd_x) {
            return self.refuse(LOGICAL_LABEL, 0, NO_LABEL, register, "");
        }
        Ok(())
    }

    /// What is in memory, or an `=`, as operand `i`, where a register or a
    /// number goes. GNU as takes the brackets of `[x1]` for parentheses.
    fn not_a_value(&self, i: usize, x: bool) -> Result<(), EmuError> {
        let op = self.ops[i];
        let register_only = row(NO_REGISTER, &format!("{}{}", self.name, i + 1)).filter(|w| *w == NUMBER_FOR_REGISTER);
        if self.kind(op) == Kind::NoSuch {
            let operand = if register_only.is_some() { i + 1 } else { 0 };
            return self.no_such_register(register_only.unwrap_or(&undefined(op)), operand, op);
        }
        let inside = op.strip_prefix('[').and_then(|op| op.strip_suffix(']'));
        if let Some(text) = op.strip_prefix('"').and_then(|op| op.strip_suffix('"')) {
            // GNU as reads it as a name.
            let words = undefined(text);
            if text.len() == 1 && text != "'" {
                let advice = "a character goes in single quotes: write `{a}`";
                return self.refuse(&words, 0, advice, &self.with(i, &format!("'{text}'")), "");
            }
            let advice = "text goes in .data, as in `msg: .string {a}`, and its address in a register: `ldr {x}, =msg`";
            let advice = advice.replace("{a}", op).replace("{x}", &spare_register(&self.ops, true));
            return asm_err(self.ln, &if text.contains('\\') { advice } else { format!("{words}\n{advice}") });
        }
        if op.contains('.') && op.trim_start_matches('#').parse::<f64>().is_ok() {
            let advice = "{name} takes whole numbers, and `{a}` has a point: it goes in a d or an s register, as in \
                 `fmov d16, {a}`";
            return self.refuse(TRAILING, i + 1, advice, op, "");
        }
        if op == "#" {
            return self.refuse("bad expression", i + 1, "a number goes right after the `#`", "", "");
        }
        if self.name == "mov" && self.kind(op) == Kind::Fp {
            let advice = "`{a}` is a floating-point register: `fcvtzs {b}, {a}` turns its value into a whole number";
            return self.refuse(&undefined(op), 0, advice, op, self.ops[0]);
        }
        let words = match inside {
            None if !op.starts_with(['=', '[']) => return Ok(()),
            Some(name) if register_only.is_none() && self.kind(name).is_x().is_some() => undefined(name),
            _ if matches!(self.name.as_str(), "tst" | "ands") => NUMBER_FOR_REGISTER.to_string(),
            _ => register_only.unwrap_or("bad expression").to_string(),
        };
        if self.name.starts_with("mov") && self.name != "mov" {
            return self.refuse(&words, i + 1, "{name} takes a number there, and `{a}` is not one", op, "");
        }
        self.through_register(&words, i, Some(x))
    }

    fn mov(&self) -> Result<(), EmuError> {
        let [to, from] = self.ops[..] else {
            return self.mov_shifted();
        };
        let (rd, rm) = (self.kind(to), self.kind(from));
        if let Some(x) = rd.is_x().filter(|_| match rm {
            Kind::Value => from == "#" || from.contains('.'),
            _ => matches!(rm, Kind::Other | Kind::NoSuch | Kind::Fp),
        }) {
            self.not_a_value(1, x)?;
        }
        let lane = parse_vec_operand(from);
        if rd == Kind::Fp && lane.is_none() {
            let advice = if rm.is_x().is_some() {
                "`{b}` holds a whole number and `{a}` is a floating-point register: write `scvtf {a}, {b}`"
            } else {
                "`fmov` is the mov of floating-point registers: write `fmov {a}, {b}`"
            };
            return self.refuse("expected an Advanced SIMD vector register", 2, advice, to, from);
        }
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
            let words = if from == "#" || from.starts_with('=') { "bad expression" } else { TRAILING };
            return self.refuse(if extended { NO_EXTEND } else { words }, 2, advice, "", "");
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
        if rd.is_x().is_some() && self.is_stray(from, rm) && !compare {
            return self.no_register(1, 2, None);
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
        if rd == Kind::Fp && from.starts_with(['[', '=']) {
            let (words, advice) = if compare {
                (TRAILING, "{name} compares registers: load the value into one first, with `ldr d16, {b}`")
            } else {
                (NOT_FLOAT, "{name} copies a register or a small number: to load a value, write `ldr {a}, {b}`")
            };
            return self.refuse(words, 2, advice, to, from);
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
            let value = number.parse::<f64>().ok().filter(|n| !compare && fmov_imm8(*n).is_none());
            if value == Some(0.0) && rd == Kind::Fp && !to.starts_with(['h', 'H']) {
                let zero = if to.starts_with(['s', 'S']) { "wzr" } else { "xzr" };
                let advice = "fmov has no form for the number 0: write `fmov {a}, {b}`, from the register that is always 0";
                return self.refuse(NOT_FLOAT, 2, advice, to, zero);
            }
            if value.is_some() && rd == Kind::Fp && !from.contains("0x") {
                let advice = "fmov holds only a few numbers, such as 0.5, 1.0, 2.5 and 31.0. Put any other in \
                     .data, as in `num: {b} {a}`, and load it with ldr";
                let size = if to.starts_with(['s', 'S']) { ".float" } else { ".double" };
                return self.refuse(NOT_FLOAT, 2, advice, from.trim_start_matches('#'), size);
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
