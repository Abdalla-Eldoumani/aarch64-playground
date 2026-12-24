//! Constant expressions for the parser and the linker. The operators bind as
//! in GAS, not as in C, tightest first:
//!
//! ```text
//! -  ~  !              before a value
//! *  /  %  <<  >>
//! |  ^  &  !           `a ! b` is `a | ~b`
//! +  -
//! ==  <>  !=  <  <=  >=  >     -1 when it holds
//! &&                   1 when it holds
//! ||                   1 when it holds
//! ```
//!
//! So `1<<2+3` is 7 and `8 + 12 & 4` is 12. A shift by 64 or more gives 0,
//! and a division by zero divides by one, where GAS warns and does the same.
//!
//! An unknown symbol is an error rather than a guess, so the linker can
//! retry it once every label is placed. A float is refused: only data
//! directives such as `.double` take one.

use std::cell::RefCell;
use std::collections::HashMap;

use super::lexer::{Token, TokenKind};
use super::sections::SectionKind;
use crate::errors::EmuError;

/// Nesting ceiling for parentheses and stacked unary operators. The
/// grammar recurses up to 9 stack frames per level, and a wasm stack overflow
/// is unrecoverable (the trap skips wasm-bindgen's borrow-guard Drop and
/// every later call fails on the stuck borrow flag), so depth is counted
/// and refused long before the stack is at risk. Real course expressions
/// nest two or three levels.
const MAX_EXPR_DEPTH: usize = 128;

/// A number with 0, or an address with the start of its section. Two labels
/// of one section are a number apart. A label of another section less one of
/// the code is neither: it has the difference of the two starts, which is
/// below every section's.
pub type Placed = (i64, i64);

const CODE: i64 = crate::layout::CODE_BASE as i64;

/// Where the numbers of the objects of `names` start, in the place of a
/// section: a value that a line reads before it has one.
pub const OBJECT: i64 = i64::MIN;

pub fn is_object(base: i64) -> bool {
    base < i64::MIN / 2
}

/// What an operator comes to with an object on one side at least. One with a
/// single side has it on the right.
type OnObjects<'a> = &'a dyn Fn(&'static str, Option<Placed>, Placed) -> Placed;

/// Whether a sum is a label of another section, or a number, less a label
/// of the code. GAS adds a number to one and does nothing else with it.
fn is_apart(base: i64) -> bool {
    base != 0 && base < CODE
}

/// Whether a sum is a name GAS has no value for yet, which `right_operand`
/// gives a section of its own, from the top of the numbers down.
fn is_unknown(base: i64) -> bool {
    base > i64::MAX / 2
}

/// Evaluate a token slice as an integer expression in which every name is
/// a number.
pub fn evaluate(
    tokens: &[Token],
    resolve: &dyn Fn(&str) -> Option<i64>,
    here: i64,
    line: usize,
) -> Result<i64, EmuError> {
    evaluate_placed(tokens, &|name| resolve(name).map(|n| (n, 0)), (here, 0), line).map(|(n, _)| n)
}

/// Evaluate one that can name addresses, and refuse arithmetic on them that
/// GAS has no answer for. Those refusals have `{x}` for a register to work
/// in, which `assembler::name_spare` fills in. `resolve` is a `dyn` so the
/// crate holds one copy of the parser, not one for each caller.
pub fn evaluate_placed(
    tokens: &[Token],
    resolve: &dyn Fn(&str) -> Option<Placed>,
    here: Placed,
    line: usize,
) -> Result<Placed, EmuError> {
    evaluate_with(tokens, resolve, None, here, line)
}

/// Evaluate one in which names can stand for objects.
pub fn evaluate_with(
    tokens: &[Token],
    resolve: &dyn Fn(&str) -> Option<Placed>,
    on_objects: Option<OnObjects>,
    here: Placed,
    line: usize,
) -> Result<Placed, EmuError> {
    let mut p = Parser { on_objects, here, line, ..Parser::at_start(tokens, resolve) };
    let result = p.parse_from(0)?;
    if p.pos != tokens.len() {
        return Err(err(
            p.current_line(),
            "unexpected tokens after expression",
        ));
    }
    Ok(result)
}

/// The number after the operator that `tokens` starts just past. A product, a
/// quotient and a shift bind so tightly that it is one value, with the signs
/// and parentheses around it. A name `resolve` leaves out counts as the start
/// of a section of its own, as in GAS: `N-N` is 0 whatever `N` turns out to
/// be, and `N*0` is no number yet.
pub fn right_operand(tokens: &[Token], resolve: &dyn Fn(&str) -> Option<Placed>) -> Option<i64> {
    let unknown = RefCell::new(HashMap::new());
    let names = |name: &str| {
        resolve(name).or_else(|| {
            let mut unknown = unknown.borrow_mut();
            let next = i64::MAX - unknown.len() as i64;
            Some((0, *unknown.entry(name.to_string()).or_insert(next)))
        })
    };
    Parser::at_start(tokens, &names).parse_unary().ok().filter(|(_, base)| *base == 0).map(|(n, _)| n)
}

/// What stands where an expression should have ended, as the 6 of `5 6`. GAS
/// has read the 1 of `1.5` as a number of its own by then.
pub fn leftover(tokens: &[Token]) -> Option<&Token> {
    let mut p = Parser::at_start(tokens, &|_| Some((0, 0)));
    let read = p.parse_from(0);
    tokens.get(p.pos).filter(|next| read.is_ok() || matches!(next.kind, TokenKind::FloatLit(_)))
}

struct Parser<'a> {
    toks: &'a [Token],
    pos: usize,
    resolve: &'a dyn Fn(&str) -> Option<Placed>,
    on_objects: Option<OnObjects<'a>>,
    here: Placed,
    line: usize,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn at_start(toks: &'a [Token], resolve: &'a dyn Fn(&str) -> Option<Placed>) -> Self {
        Parser { toks, pos: 0, resolve, on_objects: None, here: (0, 0), line: 0, depth: 0 }
    }

    fn peek(&self) -> Option<&TokenKind> {
        self.toks.get(self.pos).map(|t| &t.kind)
    }

    fn advance(&mut self) {
        self.pos += 1;
    }

    fn current_line(&self) -> usize {
        self.toks
            .get(self.pos)
            .map(|t| t.line)
            .unwrap_or(self.line)
    }

    /// The operator that comes next: the name GAS has for it, how tightly it
    /// binds, and how many tokens it is.
    fn operator(&self) -> Option<(&'static str, u8, usize)> {
        use TokenKind::*;
        let next = self.toks.get(self.pos + 1).map(|t| &t.kind);
        Some(match (self.peek()?, next) {
            (Plus, _) => ("+", 3, 1),
            (Minus, _) => ("-", 3, 1),
            (Star, _) => ("*", 5, 1),
            (Slash, _) => ("/", 5, 1),
            (Percent, _) => ("%", 5, 1),
            (LShift, _) => ("<<", 5, 1),
            (RShift, _) => (">>", 5, 1),
            (Pipe, Some(Pipe)) => ("||", 0, 2),
            (Amp, Some(Amp)) => ("&&", 1, 2),
            (Pipe, _) => ("|", 4, 1),
            (Amp, _) => ("&", 4, 1),
            (Caret, _) => ("^", 4, 1),
            (Bang, Some(Bang)) => ("^", 4, 2),
            (Bang, Some(Equals)) | (Less, Some(Greater)) => ("<>", 2, 2),
            (Bang, _) => ("|~", 4, 1),
            (Equals, Some(Equals)) => ("==", 2, 2),
            (Less, Some(Equals)) => ("<=", 2, 2),
            (Greater, Some(Equals)) => (">=", 2, 2),
            (Less, _) => ("<", 2, 1),
            (Greater, _) => (">", 2, 1),
            _ => return None,
        })
    }

    /// A value and every operator after it that binds at `level` or tighter.
    fn parse_from(&mut self, level: u8) -> Result<Placed, EmuError> {
        let mut left = self.parse_unary()?;
        while let Some((op, binds, tokens)) = self.operator().filter(|(_, binds, _)| *binds >= level) {
            self.pos += tokens;
            let right = self.parse_from(binds + 1)?;
            left = self.apply(op, Some(left), right)?;
        }
        Ok(left)
    }

    fn apply(&self, op: &'static str, left: Option<Placed>, right: Placed) -> Result<Placed, EmuError> {
        match self.on_objects {
            Some(on_objects) if is_object(right.1) || left.is_some_and(|(_, base)| is_object(base)) => {
                Ok(on_objects(op, left, right))
            }
            _ => apply(op, left, right, self.line),
        }
    }

    /// Count one level of nesting, refusing past the ceiling. Callers
    /// decrement on the way back out; an error aborts the whole parse so
    /// no unwinding bookkeeping is needed.
    fn enter_nested(&mut self) -> Result<(), EmuError> {
        self.depth += 1;
        if self.depth > MAX_EXPR_DEPTH {
            return Err(err(
                self.current_line(),
                &format!(
                    "expression nests too deeply (more than {MAX_EXPR_DEPTH} \
                     levels of parentheses or unary operators)"
                ),
            ));
        }
        Ok(())
    }

    fn parse_unary(&mut self) -> Result<Placed, EmuError> {
        let op = match self.peek() {
            Some(TokenKind::Minus) => "-",
            Some(TokenKind::Tilde) => "~",
            Some(TokenKind::Bang) => "!",
            Some(TokenKind::Plus) => "+",
            _ => return self.parse_primary(),
        };
        self.enter_nested()?;
        self.advance();
        let value = self.parse_unary()?;
        self.depth -= 1;
        if op == "+" { Ok(value) } else { self.apply(op, None, value) }
    }

    fn parse_primary(&mut self) -> Result<Placed, EmuError> {
        let tok = self
            .toks
            .get(self.pos)
            .ok_or_else(|| err(self.line, "expected an expression, found end of input"))?;
        let line = tok.line;
        match &tok.kind {
            TokenKind::IntLit(v) => {
                self.advance();
                Ok((*v, 0))
            }
            TokenKind::CharLit(v) => {
                self.advance();
                Ok((*v as i64, 0))
            }
            TokenKind::FloatLit(_) => Err(err(
                line,
                "float literal in integer expression (use it inside .double)",
            )),
            TokenKind::Dot => {
                self.advance();
                Ok(self.here)
            }
            // Dotted local labels (`.L2`, GCC jump-table entries) resolve
            // exactly like plain identifiers; they lex as DirectiveIdent
            // because of the leading dot.
            TokenKind::Ident(name) | TokenKind::DirectiveIdent(name) => {
                let resolved = (self.resolve)(name).ok_or_else(|| {
                    err(
                        line,
                        &format!(
                            "`{name}` is not defined anywhere in this program: check \
                             the spelling against the label or the `name = value` \
                             line that defines it. m4 substitution is whole-token \
                             and case-sensitive"
                        ),
                    )
                })?;
                self.advance();
                Ok(resolved)
            }
            TokenKind::LParen => {
                self.enter_nested()?;
                self.advance();
                let inner = self.parse_from(0)?;
                self.depth -= 1;
                match self.peek() {
                    Some(TokenKind::RParen) => {
                        self.advance();
                        Ok(inner)
                    }
                    _ => Err(err(line, "expected closing paren")),
                }
            }
            other => Err(err(
                line,
                &format!(
                    "unexpected {} in this expression{}",
                    crate::frontend::lexer::describe(other),
                    match other {
                        TokenKind::Hash =>
                            ". Values in data directives are written without the #",
                        TokenKind::StringLit(_) =>
                            ". Text belongs in .string or .asciz, not a numeric directive",
                        _ => "",
                    }
                ),
            )),
        }
    }
}

/// An operator over numbers and addresses. One with a single side has it on
/// the right.
pub fn apply(op: &str, left: Option<Placed>, (b, by): Placed, line: usize) -> Result<Placed, EmuError> {
    let Some((a, from)) = left else {
        return match op {
            // GAS asks it of an address too, by its distance from its section's start.
            "!" if !is_unknown(by) => Ok((i64::from(b == by), 0)),
            _ if by != 0 => Err(no_arithmetic(op, None, by, line)),
            _ => Ok((on_number(op, b), 0)),
        };
    };
    let one_section = from == by && !is_apart(by);
    match op {
        "+" if from == 0 || by == 0 => Ok((a.wrapping_add(b), from + by)),
        "-" if by == 0 || one_section || by == CODE && !is_apart(from) => Ok((a.wrapping_sub(b), from - by)),
        _ if is_unknown(from) || is_unknown(by) => Err(no_arithmetic(op, Some(from), by, line)),
        "==" | "<>" if one_section || from == 0 || by == 0 => Ok((-i64::from((op == "==") == (from == by && a == b)), 0)),
        "<" | "<=" | ">=" | ">" if one_section => Ok((on_numbers(op, a, b), 0)),
        _ if from != 0 || by != 0 => Err(no_arithmetic(op, Some(from), by, line)),
        _ => Ok((on_numbers(op, a, b), 0)),
    }
}

/// `-`, `~` or `!` before a number.
pub fn on_number(op: &str, n: i64) -> i64 {
    match op {
        "-" => n.wrapping_neg(),
        "~" => !n,
        _ => i64::from(n == 0),
    }
}

/// An operator between two numbers, by the name `Parser::operator` gives it.
pub fn on_numbers(op: &str, a: i64, b: i64) -> i64 {
    let truth = |holds: bool| -i64::from(holds);
    match op {
        "+" => a.wrapping_add(b),
        "-" => a.wrapping_sub(b),
        "*" => a.wrapping_mul(b),
        "/" => a.wrapping_div(if b == 0 { 1 } else { b }),
        "%" => a.wrapping_rem(if b == 0 { 1 } else { b }),
        "|" => a | b,
        "^" => a ^ b,
        "&" => a & b,
        "|~" => a | !b,
        "&&" => i64::from(a != 0 && b != 0),
        "||" => i64::from(a != 0 || b != 0),
        "==" => truth(a == b),
        "<>" => truth(a != b),
        "<" => truth(a < b),
        "<=" => truth(a <= b),
        ">=" => truth(a >= b),
        ">" => truth(a > b),
        // The bits that come in are zeros, as in GAS.
        _ if !(0..64).contains(&b) => 0,
        "<<" => ((a as u64) << b) as i64,
        _ => ((a as u64) >> b) as i64,
    }
}

/// GAS's words for an operator with an address on one side or on both.
/// Of a distance between two sections it says that it "can't resolve" a
/// symbol of its own making, so that has the playground's words alone.
pub fn no_arithmetic(op: &str, from: Option<i64>, by: i64, line: usize) -> EmuError {
    let two_sections = |from: i64| op == "-" || from != by && from != 0 && by != 0;
    if is_apart(by) || from.is_some_and(|from| is_apart(from) || two_sections(from)) {
        return err(
            line,
            "only the distance between two labels of one section is a number here: load both addresses \
             into registers, as in `ldr {x}, =label`, and do the arithmetic there",
        );
    }
    let section = |base: i64| {
        let kind = SectionKind::ALL.iter().find(|kind| kind.default_base() as i64 == base);
        kind.map_or("*ABS*", |kind| kind.name())
    };
    let sides = match from {
        Some(from) => format!("operands ({} and {} sections)", section(from), section(by)),
        None => format!("operand ({} section)", section(by)),
    };
    err(
        line,
        &format!(
            "invalid {sides} for `{op}'\nonly a number can be added to an address or taken from it here: \
             load the address into a register, as in `ldr {{x}}, =label`, and do the arithmetic there"
        ),
    )
}

fn err(line: usize, message: &str) -> EmuError {
    EmuError::ParseError {
        line,
        message: message.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::rejects;
    use super::super::lexer::lex;

    fn nothing(_: &str) -> Option<i64> {
        None
    }

    fn run(src: &str) -> Result<i64, EmuError> {
        let t = lex(src, 1).unwrap();
        evaluate(&t, &nothing, 0, 1)
    }

    fn run_with(src: &str, syms: &HashMap<&str, i64>, here: i64) -> Result<i64, EmuError> {
        let t = lex(src, 1).unwrap();
        let map: HashMap<String, i64> =
            syms.iter().map(|(k, v)| ((*k).to_string(), *v)).collect();
        evaluate(&t, &|n| map.get(n).copied(), here, 1)
    }

    #[test]
    fn simple_addition() {
        assert_eq!(run("2 + 3").unwrap(), 5);
    }

    #[test]
    fn deep_paren_nesting_is_refused_by_the_depth_counter() {
        // Never test the raw overflow: a real stack overflow aborts the
        // whole test process. The counter must fire far below it.
        let src = format!("{}1{}", "(".repeat(2000), ")".repeat(2000));
        let msg = run(&src).unwrap_err().to_string();
        assert!(msg.contains("nests too deeply"), "message was: {msg}");
    }

    #[test]
    fn deep_unary_nesting_is_refused_by_the_depth_counter() {
        let src = format!("{}1", "~".repeat(2000));
        let msg = run(&src).unwrap_err().to_string();
        assert!(msg.contains("nests too deeply"), "message was: {msg}");
    }

    #[test]
    fn nesting_at_the_ceiling_still_evaluates() {
        let src = format!("{}1{}", "(".repeat(128), ")".repeat(128));
        assert_eq!(run(&src).unwrap(), 1);
        let src = format!("{}1{}", "(".repeat(129), ")".repeat(129));
        rejects(run(&src), "nests too deeply");
    }

    #[test]
    fn depth_counts_nesting_not_sequential_groups() {
        // 200 sibling groups never exceed depth 1; only true nesting
        // should trip the ceiling.
        let src = std::iter::repeat_n("(1)", 200)
            .collect::<Vec<_>>()
            .join(" + ");
        assert_eq!(run(&src).unwrap(), 200);
    }

    #[test]
    fn precedence_multiplicative_over_additive() {
        assert_eq!(run("1 + 2 * 3").unwrap(), 7);
        assert_eq!(run("2 * 3 + 1").unwrap(), 7);
    }

    /// The numbers are GNU as 2.42's for the same lines in a `.quad`.
    #[test]
    fn shifts_and_bit_operators_bind_as_in_gas() {
        for (source, value) in [
            ("1<<3+4", 12),
            ("1<<3-1", 7),
            ("1 + 2 << 1", 5),
            ("1 << 2 & 3", 0),
            ("7>>2 + 3", 4),
            ("2*3<<1", 12),
            ("16 >> 2*2", 8),
            ("8 + 12 & 4", 12),
            ("4 & 31-1", 3),
            ("1|2+4", 7),
            ("-16 - 8 & -16", -16),
            ("6 ^ 3 | 8", 13),
            ("-1 >> 60", 15),
            ("1 + 2 == 3", -1),
            ("1 | 2 == 3", -1),
            ("2 < 3 == 1", 0),
            ("5 ! 3 + 1", -2),
            ("1 || 0 && 0", 1),
            ("!1 << 3", 0),
        ] {
            assert_eq!(run(source).unwrap(), value, "{source}");
        }
    }

    #[test]
    fn parens_override_precedence() {
        assert_eq!(run("(1 + 2) * 3").unwrap(), 9);
    }

    #[test]
    fn unary_minus_negates() {
        assert_eq!(run("-5").unwrap(), -5);
    }

    #[test]
    fn unary_tilde_inverts() {
        assert_eq!(run("~0").unwrap(), -1);
    }

    #[test]
    fn double_unary_minus_is_positive() {
        assert_eq!(run("- -5").unwrap(), 5);
    }

    #[test]
    fn alloc_expression_from_corpus() {
        // The canonical test: `alloc = -(16 + 16) & -16` must evaluate to -32.
        assert_eq!(run("-(16 + 16) & -16").unwrap(), -32);
    }

    #[test]
    fn shifts() {
        assert_eq!(run("1 << 4").unwrap(), 16);
        assert_eq!(run("16 >> 2").unwrap(), 4);
    }

    #[test]
    fn bit_ops() {
        assert_eq!(run("7 & 5").unwrap(), 5);
        assert_eq!(run("7 | 8").unwrap(), 15);
        assert_eq!(run("7 ^ 5").unwrap(), 2);
    }

    #[test]
    fn division() {
        assert_eq!(run("10 / 3").unwrap(), 3);
    }

    /// The numbers are GNU as 2.42's. It warns about each of these lines.
    #[test]
    fn a_division_by_zero_and_a_shift_past_the_register_have_gas_s_number() {
        for (source, value) in [
            ("7 / 0", 7), ("-7 / 0", -7), ("7 % 0", 0), ("0 / 0", 0),
            ("1 << 64", 0), ("-1 >> 64", 0), ("1 << -1", 0),
        ] {
            assert_eq!(run(source).unwrap(), value, "{source}");
        }
    }

    /// The numbers are GNU as 2.42's: a comparison that holds is -1, and a
    /// logical operator that holds is 1.
    #[test]
    fn comparisons_and_logical_operators_answer_as_in_gas() {
        for (source, value) in [
            ("5 == 5", -1), ("5 == 6", 0), ("5 <> 6", -1), ("5 != 5", 0), ("5 < 6", -1), ("6 < 5", 0),
            ("5 <= 5", -1), ("5 >= 6", 0), ("6 > 5", -1), ("-5 < 3", -1), ("0x8000000000000000 < 1", -1),
            ("!5", 0), ("!0", 1), ("!!5", 1), ("5 ! 3", -3), ("5 !! 3", 6),
            ("5 && 3", 1), ("5 && 0", 0), ("0 || 7", 1), ("0 || 0", 0),
        ] {
            assert_eq!(run(source).unwrap(), value, "{source}");
        }
        rejects(run("5 = 5"), "unexpected tokens");
        rejects(run("5 >< 6"), "unexpected `<`");
    }

    /// `text` and `more` are 4 and 12 bytes into the code, `data` 16 into the
    /// data. The verdicts and numbers are GNU as 2.42's for a `mov` operand.
    #[test]
    fn an_address_keeps_its_section_through_a_sum_and_nothing_else() {
        const DATA: i64 = 0x60_0000;
        let place = |source: &str| {
            let names = |name: &str| match name {
                "text" => Some((CODE + 4, CODE)),
                "more" => Some((CODE + 12, CODE)),
                "data" => Some((DATA + 16, DATA)),
                _ => None,
            };
            evaluate_placed(&lex(source, 1).unwrap(), &names, (CODE + 8, CODE), 1)
        };
        for (source, value) in [
            ("text + 4", (CODE + 8, CODE)), ("4 + data", (DATA + 20, DATA)), ("text - 8", (CODE - 4, CODE)),
            ("more - text", (8, 0)), (". - text", (4, 0)), ("(more - text) * 2", (16, 0)),
            ("more - text + data", (DATA + 24, DATA)), ("-(text - more)", (8, 0)),
            ("data - text + 4", (DATA + 16 - CODE, DATA - CODE)), ("8 - more", (-4 - CODE, -CODE)),
            ("text == text", (-1, 0)), ("text == more", (0, 0)), ("text < more", (-1, 0)), ("text == 4", (0, 0)),
            ("!text", (0, 0)), ("!(text - 4)", (1, 0)),
        ] {
            assert_eq!(place(source).unwrap(), value, "{source}");
        }
        for (source, words) in [
            ("text * 2", "operands (.text and *ABS* sections) for `*'"),
            ("2 << data", "operands (*ABS* and .data sections) for `<<'"),
            ("text + more", "operands (.text and .text sections) for `+'"),
            ("text && 1", "operands (.text and *ABS* sections) for `&&'"),
            ("text ! 1", "operands (.text and *ABS* sections) for `|~'"),
            ("text < 5", "operands (.text and *ABS* sections) for `<'"),
            ("-text", "operand (.text section) for `-'"),
            ("~data", "operand (.data section) for `~'"),
        ] {
            rejects(place(source), &format!("invalid {words}\n"));
        }
        for source in [
            "text - data", "4 - data", "data - text + more", "4 - text + text", "(data - text) * 2",
            "(data - text) - (data - text)", "4 - (data - text)", "text == data", "-(data - text)",
        ] {
            rejects(place(source), "only the distance between two labels of one section");
        }
    }

    #[test]
    fn modulo() {
        assert_eq!(run("10 % 3").unwrap(), 1);
    }

    #[test]
    fn left_associativity_on_subtraction() {
        // (10 - 3) - 2 = 5, not 10 - (3 - 2) = 9.
        assert_eq!(run("10 - 3 - 2").unwrap(), 5);
    }

    #[test]
    fn current_address_dot() {
        let t = lex(".", 1).unwrap();
        let v = evaluate(&t, &nothing, 0x0040_0000, 1).unwrap();
        assert_eq!(v, 0x0040_0000);
    }

    #[test]
    fn current_address_in_label_math() {
        // msg_len = . - msg - 1 with . at 0x20 and msg at 0x10.
        let mut syms = HashMap::new();
        syms.insert("msg", 0x10);
        assert_eq!(run_with(". - msg - 1", &syms, 0x20).unwrap(), 0x0f);
    }

    #[test]
    fn symbol_lookup() {
        let mut syms = HashMap::new();
        syms.insert("foo", 42);
        assert_eq!(run_with("foo", &syms, 0).unwrap(), 42);
    }

    #[test]
    fn symbol_arithmetic() {
        let mut syms = HashMap::new();
        syms.insert("foo", 42);
        assert_eq!(run_with("foo + 1", &syms, 0).unwrap(), 43);
    }

    #[test]
    fn unknown_symbol_errors_with_name() {
        match run("bar") {
            Err(EmuError::ParseError { message, .. }) => {
                assert!(message.contains("bar"), "message was: {message}");
            }
            other => panic!("expected ParseError, got {other:?}"),
        }
    }

    #[test]
    fn char_literal_acts_as_integer() {
        assert_eq!(run("'A' + 1").unwrap(), 66);
    }

    #[test]
    fn float_in_integer_expression_errors() {
        rejects(run("0r1.5 + 1"), "use it inside .double");
    }

    #[test]
    fn empty_expression_errors() {
        let v: Vec<Token> = Vec::new();
        rejects(evaluate(&v, &nothing, 0, 1), "expected an expression");
    }

    #[test]
    fn trailing_tokens_error() {
        rejects(run("1 + 2 3"), "unexpected tokens after expression");
    }

    #[test]
    fn unclosed_paren_errors() {
        rejects(run("(1 + 2"), "expected closing paren");
    }

    #[test]
    fn hex_and_bitops_combined() {
        assert_eq!(run("0xff & 0x0f").unwrap(), 0x0f);
    }

    #[test]
    fn large_addition_wraps() {
        // Wrapping arithmetic should not panic near i64::MAX.
        let v = run("0x7fffffffffffffff + 1").unwrap();
        assert_eq!(v, i64::MIN);
    }
}
