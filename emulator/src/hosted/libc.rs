//! Small libc functions CPSC 355 programs call directly. All of
//! them receive their arguments in the AAPCS64 GP registers (`x0..x7`)
//! and write their return value into `x0` (or `d0` for `atof`).
//!
//! Each one is written for the behavior, not for speed.

use crate::errors::EmuError;
use crate::hosted::printf::read_c_string;
use crate::hosted::{HostContext, HostOutcome};

pub fn puts(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let ptr = ctx.regs.read_gpr(0, true);
    let bytes = read_c_string(ctx.mem, ptr, "puts")?;
    ctx.stdout.extend_from_slice(&bytes);
    ctx.stdout.push(b'\n');
    ctx.regs.write_gpr(0, true, (bytes.len() + 1) as u64);
    Ok(HostOutcome::Continue)
}

pub fn putchar(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let byte = (ctx.regs.read_gpr(0, true) & 0xFF) as u8;
    ctx.stdout.push(byte);
    ctx.regs.write_gpr(0, true, byte as u64);
    Ok(HostOutcome::Continue)
}

pub fn getchar(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    if ctx.stdin.is_empty() {
        // Closed stdin means EOF, which ends a read-until-EOF loop: the int
        // -1 in w0, with x0's upper half clear, as glibc returns it.
        if ctx.stdin_closed {
            ctx.regs.write_gpr(0, false, (-1i64) as u64);
            return Ok(HostOutcome::Continue);
        }
        return Ok(HostOutcome::NeedInput);
    }
    let byte = ctx.stdin.remove(0);
    ctx.regs.write_gpr(0, true, byte as u64);
    Ok(HostOutcome::Continue)
}

pub fn strlen(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let ptr = ctx.regs.read_gpr(0, true);
    let bytes = read_c_string(ctx.mem, ptr, "strlen")?;
    ctx.regs.write_gpr(0, true, bytes.len() as u64);
    Ok(HostOutcome::Continue)
}

pub fn strcmp(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let a_ptr = ctx.regs.read_gpr(0, true);
    let b_ptr = ctx.regs.read_gpr(1, true);
    let a = read_c_string(ctx.mem, a_ptr, "strcmp")?;
    let b = read_c_string(ctx.mem, b_ptr, "strcmp")?;
    let result = match a.cmp(&b) {
        std::cmp::Ordering::Less => -1i64,
        std::cmp::Ordering::Equal => 0,
        std::cmp::Ordering::Greater => 1,
    };
    ctx.regs.write_gpr(0, true, result as u64);
    Ok(HostOutcome::Continue)
}

pub fn strcpy(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let dst = ctx.regs.read_gpr(0, true);
    let src = ctx.regs.read_gpr(1, true);
    let bytes = read_c_string(ctx.mem, src, "strcpy")?;
    for (i, b) in bytes.iter().enumerate() {
        ctx.mem.write_u8(dst.wrapping_add(i as u64), *b)?;
    }
    ctx.mem.write_u8(dst.wrapping_add(bytes.len() as u64), 0)?;
    ctx.regs.write_gpr(0, true, dst);
    Ok(HostOutcome::Continue)
}

pub fn memset(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let dst = ctx.regs.read_gpr(0, true);
    let value = ctx.regs.read_gpr(1, true) as u8;
    let n = ctx.regs.read_gpr(2, true);
    // The guest picks both the pointer and the length, so the walk wraps
    // instead of overflowing: a pointer near the top of the address space
    // must fault calmly, not panic the instance.
    for i in 0..n {
        ctx.mem.write_u8(dst.wrapping_add(i), value)?;
    }
    ctx.regs.write_gpr(0, true, dst);
    Ok(HostOutcome::Continue)
}

pub fn memcpy(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let dst = ctx.regs.read_gpr(0, true);
    let src = ctx.regs.read_gpr(1, true);
    let n = ctx.regs.read_gpr(2, true);
    // Copy byte-by-byte; the corpus never passes overlapping ranges to memcpy.
    for i in 0..n {
        let b = ctx.mem.read_u8(src.wrapping_add(i))?;
        ctx.mem.write_u8(dst.wrapping_add(i), b)?;
    }
    ctx.regs.write_gpr(0, true, dst);
    Ok(HostOutcome::Continue)
}

/// memmove(dst, src, n) -> dst. The overlap-safe copy: when the
/// destination starts above the source the walk runs backwards, so the
/// bytes still to be read are never overwritten first. (memcpy beside it
/// stays a plain forward walk, which is what glibc's memcpy is too.)
pub fn memmove(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let dst = ctx.regs.read_gpr(0, true);
    let src = ctx.regs.read_gpr(1, true);
    let n = ctx.regs.read_gpr(2, true);
    if dst < src {
        for i in 0..n {
            let b = ctx.mem.read_u8(src.wrapping_add(i))?;
            ctx.mem.write_u8(dst.wrapping_add(i), b)?;
        }
    } else {
        for i in (0..n).rev() {
            let b = ctx.mem.read_u8(src.wrapping_add(i))?;
            ctx.mem.write_u8(dst.wrapping_add(i), b)?;
        }
    }
    ctx.regs.write_gpr(0, true, dst);
    Ok(HostOutcome::Continue)
}

/// memcmp(a, b, n) -> the difference of the first bytes that differ,
/// read as unsigned chars, or 0 when the ranges match.
pub fn memcmp(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let a_ptr = ctx.regs.read_gpr(0, true);
    let b_ptr = ctx.regs.read_gpr(1, true);
    let n = ctx.regs.read_gpr(2, true);
    let mut result = 0i32;
    let mut compared = 0u64;
    for i in 0..n {
        let a = ctx.mem.read_u8(a_ptr.wrapping_add(i))?;
        let b = ctx.mem.read_u8(b_ptr.wrapping_add(i))?;
        compared = i + 1;
        if a != b {
            result = a as i32 - b as i32;
            break;
        }
    }
    // The walk is priced like a write of the same size: `n` is
    // guest-chosen and the whole mapped space is reachable.
    ctx.mem.note_bulk_read(compared * 2);
    write_int(ctx, result);
    Ok(HostOutcome::Continue)
}

/// strncmp(a, b, n) -> the difference of the first bytes that differ, or
/// 0 when the first `n` bytes (or both strings) match.
///
/// glibc hands back that DIFFERENCE, not a normalized -1/0/1: `strncmp`
/// on "a" and "z" answers -25 on the servers. The strcmp stub above
/// normalizes instead. C promises only the sign, so both are correct;
/// this one also matches the number a student prints.
pub fn strncmp(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let a_ptr = ctx.regs.read_gpr(0, true);
    let b_ptr = ctx.regs.read_gpr(1, true);
    let n = ctx.regs.read_gpr(2, true);
    let mut result = 0i32;
    let mut compared = 0u64;
    for i in 0..n {
        let a = ctx.mem.read_u8(a_ptr.wrapping_add(i))?;
        let b = ctx.mem.read_u8(b_ptr.wrapping_add(i))?;
        compared = i + 1;
        if a != b {
            result = a as i32 - b as i32;
            break;
        }
        // Equal terminators end the comparison early: neither string
        // has anything left for byte n-1 to disagree about.
        if a == 0 {
            break;
        }
    }
    // Priced like memcmp: the length is guest-chosen.
    ctx.mem.note_bulk_read(compared * 2);
    write_int(ctx, result);
    Ok(HostOutcome::Continue)
}

/// strncpy(dst, src, n) -> dst, with glibc's two sharp edges intact: a
/// source shorter than `n` leaves the rest of the destination filled
/// with NULs (not just one terminator), and a source at least `n` long
/// leaves the destination with NO terminator at all.
pub fn strncpy(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let dst = ctx.regs.read_gpr(0, true);
    let src = ctx.regs.read_gpr(1, true);
    let n = ctx.regs.read_gpr(2, true);
    let mut past_end = false;
    for i in 0..n {
        // Past the source's terminator nothing more is read: the source
        // may legitimately end one byte before an unmapped page.
        let b = if past_end {
            0
        } else {
            ctx.mem.read_u8(src.wrapping_add(i))?
        };
        if b == 0 {
            past_end = true;
        }
        ctx.mem.write_u8(dst.wrapping_add(i), b)?;
    }
    ctx.regs.write_gpr(0, true, dst);
    Ok(HostOutcome::Continue)
}

/// strcat(dst, src) -> dst. Appends at the destination's terminator and
/// re-terminates; the caller owns the space, exactly as in C.
pub fn strcat(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let dst = ctx.regs.read_gpr(0, true);
    let src = ctx.regs.read_gpr(1, true);
    let existing = read_c_string(ctx.mem, dst, "strcat's destination")?;
    let bytes = read_c_string(ctx.mem, src, "strcat's source")?;
    let end = dst.wrapping_add(existing.len() as u64);
    for (i, b) in bytes.iter().enumerate() {
        ctx.mem.write_u8(end.wrapping_add(i as u64), *b)?;
    }
    ctx.mem.write_u8(end.wrapping_add(bytes.len() as u64), 0)?;
    ctx.regs.write_gpr(0, true, dst);
    Ok(HostOutcome::Continue)
}

/// strchr(s, c) -> a pointer to the first `c`, or NULL. The int is cut
/// down to a char first, and the terminator counts as part of the
/// string: `strchr(s, 0)` answers the address of the NUL, which is how
/// C finds the end of a string in one call.
pub fn strchr(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let s = ctx.regs.read_gpr(0, true);
    let needle = (ctx.regs.read_gpr(1, false) & 0xFF) as u8;
    let bytes = read_c_string(ctx.mem, s, "strchr")?;
    let found = match bytes.iter().position(|b| *b == needle) {
        Some(i) => s.wrapping_add(i as u64),
        None if needle == 0 => s.wrapping_add(bytes.len() as u64),
        None => 0,
    };
    ctx.regs.write_gpr(0, true, found);
    Ok(HostOutcome::Continue)
}

/// strstr(haystack, needle) -> a pointer to the first occurrence, or
/// NULL. An empty needle matches immediately and answers the haystack
/// itself, which is what C specifies and what glibc does.
pub fn strstr(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let hay_ptr = ctx.regs.read_gpr(0, true);
    let needle_ptr = ctx.regs.read_gpr(1, true);
    let hay = read_c_string(ctx.mem, hay_ptr, "strstr's haystack")?;
    let needle = read_c_string(ctx.mem, needle_ptr, "strstr's needle")?;
    let at = if needle.is_empty() {
        Some(0)
    } else {
        first_match(&hay, &needle)
    };
    let found = match at {
        Some(i) => hay_ptr.wrapping_add(i as u64),
        None => 0,
    };
    ctx.regs.write_gpr(0, true, found);
    Ok(HostOutcome::Continue)
}

/// Where a non-empty `needle` first occurs in `hay`, in time linear in
/// both (Knuth-Morris-Pratt): comparing every window costs up to the
/// product of the lengths, all inside one step.
fn first_match(hay: &[u8], needle: &[u8]) -> Option<usize> {
    // border[i]: the longest proper prefix of needle[..=i] that ends it too.
    let mut border = vec![0; needle.len()];
    let mut k = 0;
    for (i, &c) in needle.iter().enumerate().skip(1) {
        while k > 0 && c != needle[k] {
            k = border[k - 1];
        }
        if c == needle[k] {
            k += 1;
        }
        border[i] = k;
    }
    k = 0;
    for (i, &c) in hay.iter().enumerate() {
        while k > 0 && c != needle[k] {
            k = border[k - 1];
        }
        if c == needle[k] {
            k += 1;
        }
        if k == needle.len() {
            return Some(i + 1 - k);
        }
    }
    None
}

/// Return an `int` the way the ABI does: sign-extended through x0, so a
/// `%d` print and a `cmp w0` read the same value.
fn write_int(ctx: &mut HostContext<'_>, value: i32) {
    ctx.regs.write_gpr(0, true, value as i64 as u64);
}

pub fn exit(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let code = crate::hosted::exit_status(ctx.regs);
    Ok(HostOutcome::Exited(code))
}

/// usleep(w0 = microseconds) -> 0. Same pacing contract as the
/// nanosleep syscall: the CPU advances the virtual clock and credits
/// the sleep refunds, and a real-time runner waits it out.
pub fn usleep(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    // useconds_t is 32-bit.
    let us = ctx.regs.read_gpr(0, false);
    ctx.regs.write_gpr(0, true, 0);
    if us == 0 {
        return Ok(HostOutcome::Continue);
    }
    Ok(HostOutcome::Sleep(us * 1_000))
}

/// fflush(stream) -> 0. Emulator output is unbuffered, so there is
/// nothing to flush; the stub exists so the idiomatic fflush(0) before
/// a delay works instead of halting on an unknown call.
pub fn fflush(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    ctx.regs.write_gpr(0, true, 0);
    Ok(HostOutcome::Continue)
}

/// C `RAND_MAX` as glibc defines it: rand() draws land in
/// `0..=2147483647`, exactly the range course programs see on the
/// servers.
pub const RAND_MAX: i64 = 2_147_483_647;

/// glibc's TYPE_3 rand(), reproduced exactly so an unseeded course program
/// prints the same numbers here as on the servers and students can diff
/// against sample runs. State is 31 words with
/// `r[i] = r[i-31] + r[i-3] (mod 2^32)` and output `r[i] >> 1`; seeding
/// fills it with a Park-Miller generator (multiplier 16807) and then
/// discards 310 outputs.
///
/// `entropy` is the separate word the getrandom syscall draws from, so
/// reseeding rand never shifts a raw-mode game's food placement, and vice
/// versa. The struct rides in every snapshot, so step-back replays draws.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RandState {
    r: [u32; 31],
    f: usize,
    rp: usize,
    pub entropy: u64,
}

impl RandState {
    /// glibc srand: a zero seed behaves as srand(1).
    pub fn seed(seed: u32) -> Self {
        let seed = if seed == 0 { 1 } else { seed };
        let mut r = [0u32; 31];
        r[0] = seed;
        let mut word = seed as i32;
        for slot in r.iter_mut().skip(1) {
            // Schrage's method for 16807 * word mod 2^31-1 without
            // overflowing i32; Rust's / and % truncate toward zero like
            // C, so a seed at or above 2^31 follows glibc bit for bit.
            let hi = (word as i64) / 127_773;
            let lo = (word as i64) % 127_773;
            let mut x = 16_807 * lo - 2_836 * hi;
            if x < 0 {
                x += 2_147_483_647;
            }
            word = x as i32;
            *slot = word as u32;
        }
        let mut state = RandState { r, f: 3, rp: 0, entropy: 1 };
        for _ in 0..310 {
            state.next_u32();
        }
        state
    }

    /// One draw: the additive recurrence, output shifted down a bit so
    /// the low bit's short cycle never reaches the caller.
    pub fn next_u32(&mut self) -> u32 {
        let v = self.r[self.f].wrapping_add(self.r[self.rp]);
        self.r[self.f] = v;
        self.f = (self.f + 1) % 31;
        self.rp = (self.rp + 1) % 31;
        v >> 1
    }
}

impl Default for RandState {
    /// C's unseeded rand behaves as srand(1).
    fn default() -> Self {
        Self::seed(1)
    }
}

/// The timestamp `time` reports. A browser emulator has no reason to
/// leak wall-clock time, and a fixed value makes the classic
/// `srand(time(0))` seeding produce the same run every time, which is
/// what a student stepping backward and forward through a program needs.
/// Only stability matters, not the date it decodes to.
pub const FIXED_TIME: u64 = 355_000_000;

pub fn rand(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let value = ctx.rand_state.next_u32() as u64;
    ctx.regs.write_gpr(0, true, value);
    Ok(HostOutcome::Continue)
}

pub fn srand(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    // C takes an unsigned int seed in w0. The getrandom entropy word
    // survives the reseed on purpose: the two streams are unrelated.
    let entropy = ctx.rand_state.entropy;
    *ctx.rand_state = RandState::seed(ctx.regs.read_gpr(0, false) as u32);
    ctx.rand_state.entropy = entropy;
    Ok(HostOutcome::Continue)
}

pub fn time(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    // time(time_t *tloc): returns the timestamp, and stores it through
    // the pointer too when one is given.
    let tloc = ctx.regs.read_gpr(0, true);
    if tloc != 0 {
        ctx.mem.write_u64(tloc, FIXED_TIME)?;
    }
    ctx.regs.write_gpr(0, true, FIXED_TIME);
    Ok(HostOutcome::Continue)
}

/// The return address the loader puts in `LR` before calling `main`. A
/// program that returns from `main` lands here and halts with main's
/// return value, which is in `w0`.
pub fn main_return(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    // Only the low 32 bits of x0 are meaningful as an exit code when
    // `int main()` returns.
    let code = crate::hosted::exit_status(ctx.regs);
    Ok(HostOutcome::Exited(code))
}

/// atoi(nptr) -> (int) strtol(nptr, NULL, 10), which is how glibc defines it.
pub fn atoi(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let bytes = read_c_string(ctx.mem, ctx.regs.read_gpr(0, true), "atoi")?;
    // int return: keep w0 and x0 reads consistent by sign-extending.
    ctx.regs.write_gpr(0, true, parse_strtol(&bytes, 10, true).0 as i32 as i64 as u64);
    Ok(HostOutcome::Continue)
}

/// atof(nptr) -> strtod(nptr, NULL): the longest number the text starts
/// with, or 0.0 when it starts with none.
pub fn atof(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let bytes = read_c_string(ctx.mem, ctx.regs.read_gpr(0, true), "atof")?;
    let text = &bytes[skip_space(&bytes, 0)..];
    ctx.regs.write_fpr_bits(0, float_bits(&text[..scan_float(text).number], false));
    Ok(HostOutcome::Continue)
}

/// abs(w0) -> |w0| as an int. INT_MIN has no positive counterpart, so it
/// comes back as itself, the wrap glibc and the hardware both produce.
pub fn abs(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let value = ctx.regs.read_gpr(0, false) as u32 as i32;
    ctx.regs.write_gpr(0, true, value.wrapping_abs() as i64 as u64);
    Ok(HostOutcome::Continue)
}

/// labs(x0) -> |x0| as a long, LONG_MIN wrapping to itself like abs.
pub fn labs(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let value = ctx.regs.read_gpr(0, true) as i64;
    ctx.regs.write_gpr(0, true, value.wrapping_abs() as u64);
    Ok(HostOutcome::Continue)
}

/// C's isspace in the default locale: space, \t, \n, \v, \f, \r. Byte-level
/// on purpose: Rust's Unicode whitespace treats 0xA0, the tail of a UTF-8
/// NBSP, as a separator and splits a token mid-character; glibc never does.
pub(super) fn is_c_space(b: u8) -> bool {
    b.is_ascii_whitespace() || b == 0x0B
}

/// The first byte at or after `from` that is not C whitespace.
pub(super) fn skip_space(text: &[u8], from: usize) -> usize {
    (from..text.len()).find(|&i| !is_c_space(text[i])).unwrap_or(text.len().max(from))
}

/// strtol(nptr, endptr, base) -> the converted long.
/// Leading whitespace and an optional sign are skipped, base 0 infers
/// the base from the prefix, and `endptr` (when it is not NULL) is left
/// pointing at the first character the conversion did not use, back at
/// `nptr` itself when nothing converted, which is how C code detects
/// "that was not a number".
pub fn strtol(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let nptr = ctx.regs.read_gpr(0, true);
    let endptr = ctx.regs.read_gpr(1, true);
    let base = ctx.regs.read_gpr(2, false) as u32 as i32;
    let bytes = read_c_string(ctx.mem, nptr, "strtol's string")?;
    let (value, consumed) = parse_strtol(&bytes, base, true);
    if endptr != 0 {
        ctx.mem.write_u64(endptr, nptr.wrapping_add(consumed as u64))?;
    }
    ctx.regs.write_gpr(0, true, value);
    Ok(HostOutcome::Continue)
}

/// atol(nptr) -> strtol(nptr, NULL, 10), which is how glibc defines it.
pub fn atol(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let bytes = read_c_string(ctx.mem, ctx.regs.read_gpr(0, true), "atol")?;
    ctx.regs.write_gpr(0, true, parse_strtol(&bytes, 10, true).0);
    Ok(HostOutcome::Continue)
}

/// The strtol grammar (strtoul's when not `signed`): the value's bits and
/// how many bytes it used. A value out of range clamps to LONG_MAX, LONG_MIN
/// or ULONG_MAX, which is what glibc returns alongside ERANGE (nothing here
/// models errno, and the clamped value is the part course code reads).
pub(super) fn parse_strtol(bytes: &[u8], base: i32, signed: bool) -> (u64, usize) {
    // An impossible base converts nothing at all, EINVAL in glibc.
    if base != 0 && !(2..=36).contains(&base) {
        return (0, 0);
    }
    let mut i = skip_space(bytes, 0);
    let negative = bytes.get(i) == Some(&b'-');
    if negative || bytes.get(i) == Some(&b'+') {
        i += 1;
    }
    // The 0x prefix counts only when a hex digit actually follows it:
    // "0x" alone converts the bare zero and leaves endptr on the 'x',
    // exactly as glibc does.
    let hex_prefix = bytes.get(i) == Some(&b'0')
        && matches!(bytes.get(i + 1), Some(b'x') | Some(b'X'))
        && bytes.get(i + 2).is_some_and(u8::is_ascii_hexdigit);
    let base = match base {
        0 if hex_prefix => {
            i += 2;
            16
        }
        // A leading zero with no 'x' is octal, and that zero is itself
        // the first octal digit.
        0 if bytes.get(i) == Some(&b'0') => 8,
        0 => 10,
        16 if hex_prefix => {
            i += 2;
            16
        }
        other => other as u32,
    };
    let limit = match (signed, negative) {
        (true, true) => 1 << 63,
        (true, false) => i64::MAX as u64,
        (false, _) => u64::MAX,
    };
    let mut magnitude = 0u64;
    let mut overflowed = false;
    let first_digit = i;
    while let Some(d) = bytes.get(i).and_then(|b| digit_value(*b, base)) {
        let next = magnitude.checked_mul(base.into()).and_then(|m| m.checked_add(d.into()));
        match next.filter(|&m| m <= limit) {
            Some(m) => magnitude = m,
            None => overflowed = true,
        }
        i += 1;
    }
    if i == first_digit {
        // No conversion: the value is 0 and endptr goes back to the very
        // start, whitespace and sign included.
        return (0, 0);
    }
    let value = if overflowed {
        limit
    } else if negative {
        magnitude.wrapping_neg()
    } else {
        magnitude
    };
    (value, i)
}

/// How far a floating-point number runs in a text that starts with it.
pub(super) struct FloatScan {
    /// The bytes scanf reads before it stops.
    pub read: usize,
    /// The longest number those bytes start with, which strtod converts.
    pub number: usize,
    /// Whether scanf takes what it read. It never backs up, so `1.5e` is no
    /// number to it, while strtod reads 1.5.
    pub taken: bool,
    /// Whether it asked for a byte past the end of the text. The last letter
    /// of `infinity` and the bracket that closes `nan(chars)` end a number
    /// with no look at what follows.
    pub ran_out: bool,
}

/// Read a floating-point number the way glibc's scanf does: a sign, then
/// `inf`, `infinity`, `nan` or `nan(chars)` in any case, or digits with at
/// most one point and an exponent, decimal or, after `0x`, hexadecimal.
pub(super) fn scan_float(text: &[u8]) -> FloatScan {
    let ran_out = std::cell::Cell::new(false);
    // 0 past the end, which no number holds.
    let at = |i: usize| {
        if i >= text.len() {
            ran_out.set(true);
        }
        text.get(i).map_or(0, u8::to_ascii_lowercase)
    };
    let spelled = |from: usize, word: &[u8]| {
        from + word.iter().enumerate().take_while(|&(i, &b)| at(from + i) == b).count()
    };
    let taken = |end| FloatScan { read: end, number: end, taken: true, ran_out: ran_out.get() };
    // The byte that breaks a word is read with it.
    let broken = |end: usize, number| FloatScan {
        read: text.len().min(end + 1),
        number,
        taken: false,
        ran_out: ran_out.get(),
    };
    let start = usize::from(matches!(at(0), b'-' | b'+'));
    match at(start) {
        b'i' => {
            let end = spelled(start, b"infinity");
            return match end - start {
                3 | 8 => taken(end),
                letters => broken(end, if letters > 3 { start + 3 } else { 0 }),
            };
        }
        b'n' => {
            let end = spelled(start, b"nan(");
            return match end - start {
                3 => taken(end),
                4 => {
                    let mut close = end;
                    while at(close).is_ascii_alphanumeric() || at(close) == b'_' {
                        close += 1;
                    }
                    if at(close) == b')' { taken(close + 1) } else { broken(close, start + 3) }
                }
                _ => broken(end, 0),
            };
        }
        _ => {}
    }
    let hex = at(start) == b'0' && at(start + 1) == b'x';
    let mark = if hex { b'p' } else { b'e' };
    // The 0 of a `0x` with nothing after it is still a number to strtod.
    let (mut end, mut number) = if hex { (start + 2, start + 1) } else { (start, 0) };
    let (mut digits, mut point, mut exponent) = (false, false, false);
    loop {
        match at(end) {
            b if b.is_ascii_digit() || (hex && !exponent && b.is_ascii_hexdigit()) => {
                digits = true;
                number = end + 1;
            }
            b'.' if !point => point = true,
            // An exponent needs digits of its own and takes no point.
            b if b == mark && digits && !exponent => {
                (digits, point, exponent) = (false, true, true);
            }
            b'-' | b'+' if exponent && at(end - 1) == mark => {}
            _ => return FloatScan { read: end, number, taken: digits, ran_out: ran_out.get() },
        }
        end += 1;
    }
}

/// The bits of a number `scan_float` found, as a double or, when `single`,
/// a float rounded once from the text, as strtof does it. No text is 0.
pub(super) fn float_bits(text: &[u8], single: bool) -> u64 {
    let (fraction, bias) = if single { (23, 127) } else { (52, 1023) };
    let infinity = (2 * bias as u64 + 1) << fraction;
    let quiet = 1 << (fraction - 1);
    let (negative, number) = match text {
        [b'-', rest @ ..] => (true, rest),
        [b'+', rest @ ..] => (false, rest),
        _ => (false, text),
    };
    let bits = match number {
        [b'i' | b'I', ..] => infinity,
        // A payload counts when all of it is a whole number in C's bases.
        [b'n' | b'N', _, _, b'(', chars @ .., b')'] => {
            let (payload, used) = parse_strtol(chars, 0, false);
            infinity | quiet | if used == chars.len() { payload & (quiet - 1) } else { 0 }
        }
        [b'n' | b'N', ..] => infinity | quiet,
        [b'0', b'x' | b'X', digits @ ..] => hex_float_bits(digits, fraction, bias),
        _ => {
            let text = std::str::from_utf8(number).unwrap_or("");
            if single {
                text.parse::<f32>().unwrap_or(0.0).to_bits().into()
            } else {
                text.parse::<f64>().unwrap_or(0.0).to_bits()
            }
        }
    };
    bits | u64::from(negative) << (if single { 31 } else { 63 })
}

/// The bits of a hexadecimal float, from the text after its `0x`, in a
/// format with `fraction` stored bits: to nearest, ties to even.
fn hex_float_bits(text: &[u8], fraction: u32, bias: i64) -> u64 {
    // The number is mantissa * 2^exponent.
    let (mut mantissa, mut exponent, mut point) = (0u64, 0i64, false);
    for (i, &b) in text.iter().enumerate() {
        match digit_value(b, 16) {
            // Past 60 bits a digit can only break a tie, so it leaves a mark.
            Some(digit) if mantissa >> 60 != 0 => {
                mantissa |= u64::from(digit != 0);
                exponent += if point { 0 } else { 4 };
            }
            Some(digit) => {
                mantissa = mantissa << 4 | u64::from(digit);
                exponent -= if point { 4 } else { 0 };
            }
            None if b == b'.' => point = true,
            None => {
                let power = parse_strtol(&text[i + 1..], 10, true).0 as i64;
                exponent = exponent.saturating_add(power);
                break;
            }
        }
    }
    if mantissa == 0 {
        return 0;
    }
    let shift = mantissa.leading_zeros();
    mantissa <<= shift;
    let biased = exponent.saturating_add(63 + bias - i64::from(shift));
    if biased > 2 * bias {
        return (2 * bias as u64 + 1) << fraction;
    }
    // Below the smallest normal number the fraction gives up bits instead.
    let dropped = 63 - i64::from(fraction) + (1 - biased.clamp(-64, 1));
    if dropped > 64 {
        return 0;
    }
    let kept = mantissa.checked_shr(dropped as u32).unwrap_or(0);
    let rest = mantissa << (64 - dropped);
    let half = 1 << 63;
    let up = rest > half || (rest == half && kept & 1 == 1);
    // The leading 1 adds one to the exponent field, and so does a carry.
    ((biased.max(1) as u64 - 1) << fraction) + kept + u64::from(up)
}

/// The value of one digit in `base`, or None when the byte is not one.
fn digit_value(b: u8, base: u32) -> Option<u32> {
    let value = match b {
        b'0'..=b'9' => (b - b'0') as u32,
        b'a'..=b'z' => (b - b'a') as u32 + 10,
        b'A'..=b'Z' => (b - b'A') as u32 + 10,
        _ => return None,
    };
    (value < base).then_some(value)
}

/// strtok(s, delim) -> the next token, or NULL when the string is spent.
/// glibc's exact walk: leading delimiters are skipped, the delimiter
/// that ends the token is overwritten with a NUL, and the cursor for the
/// next `strtok(NULL, ...)` is parked just past it. Once the string runs
/// out the cursor sits on the terminator, so every further call keeps
/// answering NULL.
pub fn strtok(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let arg = ctx.regs.read_gpr(0, true);
    let delim_ptr = ctx.regs.read_gpr(1, true);
    let delims = read_c_string(ctx.mem, delim_ptr, "strtok's delimiters")?;
    // A table, so a byte walked costs one lookup however long `delims` is.
    let mut is_delim = [false; 256];
    for &d in &delims {
        is_delim[usize::from(d)] = true;
    }
    // A NULL first argument means "continue"; glibc reads its static
    // cursor, and a program that continues before it ever started reads
    // through NULL and dies. Reading address 0 faults here the same way.
    let mut cursor = if arg != 0 { arg } else { *ctx.strtok_save };
    loop {
        let b = ctx.mem.read_u8(cursor)?;
        ctx.mem.note_host_work(1);
        if b == 0 {
            *ctx.strtok_save = cursor;
            ctx.regs.write_gpr(0, true, 0);
            return Ok(HostOutcome::Continue);
        }
        if !is_delim[usize::from(b)] {
            break;
        }
        cursor = cursor.wrapping_add(1);
    }
    let start = cursor;
    loop {
        let b = ctx.mem.read_u8(cursor)?;
        ctx.mem.note_host_work(1);
        if b == 0 {
            // The last token ends at the string's own terminator; the
            // cursor stays on it so the next call reports exhaustion.
            *ctx.strtok_save = cursor;
            break;
        }
        if is_delim[usize::from(b)] {
            ctx.mem.write_u8(cursor, 0)?;
            *ctx.strtok_save = cursor.wrapping_add(1);
            break;
        }
        cursor = cursor.wrapping_add(1);
    }
    ctx.regs.write_gpr(0, true, start);
    Ok(HostOutcome::Continue)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::Host;

    #[test]
    fn exit_reads_a_signed_int_like_main_return() {
        // mov w0, #-1 leaves x0 = 0x00000000FFFFFFFF; exit(int) must see
        // -1, the same value `return -1` from main reports.
        let mut h = Host::new();
        h.regs.write_gpr(0, false, 0xFFFF_FFFF);
        let out = exit(&mut h.ctx()).unwrap();
        assert_eq!(out, HostOutcome::Exited(-1));
        let out = main_return(&mut h.ctx()).unwrap();
        assert_eq!(out, HostOutcome::Exited(-1));
    }

    #[test]
    fn puts_appends_newline_and_returns_length() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"hello");
        h.regs.write_gpr(0, true, 0x0050_0000);
        puts(&mut h.ctx()).unwrap();
        assert_eq!(h.stdout, b"hello\n");
        assert_eq!(h.regs.read_gpr(0, true), 6);
    }

    #[test]
    fn putchar_emits_low_byte() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, b'X' as u64);
        putchar(&mut h.ctx()).unwrap();
        assert_eq!(h.stdout, b"X");
    }

    #[test]
    fn getchar_returns_need_input_on_empty_stdin() {
        let mut h = Host::new();
        let outcome = getchar(&mut h.ctx()).unwrap();
        assert_eq!(outcome, HostOutcome::NeedInput);
    }

    #[test]
    fn getchar_consumes_one_byte() {
        let mut h = Host::new();
        h.stdin.extend_from_slice(b"AB");
        getchar(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), b'A' as u64);
        assert_eq!(h.stdin, b"B");
    }

    #[test]
    fn strlen_counts_bytes_until_null() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"aarch64");
        h.regs.write_gpr(0, true, 0x0050_0000);
        strlen(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 7);
    }

    #[test]
    fn strcmp_equal_zero_less_negative_greater_positive() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"abc");
        h.place_string(0x0050_0010, b"abc");
        h.place_string(0x0050_0020, b"abd");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0010);
        strcmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 0);
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0020);
        strcmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, -1);
        h.regs.write_gpr(0, true, 0x0050_0020);
        h.regs.write_gpr(1, true, 0x0050_0000);
        strcmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 1);
    }

    #[test]
    fn strcpy_copies_including_null_terminator() {
        let mut h = Host::new();
        h.place_string(0x0050_0010, b"source");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0010);
        strcpy(&mut h.ctx()).unwrap();
        let copied = read_c_string(&h.mem, 0x0050_0000, "test").unwrap();
        assert_eq!(copied, b"source");
    }

    #[test]
    fn memset_fills_n_bytes() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0xAB);
        h.regs.write_gpr(2, true, 4);
        memset(&mut h.ctx()).unwrap();
        for i in 0..4 {
            assert_eq!(h.mem.read_u8(0x0060_0000 + i).unwrap(), 0xAB);
        }
    }

    #[test]
    fn memcpy_duplicates_range() {
        let mut h = Host::new();
        for i in 0..8 {
            h.mem.write_u8(0x0060_0000 + i, (i + 1) as u8).unwrap();
        }
        h.regs.write_gpr(0, true, 0x0060_0100);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 8);
        memcpy(&mut h.ctx()).unwrap();
        for i in 0..8 {
            assert_eq!(h.mem.read_u8(0x0060_0100 + i).unwrap(), (i + 1) as u8);
        }
    }

    #[test]
    fn a_buffer_walk_off_the_top_of_memory_stays_defined() {
        // The guest picks the pointer AND the length, so a buffer that
        // runs off the end of the address space is reachable from ordinary
        // source. `dst + i` panics in a debug build and wraps silently in
        // release; the walk wraps by contract, and the memory layer treats
        // the wrapped address like any other.
        let mut h = Host::new();
        let top = u64::MAX - 3;
        h.regs.write_gpr(0, true, top);
        h.regs.write_gpr(1, true, 0xAB);
        h.regs.write_gpr(2, true, 8);
        memset(&mut h.ctx()).unwrap();
        assert_eq!(h.mem.read_u8(u64::MAX).unwrap(), 0xAB);
        assert_eq!(h.mem.read_u8(0).unwrap(), 0xAB);

        // memcpy walks two guest pointers; strcpy walks one plus a length
        // the string itself decides.
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, top);
        h.regs.write_gpr(2, true, 8);
        memcpy(&mut h.ctx()).unwrap();
        assert_eq!(h.mem.read_u8(0x0060_0003).unwrap(), 0xAB);

        h.place_string(0x0050_0000, b"abc");
        h.regs.write_gpr(0, true, u64::MAX - 1);
        h.regs.write_gpr(1, true, 0x0050_0000);
        strcpy(&mut h.ctx()).unwrap();
        assert_eq!(h.mem.read_u8(u64::MAX).unwrap(), b'b');
        assert_eq!(h.mem.read_u8(1).unwrap(), 0);
    }

    #[test]
    fn strncmp_stops_at_n_and_reports_the_byte_difference() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"apple");
        h.place_string(0x0050_0010, b"apricot");
        // "ap" is common to both, so a compare bounded there says equal.
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0010);
        h.regs.write_gpr(2, true, 2);
        strncmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 0);
        // One byte further, 'p' - 'r' is the value glibc hands back, not -1.
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0010);
        h.regs.write_gpr(2, true, 5);
        strncmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, b'p' as i64 - b'r' as i64);
        // A shorter string loses to its own terminator.
        h.place_string(0x0050_0020, b"app");
        h.regs.write_gpr(0, true, 0x0050_0020);
        h.regs.write_gpr(1, true, 0x0050_0000);
        h.regs.write_gpr(2, true, 10);
        strncmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 0 - b'l' as i64);
    }

    #[test]
    fn strncmp_never_reads_past_the_limit() {
        // Two buffers that fill their page to the last byte with no
        // terminator: a compare bounded at n must not walk into the
        // unmapped page after them.
        let mut h = Host::new();
        for i in 0..4u64 {
            h.mem.write_u8(0x0060_0FFC + i, b'z').unwrap();
            h.mem.write_u8(0x0050_0FFC + i, b'z').unwrap();
        }
        h.regs.write_gpr(0, true, 0x0060_0FFC);
        h.regs.write_gpr(1, true, 0x0050_0FFC);
        h.regs.write_gpr(2, true, 4);
        strncmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 0);
    }

    #[test]
    fn strncpy_pads_with_nuls_and_omits_the_terminator_when_full() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"hi");
        // Short source: the rest of the field is zero-filled, not left
        // as it was.
        for i in 0..6 {
            h.mem.write_u8(0x0060_0000 + i, b'X').unwrap();
        }
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0x0050_0000);
        h.regs.write_gpr(2, true, 6);
        strncpy(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0x0060_0000);
        let field: Vec<u8> = (0..6).map(|i| h.mem.read_u8(0x0060_0000 + i).unwrap()).collect();
        assert_eq!(field, b"hi\0\0\0\0");

        // Source at least n long: exactly n bytes and NO terminator.
        h.place_string(0x0050_0010, b"abcdef");
        h.mem.write_u8(0x0060_0100 + 3, b'!').unwrap();
        h.regs.write_gpr(0, true, 0x0060_0100);
        h.regs.write_gpr(1, true, 0x0050_0010);
        h.regs.write_gpr(2, true, 3);
        strncpy(&mut h.ctx()).unwrap();
        let field: Vec<u8> = (0..4).map(|i| h.mem.read_u8(0x0060_0100 + i).unwrap()).collect();
        assert_eq!(field, b"abc!");
    }

    #[test]
    fn strcat_appends_at_the_terminator() {
        let mut h = Host::new();
        h.place_string(0x0060_0000, b"log: ");
        h.place_string(0x0050_0000, b"done");
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0x0050_0000);
        strcat(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0x0060_0000);
        assert_eq!(read_c_string(&h.mem, 0x0060_0000, "test").unwrap(), b"log: done");
    }

    #[test]
    fn strchr_finds_bytes_the_terminator_included() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"a,b");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, b',' as u64);
        strchr(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0x0050_0001);
        // Absent byte: NULL.
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, b'z' as u64);
        strchr(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0);
        // Searching for 0 answers the terminator's own address.
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0);
        strchr(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0x0050_0003);
    }

    #[test]
    fn strstr_matches_substrings_and_the_empty_needle() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"the answer is 42");
        h.place_string(0x0050_0020, b"answer");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0020);
        strstr(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0x0050_0004);
        // An empty needle matches at once, at the haystack itself.
        h.place_string(0x0050_0030, b"");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0030);
        strstr(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0x0050_0000);
        // A needle longer than the haystack cannot match.
        h.place_string(0x0050_0040, b"the answer is 42 exactly");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0x0050_0040);
        strstr(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0);
    }

    #[test]
    fn first_match_agrees_with_comparing_every_window() {
        // Every string over {a, b} up to 7 bytes against every needle up to
        // 4: overlapping prefixes, matches at either end, needles too long.
        let words = |max: u32| -> Vec<Vec<u8>> {
            (0..=max)
                .flat_map(|len| {
                    (0..1u32 << len).map(move |bits| (0..len).map(|i| b'a' + (bits >> i & 1) as u8).collect())
                })
                .collect()
        };
        for hay in words(7) {
            for needle in words(4).iter().filter(|n| !n.is_empty()) {
                let want = hay.windows(needle.len()).position(|w| w == needle.as_slice());
                assert_eq!(first_match(&hay, needle), want, "{hay:?} {needle:?}");
            }
        }
    }

    #[test]
    fn memcmp_compares_raw_bytes_including_zeros() {
        let mut h = Host::new();
        for i in 0..4u64 {
            h.mem.write_u8(0x0060_0000 + i, 0).unwrap();
            h.mem.write_u8(0x0060_0010 + i, 0).unwrap();
        }
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0x0060_0010);
        h.regs.write_gpr(2, true, 4);
        memcmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 0);
        // A difference after an embedded NUL still counts, which is the
        // whole reason memcmp is not strcmp.
        h.mem.write_u8(0x0060_0013, 9).unwrap();
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0x0060_0010);
        h.regs.write_gpr(2, true, 4);
        memcmp(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, -9);
    }

    #[test]
    fn memmove_survives_overlap_in_both_directions() {
        let mut h = Host::new();
        let load = |h: &mut Host| {
            for i in 0..6u64 {
                h.mem.write_u8(0x0060_0000 + i, (i + 1) as u8).unwrap();
            }
        };
        let field = |h: &Host| -> Vec<u8> {
            (0..8).map(|i| h.mem.read_u8(0x0060_0000 + i).unwrap()).collect()
        };
        // Shift up: a forward copy would smear byte 1 across the range.
        load(&mut h);
        h.regs.write_gpr(0, true, 0x0060_0002);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 6);
        memmove(&mut h.ctx()).unwrap();
        assert_eq!(field(&h), vec![1, 2, 1, 2, 3, 4, 5, 6]);
        // Shift down: the same hazard with the walk reversed.
        load(&mut h);
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0x0060_0002);
        h.regs.write_gpr(2, true, 4);
        memmove(&mut h.ctx()).unwrap();
        assert_eq!(field(&h)[..4], [3, 4, 5, 6]);
        assert_eq!(h.regs.read_gpr(0, true), 0x0060_0000);
    }

    #[test]
    fn abs_and_labs_wrap_at_the_minimum_like_glibc() {
        let mut h = Host::new();
        h.regs.write_gpr(0, false, (-7i32) as u32 as u64);
        abs(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 7);
        h.regs.write_gpr(0, false, i32::MIN as u32 as u64);
        abs(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, i32::MIN as i64);

        h.regs.write_gpr(0, true, (-9_000_000_000i64) as u64);
        labs(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 9_000_000_000);
        h.regs.write_gpr(0, true, i64::MIN as u64);
        labs(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, i64::MIN);
    }

    #[test]
    fn strtol_infers_the_base_and_reports_where_it_stopped() {
        let cases: &[(&[u8], i32, i64, u64)] = &[
            // text, base, value, bytes consumed
            (b"  -0x1f rest", 0, -31, 7),
            (b"0755", 0, 493, 4),
            (b"0", 0, 0, 1),
            (b"+42abc", 0, 42, 3),
            (b"ff", 16, 255, 2),
            (b"0xFF", 16, 255, 4),
            (b"1011", 2, 11, 4),
            (b"zz", 36, 1295, 2),
            // A 0x with no hex digit converts the bare zero and leaves
            // endptr on the x.
            (b"0x", 0, 0, 1),
            (b"0xg", 16, 0, 1),
            // Nothing convertible: endptr goes back to the start.
            (b"   abc", 0, 0, 0),
            (b"", 10, 0, 0),
            // An impossible base converts nothing at all.
            (b"10", 1, 0, 0),
            (b"10", 37, 0, 0),
        ];
        for (text, base, value, consumed) in cases {
            let mut h = Host::new();
            h.place_string(0x0050_0000, text);
            h.regs.write_gpr(0, true, 0x0050_0000);
            h.regs.write_gpr(1, true, 0x0060_0000);
            h.regs.write_gpr(2, false, *base as u32 as u64);
            strtol(&mut h.ctx()).unwrap();
            let text = String::from_utf8_lossy(text).into_owned();
            assert_eq!(h.regs.read_gpr(0, true) as i64, *value, "value of {text:?}");
            assert_eq!(
                h.mem.read_u64(0x0060_0000).unwrap(),
                0x0050_0000 + consumed,
                "endptr for {text:?}"
            );
        }
    }

    #[test]
    fn strtol_clamps_out_of_range_values_and_tolerates_a_null_endptr() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"99999999999999999999");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0);
        h.regs.write_gpr(2, false, 10);
        strtol(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, i64::MAX);

        h.place_string(0x0050_0000, b"-99999999999999999999");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0);
        h.regs.write_gpr(2, false, 10);
        strtol(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, i64::MIN);

        // The exact edges are not overflow.
        h.place_string(0x0050_0000, b"-9223372036854775808");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0);
        h.regs.write_gpr(2, false, 10);
        strtol(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, i64::MIN);
        h.place_string(0x0050_0000, b"9223372036854775807");
        h.regs.write_gpr(0, true, 0x0050_0000);
        h.regs.write_gpr(1, true, 0);
        h.regs.write_gpr(2, false, 10);
        strtol(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, i64::MAX);
    }

    #[test]
    fn strtok_walks_delimiter_runs_and_then_stays_exhausted() {
        let mut h = Host::new();
        h.place_string(0x0060_0000, b" one,,two ; three ");
        h.place_string(0x0050_0000, b" ,;");
        let token = |h: &mut Host, first: bool| -> String {
            h.regs.write_gpr(0, true, if first { 0x0060_0000 } else { 0 });
            h.regs.write_gpr(1, true, 0x0050_0000);
            strtok(&mut h.ctx()).unwrap();
            let at = h.regs.read_gpr(0, true);
            if at == 0 {
                return String::new();
            }
            String::from_utf8_lossy(&read_c_string(&h.mem, at, "test").unwrap()).into_owned()
        };
        assert_eq!(token(&mut h, true), "one");
        assert_eq!(token(&mut h, false), "two");
        assert_eq!(token(&mut h, false), "three");
        // Exhausted, and it stays exhausted however often it is asked.
        assert_eq!(token(&mut h, false), "");
        assert_eq!(token(&mut h, false), "");
        // The cursor is saved on the terminator, glibc's parking spot.
        assert_eq!(h.mem.read_u8(h.strtok_save).unwrap(), 0);
    }

    #[test]
    fn strtok_of_delimiters_only_answers_null_immediately() {
        let mut h = Host::new();
        h.place_string(0x0060_0000, b",,,");
        h.place_string(0x0050_0000, b",");
        h.regs.write_gpr(0, true, 0x0060_0000);
        h.regs.write_gpr(1, true, 0x0050_0000);
        strtok(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0);
        // Nothing was cut: the string is untouched apart from the walk.
        assert_eq!(read_c_string(&h.mem, 0x0060_0000, "test").unwrap(), b",,,");
    }

    #[test]
    fn exit_returns_exited_outcome_with_code() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 7);
        let outcome = exit(&mut h.ctx()).unwrap();
        assert_eq!(outcome, HostOutcome::Exited(7));
    }

    #[test]
    fn rand_is_deterministic_and_in_range() {
        let mut h = Host::new();
        let mut first_run = Vec::new();
        for _ in 0..5 {
            rand(&mut h.ctx()).unwrap();
            let v = h.regs.read_gpr(0, true) as i64;
            assert!((0..=RAND_MAX).contains(&v), "rand out of range: {v}");
            first_run.push(v);
        }
        // Same seed, same sequence.
        let mut h2 = Host::new();
        for expected in &first_run {
            rand(&mut h2.ctx()).unwrap();
            assert_eq!(h2.regs.read_gpr(0, true) as i64, *expected);
        }
        // The draws are not all identical.
        assert!(first_run.windows(2).any(|w| w[0] != w[1]));
    }

    #[test]
    fn srand_reseeds_the_sequence() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 42);
        srand(&mut h.ctx()).unwrap();
        rand(&mut h.ctx()).unwrap();
        let seeded_first = h.regs.read_gpr(0, true);
        // Re-seeding with the same value replays the same draw.
        h.regs.write_gpr(0, true, 42);
        srand(&mut h.ctx()).unwrap();
        rand(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), seeded_first);
        // A different seed diverges.
        h.regs.write_gpr(0, true, 43);
        srand(&mut h.ctx()).unwrap();
        rand(&mut h.ctx()).unwrap();
        assert_ne!(h.regs.read_gpr(0, true), seeded_first);
    }

    #[test]
    fn unseeded_rand_matches_srand_one() {
        // C: rand() before any srand behaves as if srand(1) had run.
        let mut fresh = Host::new();
        rand(&mut fresh.ctx()).unwrap();
        let unseeded = fresh.regs.read_gpr(0, true);
        let mut seeded = Host::new();
        seeded.regs.write_gpr(0, true, 1);
        srand(&mut seeded.ctx()).unwrap();
        rand(&mut seeded.ctx()).unwrap();
        assert_eq!(seeded.regs.read_gpr(0, true), unseeded);
    }

    #[test]
    fn time_returns_fixed_stamp_and_stores_through_pointer() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 0); // time(0)
        time(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), FIXED_TIME);
        // With a pointer, the value also lands in memory.
        h.regs.write_gpr(0, true, 0x0060_0000);
        time(&mut h.ctx()).unwrap();
        assert_eq!(h.mem.read_u64(0x0060_0000).unwrap(), FIXED_TIME);
        assert_eq!(h.regs.read_gpr(0, true), FIXED_TIME);
    }

    #[test]
    fn atoi_parses_argv_style_numbers() {
        // The a5b shape: "./a5b 3 21" hands atoi the strings "3" and "21".
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"21");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atoi(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, 21);
    }

    #[test]
    fn atoi_handles_sign_whitespace_and_trailing_garbage() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"  -42abc");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atoi(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, -42);
        // Sign-extended into x0 so w0 and x0 reads agree.
        assert_eq!(h.regs.read_gpr(0, false) as u32 as i32, -42);
    }

    #[test]
    fn atoi_returns_zero_on_nonsense() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"pyramid");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atoi(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0);
    }

    #[test]
    fn getchar_returns_eof_once_stdin_is_closed() {
        let mut h = Host::new();
        let mut ctx = h.ctx();
        ctx.stdin_closed = true;
        getchar(&mut ctx).unwrap();
        assert_eq!(ctx.regs.read_gpr(0, true), 0xFFFF_FFFF);
    }

    #[test]
    fn getchar_still_blocks_while_stdin_is_open() {
        let mut h = Host::new();
        assert_eq!(getchar(&mut h.ctx()).unwrap(), HostOutcome::NeedInput);
    }

    #[test]
    #[allow(clippy::approx_constant)] // 3.14 is the literal source text, not an approximation of pi
    fn atof_parses_plain_decimal() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"3.14");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atof(&mut h.ctx()).unwrap();
        assert!((h.regs.read_fpr_f64(0) - 3.14).abs() < 1e-12);
    }

    #[test]
    fn atof_ignores_trailing_garbage() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"  -2.5xyz");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atof(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_fpr_f64(0), -2.5);
    }

    #[test]
    fn atof_returns_zero_on_nonsense() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"not a number");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atof(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_fpr_f64(0), 0.0);
    }

    #[test]
    fn atof_survives_non_ascii_bytes() {
        // Slicing inside a multi-byte char panics, and in wasm a panic
        // kills the whole instance. A typed degree sign or a raw 0x80
        // byte must parse the numeric prefix calmly.
        let mut h = Host::new();
        h.place_string(0x0050_0000, "3.5\u{b0}".as_bytes());
        h.regs.write_gpr(0, true, 0x0050_0000);
        atof(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_fpr_f64(0), 3.5);

        let mut h = Host::new();
        h.place_string(0x0050_0000, &[0x80, b'1']);
        h.regs.write_gpr(0, true, 0x0050_0000);
        atof(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_fpr_f64(0), 0.0);
    }

    #[test]
    fn atof_backs_a_dangling_exponent_off_to_the_mantissa() {
        let mut h = Host::new();
        h.place_string(0x0050_0000, b"1.5e");
        h.regs.write_gpr(0, true, 0x0050_0000);
        atof(&mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_fpr_f64(0), 1.5);
    }
}
