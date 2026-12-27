//! What a student reads when a program does not build: one record for every
//! refusal, made from the source and from the error that stopped the build.
//!
//! An error arrives as the server's own line and one plain line of advice.
//! `read` finds the one the server prints first, the word at fault on the line
//! as the student wrote it, and the name that was meant. `Reader::certain` is
//! the one rule for a fix: that the line builds with it is not enough.

use std::borrow::Cow;

use crate::assembler::{self, any_of, is_mnemonic, listed, SUPPORTED_MNEMONICS};
use crate::errors::EmuError;
use crate::frontend::directives::DIRECTIVES;
use crate::frontend::statements::Semicolon;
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

/// How many near names a line is built with to see whether one alone fits.
const TRIED: usize = 12;

/// The instructions course programs are made of, and then the directives, the
/// everyday ones first. One of these is offered before any other as far away.
const COMMON: &str = "mov add sub mul sdiv udiv msub madd cmp b bl ret ldr str ldp stp cbz cbnz b.eq b.ne b.lt \
     b.le b.gt b.ge lsl lsr asr and orr eor neg mvn ldrb strb ldrh strh ldrsw ldrsb ldrsh adr adrp tst csel cset \
     sxtw sxtb sxth uxtw uxtb uxth ands subs adds bic adc ror tbz tbnz blr br svc nop fadd fsub fmul fdiv fmov fcmp scvtf \
     fcvtzs fcvt fneg fabs fsqrt";
const COMMON_DIRECTIVES: &str = ".text .data .bss .section .global .balign .align .string .asciz .ascii .byte .hword .word .dword .quad .double \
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
    ("mod", "There is no mod: `sdiv` divides, and `msub` then gives what is left over"),
    ("la", "There is no la: `ldr x0, =label` puts the address of a label in a register"),
    ("if", "There is no if: `cmp` compares two values, and a branch such as `b.lt label` goes by what it found"),
    ("while", "There is no while: `cmp` compares two values, and a branch such as `b.lt label` goes back to a label"),
    ("for", "There is no for: `cmp` compares two values, and a branch such as `b.lt label` goes back to a label"),
];

/// Words of x86, 32-bit ARM, MIPS, RISC-V and SPARC a slip away from an
/// instruction here, which may do something else: `rol` is no `ror`. The names
/// of 32-bit ARM that start with a v are left out, since none here does.
const ELSEWHERE: &str = "aad aadd aand aas abs absw add.s addb addcs addd addf addhi addhs addi addl addls addps addq addsc addsd addss \
     addu addvc addvs addw andb andi andl andn andq andw aor asrl asrs asub b.a bclr begin beq beqc beqi beql bext \
     bextr bfcsel bfl bgec bgel bgeu bgez bgtl bgtu bgtz binv blal blcs blel bleu blez blsi blsr bltc bltl bltu \
     bltz blx bnec bnei bnel bng bra bset bsfl bsr bsrl btc btl btq btr btsl bxal bxcs cbw cdp clr clsw clts clzw \
     cmovz cmpb cmpi cmpl cmpq cmps cmpw cps ctz dadd dclz ddiv dext dins div divf dla dli dmul dneg dret dror \
     dsbcs dsub dvp emt end eors eret exit extp extrq exts fadds fdivl fdivp fdivr fdivs fidiv fisub fld fld1 fmove \
     fnop fsin fst fstp fsub. fsubp fsubr fsubs ftst halt hlt hvc idiv imul inb inl insb insd insl insv insw int \
     inw iret isbcs jal jge jic jle jne jns lar lbe ld.b ld.h lda ldab ldah ldc ldc1 ldc2 ldc3 ldl ldm ldpc ldrd \
     ldrt lds ldsl ldsw ldub lduh ldx lea lesl lfsl lgsl lla lle load loop lsll lslq lsls lslw lsrs lssl lwl lwp \
     lwr maddu min mlss movb movd move moveq movf movhi movl movmi movne movq movs movt movw mret mrs msubu muh \
     mulal mulb mulf mulh muli mull mulo mulq muls mult mulu mulw mulx mvd mvm mvmn mvnhi mvnmi mvns nand negb negd \
     negl negq negu negw nopl nopq nopw nor not notb notl notq notw orb ori orl orns orq orrs orw pand pext pfadd \
     pfmax pfmin pfmul pfsub pli por print pushl qadd qsub rcr rem rep retf retl retq retw rex64 rol rorb rori rorl \
     rorq rors rorw rorx rotr rsb rsbcs saa saad sadd sal sar sarb sbb sbe sdl seb sel seq setb setl setp sev sge \
     sgt sha she shl shlb shld shldl shlq shlr shlw shlx shlxl shr shrb shrd shrl shrq shrw shrx sle sll slli sllv \
     slt slti slx smc smul smulls sne sqrt sqshll sra srai sret srl srx ssax ssub st.b st.h stb stc stc2 std sti \
     stl stlb stlh stm store strd strl strq strt strw stui stx sub.s subb subcs subd subf subhi subhs subi subl \
     subls subps subq subsd subss subu subvs subw swi swl swp swr tbb tbh teq test tge tlt tne tsb ttt ud1 ud2 umul \
     umulls uqshll usax wadd wfi wmul wsub xadd xand xor xorr yadd yeq";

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

/// What builds the source an error is from: whether it does, and what became of
/// the text after each `;`.
type Builds = fn(&str, &HostTable) -> Result<(Result<(), EmuError>, Vec<Semicolon>), EmuError>;

/// The record for the error that stopped the build of `source`.
pub fn read(source: &str, host: &HostTable, error: EmuError) -> Mistake {
    let builds: Builds = if crate::detect_hosted_mode(source) {
        |text, host| pipeline::build_hosted(text, host).map(|built| (built.image.map(drop), built.semicolons))
    } else {
        |text, _| assembler::build_bare(text).map(|built| (built.code.map(drop), built.semicolons))
    };
    explain(source, host, error, builds)
}

/// The record for the error that stopped `source` from becoming an object file.
pub fn read_object(source: &str, host: &HostTable, error: EmuError) -> Mistake {
    explain(source, host, error, |text, host| {
        pipeline::build_object(text, host).map(|(object, semicolons)| (object.map(drop), semicolons))
    })
}

fn explain(source: &str, host: &HostTable, error: EmuError, builds: Builds) -> Mistake {
    let blanked = m4::strip_block_comments(source, true).unwrap_or_else(|_| source.to_string());
    let whole: Vec<&str> = blanked.lines().collect();
    let (written, notes) = without_notes(source, &whole, builds, host);
    let mut desk = Desk {
        lines: written.iter().copied().map(Cow::from).collect(),
        in_order: !m4::uses_gnu_order_forms(source),
        builds,
        host,
        left: BUDGET,
    };
    let error = desk.first(error);
    let (from_ld, _) = place(&error);
    let (line, message) = error.into_line_and_message();
    let (server, plain) = match message.split_once('\n') {
        Some((server, plain)) => (Some(server.to_string()), plain),
        None => (None, message.as_str()),
    };
    let mut line = line.unwrap_or(0);
    if server.as_deref() == Some(pipeline::UNDEFINED_MAIN) {
        line = near_main(&written).unwrap_or(line);
    }
    let raw = line.checked_sub(1).and_then(|i| whole.get(i)).copied().unwrap_or("");
    // Only the first statement of a line is ever refused: any other is a
    // comment then.
    let code = m4::statements_on(raw)[0].trim_end();
    let mut reader = Reader {
        source,
        names: names(&written),
        written,
        notes,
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
    let in_order = reader.desk.in_order && !reader.stops_above(from_ld);
    // Blanking a comment keeps every byte's place, so the offsets hold in the source.
    let raw = line.checked_sub(1).and_then(|i| source.lines().nth(i)).unwrap_or("");
    Mistake {
        line,
        column: raw.get(..start).map_or(0, |before| units(before) + usize::from(line > 0)),
        length: raw.get(start..end).map_or(0, units),
        what,
        fix: reader.fix,
        server: server.filter(|server| !reader.server_takes_it && (in_order || server.starts_with("ERROR: "))),
    }
}

/// The lines without what turned out to be a comment after a `;`, which says
/// nothing and would be found out again at every build, and which lines held one.
fn without_notes<'a>(source: &str, lines: &[&'a str], builds: Builds, host: &HostTable) -> (Vec<&'a str>, Vec<usize>) {
    let mut lines = lines.to_vec();
    if !source.contains(';') {
        return (lines, Vec::new());
    }
    let told = builds(source, host).map(|(_, semicolons)| semicolons);
    let source: Vec<&str> = source.lines().collect();
    let notes: Vec<_> = told.unwrap_or_default().into_iter().filter(|one| !one.runs).collect();
    for note in notes.iter().filter(|one| one.column > 0) {
        let line = &mut lines[note.line - 1];
        *line = cut(line, (0, note.before(source[note.line - 1]).len()));
    }
    (lines, notes.iter().map(|note| note.line).collect())
}

/// The source on the table: lines can be taken out of it and the rest built
/// again.
struct Desk<'a> {
    host: &'a HostTable,
    builds: Builds,
    /// Whether a line can go on its own: not when m4 quotes may span lines.
    in_order: bool,
    lines: Vec<Cow<'a, str>>,
    left: usize,
}

/// The line of an error, and whether ld prints it: it does so only for a
/// program whose every line got through as.
fn place(error: &EmuError) -> (bool, usize) {
    match error {
        EmuError::AssemblyError { line, message }
        | EmuError::PreprocError { line, message }
        | EmuError::ParseError { line, message }
        | EmuError::LinkError { line, message } => {
            (message.starts_with("undefined reference to `") || message.contains("is out of reach"), *line)
        }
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

    /// Take the first statement of a 1-based line out, and its labels the
    /// second time. False for one that gives a name its value, which others
    /// need.
    fn clear(&mut self, line: usize) -> bool {
        let Some(text) = line.checked_sub(1).and_then(|i| self.lines.get(i)) else { return false };
        let code = m4::statements_on(text)[0];
        let rest = m4::after_labels(code);
        if gives_value(rest) {
            return false;
        }
        let labels = if rest.trim().is_empty() { "" } else { &code[..code.len() - rest.len()] };
        self.lines[line - 1] = Cow::from(labels.to_string() + from(text, code.len()));
        true
    }

    /// An error of as hides only those on the lines above it: take out the
    /// instructions from there on, and keep what gives names a value.
    fn cut(&mut self, (from_ld, line): (bool, usize)) {
        if from_ld {
            return;
        }
        let kept = |code: &str| {
            let rest = m4::after_labels(code);
            let stays = rest.starts_with(any_of(".#")) || gives_value(rest);
            code[..code.len() - if stays { 0 } else { rest.len() }].to_string()
        };
        for text in &mut self.lines[line..] {
            *text = Cow::from(m4::statements_on(text).into_iter().map(kept).collect::<Vec<_>>().join(";"));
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
        Some((self.builds)(&text, self.host).and_then(|(built, _)| built))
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
    let statements = lines.iter().enumerate().flat_map(|(i, text)| m4::statements_on(text).into_iter().map(move |statement| (i, statement)));
    for (i, statement) in statements {
        let mut rest = statement.trim();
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
                    // m4 leaves what follows a second comma alone, unless quotes hold it.
                    let quoted = body.trim_start().starts_with('`');
                    let body = if quoted { unquoted(body) } else { m4::split_args(body)[0].trim_end() };
                    // With a blank before the comma m4 has another name.
                    let body = if name.ends_with([' ', '\t']) { "" } else { body };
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
    source: &'a str,
    desk: Desk<'a>,
    /// Every line, its block comments blanked and its notes after a `;` gone.
    written: Vec<&'a str>,
    /// The lines those notes stood on.
    notes: Vec<usize>,
    names: Vec<Name<'a>>,
    line: usize,
    /// The line at fault, its first statement with the labels, and where the
    /// statement starts without them.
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
/// A name to offer after its rank, the nearest first, and the line that gives
/// it when the program does.
type Offer = (usize, String, Option<usize>);

impl<'a> Reader<'a> {
    /// The sentences for one error, with the student's own words in them. Sets
    /// the mark and the fix where it finds them.
    fn explain(&mut self, server: &str, plain: &str) -> String {
        if server == pipeline::UNDEFINED_MAIN {
            return self.no_main(plain);
        }
        if server.starts_with("ERROR: end of file") && self.is_closed_below() {
            self.server_takes_it = true;
            return "The playground reads a `define` of several lines only with m4 quotes round what it stands for".to_string();
        }
        // On a number's name from further up the server puts the label's.
        if let Some((name, _)) = plain.strip_prefix('`').and_then(|text| text.split_once("` is a label and the name of a number")) {
            self.server_takes_it = self.named(name, &[Kind::Number]).is_some_and(|number| number.line < self.line);
        }
        // `.string %d"` has another mistake than the first pass to read it says.
        let (directive, text) = self.statement().split_once(any_of(" \t")).unwrap_or_default();
        if listed(".string .asciz .ascii", directive) && text.contains('"') && !text.trim_start().starts_with('"') {
            self.mark = Some((self.code.len() - text.trim_start().len(), self.code.len()));
            self.server_takes_it = true;
            return "This text has no opening quote".to_string();
        }
        if server.starts_with("Warning: unterminated string") {
            self.mark = self.open_text();
            return plain.to_string();
        }
        // Vector forms have words of their own for these two.
        let a_vector = |word: &&str| {
            let number = word.strip_prefix(any_of("vV")).and_then(|rest| rest.split_once('.'));
            number.is_some_and(|(number, _)| number.parse::<u8>().is_ok())
        };
        let theirs = server.starts_with("comma expected") || server.starts_with("expected a register or register list");
        self.server_takes_it |= theirs && parts(self.code).iter().any(a_vector);
        // `square w21` is `mul ,,w21` once m4 has read it: these two are about a line nobody wrote.
        if parts(self.statement()).first().is_some_and(|word| self.named(word, &[Kind::Macro]).is_some()) {
            if plain.starts_with("a comma comes right after") {
                return "expected a register here, got ``".to_string();
            }
            if plain.starts_with("something is missing at the end") {
                return "expected an expression, found end of input".to_string();
            }
        }
        // `ldr x0, buf, 8`: GAS stops at what else is wrong on the line, before
        // it or ld looks for the name.
        let unknown = server.starts_with("undefined ") || server.contains("*UND*");
        let written = self.as_written(plain);
        if let Some(name) = quoted(&written, "`").first().filter(|_| unknown) {
            let known = if server.starts_with("undefined reference") { "." } else { "8" };
            if let Some(span @ (start, end)) = self.find(name) {
                // Of a sum such as `4 - n` or `n * 2` it says other things.
                let (before, after) = (cut(self.code, (0, start)).trim_end(), from(self.code, end).trim_start());
                let sum = before.ends_with(any_of("-~*/%&|^<>!")) || before.ends_with("==") || after.starts_with(any_of("*/%&|^<>=!"));
                self.server_takes_it |= sum && !server.contains("*UND*") || self.builds(span, known) == Some(false);
            }
        }
        // GAS puts the blanks of a line with a `:` in it another way, and has
        // more to say of a brace.
        let colon = server.starts_with("unknown mnemonic") && self.statement().trim_end_matches(':').contains(':');
        self.server_takes_it |= colon || server.starts_with("junk at end") && self.statement().contains(any_of("{}"));
        if server.starts_with("local label") && listed(".double .float .single", directive) {
            self.server_takes_it = true;
            return "A number has no letter at its end here".to_string();
        }
        // In GNU m4's order m4 refuses the word itself, and says more.
        if !plain.contains("m4 ") {
            if let Some(text) = self.of_m4() {
                return text;
            }
        }
        for look in [Self::stray_character, Self::nearly_define, Self::empty_name, Self::as_in_c, Self::cut_off] {
            if let Some(text) = look(self) {
                return text;
            }
        }
        let named = |opening: &str| plain.strip_prefix(opening)?.split_once('`').map(|(name, _)| name);
        if let Some(word) = named("There is no instruction called `") {
            return self.no_instruction(word, plain);
        }
        if let Some(word) = named("There is no directive called `") {
            if let Some(text) = self.blank_missing(word) {
                return text;
            }
            // `.int32` is no `.int`.
            let sized = word.ends_with(|c: char| c.is_ascii_digit());
            let names = if sized { Vec::new() } else { self.nearest(word, &[], &[COMMON_DIRECTIVES], DIRECTIVES) };
            return self.offer(word, names, &format!("There is no directive called `{word}`"), plain);
        }
        if let Some(word) = named("There is no register called `") {
            return self.no_register(word, plain);
        }
        if let Some(word) = named("There is no `") {
            self.server_takes_it |= word.starts_with('@');
            return self.no_name(word, plain);
        }
        let written = self.with_a_register(self.as_written(plain));
        self.word_to_write(server, written)
    }

    /// Whether the bracket of the `define` at fault closes on a line below, as
    /// m4 counts: in a text and a `//` comment too, and not after a `#`.
    fn is_closed_below(&self) -> bool {
        let mut open = 0;
        self.source.lines().skip(self.line - 1).any(|line| {
            line.split('#').next().unwrap_or("").chars().any(|c| {
                open += i32::from(c == '(') - i32::from(c == ')');
                c == ')' && open == 0
            })
        })
    }

    /// Advice that ends in the word to write in place of the one at fault gives
    /// the fix. With none that is certain it says only what is wrong.
    fn word_to_write(&mut self, server: &str, mut what: String) -> String {
        let Some((before, word)) = what.strip_suffix('`').and_then(|text| text.split_once(": write `")) else { return what };
        // The operand the server counts has the word, or the statement has.
        let words = quoted(before, "`");
        let (start, end) = self.operand(server).unwrap_or((self.start, self.code.len()));
        let inside = words.iter().find_map(|word| find(cut(self.code, (0, end)), word, start));
        self.mark = inside.or_else(|| words.iter().find_map(|word| self.find(word)));
        if let Some(span) = self.mark {
            self.mend(span, word);
        }
        if self.fix.is_none() {
            what.truncate(before.len());
        }
        what
    }

    /// Advice that sends a number to a register names one that nothing in the
    /// whole program does, when there is one.
    fn with_a_register(&self, what: String) -> String {
        let Some((before, _)) = what.split_once(" register first, with `ldr`") else { return what };
        let used = |n: &u8| parts(self.source).iter().any(|word| word.to_ascii_lowercase().strip_prefix(['x', 'w']) == Some(&n.to_string()));
        let Some(n) = (9..16).find(|n| !used(n)) else { return what };
        let (width, number) = (from(before, before.len() - 1), quoted(before, "`").pop().unwrap_or(""));
        format!("{before} register first, as in `ldr {width}{n}, ={number}`")
    }

    /// Whether the servers print something else, or never end. To GAS a note
    /// after a `;` is a statement, and it stops there before ld has its turn; m4
    /// puts a `define` that names itself in again and again.
    fn stops_above(&self, from_ld: bool) -> bool {
        self.notes.iter().any(|&line| from_ld || line < self.line) || self.names.iter().any(|name| parts(name.body).contains(&name.text))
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

    /// A line that a macro's name starts, with nothing after its bracket: the
    /// statement at fault, one of several perhaps, stands where it is defined.
    fn by_macro(&self) -> Option<String> {
        let word = *parts(self.statement()).first()?;
        let rest = from(self.statement(), word.len());
        let call = !rest.starts_with('(') || rest.ends_with(')');
        let line = self.named(word, &[Kind::Macro])?.line;
        let told = format!(" `{word}` writes that line: look at its `define` on line {line}.");
        (call && self.fix.is_none()).then_some(told)
    }

    /// `define(i_r, 19)`: a message about the 19, on a line that has none, says
    /// where it comes from.
    fn stands_for(&self, what: &str) -> Option<String> {
        let put_in = |name: &&Name, word: &&str| parts(name.body).contains(word) && self.find(word).is_none();
        let in_words = |name: &&Name| {
            name.kind == Kind::Macro
                && name.line < self.line
                && self.find(name.text).is_some()
                && quoted(what, "`").iter().any(|word| put_in(name, word))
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

    /// The rule for a fix: one word of the line is another word, in the same
    /// place, and nothing else of the line changes.
    /// - The new word is one slip away, or the same register in the other width.
    ///   It has the same digits: `x1l` is `x1` or `x11`. A slip leaves too little of
    ///   a word of two letters.
    /// - Nothing says that the slip is somewhere else.
    /// - The whole program builds with it.
    fn certain(&mut self, span: Span, new: &str) -> bool {
        let old = cut(self.code, span);
        // `j_r` beside `i_r` is no slip of the hand.
        let one_letter = old.len() == new.len() && old.find('_') == Some(1) && from(old, 1) == from(new, 1);
        // Nor is the rest of `mov x2, O_WRON;Y` a comment.
        let cut_off = from(self.raw, self.code.len()).starts_with(';');
        // `.skip ,AX` for `.skip MAX`: the comma is the letter.
        let gap = self.operands().iter().any(|(start, end)| start == end);
        // A slip in another line may have given the name its second meaning.
        let twice = self.names.iter().filter(|name| name.text == new).count() > 1;
        // `rol` and `set` do something in another assembler, perhaps not this.
        let small = old.to_lowercase();
        let elsewhere = new.strip_prefix('.') == Some(old) || small.starts_with('v') || listed(ELSEWHERE, &small);
        let foreign = span.0 == self.start && elsewhere;
        if gap || twice || foreign || !mends(old, new) || one_letter || cut_off {
            return false;
        }
        // The slip is where the name gets its meaning, and this line is right. An
        // instruction gets its nowhere.
        if span.0 != self.start && (1..).zip(self.source.lines()).any(|(n, text)| n != self.line && has_broken(text, old)) {
            return false;
        }
        if assembler::is_register(old) && self.takes_it_under_another_name() {
            return false;
        }
        let line = self.with(span, new) + self.tail();
        let table = std::mem::replace(&mut self.desk.lines, self.written.iter().copied().map(Cow::from).collect());
        let built = self.desk.build(Some((self.line, &line)));
        self.desk.lines = table;
        matches!(built, Some(Ok(())))
    }

    /// Whether an instruction one letter away takes the line as it is:
    /// `ldrsb x9, [x0]` for `ldrb x9, [x0]`.
    fn takes_it_under_another_name(&mut self) -> bool {
        let name = parts(self.statement()).first().unwrap_or(&"").to_ascii_uppercase();
        let span = (self.start, self.start + name.len());
        let mut near = SUPPORTED_MNEMONICS.iter().filter(|near| **near != name && within(name.as_bytes(), near.as_bytes(), 1));
        near.any(|near| self.builds(span, near) == Some(true))
    }

    /// The instruction or the directive in a word that has lost its blank:
    /// `movw9`, `.skip16`. In `b1 printf` the operand comes after the word.
    fn glued<'w>(&self, word: &'w str) -> Option<&'w str> {
        let last = self.find(word).is_some_and(|(_, end)| !from(self.code, end).starts_with([' ', '\t']));
        let operand = |word: &str| {
            assembler::is_register(word) || last && word.bytes().all(|b| b.is_ascii_digit()) || self.named(word, ANY).is_some()
        };
        let known = |word: &str| is_mnemonic(word) || DIRECTIVES.contains(&word);
        let at = (1..word.len()).find(|&at| known(cut(word, (0, at))) && operand(from(word, at)))?;
        Some(cut(word, (0, at)))
    }

    fn blank_missing(&mut self, word: &str) -> Option<String> {
        let name = self.glued(word)?;
        self.mark = self.find(word);
        let kind = if name.starts_with('.') { "directive" } else { "instruction" };
        Some(format!("There is no {kind} called `{word}`. A blank goes after `{name}`"))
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

    /// The text that has no closing quote, up to a comment or the line's end.
    fn open_text(&self) -> Option<Span> {
        let mut open = None;
        let mut escaped = false;
        for (at, c) in self.code.char_indices() {
            if c == '"' && !escaped {
                open = if open.is_some() { None } else { Some(at) };
            }
            escaped = c == '\\' && !escaped;
        }
        let rest = from(self.code, open?);
        let text = rest.split("//").next().unwrap_or(rest).trim_end();
        Some((open?, open? + text.len()))
    }

    /// `add w0, w1; w2`: a `;` where a comma goes, which ends the statement.
    fn cut_off(&mut self) -> Option<String> {
        let rest = from(self.raw, self.code.len()).trim_start().strip_prefix(';')?;
        let end = (self.code.len(), self.code.len());
        // What runs after the `;` is no operand. m4 reads on in a `define`,
        // whose own words say what is wrong.
        if !self.tail().is_empty() || self.statement().starts_with("define(") || self.builds(end, &format!(",{}", m4::statements_on(rest)[0])) != Some(true) {
            return None;
        }
        let at = self.raw.len() - rest.len();
        self.mark = Some((at - 1, at));
        Some("A `;` ends the statement: a comma goes there".to_string())
    }

    /// A name whose `define` puts nothing in its place: `define(i_r,, w19)` or
    /// `define(i_r , w19)`. Or one that ends the line there, with a note in it:
    /// `define(i_r, w19 ; the index)`.
    fn empty_name(&mut self) -> Option<String> {
        let cuts = |name: &Name, rest: &str| m4::statements_on(name.body).len() > 1 && !rest.is_empty() && !rest.starts_with('(');
        let wrong = |name: &&Name| {
            let used = self.find(name.text).filter(|_| name.kind == Kind::Macro && name.line < self.line);
            used.is_some_and(|(_, end)| name.body.is_empty() || cuts(name, from(self.code, end).trim_start()))
        };
        let &Name { text, line, body, .. } = self.names.iter().find(wrong)?;
        self.mark = self.find(text);
        if !body.is_empty() {
            return Some(format!(
                "`{text}` puts a `;` in this line, which ends the statement: a comment goes after the `)` of a `define`, \
                 with `//`"
            ));
        }
        // What follows the comma, up to the `)`, when that is one text.
        let (_, value) = m4::strip_comment(self.written[line - 1]).split_once(',')?;
        let value = value.trim_end().trim_start_matches(any_of(" \t,"));
        let one = !value.contains(',') && value.bytes().any(|c| c.is_ascii_alphanumeric());
        let example = if one { format!(" as in `define({text}, {value}`,") } else { String::new() };
        Some(format!("`{text}` stands for nothing: look at its `define` on line {line}, which goes{example} with one comma and no blank before it"))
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

    /// `sum_r = sum_r + w9` and `i_r += 1`: C, where an instruction goes.
    fn as_in_c(&mut self) -> Option<String> {
        let words = parts(self.statement());
        let &[to, sign, ..] = words.as_slice() else { return None };
        if !"=+-*/".contains(sign) || !assembler::is_register(to) && self.named(to, &[Kind::Register]).is_none() {
            return None;
        }
        self.mark = Some((self.start, self.code.len()));
        Some(format!("`{to}` is a register, and an instruction such as `mov` or `add` gives it its value"))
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
        let (at, c) = stray.next()?;
        self.mark = Some((at, at + c.len_utf8()));
        let (name, key) = match c {
            '\u{201c}' | '\u{201d}' => ("a curly quote", "a plain `\"`"),
            '\u{2018}' | '\u{2019}' => ("a curly quote", "a plain `'`"),
            '\u{2013}' | '\u{2014}' | '\u{2212}' => ("a long dash", "a plain `-`"),
            '\u{a0}' | '\u{2000}'..='\u{200a}' | '\u{202f}' | '\u{3000}' => {
                ("a space of another kind", "a space with the space bar")
            }
            _ => {
                let seen = if c.is_alphanumeric() { format!("`{c}`, ") } else { String::new() };
                return Some(format!(
                    "This line has a character the assembler does not read: {seen}U+{:04X}. Type the line again: text \
                     from a web page or a PDF often brings such characters along",
                    c as u32
                ));
            }
        };
        Some(format!("This is {name} from a web page or a PDF, which the assembler does not read. Type {key} there"))
    }

    /// `DEFINE(` or `defin(`: m4 passes it by, and the assembler trips over
    /// whatever follows. And `define i_r, w19`, or with the `(` left out.
    fn nearly_define(&mut self) -> Option<String> {
        let statement = self.statement();
        let word = *parts(statement).first()?;
        if word.starts_with("define") && !statement.starts_with("define(") {
            self.mark = Some((self.start, self.code.len()));
            return Some("A `define` has its `(` right after the word and a `)` at the end, as in `define(sum_r, w19)`".to_string());
        }
        if word == "define" || !from(statement, word.len()).starts_with('(') {
            return None;
        }
        let capitals = if apart(word, "define", 2)? == 0 { ", and capitals count" } else { "" };
        self.fix_word(word, "define");
        Some(format!("There is no `{word}` in m4{capitals}. Did you mean `define`?"))
    }

    /// `word` stands where an instruction goes, and is none.
    fn no_instruction(&mut self, word: &str, plain: &str) -> String {
        let statement = self.statement();
        let opening = format!("There is no instruction called `{word}`");
        self.mark = self.find(word);
        let small = word.to_lowercase();
        if let Some(name) = second(OTHER_NAMES, &small) {
            self.fix_word(word, name);
            return format!("{opening}. Did you mean `{name}`?");
        }
        if let Some(text) = second(NOT_HERE, &small) {
            return text.to_string();
        }
        if let Some(text) = self.blank_missing(word) {
            return text;
        }
        if self.desk.host.lookup(word).is_some() {
            return format!("`{word}` is a function, and `bl` is what calls one. The name of a line ends with a colon");
        }
        if self.named(word, &[Kind::Code]).is_some() {
            return format!("`{word}` is the name of a line, and `bl` or `b` goes there");
        }
        // Code that names it, or an instruction after it, says it is a label,
        // unless it is a directive without its dot.
        let named = self.mark.is_some() && self.elsewhere(word) && self.named(word, ANY).is_none();
        let next = split(statement, " \t").get(1).copied().unwrap_or("");
        let dotted = DIRECTIVES.contains(&format!(".{word}").as_str()) && !(named && statement == word);
        if !dotted && (named || DIRECTIVES.contains(&next) || is_mnemonic(next)) {
            return format!("{opening}. The name of a line ends with a colon, as in `loop:`, and a number gets one with an `=`, as in `SIZE = 8`");
        }
        // `b1 printf` is a slip for `bl`.
        if assembler::is_register(word) && !small.starts_with('b') || self.named(word, &[Kind::Register]).is_some() {
            return format!("`{word}` is a register, and a line starts with what to do: `mov`, `add` and so on");
        }
        if statement.ends_with(':') && statement.contains(' ') {
            self.mark = Some((self.start, self.code.len()));
            return "The name of a line has no blank in it".to_string();
        }
        if statement.split_once('=').is_some_and(|(name, _)| !name.trim().contains(' ')) || word.ends_with(':') {
            return format!("`{word}` cannot be a name: a name has letters, digits and _ only");
        }
        let is_word = |word: &&str| word.bytes().all(|b| b.is_ascii_alphabetic());
        let note = format!("{opening}. If this line is a note, start it with `//`");
        let prose = parts(statement);
        let is_prose = prose.len() > 3 && prose.iter().take(3).all(is_word) && !statement.contains(any_of(",[("));
        let plain = if is_prose { &note } else { plain };
        let rare = [SUPPORTED_MNEMONICS, DIRECTIVES].concat();
        let mut names = self.nearest(word, &[Kind::Macro], &[COMMON, COMMON_DIRECTIVES], &rare);
        // `bb` is as near `b` as `bl`.
        if small.len() == 2 && small.contains('b') {
            names.insert(0, (2, "b".to_string(), None));
        }
        self.offer(word, names, &opening, plain)
    }

    /// `word` stands where a register goes, and is none.
    fn no_register(&mut self, word: &str, plain: &str) -> String {
        if let Some(name) = word.strip_prefix('%').filter(|name| assembler::is_register(name)) {
            self.mark = self.find(word);
            return format!("The `%` before `{name}` does not belong there");
        }
        if let Some(text) = self.defined_below(word) {
            return text;
        }
        let mut names = respelt(word);
        names.extend(self.nearest(word, &[Kind::Register], &[NAMED_REGISTERS], &[]));
        self.offer(word, names, &format!("There is no register called `{word}`"), plain)
    }

    /// Nothing gives `word` a value or an address.
    fn no_name(&mut self, word: &str, plain: &str) -> String {
        if let Some(text) = self.defined_below(word) {
            return text;
        }
        let first = parts(self.statement()).first().copied().unwrap_or("");
        let mnemonic = first.to_lowercase();
        let call = mnemonic == "bl";
        // The last operand of a branch is the line it goes to.
        let to_code = assembler::is_branch(&mnemonic) && self.code.ends_with(word);
        self.mark = self.find(word);
        if assembler::is_register(word) {
            if to_code && matches!(mnemonic.as_str(), "b" | "bl") {
                let through = if call { "blr" } else { "br" };
                self.fix_word(first, through);
                return format!("`{mnemonic}` takes a name: `{through}` goes to the address in `{word}`");
            }
            let after = self.mark.map_or("", |(_, end)| from(self.code, end)).trim_start();
            let before = self.mark.map_or("", |(start, _)| cut(self.code, (0, start))).trim_end();
            let place = if to_code {
                "the name of a line goes there"
            } else if before.ends_with(any_of("(+-*/")) || after.starts_with(any_of(")+-*/")) {
                "a register is an operand on its own, not a part of a sum or in round brackets"
            } else {
                "a number goes there"
            };
            return self.as_written(&format!("`{word}` is a register, and {place}"));
        }
        if call && listed(NOT_OURS, word) {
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
            if word.ends_with("_r") {
                plain = format!("{opening}. A `define` above this line gives a register a name");
            }
        }
        let host = self.desk.host;
        let library: Vec<&str> = host.names().filter(|name| !name.starts_with('_')).collect();
        let known: &[&str] = match (call, to_code) {
            (true, _) => &library,
            (_, true) => &[],
            _ => &[NAMED_REGISTERS, "stdin stdout stderr"],
        };
        let mut names = if to_code { Vec::new() } else { respelt(word) };
        names.extend(self.nearest(word, if to_code { &[Kind::Code] } else { ANY }, known, &[]));
        let mut what = self.offer(word, names, &opening, &plain);
        // The servers' C library has thousands of functions: `uname`.
        self.server_takes_it |= call && !what.contains("Did you mean");
        if self.fix.as_ref().is_some_and(|name| call && listed(IN_LIBM, name)) {
            what.push_str(" On the servers gcc finds it with `-lm` at the end of its line.");
        }
        what
    }

    /// m4 reads from the top, and leaves what follows a `#` alone: a name with
    /// a `define` can still get here.
    fn defined_below(&mut self, word: &str) -> Option<String> {
        self.mark = self.find(word);
        // C's `#define`, which is a comment here.
        for (line, text) in (1..).zip(&self.written) {
            if let ["#define", name, ..] | ["#", "define", name, ..] = *split(text, " \t").as_slice() {
                if name == word {
                    return Some(format!(
                        "`{word}` gets its meaning from C's `#define` on line {line}, which is a comment here: m4 has \
                         `define(sum_r, w19)`"
                    ));
                }
            }
            if text.trim_start().strip_prefix("define('").is_some_and(|text| text.starts_with(word)) {
                return Some(format!("The `define` on line {line} has quotes round `{word}` that m4 does not take: a name goes without any"));
            }
        }
        let &Name { line, body, .. } = self.named(word, &[Kind::Register, Kind::Macro])?;
        let (start, _) = self.find(word)?;
        Some(if line > self.line {
            format!("`{word}` gets its meaning on line {line}, below this line, and m4 reads from the top")
        } else if cut(self.code, (0, start)).contains('#') {
            format!("After a `#`, m4 puts nothing in for a name, and `{word}` is one")
        } else {
            format!("`{word}` stands for `{body}`, by its `define` on line {line}, and that cannot go here")
        })
    }

    /// The names near `word`, the nearest first: the program's own of some
    /// `kinds`, with their lines, those `known` to everyone, which are lists,
    /// and of those as near the `rare` ones last.
    fn nearest(&self, word: &str, kinds: &[Kind], known: &[&str], rare: &[&str]) -> Vec<Offer> {
        let mut near: Vec<Offer> = Vec::new();
        let mut look = |rare: usize, name: &str, line| {
            let Some(apart) = apart(word, name, reach(word)) else { return };
            if name != word && near.iter().all(|(_, other, _)| other != name) {
                // Put in order here: a sort of its own is 4 kB of the wasm.
                let rank = 2 * apart + rare;
                let at = near.iter().take_while(|(before, ..)| *before <= rank).count();
                near.insert(at, (rank, name.to_string(), line));
            }
        };
        for name in self.names.iter().filter(|name| kinds.contains(&name.kind) && name.line != self.line) {
            look(0, name.text, Some(name.line));
        }
        for (rare, lists) in [(0, known), (1, rare)] {
            for list in lists {
                for name in list.split(' ') {
                    look(rare, &name.to_ascii_lowercase(), None);
                }
            }
        }
        near
    }

    /// Ask whether one of `names` was meant, those as near as the nearest one
    /// the line builds with. With none, or with too many to be a hint, the
    /// advice stands as it was. A name is certain when the line builds with no
    /// other.
    fn offer(&mut self, word: &str, names: Vec<Offer>, opening: &str, plain: &str) -> String {
        self.mark = self.find(word);
        let Some(span) = self.mark else { return self.as_written(plain) };
        let mut alone = names.len() <= TRIED;
        let mut fit: Vec<Offer> = Vec::new();
        // `dlr x9` may be an `ldr` with an operand too few, `lde x0, x0, [x9]` one with an operand too many.
        let mut short = usize::MAX;
        for (rank, name, line) in names.into_iter().take(TRIED) {
            if let Some(Some(refusal)) = self.refusal(span, &name) {
                if refusal.contains(" operands") || refusal.contains("square brackets") {
                    short = short.min(rank);
                }
                continue;
            }
            // `cmp w9, w9` is not worth a question, and may be meant all the same.
            if says_something(&self.with(span, &name)) {
                fit.push((rank, name, line));
            } else {
                alone = false;
            }
        }
        alone &= fit.len() == 1;
        let nearest = fit.iter().map(|(rank, ..)| *rank).min();
        alone &= nearest < Some(short);
        fit.retain(|(rank, ..)| Some(*rank) == nearest);
        if fit.is_empty() || fit.len() > OFFERED {
            return self.as_written(plain);
        }
        // `b.lt vowel_;oop`: what is left of the word says little.
        if span.1 == self.code.len() && from(self.raw, span.1).starts_with(';') {
            return format!("{opening}. A `;` ends the statement there");
        }
        let mut what = format!("{opening}. Did you mean ");
        for (i, (_, name, line)) in fit.iter().enumerate() {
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
        if fit.iter().all(|(_, name, _)| name.eq_ignore_ascii_case(word)) {
            what.push_str(" Capitals count.");
        }
        if alone {
            self.mend(span, &fit[0].1);
        }
        what
    }

    /// The statement at fault with `new` in place of `span`.
    fn with(&self, (start, end): Span, new: &str) -> String {
        [cut(self.code, (0, start)), new, from(self.code, end)].concat()
    }

    /// Whether the line at fault gets through with `new` in place of `span`.
    fn builds(&mut self, span: Span, new: &str) -> Option<bool> {
        self.refusal(span, new).map(|refusal| refusal.is_none())
    }

    /// What the line is refused for then, if it is.
    fn refusal(&mut self, span: Span, new: &str) -> Option<Option<String>> {
        let text = self.with(span, new) + self.tail();
        let error = self.desk.build(Some((self.line, &text)))?.err();
        Some(error.filter(|error| place(error).1 == self.line).map(|error| error.into_line_and_message().1))
    }

    /// The statements after the one at fault on its line, from their `;` on.
    fn tail(&self) -> &'a str {
        from(self.line.checked_sub(1).and_then(|i| self.written.get(i)).copied().unwrap_or(""), self.code.len()).trim_start()
    }

    /// `text` with a register in backticks under the name the line has for it.
    fn as_written(&self, text: &str) -> String {
        let has = |word: &str| find(self.statement(), word, 0).is_some();
        let own = |word: &str| {
            let of_line = |name: &&Name| {
                name.kind == Kind::Register && name.body.eq_ignore_ascii_case(word) && name.line < self.line && has(name.text)
            };
            self.names.iter().rfind(of_line).map(|name| name.text).filter(|_| !has(word))
        };
        let mut out = String::new();
        for (i, part) in text.split('`').enumerate() {
            out.push_str(if i > 0 { "`" } else { "" });
            let mut done = 0;
            for (start, end) in tokens(part).into_iter().filter(|_| i % 2 == 1) {
                if let Some(name) = own(cut(part, (start, end))) {
                    out.push_str(cut(part, (done, start)));
                    out.push_str(name);
                    done = end;
                }
            }
            out.push_str(from(part, done));
        }
        out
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

fn is_part(c: char) -> bool {
    c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$')
}

/// Whether a line has `word`, whole or with a mark in place of one of its
/// letters or between two: `// num1 = 5`, `;ist1:`, `define(nu,1, 5)`.
fn has_broken(text: &str, word: &str) -> bool {
    let letter = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let found = |a: &str, b: &str| {
        !b.is_empty()
            && text.match_indices(b).any(|(at, _)| {
                let mut before = cut(text, (0, at)).chars();
                let mark = before.next_back();
                let ends = from(text, at + b.len()).chars().next();
                let starts = before.as_str().strip_suffix(a).filter(|rest| !(rest.ends_with(letter) && !a.is_empty()));
                !ends.is_some_and(letter) && !mark.is_some_and(letter) && starts.is_some()
            })
    };
    (0..word.len()).any(|i| found(cut(word, (0, i)), from(word, i)) || found(cut(word, (0, i)), from(word, i + 1)))
}

/// Whether `new` is `old` as it was meant: one slip away or in other capitals,
/// or the same register in the other width. A number has only itself, and the
/// digits of a word stay in it.
fn mends(old: &str, new: &str) -> bool {
    let is_wide = |word: &str| word.starts_with(any_of("xX"));
    let digits = |word: &str| word.chars().filter(char::is_ascii_digit).collect::<String>();
    match (assembler::is_register(old), assembler::is_register(new)) {
        (true, true) => from(old, 1) == from(new, 1) && is_wide(old) != is_wide(new),
        (true, false) => false,
        _ if old.starts_with(|c: char| c.is_ascii_digit()) || digits(new) != digits(old) => false,
        _ => old.eq_ignore_ascii_case(new) || old.len() > 2 && within(old.as_bytes(), new.as_bytes(), 1),
    }
}

/// Whether a line does something: it copies nothing to itself, and compares
/// nothing with itself. `fcmp d0, d0` asks whether d0 is a number.
fn says_something(line: &str) -> bool {
    let same = |marks: &[&str]| matches!(marks, ["mov" | "cmp" | "fmov", a, ",", b] if a == b);
    !same(&parts(m4::after_labels(m4::strip_comment(line))))
}

/// The registers a word was meant for: `r0` of 32-bit ARM, `f0` of other
/// machines, and the letters O and l where a digit goes.
fn respelt(word: &str) -> Vec<Offer> {
    let small = word.to_ascii_lowercase();
    let kinds = match cut(&small, (0, 1)) {
        "r" => &["x", "w"][..],
        "f" => &["d", "s"],
        same => &[same],
    };
    let digit = |c| match c {
        'o' | 'O' => '0',
        'l' | 'I' => '1',
        c => c,
    };
    let number: String = from(word, 1).chars().map(digit).collect();
    let mut names = Vec::new();
    // `Fp` is no `sp`.
    for kind in kinds.iter().filter(|_| number.bytes().all(|b| b.is_ascii_digit())) {
        let name = format!("{kind}{number}");
        if assembler::is_register(&name) && !name.eq_ignore_ascii_case(word) {
            names.push((2, name, None));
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
        // Only the last operand of a branch is a line.
        for line in ["bytes = SIEZ * 4", "bic     w0, w0, SIEZ", "tbz     w0, SIEZ, main"] {
            let size = record(&format!("SIZE = 3\n{HEAD}{line}\n        ret\n"));
            assert_eq!(size.fix.as_deref(), Some("SIZE"), "{line}: {}", size.what);
        }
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
    fn a_missing_colon_is_told_only_where_the_line_is_a_label() {
        let named = |line: &str| record(&format!("{HEAD}{line}\n        b       total\n        ret\n"));
        let total = named("nop\ntotal   mov     x0, 1");
        assert!(total.what.contains("ends with a colon"), "{}", total.what);
        assert_eq!((total.line, total.fix), (4, None));
        let sum = named("nop\ntotal:  nop\n        totl    x0, x1");
        assert!(!sum.what.contains("colon"), "{}", sum.what);
        // `fill` is near `.fill`, and the call says which it is.
        let fill = record(&format!("{HEAD}bl      fill\n        ret\nfill\n        ret\n"));
        assert!(fill.what.contains("ends with a colon"), "{}", fill.what);
        let text = record(&format!(".data\nn: .word 1\ntext\n{HEAD}ret\n"));
        assert!(text.what.ends_with("Did you mean `.text`?"), "{}", text.what);
        // The name of a C function may be meant either way.
        let exit = record(&format!("{HEAD}b.ne    exit\n        nop\nexit\n        ret\n"));
        assert!(exit.what.contains("`bl`") && exit.what.contains("colon"), "{}", exit.what);
    }

    #[test]
    fn a_line_that_holds_several_statements_is_marked_and_mended_at_the_first() {
        let marked = |lines: &str| {
            let mistake = record(&format!("{HEAD}{lines}\n        ret\n"));
            (mistake.fix, mistake.column, mistake.length, mistake.what)
        };
        let mov = |column| (Some("mov".to_string()), column, 3);
        for (lines, column) in [
            ("mvo     x0, 5 ; mov x1, 2", 9),
            ("mvo     x0, 5 ; five", 9),
            ("nop ; five\nmvo     x0, 5", 1),
            ("five:   mvo     x0, 5 ; nop ; ret", 17),
            // The branch needs the label beside the word at fault.
            ("b there\nmvo     x0, 5 ; there: nop", 1),
            // `five` is there once the word is looked past, as it is for as.
            ("mov x0, five\nmvo     x0, 5 ; five = 5", 1),
        ] {
            let (fix, at, length, what) = marked(lines);
            assert_eq!((fix, at, length), mov(column), "{lines}: {what}");
        }
        let (fix, .., what) = marked("nop ; count = 5\n        mov     x0, coutn");
        assert_eq!(fix.as_deref(), Some("count"), "{what}");
        assert!(what.contains("Did you mean `count`, on line "), "{what}");
        // A note gives no name, and none is offered from one.
        let (.., what) = marked("nop ; count: five of them\n        b       coutn");
        assert!(!what.contains("`count`"), "{what}");
        // Nor does it hide what as says first, of the line above.
        let (.., what) = marked("add     x0, x0, five\n        mov     x0, 'a\n        nop ; five: the number");
        assert!(what.contains("`five`"), "{what}");
    }

    #[test]
    fn a_fix_puts_one_word_in_the_place_of_another() {
        for line in [
            "movw9, 5",
            "add     w20 w20, 1",
            "add     w20, w20",
            "add     w20, w20, w20.",
            "mov     w20. 0",
            "mov     w2 0, 5",
            "stp     x29, x30, [sp], -32!",
            "stp     x29, x30, [sp, -32",
            "stp     x29, x30, sp, -32]!",
            "ldp     x29, x30, [sp] 32",
            "ldp     x29, x30, [sp]. 32",
            "ldp     x29, x30, [sp] frame",
            "ldr     x0, x1",
            "b, main",
            "printf",
            "mul     w0, w0, 2",
            "add     w0, w0, 5000",
            "ldrb    w0, [x1, w2]",
            "mov     x0, w1",
            "mov     x0, 'a",
            "ldrb    x0, [x1]",
        ] {
            let mistake = record(&format!("frame = 32\n{HEAD}{line}\n        ret\n"));
            assert_eq!(mistake.fix, None, "{line}: {mistake:?}");
            assert!(!mistake.what.contains("write `"), "{line}: {}", mistake.what);
        }
        for line in [".skip16", ".word5"] {
            let mistake = record(&format!("{HEAD}ret\n        .data\nn:      {line}\n"));
            assert!(mistake.what.ends_with(&format!("A blank goes after `{}`.", &line[..5])), "{}", mistake.what);
            assert_eq!(mistake.fix, None, "{line}");
        }
        let fix = |line: &str| record(&format!("{HEAD}{line}\n        ret\n")).fix;
        assert_eq!(fix("mvo     x0, 5\n        ad x0, x0"), None, "the program does not build with it");
        assert_eq!(fix("mvo     x0, 5;1"), None);
        assert_eq!(fix("bb      main"), None, "`b` or `bl`");
        let asked = |line: &str| record(&format!("{HEAD}{line}\n        ret\n")).what;
        assert!(asked("nop\n        .fword 1").ends_with("Did you mean `.hword`, `.word` or `.dword`?"), "{}", asked("nop\n        .fword 1"));
        let swapped = record(&format!("define(lr, x30)\n{HEAD}stp     x29, rl, [sp, -16]!\n        ret\n"));
        assert!(swapped.what.contains("`x1` or `lr` on line 1?"), "{}", swapped.what);
        let capital = record(&format!("define(fp, x29)\n{HEAD}str     x0, [Fp, 16]\n        ret\n"));
        assert!(capital.what.contains("Did you mean `fp`, on line 1?"), "{}", capital.what);
        assert_eq!(capital.fix, None, "sp builds too");
        assert!(asked("fmov    f1, 1.0").ends_with("Did you mean `d1` or `s1`?"), "{}", asked("fmov    f1, 1.0"));
        assert!(asked("nop\n        b       mai;n").ends_with("A `;` ends the statement there."), "{}", asked("nop\n        b       mai;n"));
        let gap = record(&format!("MAX = 8\n{HEAD}ret\n        .bss\nbuf:    .skip   ,AX\n"));
        assert_eq!(gap.fix, None, "{}", gap.what);
        assert_eq!(fix("bl      prinf").as_deref(), Some("printf"));
        // The slip is in the line that gives the name its meaning.
        let rate = |lost: &str| record(&format!("date = 3\n{lost}\n{HEAD}mov     x0, rate\n        ret\n"));
        for lost in ["// rate = 5", "/* rate = 5 */", ";ate:", "define(ra,te, 5)", "define(r ate, 5)", "date = 5", "RAT_E = 5"] {
            assert_eq!(rate(lost).fix, None, "{lost}: {}", rate(lost).what);
        }
        assert_eq!(rate("").fix.as_deref(), Some("date"));
        for far in ["O_RDONLY", "o_wronly"] {
            let far = record(&format!("{far} = 3\n{HEAD}mov     x0, O_WRONL\n        ret\n"));
            assert_eq!(far.fix, None, "{}", far.what);
        }
        assert_eq!(fix("fcmpp   d0, d0"), None, "`fcmp` or `fcmpe`");
        assert_eq!(fix("ldr     w9, [w1]").as_deref(), Some("x1"));
        assert_eq!(fix("mul     d0, d0, d1").as_deref(), Some("fmul"));
        // Two slips in one line, a word of another assembler, a comma in the word.
        assert!(asked("b1      main").ends_with("Did you mean `b` or `bl`?"), "{}", asked("b1      main"));
        for line in ["dr      x0", "eq      main", "dlr     x9", "sto     x29, [sp, -16]!", "lde     x1, x1, [x9]", "mov     w2O, 0", "imul    x0, x0, x1", "rol     x0, x0, 4", "vadd    x0, x0, x1", "nop\n        text", "b,lt    main"] {
            assert_eq!(fix(line), None, "{line}: {}", asked(line));
        }
        assert!(!mends("loop1", "loop2") && !mends("x10", "x10a"), "the digits stay, and a register is a word of its own");
    }

    #[test]
    fn a_line_is_not_told_what_would_make_another_program_of_it() {
        for (line, what) in [
            ("ldr     w3, x19, 8", "An address goes in square brackets, as in `ldr x0, [x1]` or `ldr x0, [x1, 8]`."),
            ("ldr     x0, =main  # the start", "Unexpected tokens after expression."),
            ("ldr     x0, #main", "Expected [ for addressing mode."),
            ("nop\nsize = 4 bytes", "One whole number goes here."),
            ("mov1    x0, 5", "There is no instruction called `mov1`. Did you mean `mov`?"),
            ("b,main", "There is no instruction called `b,main` here. Check the spelling, or look it up in the instruction reference."),
            ("cbz     w9main", "`cbz` takes 2 operands, as in `cbz w0, label`."),
            (
                "fcvt    w3, d1",
                "Expected a b, h, s, d or q register, or a v one with an arrangement (v3.16b), got: `w3`.",
            ),
            ("bl      main()", "`bl` takes a plain label, with no `+` or `-` offset; branch to the label directly."),
            ("add     x0, x0 :lo12:main", "`add` takes 3 operands, as in `add w0, w1, w2` or `add w0, w1, 4`."),
            ("tbz     w0, main", "`tbz` takes 3 operands, as in `tbz w0, 3, label`."),
            (
                "st p    fp, lr, [sp, -16]!",
                "There is no instruction called `st` here. Check the spelling, or look it up in the instruction reference.",
            ),
        ] {
            assert_eq!(record(&format!("{HEAD}{line}\n        ret\n")).what, what);
        }
        let sized = record(&format!("{HEAD}ret\n        .data\nn:      .int32  5\n"));
        assert!(sized.what.starts_with("There is no directive called `.int32` here. Check the spelling"), "{}", sized.what);
    }

    #[test]
    fn a_stray_mark_is_what_a_line_with_one_is_told_about() {
        for (line, what) in [
            ("mov     w20. 0", "The `.` after `w20` does not belong there."),
            ("mov     w20, w21.", "The `.` after `w21` does not belong there."),
            ("ldr     w20, [x21., 4]", "The `.` after `x21` does not belong there."),
            ("str     w20, [sp]. 32", "The `.` after `[sp]` does not belong there."),
            ("ldr     x0. =main", "The `.` after `x0` does not belong there."),
            ("ldrb    w0, [sp. -16]!", "The `.` after `sp` does not belong there."),
            ("fmul    d2. d1, d1", "The `.` after `d2` does not belong there."),
            ("ldr     w0, [x1.8]", "The `.` after `x1` does not belong there."),
            ("add     v0.4s. v1.4s, v2.4s", "The `.` after `v0.4s` does not belong there."),
            ("add     x0, x1, x2, lsl 3.", "The `.` after `lsl 3` does not belong there."),
            ("mov     %w20, 0", "The `%` before `w20` does not belong there."),
            ("str     w20, [sp, -16!]", "A `!` goes only after a `]`: `[sp, -16]!` moves sp before the access, and `[sp], 16` after it."),
        ] {
            assert_eq!(record(&format!("{HEAD}{line}\n        ret\n")).what, what, "{line}");
        }
    }

    #[test]
    fn a_register_is_named_only_when_the_whole_program_leaves_it_alone() {
        let told = |more: &str| record(&format!("{HEAD}bic     x1, x9, 5\n{more}\n        ret\n")).what;
        assert!(told("").ends_with("it goes into a free x register first, as in `ldr x10, =5`."), "{}", told(""));
        assert!(told("mov W10, 1 // x11").ends_with("`ldr x12, =5`."), "{}", told("mov W10, 1 // x11"));
        let all = told("// x10 x11 x12 x13 x14 x15");
        assert!(all.ends_with("with `ldr` and an `=`."), "{all}");
    }

    #[test]
    fn what_the_server_takes_gets_no_server_words() {
        let over_two = record(&format!("define(bump, add $1, $1, 1\n        cmp $1, 5)\n{HEAD}bump(w19)\n        ret\n"));
        assert_eq!((over_two.line, over_two.server.as_deref()), (1, None), "{}", over_two.what);
        assert!(over_two.what.contains("m4 quotes"), "{}", over_two.what);
        let open = record(&format!("define(bump, w19\n{HEAD}mov bump, 0\n        ret\n"));
        assert_eq!(open.server.as_deref(), Some("ERROR: end of file in argument list"));
        // GAS takes the label's address below a number of the same name, and refuses the other way round.
        let twice = |lines: &str| record(&format!("{HEAD}ret\n{lines}\n")).server;
        assert_eq!(twice("A = 8\nA:      .word 5"), None);
        assert_eq!(twice("A:      .word 5\nA = 8").as_deref(), Some("symbol `A' is already defined"));
        for line in ["add x0, x0, -n", "add x0, x0, 4 - n", "mov x0, n * 2", "days[3]: .word 1", "nop\nq: .double 1.0e-10f", "nop\nq: .word {1, 2}"] {
            let mistake = record(&format!("{HEAD}{line}\n        ret\n"));
            assert_eq!(mistake.server, None, "{line}: {mistake:?}");
        }
        assert!(record(&format!("{HEAD}add x0, x0, 4 + n\n        ret\n")).server.is_some());
    }

    #[test]
    fn no_server_words_where_the_server_stops_above() {
        let server = |above: &str, line: &str| record(&format!("{above}\n{HEAD}{line}\n        ret\n")).server;
        assert!(server("// a note", "bl      prinf").is_some() && server("", "mvo     x0, 5").is_some());
        for above in ["nop ; a note", "define(b_r, b_r, x20)"] {
            assert_eq!((server(above, "bl      prinf"), server(above, "mvo     x0, 5")), (None, None), "{above}");
        }
        // as comes to a note further down before ld has its turn, and after this line.
        assert_eq!(server("", "bl      prinf ; a note"), None);
        assert!(server("", "mvo     x0, 5 ; a note").is_some());
        // Registers of as, a comma it words another way, and a function its library has.
        for line in ["mov     z0, x1", "mov     p1, 1", "b,lt    main", "cbz     w9main", "mov     w00", "bl      uname"] {
            assert_eq!(server("", line), None, "{line}");
        }
    }

    #[test]
    fn a_program_that_m4_reads_another_way_gets_no_server_words() {
        let quoted = record(&format!("define(`two', `mov w9, 2')\n{HEAD}two\n        mvo     x0, 5\n        ret\n"));
        assert_eq!((quoted.server, quoted.fix.as_deref()), (None, Some("mov")));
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
            "`add` takes 3 operands, as in `add w0, w1, w2` or `add w0, w1, 4`. `two` writes that line: look at its \
             `define` on line 1."
        );
        // The argument is on the line, and its fix is held to every statement.
        let bump = "define(`bump', `add $1, $1, 1\n        cmp $1, 5')\ndefine(sum_r, w19)\n";
        assert_eq!(record(&format!("{bump}{HEAD}bump(smu_r)\n        ret\n")).fix.as_deref(), Some("sum_r"));
        let twice = "define(`twice', `add $1, $1, 1\n        add $2, $2, 1')\ndefine(sum_r, w19)\n";
        assert_eq!(record(&format!("{twice}{HEAD}twice(smu_r, smu_r)\n        ret\n")).fix, None);
        // The mistake is in the neighbour of the call, not in what it writes.
        let beside = record(&format!("define(`bump', `add $1, $1, 1\n')\n{HEAD}bump(w19) mov w9 5\n        ret\n"));
        assert_eq!(
            beside.what,
            "`5` comes right after `w9`: a comma goes between two operands, no blank inside a name, and `//` before a note."
        );
        // m4 gives `$1` nothing when the macro has no bracket right behind it.
        for (body, line, what) in [
            ("mul $1, $1, $1", "square  w21", "Expected a register here, got ``. `square` writes that line: look at its `define` on line 1."),
            ("ldr x0, =$1\n        nop", "square  main, 5", "Expected an expression, found end of input. `square` writes that line: look at its `define` on line 1."),
            // Without quotes m4 leaves all that follows the second comma alone.
            ("", "square(w21)", "`mul` takes 3 operands, as in `mul x0, x1, x2`. `square` stands for `mul $1`: see its `define` on line 1."),
        ] {
            let define = if body.is_empty() { "define(square, mul $1, $1, $1)".to_string() } else { format!("define(square, `{body}')") };
            assert_eq!(record(&format!("{define}\n{HEAD}{line}\n        ret\n")).what, what);
        }
        // In a body the word is on no line that is at fault, so nothing is said of a blank or a colon.
        let digit = record(&format!("define(`call', `b1 main')\n{HEAD}call\n        ret\n"));
        assert!(digit.what.starts_with("There is no instruction called `b1` here. Check the spelling"), "{}", digit.what);
        // A define that is wrong is named where it is used.
        let used = record(&format!("define(i_r, w 19)\n{HEAD}mov     i_r, 0\n        ret\n"));
        assert!(used.what.ends_with("`i_r` stands for `w 19`: see its `define` on line 1."), "{}", used.what);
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
