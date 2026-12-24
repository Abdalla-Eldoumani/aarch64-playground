//! What a student reads when a program does not build: one record for every
//! refusal, made from the source and from the error that stopped the build.
//!
//! An error arrives as the server's own line and one plain line of advice.
//! `read` finds the one the server prints first, the word at fault on the line
//! as the student wrote it, and the name that was meant. `Reader::certain` is
//! the one rule for a fix: that the line builds with it is not enough.

use crate::assembler::{self, any_of, is_mnemonic, listed, SUPPORTED_MNEMONICS};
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

/// The instructions course programs are made of, and then the directives, the
/// everyday ones first. One of these is offered before any other as far away.
const COMMON: &str = "mov add sub mul sdiv udiv msub madd cmp b bl ret ldr str ldp stp cbz cbnz b.eq b.ne b.lt \
     b.le b.gt b.ge lsl lsr asr and orr eor neg mvn ldrb strb ldrh strh ldrsw ldrsb ldrsh adr adrp tst csel cset \
     sxtw sxtb sxth uxtw uxtb uxth ands subs adds bic tbz tbnz blr br svc nop fadd fsub fmul fdiv fmov fcmp scvtf \
     fcvtzs fcvt fneg fabs fsqrt";
const COMMON_DIRECTIVES: &str = ".text .data .bss .section .global .balign .align .string .asciz .ascii .byte .hword .word .quad .double \
     .float .single .skip .equ .set";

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
    ("jump", "b"),
    ("goto", "b"),
    ("bal", "b"),
    ("call", "bl"),
    ("return", "ret"),
    ("beqz", "cbz"),
    ("bnez", "cbnz"),
    ("branch", "b"),
    ("li", "mov"),
    ("lw", "ldr"),
    ("sw", "str"),
    ("addi", "add"),
    ("subi", "sub"),
    ("addf", "fadd"),
    ("subf", "fsub"),
    ("mulf", "fmul"),
    ("divf", "fdiv"),
];

/// Words of other assemblers for what takes a whole line here.
const NOT_HERE: &[(&str, &str)] = &[
    ("push", "There is no push: `stp x29, x30, [sp, -16]!` puts two registers on the stack"),
    ("pop", "There is no pop: `ldp x29, x30, [sp], 16` takes two registers off the stack"),
    ("inc", "There is no inc: `add w19, w19, 1` adds 1 to a register"),
    ("dec", "There is no dec: `sub w19, w19, 1` takes 1 from a register"),
    ("la", "There is no la: `ldr x0, =label` puts the address of a label in a register"),
    ("if", "There is no if: `cmp` compares two values, and a branch such as `b.lt label` goes by what it found"),
    ("while", "There is no while: `cmp` compares two values, and a branch such as `b.lt label` goes back to a label"),
    ("for", "There is no for: `cmp` compares two values, and a branch such as `b.lt label` goes back to a label"),
];

/// The registers with a name of their own.
const NAMED_REGISTERS: &str = "sp xzr wzr";

/// Functions the servers' C library has and the playground does not: every one
/// that could pass for a misspelling of one it has, and the best known others.
const NOT_OURS: &str = "abort accept access acos acosf acosl alarm asctime asin asprintf atan atan2 atanf atanl atexit atoll \
     bind brk bzero cabs cacos callrpc cbrt ccos ccosf ccosh ccosl ceil cexp cfree chdir clearerr clock \
     clock_gettime clog clog10 close connect copysign cosf cosh coshf coshl cosl cpow csin csqrt ctan ctime \
     difftime div dprintf drand48 dup dup2 execl execle execlp execv execve execvp exp10 exp2 exp2f exp2l \
     expf expl expm1 fabsf fabsl fchmod fcntl fdim fdopen feof ferror fgetpos fgetwc fgetws fileno finite \
     flock floorf floorl fma fmax fmin fmodf fmodl fopen64 fork fputwc fputws fread freopen frexp fscanf \
     fseek fsetpos fsopen fsqrt fstat ftell ftime fwide fwprintf getcpu getcwd getdelim getenv getline \
     getpid getppid getpt getpw gets gettimeofday getw getwc getwchar getwd gmtime hsearch hypot ioctl \
     isalnum isalpha_l isatty isblank iscntrl isdigit_l isgraph islower isprint ispunct isspace_l isupper \
     iswalpha iswdigit iswspace iswxdigit isxdigit kill ldexp ldiv listen llabs lldiv llogb llround \
     localtime log10f log10l log1p log1pf log1pl log2 log2f log2l logb logbf logbl logf login logl longjmp \
     lrintf lround lsearch lseek lstat mallopt mblen mbstowcs mbtowc memccpy memchr memmem mempcpy mkdir \
     mktime mmap modf mprotect munmap nan nanosleep nearbyint open pause pclose perror pipe poll popen pow10 \
     powf powl pthread_create pthread_exit pthread_join pthread_mutex_init pthread_mutex_lock \
     pthread_mutex_unlock putmsg putw putwc putwchar pwrite qsort_r raise rand_r random read recv remainder \
     remove rename rewind rint rintf rmdir round rtime sbrk scalb scalbf scalbnf select sem_init sem_post \
     sem_wait send setbuf setenv setjmp setvbuf sigaction signal sincosf sincosl sinf sinh sinhf sinhl sinl \
     sleep socket sqrtf sqrtl srand48 srandom sscanf stat stime stpcpy stpncpy strcasecmp strcasestr strcoll \
     strcspn strdup strerror strfry strftime strlcat strlcpy strncasecmp strncat strndup strnlen strpbrk \
     strrchr strsep strspn strtod strtod_l strtof strtof_l strtok_r strtol_l strtold strtoll strtoq strtoul \
     strtoull strtouq strxfrm swprintf swscanf syncfs system tanf tanh tanhf tanhl tanl tcgetattr tcsetattr \
     timegm times tmpfile tmpnam tolower_l toupper_l towlower towupper trunc tsearch ungetc unlink utime \
     valloc vfork vfprintf vprintf vscanf vsnprintf vsprintf wait waitpid wcstombs wctomb wmemcmp wmemcpy \
     wmemmove wmemset wprintf write wscanf";

/// What GNU m4 defines besides the words the playground reads.
const M4_WORDS: &str = "eval incr decr len index substr translit regexp patsubst format include sinclude shift changequote \
     syscmd esyscmd sysval maketemp mkstemp m4exit m4wrap errprint dumpdef traceon traceoff pushdef popdef defn builtin \
     indir debugmode debugfile";

/// The functions gcc links only when its line ends in `-lm`.
const IN_LIBM: &str = "sqrt pow sin cos tan log log10 exp floor fabs fmod sincos";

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
    let raw = line.checked_sub(1).and_then(|i| written.get(i)).copied().unwrap_or("");
    let code = m4::strip_comment(raw).trim_end();
    let mut reader = Reader {
        names: names(&written),
        written,
        desk,
        line,
        raw,
        code,
        start: code.len() - m4::after_labels(code).len(),
        mark: None,
        server_takes_it: false,
        fix: None,
    };
    let mut what = reader.explain(server.as_deref().unwrap_or_default(), plain);
    if !what.ends_with(any_of(".?:")) {
        what.push('.');
    }
    // An instruction or a register at the front keeps its small letters.
    let first = what.split(' ').next().unwrap_or("");
    if is_mnemonic(first) || assembler::is_register(first) || first.starts_with('.') {
        what.insert(first.len(), '`');
        what.insert(0, '`');
    } else if let Some(first) = what.get_mut(..1) {
        first.make_ascii_uppercase();
    }
    what.push_str(&reader.stands_for(&what).or_else(|| reader.by_macro()).unwrap_or_default());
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
        server: server.filter(|_| !reader.server_takes_it),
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
            if !rest.starts_with(any_of(".#")) && !gives_value(rest) {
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
    let word = statement.split(any_of(" \t(")).next().unwrap_or("");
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

const ANY: &[Kind] = &[Kind::Code, Kind::Data, Kind::Number, Kind::Register, Kind::Macro];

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
            let name = cut(rest, (0, rest.len() - after.len() - 1)).trim_end();
            add(name, if code { Kind::Code } else { Kind::Data }, "");
            rest = after.trim_start();
        }
        match *split(rest, " \t,").as_slice() {
            [".text", ..] => code = true,
            [".data" | ".bss" | ".section", ref name @ ..] => {
                code = name.first().is_some_and(|name| name.starts_with(".text"));
            }
            [".equ" | ".set" | ".equiv", name, ..] => add(name, Kind::Number, ""),
            [".comm" | ".lcomm", name, ..] => add(name, Kind::Data, ""),
            [name, ".req", register] => add(name, Kind::Register, register),
            [word, ..] if word.starts_with("define(") => {
                let inside = from(rest, "define(".len()).trim_end().trim_end_matches(')');
                if let Some((name, body)) = inside.split_once(',') {
                    let mut body = unquoted(body);
                    // m4 leaves what follows a second comma alone.
                    if body.starts_with(',') {
                        body = "";
                    }
                    let kind = if assembler::is_register(body) { Kind::Register } else { Kind::Macro };
                    add(unquoted(name), kind, body);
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

/// The name or the text of a `define` without its m4 quotes.
fn unquoted(text: &str) -> &str {
    let text = text.trim();
    text.strip_prefix('`').and_then(|text| text.strip_suffix('\'')).unwrap_or(text)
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
    match *split(m4::strip_comment(text), " \t").as_slice() {
        [".global" | ".globl", word, ..] if word != "main" && apart(word, "main", 1).is_some() => Some(word),
        _ => None,
    }
}

struct Reader<'a> {
    desk: Desk<'a>,
    /// Every line, its block comments blanked.
    written: Vec<&'a str>,
    names: Vec<Name<'a>>,
    line: usize,
    /// The line at fault, the same up to its comment, and where its statement
    /// starts.
    raw: &'a str,
    code: &'a str,
    start: usize,
    /// The word at fault, as byte offsets in the line.
    mark: Option<(usize, usize)>,
    /// Whether the words that came with the error are not the server's after
    /// all: it builds this line, or has other words for it.
    server_takes_it: bool,
    fix: Option<String>,
}

type Span = (usize, usize);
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
            // `.string %d"` has another mistake, and gas other words for it.
            let text = self.open_string();
            self.server_takes_it = text.is_some();
            return text.unwrap_or_else(|| self.close_string(plain));
        }
        // Vector forms have words of their own for these two.
        let a_vector = |word: &&str| {
            let number = word.strip_prefix(any_of("vV")).and_then(|rest| rest.split_once('.'));
            number.is_some_and(|(number, _)| number.parse::<u8>().is_ok())
        };
        let theirs = server.starts_with("comma expected") || server.starts_with("expected a register or register list");
        self.server_takes_it = theirs && parts(self.code).iter().any(a_vector);
        // In GNU m4's order m4 refuses the word itself, and says more.
        if !plain.contains("m4 ") {
            if let Some(text) = self.of_m4() {
                return text;
            }
        }
        let of_the_line = [
            Self::stray_character,
            Self::open_string,
            Self::nearly_define,
            Self::bare,
            Self::whole_word,
            Self::comma_first,
            Self::last_bang,
            Self::as_in_c,
            Self::note,
            Self::empty_name,
            Self::cut_off,
        ];
        for look in of_the_line {
            if let Some(text) = look(self) {
                return self.sound(text);
            }
        }
        let named = |opening: &str| plain.strip_prefix(opening)?.split_once('`').map(|(name, _)| name);
        if let Some(word) = named("There is no instruction called `") {
            return self.no_instruction(word, plain);
        }
        if let Some(word) = named("There is no directive called `") {
            let bare = word.trim_start_matches('.');
            let names = match is_mnemonic(bare) {
                true => vec![(bare.to_string(), None)], // `.bne`
                false => self.nearest(word, &[], &[COMMON_DIRECTIVES], DIRECTIVES),
            };
            return self.offer(word, names, &format!("There is no directive called `{word}`"), plain);
        }
        if let Some(word) = named("There is no register called `") {
            return self.no_register(word, plain);
        }
        if let Some(word) = named("There is no `") {
            // `ldr x0, buf, 8` and `add x0, x1, n, y`: GAS stops at what follows
            // the name, before it or ld looks for that.
            let after = self.find(word).and_then(|(_, end)| from(self.code, end).trim_start().strip_prefix(','));
            let shift = |after: &str| assembler::is_modifier(after.trim(), true) && after.ends_with(|c: char| c.is_ascii_digit());
            self.server_takes_it |= word.starts_with('@') || server.starts_with("undefined ") && after.is_some_and(|after| !shift(after));
            return self.no_name(word, plain);
        }
        let what = self.as_written(plain);
        self.follow(server, &what);
        self.sound(what)
    }

    /// The statement at fault, from after its label to its comment.
    fn statement(&self) -> &'a str {
        from(self.code, self.start)
    }

    /// The first name of the program spelt so that is one of `kinds`.
    fn named(&self, word: &str, kinds: &[Kind]) -> Option<&Name<'a>> {
        self.names.iter().find(|name| name.text == word && kinds.contains(&name.kind))
    }

    /// Whether a line but the one at fault has `word`.
    fn elsewhere(&self, word: &str) -> bool {
        let has = |(line, text): (usize, &&str)| line != self.line && parts(m4::strip_comment(text)).contains(&word);
        (1..).zip(&self.written).any(has)
    }

    /// A line that is a macro's name alone, or a call of one: the statement at
    /// fault, one of several perhaps, stands where the macro is defined.
    fn by_macro(&self) -> Option<String> {
        let word = *parts(self.statement()).first()?;
        let rest = from(self.statement(), word.len());
        let call = rest.is_empty() || rest.starts_with('(') && rest.ends_with(')');
        let line = self.named(word, &[Kind::Macro])?.line;
        let told = format!(" `{word}` writes that line: look at its `define` on line {line}.");
        (call && self.fix.is_none()).then_some(told)
    }

    /// `define(i_r, 19)`: a message about the 19, on a line that has none, says
    /// where it comes from.
    fn stands_for(&self, what: &str) -> Option<String> {
        let in_words = |name: &&Name| {
            name.kind == Kind::Macro
                && name.line < self.line
                && quoted(what, "`").contains(&name.body)
                && self.find(name.text).is_some()
                && self.find(name.body).is_none()
        };
        let name = self.names.iter().find(in_words)?;
        Some(format!(" `{}` stands for `{}`: see its `define` on line {}.", name.text, name.body, name.line))
    }

    /// Mark `span`, and offer `new` for it when that is certain. Nothing else
    /// sets a fix.
    fn mend(&mut self, span: Span, new: &str) {
        self.mark = Some(span);
        self.fix = self.certain(span, new).then(|| new.to_string());
    }

    /// The rule for a fix: whether the line with `new` in place of `span` is
    /// the one the student meant.
    /// - It has every word the student wrote, in their order, and no other.
    ///   Marks and blanks may change, a word may get its right spelling, and a
    ///   register its other width.
    /// - It says something: no operand is empty, nothing is copied to or
    ///   compared with itself, and no `ret` goes to a value.
    /// - No other line would do as well (`is_only`).
    /// - It builds.
    fn certain(&mut self, span: Span, new: &str) -> bool {
        let line = self.with(span, new);
        let (old, now) = (words(self.code), words(&line));
        let same = letters(self.code) == letters(&line) || old.len() == now.len() && old.iter().zip(&now).all(|(a, b)| mends(a, b));
        same && says_something(&line) && self.is_only(&line, &old, &now) && self.builds(span, new) == Some(true)
    }

    /// Whether the line at fault can only have been meant as `line`, as far as
    /// it can be told.
    fn is_only(&mut self, line: &str, old: &[&str], now: &[&str]) -> bool {
        // A line that breaks off inside its brackets or its text may have been
        // going on. A text that ends in a new line has come to its end.
        match line.strip_prefix(self.code) {
            Some("]") => return false,
            Some("\"") if !self.code.ends_with("\\n") => return false,
            _ => {}
        }
        // `[x1 1]` may be `[x11]` as well as `[x1, 1]`.
        for pair in tokens(self.code).windows(2) {
            let (a, b) = (cut(self.code, pair[0]), cut(self.code, pair[1]));
            let blank = pair[0].1 < pair[1].0 && pair[0].0 > self.start;
            if blank && a.ends_with(is_part) && b.starts_with(is_part) {
                let (span, whole) = ((pair[0].0, pair[1].1), format!("{a}{b}"));
                if self.with(span, &whole) != line && self.builds(span, &whole) == Some(true) {
                    return false;
                }
            }
        }
        // One word after a slash may be a name that is misspelt.
        let comment = from(line, m4::strip_comment(line).len());
        if !comment.is_empty() && words(comment).len() < 2 {
            return false;
        }
        for (a, b) in old.iter().zip(now).filter(|(a, b)| old.len() == now.len() && a != b) {
            // A name that other lines have too is no slip of the hand, and
            // neither is `j_r` beside `i_r`.
            let one_letter = a.len() == b.len() && a.find('_') == Some(1) && from(a, 1) == from(b, 1);
            if self.named(b, ANY).is_some() && (one_letter || self.elsewhere(a)) {
                return false;
            }
        }
        true
    }

    /// A line the advice says to write has to get through too. Advice that
    /// does not hold stops before it.
    fn sound(&mut self, mut what: String) -> String {
        let Some((before, after)) = what.split_once("write `") else { return what };
        let mut parts = after.split('`');
        let mut line = parts.next().unwrap_or("").to_string();
        if parts.next() == Some(", then ") {
            line = format!("{line}\n{}", parts.next().unwrap_or(""));
        }
        let first = line.split(any_of(" (")).next().unwrap_or("");
        let whole = first != line && is_mnemonic(first) || first == "define";
        let kept = before.trim_end_matches(any_of(" :,")).len();
        if whole && self.builds((self.start, self.code.len()), &line) == Some(false) {
            self.fix = None;
            what.truncate(kept);
        }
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
        if let Some(span) = find(self.code, word, 0) {
            self.mend(span, new);
        }
    }

    /// Mark the text that has no closing quote, and offer one at its end. A
    /// `//` in it may be the comment that was to follow, so then the student
    /// says where it ends.
    fn close_string(&mut self, plain: &str) -> String {
        let mut open = None;
        let mut escaped = false;
        for (at, c) in self.code.char_indices() {
            if c == '"' && !escaped {
                open = if open.is_some() { None } else { Some(at) };
            }
            escaped = c == '\\' && !escaped;
        }
        let Some(start) = open else { return plain.to_string() };
        let rest = from(self.code, start);
        let comment = rest.find("//");
        let text = cut(rest, (0, comment.unwrap_or(rest.len()))).trim_end();
        let end = start + text.len();
        if text.ends_with('\'') && text.matches('\'').count() == 1 {
            self.mend((end - 1, end), "\"");
            return "This text opens with a `\"` and ends with a `'`: put a `\"` there".to_string();
        }
        self.mark = Some((start, end));
        if comment.is_none() {
            self.mend((start, end), &format!("{text}\""));
        }
        plain.to_string()
    }

    /// `.string Hello\n"`: the text has its closing quote only.
    fn open_string(&mut self) -> Option<String> {
        let (word, text) = self.statement().split_once(any_of(" \t"))?;
        let text = text.trim_start();
        if !matches!(word, ".string" | ".asciz" | ".ascii") || text.find('"').is_none_or(|at| at + 1 < text.len()) {
            return None;
        }
        let first = *split(text, " \"").first()?;
        let start = self.code.len() - text.len();
        self.mend((start, start + first.len()), &format!("\"{first}"));
        Some(format!("This text has no opening quote: put a `\"` before `{first}`"))
    }

    /// `%w1` and `$4`, as other assemblers write a register and a number.
    fn bare(&mut self) -> Option<String> {
        let sign = any_of("%$");
        let span = self.operands().into_iter().find(|&span| cut(self.code, span).starts_with(sign))?;
        let text = cut(self.code, span);
        let word = text.trim_start_matches(sign);
        if !assembler::is_register(word) && !word.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        self.mend(span, word);
        let sign = cut(text, (0, text.len() - word.len()));
        Some(format!("Another assembler has the `{sign}` there, and this one does not: write `{word}`"))
    }

    /// `i _r` and `. global`: a word with a blank in it.
    fn whole_word(&mut self) -> Option<String> {
        for pair in tokens(self.code).windows(2) {
            let (a, b) = (cut(self.code, pair[0]), cut(self.code, pair[1]));
            if pair[0].1 == pair[1].0 {
                continue;
            }
            let word = format!("{a}{b}");
            let known = |word: &str| assembler::is_register(word) || self.named(word, ANY).is_some();
            let starts = pair[0].0 == self.start;
            let statement = starts && (is_mnemonic(&word) || word == "define" || DIRECTIVES.contains(&word.as_str()));
            let called = self.statement().starts_with("bl") && self.desk.host.lookup(&word).is_some();
            // The name of this line, which another line has in one piece.
            let label = starts && from(self.code, pair[1].1).trim_start().starts_with(any_of(":=")) && self.elsewhere(&word);
            if !known(a) && !known(b) && (statement || label || !is_mnemonic(a) && (known(&word) || called)) {
                self.mend((pair[0].0, pair[1].1), &word);
                return Some(format!("A blank has come into `{word}`: write it as one word"));
            }
        }
        None
    }

    /// `.skip 4 the count`: a note with no `//` before it, or with another mark.
    fn note(&mut self) -> Option<String> {
        let (mut words, mut at) = (0, self.code.len());
        for &(start, end) in tokens(self.code).iter().rev() {
            let word = cut(self.code, (start, end));
            let known = is_mnemonic(word) || assembler::is_modifier(word, true) || assembler::is_register(word);
            if start <= self.start || !word.bytes().all(|b| b.is_ascii_alphabetic()) || known || self.named(word, ANY).is_some() {
                break;
            }
            (words, at) = (words + 1, start);
        }
        let before = cut(self.code, (0, at)).trim_end();
        let start = before.trim_end_matches(any_of("/#-")).len();
        let commented = format!("// {}", from(self.code, at));
        if words < 2 || before.ends_with(',') || self.builds((start, self.code.len()), &commented) != Some(true) {
            return None;
        }
        self.slashes(start, before.len(), at);
        Some(format!("A comment starts with two slashes: write `{commented}`"))
    }

    /// Put `//` in place of the marks from `start` to `end`, or mark the note
    /// at `at` when it has none.
    fn slashes(&mut self, start: usize, end: usize, at: usize) {
        if start < end {
            self.mend((start, end), "//");
        } else {
            self.mark = Some((at, self.code.len()));
        }
    }

    /// `add w0, w1; w2`: a `;` where a comma goes, which opens a comment.
    fn cut_off(&mut self) -> Option<String> {
        let rest = from(self.raw, self.code.len()).trim_start().strip_prefix(';')?;
        let end = (self.code.len(), self.code.len());
        if self.builds(end, &format!(",{}", m4::strip_comment(rest))) != Some(true) {
            return None;
        }
        let at = self.raw.len() - rest.len();
        self.mark = Some((at - 1, at));
        Some("A `;` opens a comment, so the line ends before it: a comma goes there".to_string())
    }

    /// A name whose `define` puts nothing in its place: `define(i_r,, w19)`.
    fn empty_name(&mut self) -> Option<String> {
        let nothing = |name: &&Name| {
            name.kind == Kind::Macro && name.body.is_empty() && name.line < self.line && self.find(name.text).is_some()
        };
        let &Name { text, line, .. } = self.names.iter().find(nothing)?;
        self.mark = self.find(text);
        Some(format!("`{text}` stands for nothing: look at its `define` on line {line}, which goes as in `define({text}, w19)`"))
    }

    /// `mov x0, eval(16 + 8)`: a word of m4 that the server's m4 knows.
    fn of_m4(&mut self) -> Option<String> {
        let call = |&(start, end): &Span| from(self.code, end).starts_with('(') && listed(M4_WORDS, cut(self.code, (start, end)));
        let span = tokens(self.code).into_iter().find(call)?;
        self.mark = Some(span);
        self.server_takes_it = true;
        let word = cut(self.code, span);
        let value = if listed("eval incr decr len index", word) { ": write what it comes to" } else { "" };
        Some(format!("`{word}` is a word of m4 that works on the servers and not in the playground{value}"))
    }

    /// `bl, printf`
    fn comma_first(&mut self) -> Option<String> {
        let (word, operands) = self.statement().split_once(',')?;
        let word = word.trim_end();
        if !is_mnemonic(word) || operands.trim().is_empty() {
            return None;
        }
        let blank = if operands.starts_with(any_of(" \t")) { "" } else { " " };
        self.mend((self.start, self.code.len() - operands.len()), &format!("{word}{blank}"));
        Some(format!("No comma goes after the instruction's name: write `{word} {}`", operands.trim()))
    }

    /// `[sp], 16!`, which GAS takes with a warning.
    fn last_bang(&mut self) -> Option<String> {
        let statement = self.statement().strip_suffix('!')?;
        let number = from(statement, statement.rfind(']')? + 1).strip_prefix(',').filter(|number| !number.contains('['))?;
        let end = self.code.len();
        self.mend((end - 1 - number.trim_start().len(), end), number.trim());
        self.server_takes_it = true;
        Some(format!("An address with its number after the `]` takes no `!`: write `{statement}`"))
    }

    /// `sum_r = sum_r + w9` and `i_r += 1`: C, where an instruction goes.
    fn as_in_c(&mut self) -> Option<String> {
        let statement = (self.start, self.code.len());
        let words = parts(self.statement());
        let address = |to: &str, label: &str| format!("ldr {to}, ={label}");
        let opening;
        let (reason, right) = match *words.as_slice() {
            ["ldr", "=", label, ",", to] => ("`ldr` takes the register first", address(to, label)),
            ["adrp", to, ",", "=", label] => ("Only `ldr` takes an `=`", address(to, label)),
            [name, equ, ref value @ ..] if equ.eq_ignore_ascii_case("equ") && !value.is_empty() => {
                ("A name gets its value with an `=`", format!("{name} = {}", value.join(" ")))
            }
            ["ldr", to, ",", label, "="] => {
                self.mend(statement, &address(to, label));
                ("The `=` goes before the name", address(to, label))
            }
            ["ldr", to, ",", mark @ ("&" | "#"), label] if self.named(label, ANY).is_some() => {
                opening = format!("The address of `{label}` goes in with an `=`, not a `{mark}`");
                (&*opening, address(to, label))
            }
            [name, to, ",", "*", from] if name.starts_with("ldr") || name == "mov" => {
                self.server_takes_it |= name != "mov"; // GAS names the `*` of a load
                ("What a register points at goes in square brackets", format!("ldr {to}, [{from}]"))
            }
            [to, ref rest @ ..] if assembler::is_register(to) || self.named(to, &[Kind::Register]).is_some() => {
                let (from, op, by) = match *rest {
                    ["=", value] => (value, "", ""),
                    ["=", from, op, by] => (from, op, by),
                    ["=", from, "<", "<", by] => (from, "<<", by),
                    ["=", from, ">", ">", by] => (from, ">>", by),
                    [op, "=", by] => (to, op, by),
                    ["+", "+"] | ["-", "-"] => (to, rest[0], "1"),
                    ["=", ..] => ("", "=", ""),
                    _ => return None,
                };
                self.mark = Some(statement);
                opening = format!("`{to}` is a register, and an instruction gives it its value");
                let name = match op {
                    "" => "mov",
                    "+" => "add",
                    "-" => "sub",
                    "*" => "mul",
                    "/" => "sdiv",
                    "&" => "and",
                    "|" => "orr",
                    "^" => "eor",
                    "<<" => "lsl",
                    ">>" => "asr",
                    _ => return Some(format!("{opening}, one step to a line")),
                };
                let comma = if by.is_empty() { "" } else { ", " };
                (&*opening, format!("{name} {to}, {from}{comma}{by}"))
            }
            _ => return None,
        };
        Some(format!("{reason}: write `{right}`"))
    }

    /// A character of a web page or a PDF where the assembler reads none.
    fn stray_character(&mut self) -> Option<String> {
        let mut in_string = false;
        let mut last = ' ';
        let mut stray = None;
        let mut end = 0;
        for (at, c) in self.code.char_indices() {
            in_string ^= c == '"' && last != '\\';
            last = c;
            if !c.is_ascii() && !in_string {
                stray = stray.or(Some((at, c)));
                end = at + c.len_utf8();
            }
        }
        let (start, first) = stray?;
        let one = (start, start + first.len_utf8());
        let plain = |c: char| match c {
            '\u{201c}' | '\u{201d}' => Some(("a curly quote", "\"")),
            '\u{2018}' | '\u{2019}' => Some(("a curly quote", "'")),
            '\u{2013}' | '\u{2014}' | '\u{2212}' => Some(("a long dash", "-")),
            '\u{a0}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{3000}' => Some(("a space of another kind", " ")),
            _ => None,
        };
        let Some((name, key)) = plain(first) else {
            self.mark = Some(one);
            let seen = if first.is_alphanumeric() { format!("`{first}`, ") } else { String::new() };
            return Some(format!(
                "This line has a character the assembler does not read: {seen}U+{:04X}. Type the line again: text from \
                 a web page or a PDF often brings such characters along",
                first as u32
            ));
        };
        let mut typed = String::new();
        for c in cut(self.code, (start, end)).chars() {
            match plain(c) {
                Some((_, key)) => typed.push_str(key),
                None => typed.push(c),
            }
        }
        self.mend((start, end), &typed);
        if self.fix.is_none() {
            self.mark = Some(one);
        }
        let key = if key == " " { "a space with the space bar".to_string() } else { format!("a plain `{key}`") };
        Some(format!("This is {name} from a web page or a PDF, which the assembler does not read. Type {key} there"))
    }

    /// `DEFINE(` or `defin(`: m4 passes it by, and the assembler trips over
    /// whatever follows. And `define i_r, w19`, or with the `(` left out.
    fn nearly_define(&mut self) -> Option<String> {
        let statement = self.statement();
        let word = statement.split_once('(').map_or("", |(word, _)| word);
        let word = if word.contains(any_of(" \t")) { "" } else { word };
        if let Some(rest) = statement.strip_prefix("define").filter(|_| word.is_empty()) {
            let inside = rest.trim_start_matches(any_of(" \t([{")).trim_end_matches(any_of(")]} \t"));
            if let [name, body] = *split(inside, " \t,").as_slice() {
                let right = format!("define({name}, {body})");
                self.mend((self.start, self.code.len()), &right);
                return Some(format!("A `define` has its `(` right after the word and a `)` at the end: write `{right}`"));
            }
        }
        if word == "define" {
            return None;
        }
        let capitals = if apart(word, "define", 2)? == 0 { ", and capitals count" } else { "" };
        self.fix_word(word, "define");
        Some(format!("There is no `{word}` in m4{capitals}. Did you mean `define`?"))
    }

    /// `word` stands where an instruction goes, and is none.
    fn no_instruction(&mut self, word: &str, plain: &str) -> String {
        let statement = self.statement();
        if statement.ends_with('{') {
            return format!("A function starts with its name and a colon: write `{word}:`"); // `main() {`
        }
        if self.desk.host.lookup(word).is_some() || self.named(word, &[Kind::Code]).is_some() {
            if statement == word {
                self.fix_word(word, &format!("bl {word}"));
            }
            return format!("`{word}` is a function, and `bl` is what calls one: write `bl {word}`");
        }
        if assembler::is_register(word) || self.named(word, &[Kind::Register]).is_some() {
            let typed = split(statement, " \t").first().copied().unwrap_or(word);
            let names = self.nearest(typed, &[], &[COMMON, COMMON_DIRECTIVES], &[]);
            let text = format!("`{typed}` is a register, and a line starts with what to do: `mov`, `add` and so on");
            return self.offer(typed, names, &text, &text);
        }
        let small = word.to_lowercase();
        if let ("mod" | "rem" | "modulo", [to, a, b]) = (small.as_str(), self.operands().as_slice()) {
            let [to, a, b] = [to, a, b].map(|span| cut(self.code, *span));
            let q = self.free(if self.is_wide(to) { 'x' } else { 'w' });
            return format!(
                "No instruction gives a remainder. Divide, then take the whole parts away: write \
                 `sdiv {q}, {a}, {b}`, then `msub {to}, {q}, {b}, {a}`"
            );
        }
        if let Some(text) = second(NOT_HERE, &small) {
            return text.to_string();
        }
        if word.ends_with(':') {
            return format!("`{word}` is no name for a line: a name has letters, digits and _ only");
        }
        let opening = format!("There is no instruction called `{word}`");
        if let Some(name) = second(OTHER_NAMES, &small) {
            self.fix_word(word, name);
            return format!("{opening}. Did you mean `{name}`?");
        }
        // `STR-S = 24`
        let name = statement.split_once('=').map_or("", |(name, _)| name.trim());
        if name.contains(is_part) && !name.chars().all(is_part) && !name.contains(any_of(" \t,[\"")) {
            self.mark = self.find(name);
            return format!("`{name}` cannot be a name: a name has letters, digits and _ only");
        }
        if let Some(name) = statement.strip_suffix(':').filter(|name| name.contains(' ')) {
            self.mark = Some((self.start, self.code.len()));
            return format!("The name of a line has no blank in it: `{}:`", split(name, " \t").join("_"));
        }
        let named = self.elsewhere(word);
        // A directive without its dot, unless a `bl fill` says that `fill` is a label.
        let dotted = format!(".{word}");
        if DIRECTIVES.contains(&dotted.as_str()) && !(named && statement == word) {
            return self.offer(word, vec![(dotted, None)], &opening, plain);
        }
        // Code that names it, or an instruction after it, says it is a label.
        let next = split(statement, " \t").get(1).copied().unwrap_or("");
        if named || DIRECTIVES.contains(&next) || is_mnemonic(next) {
            let label = format!("{word}:");
            if statement.strip_prefix(word) == Some("()") {
                self.mend((self.start, self.code.len()), &label);
            } else {
                self.fix_word(word, &label);
            }
            if self.fix.is_some() {
                return format!("{opening}. The name of a line ends with a colon: write `{label}`");
            }
        }
        let is_word = |word: &&str| word.bytes().all(|b| b.is_ascii_alphabetic());
        let note = format!("{opening}. If this line is a note, start it with `//`");
        let prose = parts(statement);
        let plain = if prose.len() > 3 && prose.iter().take(3).all(is_word) { &note } else { plain };
        // A rare one that is as near is not named, and leaves the other a guess.
        let rare = [SUPPORTED_MNEMONICS, DIRECTIVES].concat();
        let names = self.nearest(word, &[Kind::Macro], &[COMMON, COMMON_DIRECTIVES], &rare);
        let what = self.offer(word, names, &opening, plain);
        if let (Some(fix), Some(span)) = (self.fix.clone(), self.mark) {
            let near = apart(word, &fix, 2);
            let as_near = |name: &&&str| !name.eq_ignore_ascii_case(&fix) && apart(word, name, 2) == near;
            if rare.iter().filter(as_near).any(|name| self.builds(span, &name.to_lowercase()) == Some(true)) {
                self.fix = None;
            }
        }
        what
    }

    /// `word` stands where a register goes, and is none.
    fn no_register(&mut self, word: &str, plain: &str) -> String {
        if let Some(text) = self.defined_below(word) {
            return text;
        }
        let opening = format!("There is no register called `{word}`");
        let respelt = respelt(word);
        // `define(len_r, r20)`: the word stands in the define.
        if self.find(word).is_none() {
            let numbers = plain.contains(". The numbers");
            return match respelt.as_slice() {
                [] if numbers => plain.to_string(),
                [] => opening,
                [(name, _)] => format!("{opening}. Did you mean `{name}`?"),
                [(a, _), (b, _), ..] => format!("{opening}. Did you mean `{a}` or `{b}`?"),
            };
        }
        if !respelt.is_empty() {
            return self.offer(word, respelt, &opening, plain);
        }
        let names = self.nearest(word, &[Kind::Register], &[NAMED_REGISTERS], &[]);
        let register = self.register_for(word).unwrap_or_else(|| self.free('w'));
        let own_line = format!("define({word}, {register})");
        if m4::parse_define(&own_line).is_none() {
            return self.offer(word, names, &opening, &opening); // no word that could be a name
        }
        let mut what = self.offer(word, names, &opening, &plain.replace(&format!("define({word}, w19)"), &own_line));
        // One name is near, and the word may still be a name of its own.
        if self.fix.is_none() && what.contains("Did you mean") && !what.contains(" or `") && !what.contains("Capitals") {
            what.push_str(&format!(" If `{word}` is to be another register, write a line such as `{own_line}` above."));
        }
        what
    }

    /// Nothing gives `word` a value or an address.
    fn no_name(&mut self, word: &str, plain: &str) -> String {
        if let Some(text) = self.defined_below(word) {
            return text;
        }
        let statement = self.statement();
        let first = split(statement, " \t").first().copied().unwrap_or("");
        let mnemonic = first.to_lowercase();
        let call = mnemonic == "bl";
        self.mark = self.find(word);
        if assembler::is_register(word) {
            if let Some((name, _)) = statement.split_once('=').filter(|(_, value)| value.trim() == word) {
                self.mark = Some((self.start, self.code.len()));
                return format!("A register gets its name from m4: write `define({}, {word})`", name.trim());
            }
            if matches!(mnemonic.as_str(), "b" | "bl") {
                let through = if call { "blr" } else { "br" };
                self.fix_word(first, through);
                return format!("`{mnemonic}` takes a name: to go to the address in `{word}`, write `{through} {word}`");
            }
            return format!("`{word}` is a register, and none can stand here");
        }
        // `x = 3 / three`: a comment that has lost a slash.
        let before = cut(self.code, (0, self.mark.map_or(0, |(at, _)| at))).trim_end();
        if before.ends_with('/') {
            self.mend((before.len() - 1, before.len()), "//");
            if self.fix.is_some() {
                return format!("A comment starts with two slashes: write `// {}`", from(self.code, before.len()).trim_start());
            }
        }
        let to_code = call || mnemonic.starts_with('b') || mnemonic.starts_with("cb") || mnemonic.starts_with("tb");
        if call && listed(NOT_OURS, word) {
            self.mark = self.find(word);
            self.server_takes_it = true;
            return format!("`{word}` is a function of the C library that the playground does not have");
        }
        let opening = format!("There is no `{word}` in this program{}", if call { " or in the C library" } else { "" });
        let mut plain = plain.to_string();
        if call {
            plain = plain.replace("in this program", "in this program, or among the C functions the playground has");
        }
        if !to_code {
            // `cmp w0, a`
            if word.len() == 1 {
                plain = plain.replace("write the number itself", &format!("write the number itself, or `'{word}'` for the character"));
            }
            // The course's names for registers end so.
            let register = if word.ends_with("_r") { self.register_for(word) } else { None };
            if let Some(register) = register {
                plain = format!("{opening}. To give a register that name, write a line such as `define({word}, {register})` above");
            }
            let respelt = respelt(word);
            if !respelt.is_empty() {
                return self.offer(word, respelt, &opening, &plain);
            }
        }
        let host = self.desk.host;
        let library: Vec<&str> = host.names().filter(|name| !name.starts_with('_')).collect();
        let known: &[&str] = match (call, to_code) {
            (true, _) => &library,
            (_, true) => &[],
            _ => &[NAMED_REGISTERS, "stdin stdout stderr"],
        };
        let names = self.nearest(word, if to_code { &[Kind::Code] } else { ANY }, known, &[]);
        let mut what = self.offer(word, names, &opening, &plain);
        if self.fix.as_ref().is_some_and(|name| call && listed(IN_LIBM, name)) {
            what.push_str(" On the servers gcc finds it with `-lm` at the end of its line.");
        }
        what
    }

    /// m4 reads from the top, and leaves what follows a `#` alone: a name with
    /// a `define` can still get here.
    fn defined_below(&mut self, word: &str) -> Option<String> {
        // C's `#define`, which is a comment here.
        for (line, text) in (1..).zip(&self.written) {
            let text = text.trim_start();
            if let ["#define", name, body, ..] | ["#", "define", name, body, ..] = *split(text, " \t").as_slice() {
                if name == word {
                    self.mark = self.find(word);
                    return Some(format!(
                        "`{word}` gets its meaning from C's `#define` on line {line}, which is a comment here: it goes as \
                         `define({word}, {body})`"
                    ));
                }
            }
            if text.strip_prefix("define('").is_some_and(|text| text.starts_with(word)) {
                self.mark = self.find(word);
                return Some(format!(
                    "The `define` on line {line} has quotes round `{word}` that m4 does not take: a name goes without any, \
                     as in `define({word}, w19)`"
                ));
            }
        }
        let &Name { line, body, .. } = self.named(word, &[Kind::Register, Kind::Macro])?;
        let (start, end) = self.find(word)?;
        if line > self.line {
            return Some(format!(
                "`{word}` gets its meaning on line {line}, below this line, and m4 reads from the top: move that \
                 `define` up, above this line"
            ));
        }
        let Some(hash) = cut(self.code, (0, start)).rfind('#') else {
            self.mark = Some((start, end));
            return Some(format!("`{word}` stands for `{body}`, by its `define` on line {line}, and that cannot go here"));
        };
        self.mend((hash, end), word);
        Some(format!("After a `#`, m4 puts nothing in for a name: write `{word}` without the `#`"))
    }

    /// The names nearest to `word`, all of them as near: the program's own of
    /// some `kinds`, with their lines, those `known` to everyone, which are
    /// lists, and a `rare` one only when no other is as near.
    fn nearest(&self, word: &str, kinds: &[Kind], known: &[&str], rare: &[&str]) -> Vec<Offer> {
        let mut best = (usize::MAX, false);
        let mut nearest: Vec<Offer> = Vec::new();
        let mut look = |rare: bool, name: &str, line| {
            let Some(apart) = apart(word, name, reach(word)) else { return };
            let distance = (apart, rare);
            if name == word || distance > best {
                return;
            }
            if distance < best {
                best = distance;
                nearest.clear();
            }
            if nearest.iter().all(|(other, _)| other != name) {
                nearest.push((name.to_string(), line));
            }
        };
        for name in self.names.iter().filter(|name| kinds.contains(&name.kind) && name.line != self.line) {
            look(false, name.text, Some(name.line));
        }
        for (rare, lists) in [(false, known), (true, rare)] {
            for list in lists {
                for name in list.split(' ') {
                    look(rare, &name.to_ascii_lowercase(), None);
                }
            }
        }
        nearest
    }

    /// Ask whether one of `names` was meant, those the line builds with. With
    /// none, or with too many to be a hint, the advice stands as it was.
    fn offer(&mut self, word: &str, names: Vec<Offer>, opening: &str, plain: &str) -> String {
        self.mark = self.find(word);
        let Some(span) = self.mark else { return self.as_written(plain) };
        let mut fit = Vec::new();
        for (name, line) in names.into_iter().take(2 * OFFERED) {
            if says_something(&self.with(span, &name)) && self.builds(span, &name) != Some(false) {
                fit.push((name, line));
            }
        }
        if fit.is_empty() || fit.len() > OFFERED {
            return self.as_written(plain);
        }
        let mut what = format!("{opening}. Did you mean ");
        for (i, (name, line)) in fit.iter().enumerate() {
            what.push_str(match i {
                0 => "`",
                _ if i + 1 < fit.len() => ", `",
                _ => " or `",
            });
            what.push_str(name);
            what.push('`');
            // The page looks for "on line N" to name the file of a line.
            if let Some(line) = line {
                what.push_str(if fit.len() == 1 { ", on line " } else { " on line " });
                what.push_str(&line.to_string());
            }
        }
        what.push('?');
        if fit.iter().all(|(name, _)| name.eq_ignore_ascii_case(word)) {
            what.push_str(" Capitals count.");
        }
        if let [(name, _)] = fit.as_slice() {
            self.mend(span, name);
        }
        what
    }

    /// The line at fault with `new` in place of `span`.
    fn with(&self, (start, end): Span, new: &str) -> String {
        [cut(self.code, (0, start)), new, from(self.code, end)].concat()
    }

    /// Whether the line at fault gets through with `new` in place of `span`,
    /// every line of it when `new` has more than one.
    fn builds(&mut self, span: Span, new: &str) -> Option<bool> {
        let text = self.with(span, new);
        let result = self.desk.build(Some((self.line, &text)))?;
        let last = self.line + text.matches('\n').count();
        Some(result.err().is_none_or(|error| !(self.line..=last).contains(&place(&error).1)))
    }

    /// A register that calls leave alone and no line names.
    fn free(&self, width: char) -> String {
        let (forms, from, to) = if matches!(width, 'w' | 'x') { (['w', 'x'], 19, 29) } else { (['d', 's'], 8, 16) };
        let taken = |n: &u32| {
            let forms = forms.map(|width| format!("{width}{n}"));
            self.written.iter().any(|line| forms.iter().any(|name| find(line, name, 0).is_some()))
        };
        format!("{width}{}", (from..to).find(|n| !taken(n)).unwrap_or(from))
    }

    /// A free register of the kind the line at fault takes where it has `word`.
    fn register_for(&mut self, word: &str) -> Option<String> {
        for width in ['w', 'x', 'd', 's'] {
            let register = self.free(width);
            let line = respell(self.code, &|part| (part == word).then_some(register.as_str()));
            if self.builds((0, self.code.len()), &line) == Some(true) {
                return Some(register);
            }
        }
        None
    }

    /// Whether an operand is an x register, or a name for one.
    fn is_wide(&self, operand: &str) -> bool {
        self.named(operand, ANY).map_or(operand, |name| name.body).starts_with(any_of("xX"))
    }

    /// `text` with a register in backticks under the name the line has for it.
    fn as_written(&self, text: &str) -> String {
        let has = |word: &str| find(self.statement(), word, 0).is_some();
        let mut out = String::new();
        for (i, part) in text.split('`').enumerate() {
            if i > 0 {
                out.push('`');
            }
            if i % 2 == 0 {
                out.push_str(part);
                continue;
            }
            // A number has the name it came by in a line, and is itself alone.
            let is_line = part.contains(' ');
            out.push_str(&respell(part, &|word| {
                let own = |name: &&Name| {
                    (name.kind == Kind::Register || is_line && name.kind == Kind::Macro)
                        && name.body.eq_ignore_ascii_case(word)
                        && name.line < self.line
                        && has(name.text)
                };
                self.names.iter().rfind(own).map(|name| name.text).filter(|_| !has(word))
            }));
        }
        out
    }

    /// Advice that ends in the one thing to write gives the fix: the smallest
    /// stretch of the line that differs from it.
    fn follow(&mut self, server: &str, what: &str) {
        let advice = what.trim_end_matches('.');
        let Some((_, right)) = advice.strip_suffix('`').and_then(|text| text.split_once("write `")) else {
            return;
        };
        if right.contains('`') {
            return;
        }
        if right.starts_with("//") {
            // The one slash, the `#` or the `--` that was to open the comment.
            let text = right.trim_start_matches(any_of("/ "));
            let before = self.code.strip_suffix(text).or(self.code.split_once(text).map(|(before, _)| before));
            let Some(note) = before else { return };
            let marks = note.trim_end();
            return self.slashes(marks.trim_end_matches(any_of("/#-")).len(), marks.len(), note.len());
        }
        let first = right.split(any_of(" \t(")).next().unwrap_or("");
        let whole = is_mnemonic(first) || self.find(first).is_some_and(|(at, _)| at == self.start);
        let statement = whole.then_some((self.start, self.code.len()));
        let Some((start, end)) = statement.or_else(|| self.operand(server)) else { return };
        let wrong = cut(self.code, (start, end));
        let (a, b) = (tokens(wrong), tokens(right));
        let same = |i: usize, j: usize| cut(wrong, a[i]).eq_ignore_ascii_case(cut(right, b[j]));
        let least = a.len().min(b.len());
        if least == 0 {
            return;
        }
        let mut head = 0;
        while head < least && same(head, head) {
            head += 1;
        }
        let mut tail = 0;
        while tail < least - head && same(a.len() - 1 - tail, b.len() - 1 - tail) {
            tail += 1;
        }
        // What is only put in, or only taken out, goes with the word next to it.
        if head == a.len() && head == b.len() {
            head = 0; // only the blanks differ
        } else if head + tail == least {
            let word = |i: usize| cut(wrong, a[i]).starts_with(|c| is_part(c) || any_of("])\"'")(c));
            let twice = |i: usize| a.len() > b.len() && cut(wrong, a[i]) == cut(wrong, a[i - 1]);
            if head > 0 && (tail == 0 || twice(head) || word(head - 1)) {
                head -= 1;
                // A bracket goes with what it closes.
                if cut(wrong, a[head]) == "]" {
                    head = (0..head).rfind(|&i| cut(wrong, a[i]) == "[").unwrap_or(head);
                }
            } else {
                tail -= 1;
            }
        }
        let stretch = |spans: &[Span]| (spans[head].0, spans[spans.len() - 1 - tail].1);
        let (mut old, mut new) = (stretch(&a), stretch(&b));
        // A stretch over two operands reads as nothing: take the whole line. So
        // it is with a `define`, whose name m4 takes with the blank after it.
        if cut(wrong, old).contains(',') || right.starts_with("define(") {
            (old, new) = ((0, wrong.len()), (0, right.len()));
        }
        let mark = self.mark;
        self.mend((start + old.0, start + old.1), cut(right, new));
        if self.fix.is_none() {
            self.mark = mark;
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
        for word in [quoted(what, "`"), quoted(server, "`'")].concat() {
            if let Some(span) = find(cut(self.code, (0, end)), word, start) {
                return Some(span);
            }
        }
        inside.or(Some((self.start, self.code.len()))).filter(|(start, end)| start < end)
    }

    /// The operand a server message counts: "... at operand 2 -- `...'". One
    /// that is not there comes after the last one.
    fn operand(&self, server: &str) -> Option<Span> {
        let (_, after) = server.split_once(" at operand ")?;
        let n: usize = after.split(' ').next()?.parse().ok()?;
        let operands = self.operands();
        operands.get(n.checked_sub(1)?).or(operands.last().filter(|_| n == operands.len() + 1)).copied()
    }

    /// Where each operand of the statement is, without the blanks around it.
    fn operands(&self) -> Vec<Span> {
        let name = self.statement().find(any_of(" \t")).unwrap_or(self.statement().len());
        let mut spans = Vec::new();
        for operand in assembler::split_operands(from(self.statement(), name)) {
            let at = operand.as_ptr() as usize - self.code.as_ptr() as usize;
            spans.push((at, at + operand.len()));
        }
        spans
    }

    /// Where the statement at fault has `word`.
    fn find(&self, word: &str) -> Option<Span> {
        find(self.code, word, self.start)
    }
}

/// A stretch of a text. Every span here is one of its text's, and one that
/// was not would show nothing in place of stopping the page.
fn cut(text: &str, (start, end): Span) -> &str {
    text.get(start..end).unwrap_or("")
}

fn from(text: &str, start: usize) -> &str {
    cut(text, (start, text.len()))
}

/// The pieces of `text` between `marks`, without the empty ones.
fn split<'t>(text: &'t str, marks: &'static str) -> Vec<&'t str> {
    text.split(any_of(marks)).filter(|piece| !piece.is_empty()).collect()
}

/// What stands between the quotes of a message.
fn quoted<'t>(text: &'t str, quotes: &'static str) -> Vec<&'t str> {
    let mut words = Vec::new();
    let mut inside = false;
    for piece in text.split(any_of(quotes)) {
        if inside && !piece.is_empty() {
            words.push(piece);
        }
        inside = !inside;
    }
    words
}

/// The text beside `word` in a table.
fn second(table: &[(&str, &'static str)], word: &str) -> Option<&'static str> {
    table.iter().find(|(first, _)| *first == word).map(|(_, text)| *text)
}

/// Where `word` stands in `text` as a whole word, from an offset on.
fn find(text: &str, word: &str, mut at: usize) -> Option<Span> {
    let part = |c: Option<char>| c.is_some_and(|c| c != '.' && is_part(c));
    let (first, last) = (part(word.chars().next()), part(word.chars().next_back()));
    loop {
        let start = at + text.get(at..)?.find(word)?;
        let end = start + word.len();
        let touches = first && part(cut(text, (0, start)).chars().next_back()) || last && part(from(text, end).chars().next());
        if !touches {
            return Some((start, end));
        }
        at = end;
    }
}

/// The words, literals and marks of a statement, as byte offsets.
fn tokens(text: &str) -> Vec<Span> {
    let mut spans = Vec::new();
    let mut at = 0;
    while let Some(c) = from(text, at).chars().next() {
        let rest = from(text, at + c.len_utf8());
        let more = match c {
            '"' => rest.find('"').map_or(rest.len(), |end| end + 1),
            _ if is_part(c) => rest.find(|c| !is_part(c)).unwrap_or(rest.len()),
            _ => 0,
        };
        let end = at + c.len_utf8() + more;
        if !c.is_whitespace() {
            spans.push((at, end));
        }
        at = end;
    }
    spans
}

/// The same as text.
fn parts(text: &str) -> Vec<&str> {
    tokens(text).into_iter().map(|span| cut(text, span)).collect()
}

/// `text` with some of its words in another form.
fn respell<'t>(text: &str, by: &dyn Fn(&str) -> Option<&'t str>) -> String {
    let mut out = String::new();
    let mut done = 0;
    for (start, end) in tokens(text) {
        let word = cut(text, (start, end));
        out.push_str(cut(text, (done, start)));
        out.push_str(by(word).unwrap_or(word));
        done = end;
    }
    out.push_str(from(text, done));
    out
}

/// The words of a line without its marks: names, numbers, and each text.
fn words(line: &str) -> Vec<&str> {
    let mut words = parts(line);
    for word in &mut words {
        *word = word.trim_matches(any_of("\"'"));
    }
    words.retain(|word| word.contains(is_part));
    words
}

/// A line without its marks and blanks.
fn letters(line: &str) -> String {
    line.split(|c| !is_part(c)).collect()
}

fn is_part(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$')
}

/// Whether `new` is `old` as it was meant: spelt right, by its name here, or
/// the same register in the other width. A number has only itself.
fn mends(old: &str, new: &str) -> bool {
    let is_number = |word: &str| word.starts_with(|c: char| c.is_ascii_digit());
    let is_wide = |word: &str| word.starts_with(any_of("xX"));
    old == new
        || old.trim_matches('.') == new
        || old.trim_start_matches('$') == new
        || second(OTHER_NAMES, &old.to_ascii_lowercase()) == Some(new)
        || match (assembler::is_register(old), assembler::is_register(new)) {
            (true, true) => from(old, 1) == from(new, 1) && is_wide(old) != is_wide(new) || old.strip_prefix('w') == Some(new),
            (true, false) => false,
            _ => !is_number(old) && !is_number(new) && apart(old, new, reach(old).max(1)).is_some(),
        }
}

/// Whether a line leaves no operand empty, copies nothing to itself, compares
/// nothing with itself, returns through no register with a value in it, and
/// adds the numbers of d registers as numbers, not their bits.
fn says_something(line: &str) -> bool {
    let marks = parts(m4::after_labels(m4::strip_comment(line)));
    let gap = |pair: &[&str]| pair[1] == "," && matches!(pair[0], "," | "(" | "[") || pair[0] == "," && matches!(pair[1], ")" | "]");
    let alone = match marks.as_slice() {
        ["ret", register, ..] => matches!(*register, "x30" | "lr"),
        ["mov" | "cmp" | "fmov" | "fcmp", a, ",", b] => a != b,
        ["add" | "sub", to, ..] => !(to.starts_with('d') && assembler::is_register(to)),
        _ => true,
    };
    alone && marks.last() != Some(&",") && !marks.windows(2).any(gap)
}

/// The registers a word was meant for: `r0` of 32-bit ARM, and the letters O
/// and l where a digit goes.
fn respelt(word: &str) -> Vec<Offer> {
    let small = word.to_ascii_lowercase();
    let kinds = if small.starts_with('r') { &["x", "w"][..] } else { &[cut(&small, (0, 1))] };
    let digit = |c| match c {
        'o' | 'O' => '0',
        'l' | 'I' => '1',
        c => c,
    };
    let number: String = from(word, 1).chars().map(digit).collect();
    let mut names = Vec::new();
    for kind in kinds {
        let name = format!("{kind}{number}");
        if assembler::is_register(&name) && !name.eq_ignore_ascii_case(word) {
            names.push((name, None));
        }
    }
    names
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
    let (a, b) = (a.to_ascii_lowercase(), b.to_ascii_lowercase());
    // One letter stands for too many words to be offered for another.
    if a != b && b.len() < 2 {
        return None;
    }
    let first = |word: &str| word.bytes().find(|c| *c != b'.');
    let n = (0..=most).find(|&most| within(a.as_bytes(), b.as_bytes(), most))?;
    (n < 2 || first(&a) == first(&b)).then_some(n)
}

/// Whether `most` changes are enough to make one word into another.
fn within(a: &[u8], b: &[u8], most: usize) -> bool {
    let same = a.iter().zip(b).take_while(|(a, b)| a == b).count();
    let (a, b) = (&a[same..], &b[same..]);
    if a.is_empty() || b.is_empty() || most == 0 {
        return a.len().max(b.len()) <= most;
    }
    let left = most - 1;
    let swapped = a.len() > 1 && b.len() > 1 && a[0] == b[1] && a[1] == b[0];
    a.len().abs_diff(b.len()) <= most
        && (within(&a[1..], &b[1..], left)
            || within(&a[1..], b, left)
            || within(a, &b[1..], left)
            || swapped && within(&a[2..], &b[2..], left))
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
        read(source, &host, pipeline::assemble_hosted(source, &host).expect_err("a refusal"))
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
    }

    #[test]
    fn a_real_c_function_is_no_misspelling_of_another() {
        let host = HostTable::new();
        for name in NOT_OURS.split(' ') {
            assert_eq!(host.lookup(name), None, "{name} is here");
            let real = record(&format!("{HEAD}bl      {name}\n        ret\n"));
            assert_eq!(real.what, format!("`{name}` is a function of the C library that the playground does not have."));
            assert_eq!((real.fix, real.server), (None, None), "{name}: the servers have it");
        }
    }

    #[test]
    fn a_colon_is_offered_only_where_the_line_is_a_label() {
        let named = |line: &str| format!("{HEAD}{line}\n        b       total\n        ret\n");
        assert_eq!(record(&named("nop\ntotal   mov     x0, 1")).fix.as_deref(), Some("total:"));
        let sum = record(&named("nop\ntotal:  nop\n        totl    x0, x1"));
        assert!(!sum.what.contains("colon"), "{}", sum.what);
        // `fill` is near `.fill`, and the call says which it is.
        let fill = record(&format!("{HEAD}bl      fill\n        ret\nfill\n        ret\n"));
        assert_eq!(fill.fix.as_deref(), Some("fill:"), "{}", fill.what);
        let size = record(&format!("S IZE = 8\n{HEAD}mov     w0, SIZE\n        ret\n"));
        assert_eq!(size.fix.as_deref(), Some("SIZE"), "{}", size.what);
        let text = record(&format!(".data\nn: .word 1\ntext\n{HEAD}ret\n"));
        assert_eq!(text.fix.as_deref(), Some(".text"), "{}", text.what);
    }

    #[test]
    fn the_operands_are_quoted_as_they_were_written() {
        let comma = record(&format!("{HEAD}b, done\ndone:   ret\n"));
        assert_eq!(comma.what, "No comma goes after the instruction's name: write `b done`.");
        assert_eq!(comma.fix.as_deref(), Some("b"));
        let equ = record(&format!("SIZE equ 5\n{HEAD}ret\n"));
        assert_eq!((equ.what.as_str(), equ.fix), ("A name gets its value with an `=`: write `SIZE = 5`.", None));
    }

    #[test]
    fn words_the_servers_know_are_not_called_unknown() {
        for line in ["mov     x0, eval(16 + 8)", ".macro  add_one", ".include \"a.s\"", "ldp     x0, x1, [sp], 16!"] {
            let mistake = record(&format!("{HEAD}{line}\n        ret\n"));
            assert_eq!(mistake.server, None, "{line}: {mistake:?}");
        }
        let mistake = record(&format!("{HEAD}.marco  add_one\n        ret\n"));
        assert_eq!(mistake.server.as_deref(), Some("unknown pseudo-op: `.marco'"));
    }

    #[test]
    fn no_server_words_where_gas_stops_at_what_follows_the_name() {
        let server = |line: &str| record(&format!("{HEAD}{line}\n        ret\n")).server;
        assert_eq!(server("ldr     x0, buf, 8"), None);
        assert_eq!(server("ld1     {v0.4s} [x9]"), None);
        assert_eq!(server("nop\n        .string %d\""), None);
        assert_eq!(server("add     x0, x1, n, y"), None);
        assert_eq!(server("add     x0, x1, n, lsl 12").as_deref(), Some("undefined symbol n used as an immediate value"));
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
    fn a_fix_that_says_nothing_is_none() {
        for line in ["mov     sum_r, smu_r", "cmp     smu_r, sum_r"] {
            let itself = record(&format!("define(sum_r, w19)\n{HEAD}{line}\n        ret\n"));
            assert!(!itself.what.contains("Did you mean"), "{line}: {}", itself.what);
            assert_eq!(itself.fix, None, "{line}");
        }
        // The advice may say it, since a comma is what is missing.
        let comma = record(&format!("{HEAD}mov     w9 w9\n        ret\n"));
        assert_eq!(comma.what, "A comma is missing after `w9`: write `mov w9, w9`.");
        assert_eq!(comma.fix, None);
        for (line, says) in [
            ("ret x0", false),
            ("ret w19", false),
            ("ret x30", true),
            ("define(i_r,)", false),
            ("ldr x0, [,8]", false),
            ("add x0,, x1", false),
            ("mov x0, x1,", false),
            ("sub d0, d0, d1", false),
            ("sub x0, x0, d1", true),
            ("mov x0, x1 // , ,", true),
        ] {
            assert_eq!(says_something(line), says, "{line}");
        }
    }

    #[test]
    fn a_line_that_a_macro_writes_is_judged_by_the_statement_that_is_wrong() {
        // Two statements stand on the one line of the call, and the second is
        // wrong. The word is not on the line, so nothing is put in for it.
        let two = format!("define(`two', `mov w9, 1\n        add w9, w9')\n{HEAD}two\n        ret\n");
        let second = record(&two);
        assert_eq!((second.line, second.column, second.length, second.fix), (5, 9, 3, None));
        assert_eq!(
            second.what,
            "`add` takes three operands, and the last one is missing: a register or a number. `two` writes that line: \
             look at its `define` on line 1."
        );
        // The argument is on the line, and its fix is held to every statement.
        let bump = "define(`bump', `add $1, $1, 1\n        cmp $1, 5')\ndefine(sum_r, w19)\n";
        assert_eq!(record(&format!("{bump}{HEAD}bump(smu_r)\n        ret\n")).fix.as_deref(), Some("sum_r"));
        let twice = "define(`twice', `add $1, $1, 1\n        add $2, $2, 1')\ndefine(sum_r, w19)\n";
        assert_eq!(record(&format!("{twice}{HEAD}twice(smu_r, smu_r)\n        ret\n")).fix, None);
        // The mistake is in the neighbour of the call, not in what it writes.
        let beside = record(&format!("define(`bump', `add $1, $1, 1\n')\n{HEAD}bump(w19) mov w9 5\n        ret\n"));
        assert_eq!(beside.what, "A comma is missing after `w9`: write `mov w9, 5`.");
        assert_eq!(beside.fix, None);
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
