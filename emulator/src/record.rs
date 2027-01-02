//! The recording of a run: what every step of the program did, in one flat
//! array of numbers, for a page that draws the whole run beside the code. It
//! is made on a machine of its own, so the one the student steps never moves.
//!
//! A step here is one instruction of the program. What runs between it and
//! the next one belongs to it: a library call's trampoline and stub to the
//! `bl`, the exit to main's `ret`, a read's second go to the read that waited.
//!
//! web/lib/emulator/recording.ts reads the array and copies the numbers below
//! by value (tests/wasm_codes.rs holds the copies to them).

use crate::cpu::{Cpu, MAX_HOST_WORK_PER_RUN};

/// Why a recording ends. `END_WALL` is one of the playground's own limits, on
/// instructions or on output, `END_TERMINAL` a program that takes the terminal
/// over, and `END_LIMIT` as far as the caller asked to look.
pub const END_EXITED: u32 = 1;
pub const END_FAULT: u32 = 2;
pub const END_WALL: u32 = 3;
pub const END_INPUT: u32 = 4;
pub const END_TERMINAL: u32 = 5;
pub const END_LIMIT: u32 = 6;

/// The array's parts, in order: the header (`Recorder::numbers`); the 64
/// registers as the first recorded step found them (x0 to x30, sp, v0 to v31,
/// four words each); the old and the new value of each register written;
/// `STEP_FIELDS` columns with a word for each step; which register each of
/// those writes was to; three words for each run of written bytes; three for
/// each text; and the bytes.
pub const HEADER: usize = 16;
pub const STEP_FIELDS: usize = 10;

/// What is kept of one step's writes to memory, and of one text. The lengths
/// beside them are the true ones: a memset writes megabytes in one step, and
/// a qsort makes thousands of runs, whose count is kept.
pub const MAX_RUNS: usize = 16;
pub const MAX_RUN_BYTES: usize = 64;
pub const MAX_TEXT_BYTES: usize = 256;

#[derive(Default)]
pub struct Recorder {
    /// Steps of the machine so far, one that a wall stopped included.
    ran: u32,
    /// Steps of the program so far, recorded or not.
    total: u32,
    /// Whether the step that is on is recorded, whether it has run code that is
    /// not the program's, and whether the machine stands at a read in it.
    keeps: bool,
    called: bool,
    waits: bool,
    /// The registers it has written, and what each held before it (x and sp,
    /// then v).
    written: u64,
    before: [[u128; 32]; 2],
    /// The first recorded step's number, and the registers and flags it found.
    first_step: u32,
    first: Vec<u32>,
    first_flags: u32,
    /// Line, pc, `ran` and call depth where the step begins; the flags after
    /// it; how many writes, runs and texts there are up to its end; how many of
    /// its runs are not kept; and `called`.
    steps: Vec<[u32; STEP_FIELDS]>,
    values: Vec<u32>,
    registers: Vec<u32>,
    /// Address, length, and where in `bytes` what is kept of it starts, which
    /// `close` fills in: a later part of a library call may write there again.
    /// `first_run` is the first one of the step that is on.
    runs: Vec<[u32; 3]>,
    first_run: usize,
    /// 1 for stdout or 2 for stderr, length, and where in `bytes` it starts.
    texts: Vec<u32>,
    bytes: Vec<u8>,
}

fn push_words(out: &mut Vec<u32>, value: u128) {
    out.extend((0..4).map(|i| (value >> (32 * i)) as u32));
}

impl Recorder {
    /// Go on for `budget` steps of the machine, and record `room` steps of the
    /// program from number `skip` on. The answer is why the run ended, or None
    /// when only the budget did. Past the last recorded step it counts on, to
    /// `limit` steps of the machine; it meets that between two steps of the
    /// program, so it can go on from there with a greater one.
    pub fn record(
        &mut self,
        cpu: &mut Cpu,
        line_map: &[u32],
        (skip, room): (u32, u32),
        budget: u32,
        limit: u32,
    ) -> Option<u32> {
        // Nobody steps this machine back, and a step's writes would go to the
        // frame it keeps for that.
        cpu.snapshots_paused = true;
        let work = cpu.mem.host_work();
        for _ in 0..budget {
            let pc = cpu.regs.read_pc();
            let inside = cpu.in_program(pc);
            let begins = inside && !self.waits;
            let end = match &cpu.abort_message {
                _ if cpu.is_blocked() => END_INPUT,
                None if cpu.is_halted() => END_EXITED,
                Some(_) if cpu.at_wall() => END_WALL,
                Some(_) => END_FAULT,
                None if cpu.term.raw_mode => END_TERMINAL,
                None if begins && self.ran >= limit => END_LIMIT,
                None => 0,
            };
            if begins || end != 0 {
                self.close(cpu);
            }
            if end != 0 {
                return Some(end);
            }
            if begins {
                self.keeps = self.total >= skip && self.total - skip < room;
                self.total += 1;
                if self.keeps {
                    self.begin(cpu, line_map, pc);
                }
            }
            self.called |= !inside;
            self.step(cpu);
            // One library call can walk megabytes, as `Cpu::run_until` says.
            if cpu.mem.host_work().saturating_sub(work) >= MAX_HOST_WORK_PER_RUN {
                break;
            }
        }
        None
    }

    fn begin(&mut self, cpu: &Cpu, line_map: &[u32], pc: u64) {
        if self.steps.is_empty() {
            self.first_step = self.total - 1;
            for register in 0..64 {
                push_words(&mut self.first, cpu.regs.before_and_now(register)[1]);
            }
            self.first_flags = cpu.regs.nzcv.pack().into();
        }
        let line = crate::line_at(line_map, pc).unwrap_or(0);
        self.steps.push([line, pc as u32, self.ran, cpu.call_stack().depth() as u32, 0, 0, 0, 0, 0, 0]);
        self.called = false;
        self.written = 0;
        self.first_run = self.runs.len();
    }

    /// One step of the machine, and what it did as part of the step that is on.
    fn step(&mut self, cpu: &mut Cpu) {
        // Nobody shows this machine's console.
        cpu.clear_console();
        let taken = cpu.steps_taken();
        // Every failure is a halt, which the next look at the machine reads.
        let _ = cpu.step();
        self.ran += 1;
        self.waits = cpu.is_blocked();
        // A wall stops the machine before the instruction does anything.
        if !self.keeps || cpu.steps_taken() == taken {
            return;
        }
        let mut fresh = cpu.regs.written() & !self.written;
        self.written |= fresh;
        while fresh != 0 {
            let register = fresh.trailing_zeros() as usize;
            fresh &= fresh - 1;
            self.before[register >> 5 & 1][register & 31] = cpu.regs.before_and_now(register)[0];
        }
        for &(addr, len) in cpu.mem.step_writes() {
            let (run, mine) = ([addr as u32, len as u32, 0], &self.runs[self.first_run..]);
            if mine.contains(&run) {
                continue;
            }
            if mine.len() < MAX_RUNS {
                self.runs.push(run);
            } else if let Some(step) = self.steps.last_mut() {
                step[8] += 1;
            }
        }
        for (stream, text) in [(1, &cpu.stdout), (2, &cpu.stderr)] {
            if !text.is_empty() {
                self.texts.extend([stream, text.len() as u32, self.bytes.len() as u32]);
                self.bytes.extend(text.iter().take(MAX_TEXT_BYTES));
            }
        }
    }

    /// The step that is on is over: its registers hold what it left in them. A
    /// library call overwrites 51, so where one ran only the changes are kept.
    fn close(&mut self, cpu: &Cpu) {
        if !std::mem::take(&mut self.keeps) {
            return;
        }
        for register in 0..64 {
            let [_, now] = cpu.regs.before_and_now(register);
            let before = self.before[register >> 5 & 1][register & 31];
            if self.written >> register & 1 != 0 && !(self.called && before == now) {
                self.registers.push(register as u32);
                push_words(&mut self.values, before);
                push_words(&mut self.values, now);
            }
        }
        for [addr, len, at] in &mut self.runs[self.first_run..] {
            *at = self.bytes.len() as u32;
            let kept = MAX_RUN_BYTES.min(*len as usize);
            self.bytes.extend(cpu.mem.read_bytes((*addr).into(), kept).unwrap_or_default());
        }
        if let Some(step) = self.steps.last_mut() {
            step[4] = cpu.regs.nzcv.pack().into();
            step[5] = self.registers.len() as u32;
            step[6] = self.runs.len() as u32;
            step[7] = self.texts.len() as u32 / 3;
            step[9] = self.called.into();
        }
    }

    /// The recording so far as the array the constants above describe. `line`
    /// is the editor line the run stands at, or the one its fault names.
    pub fn numbers(&self, cpu: &Cpu, end: u32, line: u32) -> Vec<u32> {
        let message = cpu.abort_message.as_deref().unwrap_or("").as_bytes();
        let code = cpu.exit_code();
        let mut out = vec![
            end,
            self.steps.len() as u32,
            self.total,
            self.ran,
            cpu.regs.read_pc() as u32,
            line,
            code.is_some().into(),
            code.unwrap_or(0) as u32,
            self.first.len() as u32,
            self.first_flags,
            self.registers.len() as u32,
            self.runs.len() as u32 * 3,
            self.texts.len() as u32,
            self.bytes.len() as u32,
            message.len() as u32,
            self.first_step,
        ];
        out.extend(&self.first);
        out.extend(&self.values);
        for field in 0..STEP_FIELDS {
            out.extend(self.steps.iter().map(|step| step[field]));
        }
        out.extend(&self.registers);
        out.extend(self.runs.iter().flatten());
        out.extend(&self.texts);
        for four in [&self.bytes, message].concat().chunks(4) {
            out.push(four.iter().rev().fold(0, |word, &byte| word << 8 | u32::from(byte)));
        }
        out
    }
}
