//! Unit tests for the CPU: stepping, loading, the walls, stdin and
//! output, host stubs, and step-back.

use super::*;

#[test]
fn stores_and_copies_are_told_from_uses() {
    use PassiveRead::{Copied, Stored, Used};
    let labels = HashMap::new();
    let d = |r: u32| 1u64 << (32 + r);
    let cases = [
        ("str x9, [sp, 16]", Stored(1 << 9)),
        ("str w3, [x1], 4", Stored(1 << 3)),
        ("str x5, [x29, -8]", Stored(1 << 5)),
        ("strb w2, [x0, x4]", Stored(1 << 2)),
        ("str x1, [x1]", Stored(0)),
        ("str x1, [x0, x1]", Stored(0)),
        ("stp x2, x3, [sp, -16]!", Stored((1 << 2) | (1 << 3))),
        ("stp x0, x9, [x0]", Stored(1 << 9)),
        ("str d3, [sp, -16]!", Stored(d(3))),
        ("str q7, [x0]", Stored(d(7))),
        ("stp d8, d9, [sp, 16]", Stored(d(8) | d(9))),
        ("mov x1, x9", Copied { from: 9, to: 1 }),
        ("mov w21, w2", Copied { from: 2, to: 21 }),
        ("fmov d4, d3", Copied { from: 35, to: 36 }),
        ("fmov s1, s2", Copied { from: 34, to: 33 }),
        ("fmov d0, x9", Copied { from: 9, to: 32 }),
        ("fmov x1, d2", Copied { from: 34, to: 1 }),
        ("ldr x9, [sp]", Used),
        ("ldp x2, x3, [sp], 16", Used),
        ("ldr q7, [x0]", Used),
        ("add x1, x9, 0", Used),
        ("mov x1, 5", Used),
        ("orr x1, xzr, x9, lsl 1", Used),
        ("mvn x1, x9", Used),
        ("fmov d0, 1.0", Used),
        ("mov x0, sp", Used),
    ];
    for (line, want) in cases {
        let word = crate::assembler::encode_line_absolute(line, 0, &labels, 1).expect(line);
        assert_eq!(passive_read(&decoder::decode(word).expect(line)), want, "{line}");
    }
}

// hand-encode a few instructions for integration tests

fn encode_movz(rd: u8, imm16: u16, hw: u8) -> u32 {
    // MOVZ Xd, #imm16, LSL #(hw*16)
    // 1_10_100101_hw_imm16_rd
    0xD280_0000 | ((hw as u32) << 21) | ((imm16 as u32) << 5) | (rd as u32)
}

fn encode_add_imm(rd: u8, rn: u8, imm12: u16) -> u32 {
    // ADD Xd, Xn, #imm12
    // 1_0_0_10001_00_imm12_rn_rd
    0x9100_0000 | ((imm12 as u32) << 10) | ((rn as u32) << 5) | (rd as u32)
}

fn encode_subs_imm(rd: u8, rn: u8, imm12: u16) -> u32 {
    // SUBS Xd, Xn, #imm12
    // 1_1_1_10001_00_imm12_rn_rd
    0xF100_0000 | ((imm12 as u32) << 10) | ((rn as u32) << 5) | (rd as u32)
}

fn encode_b_cond(cond: u8, offset_instr: i32) -> u32 {
    // B.cond offset (in instructions, will be *4)
    let imm19 = ((offset_instr as u32) & 0x7FFFF) << 5;
    0x5400_0000 | imm19 | (cond as u32)
}

fn encode_svc(imm16: u16) -> u32 {
    0xD400_0001 | ((imm16 as u32) << 5)
}

#[test]
fn simple_mov_and_add() {
    let mut cpu = Cpu::new();
    let code = vec![
        encode_movz(0, 10, 0),   // MOV X0, #10
        encode_movz(1, 20, 0),   // MOV X1, #20
        encode_add_imm(2, 0, 0), // ADD X2, X0, #0 (copy)
        encode_svc(0),           // halt
    ];
    cpu.load_program(&code);

    // step through all four
    for _ in 0..4 {
        cpu.step().unwrap();
    }

    assert_eq!(cpu.regs.read_gpr(0, true), 10);
    assert_eq!(cpu.regs.read_gpr(1, true), 20);
    assert_eq!(cpu.regs.read_gpr(2, true), 10);
    assert!(cpu.is_halted());
}

#[test]
fn countdown_loop() {
    // X0 = 5; while (X0 != 0) { X0 -= 1; } halt
    let mut cpu = Cpu::new();
    let code = vec![
        encode_movz(0, 5, 0),         // MOV X0, #5
        encode_subs_imm(0, 0, 1),     // loop: SUBS X0, X0, #1
        encode_b_cond(0b0001, -1),     // B.NE loop (offset -1 instruction = -4 bytes)
        encode_svc(0),                 // halt
    ];
    cpu.load_program(&code);

    let result = cpu.run_until_break(100).unwrap();
    assert!(result.halted);
    assert_eq!(cpu.regs.read_gpr(0, true), 0);
}

#[test]
fn changed_regs_tracked() {
    let mut cpu = Cpu::new();
    let code = vec![
        encode_movz(5, 42, 0),
        encode_svc(0),
    ];
    cpu.load_program(&code);

    cpu.step().unwrap();
    assert!(cpu.changed_registers().contains(&5));
}

#[test]
fn changed_fp_regs_tracked() {
    // movz x5, 42 (integer step: fp set stays empty), then fmov d0, #1.5.
    // The VFP8 immediate for 1.5 is 0x78 and the IEEE-754 double bits are
    // 0x3FF8000000000000, both independent literals from the Arm manual,
    // never recomputed through the code under test.
    let mut cpu = Cpu::new();
    let code = vec![
        encode_movz(5, 42, 0),
        0x1E60_1000u32 | (0x78 << 13), // fmov d0, #1.5
        encode_svc(0),
    ];
    cpu.load_program(&code);

    cpu.step().unwrap();
    assert!(cpu.changed_fp_registers().is_empty());
    cpu.step().unwrap();
    assert!(cpu.changed_fp_registers().contains(&0));
    assert_eq!(cpu.regs.read_fpr_bits(0), 0x3FF8_0000_0000_0000);
}

#[test]
fn breakpoint_stops_execution() {
    let mut cpu = Cpu::new();
    let code = vec![
        encode_movz(0, 1, 0),
        encode_movz(1, 2, 0),
        encode_movz(2, 3, 0),
        encode_svc(0),
    ];
    cpu.load_program(&code);

    // break at the third instruction
    cpu.set_breakpoint(CODE_BASE + 8);
    let result = cpu.run_until_break(100).unwrap();

    assert!(result.hit_breakpoint);
    assert!(!result.halted);
    assert_eq!(cpu.regs.read_pc(), CODE_BASE + 8);
    // first two instructions executed
    assert_eq!(cpu.regs.read_gpr(0, true), 1);
    assert_eq!(cpu.regs.read_gpr(1, true), 2);
    // third not yet
    assert_eq!(cpu.regs.read_gpr(2, true), 0);
}

#[test]
fn reset_clears_state() {
    let mut cpu = Cpu::new();
    cpu.regs.write_gpr(0, true, 999);
    cpu.reset();
    assert_eq!(cpu.regs.read_gpr(0, true), 0);
    assert_eq!(cpu.regs.read_sp(), STACK_BASE);
    assert_eq!(cpu.regs.read_pc(), CODE_BASE);
}

#[test]
fn load_sections_writes_data_bytes_at_data_base() {
    use crate::frontend::parser::parse;
    let mut cpu = Cpu::new();
    let prog = parse(".data\n.word 0xdeadbeef\n").unwrap();
    cpu.load_sections(&prog).unwrap();
    let bytes = cpu.mem.read_bytes(DATA_BASE, 4).unwrap();
    assert_eq!(bytes, vec![0xef, 0xbe, 0xad, 0xde]);
}

#[test]
fn load_sections_places_rodata_at_rodata_base() {
    use crate::frontend::parser::parse;
    let mut cpu = Cpu::new();
    let prog = parse(".section .rodata\n.string \"hi\"\n").unwrap();
    cpu.load_sections(&prog).unwrap();
    let bytes = cpu.mem.read_bytes(RODATA_BASE, 3).unwrap();
    assert_eq!(bytes, b"hi\0");
}

#[test]
fn load_sections_reserve_leaves_zeros_in_bss() {
    use crate::frontend::parser::parse;
    let mut cpu = Cpu::new();
    // The .byte after the .skip shows how far the reserve goes. It is in
    // .data, since .bss takes no value.
    let prog = parse(".bss\n.skip 40\n.data\n.skip 40\n.byte 0xff\n").unwrap();
    cpu.load_sections(&prog).unwrap();
    for base in [BSS_BASE, DATA_BASE] {
        let head = cpu.mem.read_bytes(base, 40).unwrap();
        assert!(head.iter().all(|&b| b == 0));
    }
    let marker = cpu.mem.read_bytes(DATA_BASE + 40, 1).unwrap();
    assert_eq!(marker, vec![0xff]);
}

#[test]
fn load_sections_respects_alignment() {
    use crate::frontend::parser::parse;
    let mut cpu = Cpu::new();
    // After a single byte, .balign 4 should skip 3 bytes before the next word.
    let prog = parse(".data\n.byte 0xaa\n.balign 4\n.word 0x11223344\n").unwrap();
    cpu.load_sections(&prog).unwrap();
    let head = cpu.mem.read_bytes(DATA_BASE, 8).unwrap();
    assert_eq!(head[0], 0xaa);
    // padding bytes stay zero; the next word lands at offset 4.
    assert_eq!(&head[4..8], &[0x44, 0x33, 0x22, 0x11]);
}

#[test]
fn load_sections_empty_program_is_safe() {
    use crate::frontend::parser::parse;
    let mut cpu = Cpu::new();
    let prog = parse("").unwrap();
    cpu.load_sections(&prog).unwrap();
    assert_eq!(cpu.regs.read_pc(), CODE_BASE);
}

#[test]
fn legacy_load_program_still_works() {
    // The bare-metal examples go through load_program, not load_sections.
    // Make sure it still resets PC and writes the right bytes.
    let mut cpu = Cpu::new();
    let code = vec![encode_movz(0, 5, 0), encode_svc(0)];
    cpu.load_program(&code);
    assert_eq!(cpu.regs.read_pc(), CODE_BASE);
    cpu.step().unwrap();
    assert_eq!(cpu.regs.read_gpr(0, true), 5);
}

#[test]
fn reset_re_maps_section_pages() {
    // After reset, a write to each section base should succeed without
    // auto-mapping logic breaking the dlmalloc invariant.
    let mut cpu = Cpu::new();
    cpu.reset();
    cpu.mem.write_u32(DATA_BASE, 0x1234_5678).unwrap();
    cpu.mem.write_u32(RODATA_BASE, 0x9abc_def0).unwrap();
    cpu.mem.write_u32(BSS_BASE, 0xcafe_babe).unwrap();
}

#[test]
fn reset_returns_the_page_budget_to_baseline() {
    // A program that exhausts MAX_MAPPED_PAGES must not leave the
    // budget spent: reset gives the pages back, so the next program
    // starts from the same baseline as a fresh tab.
    let mut cpu = Cpu::new();
    let baseline = cpu.mem.mapped_page_count();
    let mut addr = 0x0100_0000u64;
    while cpu.mem.write_u8(addr, 1).is_ok() {
        addr += 4096;
    }
    assert!(cpu.mem.mapped_page_count() >= crate::memory::MAX_MAPPED_PAGES);
    cpu.reset();
    assert_eq!(cpu.mem.mapped_page_count(), baseline);
    // And the budget is genuinely usable again.
    cpu.mem.write_u8(0x0100_0000, 1).unwrap();
}

// -- step outcome and hosted state --

#[test]
fn step_outcome_advance_on_normal_instruction() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 5, 0)]);
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::Advance);
}

#[test]
fn step_outcome_halted_on_svc() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_svc(0)]);
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::Halted);
    assert!(r.halted);
}

#[test]
fn output_ceiling_halts_calmly() {
    // The step and page walls never covered printing; a write syscall
    // crossing MAX_OUTPUT_BYTES must halt with the calm message.
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(8, 64, 0),   // x8 = write
        encode_movz(0, 1, 0),    // x0 = stdout
        encode_movz(1, 0x60, 1), // x1 = DATA_BASE (0x0060_0000)
        encode_movz(2, 16, 0),   // x2 = 16 bytes
        encode_svc(0),
    ]);
    for i in 0..16 {
        cpu.mem.write_u8(0x0060_0000 + i, b'x').unwrap();
    }
    cpu.output_total = MAX_OUTPUT_BYTES - 8;
    let r = cpu.run_until_break(100).unwrap();
    assert!(r.halted);
    assert_eq!(r.error, Some(output_ceiling_message()));
    assert_eq!(cpu.abort_message, Some(output_ceiling_message()));
}

#[test]
fn output_accounting_survives_console_drains() {
    // The wall measures what the program produced, not what happens to
    // be queued: draining stdout between steps must not reset it.
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(8, 64, 0),
        encode_movz(0, 1, 0),
        encode_movz(1, 0x60, 1),
        encode_movz(2, 16, 0),
        encode_svc(0),
    ]);
    for i in 0..16 {
        cpu.mem.write_u8(0x0060_0000 + i, b'x').unwrap();
    }
    cpu.output_total = MAX_OUTPUT_BYTES - 8;
    for _ in 0..4 {
        cpu.step().unwrap();
        let _ = cpu.take_stdout(); // UI heartbeat drain
    }
    let r = cpu.step().unwrap(); // the svc that crosses the wall
    assert!(r.halted);
    assert_eq!(r.error, Some(output_ceiling_message()));
}

#[test]
fn step_back_restores_the_display_counters_but_never_the_output_budget() {
    // Two counters over the same bytes, on purpose. The display pair
    // rolls back so a host can unprint an undone step; the flood
    // budget does not, or a step/step-back loop would print forever.
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(8, 64, 0),   // x8 = write
        encode_movz(0, 1, 0),    // x0 = stdout
        encode_movz(1, 0x60, 1), // x1 = DATA_BASE (0x0060_0000)
        encode_movz(2, 16, 0),   // x2 = 16 bytes
        encode_svc(0),
    ]);
    for i in 0..16 {
        cpu.mem.write_u8(0x0060_0000 + i, b'x').unwrap();
    }
    for _ in 0..5 {
        cpu.step().unwrap();
    }
    assert_eq!(cpu.stdout_seen(), 16);
    assert_eq!(cpu.output_total, 16);

    cpu.step_back(); // undo the svc that wrote
    assert_eq!(cpu.stdout_seen(), 0, "the display counter follows the frame");
    assert_eq!(cpu.output_total, 16, "the wall keeps counting the original");
    assert_eq!(cpu.stdout.len(), 16, "the buffer is not rolled back");
}

#[test]
fn an_interactive_push_echoes_where_a_plain_push_stays_silent() {
    // The queue is the same either way; only the echo differs. Hand
    // the read syscall one typed line and one redirected line and
    // watch which one reaches stdout.
    let read_program = [
        encode_movz(8, 63, 0),   // x8 = read
        encode_movz(0, 0, 0),    // x0 = stdin
        encode_movz(1, 0x60, 1), // x1 = DATA_BASE
        encode_movz(2, 4, 0),    // x2 = 4 bytes
        encode_svc(0),
    ];

    let mut typed = Cpu::new();
    typed.load_program(&read_program);
    typed.push_stdin_interactive(b"ab\n");
    for _ in 0..5 {
        typed.step().unwrap();
    }
    assert_eq!(typed.stdout, b"ab\n");
    assert!(typed.stdin.is_empty(), "the read drained the line");

    let mut redirected = Cpu::new();
    redirected.load_program(&read_program);
    redirected.push_stdin(b"ab\n");
    for _ in 0..5 {
        redirected.step().unwrap();
    }
    assert!(redirected.stdout.is_empty());
}

#[test]
fn unsupported_syscall_halts_calmly_instead_of_wedging() {
    // A raw error with `halted` false and PC unmoved lets Run re-issue
    // chunks against the same fault at full speed and freeze the tab,
    // and every Step reproduces the identical error forever.
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(8, 172, 0), encode_svc(0)]);
    cpu.step().unwrap(); // mov x8, 172 (getpid, not implemented)
    let r = cpu.step().unwrap(); // svc 0
    assert!(r.halted);
    assert!(r.error.as_deref().unwrap_or("").contains("172"));
    assert!(cpu.is_halted());
    assert!(cpu.abort_message.is_some());
    // A further step must not re-execute anything.
    let pc_before = cpu.regs.read_pc();
    let again = cpu.step().unwrap();
    assert_eq!(again.outcome, StepOutcome::Halted);
    assert_eq!(cpu.regs.read_pc(), pc_before);
}

#[test]
fn exit_group_terminates_like_exit() {
    // glibc's exit() issues exit_group (94) on AArch64 Linux; the
    // course machine accepts it, so the playground must too.
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(0, 7, 0),
        encode_movz(8, 94, 0),
        encode_svc(0),
    ]);
    let r = cpu.run_until_break(10).unwrap();
    assert!(r.halted);
    assert_eq!(r.error, None);
    assert_eq!(cpu.exit_code(), Some(7));
}

#[test]
fn undecodable_word_halts_calmly_with_the_message_preserved() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[0x0000_0000]);
    let r = cpu.step().unwrap();
    assert!(r.halted);
    assert!(
        r.error.as_deref().unwrap_or("").contains("unknown instruction"),
        "error was: {:?}",
        r.error
    );
    assert!(cpu.is_halted());
}

#[test]
fn runtime_fault_during_run_keeps_the_executed_step_count() {
    // Three good instructions then a read fault; the run result must
    // report the steps that DID execute, halted, and the message.
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(0, 1, 0),
        encode_movz(1, 2, 0),
        encode_movz(2, 3, 0),
        0xF940_0020, // ldr x0, [x1]: x1 = 2, unmapped/unaligned
    ]);
    let r = cpu.run_until_break(100).unwrap();
    assert!(r.halted);
    assert_eq!(r.steps_executed, 4);
    assert!(r.error.is_some());
    assert_eq!(cpu.regs.read_gpr(2, true), 3);
}

#[test]
fn step_outcome_waiting_for_input_when_blocked() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 1, 0)]);
    cpu.blocked = true;
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::WaitingForInput);
    // PC stayed put.
    assert_eq!(r.pc, CODE_BASE);
}

#[test]
fn push_stdin_clears_blocked() {
    let mut cpu = Cpu::new();
    cpu.blocked = true;
    cpu.push_stdin(b"hello\n");
    assert!(!cpu.blocked);
    assert_eq!(cpu.stdin, b"hello\n");
}

#[test]
fn step_outcome_exited_when_exit_code_set() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 5, 0), encode_svc(0)]);
    // Simulate an exit() stub setting the code before the halting SVC.
    cpu.exit_code = Some(42);
    // First step: advance past the mov, but outcome reflects the pending exit.
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::Exited(42));
    assert!(r.halted);
}

#[test]
fn reset_clears_hosted_state() {
    let mut cpu = Cpu::new();
    cpu.stdout.extend_from_slice(b"stale");
    cpu.stderr.extend_from_slice(b"err");
    cpu.stdin.extend_from_slice(b"input");
    cpu.blocked = true;
    cpu.exit_code = Some(7);
    cpu.vfs.insert("a.txt".into(), b"data".to_vec());
    cpu.open_files
        .insert(3, OpenFile { path: "a.txt".into(), offset: 0, readable: true, writable: false, append: false });
    cpu.reset();
    assert!(cpu.stdout.is_empty());
    assert!(cpu.stderr.is_empty());
    assert!(cpu.stdin.is_empty());
    assert!(!cpu.blocked);
    assert!(cpu.exit_code.is_none());
    assert!(cpu.vfs.is_empty());
    assert!(cpu.open_files.is_empty());
}

#[test]
fn the_strtok_cursor_rides_in_snapshots_and_clears_on_reset() {
    // strtok's cursor is the one piece of libc state a program can
    // observe without holding it: if step-back left it where the
    // undone call put it, replaying the call would hand out the
    // NEXT token instead of the same one.
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 1, 0), encode_movz(0, 2, 0)]);
    cpu.strtok_save = 0x0050_0004;
    cpu.save_state("mid-parse");
    cpu.step().unwrap();
    cpu.strtok_save = 0x0050_0009;
    cpu.step_back();
    assert_eq!(cpu.strtok_save, 0x0050_0004);
    cpu.strtok_save = 0x0050_000E;
    assert!(cpu.load_state("mid-parse"));
    assert_eq!(cpu.strtok_save, 0x0050_0004);
    cpu.reset();
    assert_eq!(cpu.strtok_save, 0);
}

#[test]
fn run_until_break_pauses_on_blocked() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 1, 0), encode_svc(0)]);
    cpu.blocked = true;
    // Even with max_steps=100, the loop should bail immediately.
    let r = cpu.run_until_break(100).unwrap();
    assert_eq!(r.steps_executed, 0);
    assert!(!r.halted);
}

#[test]
fn pc_landing_on_host_stub_dispatches_and_returns_to_lr() {
    // BL can't reach 0xFFFF_0000 from CODE_BASE in a single imm26 hop,
    // so in real code a BLR via a literal-pool load takes us there.
    // For the dispatch test we set PC/LR directly and step, which is
    // exactly the state the CPU lands in after the real sequence.
    use crate::hosted::{HostContext, HostOutcome};
    use crate::cpu::HOST_STUB_BASE;

    fn writes_x0_seven(ctx: &mut HostContext<'_>) -> Result<HostOutcome, crate::errors::EmuError> {
        ctx.regs.write_gpr(0, true, 7);
        Ok(HostOutcome::Continue)
    }
    let mut cpu = Cpu::new();
    let stub_addr = cpu.host.register("test_stub", writes_x0_seven);
    cpu.load_program(&[encode_svc(0)]); // halt after the stub returns
    cpu.regs.write_gpr(30, true, CODE_BASE);
    cpu.regs.write_pc(stub_addr);
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::Advance);
    assert_eq!(cpu.regs.read_gpr(0, true), 7);
    assert_eq!(cpu.regs.read_pc(), CODE_BASE);
    // One more step: the halting SVC runs.
    let r = cpu.step().unwrap();
    assert!(r.halted);
    // Sanity: address is aligned to the stub stride above the base.
    assert!(stub_addr >= HOST_STUB_BASE);
    assert_eq!((stub_addr - HOST_STUB_BASE) % 16, 0);
}

#[test]
fn step_back_replays_the_same_rand_draw() {
    // rand's state rides in the snapshot: undoing a draw and stepping
    // again must produce the identical value, or replay diverges.
    let mut cpu = Cpu::new();
    let stub_addr = cpu.host.lookup("rand").expect("rand pre-registered");
    cpu.load_program(&[encode_svc(0)]);
    // First draw.
    cpu.regs.write_gpr(30, true, CODE_BASE);
    cpu.regs.write_pc(stub_addr);
    cpu.step().unwrap();
    let first = cpu.regs.read_gpr(0, true);
    // Second draw.
    cpu.regs.write_gpr(30, true, CODE_BASE);
    cpu.regs.write_pc(stub_addr);
    cpu.step().unwrap();
    let second = cpu.regs.read_gpr(0, true);
    assert_ne!(first, second, "consecutive draws differ");
    // Undo the second draw and take it again: same value.
    cpu.step_back();
    cpu.step().unwrap();
    assert_eq!(cpu.regs.read_gpr(0, true), second);
}

#[test]
fn host_stub_returning_exited_halts_cpu_and_sets_code() {
    use crate::hosted::{HostContext, HostOutcome};
    fn exit_stub(_ctx: &mut HostContext<'_>) -> Result<HostOutcome, crate::errors::EmuError> {
        Ok(HostOutcome::Exited(99))
    }
    let mut cpu = Cpu::new();
    let stub_addr = cpu.host.register("exit", exit_stub);
    cpu.regs.write_pc(stub_addr);
    cpu.regs.write_gpr(30, true, CODE_BASE);
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::Exited(99));
    assert_eq!(cpu.exit_code(), Some(99));
    assert!(cpu.is_halted());
}

#[test]
fn host_stub_returning_need_input_blocks_cpu() {
    use crate::hosted::{HostContext, HostOutcome};
    fn scanf_like(_ctx: &mut HostContext<'_>) -> Result<HostOutcome, crate::errors::EmuError> {
        Ok(HostOutcome::NeedInput)
    }
    let mut cpu = Cpu::new();
    let stub_addr = cpu.host.register("scanf", scanf_like);
    cpu.regs.write_pc(stub_addr);
    cpu.regs.write_gpr(30, true, CODE_BASE);
    let r = cpu.step().unwrap();
    assert_eq!(r.outcome, StepOutcome::WaitingForInput);
    assert!(cpu.is_blocked());
    // PC stays at the stub so re-entry re-dispatches once stdin is fed.
    assert_eq!(cpu.regs.read_pc(), stub_addr);
}

#[test]
fn clear_console_does_not_reset_cpu_state() {
    let mut cpu = Cpu::new();
    cpu.regs.write_gpr(0, true, 99);
    cpu.stdout.extend_from_slice(b"hello");
    cpu.clear_console();
    assert!(cpu.stdout.is_empty());
    // The rest of the CPU state is untouched.
    assert_eq!(cpu.regs.read_gpr(0, true), 99);
}

// -- runaway-loop / step-ceiling bounds --

#[test]
fn steps_total_increments_once_per_step() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(0, 1, 0),
        encode_movz(1, 2, 0),
        encode_movz(2, 3, 0),
        encode_svc(0),
    ]);
    cpu.step().unwrap();
    cpu.step().unwrap();
    cpu.step().unwrap();
    assert_eq!(cpu.steps_total, 3);
}

#[test]
fn step_ceiling_aborts_calmly_with_message() {
    let mut cpu = Cpu::new();
    // b . (branch to self): an unconditional infinite loop.
    cpu.load_program(&[0x1400_0000]);
    // Fast-forward the cumulative budget to the wall so the exact
    // boundary is exercised without running ten million steps.
    cpu.steps_total = MAX_TOTAL_STEPS - 1;
    let first = cpu.run_until_break(100).unwrap();
    assert!(first.halted, "the run should halt at the ceiling");
    assert_eq!(first.error, Some(step_ceiling_message()));
    assert_eq!(cpu.abort_message, Some(step_ceiling_message()));
    // The wall holds across repeated runs: still halted, no more steps.
    let again = cpu.run_until_break(100).unwrap();
    assert!(again.halted);
    assert_eq!(again.steps_executed, 0);
    assert_eq!(again.error, Some(step_ceiling_message()));
}

#[test]
fn step_ceiling_also_bounds_single_stepping() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[0x1400_0000]); // b .
    cpu.steps_total = MAX_TOTAL_STEPS;
    // A single step at the wall halts calmly rather than executing.
    let r = cpu.step().unwrap();
    assert!(r.halted);
    assert_eq!(r.error, Some(step_ceiling_message()));
    assert_eq!(r.outcome, StepOutcome::Halted);
}

#[test]
fn breakpoint_on_a_chunk_boundary_is_reported_not_skipped() {
    // Both backends drive runs in fixed-size chunks; a breakpoint whose
    // first arrival lands exactly on a chunk boundary must be reported
    // by the ending chunk, because the next chunk's first-step resume
    // exemption would otherwise run straight through it.
    let mut cpu = Cpu::new();
    let code = vec![
        encode_movz(0, 1, 0),
        encode_movz(1, 2, 0),
        encode_movz(2, 3, 0),
        encode_movz(3, 4, 0),
        encode_svc(0),
    ];
    cpu.load_program(&code);
    cpu.set_breakpoint(CODE_BASE + 8); // the third instruction

    // Chunk of exactly 2 steps: the loop stops at the cap with PC
    // resting on the breakpoint that has not yet been reported.
    let chunk = cpu.run_until_break(2).unwrap();
    assert_eq!(chunk.pc, CODE_BASE + 8);
    assert!(chunk.hit_breakpoint, "the boundary chunk must report the hit");
    assert_eq!(cpu.regs.read_gpr(2, true), 0, "the breakpoint line must not execute");

    // A true resume steps past it and runs to the halt.
    let resumed = cpu.run_until_break(100).unwrap();
    assert!(resumed.halted);
    assert_eq!(cpu.regs.read_gpr(2, true), 3);
}

#[test]
fn restore_paths_clear_a_stale_abort_message() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    cpu.save_state("checkpoint");
    cpu.step().unwrap();

    // A recorded abort must not survive into a restored save...
    cpu.abort_message = Some("stale abort".to_string());
    assert!(cpu.load_state("checkpoint"));
    assert!(cpu.abort_message.is_none());
    let r = cpu.run_until_break(10).unwrap();
    assert!(r.halted);
    assert!(r.error.is_none(), "a clean run after restore reports no error");

    // ...nor past a backward step, which also refunds the step budget.
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    cpu.step().unwrap();
    let spent = cpu.steps_total;
    cpu.abort_message = Some("stale abort".to_string());
    cpu.step_back();
    assert!(cpu.abort_message.is_none());
    assert_eq!(cpu.steps_total, spent - 1);
}

#[test]
fn restoring_a_save_drops_the_step_back_history() {
    // Frames recorded after the save sit in the restored machine's
    // FUTURE: one step back off a restore would land two instructions
    // past the restore point.
    let mut cpu = Cpu::new();
    cpu.load_program(&[
        encode_movz(0, 1, 0),
        encode_movz(1, 2, 0),
        encode_movz(2, 3, 0),
        encode_movz(3, 4, 0),
        encode_svc(0),
    ]);
    cpu.step().unwrap();
    cpu.save_state("checkpoint");
    let restore_pc = cpu.regs.read_pc();
    cpu.step().unwrap();
    cpu.step().unwrap();
    cpu.step().unwrap();

    assert!(cpu.load_state("checkpoint"));
    assert_eq!(cpu.regs.read_pc(), restore_pc);
    assert!(!cpu.can_step_back(), "a restore ends the recorded history");
    cpu.step_back();
    assert_eq!(
        cpu.regs.read_pc(),
        restore_pc,
        "step_back must never move the machine forward"
    );
    assert_eq!(cpu.regs.read_gpr(3, true), 0, "no future write survives");
}

/// Prints 6, 4 and 2 through a function of its own and a library call, and
/// exits with 7.
const DOUBLES: &str = r#"
fmt:    .string "%d "
        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -32]!
        mov     x29, sp
        str     x19, [sp, 16]
        mov     w19, 3
next:   mov     w0, w19
        bl      twice
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf
        sub     w19, w19, 1
        cbnz    w19, next
        mov     w0, 7
        ldr     x19, [sp, 16]
        ldp     x29, x30, [sp], 32
        ret
twice:  add     w0, w0, w0
        ret
"#;

/// A program with no `ret`.
const NO_RET: &str = "
        .text
        .balign 4
        .global main
main:   mov     w0, 1
        mov     w1, 2
        mov     w2, 3
";

#[test]
fn a_save_runs_on_as_its_own_program_after_another_was_loaded() {
    /// Every step to the end: where it stood, the library call it was in, how
    /// deep the calls were, and what it said.
    fn to_the_end(cpu: &mut Cpu) -> Vec<(u64, Option<String>, u64, Option<String>)> {
        let mut steps = Vec::new();
        while !cpu.halted {
            let pc = cpu.regs.read_pc();
            let call = cpu.host_call_name(pc).map(str::to_string);
            let said = cpu.step().unwrap().error;
            steps.push((pc, call, cpu.frames.depth(), said));
        }
        steps
    }
    let facts = |cpu: &Cpu| (cpu.text_end, ["main", "twice", "far"].map(|name| cpu.resolve_label(name)));
    // Longer than DOUBLES, with other calls and `twice` in another place.
    let long = format!(
        "        .text\n        .balign 4\n        .global main\ntwice:  ret\nmain:   {}\n        bl      rand\n        bl      printf\nfar:    ret\n",
        "nop\n".repeat(40),
    );
    let short = "        .text\n        .balign 4\n        .global main\nmain:   mov     w0, 1\n        ret\n";
    for (source, end) in [(DOUBLES, None), (NO_RET, Some("execution ran past the last instruction"))] {
        for other in [Some(short), Some(long.as_str()), None] {
            let mut cpu = load_hosted(source);
            cpu.step().unwrap();
            cpu.save_state("one step in");
            let known = facts(&cpu);
            let steps = to_the_end(&mut cpu);
            let said = steps.last().and_then(|step| step.3.as_deref());
            assert_eq!(said.map(|said| said.split(" of the program").next().unwrap()), end);

            cpu.reset();
            match other {
                Some(other) => {
                    let image = crate::frontend::pipeline::assemble_hosted(other, &cpu.host).expect("assembles");
                    cpu.load_linked_image(&image).expect("loads");
                }
                None => cpu.load_program(&[encode_movz(0, 1, 0), encode_svc(0)]),
            }
            cpu.step().unwrap();
            assert!(cpu.load_state("one step in"));
            assert_eq!(facts(&cpu), known, "after {other:?}");
            assert_eq!(to_the_end(&mut cpu), steps, "after {other:?}");
        }
    }
}

#[test]
fn a_restored_run_is_told_again_of_a_register_it_lost_since_the_save() {
    let lose = |n: u32| format!(
        "        .data\nfmt:    .string \"%d \"\n        .text\n        .balign 4\n        .global main\n\
         main:   stp     x29, x30, [sp, -16]!\n        mov     x9, {n}\n        ldr     x0, =fmt\n        mov     w1, 1\n        bl      printf\n        \
         add     x9, x9, 1\n        mov     w0, 0\n        ldp     x29, x30, [sp], 16\n        ret\n"
    );
    let noted = |cpu: &mut Cpu| {
        cpu.run_until_break(1_000).unwrap();
        cpu.take_clobber_notes().first().copied()
    };
    let mut cpu = load_hosted(&lose(1));
    cpu.save_state("before");
    assert_eq!(noted(&mut cpu), Some(9));
    cpu.save_state("after");
    // The console's notes go back with the save, so the run brings them again.
    assert!(cpu.load_state("before"));
    assert_eq!(noted(&mut cpu), Some(9), "in the same program");
    // Another program that lost x9 too.
    cpu.reset();
    let image = crate::frontend::pipeline::assemble_hosted(&lose(2), &cpu.host).expect("assembles");
    cpu.load_linked_image(&image).expect("loads");
    assert_eq!(noted(&mut cpu), Some(9));
    assert!(cpu.load_state("before"));
    assert_eq!(noted(&mut cpu), Some(9), "after another program");
    // One saved with its note is not told twice.
    cpu.reset();
    assert!(cpu.load_state("after"));
    assert_eq!(noted(&mut cpu), None);
}

#[test]
fn a_bare_program_has_no_labels_of_the_program_before_it() {
    let mut cpu = load_hosted(DOUBLES);
    assert!(cpu.resolve_label("twice").is_some());
    cpu.reset();
    cpu.load_program(&[encode_movz(0, 1, 0), encode_svc(0)]);
    assert_eq!(cpu.resolve_label("twice"), None);
}

#[test]
fn an_ignored_sleep_never_stalls_the_machine() {
    use crate::hosted::{HostContext, HostOutcome};
    fn sleeper(_ctx: &mut HostContext<'_>) -> Result<HostOutcome, crate::errors::EmuError> {
        Ok(HostOutcome::Sleep(1_000_000))
    }
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    let stub = cpu.host.register("sleeper", sleeper);
    cpu.regs.write_pc(stub);
    cpu.regs.write_gpr(30, true, CODE_BASE);

    let first = cpu.run_until_break(10).unwrap();
    assert_eq!(first.steps_executed, 1, "the run hands back at the pause");
    assert!(!first.halted);

    // The runner never asks for the pause: a native embedder, or any
    // driver that forgets `take_pending_sleep_ns`. A kept pause makes
    // every later call execute zero steps.
    let second = cpu.run_until_break(10).unwrap();
    assert!(
        second.steps_executed > 0,
        "a forgotten pause must not wedge the run loop"
    );
    assert!(second.halted);
    assert_eq!(cpu.regs.read_gpr(0, true), 7);
}

#[test]
fn only_the_sleeping_step_reports_sleeping() {
    use crate::hosted::{HostContext, HostOutcome};
    fn sleeper(_ctx: &mut HostContext<'_>) -> Result<HostOutcome, crate::errors::EmuError> {
        Ok(HostOutcome::Sleep(1_000_000))
    }
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    let stub = cpu.host.register("sleeper", sleeper);
    cpu.regs.write_pc(stub);
    cpu.regs.write_gpr(30, true, CODE_BASE);

    let slept = cpu.step().unwrap();
    assert_eq!(slept.outcome, StepOutcome::Sleeping(1_000_000));
    // The pause is still readable right after the step that asked for
    // it, and the next step clears it: it describes one instruction,
    // not the rest of the program.
    let next = cpu.step().unwrap();
    assert_eq!(next.outcome, StepOutcome::Advance);
    assert_eq!(cpu.take_pending_sleep_ns(), None);
}

#[test]
fn bulk_stub_work_is_charged_against_the_step_budget() {
    use crate::hosted::{HostContext, HostOutcome};
    // A whole-page fill inside ONE instruction, the shape of `memset`
    // over an already-mapped buffer. Unpriced, a loop of these picks
    // its own workload per step and the runaway wall never sees it.
    fn fills_a_page(ctx: &mut HostContext<'_>) -> Result<HostOutcome, crate::errors::EmuError> {
        for i in 0..4096u64 {
            ctx.mem.write_u8(DATA_BASE + i, 0xAB)?;
        }
        Ok(HostOutcome::Continue)
    }
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    let stub = cpu.host.register("filler", fills_a_page);
    cpu.regs.write_pc(stub);
    cpu.regs.write_gpr(30, true, CODE_BASE);

    cpu.step().unwrap();
    assert_eq!(
        cpu.steps_total,
        1 + 4096 / BULK_BYTES_PER_STEP,
        "the bytes moved must be charged on top of the step itself"
    );

    // An ordinary instruction still costs exactly one step.
    let before = cpu.steps_total;
    cpu.step().unwrap();
    assert_eq!(cpu.steps_total, before + 1);
}

#[test]
fn the_sleep_output_refund_stops_at_its_lifetime_cap() {
    // Without a cap of its own the step refund's cap is the only limit,
    // and the documented 4 MiB output wall becomes 23 MiB. The lifetime
    // cap states the true ceiling:
    // MAX_OUTPUT_BYTES, plus at most MAX_REFUND_OUTPUT_BYTES earned
    // back by real pauses.
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_svc(0)]);
    let start = MAX_OUTPUT_BYTES * 3;
    cpu.output_total = start;
    let per_sleep = MAX_SLEEP_NS / SLEEP_OUTPUT_REFUND_NS_PER_BYTE;
    for _ in 0..(MAX_REFUND_OUTPUT_BYTES / per_sleep + 20) {
        cpu.apply_sleep(MAX_SLEEP_NS);
    }
    assert_eq!(
        start - cpu.output_total,
        MAX_REFUND_OUTPUT_BYTES,
        "the output refund must stop at its lifetime cap"
    );
    // A fresh program starts the refund budget over.
    cpu.load_program(&[encode_svc(0)]);
    cpu.output_total = start;
    cpu.apply_sleep(MAX_SLEEP_NS);
    assert_eq!(start - cpu.output_total, per_sleep);
}

#[test]
fn a_halted_run_still_reports_its_own_abort() {
    // The stale-message gate must not swallow a genuine abort raised by
    // the run itself.
    let mut cpu = Cpu::new();
    cpu.load_program(&[0x1400_0000]); // b .
    cpu.steps_total = MAX_TOTAL_STEPS - 1;
    let r = cpu.run_until_break(10).unwrap();
    assert!(r.halted);
    assert_eq!(r.error, Some(step_ceiling_message()));
}

#[test]
fn a_runaway_sp_halts_with_the_stack_overflow_cause() {
    // Never run real deep recursion here (slow in debug); park sp past
    // the floor directly and take one step.
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    cpu.regs.write_sp(STACK_FLOOR - 16);
    let r = cpu.step().unwrap();
    assert!(r.halted);
    let msg = r.error.unwrap_or_default();
    assert!(msg.contains("stack overflow"), "was: {msg}");
    assert!(msg.contains("recursion"), "was: {msg}");
    assert!(cpu.is_halted());

    // A normal frame nowhere near the floor is untouched.
    let mut cpu = Cpu::new();
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    cpu.regs.write_sp(STACK_BASE - 4096);
    let r = cpu.step().unwrap();
    assert!(r.error.is_none());
}

#[test]
fn load_program_resets_the_step_budget() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[0x1400_0000]);
    cpu.steps_total = MAX_TOTAL_STEPS;
    cpu.abort_message = Some("stale".to_string());
    // Reloading a program starts a fresh budget and clears the message.
    cpu.load_program(&[encode_movz(0, 7, 0), encode_svc(0)]);
    assert_eq!(cpu.steps_total, 0);
    assert!(cpu.abort_message.is_none());
    let r = cpu.run_until_break(10).unwrap();
    assert!(r.halted);
    assert!(r.error.is_none());
    assert_eq!(cpu.regs.read_gpr(0, true), 7);
}

#[test]
fn reset_clears_the_step_budget_and_abort_message() {
    let mut cpu = Cpu::new();
    cpu.steps_total = 12_345;
    cpu.abort_message = Some("stale".to_string());
    cpu.reset();
    assert_eq!(cpu.steps_total, 0);
    assert!(cpu.abort_message.is_none());
}

// -- memory cap hit inside the hosted write paths --

#[test]
fn host_stub_write_past_page_cap_aborts_calmly() {
    use crate::hosted::{HostContext, HostOutcome};
    use crate::memory::MAX_MAPPED_PAGES;
    // A libc-style stub that writes into a fresh, unmapped page. At the
    // page cap that write raises a Write MemoryFault, exactly as a real
    // buffer-filling routine (scanf/read) would near the cap.
    fn writes_fresh_page(
        ctx: &mut HostContext<'_>,
    ) -> Result<HostOutcome, crate::errors::EmuError> {
        ctx.mem.write_u32(0x2000_0000, 0)?;
        Ok(HostOutcome::Continue)
    }
    let mut cpu = Cpu::new();
    // Fill the page budget so the stub's write would map one page too many.
    let baseline = cpu.mem.mapped_page_count();
    for i in 0..(MAX_MAPPED_PAGES - baseline) {
        cpu.mem.map_page(0x1000_0000 + (i as u64) * 4096);
    }
    let stub_addr = cpu.host.register("cap_writer", writes_fresh_page);
    cpu.regs.write_pc(stub_addr);
    cpu.regs.write_gpr(30, true, CODE_BASE);
    let r = cpu.step().unwrap();
    assert!(r.halted, "a cap hit in a libc stub must halt");
    assert_eq!(
        r.error.as_deref(),
        Some(MEMORY_CAP_MESSAGE),
        "a libc-path cap hit must carry the calm memory-cap message"
    );
    assert_eq!(cpu.abort_message.as_deref(), Some(MEMORY_CAP_MESSAGE));
    assert_eq!(r.outcome, StepOutcome::Halted);
}

#[test]
fn the_memory_cap_message_reads_in_full_and_quotes_the_layout_sizes() {
    assert_eq!(
        MEMORY_CAP_MESSAGE,
        "stopped: the program asked for more memory than the playground gives it (8 MiB of \
         stack and 16 MiB of heap)"
    );
    // The text spells the sizes out rather than formatting them, so this keeps it true.
    use crate::hosted::heap::{HEAP_BASE, HEAP_LIMIT};
    const MIB: u64 = 1024 * 1024;
    let (stack, heap) = (STACK_BASE - STACK_FLOOR, HEAP_LIMIT - HEAP_BASE);
    assert_eq!((stack % MIB, heap % MIB), (0, 0), "both are a whole number of MiB");
    let sizes = format!("({} MiB of stack and {} MiB of heap)", stack / MIB, heap / MIB);
    assert!(MEMORY_CAP_MESSAGE.contains(&sizes));
}

#[test]
fn syscall_write_past_page_cap_aborts_calmly() {
    use crate::memory::MAX_MAPPED_PAGES;
    let mut cpu = Cpu::new();
    // `svc #0` with x8 = read(63) dispatches the read syscall, which
    // copies stdin into the buffer pointed at by x1.
    cpu.load_program(&[encode_svc(0)]);
    cpu.push_stdin(b"data");
    // Fill the page budget so the read's buffer write maps one page too many.
    let baseline = cpu.mem.mapped_page_count();
    for i in 0..(MAX_MAPPED_PAGES - baseline) {
        cpu.mem.map_page(0x1000_0000 + (i as u64) * 4096);
    }
    cpu.regs.write_gpr(8, true, 63); // SYS_READ
    cpu.regs.write_gpr(0, true, 0); // fd 0 (stdin)
    cpu.regs.write_gpr(1, true, crate::layout::HEAP_BASE); // unmapped buffer at the cap
    cpu.regs.write_gpr(2, true, 4); // count
    let r = cpu.step().unwrap();
    assert!(r.halted, "a cap hit in a syscall must halt");
    assert_eq!(
        r.error.as_deref(),
        Some(MEMORY_CAP_MESSAGE),
        "a syscall-path cap hit must carry the calm memory-cap message"
    );
    assert_eq!(cpu.abort_message.as_deref(), Some(MEMORY_CAP_MESSAGE));
}

#[test]
fn step_counts_past_two_to_the_thirty_second_reach_every_stamp_exactly() {
    // A terminal session paced by sleeps can take more than 2^32 steps, and
    // the wasm hands each count over as an f64, exact below 2^53.
    const SRC: &str = r#"
        .data
fmt:    .string "hi\n"
        .text
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        ldr     x0, =fmt
        bl      printf
        bl      stray
        nop
skipped:
        ldp     x29, x30, [sp], 16
        ret
stray:
        ldr     x30, =skipped
        ret
"#;
    let mut cpu = Cpu::new();
    let image = crate::frontend::pipeline::assemble_hosted(SRC, &cpu.host).expect("assembles");
    cpu.load_linked_image(&image).expect("loads");
    let layout = crate::frames::layout::frame_layout(SRC, &image, &cpu.mem);
    cpu.steps_taken = (1 << 32) - 3;
    cpu.stdout_seen = (1 << 32) - 1;

    // The printf call's card carries the step that made it.
    while crate::call_card(&cpu).is_empty() {
        cpu.step().unwrap();
    }
    let at = cpu.steps_taken();
    assert!(at > 1 << 32, "the call came after 2^32: {at}");
    assert_eq!(crate::call_card(&cpu)[1], at as f64);
    assert_eq!(cpu.stdout_seen(), (1 << 32) + 2);

    // Back puts the count back by exactly one across 2^32, and forward again.
    cpu.step_back();
    assert_eq!(cpu.steps_taken(), at - 1);
    cpu.step().unwrap();
    assert_eq!(cpu.steps_taken(), at);

    // stray returns past its caller's next line: the bad return's stamp.
    let r = cpu.run_until_break(100).unwrap();
    assert!(r.halted && r.error.is_none(), "{:?}", r.error);
    let bad = cpu.frames.bad_return().step;
    assert!(bad > at, "the stray ret came later: {bad}");
    let view = crate::frames::view_numbers(&crate::frames::frame_view(&cpu, &layout));
    assert_eq!(view[0], cpu.steps_taken() as f64);
    assert_eq!(view[5], bad as f64);
}

#[test]
fn the_budget_counters_are_64_bit_on_every_target() {
    // usize is 32 bits on wasm32, where a long terminal session's totals
    // would wrap while every native test passed.
    let cpu = Cpu::new();
    let _: [u64; 5] = [
        cpu.steps_total,
        cpu.steps_taken,
        cpu.refund_steps_total,
        cpu.output_total,
        cpu.refund_output_total,
    ];
}

fn load_hosted(src: &str) -> Cpu {
    let mut cpu = Cpu::new();
    let image = crate::frontend::pipeline::assemble_hosted(src, &cpu.host).expect("assembles");
    cpu.load_linked_image(&image).expect("loads");
    cpu
}

/// Five steps and a 1 ms nanosleep a pass, forever.
const PACED_PASS: &str = "
        .data
pause:  .dword 0
        .dword 1000000
        .text
        .global main
main:
tick:
        ldr     x0, =pause
        mov     x1, 0
        mov     x8, 101
        svc     0
        b       tick
";

/// 100 bytes written and a 1 ms nanosleep a pass: exactly the output refill.
const PACED_PRINT: &str = "
        .data
pause:  .dword 0
        .dword 1000000
line:   .skip 100
        .text
        .global main
main:
tick:
        mov     x0, 1
        ldr     x1, =line
        mov     x2, 100
        mov     x8, 64
        svc     0
        ldr     x0, =pause
        mov     x1, 0
        mov     x8, 101
        svc     0
        b       tick
";

/// Runs one sleep's worth at a time, `sleeps` times or to a halt: its error.
fn run_sleeps(cpu: &mut Cpu, sleeps: u64) -> Option<String> {
    for _ in 0..sleeps {
        let r = cpu.run_until_break(1_000_000).unwrap();
        cpu.take_stdout();
        if r.halted {
            return Some(r.error.unwrap_or_default());
        }
    }
    None
}

#[test]
fn real_time_is_off_until_set_and_load_and_reset_clear_it() {
    let mut cpu = load_hosted(PACED_PASS);
    assert!(!cpu.real_time);
    cpu.real_time = true;
    let image = crate::frontend::pipeline::assemble_hosted(PACED_PASS, &cpu.host).unwrap();
    cpu.load_linked_image(&image).unwrap();
    assert!(!cpu.real_time, "a load starts the next program without it");
    cpu.real_time = true;
    cpu.reset();
    assert!(!cpu.real_time, "so does a reset");
}

#[test]
fn a_sleep_under_real_time_is_charged_only_what_it_credits() {
    // The first pass credits the 4 steps before its sleep, each later one 5;
    // without real time every 1 ms sleep is charged its full 1,000.
    for (real_time, charged) in [(false, 1_000 * 1_000), (true, 5 * 1_000 - 1)] {
        let mut cpu = load_hosted(PACED_PASS);
        cpu.real_time = real_time;
        assert_eq!(run_sleeps(&mut cpu, 1_000), None);
        assert_eq!(cpu.refund_steps_total, charged, "real time {real_time}");
    }
}

#[test]
fn real_time_runs_on_past_todays_lifetime_caps() {
    // Seeded as a session that has already spent today's caps, 200M steps
    // and 4 MiB of refunds, with the output budget nearly spent too.
    for real_time in [false, true] {
        let mut cpu = load_hosted(PACED_PRINT);
        cpu.real_time = real_time;
        cpu.refund_steps_total = MAX_REFUND_STEPS;
        cpu.refund_output_total = MAX_REFUND_OUTPUT_BYTES;
        cpu.output_total = MAX_OUTPUT_BYTES - 500;
        let stop = run_sleeps(&mut cpu, 100_000);
        if real_time {
            assert_eq!(stop, None, "10 MB more at the refill rate meets no wall");
            assert_eq!(cpu.stdout_seen(), 100_000 * 100);
            assert!(cpu.refund_steps_total > MAX_REFUND_STEPS, "the step refund went on");
        } else {
            assert_eq!(stop, Some(output_ceiling_message()));
        }
    }
}

#[test]
fn real_time_prints_past_eight_mib_at_the_refill_rate() {
    // Unseeded: 100,000 bytes and a 1 s sleep a pass.
    const SECOND_PRINT: &str = "
        .data
pause:  .dword 1
        .dword 0
        .bss
buf:    .skip 100000
        .text
        .global main
main:
tick:
        mov     x0, 1
        ldr     x1, =buf
        movz    x2, 0x86a0
        movk    x2, 0x1, lsl 16
        mov     x8, 64
        svc     0
        ldr     x0, =pause
        mov     x1, 0
        mov     x8, 101
        svc     0
        b       tick
";
    for real_time in [false, true] {
        let mut cpu = load_hosted(SECOND_PRINT);
        cpu.real_time = real_time;
        let stop = run_sleeps(&mut cpu, 100);
        if real_time {
            assert_eq!(stop, None);
            assert_eq!(cpu.stdout_seen(), 100 * 100_000);
        } else {
            // 4 MiB plus 4 MiB of refunds, to the write that crossed it.
            assert_eq!(stop, Some(output_ceiling_message()));
            assert_eq!(cpu.stdout_seen(), 84 * 100_000);
        }
    }
}

#[test]
fn the_four_hour_step_cap_ends_a_real_time_session_with_its_own_message() {
    let mut cpu = load_hosted(PACED_PASS);
    cpu.real_time = true;
    cpu.refund_steps_total = REAL_TIME_REFUND_STEPS - 5_000;
    cpu.steps_total = MAX_TOTAL_STEPS - 20_000;
    assert_eq!(run_sleeps(&mut cpu, 100_000).as_deref(), Some(SESSION_CAP_MESSAGE));
    assert_eq!(cpu.refund_steps_total, REAL_TIME_REFUND_STEPS);
}

#[test]
fn the_four_hour_byte_cap_ends_a_real_time_session_at_the_output_wall() {
    let mut cpu = load_hosted(PACED_PRINT);
    cpu.real_time = true;
    cpu.refund_output_total = REAL_TIME_REFUND_OUTPUT_BYTES;
    cpu.output_total = MAX_OUTPUT_BYTES - 500;
    assert_eq!(run_sleeps(&mut cpu, 100).as_deref(), Some(SESSION_CAP_MESSAGE));
    // The same spent budget without real time is today's flood.
    let mut cpu = load_hosted(PACED_PRINT);
    cpu.refund_output_total = MAX_REFUND_OUTPUT_BYTES;
    cpu.output_total = MAX_OUTPUT_BYTES - 500;
    assert_eq!(run_sleeps(&mut cpu, 100), Some(output_ceiling_message()));
}

#[test]
fn a_cpu_bound_loop_under_real_time_stops_with_todays_message() {
    let mut cpu = Cpu::new();
    cpu.load_program(&[0x1400_0000]); // b .
    cpu.real_time = true;
    cpu.steps_total = MAX_TOTAL_STEPS - 10;
    let r = cpu.run_until_break(100).unwrap();
    assert_eq!(r.error, Some(step_ceiling_message()));
}

#[test]
fn a_paused_ring_leaves_no_step_back_across_a_real_time_sleep() {
    // The web pauses the ring before it turns real time on and turns real
    // time off before it resumes the ring, so Back never crosses a sleep
    // credited under real time.
    let mut cpu = load_hosted(PACED_PASS);
    cpu.snapshots_paused = true;
    cpu.real_time = true;
    assert_eq!(run_sleeps(&mut cpu, 3), None);
    assert!(!cpu.can_step_back());
}

/// `main` with `buf` holding `fill` bytes of 'A', then `call` repeated
/// `rounds` times with the round count in x20, then a return. `data` adds
/// to the data section.
fn library_loop(data: &str, fill: u64, rounds: u64, setup: &str, call: &str) -> String {
    format!(
        "
        .data
path:   .asciz \"in.txt\"
mode:   .asciz \"r\"
fmt:    .asciz \"%s\"
comma:  .asciz \",\"
{data}
        .bss
buf:    .skip   {}
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        ldr     x0, =buf
        mov     w1, 65
        ldr     x2, ={fill}
        bl      memset
        {setup}
        mov     x20, 0
        ldr     x21, ={rounds}
again:  {call}
        add     x20, x20, 1
        cmp     x20, x21
        b.lo    again
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
",
        fill + 16
    )
}

#[test]
fn a_run_hands_back_once_its_library_calls_have_done_a_run_of_work() {
    // The most library-call work one run_until_break may do before it
    // returns, so the host can read Pause and Reset.
    const LIMIT: u64 = 16 << 20;
    assert_eq!(MAX_HOST_WORK_PER_RUN, LIMIT);
    let open ="ldr x0, =path\n ldr x1, =mode\n bl fopen\n mov x19, x0";
    let mut over = Vec::new();
    for size in [16u64 << 10, 128 << 10, 512 << 10] {
        let loops = [
            ("write to a closed fd", "", format!("mov x0, 99\n ldr x1, =buf\n ldr x2, ={size}\n mov x8, 64\n svc 0")),
            ("strlen", "", "ldr x0, =buf\n bl strlen".to_string()),
            ("snprintf with size 0", "", "mov x0, 0\n mov x1, 0\n ldr x2, =fmt\n ldr x3, =buf\n bl snprintf".to_string()),
            ("strtok", "", "ldr x0, =buf\n ldr x1, =comma\n bl strtok".to_string()),
            ("fwrite to a read-only stream", open, format!("ldr x0, =buf\n mov x1, 1\n ldr x2, ={size}\n mov x3, x19\n bl fwrite")),
            ("memcmp of equal buffers", "", format!("ldr x0, =buf\n ldr x1, =buf\n ldr x2, ={size}\n bl memcmp")),
            ("strncmp of equal strings", "", format!("ldr x0, =buf\n ldr x1, =buf\n ldr x2, ={size}\n bl strncmp")),
        ];
        for (name, setup, call) in loops {
            // Four limits' worth, so a run that never hands back finishes.
            let mut cpu = load_hosted(&library_loop("", size, 4 * LIMIT / size, setup, &call));
            cpu.snapshots_paused = true;
            assert!(cpu.upload_vfs_file("in.txt".into(), b"x".to_vec()));
            let started = std::time::Instant::now();
            let r = cpu.run_until_break(u32::MAX).unwrap();
            let rounds = cpu.regs.read_gpr(20, true);
            if r.halted || rounds * size > LIMIT + size {
                over.push(format!("{name}, {size} bytes a call: {rounds} calls, halted {}", r.halted));
            }
            assert!(started.elapsed().as_secs() < 10, "{name}, {size} bytes a call");
        }
    }
    // malloc and free walk and shift the free list: `holes` 16-byte gaps
    // a 32-byte request never fits.
    for holes in [1u64 << 10, 8 << 10, 64 << 10] {
        let per_round = 2 * holes;
        let mut cpu = load_hosted(&library_loop("", 16, 4 * LIMIT / per_round, "", "mov x0, 32\n bl malloc\n bl free"));
        cpu.snapshots_paused = true;
        let blocks: Vec<u64> = (0..2 * holes).map(|_| cpu.heap.alloc(16).unwrap()).collect();
        for at in blocks.iter().step_by(2) {
            cpu.heap.release(*at).unwrap();
        }
        let r = cpu.run_until_break(u32::MAX).unwrap();
        let rounds = cpu.regs.read_gpr(20, true);
        if r.halted || rounds * per_round > LIMIT + per_round {
            over.push(format!("malloc and free over {holes} holes: {rounds} rounds, halted {}", r.halted));
        }
    }
    // fopen compares its path with the name of every file.
    let folders = "../".repeat(1364);
    let per_round = 16 * (folders.len() as u64 + 1);
    let mut cpu = load_hosted(&library_loop("", 16, 4 * LIMIT / per_round, "", "ldr x0, =path\n ldr x1, =mode\n bl fopen"));
    cpu.snapshots_paused = true;
    for name in 'a'..='p' {
        cpu.vfs.insert(format!("{folders}{name}"), Vec::new());
    }
    let r = cpu.run_until_break(u32::MAX).unwrap();
    let rounds = cpu.regs.read_gpr(20, true);
    if r.halted || rounds * per_round > LIMIT + per_round {
        over.push(format!("fopen beside 16 long names: {rounds} calls, halted {}", r.halted));
    }
    // And each part of its path, one folder deeper at a time.
    let folders = "a/".repeat(256);
    let per_round = 128 * 16 * (folders.len() as u64 + 1);
    let deep = format!("deep: .asciz \"{}\"", &folders[..255]);
    let mut cpu = load_hosted(&library_loop(&deep, 16, 4 * LIMIT / per_round, "", "ldr x0, =deep\n ldr x1, =mode\n bl fopen"));
    cpu.snapshots_paused = true;
    for name in 'a'..='p' {
        cpu.vfs.insert(format!("{folders}{name}"), Vec::new());
    }
    let r = cpu.run_until_break(u32::MAX).unwrap();
    let rounds = cpu.regs.read_gpr(20, true);
    if r.halted || rounds * per_round > LIMIT + per_round {
        over.push(format!("fopen of a deep path beside 16 deep names: {rounds} calls, halted {}", r.halted));
    }
    assert!(over.is_empty(), "one run did over {LIMIT} units of library work: {over:#?}");
}

/// How long `src` takes to run to its end, with in.txt holding `file`.
fn time_to_finish(src: &str, file: Vec<u8>) -> std::time::Duration {
    let mut cpu = load_hosted(src);
    cpu.snapshots_paused = true;
    assert!(cpu.upload_vfs_file("in.txt".into(), file));
    let started = std::time::Instant::now();
    let r = cpu.run_until_break(u32::MAX).unwrap();
    assert!(r.halted && r.error.is_none(), "{:?}", r.error);
    started.elapsed()
}

#[test]
fn string_and_file_calls_take_time_in_step_with_what_they_read() {
    // Each call reads under a megabyte; the slow forms did work that grew
    // with the product of two sizes, or with the whole file per read.
    let budget = std::time::Duration::from_millis(250);
    let mut slow = Vec::new();
    for size in [64u64 << 10, 128 << 10, 256 << 10] {
        // A haystack of 'A's and a needle of 'A's that ends in 'B'.
        let data = format!("hay: .space {}, 65\n .byte 0\nneedle: .space {}, 65\n .asciz \"B\"", 2 * size, size - 1);
        let src = library_loop(&data, 16, 1, "", "ldr x0, =hay\n ldr x1, =needle\n bl strstr");
        let took = time_to_finish(&src, Vec::new());
        if took >= budget {
            slow.push(format!("strstr, {size}-byte needle: {took:?}"));
        }

        // A token of 'A's split on a delimiter string of commas.
        let data = format!("token: .space {}, 65\n .byte 0\ndelims: .space {size}, 44\n .byte 0", 256 << 10);
        let src = library_loop(&data, 16, 1, "", "ldr x0, =token\n ldr x1, =delims\n bl strtok");
        let took = time_to_finish(&src, Vec::new());
        if took >= budget {
            slow.push(format!("strtok, {size} delimiters: {took:?}"));
        }

        // 2,000 one-byte reads of a file sixteen times the size.
        let open = "mov x0, -100\n ldr x1, =path\n mov x2, 0\n mov x8, 56\n svc 0\n mov x19, x0";
        let src = library_loop("", 16, 2000, open, "mov x0, x19\n ldr x1, =buf\n mov x2, 1\n mov x8, 63\n svc 0");
        let took = time_to_finish(&src, vec![b'A'; 16 * size as usize]);
        if took >= budget {
            slow.push(format!("2,000 reads, {} KiB file: {took:?}", (16 * size) >> 10));
        }
    }
    assert!(slow.is_empty(), "over {budget:?}: {slow:#?}");
}

/// Opens f.txt (O_RDWR|O_CREAT|O_APPEND) and adds a g to it.
const ADD_G: &str = r#"
path:   .string "f.txt"
        .balign 4
        .global main
main:   mov     w0, -100
        ldr     x1, =path
        mov     w2, 02102
        mov     w3, 0644
        mov     x8, 56
        svc     0
        mov     w19, w0
        str     x30, [sp, -16]!
        mov     w9, 'g'
        strb    w9, [sp, 8]
        add     x1, sp, 8
        mov     x2, 1
        mov     x8, 64
        svc     0
        mov     w0, 0
        ldr     x30, [sp], 16
        ret
"#;

/// Steps until f.txt is what `now` says; None is no such file.
fn step_until(cpu: &mut Cpu, now: Option<&[u8]>) {
    while cpu.vfs.get("f.txt").map(Vec::as_slice) != now {
        assert!(!cpu.halted, "f.txt was never {now:?}");
        cpu.step().unwrap();
    }
}

#[test]
fn stepping_back_undoes_an_upload_or_a_removal_made_after_the_step() {
    let file = |cpu: &Cpu| cpu.vfs.get("f.txt").cloned();
    for replaced in [None, Some(b"new".to_vec()), Some(vec![7; MAX_SNAPSHOT_SIDE_BYTES])] {
        let mut cpu = load_hosted(ADD_G);
        assert!(cpu.upload_vfs_file("f.txt".into(), b"abcdef".to_vec()));
        step_until(&mut cpu, Some(b"abcdefg"));
        match &replaced {
            Some(data) => assert!(cpu.upload_vfs_file("f.txt".into(), data.clone())),
            None => assert!(cpu.delete_vfs_file("f.txt")),
        }
        cpu.step().unwrap();
        cpu.step_back();
        assert_eq!(file(&cpu), replaced, "the step after it left the file alone");
        cpu.step_back();
        assert_eq!(file(&cpu), Some(b"abcdef".to_vec()));
    }
    // More than a frame may hold ends the history, as a step's own change does.
    let mut cpu = load_hosted(ADD_G);
    cpu.step().unwrap();
    assert!(cpu.upload_vfs_file("f.txt".into(), vec![7; MAX_SNAPSHOT_SIDE_BYTES + 1]));
    assert!(cpu.can_step_back());
    assert!(cpu.delete_vfs_file("f.txt"));
    assert!(!cpu.can_step_back());
}

#[test]
fn stepping_back_leaves_what_an_unrecorded_run_wrote() {
    let mut cpu = load_hosted(ADD_G);
    cpu.snapshots_paused = true;
    step_until(&mut cpu, Some(b"g"));
    cpu.snapshots_paused = false;
    cpu.step().unwrap();
    cpu.step_back();
    assert_eq!(cpu.vfs["f.txt"], b"g");
}

#[test]
fn an_empty_file_the_program_makes_is_told_and_goes_with_a_step_back() {
    let mut cpu = load_hosted(ADD_G);
    step_until(&mut cpu, Some(b""));
    assert_eq!(cpu.file_log.changed, ["f.txt"]);
    cpu.step_back();
    assert!(cpu.vfs.is_empty());
}

#[test]
fn a_loaded_save_brings_its_files() {
    let mut cpu = load_hosted(ADD_G);
    step_until(&mut cpu, Some(b""));
    cpu.save_state("opened");
    step_until(&mut cpu, Some(b"g"));
    assert!(cpu.upload_vfs_file("later.txt".into(), b"x".to_vec()));
    assert!(cpu.load_state("opened"));
    assert_eq!(cpu.vfs, [("f.txt".to_string(), Vec::new())].into());
    step_until(&mut cpu, Some(b"g"));
}
