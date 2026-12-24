//! What a student reads when a program does not build: one record for every
//! refusal, made from the source and from the error that stopped the build.
//!
//! An error arrives as the server's own line and one plain line of advice.
//! `read` finds the one the server prints first, the word at fault on the line
//! as the student wrote it, and the name that was meant. A fix is offered only
//! when nothing else fits and the line builds with it.

use crate::assembler::{self, is_mnemonic, SUPPORTED_MNEMONICS};
use crate::errors::EmuError;
use crate::frontend::directives::DIRECTIVES;
use crate::frontend::{m4, pipeline};
use crate::hosted::HostTable;

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Mistake {
    /// The editor line, or 0 when none is at fault.
    pub line: usize,
    /// Where the word at fault starts on it, counted from 1 in UTF-16 units as
    /// an editor counts, and how long it is. Both are 0 when `line` is.
    pub column: usize,
    pub length: usize,
    /// What is wrong, and what to write or to look at.
    pub what: String,
    /// What to put in place of the marked word, when that is certain.
    pub fix: Option<String>,
    /// What the server prints, when it refuses the line too.
    pub server: Option<String>,
}

impl Mistake {
    /// The message as a terminal shows it: the server's words come first.
    pub fn printed(&self) -> String {
        match &self.server {
            Some(server) => format!("{server}\n{}", self.what),
            None => self.what.clone(),
        }
    }
}

/// How much source one record may assemble again, in bytes: enough for every
/// question below about a course program, and a few rounds of a huge one.
const BUDGET: usize = 1024 * 1024;

/// How many errors are looked past for the one the server prints first.
const ROUNDS: usize = 12;

/// How many names are offered. More than that is a list, not a hint.
const OFFERED: usize = 3;

/// The instructions and directives course programs are made of, the everyday
/// ones first. One of these is offered before any other as far away.
const COMMON: &str = "mov add sub mul sdiv udiv msub madd cmp b bl ret ldr str ldp stp cbz cbnz b.eq b.ne b.lt \
     b.le b.gt b.ge lsl lsr asr and orr eor neg mvn ldrb strb ldrh strh ldrsw ldrsb ldrsh adr adrp tst csel cset \
     sxtw sxtb sxth uxtw uxtb uxth ands subs adds bic tbz tbnz blr br svc nop fadd fsub fmul fdiv fmov fcmp scvtf \
     fcvtzs fcvt fneg fabs fsqrt \
     .text .data .bss .section .global .balign .align .string .asciz .ascii .byte .hword .word .quad .double .float \
     .single .skip .equ .set";

/// Words for an instruction that has another name here.
const OTHER_NAMES: &[(&str, &str)] = &[
    ("b.gte", "b.ge"),
    ("bgte", "b.ge"),
    ("b.lte", "b.le"),
    ("blte", "b.le"),
    ("b.neq", "b.ne"),
    ("bneq", "b.ne"),
    ("b.eql", "b.eq"),
    ("jmp", "b"),
    ("bal", "b"),
    ("call", "bl"),
    ("return", "ret"),
    ("beqz", "cbz"),
    ("bnez", "cbnz"),
];

/// Words of other assemblers for what takes a whole line here.
const NOT_HERE: &[(&str, &str)] = &[
    ("push", "There is no push: `stp x29, x30, [sp, -16]!` puts two registers on the stack"),
    ("pop", "There is no pop: `ldp x29, x30, [sp], 16` takes two registers off the stack"),
];

/// Functions the servers' C library has and the playground does not, close
/// enough to one it has to pass for its misspelling.
const NOT_OURS: &str = "acos asin atan atoll close cosf cosh ctime exp2 fdopen fread fscanf fseek getcwd gets getw \
     isxdigit llabs log2 logf memchr mempcpy open pclose popen powf putw rand_r random rint round sinf sinh sleep \
     sqrtf sscanf stpcpy strcoll strcspn strdup strncat strndup strnlen strrchr strsep strspn strtod strtof strtok_r \
     strtoll strtoul tanf tanh times vprintf write";

/// The record for the error that stopped the build of `source`.
pub fn read(source: &str, host: &HostTable, error: EmuError) -> Mistake {
    let blanked = m4::strip_block_comments(source, true).unwrap_or_else(|_| source.to_string());
    let mut desk = Desk {
        lines: blanked.lines().collect(),
        in_order: !m4::uses_gnu_order_forms(source),
        hosted: crate::detect_hosted_mode(source),
        host,
        left: BUDGET,
    };
    let written = desk.lines.clone();
    let (line, message) = desk.first(error).into_line_and_message();
    let (server, plain) = match message.split_once('\n') {
        Some((server, plain)) => (Some(server.to_string()), plain),
        None => (None, message.as_str()),
    };
    let mut line = line.unwrap_or(0);
    if server.as_deref() == Some(pipeline::UNDEFINED_MAIN) {
        line = near_main(&written).unwrap_or(line);
    }
    let code = line.checked_sub(1).and_then(|i| written.get(i)).map_or("", |text| m4::strip_comment(text).trim_end());
    let mut reader = Reader {
        names: names(&written),
        written,
        desk,
        line,
        code,
        start: code.len() - m4::after_labels(code).len(),
        mark: None,
        fix: None,
    };
    let mut what = reader.explain(server.as_deref().unwrap_or_default(), plain);
    if !what.ends_with(['.', '?', ':']) {
        what.push('.');
    }
    // An instruction or a register at the front keeps its small letters.
    let first = &what[..what.find(' ').unwrap_or(what.len())];
    if is_mnemonic(first) || assembler::is_register(first) || first.starts_with('.') {
        what = format!("`{first}`{}", &what[first.len()..]);
    } else if let Some(first) = what.get(..1) {
        what = format!("{}{}", first.to_uppercase(), &what[1..]);
    }
    let marked = reader.mark.or_else(|| reader.marked(server.as_deref().unwrap_or_default(), &what));
    let (start, end) = marked.unwrap_or((0, 0));
    let units = |text: &str| text.encode_utf16().count();
    // Blanking a comment keeps every byte's place, so the offsets hold in the source.
    let raw = line.checked_sub(1).and_then(|i| source.lines().nth(i)).unwrap_or("");
    Mistake {
        line,
        column: raw.get(..start).map_or(0, |before| units(before) + usize::from(line > 0)),
        length: raw.get(start..end).map_or(0, units),
        what,
        fix: reader.fix,
        server,
    }
}

/// The source on the table: lines can be taken out of it and the rest built
/// again.
struct Desk<'a> {
    host: &'a HostTable,
    hosted: bool,
    /// Whether a line can go on its own: not when m4 quotes may span lines.
    in_order: bool,
    lines: Vec<&'a str>,
    left: usize,
}

/// The line of an error, and whether ld prints it: it does so only for a
/// program whose every line got through as.
fn place(error: &EmuError) -> (bool, usize) {
    match error {
        EmuError::AssemblyError { line, message }
        | EmuError::PreprocError { line, message }
        | EmuError::ParseError { line, message }
        | EmuError::LinkError { line, message } => (message.starts_with("undefined reference to `"), *line),
        _ => (true, 0),
    }
}

impl<'a> Desk<'a> {
    /// The error the server prints first. The passes here stop at the first
    /// error each of them finds, so one from a later pass may be on a line
    /// further up.
    fn first(&mut self, error: EmuError) -> EmuError {
        let mut best = error;
        if !self.in_order || matches!(best, EmuError::PreprocError { .. }) || !self.clear(place(&best).1) {
            return best;
        }
        self.cut(place(&best));
        for _ in 0..ROUNDS {
            let Some(Err(error)) = self.build(None) else { break };
            if matches!(error, EmuError::PreprocError { .. }) || !self.clear(place(&error).1) {
                break;
            }
            if place(&error) < place(&best) {
                best = error;
                self.cut(place(&best));
            }
        }
        best
    }

    /// Take the statement of a 1-based line out, and its labels the second
    /// time. False for a line that gives a name its value, which others need.
    fn clear(&mut self, line: usize) -> bool {
        let Some(text) = line.checked_sub(1).and_then(|i| self.lines.get(i)) else { return false };
        let code = m4::strip_comment(text);
        let rest = m4::after_labels(code);
        if gives_value(rest) {
            return false;
        }
        self.lines[line - 1] = if rest.trim().is_empty() { "" } else { &code[..code.len() - rest.len()] };
        true
    }

    /// An error of as hides only those on the lines above it: take out the
    /// instructions from there on, and keep what gives names a value.
    fn cut(&mut self, (from_ld, line): (bool, usize)) {
        if from_ld {
            return;
        }
        for text in &mut self.lines[line..] {
            let code = m4::strip_comment(text);
            let rest = m4::after_labels(code);
            if !rest.starts_with(['.', '#']) && !gives_value(rest) {
                *text = &code[..code.len() - rest.len()];
            }
        }
    }

    /// Build what is on the table, with one line in another's place. None
    /// when the budget is spent.
    fn build(&mut self, change: Option<(usize, &str)>) -> Option<Result<(), EmuError>> {
        let mut text = String::with_capacity(self.lines.iter().map(|line| line.len() + 1).sum());
        for (i, line) in self.lines.iter().enumerate() {
            text.push_str(match change {
                Some((at, new)) if at == i + 1 => new,
                _ => line,
            });
            text.push('\n');
        }
        self.left = self.left.checked_sub(text.len())?;
        Some(if self.hosted {
            pipeline::assemble_hosted(&text, self.host).map(drop)
        } else {
            assembler::assemble_bare(&text).map(drop)
        })
    }
}

/// Whether a statement gives a name a value: `x = 1`, `define(...)`, `.equ`.
fn gives_value(statement: &str) -> bool {
    let word = statement.split([' ', '\t', '(']).next().unwrap_or("");
    matches!(word, "define" | "undefine" | ".equ" | ".set" | ".equiv")
        || statement.contains(".req")
        || m4::parse_assignment(statement.trim()).is_some()
}

/// What a name of the program stands for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Kind {
    /// A line of code, which a branch can go to.
    Code,
    /// A line of data.
    Data,
    /// A number: `SIZE = 8`.
    Number,
    /// A register: `define(sum_r, w19)`.
    Register,
    /// Any other text m4 puts in.
    Macro,
}

struct Name<'a> {
    text: &'a str,
    line: usize,
    kind: Kind,
    /// What a `define` or a `.req` puts in its place.
    body: &'a str,
}

/// Every name the program gives, in the order of its lines.
fn names<'a>(lines: &[&'a str]) -> Vec<Name<'a>> {
    let mut names = Vec::new();
    let mut code = true;
    for (i, text) in lines.iter().enumerate() {
        let mut rest = m4::strip_comment(text).trim();
        let mut add = |text, kind, body| names.push(Name { text, line: i + 1, kind, body });
        while let Some(after) = m4::label_prefix(rest) {
            let name = rest[..rest.len() - after.len() - 1].trim_end();
            add(name, if code { Kind::Code } else { Kind::Data }, "");
            rest = after.trim_start();
        }
        let words: Vec<&str> = rest.split([' ', '\t', ',']).filter(|word| !word.is_empty()).collect();
        match words.first() {
            Some(&".text") => code = true,
            Some(&(".data" | ".bss" | ".section")) => code = words.get(1).is_some_and(|name| name.starts_with(".text")),
            Some(&(".equ" | ".set" | ".equiv")) if words.len() > 1 => add(words[1], Kind::Number, ""),
            Some(&(".comm" | ".lcomm")) if words.len() > 1 => add(words[1], Kind::Data, ""),
            Some(name) if words.len() == 3 && words[1] == ".req" => add(name, Kind::Register, words[2]),
            Some(word) if word.starts_with("define(") => {
                let quote = |text: &'a str| text.trim().trim_matches(['`', '\'']);
                let inside = rest["define(".len()..].trim_end().trim_end_matches(')');
                if let Some((name, body)) = inside.split_once(',') {
                    let kind = if assembler::is_register(quote(body)) { Kind::Register } else { Kind::Macro };
                    add(quote(name), kind, quote(body));
                }
            }
            _ if m4::parse_assignment(rest).is_some() => {
                add(rest.split('=').next().unwrap_or("").trim(), Kind::Number, "");
            }
            _ => {}
        }
    }
    names
}

/// The line of a label that has to be `main`, as far as its spelling goes.
fn near_main(lines: &[&str]) -> Option<usize> {
    let names = names(lines);
    if names.iter().any(|name| name.text == "main" && name.kind == Kind::Code) {
        // `main:` is there, so it is the `.global` that names another word.
        return (1..).zip(lines).find(|(_, text)| misspelt_main(text).is_some()).map(|(line, _)| line);
    }
    names.iter().find(|name| name.kind == Kind::Code && apart(name.text, "main", 1).is_some()).map(|name| name.line)
}

/// The word after `.global` that is nearly `main`.
fn misspelt_main(text: &str) -> Option<&str> {
    let mut words = m4::strip_comment(text).split_whitespace();
    let global = matches!(words.next(), Some(".global" | ".globl"));
    words.next().filter(|word| global && *word != "main" && apart(word, "main", 1).is_some())
}

struct Reader<'a> {
    desk: Desk<'a>,
    /// Every line, its block comments blanked.
    written: Vec<&'a str>,
    names: Vec<Name<'a>>,
    line: usize,
    /// The line at fault up to its comment, and where its statement starts.
    code: &'a str,
    start: usize,
    /// The word at fault, as byte offsets in the line.
    mark: Option<(usize, usize)>,
    fix: Option<String>,
}

type Span = (usize, usize);
/// A name with its rank for `nearest`, and the line that gives it.
type Ranked<'n> = (u8, &'n str, Option<usize>);
/// A name to offer, and the line that gives it when the program does.
type Offer = (String, Option<usize>);

impl<'a> Reader<'a> {
    /// The sentences for one error, with the student's own words in them. Sets
    /// the mark and the fix where it finds them.
    fn explain(&mut self, server: &str, plain: &str) -> String {
        if server == pipeline::UNDEFINED_MAIN {
            return self.no_main(plain);
        }
        if server.starts_with("Warning: unterminated string") {
            self.close_string();
            return plain.to_string();
        }
        if let Some(text) = self.stray_character().or_else(|| self.nearly_define()) {
            return text;
        }
        let named = |opening: &str| plain.strip_prefix(opening)?.split_once('`').map(|(name, _)| name.to_string());
        if let Some(word) = named("There is no instruction called `") {
            return self.no_instruction(&word, plain);
        }
        if let Some(word) = named("There is no directive called `") {
            let known = COMMON.split(' ').filter(|name| name.starts_with('.')).map(|name| (1, name, None));
            let names = self.nearest(&word, &mut known.chain(DIRECTIVES.iter().map(|name| (2, *name, None))));
            return self.offer(&word, names, &format!("There is no directive called `{word}`"), plain);
        }
        if let Some(word) = named("There is no register called `") {
            return self.no_register(&word, plain);
        }
        if let Some(word) = named("There is no `") {
            return self.no_name(&word, plain);
        }
        let what = self.as_written(plain);
        self.follow(server, &what);
        what
    }

    fn no_main(&mut self, plain: &str) -> String {
        let Some(at) = self.names.iter().find(|name| name.line == self.line && name.text != "main") else {
            let Some(word) = misspelt_main(self.code) else { return plain.to_string() };
            self.fix_word(word, "main");
            return format!("`main:` has to be global, and this line says `{word}`. Did you mean `main`?");
        };
        let word = at.text;
        self.fix_word(word, "main");
        format!(
            "Every program starts at `main:`, and there is none here. Did you mean `main` where this line says \
             `{word}`?"
        )
    }

    /// Mark `word` and offer `new` for it.
    fn fix_word(&mut self, word: &str, new: &str) {
        self.mark = self.find(word, 0);
        self.fix = self.mark.filter(|&span| self.builds(span, new) == Some(true)).map(|_| new.to_string());
    }

    /// Mark the text that has no closing quote, and offer one at its end. A
    /// `//` in it may be the comment that was to follow, so then the student
    /// says where it ends.
    fn close_string(&mut self) {
        let mut open = None;
        let mut escaped = false;
        for (at, c) in self.code.char_indices() {
            if c == '"' && !escaped {
                open = if open.is_some() { None } else { Some(at) };
            }
            escaped = c == '\\' && !escaped;
        }
        let Some(start) = open else { return };
        let comment = self.code[start..].find("//");
        let text = self.code[start..start + comment.unwrap_or(self.code.len() - start)].trim_end();
        let span = (start, start + text.len());
        let closed = format!("{text}\"");
        self.mark = Some(span);
        self.fix = (comment.is_none() && self.builds(span, &closed) == Some(true)).then_some(closed);
    }

    /// A character of a web page or a PDF where the assembler reads none.
    fn stray_character(&mut self) -> Option<String> {
        let mut in_string = false;
        let mut last = ' ';
        let mut stray = self.code.char_indices().filter(|(_, c)| {
            in_string ^= *c == '"' && last != '\\';
            last = *c;
            !c.is_ascii() && !in_string
        });
        let (start, first) = stray.next()?;
        let end = stray.last().unwrap_or((start, first));
        let plain = |c: char| match c {
            '\u{201c}' | '\u{201d}' => Some(("a curly quote", "\"")),
            '\u{2018}' | '\u{2019}' => Some(("a curly quote", "'")),
            '\u{2013}' | '\u{2014}' | '\u{2212}' => Some(("a long dash", "-")),
            '\u{a0}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{3000}' => Some(("a space of another kind", " ")),
            _ => None,
        };
        let Some((name, key)) = plain(first) else {
            self.mark = Some((start, start + first.len_utf8()));
            let seen = if first.is_alphanumeric() { format!("`{first}`, ") } else { String::new() };
            return Some(format!(
                "This line has a character the assembler does not read: {seen}U+{:04X}. Type the line again: text from \
                 a web page or a PDF often brings such characters along",
                first as u32
            ));
        };
        let span = (start, end.0 + end.1.len_utf8());
        let typed: String = self.code[span.0..span.1]
            .chars()
            .map(|c| plain(c).and_then(|(_, key)| key.chars().next()).unwrap_or(c))
            .collect();
        let whole = self.builds(span, &typed) == Some(true);
        self.mark = Some(if whole { span } else { (start, start + first.len_utf8()) });
        self.fix = whole.then_some(typed);
        let key = if key == " " { "a space with the space bar".to_string() } else { format!("a plain `{key}`") };
        Some(format!("This is {name} from a web page or a PDF, which the assembler does not read. Type {key} there"))
    }

    /// `DEFINE(` or `defin(`: m4 passes it by, and the assembler trips over
    /// whatever follows.
    fn nearly_define(&mut self) -> Option<String> {
        let (word, _) = self.code[self.start..].split_once('(')?;
        if word == "define" || word.contains([' ', '\t']) {
            return None;
        }
        apart(word, "define", 2)?;
        let capitals = if word.eq_ignore_ascii_case("define") { ", and capitals count" } else { "" };
        let text = format!("There is no `{word}` in m4{capitals}. Did you mean `define`?");
        self.fix_word(word, "define");
        Some(text)
    }

    /// `word` stands where an instruction goes, and is none.
    fn no_instruction(&mut self, word: &str, plain: &str) -> String {
        let function = |name: &Name| name.text == word && name.kind == Kind::Code;
        if self.desk.host.lookup(word).is_some() || self.names.iter().any(function) {
            if self.code[self.start..].trim() == word {
                self.fix_word(word, &format!("bl {word}"));
            }
            return format!("`{word}` is a function, and `bl` is what calls one: write `bl {word}`");
        }
        let register = |name: &Name| name.text == word && name.kind == Kind::Register;
        if assembler::is_register(word) || self.names.iter().any(register) {
            return format!("`{word}` is a register, and a line starts with what to do: `mov`, `add` and so on");
        }
        if let ("mod" | "rem" | "modulo", [to, a, b]) = (word.to_lowercase().as_str(), self.operands().as_slice()) {
            let [to, a, b] = [to, a, b].map(|&(start, end)| &self.code[start..end]);
            let q = self.free(if self.is_wide(to) { 'x' } else { 'w' });
            return format!(
                "No instruction gives a remainder. Divide, then take the whole parts away: write \
                 `sdiv {q}, {a}, {b}`, then `msub {to}, {q}, {b}, {a}`"
            );
        }
        if let Some((_, text)) = NOT_HERE.iter().find(|(other, _)| *other == word.to_lowercase()) {
            return text.to_string();
        }
        if word.ends_with(':') {
            return format!("`{word}` is no name for a line: a name has letters, digits and _ only");
        }
        let opening = format!("There is no instruction called `{word}`");
        if let Some((_, name)) = OTHER_NAMES.iter().find(|(other, _)| *other == word.to_lowercase()) {
            self.fix_word(word, name);
            return format!("{opening}. Did you mean `{name}`?");
        }
        // Code that names it, or an instruction after it, says it is a label.
        let next = self.code[self.start..].split_whitespace().nth(1).unwrap_or("");
        let elsewhere =
            |(line, text): (usize, &&str)| line != self.line && find(m4::strip_comment(text), word, 0).is_some();
        if (1..).zip(&self.written).any(elsewhere) || DIRECTIVES.contains(&next) || is_mnemonic(next) {
            let label = format!("{word}:");
            self.fix_word(word, &label);
            if self.fix.is_some() {
                return format!("{opening}. The name of a line ends with a colon: write `{label}`");
            }
        }
        let own = self.names.iter().filter(|name| name.kind == Kind::Macro).map(|name| (0, name.text, Some(name.line)));
        let known = COMMON.split(' ').map(|name| (1, name, None));
        let rare: Vec<String> = SUPPORTED_MNEMONICS.iter().chain(DIRECTIVES).map(|name| name.to_lowercase()).collect();
        let names = self.nearest(word, &mut own.chain(known).chain(rare.iter().map(|name| (2, name.as_str(), None))));
        self.offer(word, names, &opening, plain)
    }

    /// `word` stands where a register goes, and is none.
    fn no_register(&mut self, word: &str, plain: &str) -> String {
        if let Some(text) = self.defined_below(word) {
            return text;
        }
        let opening = format!("There is no register called `{word}`");
        let respelt = respelt(word);
        if !respelt.is_empty() {
            return self.offer(word, respelt.into_iter().map(|name| (name, None)).collect(), &opening, plain);
        }
        let own = self.names.iter().filter(|name| name.kind == Kind::Register);
        let names = self.nearest(word, &mut own.map(|name| (0, name.text, Some(name.line))));
        let free = self.free('w');
        self.offer(word, names, &opening, &plain.replace(", w19)", &format!(", {free})")))
    }

    /// Nothing gives `word` a value or an address.
    fn no_name(&mut self, word: &str, plain: &str) -> String {
        if let Some(text) = self.defined_below(word) {
            return text;
        }
        let statement = &self.code[self.start..];
        let mnemonic = statement.split_whitespace().next().unwrap_or("").to_lowercase();
        let call = mnemonic == "bl";
        if assembler::is_register(word) {
            if let Some((name, _)) = statement.split_once('=').filter(|(_, value)| value.trim() == word) {
                let right = format!("define({}, {word})", name.trim());
                self.mark = Some((self.start, self.code.len()));
                self.fix = (self.builds((self.start, self.code.len()), &right) == Some(true)).then(|| right.clone());
                return format!("A register gets its name from m4: write `{right}`");
            }
            if matches!(mnemonic.as_str(), "b" | "bl") {
                let through = if call { "blr" } else { "br" };
                self.fix_word(&statement[..mnemonic.len()], through);
                return format!("`{mnemonic}` takes a name: to go to the address in `{word}`, write `{through} {word}`");
            }
        }
        // `x = 3 / three`: a comment that has lost a slash.
        let slashed = |&(at, _): &Span| self.code[..at].trim_end().ends_with('/');
        if let Some((at, _)) = self.find(word, self.start).filter(slashed) {
            let slash = self.code[..at].trim_end().len() - 1;
            self.mark = Some((slash, slash + 1));
            self.fix = (self.builds((slash, slash + 1), "//") == Some(true)).then(|| "//".to_string());
            return format!("A comment starts with two slashes: write `// {}`", &self.code[at..]);
        }
        let to_code = call || mnemonic.starts_with('b') || mnemonic.starts_with("cb") || mnemonic.starts_with("tb");
        let theirs = call && NOT_OURS.split(' ').any(|name| name == word);
        let place = if call { "in this program or in the C library" } else { "in this program" };
        let opening = format!("There is no `{word}` {place}");
        let ours = if call { "in this program, or among the C functions the playground has" } else { place };
        let plain = plain.replacen("in this program", ours, 1);
        let respelt = respelt(word);
        if !to_code && !respelt.is_empty() {
            return self.offer(word, respelt.into_iter().map(|name| (name, None)).collect(), &opening, &plain);
        }
        let own = self.names.iter().filter(|name| !to_code || name.kind == Kind::Code);
        let own = own.map(|name| (0, name.text, Some(name.line)));
        let host = self.desk.host;
        let library = host.names().filter(|name| call && !theirs && !name.starts_with('_'));
        let names = self.nearest(word, &mut own.chain(library.map(|name| (1, name, None))));
        self.offer(word, names, &opening, &plain)
    }

    /// m4 reads from the top, and leaves what follows a `#` alone: a name with
    /// a `define` can still get here.
    fn defined_below(&mut self, word: &str) -> Option<String> {
        let put_in = |name: &&Name| name.text == word && matches!(name.kind, Kind::Register | Kind::Macro);
        let at = self.names.iter().find(put_in)?.line;
        let (start, end) = self.find(word, self.start)?;
        if at > self.line {
            return Some(format!(
                "`{word}` gets its meaning on line {at}, below this line, and m4 reads from the top: move that \
                 `define` up, above this line"
            ));
        }
        let hash = self.code[..start].rfind('#')?;
        self.mark = Some((hash, end));
        self.fix = (self.builds((hash, end), word) == Some(true)).then(|| word.to_string());
        Some(format!("After a `#`, m4 puts nothing in for a name: write `{word}` without the `#`"))
    }

    /// The names nearest to `word`, all of them as near. They come ranked, the
    /// program's own (0) before the everyday ones (1), and a rare one (2) is
    /// taken only when no other is as near. One of the program's own has its
    /// line.
    fn nearest(&self, word: &str, names: &mut dyn Iterator<Item = Ranked>) -> Vec<Offer> {
        let mut best = (usize::MAX, false);
        let mut nearest: Vec<Offer> = Vec::new();
        for (rank, name, line) in names {
            let Some(apart) = apart(word, name, reach(word)) else { continue };
            let distance = (apart, rank == 2);
            if name == word || line == Some(self.line) || distance > best {
                continue;
            }
            if distance < best {
                best = distance;
                nearest.clear();
            }
            if nearest.iter().all(|(other, _)| other != name) {
                nearest.push((name.to_string(), line));
            }
        }
        nearest
    }

    /// Ask whether one of `names` was meant, those the line builds with. With
    /// none, or with too many to be a hint, the advice stands as it was.
    fn offer(&mut self, word: &str, names: Vec<Offer>, opening: &str, plain: &str) -> String {
        self.mark = self.find(word, self.start);
        let Some(span) = self.mark else { return self.as_written(plain) };
        let mut certain = true;
        let mut fit = Vec::new();
        for (name, line) in names.into_iter().take(2 * OFFERED) {
            let builds = self.builds(span, &name);
            certain &= builds.is_some();
            if builds != Some(false) {
                fit.push((name, line));
            }
        }
        if fit.is_empty() || fit.len() > OFFERED {
            return self.as_written(plain);
        }
        let mut what = format!("{opening}. Did you mean ");
        for (i, (name, line)) in fit.iter().enumerate() {
            if i > 0 {
                what.push_str(if i + 1 < fit.len() { ", " } else { " or " });
            }
            what.push_str(&format!("`{name}`"));
            if let Some(line) = line {
                what.push_str(&format!(", on line {line}"));
                if i + 1 < fit.len() {
                    what.push(',');
                }
            }
        }
        what.push('?');
        if fit.iter().all(|(name, _)| name.eq_ignore_ascii_case(word)) {
            what.push_str(" Capitals count.");
        }
        if let ([(name, _)], true) = (fit.as_slice(), certain) {
            self.fix = Some(name.clone());
        }
        what
    }

    /// Whether the line at fault gets through with `new` in place of `span`.
    fn builds(&mut self, (start, end): Span, new: &str) -> Option<bool> {
        let text = format!("{}{new}{}", &self.code[..start], &self.code[end..]);
        let result = self.desk.build(Some((self.line, &text)))?;
        Some(result.err().is_none_or(|error| place(&error).1 != self.line))
    }

    /// A register from 19 on, which calls leave alone, that no line names.
    fn free(&self, width: char) -> String {
        let taken = |n: &u32| {
            let forms = [format!("w{n}"), format!("x{n}")];
            let named = |line: &&str| forms.iter().any(|name| find(line, name, 0).is_some());
            self.written.iter().any(named)
        };
        format!("{width}{}", (19..29).find(|n| !taken(n)).unwrap_or(19))
    }

    /// Whether an operand is an x register, or a name for one.
    fn is_wide(&self, operand: &str) -> bool {
        let body = self.names.iter().find(|name| name.text == operand).map_or(operand, |name| name.body);
        body.starts_with(['x', 'X'])
    }

    /// `text` with a register in backticks under the name the line has for it.
    fn as_written(&self, text: &str) -> String {
        let line = &self.code[self.start..];
        let mut parts: Vec<String> = text.split('`').map(str::to_string).collect();
        for part in parts.iter_mut().skip(1).step_by(2) {
            let mut out = String::new();
            let mut from = 0;
            for (start, end) in tokens(part) {
                let word = &part[start..end];
                let mut own = self.names.iter().rev().filter(|name| {
                    name.kind == Kind::Register && name.body.eq_ignore_ascii_case(word) && name.line < self.line
                });
                let name =
                    own.find(|name| find(line, name.text, 0).is_some()).filter(|_| find(line, word, 0).is_none());
                out.push_str(&part[from..start]);
                out.push_str(name.map_or(word, |name| name.text));
                from = end;
            }
            out.push_str(&part[from..]);
            *part = out;
        }
        parts.join("`")
    }

    /// Advice that ends in the one thing to write gives the fix: the smallest
    /// stretch of the line that differs from it.
    fn follow(&mut self, server: &str, what: &str) {
        let advice = what.trim_end_matches('.');
        let Some((before, right)) = advice.strip_suffix('`').and_then(|text| text.rsplit_once("write `")) else {
            return;
        };
        if right.contains('`') || before.contains("write `") {
            return;
        }
        let statement = (self.start, self.code.len());
        let first = right.split([' ', '\t', '(']).next().unwrap_or("");
        let Some((start, end)) = (if right.starts_with("//") {
            // The one slash, or the `#`, that was to open the comment.
            let mark = self.code.rfind(right.trim_start_matches(['/', ' '])).unwrap_or(self.code.len());
            let mark = self.code[..mark].rfind(['/', '#']);
            self.mark = mark.map(|at| (at, at + 1));
            self.fix = self.mark.filter(|&span| self.builds(span, "//") == Some(true)).map(|_| "//".to_string());
            return;
        } else if is_mnemonic(first) || find(self.code, first, self.start).is_some_and(|(at, _)| at == self.start) {
            Some(statement)
        } else {
            self.operand(server)
        }) else {
            return;
        };
        let wrong = &self.code[start..end];
        let (a, b) = (tokens(wrong), tokens(right));
        let same = |i: usize, j: usize| wrong[a[i].0..a[i].1].eq_ignore_ascii_case(&right[b[j].0..b[j].1]);
        let least = a.len().min(b.len());
        let mut head = (0..least).take_while(|&i| same(i, i)).count();
        let mut tail = (0..least - head).take_while(|&i| same(a.len() - 1 - i, b.len() - 1 - i)).count();
        // What is only put in, or only taken out, goes with the word next to it.
        if head == a.len() && head == b.len() {
            head = 0; // only the blanks differ
        } else if head + tail == a.len() || head + tail == b.len() {
            let word_ish = |c: char| c.is_ascii_alphanumeric() || "_.$])\"'".contains(c);
            let word = |i: usize| wrong[a[i].0..].starts_with(word_ish);
            if head > 0 && (tail == 0 || word(head - 1)) {
                head -= 1;
                // A bracket goes with what it closes.
                if wrong[a[head].0..].starts_with(']') {
                    head = (0..head).rfind(|&i| wrong[a[i].0..].starts_with('[')).unwrap_or(head);
                }
            } else if tail > 0 {
                tail -= 1;
            } else {
                return;
            }
        }
        let cut = |text: &'_ str, spans: &[Span]| -> Span {
            (spans[head].0, spans[spans.len() - 1 - tail].1.min(text.len()))
        };
        let (mut old, mut new) = (cut(wrong, &a), cut(right, &b));
        // A stretch over two operands reads as nothing: take the whole line.
        if wrong[old.0..old.1].contains(',') {
            (old, new) = ((0, wrong.len()), (0, right.len()));
        }
        let span = (start + old.0, start + old.1);
        let new = &right[new.0..new.1];
        if self.builds(span, new) == Some(true) {
            self.mark = Some(span);
            self.fix = Some(new.to_string());
        }
    }

    /// Where the word at fault is, from what the messages name: the operand
    /// the server counts, then a word in either message, then the statement.
    fn marked(&self, server: &str, what: &str) -> Option<Span> {
        if self.line == 0 {
            return None;
        }
        let inside = self.operand(server).filter(|(start, end)| start < end);
        let (start, end) = inside.unwrap_or((0, self.code.len()));
        let quoted = what.split('`').skip(1).step_by(2).chain(server.split(['`', '\'']).skip(1).step_by(2));
        quoted
            .filter(|word| !word.is_empty())
            .filter_map(|word| find(&self.code[..end], word, start))
            .next()
            .or(inside)
            .or(Some((self.start, self.code.len())))
            .filter(|(start, end)| start < end)
    }

    /// The operand a server message counts: "... at operand 2 -- `...'".
    fn operand(&self, server: &str) -> Option<Span> {
        let (_, after) = server.split_once(" at operand ")?;
        let n: usize = after.split(' ').next()?.parse().ok()?;
        self.operands().get(n.checked_sub(1)?).copied()
    }

    /// Where each operand of the statement is, without the blanks around it.
    fn operands(&self) -> Vec<Span> {
        let rest = &self.code[self.start..];
        let name = rest.find([' ', '\t']).unwrap_or(rest.len());
        assembler::split_operands(&rest[name..])
            .into_iter()
            .map(|operand| {
                let at = operand.as_ptr() as usize - self.code.as_ptr() as usize;
                (at, at + operand.len())
            })
            .collect()
    }

    fn find(&self, word: &str, from: usize) -> Option<Span> {
        find(self.code, word, from)
    }
}

/// Where `word` stands in `text` as a whole word, from an offset on.
fn find(text: &str, word: &str, from: usize) -> Option<Span> {
    let part = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '$'));
    let (first, last) = (word.chars().next(), word.chars().next_back());
    text.get(from..)?.match_indices(word).map(|(at, _)| (from + at, from + at + word.len())).find(|&(start, end)| {
        !(part(first) && part(text[..start].chars().next_back())) && !(part(last) && part(text[end..].chars().next()))
    })
}

/// The words, literals and marks of a statement, as byte offsets.
fn tokens(text: &str) -> Vec<Span> {
    let mut spans = Vec::new();
    let mut chars = text.char_indices().peekable();
    while let Some((start, c)) = chars.next() {
        if c.is_whitespace() {
            continue;
        }
        let mut end = start + c.len_utf8();
        let word = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$');
        if word(c) {
            while let Some((at, c)) = chars.next_if(|(_, c)| word(*c)) {
                end = at + c.len_utf8();
            }
        } else if c == '"' {
            for (at, c) in chars.by_ref() {
                end = at + c.len_utf8();
                if c == '"' {
                    break;
                }
            }
        }
        spans.push((start, end));
    }
    spans
}

/// The registers a word was meant for: `r0` of 32-bit ARM, and the letters O
/// and l where a digit goes.
fn respelt(word: &str) -> Vec<String> {
    let mut letters = word.chars();
    let Some(kind) = letters.next().map(|c| c.to_ascii_lowercase()) else { return Vec::new() };
    let number: String = letters
        .map(|c| match c {
            'o' | 'O' => '0',
            'l' | 'I' => '1',
            c => c,
        })
        .collect();
    let kinds: &[char] = if kind == 'r' { &['x', 'w'] } else { &[kind] };
    let respelt = kinds.iter().map(|kind| format!("{kind}{number}"));
    respelt.filter(|name| assembler::is_register(name) && !name.eq_ignore_ascii_case(word)).collect()
}

/// How far from a word a name may be: one letter in a short word already is a
/// lot of it.
fn reach(word: &str) -> usize {
    match word.trim_start_matches('.').len() {
        0 | 1 => 0,
        2..=4 => 1,
        _ => 2,
    }
}

/// How many letters are to be typed, dropped, changed or swapped with the next
/// to turn one word into another, up to `most`. Capitals are free: they rank a
/// name first. Two changes are taken only for a word whose first letter is
/// right, as a typing mistake's nearly always is.
fn apart(a: &str, b: &str, most: usize) -> Option<usize> {
    let (a, b) = (a.to_ascii_lowercase().into_bytes(), b.to_ascii_lowercase().into_bytes());
    // One letter stands for too many words to be offered for another.
    if a.len().abs_diff(b.len()) > most || a != b && b.len() < 2 {
        return None;
    }
    // The last three rows of the edit distance: a swap looks two rows back.
    let mut rows = [Vec::new(), Vec::new(), (0..=b.len()).collect::<Vec<usize>>()];
    for i in 0..a.len() {
        rows.rotate_left(1);
        let mut row = vec![i + 1];
        for j in 0..b.len() {
            let mut least = (rows[1][j] + usize::from(a[i] != b[j])).min(rows[1][j + 1] + 1).min(row[j] + 1);
            if i > 0 && j > 0 && a[i] == b[j - 1] && a[i - 1] == b[j] {
                least = least.min(rows[0][j - 1] + 1);
            }
            row.push(least);
        }
        rows[2] = row;
    }
    let first = |word: &[u8]| word.iter().copied().find(|c| *c != b'.');
    Some(rows[2][b.len()]).filter(|&n| n <= most && (n < 2 || first(&a) == first(&b)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_swap_a_drop_a_slip_and_an_extra_letter_are_one_change_each() {
        for typed in ["pirntf", "prinf", "prontf", "printtf"] {
            assert_eq!(apart(typed, "printf", 2), Some(1), "{typed}");
        }
        assert_eq!(apart("PRINTF", "printf", 2), Some(0));
        assert_eq!(apart("pritn", "printf", 2), Some(2));
        assert_eq!(apart("puts", "printf", 2), None);
    }

    fn record(source: &str) -> Mistake {
        let host = HostTable::new();
        read(source, &host, pipeline::assemble_hosted(source, &host).err().expect("a refusal"))
    }

    const HEAD: &str = "        .text\n        .global main\nmain:   ";

    #[test]
    fn thousands_of_errors_cost_no_more_than_the_budget() {
        // Every line misspells a call, and the program is as long as the editor
        // takes. The first name still gets its neighbour, with no fix: there is
        // no budget left to build the line again.
        let source = format!("{HEAD}{}        ret\n", "bl      prinf\n        ".repeat(1024 * 1024 / 22));
        let started = std::time::Instant::now();
        let mistake = record(&source);
        assert_eq!((mistake.line, mistake.column, mistake.length), (3, 17, 5));
        assert!(mistake.what.ends_with("Did you mean `printf`?"), "{}", mistake.what);
        assert_eq!(mistake.fix, None);
        // Building it once takes under a second here, in the test profile.
        assert!(started.elapsed().as_secs() < 20, "{:?}", started.elapsed());
    }

    #[test]
    fn names_that_do_not_fit_the_place_are_not_offered() {
        // `fmt` is data and `size` a number: a call goes to neither.
        let fmtt = record(&format!("{HEAD}bl      fmtt\n        ret\n        .data\nfmt:    .word 5\n"));
        assert_eq!(
            fmtt.what,
            "There is no `fmtt` in this program, or among the C functions the playground has. Check the spelling, and \
             that the line it names starts with `fmtt:`."
        );
        // sub takes three registers and mul too, but only sub takes a number.
        assert_eq!(record(&format!("{HEAD}sbu     x0, x1, 5\n        ret\n")).fix.as_deref(), Some("sub"));
        // A real C function is no misspelling of another.
        let real = record(&format!("{HEAD}bl      strdup\n        ret\n"));
        assert!(!real.what.contains("Did you mean"), "{}", real.what);
    }

    #[test]
    fn a_colon_is_offered_only_where_the_line_is_a_label() {
        let named = |line: &str| format!("{HEAD}{line}\n        b       total\n        ret\n");
        assert_eq!(record(&named("nop\ntotal   mov     x0, 1")).fix.as_deref(), Some("total:"));
        let sum = record(&named("nop\ntotal:  nop\n        totl    x0, x1"));
        assert!(!sum.what.contains("colon"), "{}", sum.what);
    }

    #[test]
    fn more_than_three_neighbours_are_a_list_and_no_hint() {
        let labels: String = (1..=5).map(|n| format!("loop{n}:  nop\n")).collect();
        let mistake = record(&format!("{HEAD}b       loop\n{labels}        ret\n"));
        assert_eq!(
            mistake.what,
            "There is no `loop` in this program. Check the spelling, and that the line it names starts with `loop:`."
        );
    }

    #[test]
    fn a_label_with_a_blank_before_its_colon_is_a_name_too() {
        let mistake = record(&format!("{HEAD}b       lopo\nloop :  ret\n"));
        assert_eq!(mistake.what, "There is no `lopo` in this program. Did you mean `loop`, on line 4?");
    }

    #[test]
    fn a_short_word_has_no_far_neighbour() {
        assert_eq!(reach("b"), 0);
        assert_eq!(reach("cmp"), 1);
        assert_eq!(apart("cmp", "csel", reach("cmp")), None);
        assert_eq!(apart("total", "local", 2), None, "two changes and another first letter");
        assert_eq!(apart("bb", "b", 1), None, "one letter is no hint");
    }
}
