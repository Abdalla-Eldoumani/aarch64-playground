//! Linux AArch64 syscall dispatcher for `svc #0`. The handler reads the
//! syscall number from `x8`, the arguments from `x0..x5`, and writes the
//! result back into `x0`.
//!
//! Covers what course programs call: `read`, `write`, `exit`, the
//! VFS-backed file calls (openat, close, lseek), and the terminal set
//! (ioctl, fcntl, nanosleep, clock_gettime, getrandom).

use std::collections::HashMap;

use crate::cpu::OpenFile;
use crate::errors::EmuError;
use crate::hosted::printf::read_c_string;
use crate::hosted::{HostContext, HostOutcome};

pub const SYS_READ: u64 = 63;
pub const SYS_WRITE: u64 = 64;
pub const SYS_EXIT: u64 = 93;
/// glibc's exit() issues exit_group on AArch64 Linux, and most online
/// tutorials teach 94, so both numbers terminate the program.
pub const SYS_EXIT_GROUP: u64 = 94;
pub const SYS_OPENAT: u64 = 56;
pub const SYS_CLOSE: u64 = 57;
pub const SYS_LSEEK: u64 = 62;
/// The interactive set: terminal-mode programs (games, raw-input
/// tools) configure the terminal with ioctl/fcntl, pace themselves
/// with nanosleep, read the clock, and pull entropy.
pub const SYS_IOCTL: u64 = 29;
pub const SYS_FCNTL: u64 = 25;
pub const SYS_NANOSLEEP: u64 = 101;
pub const SYS_CLOCK_GETTIME: u64 = 113;
pub const SYS_GETRANDOM: u64 = 278;

/// Linux error numbers, negated: a raw syscall that fails returns one of
/// these in x0 (only the libc wrappers turn it into -1 and errno).
const ENOENT: i64 = -2;
const EBADF: i64 = -9;
/// Returned by a non-blocking read on empty stdin.
const EAGAIN: i64 = -11;
const EACCES: i64 = -13;
const EFAULT: i64 = -14;
const EEXIST: i64 = -17;
const ENOTDIR: i64 = -20;
const EISDIR: i64 = -21;
const EINVAL: i64 = -22;
const EMFILE: i64 = -24;
const ENOTTY: i64 = -25;
const EFBIG: i64 = -27;
const ENOSPC: i64 = -28;
const ENAMETOOLONG: i64 = -36;

/// termios request numbers (AArch64 Linux ABI). TCSETSW/TCSETSF drain
/// or flush first on real hardware; here all three just apply.
const TCGETS: u64 = 0x5401;
const TCSETS: u64 = 0x5402;
const TCSETSW: u64 = 0x5403;
const TCSETSF: u64 = 0x5404;
/// Asks for the terminal's size as a struct winsize: ws_row, ws_col, then
/// two pixel counts, four u16s.
const TIOCGWINSZ: u64 = 0x5413;

/// termios c_lflag bits the raw-mode handshake cares about.
const ICANON: u32 = 0o0002;
const ECHO: u32 = 0o0010;
/// A cooked terminal's typical c_lflag (ISIG|ICANON|ECHO|ECHOE|ECHOK|
/// IEXTEN), which TCGETS reports until a program switches to raw mode.
const COOKED_LFLAG: u32 = 0o105073;

/// fcntl commands and the flag bit the games use.
const F_GETFL: u64 = 3;
const F_SETFL: u64 = 4;
const O_NONBLOCK: u64 = 0o4000;

/// Byte size of the struct termios the kernel copies for TCGETS /
/// TCSETS (4 u32 flag words, c_line, then c_cc). Programs typically
/// reserve 60 bytes; only the four flag words matter here.
const TERMIOS_BYTES: u64 = 36;

/// getrandom fills at most this many bytes per call. Course-sized
/// programs draw a byte or two; the cap keeps a huge len argument from
/// stalling the tab filling gigabytes.
const MAX_GETRANDOM_BYTES: u64 = 1024;

/// Largest size a virtual file may reach. Without it, an `lseek` to a huge
/// offset followed by a one-byte `write` would resize the file to gigabytes
/// and abort the allocator. The step-back ring clones the whole VFS every
/// step (about 129x), so 4 MiB keeps its worst case near half a GiB while
/// staying far above what course programs write.
pub const MAX_VFS_FILE_BYTES: usize = 4 * 1024 * 1024;

/// Upper bound on the VFS as a whole. The per-file cap alone would let N
/// files multiply the ring amplification N times over; the total holds the
/// worst case to one cap's worth regardless of file count.
pub const MAX_VFS_TOTAL_BYTES: usize = 4 * 1024 * 1024;

/// Upper bound on how many files `openat` may create. Course programs
/// create one or two.
pub const MAX_VFS_FILES: usize = 16;

/// Most descriptors open at once. The file-count cap does not cover this:
/// reopening one file in a loop grows `open_files`, and each entry copies
/// its path into every snapshot. Linux answers EMFILE past its own limit.
pub const MAX_OPEN_FILES: usize = 16;

/// Linux's PATH_MAX: a path this long, its zero byte counted, is refused.
/// It also bounds what `locate` walks for one open.
const PATH_MAX: usize = 4096;

/// Linux `O_*` flag bits we care about. Matches the AArch64 Linux ABI.
pub(crate) const O_RDONLY: u32 = 0;
pub(crate) const O_WRONLY: u32 = 0o1;
pub(crate) const O_RDWR: u32 = 0o2;
pub(crate) const O_CREAT: u32 = 0o100;
pub(crate) const O_EXCL: u32 = 0o200;
pub(crate) const O_TRUNC: u32 = 0o1000;
pub(crate) const O_APPEND: u32 = 0o2000;

/// Dispatch a syscall. `number` is the value of `x8`. A call told to store
/// where the program has no memory fails, and the program runs on.
pub fn dispatch(number: u64, ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let outcome = match number {
        SYS_WRITE => sys_write(ctx),
        SYS_READ => sys_read(ctx),
        SYS_EXIT | SYS_EXIT_GROUP => sys_exit(ctx),
        SYS_OPENAT => sys_openat(ctx),
        SYS_CLOSE => sys_close(ctx),
        SYS_LSEEK => sys_lseek(ctx),
        SYS_IOCTL => sys_ioctl(ctx),
        SYS_FCNTL => sys_fcntl(ctx),
        SYS_NANOSLEEP => sys_nanosleep(ctx),
        SYS_CLOCK_GETTIME => sys_clock_gettime(ctx),
        SYS_GETRANDOM => sys_getrandom(ctx),
        _ => Err(EmuError::RuntimeError {
            message: format!(
                "syscall {number} (x8) is not supported. This emulator implements \
                 fcntl(25), ioctl(29), openat(56), close(57), lseek(62), read(63), \
                 write(64), exit(93/94), nanosleep(101), clock_gettime(113), and \
                 getrandom(278); use `mov x8, 93` then `svc 0` to exit"
            ),
        }),
    };
    if let Err(EmuError::StoreFault { .. }) = outcome {
        ctx.regs.write_gpr(0, true, EFAULT as u64);
        return Ok(HostOutcome::Continue);
    }
    outcome
}

/// ioctl(fd, request, argp). On the console TCGETS reports a cooked
/// terminal; any TCSETS variant applies the caller's c_lflag, and clearing
/// ICANON or ECHO marks the program as a terminal program. TIOCGWINSZ
/// reports the terminal pane's size while the pane drives the program, and
/// -ENOTTY otherwise or when stdin is a file. Stdin fed from a file and
/// every open file are not terminals, so like any other request they
/// answer -ENOTTY rather than halting.
pub fn sys_ioctl(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fd = ctx.regs.read_gpr(0, true) as u32;
    let request = ctx.regs.read_gpr(1, true);
    let argp = ctx.regs.read_gpr(2, true);
    let terminal = match fd {
        0 => !ctx.term.stdin_is_file,
        1 | 2 => true,
        _ if ctx.open_files.contains_key(&fd) => false,
        _ => {
            ctx.regs.write_gpr(0, true, EBADF as u64);
            return Ok(HostOutcome::Continue);
        }
    };
    match request {
        _ if !terminal => {
            ctx.regs.write_gpr(0, true, ENOTTY as u64);
        }
        TCGETS => {
            for off in 0..TERMIOS_BYTES {
                ctx.mem.write_u8(argp.wrapping_add(off), 0)?;
            }
            // c_iflag ICRNL|IXON, c_oflag OPOST|ONLCR, c_cflag CS8,
            // c_lflag cooked: enough structure that the usual
            // save/modify/restore dance behaves like a real terminal.
            write_u32(ctx, argp, 0o2400)?;
            write_u32(ctx, argp.wrapping_add(4), 0o5)?;
            write_u32(ctx, argp.wrapping_add(8), 0o277)?;
            write_u32(ctx, argp.wrapping_add(12), COOKED_LFLAG)?;
            ctx.regs.write_gpr(0, true, 0);
        }
        TCSETS | TCSETSW | TCSETSF => {
            let lflag = read_u32(ctx, argp.wrapping_add(12))?;
            ctx.term.raw_mode = (lflag & ICANON) == 0 || (lflag & ECHO) == 0;
            ctx.regs.write_gpr(0, true, 0);
        }
        TIOCGWINSZ => match ctx.window_size.filter(|_| !ctx.term.stdin_is_file) {
            Some(ws) => {
                // No pixel size: the two counts after ws_row and ws_col stay 0.
                let winsize = u64::from(ws.rows) | (u64::from(ws.cols) << 16);
                ctx.mem.write_u64(argp, winsize)?;
                ctx.regs.write_gpr(0, true, 0);
            }
            None => ctx.regs.write_gpr(0, true, ENOTTY as u64),
        },
        _ => {
            ctx.regs.write_gpr(0, true, ENOTTY as u64);
        }
    }
    Ok(HostOutcome::Continue)
}

/// fcntl(fd, cmd, arg). F_GETFL reports fd 0's flags; F_SETFL applies
/// O_NONBLOCK to fd 0, after which an empty read returns -EAGAIN
/// instead of pausing the machine. Other commands return -EINVAL.
pub fn sys_fcntl(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fd = ctx.regs.read_gpr(0, true);
    let cmd = ctx.regs.read_gpr(1, true);
    let arg = ctx.regs.read_gpr(2, true);
    match cmd {
        F_GETFL => {
            let flags = if fd == 0 && ctx.term.stdin_nonblock { O_NONBLOCK } else { 0 };
            ctx.regs.write_gpr(0, true, flags);
        }
        F_SETFL => {
            if fd == 0 {
                ctx.term.stdin_nonblock = (arg & O_NONBLOCK) != 0;
            }
            ctx.regs.write_gpr(0, true, 0);
        }
        _ => {
            ctx.regs.write_gpr(0, true, EINVAL as u64);
        }
    }
    Ok(HostOutcome::Continue)
}

/// nanosleep(req, rem). Reads the timespec, returns success, and hands
/// the duration up as `Sleep`: the CPU advances its virtual clock and
/// credits the pacing budgets, and a real-time runner waits it out.
pub fn sys_nanosleep(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let req = ctx.regs.read_gpr(0, true);
    let sec = ctx.mem.read_u64(req)?;
    let nsec = ctx.mem.read_u64(req + 8)?;
    let ns = sec
        .saturating_mul(1_000_000_000)
        .saturating_add(nsec.min(999_999_999));
    ctx.regs.write_gpr(0, true, 0);
    Ok(HostOutcome::Sleep(ns))
}

/// clock_gettime(clkid, tp). Every clock id reads the same virtual
/// monotonic clock, which only nanosleep advances. It is deterministic
/// for replay, yet it tracks real pacing whenever the runner honors
/// sleeps.
pub fn sys_clock_gettime(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let tp = ctx.regs.read_gpr(1, true);
    let ns = ctx.term.virtual_ns;
    ctx.mem.write_u64(tp, ns / 1_000_000_000)?;
    ctx.mem.write_u64(tp + 8, ns % 1_000_000_000)?;
    ctx.regs.write_gpr(0, true, 0);
    Ok(HostOutcome::Continue)
}

/// getrandom(buf, len, flags). Fills from the same deterministic
/// generator behind rand/srand, so draws snapshot and replay exactly
/// like every other machine state. Capped so a giant len cannot stall
/// the tab.
pub fn sys_getrandom(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let buf = ctx.regs.read_gpr(0, true);
    let len = ctx.regs.read_gpr(1, true).min(MAX_GETRANDOM_BYTES);
    for i in 0..len {
        // A 64-bit LCG over the entropy word, taking the useful high
        // bits. Deliberately a separate stream from the libc rand stub:
        // reseeding rand must not move a raw-mode game's draws.
        ctx.rand_state.entropy = ctx
            .rand_state
            .entropy
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let byte = (ctx.rand_state.entropy >> 33) as u8;
        ctx.mem.write_u8(buf.wrapping_add(i), byte)?;
    }
    ctx.regs.write_gpr(0, true, len);
    Ok(HostOutcome::Continue)
}

fn read_u32(ctx: &mut HostContext<'_>, addr: u64) -> Result<u32, EmuError> {
    ctx.mem.read_u32(addr)
}

fn write_u32(ctx: &mut HostContext<'_>, addr: u64, value: u32) -> Result<(), EmuError> {
    ctx.mem.write_u32(addr, value)
}

/// write(fd, buf, count) -> bytes written.
/// fd == 1 goes to stdout; fd == 2 goes to stderr. Other fds go to the VFS.
pub fn sys_write(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fd = ctx.regs.read_gpr(0, true);
    let buf = ctx.regs.read_gpr(1, true);
    let count = ctx.regs.read_gpr(2, true);
    // `count` is guest-controlled (x2); never pre-reserve from it. The loop
    // grows `bytes` only as far as mapped memory allows and faults calmly past
    // it, so a huge count cannot trigger a host allocation abort.
    let mut bytes: Vec<u8> = Vec::new();
    for i in 0..count {
        bytes.push(ctx.mem.read_u8(buf.wrapping_add(i))?);
    }
    ctx.mem.note_host_work(count);
    let n = write_to_fd(ctx, fd, &bytes);
    ctx.regs.write_gpr(0, true, n as u64);
    Ok(HostOutcome::Continue)
}

/// The fd half of write(2), shared with fprintf: bytes to fd 1/2 land on
/// stdout/stderr; other fds write into the VFS at the current offset,
/// under the per-file and whole-VFS caps. Returns bytes written, or the
/// negated errno the raw syscall answers (EBADF, or a cap refusing the
/// growth as a full disk would); libc callers report any negative as -1.
pub(crate) fn write_to_fd(ctx: &mut HostContext<'_>, fd: u64, bytes: &[u8]) -> i64 {
    match fd {
        1 => ctx.stdout.extend_from_slice(bytes),
        2 => ctx.stderr.extend_from_slice(bytes),
        _ => {
            // Unknown fd: Linux answers EBADF and the program keeps
            // running, letting the student's own openat error check fire.
            // (The low-32-bit truncation matches the kernel, which reads
            // an int fd, so a stored -1 looks up as 4294967295 and misses.)
            let Some(file) = ctx.open_files.get_mut(&(fd as u32)) else {
                return EBADF;
            };
            if !file.writable {
                return EBADF;
            }
            // No bytes move nothing: not the offset, not the file's end.
            if bytes.is_empty() {
                return 0;
            }
            let path = file.path.clone();
            // `rm` in the terminal pane took the name away, and a write does not
            // bring it back.
            // shortcut: Linux keeps the bytes for the descriptor, here they are
            // dropped; keep them once a program reads such a file back.
            let Some(current_len) = ctx.vfs.get(&path).map(Vec::len) else {
                file.offset += bytes.len() as u64;
                return bytes.len() as i64;
            };
            // With O_APPEND every write goes to the end, wherever a read or
            // an lseek left the offset and whatever another descriptor wrote.
            let offset = if file.append { current_len } else { file.offset as usize };
            // Reject a write that would grow the file past the cap rather than
            // resizing the backing Vec to a guest-chosen (possibly huge) size.
            if offset.saturating_add(bytes.len()) > MAX_VFS_FILE_BYTES {
                return EFBIG;
            }
            // The whole-VFS bound: growth in this file counts against the
            // total, so several files cannot multiply the per-file cap.
            let growth = offset.saturating_add(bytes.len()).saturating_sub(current_len);
            let total: usize = ctx.vfs.values().map(Vec::len).sum();
            if total.saturating_add(growth) > MAX_VFS_TOTAL_BYTES {
                return ENOSPC;
            }
            let data = ctx
                .vfs
                .entry(path)
                .or_default();
            if offset + bytes.len() > data.len() {
                data.resize(offset + bytes.len(), 0);
            }
            data[offset..offset + bytes.len()].copy_from_slice(bytes);
            let file = ctx
                .open_files
                .get_mut(&(fd as u32))
                .expect("fd existed moments ago");
            file.offset = (offset + bytes.len()) as u64;
        }
    }
    bytes.len() as i64
}

/// read(fd, buf, count) -> bytes read.
/// fd == 0 pulls from stdin; blocks (NeedInput) when stdin is empty.
/// Other fds read from the VFS at the current offset.
pub fn sys_read(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fd = ctx.regs.read_gpr(0, true);
    let buf = ctx.regs.read_gpr(1, true);
    let count = ctx.regs.read_gpr(2, true);
    if fd == 0 {
        if ctx.stdin.is_empty() {
            // Closed stdin: read() reports EOF with a 0 return.
            if ctx.stdin_closed {
                ctx.regs.write_gpr(0, true, 0);
                return Ok(HostOutcome::Continue);
            }
            // O_NONBLOCK polling: report -EAGAIN instead of pausing,
            // so a game loop can poll the keyboard between frames.
            if ctx.term.stdin_nonblock {
                ctx.regs.write_gpr(0, true, EAGAIN as u64);
                return Ok(HostOutcome::Continue);
            }
            return Ok(HostOutcome::NeedInput);
        }
        let n = (count as usize).min(ctx.stdin.len());
        for i in 0..n {
            ctx.mem.write_u8(buf.wrapping_add(i as u64), ctx.stdin[i])?;
        }
        ctx.stdin.drain(..n);
        ctx.regs.write_gpr(0, true, n as u64);
        return Ok(HostOutcome::Continue);
    }
    // VFS-backed fd. Unknown, or open only for writing, means EBADF, same as
    // write: the program keeps running and the student's own error check can
    // fire.
    let file = ctx.open_files.get_mut(&(fd as u32)).filter(|file| file.readable);
    let Some(file) = file else {
        ctx.regs.write_gpr(0, true, EBADF as u64);
        return Ok(HostOutcome::Continue);
    };
    let path = file.path.clone();
    let offset = file.offset as usize;
    // Borrowed, as fgets does: a clone costs the whole file on every call.
    let data = ctx.vfs.get(&path).map_or(&[][..], Vec::as_slice);
    let available = data.len().saturating_sub(offset);
    let n = (count as usize).min(available);
    for i in 0..n {
        ctx.mem.write_u8(buf.wrapping_add(i as u64), data[offset + i])?;
    }
    file.offset += n as u64;
    ctx.regs.write_gpr(0, true, n as u64);
    Ok(HostOutcome::Continue)
}

/// exit(status). Set exit code and halt the CPU.
pub fn sys_exit(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let code = crate::hosted::exit_status(ctx.regs);
    Ok(HostOutcome::Exited(code))
}

/// openat(dirfd, pathname, flags, mode) -> fd or a negated errno.
/// `dirfd` is ignored: every path that is not absolute starts from the
/// program's folder. `mode` is ignored because the VFS doesn't model
/// permissions.
pub fn sys_openat(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    // x0 = dirfd (ignored), x1 = pathname, x2 = flags, x3 = mode.
    let path_ptr = ctx.regs.read_gpr(1, true);
    let flags = ctx.regs.read_gpr(2, true) as u32;
    let bytes = read_c_string(ctx.mem, path_ptr, "the openat path")?;
    let path = String::from_utf8_lossy(&bytes).into_owned();

    let answer = match open_vfs(ctx, &path, flags) {
        Ok(fd) => i64::from(fd),
        Err(errno) => errno,
    };
    ctx.regs.write_gpr(0, true, answer as u64);
    Ok(HostOutcome::Continue)
}

/// The parts of a path that name something: `./a//b` is `a` and `b`.
fn parts(path: &str) -> impl Iterator<Item = &str> {
    path.split('/').filter(|part| !matches!(*part, "" | "."))
}

/// What Linux has in `/dev` and opens for anyone. Here each is a plain
/// file, made when a program creates it.
const DEVICES: [&str; 9] =
    ["null", "zero", "full", "random", "urandom", "tty", "stdin", "stdout", "stderr"];

/// The name `path`'s file is kept under, or will be once `create` has made
/// it; otherwise what Linux answers. Files here have no folders of their
/// own, so a folder is there when a file's name goes through it, as after
/// `cp a.txt out/a.txt` in the terminal pane. A file can also be made where
/// Linux lets an ordinary user make one: in the folders above the
/// program's, `/tmp`, `/var/tmp`, `/dev/shm`, `/run/lock` (`/var/lock` is
/// the same one there) and any home folder under `/home`.
fn locate(
    vfs: &HashMap<String, Vec<u8>>,
    path: &str,
    writable: bool,
    create: bool,
) -> Result<String, i64> {
    if vfs.contains_key(path) {
        return Ok(path.to_string());
    }
    let absolute = path.starts_with('/');
    let names = || vfs.keys().filter(|name| name.starts_with('/') == absolute);
    let file = |at: &[&str]| names().filter(|name| parts(name).eq(at.iter().copied())).min();
    let folder = |at: &[&str]| match at {
        [] | [.., ".."] => true,
        ["tmp" | "dev" | "home" | "var" | "run"] if absolute => true,
        ["var", "tmp" | "lock"] | ["dev", "shm"] | ["run", "lock"] if absolute => true,
        _ => names().any(|name| {
            let mut rest = parts(name);
            at.iter().all(|part| rest.next() == Some(part)) && rest.next().is_some()
        }),
    };
    let mut at = Vec::new();
    for part in path.split('/').filter(|part| !part.is_empty()) {
        if !folder(&at) {
            if file(&at).is_some() {
                return Err(ENOTDIR);
            }
            if !(absolute && at[0] == "home") {
                return Err(ENOENT);
            }
        }
        match part {
            "." => {}
            ".." if absolute || at.last().is_some_and(|last| *last != "..") => {
                at.pop();
            }
            _ => at.push(part),
        }
    }
    let slash = path.ends_with('/');
    if (create && slash) || ((create || writable) && folder(&at)) {
        return Err(EISDIR);
    }
    match file(&at) {
        Some(_) if slash => Err(ENOTDIR),
        Some(name) => Ok(name.clone()),
        None if !create => Err(ENOENT),
        None => match at[..] {
            // Only root may make a file in these.
            [_] | ["home" | "var" | "run", _] if absolute => Err(EACCES),
            ["dev", name] if absolute && !DEVICES.contains(&name) => Err(EACCES),
            // `./x.txt` and `out/../x.txt` are x.txt.
            _ => Ok(format!("{}{}", if absolute { "/" } else { "" }, at.join("/"))),
        },
    }
}

/// The wall-checked open half of openat, shared with fopen: every cap
/// (open descriptors, VFS file count, missing-without-create) refuses
/// with the negated errno before anything is created, so an open loop
/// cannot grow the fd table or the VFS.
pub(crate) fn open_vfs(ctx: &mut HostContext<'_>, path: &str, flags: u32) -> Result<u32, i64> {
    let writable = flags & (O_WRONLY | O_RDWR) != 0;
    let create = flags & O_CREAT != 0;
    // On its own O_EXCL means nothing.
    let only_new = create && flags & O_EXCL != 0;
    if path.is_empty() {
        // Linux answers ENOENT for an empty path. The usual cause here
        // is a filename buffer that was reserved (.skip) but never filled.
        return Err(ENOENT);
    }
    if path.len() >= PATH_MAX {
        return Err(ENAMETOOLONG);
    }

    // Descriptor wall: refuse before creating anything, so an open loop
    // that never closes cannot grow the fd table (or the VFS behind it).
    if ctx.open_files.len() >= MAX_OPEN_FILES {
        return Err(EMFILE);
    }

    // `locate` compares each part of the path with every name, however long.
    let names: u64 = ctx.vfs.keys().map(|name| name.len() as u64).sum();
    ctx.mem.note_host_work(path.split('/').count() as u64 * names);
    let path = match locate(ctx.vfs, path, writable, create) {
        // A folder is there too.
        Err(EISDIR) if only_new && !path.ends_with('/') => return Err(EEXIST),
        found => found?,
    };
    if !ctx.vfs.contains_key(&path) {
        // File-count wall: a create loop could otherwise insert entries
        // without bound, each eligible for its own per-file growth.
        if ctx.vfs.len() >= MAX_VFS_FILES {
            return Err(ENOSPC);
        }
        ctx.vfs.insert(path.clone(), Vec::new());
    } else if only_new {
        return Err(EEXIST);
    } else if flags & O_TRUNC != 0 {
        ctx.vfs.insert(path.clone(), Vec::new());
    }

    // The lowest number nothing has open, so a closed one is given out again.
    let fd = (3..).find(|fd| !ctx.open_files.contains_key(fd)).unwrap_or(3);
    let readable = flags & O_WRONLY == 0;
    let append = flags & O_APPEND != 0;
    ctx.open_files.insert(fd, OpenFile { path, offset: 0, readable, writable, append });
    Ok(fd)
}

/// close(fd) -> 0 on success, -EBADF on unknown fd.
pub fn sys_close(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fd = ctx.regs.read_gpr(0, true) as u32;
    if ctx.open_files.remove(&fd).is_some() {
        ctx.regs.write_gpr(0, true, 0);
    } else {
        ctx.regs.write_gpr(0, true, EBADF as u64);
    }
    Ok(HostOutcome::Continue)
}

/// lseek(fd, offset, whence) -> new offset, -EBADF on an unknown fd, or
/// -EINVAL for a bad whence or an offset below 0 or past the file cap.
/// `whence` is 0 (SEEK_SET), 1 (SEEK_CUR), or 2 (SEEK_END).
pub fn sys_lseek(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    let fd = ctx.regs.read_gpr(0, true) as u32;
    let offset = ctx.regs.read_gpr(1, true) as i64;
    let whence = ctx.regs.read_gpr(2, true) as u32;
    let Some(file) = ctx.open_files.get_mut(&fd) else {
        ctx.regs.write_gpr(0, true, EBADF as u64);
        return Ok(HostOutcome::Continue);
    };
    let size = ctx
        .vfs
        .get(&file.path)
        .map(|d| d.len() as i64)
        .unwrap_or(0);
    let new_offset = match whence {
        0 => offset,
        1 => file.offset as i64 + offset,
        2 => size + offset,
        _ => {
            ctx.regs.write_gpr(0, true, EINVAL as u64);
            return Ok(HostOutcome::Continue);
        }
    };
    if new_offset < 0 || new_offset as u64 > MAX_VFS_FILE_BYTES as u64 {
        ctx.regs.write_gpr(0, true, EINVAL as u64);
        return Ok(HostOutcome::Continue);
    }
    file.offset = new_offset as u64;
    ctx.regs.write_gpr(0, true, new_offset as u64);
    Ok(HostOutcome::Continue)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_support::{rejects, Host};

    #[test]
    fn write_fd_one_goes_to_stdout() {
        let mut h = Host::new();
        for (i, b) in b"hello".iter().enumerate() {
            h.mem.write_u8(0x0060_0000 + i as u64, *b).unwrap();
        }
        h.regs.write_gpr(0, true, 1);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 5);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.stdout, b"hello");
        assert_eq!(h.regs.read_gpr(0, true), 5);
    }

    #[test]
    fn write_fd_two_goes_to_stderr() {
        let mut h = Host::new();
        for (i, b) in b"err".iter().enumerate() {
            h.mem.write_u8(0x0060_0000 + i as u64, *b).unwrap();
        }
        h.regs.write_gpr(0, true, 2);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 3);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.stderr, b"err");
    }

    #[test]
    fn read_fd_zero_drains_stdin() {
        let mut h = Host::new();
        h.stdin.extend_from_slice(b"hi\n");
        h.regs.write_gpr(0, true, 0);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 10);
        dispatch(SYS_READ, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 3);
        let mut got = Vec::new();
        for i in 0..3 {
            got.push(h.mem.read_u8(0x0060_0000 + i).unwrap());
        }
        assert_eq!(got, b"hi\n");
        assert!(h.stdin.is_empty());
    }

    #[test]
    fn read_empty_stdin_returns_need_input() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 0);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 10);
        assert_eq!(
            dispatch(SYS_READ, &mut h.ctx()).unwrap(),
            HostOutcome::NeedInput
        );
    }

    #[test]
    fn exit_returns_outcome_with_code() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 42);
        assert_eq!(
            dispatch(SYS_EXIT, &mut h.ctx()).unwrap(),
            HostOutcome::Exited(42)
        );
    }

    #[test]
    fn unsupported_syscall_errors() {
        let mut h = Host::new();
        rejects(dispatch(999, &mut h.ctx()), "syscall 999 (x8) is not supported");
    }

    // -- VFS syscalls --

    fn place_path(h: &mut Host, addr: u64, path: &str) {
        for (i, b) in path.as_bytes().iter().enumerate() {
            h.mem.write_u8(addr + i as u64, *b).unwrap();
        }
        h.mem.write_u8(addr + path.len() as u64, 0).unwrap();
    }

    #[test]
    fn sys_exit_reads_a_signed_int() {
        // The raw-syscall path (mov w0, #-1; mov x8, #93; svc 0) must
        // report the same -1 the libc exit path does.
        let mut h = Host::new();
        h.regs.write_gpr(0, false, 0xFFFF_FFFF);
        let out = dispatch(SYS_EXIT, &mut h.ctx()).unwrap();
        assert_eq!(out, HostOutcome::Exited(-1));
    }

    #[test]
    fn openat_empty_path_answers_enoent_and_creates_nothing() {
        // Linux answers "" with ENOENT; accepting it minted a phantom ""
        // file every write then landed in. The usual cause is a filename
        // buffer that was reserved but never filled.
        let mut h = Host::new();
        place_path(&mut h, 0x0060_0000, "");
        h.regs.write_gpr(0, true, (-100i64) as u64);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, (O_WRONLY | O_CREAT) as u64);
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, ENOENT);
        assert!(h.vfs.is_empty());
        assert!(h.open_files.is_empty());
    }

    #[test]
    fn openat_existing_file_returns_fd() {
        let mut h = Host::new();
        h.vfs.insert("hello.txt".into(), b"data".to_vec());
        place_path(&mut h, 0x0060_0000, "hello.txt");
        h.regs.write_gpr(0, true, (-100i64) as u64); // AT_FDCWD
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 0); // O_RDONLY
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 3);
    }

    #[test]
    fn openat_missing_file_without_o_creat_answers_enoent() {
        let mut h = Host::new();
        place_path(&mut h, 0x0060_0000, "does_not_exist.txt");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 0);
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, ENOENT);
    }

    #[test]
    fn openat_with_o_creat_creates_empty_file() {
        let mut h = Host::new();
        place_path(&mut h, 0x0060_0000, "new.txt");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, (O_WRONLY | O_CREAT) as u64);
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 3);
        assert_eq!(h.vfs.get("new.txt").map(|v| v.as_slice()), Some(b"".as_slice()));
    }

    /// openat's answer for `path` in a folder that holds `files`, and the
    /// names there afterwards.
    fn open(files: &[&str], path: &str, flags: u32) -> (i64, Vec<String>) {
        let mut h = Host::new();
        for name in files {
            h.vfs.insert(name.to_string(), b"hi".to_vec());
        }
        place_path(&mut h, 0x0060_0000, path);
        h.regs.write_gpr(0, true, (-100i64) as u64); // AT_FDCWD
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, flags as u64);
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        let mut names: Vec<String> = h.vfs.keys().cloned().collect();
        names.sort();
        (h.regs.read_gpr(0, true) as i64, names)
    }

    /// Each row is what Linux answered under qemu-aarch64, as an ordinary
    /// user in a folder that held f.txt alone: to O_WRONLY, then with O_CREAT.
    #[test]
    fn openat_answers_a_path_as_linux_does() {
        for (path, plain, creating) in [
            ("x.txt", ENOENT, 3),
            ("./x.txt", ENOENT, 3),
            ("../x.txt", ENOENT, 3),
            ("../../x.txt", ENOENT, 3),
            ("/tmp/x.txt", ENOENT, 3),
            ("/var/tmp/x.txt", ENOENT, 3),
            ("/dev/shm/x.txt", ENOENT, 3),
            ("/run/lock/x.txt", ENOENT, 3),
            ("/var/lock/x.txt", ENOENT, 3),
            ("f.txt", 3, 3),
            ("./f.txt", 3, 3),
            (".//f.txt", 3, 3),
            // A folder on the way is missing.
            ("out/x.txt", ENOENT, ENOENT),
            ("./out/x.txt", ENOENT, ENOENT),
            ("a//b", ENOENT, ENOENT),
            ("a/b/c", ENOENT, ENOENT),
            ("../nodir/x.txt", ENOENT, ENOENT),
            ("/nodir/x.txt", ENOENT, ENOENT),
            ("/tmp/nodir/x.txt", ENOENT, ENOENT),
            ("/dev/nodir/x.txt", ENOENT, ENOENT),
            ("/var/nodir/x.txt", ENOENT, ENOENT),
            ("~/x.txt", ENOENT, ENOENT),
            ("out/../x.txt", ENOENT, ENOENT),
            ("out/.", ENOENT, ENOENT),
            ("out/x.txt/", ENOENT, ENOENT),
            // A file is used as one.
            ("f.txt/x", ENOTDIR, ENOTDIR),
            ("./f.txt/x/y", ENOTDIR, ENOTDIR),
            ("f.txt/..", ENOTDIR, ENOTDIR),
            ("f.txt/../f.txt", ENOTDIR, ENOTDIR),
            // The path names a folder.
            ("f.txt/", ENOTDIR, EISDIR),
            ("x.txt/", ENOENT, EISDIR),
            (".", EISDIR, EISDIR),
            ("..", EISDIR, EISDIR),
            ("/", EISDIR, EISDIR),
            ("/tmp", EISDIR, EISDIR),
            ("/var/tmp", EISDIR, EISDIR),
            ("/dev/shm", EISDIR, EISDIR),
            // Only root may make a file here.
            ("/x.txt", ENOENT, EACCES),
            ("//x.txt", ENOENT, EACCES),
            ("/home/x.txt", ENOENT, EACCES),
            ("/dev/x.txt", ENOENT, EACCES),
            ("/dev/shm/../x.txt", ENOENT, EACCES),
            ("/var/x.txt", ENOENT, EACCES),
            ("/run/x.txt", ENOENT, EACCES),
        ] {
            for (flags, answer) in [(O_WRONLY, plain), (O_WRONLY | O_CREAT, creating)] {
                let (got, names) = open(&["f.txt"], path, flags);
                assert_eq!(got, answer, "`{path}` with flags {flags:#o}");
                let made = flags & O_CREAT != 0 && answer == 3 && !path.ends_with("f.txt");
                assert_eq!(names.len(), 1 + usize::from(made), "`{path}` with flags {flags:#o} left {names:?}");
            }
        }
    }

    #[test]
    fn a_folder_is_there_when_a_files_name_goes_through_it() {
        // `cp f.txt out/f.txt` in the terminal pane names a file so.
        let files = ["out/deep/f.txt"];
        assert_eq!(open(&files, "out/x.txt", O_WRONLY | O_CREAT), (3, vec!["out/deep/f.txt".into(), "out/x.txt".into()]));
        assert_eq!(open(&files, "./out/deep/../deep//f.txt", O_WRONLY), (3, vec!["out/deep/f.txt".into()]));
        assert_eq!(open(&files, "out", O_WRONLY | O_CREAT).0, EISDIR);
        assert_eq!(open(&files, "ou/x.txt", O_WRONLY | O_CREAT).0, ENOENT);
        assert_eq!(open(&files, "/out/x.txt", O_WRONLY | O_CREAT).0, ENOENT);
        // The server has home folders, so a file can be made in one here.
        assert_eq!(open(&[], "/home/me/x.txt", O_WRONLY | O_CREAT).0, 3);
        assert_eq!(open(&["/home/me/f.txt"], "/home/me/f.txt/x", O_WRONLY | O_CREAT).0, ENOTDIR);
    }

    #[test]
    fn a_new_file_is_kept_under_its_plain_name() {
        for (path, name) in [
            ("./x.txt", "x.txt"),
            ("out/../x.txt", "x.txt"),
            (".//out/./x.txt", "out/x.txt"),
            ("out/../../x.txt", "../x.txt"),
            ("/tmp//x.txt", "/tmp/x.txt"),
            // Linux opens its devices. Here they are plain files.
            ("/dev/null", "/dev/null"),
            ("/dev/stdout", "/dev/stdout"),
        ] {
            let mut names = vec![name.to_string(), "out/f.txt".to_string()];
            names.sort();
            assert_eq!(open(&["out/f.txt"], path, O_WRONLY | O_CREAT), (3, names), "`{path}`");
        }
    }

    #[test]
    fn a_path_as_long_as_path_max_is_refused() {
        let path = format!("{}f.txt", "./".repeat(2045)); // 4095 bytes and the zero byte
        assert_eq!(path.len(), PATH_MAX - 1);
        assert_eq!(open(&["f.txt"], &path, 0).0, 3);
        assert_eq!(open(&["f.txt"], &format!("/{path}"), 0).0, ENAMETOOLONG);
    }

    #[test]
    fn openat_with_o_trunc_clears_existing_contents() {
        let mut h = Host::new();
        h.vfs.insert("log.txt".into(), b"old".to_vec());
        place_path(&mut h, 0x0060_0000, "log.txt");
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, (O_WRONLY | O_TRUNC) as u64);
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert!(h.vfs.get("log.txt").unwrap().is_empty());
    }

    #[test]
    fn close_removes_fd() {
        let mut h = Host::new();
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "x".into(), offset: 0, readable: true, writable: false, append: false },
        );
        h.regs.write_gpr(0, true, 3);
        dispatch(SYS_CLOSE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 0);
        assert!(!h.open_files.contains_key(&3));
    }

    #[test]
    fn close_unknown_fd_answers_ebadf() {
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 42);
        dispatch(SYS_CLOSE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, EBADF);
    }

    #[test]
    fn lseek_set_moves_offset_to_absolute_value() {
        let mut h = Host::new();
        h.vfs.insert("file".into(), b"abcdefgh".to_vec());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "file".into(), offset: 0, readable: true, writable: false, append: false },
        );
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 4);
        h.regs.write_gpr(2, true, 0); // SEEK_SET
        dispatch(SYS_LSEEK, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 4);
        assert_eq!(h.open_files[&3].offset, 4);
    }

    #[test]
    fn lseek_end_lands_at_file_size() {
        let mut h = Host::new();
        h.vfs.insert("file".into(), b"abcdefgh".to_vec());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "file".into(), offset: 0, readable: true, writable: false, append: false },
        );
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0);
        h.regs.write_gpr(2, true, 2); // SEEK_END
        dispatch(SYS_LSEEK, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 8);
    }

    #[test]
    fn read_from_vfs_fd_advances_offset() {
        let mut h = Host::new();
        h.vfs.insert("file".into(), b"ABCDE".to_vec());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "file".into(), offset: 0, readable: true, writable: false, append: false },
        );
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 3);
        dispatch(SYS_READ, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 3);
        assert_eq!(h.mem.read_u8(0x0060_0000).unwrap(), b'A');
        assert_eq!(h.mem.read_u8(0x0060_0001).unwrap(), b'B');
        assert_eq!(h.mem.read_u8(0x0060_0002).unwrap(), b'C');
        assert_eq!(h.open_files[&3].offset, 3);
    }

    #[test]
    fn write_to_vfs_fd_grows_file() {
        let mut h = Host::new();
        h.vfs.insert("out.txt".into(), Vec::new());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "out.txt".into(), offset: 0, readable: true, writable: true, append: false },
        );
        for (i, b) in b"Hi!".iter().enumerate() {
            h.mem.write_u8(0x0060_0000 + i as u64, *b).unwrap();
        }
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 3);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 3);
        assert_eq!(h.vfs["out.txt"], b"Hi!");
    }

    #[test]
    fn a_file_removed_while_it_is_open_stays_gone() {
        // As on Linux: the write succeeds, and the name does not come back.
        let mut h = Host::new();
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "gone.txt".into(), offset: 8, readable: true, writable: true, append: false },
        );
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 5);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 5);
        assert_eq!(h.open_files[&3].offset, 13);
        assert!(h.vfs.is_empty());
    }

    #[test]
    fn write_with_huge_count_faults_calmly() {
        // A guest-controlled count must not pre-reserve host memory; reading
        // past mapped memory returns an error, never a host allocation abort.
        let mut h = Host::new();
        h.regs.write_gpr(0, true, 1); // stdout
        h.regs.write_gpr(1, true, 0x0060_0000); // one mapped page
        h.regs.write_gpr(2, true, u32::MAX as u64); // huge count
        rejects(dispatch(SYS_WRITE, &mut h.ctx()), "memory fault: the program tried to read");
    }

    #[test]
    fn lseek_past_the_file_cap_answers_einval() {
        let mut h = Host::new();
        h.vfs.insert("f".into(), Vec::new());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "f".into(), offset: 0, readable: true, writable: true, append: false },
        );
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, MAX_VFS_FILE_BYTES as u64 + 1);
        h.regs.write_gpr(2, true, 0); // SEEK_SET
        dispatch(SYS_LSEEK, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, EINVAL);
    }

    #[test]
    fn write_past_the_file_cap_fails_without_a_huge_resize() {
        let mut h = Host::new();
        h.vfs.insert("f".into(), Vec::new());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile {
                path: "f".into(),
                offset: MAX_VFS_FILE_BYTES as u64,
                readable: true,
                writable: true,
                append: false,
            },
        );
        h.mem.write_u8(0x0060_0000, b'x').unwrap();
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 1);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, EFBIG);
        assert!(h.vfs["f"].len() <= MAX_VFS_FILE_BYTES);
    }

    #[test]
    fn unknown_fd_write_and_read_answer_ebadf() {
        // Storing openat's error and calling write is the universal
        // beginner slip; Linux answers EBADF, never terminates the program.
        let mut h = Host::new();
        h.mem.write_u8(0x0060_0000, b'x').unwrap();
        h.regs.write_gpr(0, true, 0xFFFF_FFFE); // w-register -2
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 1);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, EBADF);
        h.regs.write_gpr(0, true, 0xFFFF_FFFE);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 1);
        dispatch(SYS_READ, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, EBADF);
    }

    #[test]
    fn write_past_the_total_vfs_cap_fails_even_across_files() {
        // The per-file cap alone let N files multiply the snapshot-ring
        // amplification N times over; the total must hold regardless of
        // how the bytes are spread.
        let mut h = Host::new();
        h.vfs.insert("a".into(), vec![0u8; MAX_VFS_TOTAL_BYTES - 1]);
        h.vfs.insert("b".into(), Vec::new());
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "b".into(), offset: 0, readable: true, writable: true, append: false },
        );
        h.mem.write_u8(0x0060_0000, b'x').unwrap();
        h.mem.write_u8(0x0060_0001, b'y').unwrap();
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 2);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, ENOSPC);
        assert!(h.vfs["b"].is_empty());
    }

    #[test]
    fn rewriting_existing_bytes_at_the_total_cap_still_succeeds() {
        // Overwrites grow nothing, so a full VFS must still accept them.
        let mut h = Host::new();
        h.vfs.insert("a".into(), vec![0u8; MAX_VFS_TOTAL_BYTES]);
        h.open_files.insert(
            3,
            crate::cpu::OpenFile { path: "a".into(), offset: 0, readable: true, writable: true, append: false },
        );
        h.mem.write_u8(0x0060_0000, b'x').unwrap();
        h.regs.write_gpr(0, true, 3);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 1);
        dispatch(SYS_WRITE, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 1);
        assert_eq!(h.vfs["a"][0], b'x');
    }

    #[test]
    fn openat_refuses_to_create_past_the_file_count_cap() {
        let mut h = Host::new();
        for i in 0..MAX_VFS_FILES {
            h.vfs.insert(format!("f{i}"), Vec::new());
        }
        place_path(&mut h, 0x0060_0000, "one_more.txt");
        h.regs.write_gpr(0, true, (-100i64) as u64);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, (0o1 | 0o100) as u64); // O_WRONLY|O_CREAT
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true) as i64, ENOSPC);
        assert_eq!(h.vfs.len(), MAX_VFS_FILES);
        // An EXISTING file still opens at the cap.
        place_path(&mut h, 0x0060_0000, "f0");
        h.regs.write_gpr(0, true, (-100i64) as u64);
        h.regs.write_gpr(1, true, 0x0060_0000);
        h.regs.write_gpr(2, true, 0);
        dispatch(SYS_OPENAT, &mut h.ctx()).unwrap();
        assert_eq!(h.regs.read_gpr(0, true), 3);
    }
}
