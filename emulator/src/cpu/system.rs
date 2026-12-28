//! What the program sees of the operating system: the stdin queue and
//! its echo, stdout and stderr, uploaded files, syscall and library-call
//! dispatch, sleeps, and the caller-saved clobber after a library call.

use super::*;

impl Cpu {
    /// Echo the cooked-tty lines a read just consumed. `before` is
    /// `stdin.len()` captured ahead of the dispatch, so the difference is
    /// exactly what the read took.
    ///
    /// The rule is whole-segment-at-first-touch: the moment a read takes
    /// the FIRST byte of an interactive run, the run's whole text goes to
    /// stdout. A submitted line then lands as one typed line ("Enter score
    /// 1: 10\n"), and the trailing "\n" a later scanf skips does not print
    /// itself a second time. A line also shows when the call read it and
    /// waits for more, as `%d\n` does: a terminal shows it as it is typed.
    /// Raw mode echoes nothing: a termios program paints its own screen and
    /// would fight the echo for the cursor.
    pub(super) fn echo_consumed_stdin(&mut self, before: usize) {
        let mut left = before.saturating_sub(self.stdin.len());
        for segment in &mut self.stdin_segments {
            // A call that waits for more has read every line typed so far.
            if left == 0 && !self.blocked {
                break;
            }
            let first_touch = segment.consumed == 0;
            if first_touch && segment.interactive && !segment.echoed && !self.term.raw_mode {
                segment.echoed = true;
                self.stdout.extend_from_slice(&segment.bytes);
            }
            let taken = left.min(segment.bytes.len() - segment.consumed);
            segment.consumed += taken;
            left -= taken;
        }
        while self.stdin_segments.front().is_some_and(|run| run.consumed == run.bytes.len()) {
            self.stdin_segments.pop_front();
        }
    }

    /// A libc routine read through an address no section covers. On the
    /// servers the program dies with a segmentation fault, and when x0 holds
    /// that address the usual cause is an `ldr x0, =fmt` left out before
    /// `bl printf`, so the message says so. A pointer that is near something of
    /// the program's (a local array nothing has filled, the end of the data)
    /// and any other than x0 keep the plain memory-fault text, which says that.
    pub(super) fn libc_read_fault(&self, pc: u64, address: u64) -> EmuError {
        match self.host_call_name(pc) {
            Some(call) if self.regs.read_gpr(0, true) == address && crate::errors::why_unmapped(address).is_none() => EmuError::RuntimeError {
                message: format!(
                    "Segmentation fault\n{call} reads memory at x0, but x0 holds 0x{address:x}, \
                     not an address: put `ldr x0, =fmt` right before `bl {call}`, where fmt is \
                     the label on the string it needs"
                ),
            },
            _ => EmuError::MemoryFault { address, access: MemAccess::Read },
        }
    }

    /// One note per register a library call overwrote that the step used
    /// while it still held the call's leftovers. `pc` and `lr` are from
    /// before the step, so a library function reading a stale argument
    /// names its own `bl` as the reader.
    pub(super) fn note_clobbered_reads(&mut self, pc: u64, lr: u64) {
        let reads = self.regs.take_clobbered_reads();
        if reads.is_empty() {
            return;
        }
        let (read_by, read_pc) = if pc == MAIN_RETURN_ADDR {
            (READ_BY_MAIN_RETURN, pc)
        } else if self.host.contains_address(pc) {
            (READ_BY_CALL, self.host.call_site(pc, lr))
        } else {
            (READ_BY_INSTRUCTION, pc)
        };
        let mut read = u64::from(reads.x) | (u64::from(reads.d) << 32);
        if read_by == READ_BY_INSTRUCTION {
            read = self.drop_passive_reads(pc, read);
        }
        for code in 0..64u8 {
            if (read >> code) & 1 == 0 {
                continue;
            }
            let origin = self.regs.clobber_origin(code);
            let noted = 1u64 << origin.register;
            if self.clobber_noted & noted != 0 {
                continue;
            }
            self.clobber_noted |= noted;
            // A copied value is noted at the copy: that is the read the
            // program wrote, of the register the call overwrote.
            let row = if origin.copied_at != 0 {
                [origin.register.into(), READ_BY_INSTRUCTION, origin.call_pc, origin.copied_at]
            } else {
                // Every address the loader hands out fits in 32 bits.
                [origin.register.into(), read_by, origin.call_pc, read_pc as u32]
            };
            self.clobber_notes.extend_from_slice(&row);
        }
    }

    /// Take out of `read` what the instruction at `pc` read without using
    /// the value: the data of a store (memory is not tracked, so a register
    /// saved and restored around a call earns nothing), and the source of a
    /// register copy, whose leftovers move on to the destination instead.
    fn drop_passive_reads(&mut self, pc: u64, read: u64) -> u64 {
        let Some(instr) = self.mem.read_u32(pc).ok().and_then(|w| decoder::decode(w).ok()) else {
            return read;
        };
        match passive_read(&instr) {
            PassiveRead::Stored(data) => read & !data,
            PassiveRead::Copied { from, to } if (read >> from) & 1 != 0 => {
                self.regs.carry_clobber(from, to, pc as u32);
                read & !(1u64 << from)
            }
            _ => read,
        }
    }

    /// The notes recorded since the last take, four words each: the
    /// register (`xN` is N, the flags 31, `dN` is 32 + N), what read it
    /// (`READ_BY_*`), the `bl` of the call that overwrote it, and the pc
    /// that read it (a reading library call's `bl`).
    pub fn take_clobber_notes(&mut self) -> Vec<u32> {
        std::mem::take(&mut self.clobber_notes)
    }

    /// What a real library call leaves behind, applied as the call returns
    /// (see `RegisterFile::clobber_caller_saved`): every caller-saved
    /// register but the one `returns` names.
    fn clobber_after_call(&mut self, stub_pc: u64, returns: Returns) {
        let lr = self.regs.read_gpr(30, true);
        // The call's reads of its arguments are noted against the calls
        // that left them, before this one replaces every origin.
        self.note_clobbered_reads(stub_pc, lr);
        self.regs.clobber_caller_saved(
            returns == Returns::X0,
            returns == Returns::D0,
            HostTable::bl_before(lr),
        );
    }

    /// Push bytes onto the stdin buffer. Clears the `blocked` flag so a
    /// paused scanf/read can resume on the next step. Nothing echoes:
    /// this is the redirect-a-file path (a fixture, a scripted terminal
    /// drive, the exercise checker), and a redirect prints nothing.
    pub fn push_stdin(&mut self, bytes: &[u8]) {
        self.queue_stdin(bytes, false);
    }

    /// Push bytes a student typed at a prompt. Same queue, but the run is
    /// marked interactive: the first read that touches it echoes the whole
    /// line to stdout, the way a cooked-mode terminal echoes a keystroke.
    pub fn push_stdin_interactive(&mut self, bytes: &[u8]) {
        self.queue_stdin(bytes, true);
    }

    /// Shared tail of the two push entry points. An empty push records no
    /// segment: it queues nothing, and a segment per empty push would
    /// grow the list (and every snapshot frame) without bound.
    fn queue_stdin(&mut self, bytes: &[u8], interactive: bool) {
        self.stdin.extend_from_slice(bytes);
        if !bytes.is_empty() {
            let segment = StdinSegment { bytes: bytes.to_vec(), consumed: 0, interactive, echoed: false };
            self.give_frames(Some(&segment));
            self.stdin_segments.push_back(segment);
        }
        self.blocked = false;
    }

    /// Give input that has just come, or its end (`None`), to the step-back
    /// frames too: a step back undoes what the program did, never what the
    /// student sent. Past the ring's side budget the next step would end the
    /// history, so it ends here, before the frames hold a large paste each.
    fn give_frames(&mut self, input: Option<&StdinSegment>) {
        if self.snapshot_side_bytes_exceeded() {
            self.snapshots.clear();
        }
        for frame in self.snapshots.frames_mut() {
            if let Some(segment) = input {
                frame.stdin.extend_from_slice(&segment.bytes);
                frame.stdin_segments.push_back(segment.clone());
            } else {
                frame.stdin_closed = true;
            }
        }
    }

    /// Signal end-of-input (ctrl-d / a redirected file fully queued).
    /// A blocked read resumes and sees EOF; the canonical
    /// read-until-EOF loop can finally terminate.
    pub fn close_stdin(&mut self) {
        // Input closed before the first step is a file (a redirect);
        // ctrl-d comes later and leaves the console a terminal.
        if self.steps_total == 0 && self.refund_steps_total == 0 {
            self.term.stdin_is_file = true;
        }
        self.stdin_closed = true;
        self.give_frames(None);
        self.blocked = false;
    }

    /// Drain accumulated stdout as a byte vector, clearing the buffer.
    pub fn take_stdout(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.stdout)
    }

    /// Drain accumulated stderr as a byte vector, clearing the buffer.
    pub fn take_stderr(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.stderr)
    }

    /// Bytes ever appended to stdout, echoed input included. Restored by
    /// step-back and by a named load, so a host that tracks how much of
    /// each stream it has displayed can unprint what a rolled-back step
    /// wrote. Never a budget: the output wall keeps its own total.
    pub fn stdout_seen(&self) -> u64 {
        self.stdout_seen
    }

    /// Bytes ever appended to stderr. See `stdout_seen`.
    pub fn stderr_seen(&self) -> u64 {
        self.stderr_seen
    }

    /// Current exit code, if `exit` ran.
    pub fn exit_code(&self) -> Option<i64> {
        self.exit_code
    }

    /// Whether the CPU is paused waiting for stdin.
    pub fn is_blocked(&self) -> bool {
        self.blocked
    }

    /// Register a virtual file the VFS-backed syscalls can read from.
    /// Enforces the same walls as the syscall path (per-file, whole-VFS,
    /// file count) so an upload cannot bypass what `write` refuses; the
    /// web layer pre-checks with matching caps, so a `false` here means a
    /// caller skipped its own guard. Returns whether the file was stored.
    pub fn upload_vfs_file(&mut self, path: String, data: Vec<u8>) -> bool {
        use crate::hosted::syscalls::{
            MAX_VFS_FILES, MAX_VFS_FILE_BYTES, MAX_VFS_TOTAL_BYTES,
        };
        if data.len() > MAX_VFS_FILE_BYTES {
            return false;
        }
        let replaced = self.vfs.get(&path).map_or(0, Vec::len);
        let total: usize = self.vfs.values().map(Vec::len).sum();
        if total - replaced + data.len() > MAX_VFS_TOTAL_BYTES {
            return false;
        }
        if !self.vfs.contains_key(&path) && self.vfs.len() >= MAX_VFS_FILES {
            return false;
        }
        self.note_from_outside(&path);
        self.vfs.insert(path, data);
        true
    }

    /// Remove a virtual file; whether there was one.
    pub fn delete_vfs_file(&mut self, path: &str) -> bool {
        self.note_from_outside(path);
        self.vfs.remove(path).is_some()
    }

    /// An upload or a removal between two steps goes into the last step's
    /// log, whole: stepping back over that step undoes both.
    fn note_from_outside(&mut self, path: &str) {
        let Some(frame) = self.snapshots.newest_mut() else { return };
        frame.vfs.note(&self.vfs, path, 0, usize::MAX);
        if frame.vfs.held() > super::MAX_SNAPSHOT_SIDE_BYTES {
            self.snapshots.clear();
        }
    }

    /// What a libc stub or a syscall may touch, borrowed from this machine.
    /// `record_call` lends printf or scanf the call card's record.
    pub(crate) fn host_context(&mut self, record_call: bool) -> HostContext<'_> {
        HostContext {
            regs: &mut self.regs,
            mem: &mut self.mem,
            stdout: &mut self.stdout,
            stderr: &mut self.stderr,
            stdin: &mut self.stdin,
            stdin_closed: self.stdin_closed,
            vfs: &mut self.vfs,
            file_log: &mut self.file_log,
            open_files: &mut self.open_files,
            rand_state: &mut self.rand_state,
            term: &mut self.term,
            // Only while the ring is paused: a step it records never sees the
            // pane's size, so Back then forward over the ioctl answers alike.
            window_size: self.window_size.filter(|_| self.snapshots_paused),
            heap: &mut self.heap,
            strtok_save: &mut self.strtok_save,
            callbacks: &mut self.callbacks,
            call: record_call.then_some(&mut self.call_scratch),
        }
    }

    /// Dispatch a Linux syscall (`svc #0` with x8 != 0). Applies the
    /// appropriate outcome to `blocked`/`exit_code` and leaves PC for the
    /// caller to advance.
    pub(super) fn dispatch_syscall(&mut self, number: u64) -> Result<(), EmuError> {
        let outcome = crate::hosted::syscalls::dispatch(number, &mut self.host_context(false))?;
        match outcome {
            // No syscall calls into the program, so Call never arrives here.
            HostOutcome::Continue | HostOutcome::Call(_) => {}
            HostOutcome::NeedInput => self.blocked = true,
            HostOutcome::Sleep(ns) => self.apply_sleep(ns),
            HostOutcome::Exited(code) => {
                self.exit_code = Some(code);
                self.halted = true;
            }
        }
        Ok(())
    }

    /// Honor a nanosleep: advance the virtual clock, credit the pacing
    /// budgets (a sleeping program earns back steps and output bytes at
    /// the documented real-time rates), and flag the pause so the run
    /// loop hands control back to the runner.
    pub(super) fn apply_sleep(&mut self, ns: u64) {
        let ns = ns.min(MAX_SLEEP_NS);
        self.term.virtual_ns = self.term.virtual_ns.saturating_add(ns);
        // Refunds stop at the lifetime cap so a runner that skips the
        // real pauses (a batch fixture run) cannot mint budget forever.
        // A real-time host gets the four-hour caps, and each refund is
        // charged only what it credits: a sleep into a full budget is free.
        let (step_cap, byte_cap, spent_steps, spent_bytes) = if self.real_time {
            (REAL_TIME_REFUND_STEPS, REAL_TIME_REFUND_OUTPUT_BYTES, self.steps_total, self.output_total)
        } else {
            (MAX_REFUND_STEPS, MAX_REFUND_OUTPUT_BYTES, u64::MAX, u64::MAX)
        };
        let step_refund = (ns / SLEEP_STEP_REFUND_NS_PER_STEP)
            .min(step_cap.saturating_sub(self.refund_steps_total))
            .min(spent_steps);
        self.refund_steps_total += step_refund;
        self.steps_total = self.steps_total.saturating_sub(step_refund);
        if step_refund > 0 {
            let byte_refund = (ns / SLEEP_OUTPUT_REFUND_NS_PER_BYTE)
                .min(byte_cap.saturating_sub(self.refund_output_total))
                .min(spent_bytes);
            self.refund_output_total += byte_refund;
            self.output_total = self.output_total.saturating_sub(byte_refund);
        }
        self.pending_sleep_ns = Some(ns);
    }

    /// Consume the pause the last nanosleep requested, if any. The
    /// runner calls this once per run result and waits the pause out in
    /// real time; batch runners simply ignore it.
    pub fn take_pending_sleep_ns(&mut self) -> Option<u64> {
        self.pending_sleep_ns.take()
    }

    /// Make the printf or scanf call this step ran the last call, stamped
    /// with the step and the branch that reached it. The step's frame keeps
    /// the one it replaced, so Back brings that card back.
    fn keep_call(&mut self, kind: u8, failed: bool) {
        // From a copy: the accessors would count these reads as the
        // program using a register an earlier call overwrote.
        let regs = self.regs.snapshot();
        let call = &mut self.call_scratch;
        call.kind = kind;
        call.step = self.steps_taken;
        call.call_pc = self.last_program_pc;
        call.result = regs[0];
        call.failed = failed;
        // A scanf that faulted stopped at the conversion it was storing;
        // printf words its own stopped rows.
        if let Some(row) = call.current().filter(|_| failed && kind == crate::hosted::CALL_SCANF) {
            row.code = crate::hosted::CALL_STOPPED;
        }
        let old = std::mem::replace(&mut self.last_call, std::mem::take(&mut self.call_scratch));
        match self.snapshots.newest_mut() {
            Some(frame) => frame.call = Some(old),
            None => self.call_scratch = old,
        }
    }

    /// Dispatch a host-stub entry point at `pc` and apply its outcome to
    /// pc, `blocked`, `exit_code` and the call stack.
    pub(super) fn dispatch_host_stub(&mut self, pc: u64) -> Result<(), EmuError> {
        // A copy of the row, so the stub can borrow the rest of the machine.
        let stub = self.host.stub_at(pc).expect("dispatch_host_stub called with non-host pc");
        // qsort's comparator returns to the stub it was called from.
        self.callbacks.stub_pc = pc;
        self.call_scratch.began = false;
        let outcome = (stub.func)(&mut self.host_context(stub.card != 0));
        // A call waiting on input runs again from the start once it comes.
        if self.call_scratch.began && !matches!(outcome, Ok(HostOutcome::NeedInput)) {
            self.keep_call(stub.card, outcome.is_err());
        }
        let outcome = outcome?;
        match outcome {
            HostOutcome::Continue => {
                self.clobber_after_call(pc, stub.returns);
                // Return to caller: pc = lr.
                let lr = self.regs.read_gpr(30, true);
                self.regs.write_pc(lr);
            }
            HostOutcome::NeedInput => {
                // Stay at the stub address so re-entry dispatches the same
                // function when stdin arrives.
                self.blocked = true;
            }
            HostOutcome::Sleep(ns) => {
                // usleep: the pause, then a return to the caller like Continue.
                self.apply_sleep(ns);
                self.clobber_after_call(pc, stub.returns);
                let lr = self.regs.read_gpr(30, true);
                self.regs.write_pc(lr);
            }
            HostOutcome::Exited(code) => {
                self.exit_code = Some(code);
                self.halted = true;
            }
            // Into the program's comparator, arguments and link register
            // already set: the call is not over, so nothing is clobbered.
            HostOutcome::Call(target) => {
                self.regs.write_pc(target);
                if self.in_program(target) {
                    let log = self.snapshots.newest_mut().map(|frame| &mut frame.frames);
                    self.frames.on_runtime_call(pc, target, &self.regs.snapshot(), log);
                }
            }
        }
        // A library function a tail call (`b printf`) reached returns for
        // the function that made it, named by the program's last instruction.
        // shortcut: after qsort or bsearch ran the comparator that is the
        // comparator's ret, not the b; take the call site once stub entries record it.
        if matches!(outcome, HostOutcome::Continue | HostOutcome::Sleep(_)) {
            self.track_return(self.last_program_pc, self.regs.read_pc(), true);
        }
        Ok(())
    }

    /// Clear accumulated stdout and stderr without resetting the rest of
    /// the CPU (so the user's "clear console" button can wipe scrollback
    /// without restarting the program).
    pub fn clear_console(&mut self) {
        self.stdout.clear();
        self.stderr.clear();
    }
}
