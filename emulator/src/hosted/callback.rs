//! qsort and bsearch: the libc calls that call back into the program.
//!
//! A comparator is the program's own code, so it runs on the emulated CPU,
//! one step at a time, breakpoints and all. Each call here does one
//! comparison: it points x0 and x1 at two elements, sets the link register
//! to its own stub, and answers `HostOutcome::Call(comparator)`. The
//! comparator's `ret` lands back on the stub, which reads w0 and asks for
//! the next comparison or returns to the caller. The state lives in every
//! snapshot, so step-back can rewind into the middle of a sort.

use crate::errors::EmuError;
use crate::hosted::{HostContext, HostOutcome};
use crate::memory::Memory;

/// The in-flight calls, innermost last (a comparator may itself sort), and
/// the address of the stub being dispatched, which is where a comparator
/// returns to.
#[derive(Debug, Clone, Default)]
pub struct CallbackState {
    pub stub_pc: u64,
    jobs: Vec<Job>,
}

impl CallbackState {
    /// No qsort or bsearch is part-way through.
    pub fn is_idle(&self) -> bool {
        self.jobs.is_empty()
    }

    /// The bytes a step-back frame copies of the calls in flight.
    pub fn copied_bytes(&self) -> usize {
        self.jobs.iter().map(|job| std::mem::size_of::<Job>() + job.took.len()).sum()
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Kind {
    Sort,
    Search,
}

/// One qsort or bsearch in progress. Searching, `lo..hi` holds the
/// candidates for `key`. Sorting, its two halves are sorted and being merged:
/// `took` says of each element merged so far whether it came from the right
/// half, and `right` counts those that did.
#[derive(Debug, Clone)]
struct Job {
    kind: Kind,
    base: u64,
    count: u64,
    size: u64,
    compare: u64,
    key: u64,
    caller: u64,
    lo: u64,
    hi: u64,
    right: u64,
    took: Vec<bool>,
}

impl Job {
    fn mid(&self) -> u64 {
        self.lo + (self.hi - self.lo) / 2
    }

    fn slot(&self, index: u64) -> u64 {
        self.base.wrapping_add(index.wrapping_mul(self.size))
    }

    /// The range to merge once `lo..hi` is sorted. As in glibc, the left half
    /// of the array is sorted, then the right, then the two are merged, and
    /// each half the same way.
    fn next_merge(&self) -> (u64, u64) {
        let sorted = |lo, hi| hi - lo < 2 || hi < self.hi || (hi == self.hi && lo >= self.lo);
        let (mut lo, mut hi) = (0, self.count);
        loop {
            let mid = lo + (hi - lo) / 2;
            if !sorted(lo, mid) {
                hi = mid;
            } else if !sorted(mid, hi) {
                lo = mid;
            } else {
                return (lo, hi);
            }
        }
    }
}

/// The comparator just returned here if the link register names this stub
/// and the innermost job is ours; anything else is a fresh call.
fn resuming(ctx: &HostContext<'_>, kind: Kind) -> bool {
    ctx.regs.read_gpr(30, true) == ctx.callbacks.stub_pc
        && ctx.callbacks.jobs.last().is_some_and(|job| job.kind == kind)
}

/// Hand the comparator its two arguments and send the CPU there.
fn compare(ctx: &mut HostContext<'_>, left: u64, right: u64) -> HostOutcome {
    let job = ctx.callbacks.jobs.last().expect("a job is in flight");
    let compare = job.compare;
    ctx.regs.write_gpr(0, true, left);
    ctx.regs.write_gpr(1, true, right);
    ctx.regs.write_gpr(30, true, ctx.callbacks.stub_pc);
    HostOutcome::Call(compare)
}

/// Finish the innermost job: the result in x0 and the real caller's
/// return address back in the link register.
fn finish(ctx: &mut HostContext<'_>, result: u64) -> HostOutcome {
    let job = ctx.callbacks.jobs.pop().expect("a job is in flight");
    ctx.regs.write_gpr(0, true, result);
    ctx.regs.write_gpr(30, true, job.caller);
    HostOutcome::Continue
}

/// qsort(base, count, size, compare). glibc's merge sort, comparison by
/// comparison: the comparator gets the same two elements at each call as on
/// the servers, so one that prints, or returns only 1 or 0, does the same here.
// shortcut: elements of more than 32 bytes glibc sorts by pointers and moves
// once at the end, so their addresses differ at some calls, not the elements;
// sort pointers too when a program is found that can tell.
pub fn qsort(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    if resuming(ctx, Kind::Sort) {
        let from_right = ctx.regs.read_gpr(0, false) as i32 > 0;
        let job = ctx.callbacks.jobs.last_mut().expect("a job is in flight");
        job.right += u64::from(from_right);
        job.took.push(from_right);
    } else {
        let (base, count, size) =
            (ctx.regs.read_gpr(0, true), ctx.regs.read_gpr(1, true), ctx.regs.read_gpr(2, true));
        if count < 2 {
            return Ok(HostOutcome::Continue);
        }
        ctx.callbacks.jobs.push(Job {
            kind: Kind::Sort,
            base,
            count,
            size,
            compare: ctx.regs.read_gpr(3, true),
            key: 0,
            caller: ctx.regs.read_gpr(30, true),
            lo: 0,
            hi: 0,
            right: 0,
            took: Vec::new(),
        });
    }
    let job = ctx.callbacks.jobs.last_mut().expect("a job is in flight");
    loop {
        let left = job.lo + job.took.len() as u64 - job.right;
        let right = job.mid() + job.right;
        if left < job.mid() && right < job.hi {
            let (left, right) = (job.slot(left), job.slot(right));
            return Ok(compare(ctx, left, right));
        }
        merge(ctx.mem, job)?;
        if job.hi - job.lo == job.count {
            return Ok(finish(ctx, 0));
        }
        (job.lo, job.hi) = job.next_merge();
        job.right = 0;
        job.took.clear();
    }
}

/// Write the merged elements back over `lo..hi`: those `took` names, then the
/// rest of the left half. The rest of the right half is in place already.
fn merge(mem: &mut Memory, job: &Job) -> Result<(), EmuError> {
    let (mut left, mut right) = (job.lo, job.mid());
    let mut merged = Vec::new();
    for k in 0..job.mid() - job.lo + job.right {
        let from = if job.took.get(k as usize) == Some(&true) { &mut right } else { &mut left };
        for i in 0..job.size {
            merged.push(mem.read_u8(job.slot(*from).wrapping_add(i))?);
        }
        *from += 1;
    }
    mem.write_bytes(job.slot(job.lo), &merged)
}

/// bsearch(key, base, count, size, compare), probing in glibc's order, so
/// a key that matches several elements finds the one the servers find.
pub fn bsearch(ctx: &mut HostContext<'_>) -> Result<HostOutcome, EmuError> {
    if resuming(ctx, Kind::Search) {
        let order = ctx.regs.read_gpr(0, false) as i32;
        let job = ctx.callbacks.jobs.last_mut().expect("a job is in flight");
        let mid = job.mid();
        match order {
            0 => {
                let found = job.slot(mid);
                return Ok(finish(ctx, found));
            }
            _ if order < 0 => job.hi = mid,
            _ => job.lo = mid + 1,
        }
    } else {
        ctx.callbacks.jobs.push(Job {
            kind: Kind::Search,
            base: ctx.regs.read_gpr(1, true),
            count: ctx.regs.read_gpr(2, true),
            size: ctx.regs.read_gpr(3, true),
            compare: ctx.regs.read_gpr(4, true),
            key: ctx.regs.read_gpr(0, true),
            caller: ctx.regs.read_gpr(30, true),
            lo: 0,
            hi: ctx.regs.read_gpr(2, true),
            right: 0,
            took: Vec::new(),
        });
    }
    let job = ctx.callbacks.jobs.last().expect("a job is in flight").clone();
    if job.lo >= job.hi {
        return Ok(finish(ctx, 0));
    }
    let probe = job.slot(job.mid());
    Ok(compare(ctx, job.key, probe))
}
