//! Limits that keep a runaway program from hanging or filling the tab: an
//! endless loop stops at the step ceiling and runaway memory use stops at
//! the page cap, each with a plain message in `error`, never a silent stop
//! or a panic. A normal program never gets near either limit.
//!
//! The limits live in the emulator, so they hold however the program
//! arrived (typed, opened from a share link, or uploaded).

use aarch64_emulator::cpu::{
    output_ceiling_message, step_ceiling_message, Cpu, MAX_SNAPSHOT_SIDE_BYTES, MAX_TOTAL_STEPS,
    MEMORY_CAP_MESSAGE, REAL_TIME_REFUND_OUTPUT_BYTES, REAL_TIME_REFUND_STEPS,
};
use aarch64_emulator::frames::layout::frame_layout;
use aarch64_emulator::frames::tree::MAX_TREE_NODES;
use aarch64_emulator::frames::{frame_view, MAX_ACTIVATIONS, MAX_DRAWN};
use aarch64_emulator::frontend::pipeline::assemble_hosted;
use aarch64_emulator::hosted::syscalls::MAX_OPEN_FILES;
use aarch64_emulator::memory::MAX_MAPPED_PAGES;

// Hand-encoded instructions, matching the convention in the cpu / hosted
// integration tests (authored here, not copied from any course material).

/// MOVZ Xd, #imm16, LSL #(hw*16).
fn movz(rd: u8, imm16: u16, hw: u8) -> u32 {
    0xD280_0000 | ((hw as u32) << 21) | ((imm16 as u32) << 5) | (rd as u32)
}

/// SUBS Xd, Xn, #imm12.
fn subs_imm(rd: u8, rn: u8, imm12: u16) -> u32 {
    0xF100_0000 | ((imm12 as u32) << 10) | ((rn as u32) << 5) | (rd as u32)
}

/// B.cond with a branch offset measured in instructions.
fn b_cond(cond: u8, offset_instr: i32) -> u32 {
    let imm19 = ((offset_instr as u32) & 0x7FFFF) << 5;
    0x5400_0000 | imm19 | (cond as u32)
}

/// SVC #imm16.
fn svc(imm16: u16) -> u32 {
    0xD400_0001 | ((imm16 as u32) << 5)
}

// Runs the real ~10M-step ceiling (~60 s in a debug build), too slow for a
// plain `cargo test`. The quick check that the ceiling fires exactly at
// MAX_TOTAL_STEPS is `step_ceiling_aborts_calmly_with_message` in the cpu
// unit tests.
#[test]
#[ignore = "runs the real ~10M-step wall (~60s); run with --ignored"]
fn runaway_loop_aborts_calmly_within_the_step_ceiling() {
    let mut cpu = Cpu::new();
    // `b .` branches to itself forever. The budget sits just above the
    // ceiling so the ceiling, not the budget, is what stops it.
    cpu.load_program(&[0x1400_0000]);
    let r = cpu.run_until_break(MAX_TOTAL_STEPS as u32 + 16).unwrap();

    assert!(r.halted, "a runaway loop must halt at the ceiling");
    assert_eq!(
        r.error,
        Some(step_ceiling_message()),
        "the abort must carry the calm step-ceiling message"
    );
    assert!(
        r.steps_executed as u64 <= MAX_TOTAL_STEPS + 2,
        "the wall must stop the loop at ~MAX_TOTAL_STEPS, got {}",
        r.steps_executed
    );
}

#[test]
fn memory_bomb_aborts_calmly_within_the_page_cap() {
    let mut cpu = Cpu::new();
    // Fill almost the whole page budget up front. `map_page` does not push a
    // step-back snapshot, so this reaches the near-cap condition without the
    // ring cloning ~1000 pages per step; the store loop below then needs only
    // a handful of new-page writes to walk across the cap.
    let baseline = cpu.mem.mapped_page_count();
    let filler_base = 0x1000_0000u64;
    // Four pages of headroom: enough for the store loop to walk across the
    // cap, few enough that the run stays fast.
    for i in 0..(MAX_MAPPED_PAGES - baseline - 4) {
        cpu.mem.map_page(filler_base + (i as u64) * 4096);
    }

    // x0 = the heap's base; loop: str w1,[x0]; x0 += 4096; b loop. Each store
    // maps a fresh page, so the loop walks straight into the cap and the
    // store that would map one page too many aborts calmly.
    cpu.load_program(&[
        movz(0, 0x0090, 1), // movz x0, #0x90, lsl #16    -> x0 = 0x0090_0000
        0xB900_0001,        // str  w1, [x0]              -> maps the page at x0
        0x9140_0400,        // add  x0, x0, #1, lsl #12   -> x0 += 4096
        0x17FF_FFFE,        // b    -2                    -> back to the store
    ]);
    let r = cpu.run_until_break(1_000_000).unwrap();

    assert!(r.halted, "a memory bomb must halt at the cap");
    assert_eq!(
        r.error.as_deref(),
        Some(MEMORY_CAP_MESSAGE),
        "the abort must carry the calm memory-cap message"
    );
    assert!(
        cpu.mem.mapped_page_count() <= MAX_MAPPED_PAGES,
        "the cap must hold: {} pages mapped",
        cpu.mem.mapped_page_count()
    );
}

/// Assemble hosted source and load it, the way the playground does.
fn load(src: &str) -> Cpu {
    let mut cpu = Cpu::new();
    let image =
        assemble_hosted(src, &cpu.host).unwrap_or_else(|e| panic!("assembly failed: {e}"));
    cpu.load_linked_image(&image).expect("load failed");
    cpu
}

/// Twelve fills of a 64 KiB buffer through the `memset` stub. The buffer
/// is mapped after the first pass, so the page cap never sees this work.
const BUFFER_FILL_LOOP: &str = r#"
        .bss
buf:    .skip 65536
        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        stp     x19, x20, [sp, -16]!
        mov     w19, 12
fill:
        ldr     x0, =buf
        mov     x1, 0
        movz    x2, 0x1, lsl 16
        bl      memset
        subs    w19, w19, 1
        b.ne    fill
        mov     w0, 0
        ldp     x19, x20, [sp], 16
        ldp     x29, x30, [sp], 16
        ret
"#;

#[test]
fn a_buffer_filling_loop_keeps_the_dirty_log_bounded() {
    // The dirty log recorded one entry per byte and every snapshot frame
    // copied the whole log, so this loop cost 0.4 s and 12 MB of pure
    // bookkeeping at twelve iterations, and died on a 417 MB allocation at
    // eight hundred. Sequential writes now coalesce into one range.
    let mut cpu = load(BUFFER_FILL_LOOP);
    let r = cpu.run_until_break(1_000_000).expect("run");
    assert!(r.halted, "the fill loop finishes on its own");
    assert!(r.error.is_none(), "no wall is tripped, got {:?}", r.error);
    let dirty = cpu.mem.take_dirty();
    assert!(
        dirty.len() < 64,
        "a 786 KB fill must not record 786k ranges, got {}",
        dirty.len()
    );
}

#[test]
fn large_files_cost_a_step_nothing_and_step_back_puts_back_what_it_changed() {
    // Copying the files into every step-back frame took 51 s for 100k steps
    // beside a 1 MiB file, against 73 ms with none. A frame holds only what
    // its step changed, so step-back works beside any file.
    let src = r#"
        .data
path:   .string "data.bin"
        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     w9, 34464
wait:
        subs    w9, w9, 1
        b.ne    wait
        mov     x0, -100
        ldr     x1, =path
        mov     x2, 513
        mov     x8, 56
        svc     0
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;
    let ran = |size: usize| {
        let mut cpu = load(src);
        assert!(cpu.upload_vfs_file("data.bin".into(), vec![7u8; size]));
        let started = std::time::Instant::now();
        while !cpu.vfs["data.bin"].is_empty() {
            cpu.step().expect("step");
        }
        (cpu, started.elapsed())
    };
    let (mut small, _) = ran(MAX_SNAPSHOT_SIDE_BYTES);
    small.step_back();
    assert_eq!(small.vfs["data.bin"], vec![7u8; MAX_SNAPSHOT_SIDE_BYTES], "the emptied file is whole again");
    assert!(small.can_step_back());

    let (mut big, took) = ran(1024 * 1024);
    assert!(took < std::time::Duration::from_secs(5), "70k steps beside 1 MiB took {took:?}");
    assert!(!big.can_step_back(), "a step that wrote over more than the budget ends the history");
    big.step().expect("step");
    assert!(big.can_step_back(), "which starts again after it");
}

#[test]
fn an_open_loop_cannot_grow_the_descriptor_table() {
    // Re-opening one existing file left an fd entry per call, each holding
    // its own copy of the path: 200 opens of a 60 KiB path held 11 MiB,
    // cloned again into every snapshot frame. Past the wall openat answers
    // -24 (EMFILE) and the program keeps running.
    let src = r#"
        .data
path:   .string "log.txt"
fmt:    .string "%d\n"
        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        stp     x19, x20, [sp, -16]!
        mov     w19, 40
open_loop:
        mov     x0, 0
        ldr     x1, =path
        mov     x2, 64
        mov     x3, 0
        mov     x8, 56
        svc     0
        mov     w20, w0
        subs    w19, w19, 1
        b.ne    open_loop
        ldr     x0, =fmt
        mov     w1, w20
        bl      printf
        mov     w0, 0
        ldp     x19, x20, [sp], 16
        ldp     x29, x30, [sp], 16
        ret
"#;
    let mut cpu = load(src);
    let r = cpu.run_until_break(1_000_000).expect("run");
    assert!(r.halted, "an open loop must not hang");
    assert_eq!(
        cpu.open_files.len(),
        MAX_OPEN_FILES,
        "the descriptor table must stop at the wall"
    );
    let stdout = String::from_utf8_lossy(&cpu.take_stdout()).into_owned();
    assert_eq!(stdout, "-24\n", "a refused open reports EMFILE, not a halt");
}

// Spends the real ceiling on `memset` bytes (~160 MB of writes, minutes in
// a debug build), so it is ignored like the loop test above. The quick
// check is `bulk_stub_work_is_charged_against_the_step_budget` in the cpu
// unit tests.
#[test]
#[ignore = "spends the real ~10M-step ceiling on bulk bytes; run with --ignored"]
fn a_bulk_fill_loop_halts_calmly_at_the_step_ceiling() {
    // A `memset` over an ALREADY-MAPPED buffer never touches the page cap,
    // so before the bytes were charged this loop chose its own workload
    // per step and ran unbounded: 3608 steps moved 24.6 MB.
    let src = BUFFER_FILL_LOOP.replace("mov     w19, 12", "movz    w19, 0xFFFF");
    let mut cpu = load(&src);
    let error = loop {
        let r = cpu.run_until_break(1_000_000).expect("run");
        if r.halted {
            break r.error;
        }
    };
    assert_eq!(
        error,
        Some(step_ceiling_message()),
        "bulk stub work must reach the step wall and halt calmly"
    );
}

#[test]
fn normal_program_runs_to_halt_unaffected() {
    let mut cpu = Cpu::new();
    // A real counted loop: x0 = 5; while (x0 != 0) x0 -= 1; then halt. Tens
    // of steps (far below the ceiling), so it finishes on its own with no
    // abort message.
    cpu.load_program(&[
        movz(0, 5, 0),      // mov  x0, #5
        subs_imm(0, 0, 1),  // loop: subs x0, x0, #1
        b_cond(0b0001, -1), // b.ne loop
        svc(0),             // halt
    ]);
    let r = cpu.run_until_break(10_000).unwrap();

    assert!(r.halted, "a normal program halts on its own");
    assert!(
        r.error.is_none(),
        "a normal program produces no abort message, got {:?}",
        r.error
    );
    assert!(
        (r.steps_executed as u64) < MAX_TOTAL_STEPS,
        "a normal program runs well under the ceiling"
    );
    assert_eq!(cpu.regs.read_gpr(0, true), 0, "the loop ran to completion");
}



/// Real runaway recursion descends the full 8 MiB stack and halts with the
/// stack-overflow cause, never the memory-cap one: the floor sits well
/// under the page cap in page terms, which is the ordering this pins.
#[test]
fn runaway_recursion_halts_with_the_stack_overflow_cause() {
    let src = "
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        sub     sp, sp, 4080
        bl      main
";
    let mut cpu = load(src);
    let error = loop {
        let r = cpu.run_until_break(1_000_000).expect("run");
        if r.halted {
            break r.error;
        }
    };
    let msg = error.expect("runaway recursion must abort with a message");
    assert!(
        msg.contains("stack overflow"),
        "the cause must be the stack floor, not the page cap: {msg}"
    );
    assert!(msg.contains("recursion"), "the message names the usual cause: {msg}");
}

/// Recursion with 16-byte frames goes about 524,000 calls deep before the
/// stack floor: far past the call stack's cap. The stack keeps its cap and
/// counts the rest, the call tree, which takes every one of those calls,
/// keeps its own, the view still draws main and the innermost frames, and
/// the floor, the step ceiling and the page cap hold as before.
#[test]
fn recursion_past_the_call_stack_cap_stays_within_it() {
    let src = "
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        bl      main
";
    let mut cpu = Cpu::new();
    let image = assemble_hosted(src, &cpu.host).expect("assembles");
    cpu.load_linked_image(&image).expect("loads");
    let error = loop {
        let r = cpu.run_until_break(1_000_000).expect("run");
        assert!(cpu.call_stack().activations().len() <= MAX_ACTIVATIONS);
        assert!(cpu.call_stack().tree().nodes().len() <= MAX_TREE_NODES);
        if r.halted {
            break r.error;
        }
    };
    let msg = error.expect("runaway recursion must abort with a message");
    assert!(msg.contains("stack overflow"), "the stack floor stops it: {msg}");
    let stack = cpu.call_stack();
    assert_eq!(stack.activations().len(), MAX_ACTIVATIONS);
    // 8 MiB of 16-byte frames, less the few the floor check leaves.
    assert!(stack.depth() > 500_000, "every call is still counted: {}", stack.depth());
    assert!(cpu.steps_total() < MAX_TOTAL_STEPS);
    assert!(cpu.mem.mapped_page_count() <= MAX_MAPPED_PAGES);
    let view = frame_view(&cpu, &frame_layout(src, &image, &cpu.mem));
    assert_eq!(view.frames.len(), MAX_DRAWN);
    assert_eq!(view.hidden, MAX_ACTIVATIONS - MAX_DRAWN);
    assert_eq!(view.hidden_entry, image.symbols["main"]);
    assert_eq!(view.uncounted, stack.uncounted());
}

/// One scanf call reading 100,000 `%*c` conversions from 100,000 bytes.
const LONG_SCANF: &str = r#"
        .bss
fmt_m:  .skip 300016
        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        ldr     x0, =fmt_m
        bl      scanf
        ldp     x29, x30, [sp], 16
        ret
"#;

// A wall-clock bound, so ignored like the walls above and run with
// --release. Each conversion once summed the format up to itself for the
// call card, so this call took tens of seconds where it now takes well
// under one.
#[test]
#[ignore = "times one long scanf call; run with --ignored --release"]
fn a_long_scanf_format_costs_time_in_line_with_its_length() {
    const COUNT: usize = 100_000;
    let mut cpu = load(LONG_SCANF);
    let fmt = cpu.resolve_label("fmt_m").expect("fmt_m");
    cpu.mem.write_bytes(fmt, &b"%*c".repeat(COUNT)).expect("format");
    cpu.push_stdin(&vec![b'a'; COUNT]);
    cpu.close_stdin();
    let start = std::time::Instant::now();
    let r = cpu.run_until_break(1_000).expect("run");
    let took = start.elapsed();
    assert!(r.halted && r.error.is_none(), "the program ends on its own: {:?}", r.error);
    assert!(took < std::time::Duration::from_secs(2), "one scanf call took {took:?}");
}

/// Branches to itself forever, so only the step ceiling can stop it.
const RUNAWAY_LOOP: &str = r#"
define(fp, x29)
define(lr, x30)

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
spin:
        b       spin                        // never falls through

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;

/// Prints a numbered line on every pass of a loop with no exit, so the
/// output wall is what stops it.
const PRINT_FLOOD: &str = r#"
define(fp, x29)
define(lr, x30)
define(n_r, x19)

alloc = -(16 + 16) & -16
dealloc = -alloc
n_s = 16

        .data
fmt_line:   .string "line %ld\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        str     x19, [fp, n_s]

        mov     n_r, 0
flood:
        ldr     x0, =fmt_line
        mov     x1, n_r
        bl      printf
        add     n_r, n_r, 1
        b       flood                       // never falls through

        ldr     x19, [fp, n_s]
        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
"#;

/// Sleeps one millisecond through nanosleep on every pass of a loop with no
/// exit, the way a paced game waits between frames.
const PACED_LOOP: &str = r#"
define(fp, x29)
define(lr, x30)
define(n_r, x19)

alloc = -(16 + 16) & -16
dealloc = -alloc
n_s = 16

        .data
started:    .string "pacing\n"
pause:      .dword 0                        // tv_sec
            .dword 1000000                  // tv_nsec: 1 ms

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp
        str     x19, [fp, n_s]

        ldr     x0, =started
        bl      printf

        mov     n_r, 0
tick:
        ldr     x0, =pause                  // req
        mov     x1, 0                       // rem: not wanted
        mov     x8, 101                     // nanosleep
        svc     0
        add     n_r, n_r, 1
        b       tick                        // never falls through

        ldr     x19, [fp, n_s]
        mov     w0, 0
        ldp     fp, lr, [sp], dealloc
        ret
"#;

/// Where a wall stopped a program: the step, the bytes it printed, the
/// last line it printed, the sleeps it took, its virtual clock and the
/// message.
#[derive(Debug, PartialEq)]
struct WallStop {
    step: u64,
    pc: u64,
    stdout_bytes: u64,
    last_line: String,
    sleeps: u64,
    virtual_ns: u64,
    message: String,
}

/// Loads `src` into `cpu` as the playground's next run does, keeping
/// whatever the machine ran before.
fn load_on(mut cpu: Cpu, src: &str) -> Cpu {
    let image =
        assemble_hosted(src, &cpu.host).unwrap_or_else(|e| panic!("assembly failed: {e}"));
    cpu.load_linked_image(&image).expect("load failed");
    cpu
}

/// Runs a loaded program the way every batch runner does: 1M-step calls,
/// the console drained after each, and no sleep waited out, until a wall
/// stops it (or 20M steps pass with none, which fails). The bytes are this
/// run's: a load keeps the display counter, as the console keeps its text.
fn run_to_the_wall_on(mut cpu: Cpu) -> WallStop {
    let seen_before = cpu.stdout_seen();
    let mut sleeps = 0;
    let mut tail = Vec::new();
    loop {
        let r = cpu.run_until_break(1_000_000).expect("run");
        let out = cpu.take_stdout();
        if !out.is_empty() {
            tail = out;
        }
        if cpu.take_pending_sleep_ns().is_some() {
            sleeps += 1;
        }
        if r.halted {
            let text = String::from_utf8_lossy(&tail).into_owned();
            return WallStop {
                step: cpu.steps_taken(),
                pc: r.pc,
                stdout_bytes: cpu.stdout_seen() - seen_before,
                last_line: text.lines().last().unwrap_or("").to_string(),
                sleeps,
                virtual_ns: cpu.term.virtual_ns,
                message: r.error.unwrap_or_default(),
            };
        }
        assert!(cpu.steps_taken() < 20_000_000, "no wall within 20M steps");
    }
}

fn run_to_the_wall(src: &str) -> WallStop {
    run_to_the_wall_on(load(src))
}

fn runaway_stop() -> WallStop {
    WallStop {
        step: 10_000_000,
        pc: 0x40_0008,
        stdout_bytes: 0,
        last_line: String::new(),
        sleeps: 0,
        virtual_ns: 0,
        message: step_ceiling_message(),
    }
}

fn print_flood_stop() -> WallStop {
    WallStop {
        step: 2_870_282,
        pc: 0x40_001c,
        stdout_bytes: 4_194_310,
        last_line: "line 358784".to_string(),
        sleeps: 0,
        virtual_ns: 0,
        message: output_ceiling_message(),
    }
}

// Each 1 ms sleep spends 1,000 steps of the 200M lifetime refund cap while
// the budget it refills is already full, so the cap is gone after 200,000
// passes and the loop then spends the plain ceiling.
fn paced_stop() -> WallStop {
    WallStop {
        step: 11_200_007,
        pc: 0x40_0020,
        stdout_bytes: 7,
        last_line: "pacing".to_string(),
        sleeps: 1_866_666,
        virtual_ns: 1_866_666_000_000,
        message: step_ceiling_message(),
    }
}

type Wall = (&'static str, fn() -> WallStop);

const WALLS: [Wall; 3] =
    [(RUNAWAY_LOOP, runaway_stop), (PRINT_FLOOD, print_flood_stop), (PACED_LOOP, paced_stop)];

// The three walls with every sleep skipped, as each batch runner runs a
// program: the step, the output and the message each one stops on.
#[test]
fn a_runaway_loop_stops_at_the_step_ceiling_where_it_always_has() {
    assert_eq!(run_to_the_wall(RUNAWAY_LOOP), runaway_stop());
}

#[test]
fn a_print_flood_stops_at_the_output_wall_where_it_always_has() {
    assert_eq!(run_to_the_wall(PRINT_FLOOD), print_flood_stop());
}

#[test]
fn a_paced_loop_stops_at_the_step_ceiling_where_it_always_has() {
    assert_eq!(run_to_the_wall(PACED_LOOP), paced_stop());
}

#[test]
fn the_real_time_refund_caps_are_four_hours_of_sleeping() {
    assert_eq!(REAL_TIME_REFUND_STEPS, 14_400_000_000);
    assert_eq!(REAL_TIME_REFUND_OUTPUT_BYTES, 1_440_000_000);
}

#[test]
fn walls_that_never_sleep_stop_where_they_always_have_under_real_time() {
    for (src, stop) in &WALLS[..2] {
        let mut cpu = load(src);
        cpu.real_time = true;
        assert_eq!(run_to_the_wall_on(cpu), stop());
    }
}

/// Sleeps once, then reads page 0: a session that ends on an error.
const SLEEP_THEN_FAULT: &str = r#"
        .data
pause:  .dword 0
        .dword 1000000

        .text
        .balign 4
        .global main
main:
        ldr     x0, =pause
        mov     x1, 0
        mov     x8, 101
        svc     0
        mov     x1, 0
        ldr     x0, [x1]
"#;

/// The paced loop as the terminal pane runs it: real time on, a thousand
/// sleeps in.
fn terminal_session() -> Cpu {
    let mut cpu = load(PACED_LOOP);
    cpu.real_time = true;
    for _ in 0..1_000 {
        cpu.run_until_break(1_000_000).expect("run");
        cpu.take_stdout();
    }
    cpu
}

// A console run after a terminal session meets every wall exactly where a
// batch runner does, however the session ended.
#[test]
fn a_console_run_after_a_terminal_session_ended_by_reset_meets_todays_walls() {
    for (src, stop) in WALLS {
        let mut cpu = terminal_session();
        cpu.reset();
        assert_eq!(run_to_the_wall_on(load_on(cpu, src)), stop());
    }
}

#[test]
fn a_console_run_of_another_program_after_a_terminal_session_meets_todays_walls() {
    for (src, stop) in WALLS {
        assert_eq!(run_to_the_wall_on(load_on(terminal_session(), src)), stop());
    }
}

#[test]
fn a_console_run_after_a_terminal_session_ended_by_an_error_meets_todays_walls() {
    for (src, stop) in WALLS {
        let mut cpu = load(SLEEP_THEN_FAULT);
        cpu.real_time = true;
        let error = loop {
            let r = cpu.run_until_break(100).expect("run");
            if r.halted {
                break r.error;
            }
        };
        assert!(error.is_some(), "the session ends on an error");
        assert_eq!(run_to_the_wall_on(load_on(cpu, src)), stop());
    }
}
