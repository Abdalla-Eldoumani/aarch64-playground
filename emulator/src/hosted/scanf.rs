//! scanf: `%d %i %u %x %o %p`, `%f %e %g %a`, `%s %c %[...]` and `%n`, with
//! field widths honored (`%4s` writes at most 4 bytes plus NUL) and each
//! number stored in the bytes its length modifier names. Pointer arguments
//! come through the `VarargWalker` printf uses (x1..x7, then the caller's
//! stack).
//!
//! scanf waits where glibc would ask for a byte that is not typed yet: it
//! returns `NeedInput` without using up the partial match, and reads again
//! from where it started once input arrives, so the student's input lands as
//! one read. x0 returns the fields matched, or -1 when input ended before
//! the first one.

use crate::errors::EmuError;
use crate::hosted::libc::{float_bits, is_c_space, parse_strtol, scan_float, skip_space};
use crate::hosted::printf::read_c_string;
use crate::hosted::{
    ARG_NONE, CALL_NO_INPUT, CALL_NO_MATCH, CALL_OK, CALL_STOPPED, CallRecord, Conversion,
    HostContext, HostOutcome, MAX_CALL_BYTES, VarargWalker,
};

/// The first 8 of the `size` bytes a conversion stored at `addr`, as a
/// little-endian number, for the call card.
fn stored_at(mem: &crate::memory::Memory, addr: u64, size: u64) -> u64 {
    (0..size.min(8)).fold(0, |value, i| {
        value | u64::from(mem.read_u8(addr.wrapping_add(i)).unwrap_or(0)) << (8 * i)
    })
}

/// One conversion of a format.
struct Spec {
    conv: char,
    /// `*`: read the field and store nothing.
    suppress: bool,
    /// The most bytes the field may take. This is the one overflow defense C
    /// gives students (`%4s` on a 5-byte buffer), so it must bound the read.
    width: usize,
    /// How many bytes a number, or each character of a text, takes in
    /// memory: 4 for the wide characters of `%lc`, `%ls` and `%l[`.
    size: usize,
    /// The bytes a `%c`, `%s` or `%[` field may hold; None for any other
    /// letter, and for a set no `]` closes.
    takes: Option<[bool; 256]>,
    /// Where the format goes on.
    end: usize,
}

impl Spec {
    /// The conversion whose `%` is at `start`, None when the format ends
    /// before its letter.
    fn read(fmt: &[u8], start: usize) -> Option<Self> {
        let mut f = start + 1;
        let suppress = fmt.get(f) == Some(&b'*');
        f += usize::from(suppress);
        let mut width = 0usize;
        while let Some(digit) = fmt.get(f).filter(|b| b.is_ascii_digit()) {
            width = width.saturating_mul(10).saturating_add(usize::from(digit - b'0'));
            f += 1;
        }
        // One modifier at most, as in glibc: `%hld` is `%h` and an unknown `l`.
        let (size, letters) = match fmt[f..] {
            [b'h', b'h', ..] => (1, 2),
            [b'h', ..] => (2, 1),
            [b'l', b'l', ..] => (16, 2),
            [b'L', ..] => (16, 1),
            [b'l' | b'z' | b'j' | b't', ..] => (8, 1),
            _ => (4, 0),
        };
        f += letters;
        let conv = char::from(*fmt.get(f)?);
        let mut end = f + 1;
        let size = match conv {
            'p' => 8,
            'c' | 's' | '[' => if size >= 8 { 4 } else { 1 },
            // 16 bytes is a long double, which stays unread.
            'a' | 'e'..='g' | 'A' | 'E'..='G' => size.max(4),
            _ => size.min(8),
        };
        let takes = match conv {
            'c' => Some([true; 256]),
            's' => Some(std::array::from_fn(|b| !is_c_space(b as u8))),
            '[' => scan_set(&fmt[end..]).map(|(set, close)| {
                end += close;
                set
            }),
            _ => None,
        };
        let width = match width {
            0 if conv == 'c' => 1,
            0 => usize::MAX,
            _ => width,
        };
        Some(Spec { conv, suppress, width, size, takes, end })
    }
}

/// The bytes a `%[` takes, and how far past its `[` the set ends; None when
/// no `]` closes it. A `]` or `-` right after the `[` or `[^` is one of the
/// bytes, and `a-z` is a range unless it runs backwards.
fn scan_set(fmt: &[u8]) -> Option<([bool; 256], usize)> {
    let negated = fmt.first() == Some(&b'^');
    let first = usize::from(negated);
    let mut set = [negated; 256];
    let mut i = first;
    loop {
        let b = *fmt.get(i)?;
        if b == b']' && i > first {
            return Some((set, i + 1));
        }
        match fmt.get(i + 1) {
            Some(&to) if b == b'-' && i > first && to != b']' && fmt[i - 1] <= to => {
                set[usize::from(fmt[i - 1])..=usize::from(to)].fill(!negated);
            }
            _ => set[usize::from(b)] = !negated,
        }
        i += 1;
    }
}

pub fn scanf(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fmt_ptr = ctx.regs.read_gpr(0, true);
    let fmt = read_c_string(ctx.mem, fmt_ptr, "scanf's format string")?;
    if let Some(call) = ctx.call.as_deref_mut() {
        call.begin(&fmt);
    }

    // Bytes read so far. Nothing leaves stdin until the call finishes, so
    // a stall mid-field re-reads from the start once input arrives.
    let mut in_pos: usize = 0;
    // Pointer args follow AAPCS64 varargs: x1..x7 then the stack spill.
    let mut walker = VarargWalker::new(1);
    let mut matched: i64 = 0;
    // The input ended where glibc asks for another byte.
    let mut ran_out = false;

    let mut f = 0;
    while f < fmt.len() {
        let blanks = is_c_space(fmt[f]);
        f = skip_space(&fmt, f);
        let spec = if fmt.get(f) == Some(&b'%') {
            // A format that ends inside a conversion reads nothing more.
            let Some(spec) = Spec::read(&fmt, f) else { break };
            Some(spec)
        } else {
            None
        };
        // White space in the format reads over any run of it in the input,
        // and so does every conversion but `%c`, `%[` and `%n`. The run ends
        // at a byte that is not one, so a format that ends in white space
        // waits for the next thing typed.
        if blanks || spec.as_ref().is_some_and(|spec| !matches!(spec.conv, 'c' | '[' | 'n')) {
            in_pos = skip_space(ctx.stdin, in_pos);
            if in_pos == ctx.stdin.len() && !ctx.stdin_closed {
                ran_out = true;
                break;
            }
        }
        let Some(spec) = spec else {
            // Any other character must come next in the input.
            let Some(want) = fmt.get(f) else { break };
            ran_out = in_pos == ctx.stdin.len();
            if ctx.stdin.get(in_pos) != Some(want) {
                break;
            }
            in_pos += 1;
            f += 1;
            continue;
        };

        // Pushed as a field that did not match: each way out of the match
        // below that is not one says so instead.
        if let Some(call) = ctx.call.as_deref_mut() {
            let row = Conversion {
                fmt_start: f,
                fmt_end: spec.end,
                source: ARG_NONE,
                text_start: in_pos,
                text_end: in_pos,
                code: CALL_NO_MATCH,
                ..Conversion::default()
            };
            call.push(&fmt, row);
        }
        f = spec.end;
        walker.last = (ARG_NONE, 0);
        let written = ctx.mem.bytes_written();
        // The field met a byte that is no wide character.
        let mut unfit = false;

        match (spec.conv, spec.takes) {
            ('%', _) => {
                ran_out = in_pos == ctx.stdin.len();
                if ctx.stdin.get(in_pos) != Some(&b'%') {
                    break;
                }
                in_pos += 1;
            }
            ('n', _) => {
                if !spec.suppress {
                    let ptr = walker.next_int(ctx);
                    ctx.mem.write_bytes(ptr, &(in_pos as u64).to_le_bytes()[..spec.size])?;
                }
            }
            ('c' | 's' | '[', Some(takes)) => {
                let input = &ctx.stdin[in_pos..];
                let mut len =
                    input.iter().take(spec.width).take_while(|&&b| takes[usize::from(b)]).count();
                // The C locale has no wide character past 127: `%lc` and
                // `%ls` stop the call at such a byte, which stays read.
                if spec.size == 4 && spec.conv != '[' {
                    let plain = input[..len].iter().take_while(|b| b.is_ascii()).count();
                    unfit = plain < len;
                    len = plain;
                }
                // The field ran into the end of the input with width to
                // spare: more of it may still arrive.
                let short = len == input.len() && len < spec.width;
                ran_out = short && (len == 0 || spec.conv == 'c' || !ctx.stdin_closed);
                if (len == 0 && !unfit) || (ran_out && !ctx.stdin_closed) {
                    break;
                }
                if !spec.suppress {
                    let ptr = walker.next_int(ctx);
                    let nul: &[u8] = if spec.conv == 'c' || unfit { &[] } else { &[0] };
                    for (i, &b) in ctx.stdin[in_pos..][..len].iter().chain(nul).enumerate() {
                        // `%l[` steps over the place of a byte past 127.
                        if spec.size == 1 || b.is_ascii() {
                            let at = ptr.wrapping_add((i * spec.size) as u64);
                            ctx.mem.write_bytes(at, &u32::from(b).to_le_bytes()[..spec.size])?;
                        }
                    }
                }
                in_pos += len + usize::from(unfit);
                // A `%5c` the input ends in keeps what it stored, uncounted.
                matched += i64::from(!spec.suppress && !ran_out && !unfit);
            }
            ('d' | 'i' | 'u' | 'x' | 'X' | 'o' | 'p' | 'a' | 'e'..='g' | 'A' | 'E'..='G', _)
                if spec.size <= 8 =>
            {
                let input = &ctx.stdin[in_pos..];
                let Some((bits, read)) =
                    read_number(input, spec.width, ctx.stdin_closed, spec.conv, spec.size == 8)
                else {
                    ran_out = true;
                    break;
                };
                in_pos += read;
                let Some(bits) = bits else { break };
                if !spec.suppress {
                    let ptr = walker.next_int(ctx);
                    ctx.mem.write_bytes(ptr, &bits.to_le_bytes()[..spec.size])?;
                    matched += 1;
                }
            }
            _ => {
                if let Some(row) = ctx.call.as_deref_mut().and_then(CallRecord::current) {
                    row.code = CALL_STOPPED;
                }
                break;
            }
        }
        if let Some(row) = ctx.call.as_deref_mut().and_then(CallRecord::current) {
            row.code = match (unfit, ran_out) {
                (true, _) => CALL_NO_MATCH,
                (_, true) => CALL_NO_INPUT,
                _ => CALL_OK,
            };
            (row.source, row.arg) = walker.last;
            row.size = ctx.mem.bytes_written() - written;
            row.stored = stored_at(ctx.mem, row.arg, row.size);
            row.text_end = in_pos;
        }
        if ran_out || unfit {
            break;
        }
    }
    if ran_out && !ctx.stdin_closed {
        return Ok(HostOutcome::NeedInput);
    }

    if let Some(call) = ctx.call.as_deref_mut() {
        let set = call.rows.last().is_some_and(|row| call.fmt[row.fmt_end - 1] == b']');
        if let Some(row) = call.current().filter(|row| row.code == CALL_NO_MATCH) {
            if ran_out {
                row.code = CALL_NO_INPUT;
            } else {
                // The input word it met instead, as far as the card shows one,
                // or the one letter a `%[` met.
                let limit = ctx.stdin.len().min(row.text_start + MAX_CALL_BYTES + 1);
                let ends = |b: u8| if set { !matches!(b, 0x80..=0xBF) } else { is_c_space(b) };
                row.text_end = (row.text_start + 1..limit)
                    .find(|&i| ends(ctx.stdin[i]))
                    .unwrap_or(limit);
            }
        }
        let read = call.rows.iter().map(|row| row.text_end).fold(in_pos, usize::max);
        call.set_text(&ctx.stdin[..read]);
    }
    // Commit: drop the bytes we consumed. The answer is an int in w0, C's EOF
    // (-1) when the input ended before the first field.
    ctx.stdin.drain(..in_pos);
    let result = if ran_out && matched == 0 { -1 } else { matched };
    ctx.regs.write_gpr(0, false, result as u64);
    Ok(HostOutcome::Continue)
}

/// One number field, read as glibc's scanf reads it: at most `width` bytes,
/// up to the first that cannot continue the number. None stalls: glibc would
/// ask for a byte past the queued input, and it may still arrive (once stdin
/// is closed, that end is EOF). Otherwise the bits to store, None for a field
/// that is no number, and the bytes read. scanf puts back only the byte it
/// stopped at, so `-` or `0x` with no digit after it stays read.
fn read_number(
    input: &[u8],
    width: usize,
    closed: bool,
    conv: char,
    long: bool,
) -> Option<(Option<u64>, usize)> {
    let field = &input[..input.len().min(width)];
    // What printf writes for a null pointer, in any case.
    if conv == 'p' && width >= 5 && field.first() == Some(&b'(') {
        let same = |(typed, want): &(&u8, &u8)| typed.to_ascii_lowercase() == **want;
        let read = field.iter().zip(b"(nil)").take_while(same).count();
        let ran_out = read == input.len() && read < 5;
        return if ran_out && !closed { None } else { Some(((read == 5).then_some(0), read)) };
    }
    let whole = match conv {
        'd' => Some((10, true)),
        'i' => Some((0, true)),
        'u' => Some((10, false)),
        'x' | 'X' | 'p' => Some((16, false)),
        'o' => Some((8, false)),
        _ => None,
    };
    let (bits, read, ran_out) = if let Some((base, signed)) = whole {
        let (value, used) = parse_strtol(field, base, signed);
        let sign = usize::from(matches!(field, [b'-' | b'+', ..]));
        // strtol leaves the x of a `0x` with no digit; scanf has read it.
        let bare_prefix = used == sign + 1
            && matches!(base, 0 | 16)
            && matches!(field[sign..], [b'0', b'x' | b'X', ..]);
        let (bits, read) = match used {
            0 => (None, sign),
            _ if bare_prefix => (None, used + 1),
            _ => (Some(value), used),
        };
        // glibc looks at the byte after a whole number even when the width
        // is spent, except after a `0x` that spent it.
        (bits, read, read == input.len() && !(bare_prefix && read == width))
    } else {
        let scan = scan_float(field);
        let bits = scan.taken.then(|| float_bits(&field[..scan.read], !long));
        (bits, scan.read, scan.ran_out && input.len() < width)
    };
    if input.is_empty() || (ran_out && !closed) { None } else { Some((bits, read)) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Host;

    impl Host {
        fn place_fmt(&mut self, fmt: &str) {
            let fmt_addr = 0x0050_0000u64;
            for (i, b) in fmt.as_bytes().iter().enumerate() {
                self.mem.write_u8(fmt_addr + i as u64, *b).unwrap();
            }
            self.mem
                .write_u8(fmt_addr + fmt.len() as u64, 0)
                .unwrap();
            self.regs.write_gpr(0, true, fmt_addr);
        }
    }

    fn closed_ctx(h: &mut Host) -> HostContext<'_> {
        let mut ctx = h.ctx();
        ctx.stdin_closed = true;
        ctx
    }

    #[test]
    fn percent_ld_writes_eight_bytes() {
        // scanf("%ld", &x) must write 8 bytes; a fixed write_u32 here
        // leaves the top 4 bytes of a .dword stale. Pre-fill the destination
        // with 0xFF so a 4-byte write would leave the high half set.
        let mut h = Host::new();
        h.place_fmt("%ld");
        let dst = 0x0060_0000u64;
        h.mem.write_u64(dst, 0xFFFF_FFFF_FFFF_FFFF).unwrap();
        h.regs.write_gpr(1, true, dst);
        h.stdin.extend_from_slice(b"5
");
        scanf(&mut closed_ctx(&mut h)).unwrap();
        assert_eq!(h.mem.read_u64(dst).unwrap(), 5, "the full 8 bytes were written");
        // plain %d still writes only the low 4 bytes.
        let mut h = Host::new();
        h.place_fmt("%d");
        h.mem.write_u64(dst, 0xFFFF_FFFF_0000_0000).unwrap();
        h.regs.write_gpr(1, true, dst);
        h.stdin.extend_from_slice(b"7
");
        scanf(&mut closed_ctx(&mut h)).unwrap();
        assert_eq!(h.mem.read_u32(dst).unwrap(), 7);
        assert_eq!(h.mem.read_u32(dst + 4).unwrap(), 0xFFFF_FFFF, "high half untouched");
    }

    #[test]
    fn percent_c_with_a_huge_width_does_not_panic() {
        // A `%<huge>c` width saturated to usize::MAX and `in_pos + count`
        // wrapped, then sliced out of order and panicked the instance. It
        // must instead stall (waiting for input that cannot arrive).
        let mut h = Host::new();
        h.place_fmt("%2000000000c");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"ab");
        let outcome = scanf(&mut h.ctx()).unwrap();
        assert_eq!(outcome, HostOutcome::NeedInput);
    }

    #[test]
    fn a_pasted_nbsp_does_not_split_a_percent_s_token() {
        // stdin "a\u{a0}b\n" arrives as UTF-8 bytes 61 C2 A0 62 0A. C's
        // isspace rejects both 0xC2 and 0xA0, so glibc reads the whole
        // run "a\u{a0}b" as one %s token; the Unicode predicate split it
        // after the C2 lead byte, storing a string ending mid-character.
        let mut h = Host::new();
        h.place_fmt("%s");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice("a\u{a0}b\n".as_bytes());
        let outcome = scanf(&mut h.ctx()).unwrap();
        assert_eq!(outcome, HostOutcome::Continue);
        assert_eq!(h.regs.read_gpr(0, true), 1);
        let mut stored = Vec::new();
        for i in 0..5 {
            stored.push(h.mem.read_u8(0x0060_0000 + i).unwrap());
        }
        assert_eq!(stored, vec![0x61, 0xC2, 0xA0, 0x62, 0x00]);
    }

    #[test]
    fn scanf_returns_eof_on_closed_empty_stdin() {
        let mut h = Host::new();
        h.place_fmt("%d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        let outcome = scanf(&mut closed_ctx(&mut h)).unwrap();
        assert_eq!(outcome, HostOutcome::Continue);
        assert_eq!(h.regs.read_gpr(0, true), 0xFFFF_FFFF);
    }

    #[test]
    fn scanf_completes_a_trailing_token_when_stdin_is_closed() {
        // "42" with no trailing separator stalls waiting for more digits
        // while stdin stays open; a closed stdin makes the token complete.
        let mut h = Host::new();
        h.place_fmt("%d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"42");
        let outcome = scanf(&mut closed_ctx(&mut h)).unwrap();
        assert_eq!(outcome, HostOutcome::Continue);
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 42);
    }

    #[test]
    fn scanf_reports_the_partial_match_count_at_eof() {
        let mut h = Host::new();
        h.place_fmt("%d %d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 0x0060_0004);
        h.stdin.extend_from_slice(b"7\n");
        let outcome = scanf(&mut closed_ctx(&mut h)).unwrap();
        assert_eq!(outcome, HostOutcome::Continue);
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 7);
    }

    #[test]
    fn field_width_bounds_a_string_read() {
        // `%4s` is the defensive idiom C gives students; it used to write
        // the whole token unbounded.
        let mut h = Host::new();
        h.place_fmt("%4s");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.mem.write_u32(0x0060_0008, 0xDEAD_BEEF).unwrap();
        h.stdin.extend_from_slice(b"AAAAAAAAAAAAAAAAAAAA \n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 0x4141_4141);
        assert_eq!(h.mem.read_u8(0x0060_0004).unwrap(), 0);
        // The sentinel two words up must be untouched.
        assert_eq!(h.mem.read_u32(0x0060_0008).unwrap(), 0xDEAD_BEEF);
        // The unread tail stays queued for the next read.
        assert_eq!(&h.stdin[..3], b"AAA");
    }

    #[test]
    fn field_width_bounds_an_int_read() {
        let mut h = Host::new();
        h.place_fmt("%2d%2d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 0x0060_0004);
        h.stdin.extend_from_slice(b"12345 \n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 2);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 12);
        assert_eq!(h.mem.read_u32(0x0060_0004).unwrap(), 34);
        assert_eq!(&h.stdin[..2], b"5 ");
    }

    #[test]
    fn width_qualified_char_reads_that_many_bytes() {
        let mut h = Host::new();
        h.place_fmt("%3c");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"abcd");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u8(0x0060_0000).unwrap(), b'a');
        assert_eq!(h.mem.read_u8(0x0060_0002).unwrap(), b'c');
        assert_eq!(h.stdin, b"d");
    }

    #[test]
    fn eighth_pointer_comes_from_the_stack_spill() {
        // AAPCS64 passes the 9th arg (fmt + 8 pointers) at [sp]; walking a
        // bare register counter read x8, a live scratch register.
        let mut h = Host::new();
        h.place_fmt("%d %d %d %d %d %d %d %d");
        for i in 0..7 {
            h.regs
                .write_gpr(1 + i, true, 0x0060_0000 + (i as u64) * 4);
        }
        // A fresh RegisterFile has sp = 0; park it inside the mapped page.
        let sp = 0x0060_0800u64;
        h.regs.write_sp(sp);
        h.mem.write_u64(sp, 0x0060_0000 + 7 * 4).unwrap();
        // Poison x8 so a regression to the register walk shows up.
        h.regs.write_gpr(8, true, 0x0060_0100);
        h.mem.write_u32(0x0060_0100, 0xCAFE_F00D).unwrap();
        h.stdin.extend_from_slice(b"1 2 3 4 5 6 7 8\n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 8);
        assert_eq!(h.mem.read_u32(0x0060_0000 + 7 * 4).unwrap(), 8);
        assert_eq!(h.mem.read_u32(0x0060_0100).unwrap(), 0xCAFE_F00D);
    }

    #[test]
    fn percent_i_reads_hex_with_either_prefix_case() {
        for input in [b"0x1f \n".as_slice(), b"0X1F \n".as_slice()] {
            let mut h = Host::new();
            h.place_fmt("%i");
            h.regs.write_gpr(1, true, 0x0060_0000);
            h.stdin.extend_from_slice(input);
            scanf(&mut h.ctx()).unwrap();
            assert_eq!(h.regs.read_gpr(0, true), 1, "input {input:?}");
            assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 0x1F, "input {input:?}");
        }
    }

    #[test]
    fn percent_x_accepts_an_uppercase_prefix() {
        let mut h = Host::new();
        h.place_fmt("%x");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"0X1F\n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 0x1F);
    }

    /// A field of any width, with stdin still open.
    fn typed(input: &[u8], conv: char) -> Option<(Option<u64>, usize)> {
        read_number(input, usize::MAX, false, conv, true)
    }

    #[test]
    fn overflowing_digits_saturate_like_strtol() {
        assert_eq!(typed(b"99999999999999999999 ", 'd'), Some((Some(i64::MAX as u64), 20)));
        assert_eq!(typed(b"-99999999999999999999 ", 'd'), Some((Some(i64::MIN as u64), 21)));
    }

    #[test]
    fn a_hex_prefix_with_no_digits_fails_the_field_and_stays_read() {
        assert_eq!(typed(b"0xzz ", 'i'), Some((None, 2)));
        assert_eq!(typed(b"0Xzz ", 'x'), Some((None, 2)));
        assert_eq!(typed(b"0xzz ", 'f'), Some((None, 2)));
    }

    #[test]
    fn a_dangling_exponent_fails_the_field_like_glibc() {
        // glibc reads `1.5e`, cannot use all of it, and fails the field;
        // the space it stopped at is left for the next read.
        assert_eq!(typed(b"1.5e \n", 'f'), Some((None, 4)));
    }

    #[test]
    fn a_word_at_the_end_of_queued_input_waits_for_more() {
        // `inf` may still become `infinity`, and `in` may still become
        // `inf`, so open stdin stalls; closed, the end is EOF.
        let closed = |input| read_number(input, usize::MAX, true, 'f', true);
        assert_eq!(typed(b"inf", 'f'), None);
        assert_eq!(closed(b"inf"), Some((Some(f64::INFINITY.to_bits()), 3)));
        assert_eq!(typed(b"in", 'f'), None);
        assert_eq!(closed(b"in"), Some((None, 2)));
    }

    #[test]
    fn a_word_nothing_can_change_does_not_wait() {
        // The Enter breaks `in`, though it is the last byte queued, and the
        // last letter of `infinity` ends it.
        assert_eq!(typed(b"in\n", 'f'), Some((None, 3)));
        assert_eq!(typed(b"infinity", 'f'), Some((Some(f64::INFINITY.to_bits()), 8)));
    }

    #[test]
    fn scanf_single_int() {
        let mut h = Host::new();
        h.place_fmt("%d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"42\n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 42);
    }

    #[test]
    fn scanf_negative_int() {
        let mut h = Host::new();
        h.place_fmt("%d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"-7 ");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap() as i32, -7);
    }

    #[test]
    fn scanf_two_ints_separated_by_space() {
        let mut h = Host::new();
        h.place_fmt("%d %d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 0x0060_0004);
        h.stdin.extend_from_slice(b"3 5\n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 2);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 3);
        assert_eq!(h.mem.read_u32(0x0060_0004).unwrap(), 5);
    }

    #[test]
    fn scanf_returns_need_input_when_stdin_empty() {
        let mut h = Host::new();
        h.place_fmt("%d");
        let outcome = scanf(&mut h.ctx()).unwrap();
        assert_eq!(outcome, HostOutcome::NeedInput);
        // Stdin must be untouched so a later push can supply the field.
        assert!(h.stdin.is_empty());
    }

    #[test]
    fn scanf_stalls_when_int_is_incomplete() {
        let mut h = Host::new();
        h.place_fmt("%d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"12"); // no trailing whitespace / EOF
        let outcome = scanf(&mut h.ctx()).unwrap();
        assert_eq!(outcome, HostOutcome::NeedInput);
        assert_eq!(h.stdin, b"12"); // rolled back
    }

    #[test]
    fn scanf_resumes_after_push_stdin() {
        let mut h = Host::new();
        h.place_fmt("%d");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"12");
        assert_eq!(
            scanf(&mut h.ctx()).unwrap(),
            HostOutcome::NeedInput
        );
        // User supplies a terminating newline; retry should now succeed.
        h.stdin.extend_from_slice(b"3\n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 123);
    }

    #[test]
    fn scanf_string_reads_up_to_whitespace() {
        let mut h = Host::new();
        h.place_fmt("%s");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"hello world\n");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        let mut out = Vec::new();
        for i in 0..5 {
            out.push(h.mem.read_u8(0x0060_0000 + i).unwrap());
        }
        assert_eq!(out, b"hello");
        assert_eq!(h.mem.read_u8(0x0060_0000 + 5).unwrap(), 0);
    }

    #[test]
    fn a_destination_at_the_top_of_memory_stays_defined() {
        // A `%s` or `%c` destination is whatever address the program put
        // in the argument register. Walking it with `ptr + i` panicked the
        // instance in a debug build once the token crossed u64::MAX; the
        // walk wraps by contract now.
        let mut h = Host::new();
        h.place_fmt("%s");
        h.regs.write_gpr(1, true, u64::MAX - 1);
        h.stdin.extend_from_slice(b"abc ");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u8(u64::MAX).unwrap(), b'b');
        assert_eq!(h.mem.read_u8(0).unwrap(), b'c');
        assert_eq!(h.mem.read_u8(1).unwrap(), 0);

        let mut h = Host::new();
        h.place_fmt("%3c");
        h.regs.write_gpr(1, true, u64::MAX);
        h.stdin.extend_from_slice(b"xyz");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.mem.read_u8(u64::MAX).unwrap(), b'x');
        assert_eq!(h.mem.read_u8(1).unwrap(), b'z');
    }

    #[test]
    fn scanf_char_reads_one_byte_even_whitespace() {
        let mut h = Host::new();
        h.place_fmt("%c");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b" A");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u8(0x0060_0000).unwrap(), b' ');
    }

    #[test]
    #[allow(clippy::approx_constant)] // 3.14 is the literal stdin text, not an approximation of pi
    fn scanf_plain_f_stores_a_4_byte_float() {
        // C contract: scanf("%f", &x) writes a 4-byte float. A program
        // then reads it back with `ldr s0, [addr]`.
        let mut h = Host::new();
        h.place_fmt("%f");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"3.14 ");
        // Sentinel just past the float: %f must not touch bytes 4..8.
        h.mem.write_u32(0x0060_0004, 0xDEAD_BEEF).unwrap();
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        let bits = h.mem.read_u32(0x0060_0000).unwrap();
        let value = f32::from_bits(bits);
        assert!((value - 3.14).abs() < 1e-6);
        assert_eq!(h.mem.read_u32(0x0060_0004).unwrap(), 0xDEAD_BEEF);
    }

    #[test]
    #[allow(clippy::approx_constant)] // 3.14 is the literal stdin text, not an approximation of pi
    fn scanf_lf_stores_an_8_byte_double() {
        let mut h = Host::new();
        h.place_fmt("%lf");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"3.14 ");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        let bits = h.mem.read_u64(0x0060_0000).unwrap();
        let value = f64::from_bits(bits);
        assert!((value - 3.14).abs() < 1e-12);
    }

    #[test]
    fn scanf_hex_field() {
        let mut h = Host::new();
        h.place_fmt("%x");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.stdin.extend_from_slice(b"DEAD ");
        scanf(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.mem.read_u32(0x0060_0000).unwrap(), 0xDEAD);
    }
}
