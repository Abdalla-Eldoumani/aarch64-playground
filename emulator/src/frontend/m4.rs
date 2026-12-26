//! m4 preprocessing for CPSC 355 source. Most programs take a narrow pass,
//! line at a time:
//!
//!   * define(NAME, BODY) and undefine(NAME): whole-token substitution of
//!     NAME on the lines below it. Use for register aliases
//!     (`define(score1_r, w19)`), not for numeric values.
//!   * Macros with arguments: `NAME(a, b)` puts `a` and `b` where the body
//!     says `$1` and `$2`. A define may quote its body (`define(sq,
//!     `mul $1, $1, $1')`), which keeps the commas and may span lines.
//!   * NAME = EXPRESSION lines pass through untouched, so the parser can
//!     evaluate them where they sit: in `msg_len = . - msg - 1`, `.` is
//!     the address of that line, not of wherever msg_len is used.
//!   * Expansion repeats until nothing changes, capped at 32 rounds so a
//!     loop fails with an error instead of hanging.
//!   * Comments are stripped first, so comment text never expands. A `;`
//!     is text like any other to m4, so what follows one expands, and
//!     whether that is a comment is found out later (`statements`).
//!   * Every output line maps back to the source line that produced it;
//!     they stay equal until a define or a macro body spans lines.
//!
//! Anything else (ifdef, ifelse, forloop, dnl, backtick quoting outside a
//! define) fails there with an "unsupported m4 construct" error at its line.
//!
//! A program that uses `dnl`, `divert`, `undivert`, `divnum`, `changecom`
//! or a backtick, and that the narrow pass refuses or leaves with `divert`,
//! `undivert`, `divnum`, `changecom` or `changequote` where a mnemonic
//! goes, runs in GNU m4's own order instead (`m4_gnu`), unless the narrow
//! pass already spent the whole work budget, which keeps its refusal. So
//! does one where m4 has more to do after a `;` than put names in. If GNU
//! m4 refuses that one, the text is a note, and the narrow pass's reading
//! stands with the text as it is written.
//! There m4 reads the source with its comments in it, as on the course
//! servers, and the comments go from what m4 writes. `expand` makes that
//! choice; every other program keeps the narrow pass's result.

use std::collections::{HashMap, HashSet};

use crate::assembler::any_of;
use crate::errors::EmuError;

const MAX_RECURSION: usize = 32;

/// Hard ceiling on a single expanded line. Course lines are tens of bytes;
/// anything approaching this is a define() chain growing geometrically,
/// which the round guard alone cannot stop (a doubling chain settles within
/// 32 rounds while the text explodes). Fails loudly instead of exhausting
/// the wasm heap.
pub(crate) const MAX_EXPANDED_LINE_BYTES: usize = 64 * 1024;

/// Cap on the TOTAL expanded output. The per-line cap bounds one line, but a
/// ~60 KiB macro body referenced across thousands of lines could still sum to
/// gigabytes and trap the instance. 8 MiB is far above any real course
/// program (source itself is capped at 1 MiB upstream).
pub(crate) const MAX_EXPANDED_TOTAL_BYTES: usize = 8 * 1024 * 1024;

/// Cap on the bytes every round builds, summed over the whole source. The
/// total cap sees only each line's settled text, so a line that grows for
/// 30 rounds and then settles to nothing would cost it nothing. The
/// largest shipped example builds about 0.5 MiB.
pub(crate) const MAX_EXPANSION_WORK_BYTES: usize = 32 * 1024 * 1024;

/// Result of m4 expansion.
#[derive(Debug, Default, Clone)]
pub struct Expanded {
    /// Expanded source, line for line what GNU m4 writes: a `define()`
    /// becomes one empty line even when its quoted body spans several, so
    /// a later error names the line of this text the server's gcc names.
    /// `name = expr` assignments stay intact so the parser can turn them
    /// into symbol assignments at their original offset.
    pub text: String,
    /// `line_map[i]` is the 1-based original source line that produced the
    /// 1-based expanded line `i + 1`: how the parser and the lint get back
    /// to editor lines once a define or a macro body spans lines.
    pub line_map: Vec<usize>,
    /// `define()` aliases. The UI reads this to label physical registers
    /// with the names the student wrote (define(score1_r, w19) surfaces as
    /// a `score1_r` tag next to w19 in the register panel).
    pub defines: HashMap<String, String>,
    /// `name = expr` aliases. Recorded for debugging and for the UI's
    /// symbol browser; the parser re-discovers these from the expanded
    /// text so it can pin each one to the right section/offset.
    pub assignments: HashMap<String, String>,
    /// Every `define()`/`undefine()` in source order: `(1-based line, name,
    /// body)` with `None` for an undefine. `defines` keeps only a name's
    /// LAST body, so a warning about `define(size, w19)` would quote a later
    /// `w21`; anything reporting against a line reads `define_body_at`.
    pub define_events: Vec<(usize, String, Option<String>)>,
    /// Names whose bindings are windowed (redefined or undefined) rather
    /// than file-wide. For every other name `defines` is exact everywhere.
    pub windowed: std::collections::HashSet<String>,
    /// The 1-based lines of `text` where the files after a program's first
    /// one start.
    pub file_starts: Vec<usize>,
    /// Whether each line of `text` came after a `;`, once `statements` has
    /// given every statement a line of its own. Empty for a program with
    /// nothing after a `;`.
    pub tails: Vec<bool>,
    index: EventIndex,
}

/// What lets `define_body_at` find a windowed name's binding by binary
/// search, where walking the events for each use of the name grows with
/// events times uses. `reach[i]` is the furthest line any of the first
/// `i + 1` events names, so the events before the first one past a line
/// are the ones before the first `reach` past it; `by_name` holds each
/// windowed name's event indices in order.
#[derive(Debug, Default, Clone)]
struct EventIndex {
    reach: Vec<usize>,
    by_name: HashMap<String, Vec<usize>>,
}

impl EventIndex {
    fn new(events: &[(usize, String, Option<String>)], windowed: &HashSet<String>) -> Self {
        let mut furthest = 0;
        let reach = events
            .iter()
            .map(|(at, _, _)| {
                furthest = furthest.max(*at);
                furthest
            })
            .collect();
        let mut by_name: HashMap<String, Vec<usize>> = HashMap::new();
        for (i, (_, name, _)) in events.iter().enumerate() {
            if let Some(indices) = by_name.get_mut(name) {
                indices.push(i);
            } else if windowed.contains(name) {
                by_name.insert(name.clone(), vec![i]);
            }
        }
        EventIndex { reach, by_name }
    }
}

impl Expanded {
    /// The `define()` body in effect for `name` at 1-based source `line`. A
    /// name defined once and never undefined binds across the whole file; a
    /// redefined or undefined name binds only over its own stretch.
    pub fn define_body_at(&self, name: &str, line: usize) -> Option<&str> {
        if !self.windowed.contains(name) {
            return self.defines.get(name).map(String::as_str);
        }
        // The last of the name's events that m4 ran before the first event
        // past `line`.
        let before = self.index.reach.partition_point(|&furthest| {
            note_event_read();
            furthest <= line
        });
        let indices = self.index.by_name.get(name)?;
        let last = indices
            .partition_point(|&i| {
                note_event_read();
                i < before
            })
            .checked_sub(1)?;
        self.define_events[indices[last]].2.as_deref()
    }

    /// GAS reads a file as far as its `.end`, so what follows is blanked, up
    /// to the next file. It may be notes the lexer could not read.
    pub(super) fn blank_after_end(&mut self) {
        if !self.text.lines().any(|line| opens_with(line, ".end")) {
            return;
        }
        let mut starts = self.file_starts.iter().peekable();
        let mut ended = false;
        let kept: Vec<&str> = (1..)
            .zip(self.text.split('\n'))
            .map(|(at, line)| {
                while starts.next_if(|start| **start <= at).is_some() {
                    ended = false;
                }
                let line = if ended { "" } else { line };
                ended |= opens_with(line, ".end");
                line
            })
            .collect();
        self.text = kept.join("\n");
    }
}

#[cfg(test)]
thread_local! {
    /// Define events `define_body_at` has read, for the tests that bound the
    /// lint's work.
    pub(crate) static EVENTS_READ: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn note_event_read() {
    #[cfg(test)]
    EVENTS_READ.with(|n| n.set(n.get() + 1));
}

/// Expand an m4 source file. Errors carry 1-based original line numbers.
pub fn expand(source: &str) -> Result<Expanded, EmuError> {
    // One work budget for both passes: GNU m4's order starts from what the
    // line pass spent, and a line pass that spent it all keeps its refusal,
    // which names the line where the budget ran out.
    let mut work = 0;
    let mut tail_unread = false;
    let by_line = expand_by_line(source, &mut work, &mut tail_unread);
    // The source test is the cheaper one, and rules out almost every program.
    let unread = uses_gnu_order_forms(source)
        && match &by_line {
            Ok(expanded) => builtin_as_mnemonic(&expanded.text),
            Err(_) => work <= MAX_EXPANSION_WORK_BYTES,
        };
    let mut expanded = match by_line {
        by_line if unread => expand_in_gnu_order(source, work).or_else(|e| by_line.ok().filter(|_| tail_unread).ok_or(e))?,
        Ok(by_line) if tail_unread => expand_in_gnu_order(source, work).unwrap_or(by_line),
        by_line => by_line?,
    };
    let starts = source.lines().enumerate().filter(|(_, line)| starts_file(line));
    // A start's line in the text is the first one from that source line on.
    expanded.file_starts =
        starts.map(|(above, _)| expanded.line_map.partition_point(|&from| from <= above) + 1).collect();
    expanded.blank_after_end();
    Ok(expanded)
}

/// `# 1 "helper.s"`, which cpp writes where a file starts. The site joins a
/// program's files with one above each file after the first.
pub(super) fn starts_file(line: &str) -> bool {
    line.strip_prefix("# 1 \"").and_then(|name| name.strip_suffix('"')).is_some_and(|name| !name.contains('"'))
}

/// The source holds a backtick or a word only GNU m4's order runs.
pub(crate) fn uses_gnu_order_forms(source: &str) -> bool {
    // Searching for the text first spares most sources the split into words.
    source.contains('`')
        || (["dnl", "divert", "divnum", "changecom"].iter().any(|w| source.contains(w))
            && source
                .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .any(|word| matches!(word, "dnl" | "divert" | "undivert" | "divnum" | "changecom")))
}

/// A line of the narrow pass's output with `divert`, `undivert`, `divnum`,
/// `changecom` or `changequote` where a mnemonic goes (after any labels),
/// followed by `(` or the line's end: m4 the pass left unrun, which the
/// encoder refuses as a mnemonic.
fn builtin_as_mnemonic(text: &str) -> bool {
    text.split('\n').any(|line| {
        let rest = after_labels(line);
        ["divert", "undivert", "divnum", "changecom", "changequote"].iter().any(|name| {
            rest.strip_prefix(name).is_some_and(|after| {
                let after = after.trim_start_matches(BLANKS);
                after.is_empty() || after.starts_with('(')
            })
        })
    })
}

const BLANKS: &[char] = &[' ', '\t'];

/// A line from its first word that is not a label.
pub(crate) fn after_labels(line: &str) -> &str {
    let mut rest = line.trim_start_matches(BLANKS);
    while let Some(after) = label_prefix(rest) {
        rest = after.trim_start_matches(BLANKS);
    }
    rest
}

/// Whether the statement on a line is `directive`, and not a label or an
/// equate of that name.
pub(crate) fn opens_with(line: &str, directive: &str) -> bool {
    let rest = after_labels(line);
    let Some((word, after)) = rest.split_at_checked(directive.len()) else {
        return false;
    };
    word.eq_ignore_ascii_case(directive)
        && !after.starts_with(|c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '$'))
        && !after.trim_start().starts_with([':', '='])
}

/// The text after a leading `name:` or `name :` label, if the line opens
/// with one.
pub(crate) fn label_prefix(s: &str) -> Option<&str> {
    let symbol = |c: u8| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'$');
    let first = *s.as_bytes().first()?;
    if first.is_ascii_digit() || !symbol(first) {
        return None;
    }
    let end = s.bytes().position(|c| !symbol(c)).unwrap_or(s.len());
    let after = &s[end..];
    after.strip_prefix(':').or_else(|| after.trim_start_matches(BLANKS).strip_prefix(':'))
}

/// GNU m4's order: m4 over the source as written, then the same two
/// comment strippers over what it writes, so every consumer gets the
/// comment-free text it always gets. The stripper's error line is an
/// output line until it goes through the line map. `spent` is the work
/// budget the line pass used.
fn expand_in_gnu_order(source: &str, spent: usize) -> Result<Expanded, EmuError> {
    let scan = super::m4_gnu::scan_after(source, spent)?;
    let blanked = strip_block_comments(&scan.text, false).map_err(|e| match e {
        EmuError::PreprocError { line, message } => EmuError::PreprocError {
            line: scan.lines.get(line.wrapping_sub(1)).copied().unwrap_or(line),
            message,
        },
        other => other,
    })?;
    let kept: Vec<&str> = blanked
        .lines()
        .map(|line| {
            // After a `dnl` on a file's last line, the next file's mark ends it.
            let mark = line.find("# 1 \"").filter(|&at| starts_file(&line[at..]));
            strip_comment(&line[..mark.unwrap_or(line.len())])
        })
        .collect();
    let text = kept.join("\n");
    let mut line_map = scan.lines;
    // A block comment closing the output can leave its last line empty.
    line_map.truncate(kept.len());
    let (defines, windowed) = bindings(&scan.events);
    let index = EventIndex::new(&scan.events, &windowed);
    Ok(Expanded {
        assignments: assignments(&text),
        text,
        line_map,
        defines,
        define_events: scan.events,
        windowed,
        file_starts: Vec::new(),
        tails: Vec::new(),
        index,
    })
}

/// The narrow pass: every line on its own, comments stripped first. What
/// it builds is added to `work`, whether it succeeds or not. Nothing after a
/// `;` is refused here: `tail_unread` says that some of it is for GNU m4.
fn expand_by_line(source: &str, work: &mut usize, tail_unread: &mut bool) -> Result<Expanded, EmuError> {
    // Pass 0: blank C-style block comments. Course assignment headers wrap
    // multi-line prose (even #include lines) in /* ... */, which the
    // per-line comment stripping below cannot see.
    let source = strip_block_comments(source, false)?;
    let source = source.as_str();
    // Pass 1: collect `define()` aliases for substitution, record `name =
    // expr` assignments separately (they stay inline so the parser can
    // pin them to a section offset), and strip comments. Walking the
    // whole file first is what makes forward references work across
    // later substitution.
    let mut assignments: HashMap<String, String> = HashMap::new();
    // Each kept line with its 0-based source line: a define spanning lines
    // keeps only its first, as GNU m4 writes one line for the whole call.
    let mut stripped: Vec<(usize, String)> = Vec::new();
    // Every define/undefine in source order: (line index, name, body;
    // None body = undefine). Order is what makes sequential redefinition
    // work below.
    let mut define_events: Vec<(usize, String, Option<String>)> = Vec::new();
    let lines: Vec<&str> = source.lines().collect();
    // Lines still inside a define that started above.
    let mut skip = 0;
    for (idx, raw) in lines.iter().enumerate() {
        let line_num = idx + 1;
        if skip > 0 {
            skip -= 1;
            continue;
        }
        let without_comment = strip_comment(raw);
        let (code, tail) = before_tail(without_comment);
        // undefine parses before the backtick gate: GNU m4 requires its
        // argument quoted (`undefine(`name')`), so the quote is legal here.
        if let Some(names) = parse_undefine(code.trim()) {
            for name in names {
                define_events.push((idx, name, None));
            }
            stripped.push((idx, tail.to_string()));
            continue;
        }
        // The other place a quote is legal: a define's arguments, where a
        // quoted body keeps its commas and may run over several lines.
        if raw.contains('`') && is_attempted_define(raw.trim_start()) {
            let (name, body, used, tail) = parse_quoted_define(&lines[idx..], line_num)?;
            define_events.push((idx, name, Some(body)));
            // What follows the call is on the line that closes it.
            stripped.push((if tail.is_empty() { idx } else { idx + used - 1 }, tail.to_string()));
            skip = used - 1;
            continue;
        }
        // A `;` among a define's arguments is a part of them.
        let trimmed = if is_attempted_define(code.trim()) { without_comment } else { code }.trim();
        if let Some(kw) = detect_unsupported(trimmed) {
            return Err(EmuError::PreprocError {
                line: line_num,
                message: format!("unsupported m4 construct: {kw}"),
            });
        }
        if let Some((name, body, tail)) = parse_define(trimmed) {
            define_events.push((idx, name, Some(body)));
            stripped.push((idx, tail.to_string()));
            continue;
        }
        // The line got past both define gates (the keyword and the paren)
        // but failed to parse: it is a broken define, not an instruction.
        // Passing it through blames the student for an unknown mnemonic
        // spelled `DEFINE(FP,`.
        if is_attempted_define(trimmed) {
            return Err(EmuError::PreprocError {
                line: line_num,
                message: diagnose_define(trimmed, raw.trim()),
            });
        }
        if let Some((name, body)) = parse_assignment(trimmed) {
            assignments.insert(name, body);
            // Keep the assignment line intact so the parser can produce
            // a symbol-assignment item at this exact section offset. The
            // expression body may reference `.` or labels whose meaning
            // depends on where the assignment appears in the source.
            stripped.push((idx, without_comment.to_string()));
            continue;
        }
        stripped.push((idx, without_comment.to_string()));
    }

    let (defines, windowed) = bindings(&define_events);
    let mut current: HashMap<String, String> = HashMap::new();

    // Pass 2: substitute `define()` aliases only; `name = expr` lines stay
    // verbatim for the parser. GNU m4 is sequential: a define binds only
    // the text below it, so a use above it stays unexpanded and fails to
    // assemble, as on the course servers. `current` picks each binding up
    // (and drops it on undefine) as the walk reaches its line.
    let mut events = define_events.iter().peekable();
    let mut out: Vec<String> = Vec::with_capacity(stripped.len());
    let mut line_map: Vec<usize> = Vec::with_capacity(stripped.len());
    let mut total: usize = 0;
    for (idx, line) in &stripped {
        let (idx, line_num) = (*idx, idx + 1);
        while let Some((event_idx, name, body)) = events.peek() {
            if *event_idx > idx {
                break;
            }
            match body {
                Some(b) => {
                    current.insert(name.clone(), b.clone());
                }
                None => {
                    current.remove(name.as_str());
                }
            }
            events.next();
        }
        let expanded = expand_recursively(line, &current, line_num, work).or_else(|refusal| {
            let (code, tail) = before_tail(line);
            if tail.is_empty() {
                return Err(refusal);
            }
            *tail_unread = true;
            // No statement starts with a backtick, so this one stays a note.
            Ok(expand_recursively(code, &current, line_num, work)? + ";`" + &tail[1..])
        })?;
        // A name after a `;` can stand for `dnl` too.
        *tail_unread |= super::m4_gnu::does_more_than_names(before_tail(&expanded).1);
        total = total.saturating_add(expanded.len());
        if total > MAX_EXPANDED_TOTAL_BYTES {
            return Err(EmuError::PreprocError {
                line: line_num,
                message: format!(
                    "m4 expansion grew the whole source past {} MiB. A macro body \
                     repeated across many lines can blow up the output; shrink the \
                     macro or the number of references",
                    MAX_EXPANDED_TOTAL_BYTES / (1024 * 1024)
                ),
            });
        }
        // A macro body that spans lines gives one source line several;
        // each of them maps back to the line that called the macro.
        for _ in 0..=expanded.bytes().filter(|&c| c == b'\n').count() {
            line_map.push(line_num);
        }
        out.push(expanded);
    }

    let define_events: Vec<_> = define_events
        .into_iter()
        .map(|(idx, name, body)| (idx + 1, name, body))
        .collect();
    let index = EventIndex::new(&define_events, &windowed);
    Ok(Expanded {
        text: out.join("\n"),
        line_map,
        defines,
        assignments,
        define_events,
        windowed,
        file_starts: Vec::new(),
        tails: Vec::new(),
        index,
    })
}

/// From the define/undefine events: each name's last body, which the UI's
/// register-alias labels read and which binds file-wide for a name defined
/// once, and the names defined more than once or undefined (per-function
/// aliases such as `define(size, w19)` ... `define(size, w21)`), whose
/// bindings the lint and UI read per line through `define_body_at`.
fn bindings(events: &[(usize, String, Option<String>)]) -> (HashMap<String, String>, HashSet<String>) {
    let mut define_count: HashMap<&str, usize> = HashMap::new();
    let mut undefined_names: HashSet<&str> = HashSet::new();
    let mut defines: HashMap<String, String> = HashMap::new();
    for (_, name, body) in events {
        if let Some(b) = body {
            *define_count.entry(name.as_str()).or_insert(0) += 1;
            defines.insert(name.clone(), b.clone());
        } else {
            undefined_names.insert(name.as_str());
        }
    }
    let windowed = define_count
        .into_iter()
        .filter(|(name, count)| *count != 1 || undefined_names.contains(name))
        .map(|(name, _)| name.to_string())
        .collect();
    (defines, windowed)
}

fn expand_recursively(
    line: &str,
    defines: &HashMap<String, String>,
    line_num: usize,
    work: &mut usize,
) -> Result<String, EmuError> {
    let mut current = line.to_string();
    for _ in 0..MAX_RECURSION {
        let next = substitute_bounded(&current, defines, line_num, work)?;
        if next == current {
            return Ok(current);
        }
        current = next;
    }
    // One more pass: if it still changes after MAX_RECURSION rounds, the
    // substitution has a cycle and will never settle.
    let next = substitute_bounded(&current, defines, line_num, work)?;
    if next != current {
        return Err(EmuError::PreprocError {
            line: line_num,
            message: format!("m4 recursion exceeded {MAX_RECURSION} rounds"),
        });
    }
    Ok(current)
}

/// One expansion round with the per-line byte cap checked while the line
/// is built. Measuring the finished line would let a chain that multiplies
/// every round allocate gigabytes first, which aborts wasm instead of
/// giving an error. The cap never drops below the input's length, so a long
/// line that does not grow still passes. What the round builds is added to
/// `work`, the whole source's running total.
fn substitute_bounded(
    line: &str,
    defines: &HashMap<String, String>,
    line_num: usize,
    work: &mut usize,
) -> Result<String, EmuError> {
    let limit = MAX_EXPANDED_LINE_BYTES.max(line.len());
    let next = substitute_once_gnu(line, defines, limit).map_err(|stop| EmuError::PreprocError {
        line: line_num,
        message: match stop {
            Stop::Cap => format!(
                "m4 expansion grew this line past {MAX_EXPANDED_LINE_BYTES} bytes; \
                 a define() chain is expanding without settling"
            ),
            Stop::Unclosed => "a macro's arguments run past the end of the line: the \
                               playground's m4 needs the closing `)` on the same line"
                .to_string(),
        },
    })?;
    *work += next.len();
    if *work > MAX_EXPANSION_WORK_BYTES {
        return Err(EmuError::PreprocError {
            line: line_num,
            message: format!(
                "m4 expansion built more than {} MiB of text, counting every round of \
                 every line, which is the playground's ceiling. The usual cause is a \
                 define() chain that takes many rounds to settle, used on many lines: \
                 shorten the chain or use it on fewer lines",
                MAX_EXPANSION_WORK_BYTES / (1024 * 1024)
            ),
        });
    }
    Ok(next)
}

/// Why a substitution round stopped short.
pub(crate) enum Stop {
    /// The line outgrew its byte cap.
    Cap,
    /// A macro call's argument list has no `)` on its line.
    Unclosed,
}

/// One token-boundary substitution pass over a line, refusing to build
/// more than `limit` bytes. `None` means the cap was reached; the caller
/// owns the message. String and char literals are copied verbatim: this
/// is the parser's `.req` alias pass, and GAS never rewrites literals
/// (docs/instruction-reference.md pins that). The m4 expander calls
/// `substitute_once_gnu` instead, which follows GNU m4's text-level rules.
pub(crate) fn substitute_once(
    line: &str,
    defines: &HashMap<String, String>,
    limit: usize,
) -> Option<String> {
    substitute_pass(line, defines, limit, true).ok()
}

/// GNU m4's view of a line: double quotes, single quotes, and backslashes
/// are plain punctuation (m4's own quotes are backtick/quote), so macro
/// names expand INSIDE string and char literals: `define(seconds, x22)`
/// rewrites `.string "%d seconds"` into `"%d x22"`, and the `n` in a
/// `"\n"` below `define(n, w19)` becomes `"\w19"`. A `#` starts an m4
/// comment: the rest of the line is copied verbatim, unexpanded. All
/// three behaviors verified against GNU m4 on the course toolchain. A
/// name with `(` right after it takes arguments, as in GNU m4.
pub(crate) fn substitute_once_gnu(
    line: &str,
    defines: &HashMap<String, String>,
    limit: usize,
) -> Result<String, Stop> {
    substitute_pass(line, defines, limit, false)
}

/// Text outside an identifier is copied as a byte slice of the input, never
/// through `as char`, which re-encodes a byte >= 0x80 as two UTF-8 bytes:
/// one pasted accented letter then doubled every round and expansion never
/// settled. Slices start and end on ASCII bytes or the line end, so
/// slicing stays UTF-8 safe while the scan walks raw bytes.
fn substitute_pass(
    line: &str,
    defines: &HashMap<String, String>,
    limit: usize,
    respect_literals: bool,
) -> Result<String, Stop> {
    let bytes = line.as_bytes();
    let mut out = String::with_capacity(line.len());
    let mut i = 0;
    while i < bytes.len() {
        if out.len() > limit {
            return Err(Stop::Cap);
        }
        let b = bytes[i];
        if !respect_literals && b == b'#' {
            // GNU m4 comment: everything from `#` to the end of the line
            // passes through unexpanded, which is why the course style
            // writes bare immediates (`mov x0, 5`, never `#alloc`). A
            // macro body can put several lines into one.
            let end = line[i..].find('\n').map_or(line.len(), |n| i + n);
            out.push_str(&line[i..end]);
            i = end;
            continue;
        }
        if respect_literals && (b == b'"' || b == b'\'') {
            // Copy a string or char literal verbatim, including the
            // delimiters and any backslash-escaped bytes.
            let quote = b;
            let start = i;
            i += 1;
            while i < bytes.len() {
                let c = bytes[i];
                if c == b'\\' && i + 1 < bytes.len() {
                    i += 2;
                    continue;
                }
                i += 1;
                if c == quote {
                    break;
                }
            }
            out.push_str(&line[start..i]);
            continue;
        }
        if is_id_start_byte(b) {
            let start = i;
            i += 1;
            while i < bytes.len() && is_id_continue_byte(bytes[i]) {
                i += 1;
            }
            let ident = &line[start..i];
            match defines.get(ident) {
                // GNU m4 takes arguments whenever `(` follows the name
                // directly, whether or not the body uses them.
                Some(body) if !respect_literals => {
                    let mut args: Vec<&str> = Vec::new();
                    if bytes.get(i) == Some(&b'(') {
                        let close = closing_paren(&line[i..]).ok_or(Stop::Unclosed)?;
                        args = split_args(&line[i + 1..i + close]);
                        i += close + 1;
                    }
                    fill_args(body, ident, &args, &mut out, limit)?;
                }
                Some(body) => out.push_str(body),
                None => out.push_str(ident),
            }
            continue;
        }
        // Copy the run up to the next boundary verbatim.
        let start = i;
        i += 1;
        while i < bytes.len() {
            let c = bytes[i];
            if c == b'"' || c == b'\'' || c == b'#' || is_id_start_byte(c) {
                break;
            }
            i += 1;
        }
        out.push_str(&line[start..i]);
    }
    Ok(out)
}

/// Where the `)` closing the `(` that `s` starts with sits, if on this line.
fn closing_paren(s: &str) -> Option<usize> {
    let mut depth = 0usize;
    for (i, c) in s.bytes().enumerate() {
        match c {
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            b'\n' => return None,
            _ => {}
        }
    }
    None
}

/// A call's arguments: split at the commas outside nested parentheses,
/// each without its leading whitespace. `f()` has one, empty, argument.
pub(crate) fn split_args(inside: &str) -> Vec<&str> {
    let mut args = Vec::new();
    let (mut depth, mut start) = (0usize, 0);
    for (i, c) in inside.bytes().enumerate() {
        match c {
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                args.push(inside[start..i].trim_start());
                start = i + 1;
            }
            _ => {}
        }
    }
    args.push(inside[start..].trim_start());
    args
}

/// A macro body with a call's arguments put in, as GNU m4 does it: `$1`,
/// `$2` and on (`$10` is the tenth), `$0` the name, `$#` how many, `$*` and
/// `$@` all of them joined by commas. An argument not given is empty.
fn fill_args(body: &str, name: &str, args: &[&str], out: &mut String, limit: usize) -> Result<(), Stop> {
    let b = body.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if out.len() > limit {
            return Err(Stop::Cap);
        }
        let start = i;
        i += 1;
        if b[start] == b'$' && i < b.len() {
            let digits = b[i..].iter().take_while(|c| c.is_ascii_digit()).count();
            if digits > 0 {
                let n: usize = body[i..i + digits].parse().unwrap_or(usize::MAX);
                out.push_str(if n == 0 { name } else { args.get(n - 1).copied().unwrap_or("") });
                i += digits;
                continue;
            }
            let whole = match b[i] {
                b'#' => Some(args.len().to_string()),
                b'*' | b'@' => Some(args.join(",")),
                _ => None,
            };
            if let Some(text) = whole {
                out.push_str(&text);
                i += 1;
                continue;
            }
        }
        while i < b.len() && b[i] != b'$' {
            i += 1;
        }
        out.push_str(&body[start..i]);
    }
    Ok(())
}

/// Whether a `#` after `before`, what the line has so far, opens a comment: it
/// does where a statement could start, with nothing but labels before it.
/// Anywhere else it is the `#` of a number.
fn hash_opens_comment(before: &[u8]) -> bool {
    let last = before.iter().rev().find(|c| !matches!(c, b' ' | b'\t'));
    matches!(last, None | Some(b':' | b';' | b'\n'))
}

/// Blank `/* ... */` comments across the whole source, keeping their
/// newlines so line numbers match the editor; `in_place` leaves a space for
/// each byte, so columns match it too. A `/*` inside a literal or a
/// `//` or `#` comment (left for `strip_comment`) never opens a block. Literal
/// state resets at each newline because assembly literals are single-line,
/// so one stray quote cannot swallow the rest of the file.
pub(crate) fn strip_block_comments(source: &str, in_place: bool) -> Result<String, EmuError> {
    if !source.contains("/*") {
        return Ok(source.to_string());
    }
    let bytes = source.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    let mut in_string = false;
    let mut in_char = false;
    let mut in_block = false;
    let mut line = 1usize;
    let mut block_open_line = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'\n' {
            in_string = false;
            in_char = false;
            out.push(b'\n');
            i += 1;
            line += 1;
            continue;
        }
        if in_block {
            if b == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                in_block = false;
                i += 2;
                // GAS reads a comment as a blank, which parts the two words of `.word/**/4`.
                let text = |byte: Option<&u8>| byte.is_some_and(|b| !b.is_ascii_whitespace());
                if in_place {
                    out.extend(b"  ");
                } else if text(out.last()) && text(bytes.get(i)) {
                    out.push(b' ');
                }
                continue;
            }
            if in_place {
                out.push(b' ');
            }
            i += 1;
            continue;
        }
        if (in_string || in_char) && b == b'\\' && i + 1 < bytes.len() {
            out.push(b);
            out.push(bytes[i + 1]);
            i += 2;
            continue;
        }
        match b {
            b'"' if !in_char => in_string = !in_string,
            b'\'' if !in_string => in_char = !in_char,
            b'/' | b'#'
                if !in_string
                    && !in_char
                    && if b == b'#' { hash_opens_comment(&out) } else { bytes.get(i + 1) == Some(&b'/') } =>
            {
                // Copy the comment through to the end of the line.
                while i < bytes.len() && bytes[i] != b'\n' {
                    out.push(bytes[i]);
                    i += 1;
                }
                continue;
            }
            b'/' if !in_string && !in_char && i + 1 < bytes.len() && bytes[i + 1] == b'*' => {
                in_block = true;
                block_open_line = line;
                if in_place {
                    out.extend(b"  ");
                }
                i += 2;
                continue;
            }
            _ => {}
        }
        out.push(b);
        i += 1;
    }
    // An unclosed block swallows everything after it while keeping the
    // line count intact, so the build reports SUCCESS on a program
    // reduced to nothing. gcc/as reject with the opening line; so do we.
    if in_block {
        return Err(EmuError::PreprocError {
            line: block_open_line,
            message: "Warning: end of file in multiline comment\n`/*` opens a comment here, and no `*/` closes \
                      it: put one where the comment stops"
                .into(),
        });
    }
    // Only whole comments were blanked, so the bytes are still valid UTF-8.
    Ok(String::from_utf8(out)
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

/// The line up to its `//` or `#` comment, for every reader of a line: both
/// m4 passes, the bare-program path, the linker and the lint. One inside a
/// string or character literal is content. A `;` ends a statement and not the
/// line (`statements`).
pub(crate) fn strip_comment(line: &str) -> &str {
    up_to_comment(line, hash_opens_comment)
}

/// The line up to its first `#`, wherever that is but in a literal.
pub(super) fn up_to_hash(line: &str) -> &str {
    up_to_comment(line, |_| true)
}

/// `hash_opens` says from the text before a `#` whether the line ends there.
fn up_to_comment(line: &str, hash_opens: fn(&[u8]) -> bool) -> &str {
    let bytes = line.as_bytes();
    let mut in_string = false;
    let mut in_char = false;
    let mut escape = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if escape {
            escape = false;
            i += 1;
            continue;
        }
        if b == b'\\' && (in_string || in_char) {
            escape = true;
            i += 1;
            continue;
        }
        if in_string {
            if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if in_char {
            if b == b'\'' {
                in_char = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'\'' => in_char = true,
            b'/' if i + 1 < bytes.len() && bytes[i + 1] == b'/' => {
                return &line[..i];
            }
            b'#' if hash_opens(&bytes[..i]) => return &line[..i],
            _ => {}
        }
        i += 1;
    }
    line
}

/// The byte range of each statement on a line. A `;` ends one, unless it is
/// in a string or a character, and GAS needs no closing quote after a
/// character (`'a;` is one and then a `;`).
pub(super) fn statements(line: &str) -> impl Iterator<Item = std::ops::Range<usize>> + '_ {
    let bytes = line.as_bytes();
    let mut next = Some(0);
    std::iter::from_fn(move || {
        let start = next?;
        let mut i = start;
        while i < bytes.len() && bytes[i] != b';' {
            match bytes[i] {
                b'"' => {
                    i += 1;
                    while i < bytes.len() && bytes[i] != b'"' {
                        i += if bytes[i] == b'\\' { 2 } else { 1 };
                    }
                    i += 1;
                }
                b'\'' => {
                    i += if bytes.get(i + 1) == Some(&b'\\') { 3 } else { 2 };
                    i += usize::from(bytes.get(i) == Some(&b'\''));
                }
                _ => i += 1,
            }
        }
        let end = i.min(bytes.len());
        next = (end < bytes.len()).then_some(end + 1);
        Some(start..end)
    })
}

/// The statements of a line as it is written, a comment left out. A `;` among
/// a define's arguments is a part of them.
pub(crate) fn statements_on(line: &str) -> impl Iterator<Item = &str> {
    let line = strip_comment(line);
    let whole = is_attempted_define(line.trim());
    let mut cut = statements(line);
    std::iter::from_fn(move || cut.next().map(|range| if whole { cut.by_ref().last(); line } else { &line[range] }))
}

/// A line's first statement, and the rest of the line from its `;` on.
pub(super) fn before_tail(line: &str) -> (&str, &str) {
    // Nearly every line has none, which the search alone settles.
    let first = if line.contains(';') { statements(line).next() } else { None };
    line.split_at(first.map_or(line.len(), |first| first.end))
}

/// The gate `parse_define` opens with. A line that passes it is an attempted
/// define even when the rest is malformed.
fn is_attempted_define(trimmed: &str) -> bool {
    trimmed.starts_with("define(")
}

/// Name what is wrong with an attempted define. Only called after
/// `parse_define` returned None, so some branch below always fires.
/// `trimmed` is the comment-stripped line the parse actually saw; `raw`
/// is the line as written, needed to tell a truncating comment apart from
/// a genuinely unbalanced paren.
fn diagnose_define(trimmed: &str, raw: &str) -> String {
    let inside_plus = trimmed.strip_prefix("define(").unwrap_or("");
    let Some((inside, after)) = split_outer_parens(inside_plus) else {
        // Comments are stripped before defines are parsed, so a `//` INSIDE
        // the body cuts the line off ahead of its real closing paren.
        // Reporting a missing `)` there names a character that is sitting
        // right there in the editor.
        if comment_inside_define_body(raw) {
            return "the line ends at the `//` here, before the `)` of the `define`: put the comment after the `)`".to_string();
        }
        return NOT_CLOSED.to_string();
    };
    if after.trim_matches(any_of(") \t")).is_empty() && !after.trim().is_empty() {
        return "one `)` closes the `define`, and there are more".to_string();
    }
    if !after.trim().is_empty() {
        return format!("the `define` is over at its `)`, and `{}` comes after it: a comment starts with `//`", after.trim());
    }
    let Some((name, _body)) = split_top_level_comma(inside) else {
        return NO_COMMA.to_string();
    };
    not_a_name(name.trim())
}

// GNU m4 reads on to the end of the file for the bracket.
const NOT_CLOSED: &str = "ERROR: end of file in argument list\nthe bracket of this `define` is not closed: it goes as in \
     `define(sum_r, w19)`";
const NO_COMMA: &str = "a comma goes between the name of a `define` and what it stands for, as in `define(sum_r, w19)`";

fn not_a_name(name: &str) -> String {
    if name.is_empty() {
        return "a name goes before the comma of a `define`, as in `define(sum_r, w19)`".to_string();
    }
    format!("`{name}` cannot be a name for m4: a name has letters, digits and _ only, and does not start with a digit")
}

/// Whether a `//` INSIDE a `define(...)` body is what broke the parse. False
/// when the raw line is malformed for some other reason, so the caller falls
/// back to the structural diagnosis.
fn comment_inside_define_body(raw: &str) -> bool {
    let raw = raw.trim();
    // The line as written IS a well-formed define; only the comment strip
    // made it look otherwise.
    parse_define(raw).is_some() && strip_comment(raw).len() < raw.len()
}

/// A define's name, its body, and what follows the call from its `;` on.
fn parse_define(trimmed: &str) -> Option<(String, String, &str)> {
    // GNU m4 reads a call only when the bracket follows the name directly:
    // `define (fp, x29)` reaches the assembler as it is written.
    let inside_plus = trimmed.strip_prefix("define(")?;
    let (inside, after) = split_outer_parens(inside_plus)?;
    let after = tail_after(after)?;
    let (name, body) = split_top_level_comma(inside)?;
    // GNU m4 ignores arguments past the body, with a warning.
    let body = split_top_level_comma(body).map_or(body, |(body, _)| body);
    // m4 leaves out only the blanks before an argument, so `define(i_r , w19)`
    // names an `i_r ` that no line can use.
    let name = name.trim_start().to_string();
    let body = body.trim().to_string();
    if !is_valid_ident(name.trim_end()) {
        return None;
    }
    Some((name, body, after))
}

/// What follows a define on its line: nothing, or a `;` and more. `None` for
/// other text, which is no part of a define.
fn tail_after(call: &str) -> Option<&str> {
    let after = call.trim();
    (after.is_empty() || after.starts_with(';')).then_some(after)
}

/// A define whose arguments carry m4 quotes, read as GNU m4 reads them: a
/// quoted piece keeps its commas, parentheses and line breaks and loses one
/// level of quotes, unquoted leading whitespace is dropped, and arguments
/// past the body are ignored (GNU m4 warns and carries on). `lines` starts
/// at the define; the result is the name, the body with its comments
/// stripped, how many lines the call spans, and what follows it.
fn parse_quoted_define<'a>(lines: &[&'a str], line_num: usize) -> Result<(String, String, usize, &'a str), EmuError> {
    let bad = |message: String| EmuError::PreprocError { line: line_num, message };
    let first = lines[0].trim_start();
    let first = &first[first.find('(').unwrap_or(0) + 1..];
    let mut args: Vec<String> = vec![String::new()];
    let (mut quotes, mut parens, mut leading) = (0usize, 0usize, true);
    for (used, line) in lines.iter().enumerate() {
        let text = if used == 0 { first } else { line };
        if used > 0 && (quotes > 0 || !leading) {
            args.last_mut().expect("args starts with one entry").push('\n');
        }
        for (i, c) in text.char_indices() {
            let arg = args.last_mut().expect("args starts with one entry");
            match c {
                '`' => {
                    if quotes > 0 {
                        arg.push(c);
                    }
                    quotes += 1;
                    leading = false;
                }
                '\'' if quotes > 0 => {
                    quotes -= 1;
                    if quotes > 0 {
                        arg.push(c);
                    }
                }
                _ if quotes > 0 => arg.push(c),
                _ if leading && c.is_whitespace() => {}
                ')' if parens == 0 => {
                    let Some(after) = tail_after(strip_comment(&text[i + 1..])) else {
                        return Err(bad("the `define` is over at its `)`: a comment after it starts with `//`".to_string()));
                    };
                    let [name, body, ..] = args.as_slice() else {
                        return Err(bad(NO_COMMA.to_string()));
                    };
                    if !is_valid_ident(name.trim_end()) {
                        return Err(bad(not_a_name(name.trim_end())));
                    }
                    // Comments leave here, as they leave every other line.
                    let mut kept = String::with_capacity(body.len());
                    for (j, part) in body.split('\n').enumerate() {
                        if j > 0 {
                            kept.push('\n');
                        }
                        kept.push_str(strip_comment(part));
                    }
                    return Ok((name.clone(), kept, used + 1, after));
                }
                ',' if parens == 0 => {
                    args.push(String::new());
                    leading = true;
                }
                _ => {
                    parens = match c {
                        '(' => parens + 1,
                        ')' => parens - 1,
                        _ => parens,
                    };
                    arg.push(c);
                    leading = false;
                }
            }
        }
    }
    Err(bad(NOT_CLOSED.to_string()))
}

/// `undefine(`name')` (the GNU-required quoted form) or `undefine(name)`,
/// with one or more comma-separated names. Returns None when the line is
/// not an undefine call at all.
fn parse_undefine(trimmed: &str) -> Option<Vec<String>> {
    let rest = trimmed.strip_prefix("undefine")?;
    let rest = rest.trim_start();
    let inside_plus = rest.strip_prefix('(')?;
    // No paren tracker here: the m4 close-quote apostrophe would read as
    // an unterminated char literal to it. Undefine arguments are bare
    // (possibly quoted) names, so the last ')' is the call's close.
    let close = inside_plus.rfind(')')?;
    if !inside_plus[close + 1..].trim().is_empty() {
        return None;
    }
    let inside = &inside_plus[..close];
    let mut names = Vec::new();
    for part in inside.split(',') {
        let part = part.trim();
        let part = part.strip_prefix('`').unwrap_or(part);
        let part = part.strip_suffix('\'').unwrap_or(part);
        let part = part.trim();
        if part.is_empty() || !is_valid_ident(part) {
            return None;
        }
        names.push(part.to_string());
    }
    Some(names)
}

/// The names a text sets with `=`, each with what stands after it.
pub(super) fn assignments(text: &str) -> HashMap<String, String> {
    text.lines().filter_map(|line| parse_assignment(before_tail(line).0.trim())).collect()
}

pub(crate) fn parse_assignment(trimmed: &str) -> Option<(String, String)> {
    if trimmed.ends_with(':') {
        return None;
    }
    if trimmed.starts_with('.') {
        return None;
    }
    let (ident, rest) = take_ident(trimmed)?;
    let rest = rest.trim_start();
    let rest = rest.strip_prefix('=')?;
    if rest.starts_with('=') {
        return None;
    }
    let body = rest.trim().to_string();
    if body.is_empty() {
        return None;
    }
    Some((ident.to_string(), body))
}

fn split_outer_parens(s: &str) -> Option<(&str, &str)> {
    // `s` starts one character after an opening '(', so depth starts at 1.
    let mut depth: usize = 1;
    let bytes = s.as_bytes();
    let mut in_string = false;
    let mut in_char = false;
    let mut escape = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if escape {
            escape = false;
            i += 1;
            continue;
        }
        if b == b'\\' && (in_string || in_char) {
            escape = true;
            i += 1;
            continue;
        }
        if in_string {
            if b == b'"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if in_char {
            if b == b'\'' {
                in_char = false;
            }
            i += 1;
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'\'' => in_char = true,
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    return Some((&s[..i], &s[i + 1..]));
                }
            }
            _ => {}
        }
        i += 1;
    }
    None
}

fn split_top_level_comma(s: &str) -> Option<(&str, &str)> {
    let mut depth: usize = 0;
    let bytes = s.as_bytes();
    let mut in_string = false;
    let mut in_char = false;
    let mut escape = false;
    for (i, &b) in bytes.iter().enumerate() {
        if escape {
            escape = false;
            continue;
        }
        if b == b'\\' && (in_string || in_char) {
            escape = true;
            continue;
        }
        if in_string {
            if b == b'"' {
                in_string = false;
            }
            continue;
        }
        if in_char {
            if b == b'\'' {
                in_char = false;
            }
            continue;
        }
        match b {
            b'"' => in_string = true,
            b'\'' => in_char = true,
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b',' if depth == 0 => {
                return Some((&s[..i], &s[i + 1..]));
            }
            _ => {}
        }
    }
    None
}

fn take_ident(s: &str) -> Option<(&str, &str)> {
    let mut chars = s.char_indices();
    let (_, first) = chars.next()?;
    if !is_id_start_char(first) {
        return None;
    }
    let mut end = first.len_utf8();
    for (i, c) in chars {
        if is_id_continue_char(c) {
            end = i + c.len_utf8();
        } else {
            break;
        }
    }
    Some((&s[..end], &s[end..]))
}

fn detect_unsupported(line: &str) -> Option<&'static str> {
    // Backtick is m4 open-quote; never legal in this subset.
    if line.contains('`') {
        return Some("backtick-quoted string");
    }
    for kw in &["ifdef", "ifelse", "forloop"] {
        if let Some(after) = line.strip_prefix(kw) {
            if after.trim_start().starts_with('(') {
                return Some(kw);
            }
        }
    }
    if line == "dnl" || line.starts_with("dnl ") || line.starts_with("dnl\t") {
        return Some("dnl");
    }
    None
}

fn is_valid_ident(s: &str) -> bool {
    let mut chars = s.chars();
    match chars.next() {
        Some(c) if is_id_start_char(c) => {}
        _ => return false,
    }
    chars.all(is_id_continue_char)
}

#[inline]
fn is_id_start_byte(b: u8) -> bool {
    matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'_')
}

#[inline]
fn is_id_continue_byte(b: u8) -> bool {
    matches!(b, b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'_')
}

#[inline]
fn is_id_start_char(c: char) -> bool {
    matches!(c, 'A'..='Z' | 'a'..='z' | '_')
}

#[inline]
fn is_id_continue_char(c: char) -> bool {
    matches!(c, 'A'..='Z' | 'a'..='z' | '0'..='9' | '_')
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::rejects;

    #[test]
    fn aggregate_expansion_is_bounded() {
        // A 1 KiB macro body referenced 10000 times expands to ~10 MiB,
        // over the 8 MiB total cap. Each line is under the per-line cap, so
        // only the aggregate guard stops it.
        let body = "x".repeat(1024);
        let mut src = format!("define(big, {body})
");
        for _ in 0..10_000 {
            src.push_str("big
");
        }
        let err = expand(&src).unwrap_err();
        assert!(err.to_string().contains("MiB"), "was: {err}");
    }

    #[test]
    fn expansion_work_is_bounded_across_lines() {
        // Each `P1 G)` line grows to 60 KB in its first round, carries that
        // through a 29-name rename chain, then becomes `Z( 00..0)`, a call
        // whose empty body leaves an empty line. The output cap never sees
        // the ~1.8 MB each line builds; only a budget on every round can.
        let mut head = String::from("define(Z,)\ndefine(P30, `Z(')\n");
        for k in 1..30 {
            head.push_str(&format!("define(P{k}, P{})\n", k + 1));
        }
        head.push_str(&format!("define(G, {})\n", "0".repeat(60_000)));
        let calls = |n: usize| format!("{head}{}", "P1 G)\n".repeat(n));
        assert!(exp(&calls(16)).text.trim().is_empty(), "each line settles to nothing");
        let mut stopped_at = Vec::new();
        for n in [48, 96, 192] {
            let started = std::time::Instant::now();
            match expand(&calls(n)) {
                Ok(r) => panic!("{n} calls expanded to {} bytes with no error", r.text.len()),
                Err(EmuError::PreprocError { line, message }) => {
                    assert!(message.contains("m4 expansion built more than"), "message was: {message}");
                    stopped_at.push(line);
                }
                Err(other) => panic!("expected a PreprocError, got {other}"),
            }
            assert!(
                started.elapsed() < std::time::Duration::from_secs(10),
                "{n} calls took {:?}",
                started.elapsed()
            );
        }
        // One budget for the whole program: every size stops on the same line.
        assert!(stopped_at.iter().all(|&l| l == stopped_at[0]), "stopped at {stopped_at:?}");
    }

    #[test]
    fn the_line_cap_fires_before_the_expansion_is_materialized() {
        // A length test on the finished string would build the full
        // expansion first. One round can multiply its input by the body
        // length: this line is 200_000 bytes of a 4 KiB body, roughly
        // 800 MB, and the 10^11-byte cases students reach by accident
        // would need ~100 GB, an allocation abort on wasm32, not an error
        // message.
        let body = "z".repeat(4096);
        let refs = "big ".repeat(200_000);
        let src = format!("define(big, {body})\n{refs}\n");
        let started = std::time::Instant::now();
        let err = expand(&src).unwrap_err();
        assert!(err.to_string().contains("expansion"), "was: {err}");
        // Bailing during the walk touches ~64 KiB; building the whole
        // string first cannot come close to this bound.
        assert!(
            started.elapsed() < std::time::Duration::from_secs(2),
            "the cap has to fire before the allocation, took {:?}",
            started.elapsed()
        );
    }

    #[test]
    fn substitute_once_refuses_to_build_past_its_limit() {
        // The contract the guard above rests on, pinned directly: the
        // limit bounds what gets BUILT, so the caller never pays for the
        // expansion it is about to reject.
        let mut defines = HashMap::new();
        defines.insert("big".to_string(), "z".repeat(1024));
        let line = "big ".repeat(1000);
        assert!(substitute_once(&line, &defines, 4096).is_none());
        // Under the limit it still expands normally.
        assert_eq!(
            substitute_once("big", &defines, 4096),
            Some("z".repeat(1024))
        );
    }

    #[test]
    fn a_comment_inside_a_define_body_is_named_as_the_cause() {
        // Comments are stripped before defines are parsed, so `//` inside
        // the parens cuts the line off and the error would claim the
        // closing `)` is missing while it sits right there in the editor.
        let err = expand("define(NL, 10 // newline)\n").unwrap_err().to_string();
        assert!(err.contains("the line ends at the `//` here, before the `)` of the `define`"), "message was: {err}");
        assert!(!err.contains("is not closed"), "message was: {err}");
        // A genuinely unbalanced define still gets the structural message.
        let err = expand("define(NL, 10\n").unwrap_err().to_string();
        assert!(err.contains("the bracket of this `define` is not closed"), "message was: {err}");
    }

    #[test]
    fn define_events_keep_each_windowed_binding() {
        // `defines` collapses a redefined name onto its LAST body, which
        // is the wrong answer for anything that reports against a line.
        let src = "define(size, w19)\n\
                   mov size, 1\n\
                   undefine(`size')\n\
                   define(size, w21)\n\
                   mov size, 2\n";
        let r = exp(src);
        assert_eq!(r.defines.get("size").map(String::as_str), Some("w21"));
        assert!(r.windowed.contains("size"));
        assert_eq!(r.define_body_at("size", 2), Some("w19"));
        assert_eq!(r.define_body_at("size", 3), None, "past its undefine");
        assert_eq!(r.define_body_at("size", 5), Some("w21"));
        // A name defined once still binds across the whole file, so a use
        // above its define line keeps resolving.
        let r = exp("mov total, 1\ndefine(total, w20)\n");
        assert_eq!(r.define_body_at("total", 1), Some("w20"));
    }

    fn exp(src: &str) -> Expanded {
        expand(src).expect("expansion should succeed")
    }

    #[test]
    fn define_substitutes_bare_identifier() {
        let r = exp("define(fp, x29)\nmov x0, fp\n");
        assert_eq!(r.text, "\nmov x0, x29");
        assert_eq!(r.defines.get("fp").map(String::as_str), Some("x29"));
    }

    #[test]
    fn define_respects_token_boundary_suffix() {
        let r = exp("define(fp, x29)\nmov x0, fpreg\n");
        assert_eq!(r.text, "\nmov x0, fpreg");
    }

    #[test]
    fn define_respects_token_boundary_prefix() {
        let r = exp("define(fp, x29)\nmov x0, xxfp\n");
        assert_eq!(r.text, "\nmov x0, xxfp");
    }

    #[test]
    fn recursive_expansion_reaches_fixed_point() {
        let r = exp("define(A, B)\ndefine(B, C)\nmov x0, A\n");
        assert_eq!(r.text, "\n\nmov x0, C");
    }

    #[test]
    fn forward_reference_stays_unexpanded_like_gnu_m4() {
        // GNU m4 binds sequentially: a use above the define keeps the
        // bare name (and then fails to assemble, exactly as it does on
        // the course servers). A whole-file binding would make programs
        // work here that the servers reject.
        let r = exp("mov x0, fp\ndefine(fp, x29)\nmov x1, fp\n");
        assert_eq!(r.text, "mov x0, fp\n\nmov x1, x29");
    }

    #[test]
    fn assignment_form_registers_alias_with_body_text() {
        // Assignment-form aliases are recorded separately and the source
        // line stays intact so the parser can pin each one to a section
        // offset (for `.` to mean the right thing).
        let r = exp("alloc = -(16 + 16) & -16\nstp fp, lr, [sp, alloc]!\n");
        assert_eq!(
            r.assignments.get("alloc").map(String::as_str),
            Some("-(16 + 16) & -16")
        );
        assert!(r.text.contains("alloc = -(16 + 16) & -16"));
        assert!(r.text.contains("[sp, alloc]!"));
    }

    #[test]
    fn assignment_form_keeps_line_in_output_and_omits_from_defines() {
        let r = exp("alloc = 32\nmov x0, 1\n");
        assert!(!r.defines.contains_key("alloc"));
        assert_eq!(r.assignments.get("alloc").map(String::as_str), Some("32"));
        assert!(r.text.contains("alloc = 32"));
    }

    #[test]
    fn strips_double_slash_comment_before_substitution() {
        let r = exp("define(fp, x29)\nmov x0, fp // frame pointer\n");
        assert_eq!(r.text.trim_end(), "\nmov x0, x29");
    }

    #[test]
    fn what_follows_a_semicolon_is_text_to_m4() {
        // GNU m4 1.4.19 writes the same for each, less its `//` and `#` comments.
        for (source, text) in [
            ("define(fp, x29)\nmov x0, fp ; to fp // fp", "\nmov x0, x29 ; to x29 "),
            ("define(i_r, w19) ; the i_r\nmov i_r, 1", " ; the w19\nmov w19, 1"),
            ("define(i_r, `w19') ; the i_r\nmov i_r, 1", " ; the w19\nmov w19, 1"),
            ("define(two, mov w0 ; nop)\ntwo", "\nmov w0 ; nop"),
            ("define(two, `mov w0, $1 ; add w0, w0, 1')\ntwo(5) ; nop", "\nmov w0, 5 ; add w0, w0, 1 ; nop"),
            ("define(f, `$1, $2')\nf(mov w0, 1 ; mov w1, 2)", "\nmov w0, 1 ; mov w1"),
            ("define(a, w0)\nmov w1, ';' ; a", "\nmov w1, ';' ; w0"),
            ("nop ; dnl a note\nmov w0, 1", "nop ; mov w0, 1"),
            ("nop ; `mov w0, 1'", "nop ; mov w0, 1"),
            ("nop ; define(k, 5)\nmov w0, k", "nop ; \nmov w0, 5"),
            ("define(later, `dnl')\nnop ; later\nmov w0, 1", "\nnop ; mov w0, 1"),
        ] {
            let got = exp(source).text;
            let squeezed = |text: &str| text.lines().map(|line| line.trim().to_string()).collect::<Vec<_>>();
            assert_eq!(squeezed(&got), squeezed(text), "{source}");
        }
    }

    #[test]
    fn a_note_that_m4_cannot_read_refuses_nothing() {
        // GNU m4 stops at each of these, and so did nothing here before `;` was read.
        for note in ["don`t", "f(the value", "w w", "eval(1"] {
            let source = format!("define(f, `$1')\ndefine(w, w w)\nmov x0, 1 ; {note}\nmov x1, 2\n");
            let expanded = exp(&source);
            assert!(expanded.text.contains("mov x0, 1 ;"), "{note}: {}", expanded.text);
            assert!(expanded.text.ends_with("mov x1, 2"), "{note}: {}", expanded.text);
        }
        // What stands before the `;` is refused as ever.
        assert!(expand("define(f, `$1')\nmov x0, f(1 ; a note\n").is_err());
    }

    #[test]
    fn does_not_strip_semicolon_inside_string_literal() {
        let r = exp(".string \"hello; world\"\n");
        assert_eq!(r.text, ".string \"hello; world\"");
    }

    #[test]
    fn substitutes_inside_char_literal_like_gnu_m4() {
        // m4's own quotes are backtick/quote; a GAS char literal's `'` is
        // plain punctuation to it, so the name inside expands (verified
        // against GNU m4 on the course toolchain).
        let r = exp("define(A, X)\nmov w0, 'A'\n");
        assert_eq!(r.text, "\nmov w0, 'X'");
    }

    #[test]
    fn substitutes_inside_string_literal_like_gnu_m4() {
        // Double quotes mean nothing to m4 either: the server rewrites
        // the format string, so the playground must print the same bytes.
        let r = exp("define(name, WOOD)\n.string \"name is fire\"\n");
        assert_eq!(r.text, "\n.string \"WOOD is fire\"");
    }

    #[test]
    fn string_above_the_define_keeps_its_text() {
        // Sequential binding is what keeps the week-8 shape intact: the
        // `\n` in a string ABOVE define(n, w19) stays, while the same
        // escape below it is rewritten: m4 knows nothing of GAS
        // escapes, so the `n` in `\n` is an ordinary identifier.
        let r = exp(".string \"b\\n\"\ndefine(n, w19)\n.string \"c\\n\"\n");
        assert_eq!(r.text, ".string \"b\\n\"\n\n.string \"c\\w19\"");
    }

    #[test]
    fn hash_starts_an_m4_comment_that_passes_through_verbatim() {
        // GNU m4 copies `#` to end of line unexpanded: the reason the
        // course style writes bare immediates, never `#alloc`.
        let r = exp("define(alloc, 16)\nsub sp, sp, alloc\nsub sp, sp, #alloc\n");
        assert_eq!(r.text, "\nsub sp, sp, 16\nsub sp, sp, #alloc");
    }

    /// Each line as GNU as reads it: what is left of it once the comment goes.
    #[test]
    fn a_hash_opens_a_comment_where_a_statement_could_start_and_nowhere_else() {
        for (line, code) in [
            ("# it's one, with a \"quote", ""),
            ("\t#mov x0, 1", "\t"),
            ("main: # note", "main: "),
            ("a: b:# note", "a: b:"),
            ("1: # note", "1: "),
            ("# one ; mov x0, 1", ""),
            ("mov x0, #5", "mov x0, #5"),
            ("mov x0, #5 // five", "mov x0, #5 "),
            ("mov w0, '#'", "mov w0, '#'"),
            (".string \"# text\"", ".string \"# text\""),
        ] {
            assert_eq!(strip_comment(line), code, "{line}");
        }
        assert_eq!(exp("# /* opens nothing\nmov x0, 1\n# */\n").text, "\nmov x0, 1\n");
        assert_eq!(exp("a: /* one */ # two /* three\nmov x0, 1\n").text, "a:  \nmov x0, 1");
        // A name in one is no macro call, and its line is still there.
        let r = exp("define(foo, x19)\n# foo is foo(1, 2\nmov foo, 1\n");
        assert_eq!((r.text.as_str(), r.line_map), ("\n\nmov x19, 1", vec![1, 2, 3]));
    }

    #[test]
    fn a_file_is_read_as_far_as_its_end() {
        let r = exp("ret\na: .END here\ndon't read\n# 1 \"b.s\"\n.long 1\n  .end\n\"nor this\n");
        assert_eq!(r.text, "ret\na: .END here\n\n\n.long 1\n  .end\n");
        assert_eq!((r.file_starts, r.line_map), (vec![4], vec![1, 2, 3, 4, 5, 6, 7]));
        for kept in [".end: ret\nb .end", ".end = 5\nret", ".ended\nret", "nop .end\nret", ".string \".end\"\nret"] {
            assert_eq!(exp(kept).text, kept);
        }
        // The start is a line of the text, past what a macro has added to it.
        let r = exp("define(two, `nop\nnop')\ntwo\n# 1 \"b.s\"\nret\n");
        assert_eq!((r.text.as_str(), r.file_starts), ("\nnop\nnop\n\nret", vec![4]));
        // In GNU m4's order too, where the line of the start is the same.
        let r = exp("dnl one\nnop\n.end\n%%%\n# 1 \"b.s\"\nret\n");
        assert_eq!((r.text.as_str(), r.file_starts), ("nop\n.end\n\n\nret", vec![4]));
        // `dnl` on a file's last line takes the line break before the start.
        let r = exp("dnl one\nnop dnl two\n# 1 \"b.s\"\nret\n");
        assert_eq!((r.text.as_str(), r.file_starts), ("nop \nret", vec![2]));
    }

    #[test]
    fn unknown_identifier_passes_through() {
        let r = exp("mov x0, xyzzy\n");
        assert_eq!(r.text, "mov x0, xyzzy");
    }

    #[test]
    fn non_ascii_in_string_literal_round_trips_verbatim() {
        // Widening bytes >= 0x80 through `as char` re-encodes them as two
        // bytes, so every non-ASCII byte doubles per round and expansion
        // never reaches a fixed point. One accented char must round-trip.
        let r = exp(".string \"caf\u{e9}\"\n");
        assert_eq!(r.text, ".string \"caf\u{e9}\"");
    }

    #[test]
    fn non_ascii_outside_literals_round_trips_verbatim() {
        // An invisible NBSP pasted from a PDF must not detonate expansion;
        // the lexer owns rejecting it with a useful message.
        let r = exp("mov x0, 1\u{a0}\n");
        assert_eq!(r.text, "mov x0, 1\u{a0}");
    }

    #[test]
    fn define_substitutes_on_a_line_with_non_ascii_string_text() {
        // The guard against the latin-1 widening bug now walks the
        // SUBSTITUTING path through a literal: the accented bytes must
        // round-trip while the name beside them expands.
        let r = exp("define(fp, x29)\nmov x0, fp\n.string \"r\u{e9}sum\u{e9} fp\"\n");
        assert_eq!(r.text, "\nmov x0, x29\n.string \"r\u{e9}sum\u{e9} x29\"");
    }

    #[test]
    fn unterminated_block_comment_fails_naming_its_opening_line() {
        // An unclosed block swallows the rest of the file while keeping
        // line numbers aligned, so assemble would report SUCCESS on a
        // program reduced to nothing (or missing its ret).
        let err = expand("main:\n    mov x0, 1\n/*  mov x1, 2\n    ret\n").unwrap_err();
        match err {
            EmuError::PreprocError { line, message } => {
                assert_eq!(line, 3);
                assert!(message.contains("no `*/` closes it"), "message was: {message}");
            }
            other => panic!("expected PreprocError, got {other:?}"),
        }
    }

    #[test]
    fn closed_block_comments_still_blank_correctly() {
        let r = exp("/* header\nspanning lines */\nmov x0, 1\n");
        assert_eq!(r.text, "\n\nmov x0, 1");
    }

    #[test]
    fn runaway_define_growth_is_capped_by_line_length() {
        // A doubling chain stays under the 32-round recursion guard while
        // growing the line geometrically; the byte cap must stop it.
        let mut src = String::new();
        for i in 0..20 {
            src.push_str(&format!("define(g{i}, g{} g{})\n", i + 1, i + 1));
        }
        src.push_str("define(g20, x)\ng0\n");
        let err = expand(&src).unwrap_err();
        match err {
            EmuError::PreprocError { message, .. } => {
                assert!(message.contains("expansion"), "message was: {message}");
            }
            other => panic!("expected PreprocError, got {other:?}"),
        }
    }

    #[test]
    fn ifdef_is_rejected_as_unsupported() {
        let err = expand("ifdef(FOO, stuff)\n").unwrap_err();
        match err {
            EmuError::PreprocError { line, message } => {
                assert_eq!(line, 1);
                assert!(
                    message.contains("unsupported m4 construct"),
                    "message was: {message}"
                );
                assert!(message.contains("ifdef"), "message was: {message}");
            }
            other => panic!("expected PreprocError, got {other:?}"),
        }
    }

    #[test]
    fn ifelse_is_rejected() {
        rejects(expand("ifelse(1, 2, yes, no)\n"), "unsupported m4 construct: ifelse");
    }

    #[test]
    fn forloop_is_rejected() {
        rejects(expand("forloop(i, 0, 5, foo)\n"), "unsupported m4 construct: forloop");
    }

    #[test]
    fn dnl_runs_in_gnu_m4s_order() {
        let r = exp("dnl skip to end of line\nmov x0, 1\n");
        assert_eq!(r.text, "mov x0, 1");
        assert_eq!(r.line_map, vec![2]);
    }

    #[test]
    fn a_quote_runs_in_gnu_m4s_order() {
        assert_eq!(exp("mov x0, `foo'\n").text, "mov x0, foo");
    }

    #[test]
    fn a_define_ending_in_dnl_leaves_no_line() {
        let r = exp("define(m, w0)dnl\n\tmov m, 1\n\tret\n");
        assert_eq!(r.text, "\tmov w0, 1\n\tret");
        assert_eq!(r.line_map, vec![2, 3]);
        assert_eq!(r.define_events, vec![(1, "m".to_string(), Some("w0".to_string()))]);
    }

    #[test]
    fn divert_where_a_mnemonic_goes_runs_in_gnu_m4s_order() {
        // The line pass leaves `divert(-1)` as text, which no encoder takes.
        let r = exp("divert(-1)\ndefine(fp, x29)\ndivert\n\tmov fp, sp\n");
        assert_eq!(r.text, "\n\tmov x29, sp");
        assert_eq!(r.line_map, vec![3, 4]);
    }

    #[test]
    fn gnu_m4s_order_strips_the_comments_m4_writes() {
        // m4 expands inside `//` and `/* */` comments; the strippers then
        // take them out of what it wrote, keeping its lines.
        let r = exp("define(m, w0)dnl\n\tmov m, 1 // m\n/* m\n m */\tret // m\n");
        assert_eq!(r.text, "\tmov w0, 1 \n\n\tret ");
        assert_eq!(r.line_map, vec![2, 3, 4]);
    }

    #[test]
    fn an_open_block_comment_in_gnu_m4s_order_names_its_source_line() {
        // dnl takes the first line out of what m4 writes, so the comment opens
        // on m4's first output line and the editor's second.
        match expand("dnl a header\n/* open\n\tret\n") {
            Err(EmuError::PreprocError { line, message }) => {
                assert_eq!(line, 2);
                assert!(message.contains("no `*/` closes it"), "message was: {message}");
            }
            other => panic!("expected the open comment, got {other:?}"),
        }
    }

    #[test]
    fn gnu_m4s_order_keeps_bindings_and_assignments() {
        let r = exp("define(`r', `x19')dnl\ndefine(`r', `x20')dnl\nundefine(`t')dnl\nsize = 8\n\tmov r, size\n");
        assert_eq!(r.defines.get("r").map(String::as_str), Some("x20"));
        assert!(r.windowed.contains("r"));
        assert_eq!(r.define_body_at("r", 1), Some("x19"));
        assert_eq!(r.assignments.get("size").map(String::as_str), Some("8"));
        assert_eq!(r.text, "size = 8\n\tmov x20, size");
    }

    #[test]
    fn programs_the_line_pass_reads_keep_its_result() {
        // A label, an assignment or a .req named like a builtin, and a
        // backtick in a comment, all of which the line pass takes as it always has.
        for (src, text) in [
            ("\t.data\ndivert: .word 1\n", "\t.data\ndivert: .word 1"),
            ("divnum = 4\n", "divnum = 4"),
            ("divert .req x19\n", "divert .req x19"),
            ("\tb dnl\ndnl:\n", "\tb dnl\ndnl:"),
            ("// a comment with dnl and `quote\n\tret\n", "\n\tret"),
        ] {
            assert_eq!(exp(src).text, text, "{src:?}");
        }
    }

    #[test]
    fn the_choice_reads_new_forms_and_builtins_where_a_mnemonic_goes() {
        assert!(uses_gnu_order_forms("define(m, w0)dnl\n"));
        assert!(uses_gnu_order_forms("\tmov x0, `y'\n"));
        for word in ["divert", "undivert", "divnum", "changecom"] {
            assert!(uses_gnu_order_forms(&format!("\t{word}(-1)\n")), "{word}");
        }
        assert!(!uses_gnu_order_forms("dnlx _dnl dnl2 xdivert divert_r\n"));
        for line in ["divert(-1)", "a: b:\tdivnum  ", "  changequote (", ".L1: undivert"] {
            assert!(builtin_as_mnemonic(line), "{line:?}");
        }
        for line in ["divert: .word 1", "divert .req x19", "divnum = 4", "\tmov w0, divnum", "1: divert(-1)", "divertx("] {
            assert!(!builtin_as_mnemonic(line), "{line:?}");
        }
    }

    #[test]
    fn a_body_lookup_finds_what_walking_the_events_finds() {
        // Seeded events over three names, defines and undefines, with lines
        // that do not always rise: in GNU m4's order a call's arguments can
        // run past the line its expansion then takes.
        let mut seed = 0x2545_f491_u32;
        let mut next = |n: u32| {
            seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
            (seed >> 16) % n
        };
        let names = ["a", "b", "c"];
        let events: Vec<(usize, String, Option<String>)> = (0..300)
            .map(|k| {
                let body = (next(3) > 0).then(|| format!("w{k}"));
                (1 + next(40) as usize, names[next(3) as usize].to_string(), body)
            })
            .collect();
        let windowed: HashSet<String> = names.iter().map(|n| n.to_string()).collect();
        let index = EventIndex::new(&events, &windowed);
        let expanded = Expanded { define_events: events.clone(), windowed, index, ..Expanded::default() };
        for name in names {
            for line in 0..45 {
                let mut walked = None;
                for (at, event_name, body) in &events {
                    if *at > line {
                        break;
                    }
                    if event_name == name {
                        walked = body.as_deref();
                    }
                }
                assert_eq!(expanded.define_body_at(name, line), walked, "{name} at line {line}");
            }
        }
    }

    #[test]
    fn a_line_pass_that_spends_the_whole_budget_keeps_its_refusal() {
        // The renames use up the budget on a line in the middle; the quoted
        // define at the end sends the program to GNU m4's order, which has
        // nothing left to spend.
        let letters = b"abcdefghijklmnopqrstuvwxyzABCDEF";
        let mut src = String::new();
        for pair in letters.windows(2) {
            src += &format!("define({}, {})\n", pair[0] as char, pair[1] as char);
        }
        src += &format!("define(J, {})\n{}", "a ".repeat(22_500), "J\n".repeat(64));
        let by_line = expand(&src).unwrap_err().to_string();
        assert!(by_line.contains("counting every round of every line"), "{by_line}");
        assert_eq!(expand(&format!("{src}define(`q', `1')\n")).unwrap_err().to_string(), by_line);
    }

    #[test]
    fn a_routed_program_spends_one_work_budget_across_both_passes() {
        // The line pass spends about 60% of the budget on renames inside the
        // strings, which GNU m4's order copies as comments (`changecom`).
        // GNU m4's order then spends about 60% reading one long word again
        // under `divert(-1)`, from `//` lines the line pass strips. Either
        // pass alone fits; both together do not.
        let letters = b"abcdefghijklmnopqrstuvwxyzABCDEF";
        let mut src = String::from("changecom(.ascii)\n");
        for pair in letters.windows(2) {
            src += &format!("define({}, {})\n", pair[0] as char, pair[1] as char);
        }
        src += &format!("define(J, `{}')\n\t.data\n{}", "a ".repeat(22_500), "\t.ascii \"J\"\n".repeat(14));
        let body = "F".repeat(16_384);
        let uses = MAX_EXPANSION_WORK_BYTES / 10 * 6 / (body.len() + 1024);
        src += &format!("divert(-1)\ndefine(`b', `{body}')\n{}divert\n\t.text\n\t.global main\nmain:\tret\n", "// b\n".repeat(uses));
        rejects(expand(&src), "m4 expansion built more than 32 MiB");
    }

    #[test]
    fn alternating_define_caught_at_recursion_limit() {
        // A -> B, B -> A alternates without settling; the guard must fire.
        let err = expand("define(A, B)\ndefine(B, A)\nmov x0, A\n").unwrap_err();
        match err {
            EmuError::PreprocError { message, .. } => {
                assert!(
                    message.contains("m4 recursion"),
                    "message was: {message}"
                );
            }
            other => panic!("expected recursion error, got {other:?}"),
        }
    }

    #[test]
    fn line_map_aligns_with_input() {
        let r = exp("define(fp, x29)\nmov x0, fp\nmov x1, fp\n");
        assert_eq!(r.line_map, vec![1, 2, 3]);
    }

    #[test]
    fn define_line_emits_empty_output_line() {
        let r = exp("define(fp, x29)\n");
        assert_eq!(r.text, "");
        assert_eq!(r.line_map, vec![1]);
    }

    #[test]
    fn label_is_not_treated_as_assignment() {
        let r = exp("foo:\nmov x0, #1\n");
        assert!(r.defines.is_empty(), "defines: {:?}", r.defines);
    }

    #[test]
    fn directive_line_is_not_treated_as_assignment() {
        // `.size foo, . - foo` contains no '=' at identifier-equals shape,
        // but even if it did, lines starting with '.' are directives, not
        // symbol assignments.
        let r = exp(".size foo, . - foo\n");
        assert!(r.defines.is_empty());
    }

    #[test]
    fn multiple_aliases_on_one_register_all_recorded() {
        let r = exp("define(fp, x29)\ndefine(frame, x29)\n");
        assert_eq!(r.defines.get("fp").map(String::as_str), Some("x29"));
        assert_eq!(r.defines.get("frame").map(String::as_str), Some("x29"));
    }

    #[test]
    fn redefined_names_follow_sequential_windows() {
        // Per-function register aliases, GNU style: the same name bound to
        // different registers in different stretches of the file must
        // substitute each body only over its own window.
        let src = "define(size, w19)\n\
                   mov size, 1\n\
                   undefine(`size')\n\
                   define(size, w21)\n\
                   mov size, 2\n";
        let r = exp(src);
        let lines: Vec<&str> = r.text.lines().collect();
        assert_eq!(lines[1], "mov w19, 1");
        assert_eq!(lines[4], "mov w21, 2");
    }

    #[test]
    fn undefined_names_stop_substituting() {
        let src = "define(tmp, w9)\nmov tmp, 1\nundefine(`tmp')\nmov tmp, 2\n";
        let r = exp(src);
        let lines: Vec<&str> = r.text.lines().collect();
        assert_eq!(lines[1], "mov w9, 1");
        assert_eq!(lines[3], "mov tmp, 2", "past its undefine the name is literal");
    }

    #[test]
    fn unquoted_undefine_is_accepted_too() {
        let src = "define(tmp, w9)\nundefine(tmp)\nmov tmp, 2\n";
        let r = exp(src);
        assert!(r.text.contains("mov tmp, 2"));
    }

    #[test]
    fn single_define_binds_sequentially_too() {
        // No whole-file exception for once-defined names: GNU m4 leaves
        // the use above the define alone.
        let src = "mov total, 1\ndefine(total, w20)\n";
        let r = exp(src);
        assert!(r.text.starts_with("mov total, 1"));
    }

    #[test]
    fn a_define_may_quote_its_name_and_body() {
        let r = exp("define(`fp', `x29')\nmov x0, fp\n");
        assert_eq!(r.text, "\nmov x0, x29");
        // Anywhere else a quote runs in GNU m4's order: what it quotes stays unexpanded.
        assert_eq!(exp("define(fp, x29)\nmov x0, `fp'\n").text, "\nmov x0, fp");
    }

    #[test]
    fn a_macro_takes_its_arguments_like_gnu_m4() {
        // The shapes of the csarm run: the count, each argument without
        // its leading blanks, all of them joined, the tenth, and the
        // arguments of a macro whose body never uses them.
        let src = "define(show, `$# [$1] [$2] [$*]')\n\
                   show(a, b,c)\nshow( pad , y )\nshow\nshow(f(1, 2), z)\n\
                   define(tenth, `[$10]')\ntenth(1,2,3,4,5,6,7,8,9,ten)\n\
                   define(two, first, second)\ntwo\ndefine(plain, x21)\nplain(ignored)\n";
        let lines: Vec<String> = exp(src).text.lines().map(str::to_string).collect();
        assert_eq!(lines[1], "3 [a] [b] [a,b,c]");
        assert_eq!(lines[2], "2 [pad ] [y ] [pad ,y ]");
        assert_eq!(lines[3], "0 [] [] []");
        assert_eq!(lines[4], "2 [f(1, 2)] [z] [f(1, 2),z]");
        assert_eq!(lines[6], "[ten]");
        assert_eq!(lines[8], "first");
        assert_eq!(lines[10], "x21");
    }

    #[test]
    fn a_body_spanning_lines_maps_each_line_to_its_call() {
        let src = "define(t_r, x19)\n\
                   define(tri_open, `add     $1, $2, 1   // comments leave\n\
                   \x20       lsr     $1, $1, 1')\n\
                   mov x0, 1\n\
                   tri_open(t_r, x20)\n";
        let r = exp(src);
        // The define over lines 2 and 3 writes one empty line, as GNU m4's does.
        assert_eq!(
            r.text,
            "\n\nmov x0, 1\nadd     x19, x20, 1   \n        lsr     x19, x19, 1"
        );
        assert_eq!(r.line_map, vec![1, 2, 4, 5, 5]);
    }

    #[test]
    fn macro_arguments_close_on_their_own_line() {
        rejects(expand("define(sq, mul $1)\nsq(x0,\n"), "closing `)` on the same line");
        // With a quote the program runs in GNU m4's order, where they may run
        // on; a call or a quote left open at the end of the file stops GNU m4.
        rejects(expand("define(sq, `mul $1, $1, $1')\nsq(x0,\n"), "end of file in argument list");
        rejects(expand("define(sq, `mul $1\n"), "end of file in string");
    }

    #[test]
    fn escaped_backslash_in_string_preserved() {
        let r = exp(".string \"a\\nb\"\n");
        assert_eq!(r.text, ".string \"a\\nb\"");
    }

    #[test]
    fn blank_source_gives_empty_output() {
        let r = exp("");
        assert_eq!(r.text, "");
        assert!(r.line_map.is_empty());
    }

    #[test]
    fn nested_parens_in_define_body_preserved() {
        let r = exp("define(sum, (a + b))\nmov x0, sum\n");
        assert_eq!(r.text, "\nmov x0, (a + b)");
    }

    #[test]
    fn define_with_whitespace_between_name_and_paren_not_required() {
        // GNU m4 reads a call only with the bracket right after the name: this
        // one is no define, and goes to the assembler as it is written.
        let r = exp("define (fp, x29)\nmov x0, fp\n");
        assert_eq!(r.text, "define (fp, x29)\nmov x0, fp");
    }

    #[test]
    fn define_substitutes_every_use_on_one_line() {
        let r = exp("define(i_r, w20)\nadd i_r, i_r, 1\n");
        assert_eq!(r.text, "\nadd w20, w20, 1");
    }

    #[test]
    fn two_aliases_substitute_on_the_same_line() {
        let r = exp("define(fp, x29)\ndefine(lr, x30)\nstp fp, lr, [sp, -16]!\n");
        assert_eq!(r.text, "\n\nstp x29, x30, [sp, -16]!");
    }

    #[test]
    fn a_blank_before_the_comma_makes_another_name() {
        // GNU m4 1.4.19: no line can use `i_r `, and an `i_r` beside it stays.
        for define in ["define(i_r , w19)", "define(i_r\t, w19)", "define(`i_r' , w19)", "define(i_r , `w19')"] {
            assert_eq!(exp(&format!("{define}\nmov i_r, 1\n")).text, "\nmov i_r, 1", "{define}");
            assert_eq!(exp(&format!("define(i_r, w20)\n{define}\nmov i_r, 1\n")).text, "\n\nmov w20, 1", "{define}");
        }
        for define in ["define( i_r, w19)", "define(i_r,w19 )", "define(i_r,  w19)"] {
            assert_eq!(exp(&format!("{define}\nmov i_r, 1\n")).text, "\nmov w19, 1", "{define}");
        }
    }

    #[test]
    fn define_in_the_middle_keeps_lines_aligned() {
        let r = exp("mov x0, 1\ndefine(t_r, x9)\nmov t_r, 2\n");
        assert_eq!(r.text, "mov x0, 1\n\nmov x9, 2");
        assert_eq!(r.text.lines().count(), 3);
        assert_eq!(r.line_map, vec![1, 2, 3]);
    }

    #[test]
    fn chained_defines_stop_at_the_binding_in_effect() {
        // A -> B is bound at the use, B -> x5 only below it: GNU m4
        // expands A to B and stops, because B has no binding yet at that
        // line. The chain completes only when both defines sit above.
        let r = exp("define(A, B)\nmov x0, A\ndefine(B, x5)\nmov x1, A\n");
        assert_eq!(r.text, "\nmov x0, B\n\nmov x1, x5");
    }

    #[test]
    fn source_without_macros_passes_through_unchanged() {
        let src = "mov x0, 3\nadd x1, x0, 4\nsvc 0";
        let r = exp(src);
        assert_eq!(r.text, src);
        assert!(r.defines.is_empty());
        assert!(r.assignments.is_empty());
        assert_eq!(r.line_map, vec![1, 2, 3]);
    }

    #[test]
    fn unsupported_construct_error_carries_its_line_number() {
        // The line pass's refusal and GNU m4's order's.
        for (src, name) in [
            ("mov x0, 1\nmov x1, 2\nforloop(i, 1, 2, x)\n", "forloop"),
            ("mov x0, 1\nmov x1, 2\nifdef(`a', b)\n", "ifdef"),
        ] {
            match expand(src).unwrap_err() {
                EmuError::PreprocError { line, message } => {
                    assert_eq!(line, 3, "the error points at the {name} line");
                    assert_eq!(message, format!("unsupported m4 construct: {name}"));
                }
                other => panic!("expected PreprocError, got {other:?}"),
            }
        }
    }

    #[test]
    fn block_comment_lines_blank_but_keep_line_count() {
        let r = exp("mov x0, 1/* header\nprose */\nmov x1, 2\n");
        assert_eq!(r.text, "mov x0, 1\n\nmov x1, 2");
        assert_eq!(r.line_map, vec![1, 2, 3]);
    }
}
