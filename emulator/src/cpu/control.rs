//! What a host drives between steps: running to a breakpoint, the
//! breakpoints, reset, named saves and step-back, and the queries for
//! changed registers and a halt.

use super::*;
use crate::snapshot::ProgramFacts;

impl Cpu {
    /// Run until breakpoint, halt, error, or max_steps reached.
    pub fn run_until_break(&mut self, max_steps: u32) -> Result<RunResult, EmuError> {
        self.run_until(max_steps, Until::default())
    }

    /// `run_until_break` that also stops when `until` is met, checked after
    /// each step, and, with a goal set, after a `ret` that went to no
    /// caller: a step over or out waiting for that call to return never
    /// would. A host drives it in chunks, so the goal is absolute.
    pub fn run_until(&mut self, max_steps: u32, until: Until) -> Result<RunResult, EmuError> {
        let goal = until.depth.is_some() || until.pc.is_some() || until.range.is_some();
        let astray = self.frames.bad_return().step;
        let work_start = self.mem.host_work();
        let mut steps: u32 = 0;
        let (mut reached, mut bad_return, mut handed_back) = (false, false, false);

        while steps < max_steps && !self.halted && !self.blocked {
            let pc = self.regs.read_pc();

            // check breakpoint before executing (but not on the very first step
            // so we can resume past a breakpoint)
            if steps > 0 && self.breakpoints.contains(&pc) {
                return Ok(RunResult {
                    pc,
                    halted: false,
                    steps_executed: steps,
                    hit_breakpoint: true,
                    error: None,
                    reached: false,
                    bad_return: false,
                });
            }

            let result = self.step()?;
            steps += 1;
            // Before the sleep check: a goal met by the step that slept
            // would otherwise be overshot when the runner resumes.
            if goal && !self.halted {
                let (from, pc) = (pc, self.regs.read_pc());
                // A stray return that lands in the program is still the stop.
                bad_return = self.frames.bad_return().step != astray;
                reached = !bad_return && (until.pc == Some(pc) || self.back_off(until, from, pc));
                if reached || bad_return {
                    break;
                }
            }
            // A nanosleep hands control back so a real-time runner can
            // honor the pause (it reads the duration with
            // `take_pending_sleep_ns`). Breaking on the OUTCOME rather
            // than on the pending flag means a runner that ignores the
            // pause still makes progress on the next call.
            handed_back = matches!(result.outcome, StepOutcome::Sleeping(_));
            // One library call can walk megabytes in a single step, so a
            // step count alone does not bound how long this call holds the
            // host from reading Pause and Reset.
            handed_back |= self.mem.host_work().saturating_sub(work_start) >= MAX_HOST_WORK_PER_RUN;
            if handed_back {
                break;
            }
        }

        let pc = self.regs.read_pc();
        // gdb's next and step stop at a breakpoint on the line they land on,
        // which ends a count; the loop above only checks before a step.
        let landed = reached && until.range.is_some() && self.breakpoints.contains(&pc);
        // Both backends drive a run as a series of max_steps chunks, and the
        // first-step resume exemption above would silently skip a breakpoint
        // sitting exactly on a chunk boundary. If the budget or a sleep (not
        // a halt or a stall) ended this call while PC rests on a breakpoint,
        // report the hit now, before the next chunk's first step would step
        // past it.
        let at_cap = (steps >= max_steps || handed_back) && !self.halted && !self.blocked && !reached && !bad_return;
        Ok(RunResult {
            pc,
            halted: self.halted,
            steps_executed: steps,
            hit_breakpoint: landed || (at_cap && self.breakpoints.contains(&pc)),
            reached: reached && !landed,
            bad_return,
            // Surface a bounds abort (step ceiling / memory cap) through
            // `error` so the UI shows the calm message. Gated on `halted` so
            // a run resumed from a restored save never re-reports the abort
            // that an earlier, pre-restore run recorded.
            error: if self.halted {
                self.abort_message.clone()
            } else {
                None
            },
        })
    }

    /// Whether the step from `from` to `pc` meets `until`'s depth and line:
    /// back in the program's code, off the line, and at that depth or
    /// shallower, or for step deeper by a call made from the line. Off a line,
    /// main's return counts as back too: gdb's next and step stop there before
    /// the exit, so a count of them comes out the same.
    fn back_off(&self, until: Until, from: u64, pc: u64) -> bool {
        if until.depth.is_none() && until.range.is_none() {
            return false;
        }
        let on_line = |addr: u64| until.range.is_some_and(|(lo, hi)| (lo..hi).contains(&addr));
        let back = self.in_program(pc) || (until.range.is_some() && pc == MAIN_RETURN_ADDR);
        let depth_ok = until.depth.is_none_or(|d| self.frames.depth() <= d) || (until.into && on_line(from));
        back && !on_line(pc) && depth_ok
    }

    /// Raise (or lower) the runaway-loop wall for this machine. Native
    /// harnesses only: the C corpus has legitimate programs that spend
    /// more than the browser budget, and they deserve a bigger wall, not
    /// a weaker one for everyone. The wasm surface never exposes this.
    pub fn set_max_total_steps(&mut self, ceiling: u64) {
        self.max_total_steps = ceiling;
    }

    /// Setting the same address twice is one breakpoint: the set both
    /// dedupes and makes clearing idempotent, so UI toggles cannot drift.
    pub fn set_breakpoint(&mut self, addr: u64) {
        self.breakpoints.insert(addr);
    }

    pub fn clear_breakpoint(&mut self, addr: u64) {
        self.breakpoints.remove(&addr);
    }

    pub fn clear_all_breakpoints(&mut self) {
        self.breakpoints.clear();
    }

    /// Reset to initial state, keeping breakpoints. Clears the hosted
    /// runtime state (stdout / stderr / stdin / vfs / open files / exit
    /// code / blocked flag) in place so the dlmalloc gotcha doesn't fire.
    pub fn reset(&mut self) {
        self.regs = RegisterFile::new();
        self.regs.write_sp(STACK_BASE);
        self.regs.write_pc(CODE_BASE);
        self.mem.clear();
        for i in 0..4 {
            self.mem.map_page(STACK_BASE - (i + 1) * 4096);
        }
        for i in 0..4 {
            self.mem.map_page(CODE_BASE + i * 4096);
        }
        self.mem.map_page(RODATA_BASE);
        self.mem.map_page(DATA_BASE);
        self.mem.map_page(BSS_BASE);
        crate::hosted::stdio::write_stdio_globals(&mut self.mem)
            .expect("the stdio globals page is freshly mapped");
        self.changed_regs.clear();
        self.changed_fprs.clear();
        self.halted = false;
        self.steps_total = 0;
        self.steps_taken = 0;
        self.output_total = 0;
        self.abort_message = None;
        self.stdout.clear();
        self.stderr.clear();
        self.stdout_seen = 0;
        self.stderr_seen = 0;
        self.stdin.clear();
        self.stdin_segments.clear();
        self.stdin_closed = false;
        self.blocked = false;
        self.exit_code = None;
        self.vfs.clear();
        self.file_log = Default::default();
        self.open_files.clear();
        self.rand_state = crate::hosted::libc::RandState::default();
        self.term = TermState::default();
        self.heap = crate::hosted::heap::HeapState::default();
        self.strtok_save = 0;
        self.callbacks = Default::default();
        self.snapshots_paused = false;
        self.real_time = false;
        self.window_size = None;
        self.pending_sleep_ns = None;
        self.refund_steps_total = 0;
        self.refund_output_total = 0;
        self.clobber_notes.clear();
        self.clobber_noted = 0;
        self.frames.clear();
        self.last_program_pc = 0;
        self.last_call = CallRecord::default();
        // Intentionally NOT resetting `self.host`: `Cpu::new` pre-registers
        // the libc + hosted-printf/scanf stubs, and the frontend linker
        // needs them to resolve `bl printf` / `bl scanf` after a reset
        // plus re-assemble. Clearing the table would leave those calls
        // unresolved.
        self.snapshots.clear();
        // Drain dirty so the next snapshot doesn't surface fake writes
        // from the page-mapping work above.
        let _ = self.mem.take_dirty();
    }

    /// First address past the loaded program's last instruction, if a
    /// program is loaded. See the fall-through guard in `step`.
    pub fn text_end(&self) -> Option<u64> {
        self.text_end
    }

    /// Where the program's own last instruction was: after a jump out of the
    /// program, the `ret` or `br` that made it.
    pub fn last_program_pc(&self) -> u64 {
        self.last_program_pc
    }

    /// Steps taken since the last load or reset, as the step ceiling counts
    /// them: bulk work charged, sleeps refunded.
    pub fn steps_total(&self) -> u64 {
        self.steps_total
    }

    /// Steps taken since the last load or reset, one each: the clock the
    /// call stack's records are stamped with.
    pub fn steps_taken(&self) -> u64 {
        self.steps_taken
    }

    /// The calls the program is inside, main first.
    pub fn call_stack(&self) -> &crate::frames::CallStack {
        &self.frames
    }

    /// The last printf or scanf call; its `step` says whether the last
    /// step made it.
    pub fn last_call(&self) -> &CallRecord {
        &self.last_call
    }

    /// Whether the CPU has at least one recorded snapshot; i.e. whether
    /// `step_back` would succeed.
    pub fn can_step_back(&self) -> bool {
        !self.snapshots.is_empty()
    }

    /// Capture the current CPU state under `name`. Overwrites any
    /// existing save under the same name. Named saves survive reset
    /// intentionally so a student can checkpoint, re-assemble, then
    /// restore.
    pub fn save_state(&mut self, name: impl Into<String>) {
        self.snapshots.save_named(name, self.saved());
    }

    /// The whole machine as a named save holds it, with the program it is at.
    pub fn saved(&self) -> (SavedState, ProgramFacts) {
        let program = ProgramFacts {
            text_end: self.text_end,
            symbols: self.symbols.clone(),
            trampoline_base: self.trampoline_base,
            trampoline_names: self.trampoline_names.clone(),
            clobber_noted: self.clobber_noted,
        };
        let snap = SavedState {
            regs: self.regs.clone(),
            mem: self.mem.clone(),
            halted: self.halted,
            blocked: self.blocked,
            exit_code: self.exit_code,
            stdin: self.stdin.clone(),
            stdin_segments: self.stdin_segments.clone(),
            stdin_closed: self.stdin_closed,
            vfs: self.vfs.clone(),
            open_files: self.open_files.clone(),
            rand_state: self.rand_state,
            term: self.term,
            heap: self.heap.clone(),
            strtok_save: self.strtok_save,
            callbacks: self.callbacks.clone(),
            stdout_seen: self.stdout_seen,
            stderr_seen: self.stderr_seen,
            steps_total: self.steps_total,
            steps_taken: self.steps_taken,
            frames: self.frames.clone(),
            last_program_pc: self.last_program_pc,
            call: Some(self.last_call.clone()),
        };
        (snap, program)
    }

    /// Take on `start`, a program as its load left it, whatever program was here,
    /// with the budgets, the notes and the console of a run that has not begun. A
    /// named restore keeps the budgets spent (`load_state`), and a page that goes to
    /// a step by running there again and again would spend them.
    pub fn rewind(&mut self, start: &(SavedState, ProgramFacts)) {
        self.restore_saved(start.clone());
        self.steps_total = 0;
        self.output_total = 0;
        self.refund_steps_total = 0;
        self.refund_output_total = 0;
        self.clobber_notes.clear();
        self.clear_console();
    }

    /// Change places with `other`, which has run this machine's program to
    /// another step. What belongs to the page stays here: the breakpoints, the
    /// named saves, the terminal's settings, and which output and which notes it
    /// has had. Only what it has not had is left to take.
    pub fn trade(&mut self, other: &mut Cpu) {
        use std::mem::swap;
        swap(self, other);
        swap(&mut self.breakpoints, &mut other.breakpoints);
        self.snapshots.swap_named(&mut other.snapshots);
        swap(&mut self.snapshots_paused, &mut other.snapshots_paused);
        swap(&mut self.real_time, &mut other.real_time);
        swap(&mut self.window_size, &mut other.window_size);
        for (out, had) in [
            (&mut self.stdout, other.stdout_seen.saturating_sub(other.stdout.len() as u64)),
            (&mut self.stderr, other.stderr_seen.saturating_sub(other.stderr.len() as u64)),
        ] {
            out.drain(..out.len().min(had as usize));
        }
        let rows = std::mem::take(&mut self.clobber_notes);
        let new = rows.as_chunks::<4>().0.iter().filter(|row| other.clobber_noted >> row[0] & 1 == 0);
        self.clobber_notes.extend(new.flatten());
        self.clobber_noted |= other.clobber_noted;
    }

    /// Restore everything `snap` holds except registers, memory, the heap,
    /// the call stack and the virtual files, which go back to the caller to
    /// apply the way their form needs.
    fn restore_from<R, M, H, F, V>(&mut self, snap: Snapshot<R, M, H, F, V>) -> (R, M, H, F, V) {
        self.halted = snap.halted;
        self.blocked = snap.blocked;
        self.exit_code = snap.exit_code;
        self.stdin = snap.stdin;
        self.stdin_segments = snap.stdin_segments;
        self.stdin_closed = snap.stdin_closed;
        self.open_files = snap.open_files;
        self.rand_state = snap.rand_state;
        self.term = snap.term;
        self.strtok_save = snap.strtok_save;
        self.callbacks = snap.callbacks;
        // Display counters follow the machine, so a host can trim its
        // transcript back to what the restored state had printed; the
        // output-flood budget deliberately does not, for the same reason
        // the step budget survives a restore.
        self.stdout_seen = snap.stdout_seen;
        self.stderr_seen = snap.stderr_seen;
        self.steps_taken = snap.steps_taken;
        self.last_program_pc = snap.last_program_pc;
        if let Some(call) = snap.call {
            self.last_call = call;
        }
        self.pending_sleep_ns = None;
        self.changed_regs.clear();
        self.changed_fprs.clear();
        (snap.regs, snap.mem, snap.heap, snap.frames, snap.vfs)
    }

    /// Restore a previously saved state by name. Returns `true` when a
    /// save existed and was applied.
    pub fn load_state(&mut self, name: &str) -> bool {
        let Some(saved) = self.snapshots.load_named(name) else {
            return false;
        };
        self.restore_saved(saved);
        true
    }

    fn restore_saved(&mut self, (snap, program): (SavedState, ProgramFacts)) {
        (self.regs, self.mem, self.heap, self.frames, self.vfs) = self.restore_from(snap);
        // The ring still holds frames recorded AFTER this save was taken,
        // so every one of them lies in the restored machine's future:
        // stepping back into one would move the program FORWARD past the
        // restore point. A restore ends the history, the same way an
        // unrecorded stretch does. Named saves survive `clear()`.
        self.snapshots.clear();
        // The abort message describes a run the restored state never took;
        // left in place it would resurface on the next run's result. The
        // step budget stays deliberately (see MAX_TOTAL_STEPS): clearing it
        // here would let a save/restore loop hop past the runaway wall.
        self.abort_message = None;
        // Another program may have been loaded since the save.
        ProgramFacts {
            text_end: self.text_end,
            symbols: self.symbols,
            trampoline_base: self.trampoline_base,
            trampoline_names: self.trampoline_names,
            clobber_noted: self.clobber_noted,
        } = program;
    }

    /// Delete a named save. Returns `true` when a save existed.
    pub fn delete_state(&mut self, name: &str) -> bool {
        self.snapshots.remove_named(name)
    }

    /// Sorted list of every save-state name currently held.
    pub fn state_names(&self) -> Vec<String> {
        self.snapshots.named_keys()
    }

    /// Restore the CPU to the state it was in before the most recent
    /// step. Returns a `StepOutcome` reflecting the restored state so
    /// the caller can react (e.g. flip out of the waiting-for-input
    /// mode if the restored state pre-dates the scanf stall).
    pub fn step_back(&mut self) -> StepOutcome {
        let Some(snap) = self.snapshots.pop() else {
            return if self.halted {
                match self.exit_code {
                    Some(code) => StepOutcome::Exited(code),
                    None => StepOutcome::Halted,
                }
            } else if self.blocked {
                StepOutcome::WaitingForInput
            } else {
                StepOutcome::Advance
            };
        };
        // Put back the count the step started from, bulk charge and sleep
        // refund included, and drop any abort recorded after it; otherwise a
        // step taken right after backing off the step ceiling would re-halt
        // reporting a runaway loop for an instruction that never executed.
        // Bounded: each backward step refunds what its forward step charged,
        // and the ring holds at most its capacity.
        self.steps_total = snap.steps_total;
        let (regs, mem, heap, frames, files) = self.restore_from(*snap);
        self.regs.undo(regs);
        self.mem.undo(mem);
        self.heap.undo(heap);
        self.frames.undo(frames);
        files.undo(&mut self.vfs);
        self.abort_message = None;
        if self.halted {
            match self.exit_code {
                Some(code) => StepOutcome::Exited(code),
                None => StepOutcome::Halted,
            }
        } else if self.blocked {
            StepOutcome::WaitingForInput
        } else {
            StepOutcome::Advance
        }
    }

    /// Indices of registers that changed during the last step.
    pub fn changed_registers(&self) -> &[u8] {
        &self.changed_regs
    }

    /// Indices of FP registers (v0-v31, any bit of the 128) that changed
    /// during the last step.
    pub fn changed_fp_registers(&self) -> &[u8] {
        &self.changed_fprs
    }

    /// Whether the CPU has halted (SVC executed).
    pub fn is_halted(&self) -> bool {
        self.halted
    }
}
