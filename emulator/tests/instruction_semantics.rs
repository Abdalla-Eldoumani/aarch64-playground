//! Instruction edge cases, run through the hosted pipeline: flags at the
//! signed/unsigned boundaries, division by zero (zero on AArch64, never a
//! trap), writeback one step at a time, single precision, NaN rules, and
//! encodings checked word for word against GNU as.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;

/// Assemble hosted source and load it, ready to step from `main`.
fn assemble(src: &str) -> Cpu {
    let mut cpu = Cpu::new();
    let image =
        assemble_hosted(src, &cpu.host).unwrap_or_else(|e| panic!("assembly failed: {e}"));
    cpu.load_linked_image(&image).expect("load failed");
    cpu
}

/// Assemble, load, and run to halt.
fn run(src: &str) -> Cpu {
    let mut cpu = assemble(src);
    let r = cpu.run_until_break(1_000_000).expect("run failed");
    assert!(r.halted, "program did not halt within the step budget");
    cpu
}

// ---------------------------------------------------------------------------
// cmp flag patterns at the boundaries. mov / cset / add / svc never write
// NZCV, so the flags left at halt are the last cmp's own result.
// ---------------------------------------------------------------------------

#[test]
fn cmp_equal_operands_sets_z_and_c() {
    let src = r#"
.text
.global main
main:
    mov     w1, 7
    mov     w2, 7
    cmp     w1, w2
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    let f = cpu.regs.nzcv;
    assert!(!f.n);
    assert!(f.z, "equal operands set z");
    assert!(f.c, "c is not-borrow, so equality sets it");
    assert!(!f.v);
}

#[test]
fn cmp_borrow_sets_n_and_clears_c() {
    let src = r#"
.text
.global main
main:
    mov     w1, 3
    mov     w2, 5
    cmp     w1, w2
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    let f = cpu.regs.nzcv;
    assert!(f.n, "3 - 5 is negative");
    assert!(!f.z);
    assert!(!f.c, "unsigned borrow clears c");
    assert!(!f.v, "no signed overflow for small operands");
}

#[test]
fn cmp_unsigned_and_signed_orders_diverge_at_minus_one() {
    // w2 = -1 is 0xFFFFFFFF unsigned: 1 sits below it unsigned (lo) but
    // above it signed (gt). Both csets must agree with that split.
    let src = r#"
.text
.global main
main:
    mov     w1, 1
    mov     w2, -1
    cmp     w1, w2
    cset    w3, lo
    cset    w4, gt
    add     w0, w3, w4
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.exit_code(), Some(2), "lo and gt are both true");
    let f = cpu.regs.nzcv;
    assert!(!f.n, "1 - (-1) = 2 keeps n clear");
    assert!(!f.z);
    assert!(!f.c, "1 < 0xFFFFFFFF unsigned, so c clears");
    assert!(!f.v);
}

#[test]
fn cmp_signed_overflow_sets_v_and_keeps_lt_true() {
    // INT_MIN - 1 wraps to INT_MAX: n clears but v sets, so lt (n != v)
    // still reports INT_MIN < 1.
    let src = r#"
.text
.global main
main:
    mov     w1, 0x80000000
    mov     w2, 1
    cmp     w1, w2
    cset    w3, vs
    cset    w4, lt
    cset    w5, pl
    add     w0, w3, w4
    add     w0, w0, w5
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.exit_code(), Some(3), "vs, lt, and pl are all true");
    let f = cpu.regs.nzcv;
    assert!(!f.n, "the wrapped result 0x7FFFFFFF is positive");
    assert!(!f.z);
    assert!(f.c, "0x80000000 >= 1 unsigned, so no borrow");
    assert!(f.v, "signed overflow");
}

// ---------------------------------------------------------------------------
// division by zero
// ---------------------------------------------------------------------------
// (The conditional-branch fall-through direction lives in acceptance.rs's
// every_conditional_branch, which walks the shared condition table in both
// directions under both spellings.)

#[test]
fn division_by_zero_produces_zero_not_a_fault() {
    // Both division flavors define x / 0 = 0 on AArch64; the emulator
    // pins that rather than trapping.
    let src = r#"
.text
.global main
main:
    mov     w1, 42
    mov     w2, 0
    udiv    w3, w1, w2
    mov     w4, -9
    sdiv    w5, w4, w2
    cmp     w3, 0
    cset    w6, eq
    cmp     w5, 0
    cset    w7, eq
    add     w0, w6, w7
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.exit_code(), Some(2), "both quotients are zero");
    assert_eq!(cpu.regs.read_gpr(3, false), 0);
    assert_eq!(cpu.regs.read_gpr(5, false), 0);
}

// ---------------------------------------------------------------------------
// multiply-accumulate
// ---------------------------------------------------------------------------

#[test]
fn madd_accumulates_and_msub_computes_remainders() {
    let src = r#"
.text
.global main
main:
    mov     w1, 6
    mov     w2, 7
    mov     w3, 8
    madd    w4, w1, w2, w3
    mov     w5, 47
    mov     w6, 10
    udiv    w7, w5, w6
    msub    w9, w7, w6, w5
    add     w0, w4, w9
    mov     x8, 93
    svc     0
"#;
    // madd: 8 + 6*7 = 50; udiv: 47/10 = 4; msub: 47 - 4*10 = 7.
    let cpu = run(src);
    assert_eq!(cpu.exit_code(), Some(57));
    assert_eq!(cpu.regs.read_gpr(4, false), 50, "madd result");
    assert_eq!(cpu.regs.read_gpr(9, false), 7, "msub remainder");
}

// ---------------------------------------------------------------------------
// stp/ldp writeback, one step at a time
// ---------------------------------------------------------------------------

#[test]
fn stp_pre_index_and_ldp_post_index_write_back_sp() {
    let src = r#"
.text
.global main
main:
    stp     x29, x30, [sp, -16]!
    mov     x29, sp
    mov     w0, 3
    ldp     x29, x30, [sp], 16
    ret
"#;
    let mut cpu = assemble(src);
    let sp0 = cpu.regs.read_sp();
    let fp0 = cpu.regs.read_gpr(29, true);
    let lr0 = cpu.regs.read_gpr(30, true);

    cpu.step().expect("stp steps");
    assert_eq!(cpu.regs.read_sp(), sp0 - 16, "pre-index writes the base back first");
    assert_eq!(cpu.mem.read_u64(sp0 - 16).unwrap(), fp0, "x29 stored at [sp]");
    assert_eq!(cpu.mem.read_u64(sp0 - 8).unwrap(), lr0, "x30 stored at [sp, 8]");

    cpu.step().expect("mov x29, sp steps");
    assert_eq!(cpu.regs.read_gpr(29, true), sp0 - 16, "the frame pointer takes the new sp");

    cpu.step().expect("mov w0, 3 steps");
    cpu.step().expect("ldp steps");
    assert_eq!(cpu.regs.read_sp(), sp0, "post-index writes the base back after the access");
    assert_eq!(cpu.regs.read_gpr(29, true), fp0, "x29 restored");
    assert_eq!(cpu.regs.read_gpr(30, true), lr0, "x30 restored");

    let r = cpu.run_until_break(1_000).expect("run to halt");
    assert!(r.halted, "ret lands on the main-return sentinel and exits");
    assert_eq!(cpu.exit_code(), Some(3), "w0 becomes the exit code");
}

#[test]
fn ldrsw_post_index_sign_extends_and_advances_the_base() {
    // The values and base deltas csarm's ldrs_writeback probe printed.
    // -1 is what proves the sign extension survived the new decode path:
    // a copy of the plain-load arm without the inner opc would emit an
    // LDR and load 0x00000000ffffffff.
    let src = r#"
.data
vals:   .word   -1, -2, -3

.text
.global main
main:
    ldr     x1, =vals
    mov     x9, x1
    ldrsw   x0, [x1], 4
    ldrsw   x2, [x1], 4
    ldrsw   x3, [x1, -4]!
    ldrsw   x4, [x1, -4]
    mov     w0, 0
    ret
"#;
    let mut cpu = assemble(src);
    cpu.step().expect("ldr x1, =vals steps");
    cpu.step().expect("mov x9, x1 steps");
    let base = cpu.regs.read_gpr(9, true);

    cpu.step().expect("first ldrsw steps");
    assert_eq!(cpu.regs.read_gpr(0, true) as i64, -1);
    assert_eq!(cpu.regs.read_gpr(1, true), base + 4, "post-index advances the base");

    cpu.step().expect("second ldrsw steps");
    assert_eq!(cpu.regs.read_gpr(2, true) as i64, -2);
    assert_eq!(cpu.regs.read_gpr(1, true), base + 8);

    cpu.step().expect("pre-index ldrsw steps");
    // Pre-index updates the base FIRST, so this rereads vals[1].
    assert_eq!(cpu.regs.read_gpr(3, true) as i64, -2);
    assert_eq!(cpu.regs.read_gpr(1, true), base + 4);

    cpu.step().expect("unscaled ldrsw steps");
    assert_eq!(cpu.regs.read_gpr(4, true) as i64, -1);
    assert_eq!(cpu.regs.read_gpr(1, true), base + 4, "the unscaled form leaves the base alone");

    let r = cpu.run_until_break(1_000).expect("run to halt");
    assert!(r.halted);
}

#[test]
fn a_pair_offset_past_i64_max_wraps_in_every_index_mode() {
    // A 64-bit adder wraps; the sum used to trip Rust's overflow check instead.
    let step_pair = |line: &str| {
        let mut cpu = assemble(&format!(
            ".text\n.global main\nmain:\n    mov x3, 0x7fffffffffffffff\n    {line}\n    ret\n"
        ));
        cpu.step().expect("mov steps");
        // No program has memory there; let the store land, so its base is written back.
        cpu.mem.set_data_end(None);
        let _ = cpu.step();
        cpu
    };
    let cpu = step_pair("stp x13, x4, [x3], 200");
    assert_eq!(cpu.regs.read_gpr(3, true), 0x8000_0000_0000_00c7, "{:?}", cpu.abort_message);
    for (line, at) in [
        ("ldp w1, w2, [x3, 244]!", "0x80000000000000f3"),
        ("ldp w27, w17, [x3, 92]", "0x800000000000005b"),
    ] {
        let cpu = step_pair(line);
        let msg = cpu.abort_message.clone().unwrap_or_default();
        assert!(msg.contains(&format!("tried to read {at}")), "{line}: {msg}");
    }
}

// ---------------------------------------------------------------------------
// single precision (S registers) through the full pipeline: the course
// teaches s/d as two views of one register file, with fcvt bridging them
// and plain %f meaning a 4-byte float.
// ---------------------------------------------------------------------------

#[test]
fn single_precision_scanf_compute_fcvt_printf_flow() {
    // scanf %f stores a 4-byte float; the program reads it into s0,
    // halves it in single precision, widens with fcvt, and prints it as
    // the double printf expects. It is the flow a C `float` takes through
    // scanf, arithmetic, and printf.
    let src = r#"
define(fp, x29)
define(lr, x30)

alloc = -(16 + 16) & -16
dealloc = -alloc
val_s = 16

        .data
fmt_in:  .string "%f"
fmt_out: .string "half = %.2f\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, alloc]!
        mov     fp, sp

        ldr     x0, =fmt_in
        add     x1, fp, val_s
        bl      scanf

        ldr     s0, [fp, val_s]
        fmov    s1, 0.5
        fmul    s2, s0, s1
        fcvt    d0, s2
        ldr     x0, =fmt_out
        bl      printf

        mov     x0, 0
        ldp     fp, lr, [sp], dealloc
        ret
"#;
    let mut cpu = assemble(src);
    cpu.push_stdin(b"9.0\n");
    let r = cpu.run_until_break(1_000_000).expect("run failed");
    assert!(r.halted, "program did not halt");
    assert_eq!(cpu.exit_code(), Some(0));
    let out = String::from_utf8(cpu.take_stdout()).unwrap();
    assert_eq!(out, "half = 4.50\n");
}

#[test]
fn single_precision_arithmetic_rounds_in_f32_end_to_end() {
    // 16777216 + 1 stays 16777216 in single precision (the f32 integer
    // ceiling); a double-precision path would print 16777217.
    let src = r#"
        .text
        .global main
main:
        mov     w1, 0x100
        lsl     w1, w1, 16
        scvtf   s0, w1
        fmov    s1, 1.0
        fadd    s2, s0, s1
        fcvt    d0, s2
        mov     x8, 93
        mov     x0, 0
        svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.regs.read_fpr_f64(0), 16_777_216.0);
    // The s write cleared the upper half of the register before fcvt.
    assert_eq!(cpu.regs.read_fpr_bits(2), (16_777_216.0f32).to_bits() as u64);
}

#[test]
fn fsqrt_takes_roots_in_both_widths_end_to_end() {
    // The three cases a student meets: an exact root, zero, and a negative
    // operand, which IEEE answers with NaN rather than a trap. The S form
    // rounds in single precision like the rest of the FP set.
    let src = r#"
        .text
        .global main
main:
        fmov    d16, 9.0
        fsqrt   d17, d16            // 3.0
        fsub    d18, d16, d16       // 0.0
        fsqrt   d19, d18            // 0.0
        fmov    d20, 4.0
        fneg    d20, d20            // -4.0
        fsqrt   d21, d20            // NaN: no root of a negative
        fmov    s0, 2.0
        fmul    s1, s0, s0          // 4.0
        fsqrt   s2, s1              // 2.0
        mov     x8, 93
        mov     x0, 0
        svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.regs.read_fpr_f64(17), 3.0);
    assert_eq!(cpu.regs.read_fpr_f64(19), 0.0, "the root of zero is zero");
    assert!(cpu.regs.read_fpr_f64(21).is_nan(), "the root of a negative is NaN");
    assert_eq!(cpu.regs.read_fpr_f32(2), 2.0);
    // The S write zeroed the upper half, so the register holds f32 bits only.
    assert_eq!(cpu.regs.read_fpr_bits(2), (2.0f32).to_bits() as u64);
}

#[test]
fn conditional_compare_leaves_the_exact_nzcv_nibble() {
    // csarm's cond_compare probe read the flags back one nibble at a
    // time. The false path must write the literal in `pack`'s own bit
    // order (N Z C V, high bit first), and the taken path must leave what
    // a plain CMP would.
    let src = r#"
.text
.global main
main:
    mov     w0, 9
    cmp     w0, 1
    ccmp    w0, 0, 0, eq
    cmp     w0, 1
    ccmp    w0, 0, 1, eq
    cmp     w0, 1
    ccmp    w0, 0, 4, eq
    cmp     w0, 1
    ccmp    w0, 0, 8, eq
    cmp     w0, 1
    ccmp    w0, 0, 15, eq
    cmp     w0, 9
    ccmp    w0, 9, 0, eq
    cmp     w0, 9
    ccmp    w0, 20, 0, eq
    cmp     w0, 9
    ccmp    w0, 2, 0, eq
    mov     w0, 0
    ret
"#;
    let mut cpu = assemble(src);
    cpu.step().expect("mov w0, 9 steps");
    // The false-path literals, then the taken path's own flags: equal
    // (Z and C), less (N alone), greater (C alone).
    for (want, what) in [
        (0b0000u8, "literal 0"),
        (0b0001, "literal 1"),
        (0b0100, "literal 4"),
        (0b1000, "literal 8"),
        (0b1111, "literal 15"),
        (0b0110, "9 == 9"),
        (0b1000, "9 < 20"),
        (0b0010, "9 > 2"),
    ] {
        cpu.step().expect("cmp steps");
        cpu.step().expect("ccmp steps");
        assert_eq!(cpu.regs.nzcv.pack(), want, "{what}");
    }
    let r = cpu.run_until_break(1_000).expect("run to halt");
    assert!(r.halted);
}

#[test]
fn fp_to_int_saturates_at_the_destination_width() {
    // 5e9 fits an X destination and not a W one, which is the pair that
    // separates a per-width clamp from a single 64-bit one. NaN answers
    // zero in every mode, signed or not. Values from csarm's fp_to_int
    // probe; 5e9 needs a `.double` because no FMOV immediate reaches it.
    let src = r#"
.section .rodata
big:    .double 5e9
huge:   .double 1e30

.text
.global main
main:
    ldr     d0, big
    ldr     d1, huge
    fcvtzu  w1, d0
    fcvtzu  x2, d0
    fcvtzu  w3, d1
    fcvtzu  x4, d1
    fcvtzs  w5, d1
    fcvtzs  x6, d1
    fmov    d2, 4.0
    fneg    d2, d2
    fsqrt   d3, d2
    fcvtzu  w7, d3
    fcvtzu  x9, d3
    fcvtzs  x10, d3
    fcvtns  w11, d3
    fcvtnu  w12, d3
    mov     w0, 0
    ret
"#;
    let cpu = run(src);
    assert!(cpu.regs.read_fpr_f64(3).is_nan(), "the probe's NaN source");
    assert_eq!(cpu.regs.read_gpr(1, false), 4_294_967_295);
    assert_eq!(cpu.regs.read_gpr(2, true), 5_000_000_000);
    assert_eq!(cpu.regs.read_gpr(3, false), 4_294_967_295);
    assert_eq!(cpu.regs.read_gpr(4, true), u64::MAX);
    assert_eq!(cpu.regs.read_gpr(5, false) as i32, i32::MAX);
    assert_eq!(cpu.regs.read_gpr(6, true) as i64, i64::MAX);
    for reg in [7u8, 9, 10, 11, 12] {
        assert_eq!(cpu.regs.read_gpr(reg, true), 0, "NaN converts to zero (x{reg})");
    }
}

#[test]
fn unterminated_string_reports_itself_at_the_opening_line() {
    // A string missing its closing quote must say exactly that, at the
    // line where the quote opened, never swallowing following lines and
    // blaming a directive further down.
    let src = r#"        .text
msg:    .string "broken
        .global main
main:   mov     x0, 0
        ret
"#;
    let cpu = Cpu::new();
    let err = assemble_hosted(src, &cpu.host).expect_err("must not assemble");
    let text = err.to_string();
    assert!(
        text.contains("this text has no closing quote"),
        "error should name the real problem, got: {text}"
    );
    assert!(text.contains("line 2"), "error should blame line 2, got: {text}");
}

/// add/sub immediates, byte-matched against GNU as. The encoder used to
/// refuse all four of these: anything over 4095, the explicit `lsl #12`,
/// and a negative (which GAS re-spells as the opposite operation). The
/// reference words come from `aarch64-linux-gnu-as` on the same source.
#[test]
fn add_sub_immediates_encode_exactly_as_gas_does() {
    use aarch64_emulator::assembler::assemble;

    let cases: [(&str, u32); 5] = [
        // sub sp, sp, #0x1, lsl #12: the prologue that could not assemble
        ("sub sp, sp, 4096", 0xd140_07ff),
        ("add x0, x1, #1, lsl #12", 0x9140_0420),
        // GAS turns a negative into the opposite operation
        ("sub sp, sp, -16", 0x9100_43ff),
        ("add x4, x5, -16", 0xd100_40a4),
        // the largest unshifted immediate still encodes unshifted
        ("sub x2, x3, 4095", 0xd13f_fc62),
    ];

    for (src, expected) in cases {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(
            got[0], expected,
            "{src}: got {:#010x}, GAS emits {expected:#010x}",
            got[0]
        );
    }
}

/// Forms the course toolchain assembles that this encoder used to refuse
/// outright. Every expected word is what `aarch64-linux-gnu-as` emits for
/// the same source line.
#[test]
fn the_forms_gas_accepts_encode_to_the_words_gas_emits() {
    use aarch64_emulator::assembler::assemble;

    let cases = [
        // A bitmask constant is one ORR-immediate on the real assembler;
        // this used to be "immediate out of range for MOV".
        ("mov x0, 0x5555555555555555", 0xB200_F3E0u32),
        ("mov x0, 0x00ff00ff00ff00ff", 0xB200_9FE0),
        // ROR by an immediate is the EXTR alias; by a register it is RORV.
        ("ror x0, x1, 3", 0x93C1_0C20),
        ("ror w0, w1, 3", 0x1381_0C20),
        ("ror x0, x1, x2", 0x9AC2_2C20),
        // SBFX existed only as UBFX before, so signed extracts were an
        // "unknown mnemonic".
        ("sbfx x0, x1, 2, 4", 0x9342_1420),
        ("sbfx w0, w1, 2, 4", 0x1302_1420),
        // The extended-register form: the widening index behind every
        // array subscript. The shift-modifier parser rejected it.
        ("add x0, x1, w2, sxtw 2", 0x8B22_C820),
        ("add x0, x1, x2, uxtx 1", 0x8B22_6420),
        ("add w0, w1, w2, uxtb 1", 0x0B22_0420),
        ("add sp, x1, w2, uxtw 2", 0x8B22_483F),
        ("add x0, x1, w2, sxtw", 0x8B22_C020),
        ("sub x0, x1, w2, uxth 3", 0xCB22_2C20),
        ("adds x0, x1, w2, sxtb 4", 0xAB22_9020),
        // The extend reaches the CMP alias, which routes through the same
        // encoder with XZR as the destination.
        ("cmp x0, w1, sxtw 2", 0xEB21_C81F),
        // The plain shifted-register form must not have moved.
        ("add x0, x1, x2, lsl 2", 0x8B02_0820),
        ("ror x0, x1, 0", 0x93C1_0020),
    ];
    for (src, expected) in cases {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(
            got[0], expected,
            "{src}: got {:#010x}, GAS emits {expected:#010x}",
            got[0]
        );
    }

    // The small constants keep the encoding GAS picks for them, so adding
    // the bitmask fallback did not steal MOVZ/MOVN's cases.
    assert_eq!(assemble("mov x0, 0xffff0000").unwrap()[0], 0xD2BF_FFE0);
}

/// The words above have to decode back and execute, not just encode.
#[test]
fn ror_and_sbfx_and_extended_add_run_to_the_right_values() {
    let src = r#"
.text
.global main
main:
    mov     x1, 0x1234
    ror     x2, x1, 4
    mov     w3, 0x80
    sbfx    w4, w3, 4, 4
    mov     x5, 4
    mov     w6, -2
    add     x7, x5, w6, sxtw 1
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    // 0x1234 rotated right by 4 wraps the low nibble to the top.
    assert_eq!(cpu.regs.read_gpr(2, true), 0x4000_0000_0000_0123);
    // Bits [7:4] of 0x80 are 0b1000, sign-extended to -8.
    assert_eq!(cpu.regs.read_gpr(4, false) as u32 as i32, -8);
    // 4 + sign_extend(-2) * 2.
    assert_eq!(cpu.regs.read_gpr(7, true) as i64, 0);
}

#[test]
fn an_immediate_that_needs_more_than_a_shift_is_refused_with_the_rule() {
    use aarch64_emulator::assembler::assemble;
    // 4097 is neither <= 4095 nor a multiple of 4096.
    let err = assemble("add x0, x1, 4097").unwrap_err().to_string();
    assert!(
        err.contains("`4097` is too big for `add`, which takes a number up to 4095"),
        "the message should name the rule, got: {err}"
    );
}

/// `parse_register` collapses sp and xzr to index 31, so these forms used
/// to assemble and compute with ZERO instead of the stack pointer: a
/// silent wrong answer from a plausible typo. GAS refuses every one of
/// them ("expected an integer or zero register"), and so does this
/// encoder.
#[test]
fn sp_is_refused_where_the_encoding_has_no_room_for_it() {
    use aarch64_emulator::assembler::assemble;

    for src in [
        "and x0, sp, x1",
        "orr x0, x1, sp",
        "and sp, x0, x1",
        "mul x0, sp, x1",
        "mul x0, x1, sp",
        "udiv x0, sp, x1",
        "lsl x0, sp, x1",
        "madd x0, sp, x1, x2",
    ] {
        let err = match assemble(src) {
            Ok(words) => panic!("{src} must be refused, encoded {:#010x}", words[0]),
            Err(e) => e.to_string(),
        };
        assert!(
            err.contains("sp"),
            "{src}: the message should name sp, got: {err}"
        );
    }

    // The add/sub path DOES have an sp encoding and must keep working.
    assert!(assemble("add x0, sp, x1").is_ok());
    assert!(assemble("sub sp, sp, 16").is_ok());
}

/// Beside sp, GNU as reads `lsl #0` to `#4` as the extended-register form:
/// UXTX for an x index and UXTW for a w one, so a w index's top half never
/// counts. Each word is what `aarch64-linux-gnu-as` 2.42 emits for the line,
/// and it refuses each line in the second list.
#[test]
fn sp_takes_lsl_as_the_extended_form_gas_emits() {
    use aarch64_emulator::assembler::assemble;

    let cases = [
        ("add x0, sp, x1, lsl 3", 0x8B21_6FE0u32),
        ("add x0, sp, x1, lsl #3", 0x8B21_6FE0),
        ("add x0, sp, x1, lsl 0", 0x8B21_63E0),
        ("add x0, sp, x1, lsl 4", 0x8B21_73E0),
        ("add sp, sp, x1, lsl 2", 0x8B21_6BFF),
        ("add sp, x0, x1, lsl 2", 0x8B21_681F),
        ("sub x0, sp, x1, lsl 3", 0xCB21_6FE0),
        ("sub sp, sp, x1, lsl 4", 0xCB21_73FF),
        ("adds x0, sp, x1, lsl 2", 0xAB21_6BE0),
        ("subs x0, sp, x1, lsl 2", 0xEB21_6BE0),
        ("cmp sp, x1, lsl 2", 0xEB21_6BFF),
        ("cmn sp, x1, lsl 2", 0xAB21_6BFF),
        ("add x0, sp, w1, lsl 2", 0x8B21_4BE0),
    ];
    for (src, expected) in cases {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(got[0], expected, "{src}: got {:#010x}, GAS emits {expected:#010x}", got[0]);
    }

    for (src, fragment) in [
        ("add x0, sp, x1, lsl 5", "0 to 4"),
        ("add x0, sp, x1, lsr 2", "lsl"),
        ("add x0, sp, x1, asr 2", "lsl"),
        ("cmp sp, x1, lsr 2", "lsl"),
        ("add w0, sp, w1, lsl 2", "x register"),
        ("add x0, x1, sp, lsl 2", "sp"),
    ] {
        let err = match assemble(src) {
            Ok(words) => panic!("{src} must be refused, encoded {:#010x}", words[0]),
            Err(e) => e.to_string(),
        };
        assert!(err.contains(fragment), "{src}: expected `{fragment}` in: {err}");
    }
}

/// Beside sp, GNU as takes the extend from the second register's width when
/// the line names none: `add x0, sp, w1` is `add x0, sp, w1, uxtw`. Each
/// word is what `aarch64-linux-gnu-as` 2.42 emits for the line.
#[test]
fn a_w_register_beside_sp_is_widened_by_uxtw_as_gas_does() {
    use aarch64_emulator::assembler::assemble;

    for (src, expected) in [
        ("add x0, sp, w1", 0x8B21_43E0u32),
        ("adds x0, sp, w1", 0xAB21_43E0),
        ("sub x0, sp, w1", 0xCB21_43E0),
        ("subs x0, sp, w1", 0xEB21_43E0),
        ("cmp sp, w1", 0xEB21_43FF),
        ("cmn sp, w1", 0xAB21_43FF),
        ("subs xzr, sp, w1", 0xEB21_43FF),
        ("add sp, x1, w2", 0x8B22_403F),
        ("sub sp, x1, w2", 0xCB22_403F),
        ("add sp, sp, w1", 0x8B21_43FF),
        ("sub sp, sp, w1", 0xCB21_43FF),
        ("add x0, sp, wzr", 0x8B3F_43E0),
        ("add x0, sp, w1, lsl 0", 0x8B21_43E0),
        ("add x0, sp, w1, uxtw", 0x8B21_43E0),
        // An x register keeps its 64 bits.
        ("add x0, sp, x1", 0x8B21_63E0),
        ("sub x0, sp, x1", 0xCB21_63E0),
        ("cmp sp, x1", 0xEB21_63FF),
        ("add sp, x1, x2", 0x8B22_603F),
    ] {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(got[0], expected, "{src}: got {:#010x}, GAS emits {expected:#010x}", got[0]);
    }
}

/// The top half of the second register never counts beside sp when the line
/// names its w half, and always does when it names the x one. Under
/// qemu-aarch64 the program leaves the same differences and flags.
#[test]
fn a_w_register_beside_sp_adds_its_low_32_bits() {
    let cpu = run(
        r#"
        .text
        .global main
main:   mov     x19, sp
        ldr     x1, =0x7000000100000010 // w1 is 16
        add     x20, sp, w1
        sub     x20, x20, x19           // 16
        sub     x21, sp, w1
        sub     x21, x19, x21           // 16
        add     x22, sp, x1
        sub     x22, x22, x19           // all of x1
        sub     sp, sp, w1
        mov     x23, sp
        add     sp, sp, w1
        sub     x23, x19, x23           // 16
        ldr     x2, =0xffffffff00000000 // w2 is 0
        cmp     sp, w2
        cset    x24, hi                 // sp is above 0
        cmp     sp, x2
        cset    x25, hi                 // and below x2
        mov     w0, 0
        mov     x8, 93
        svc     0
"#,
    );
    let left: Vec<u64> = (20..=25).map(|r| cpu.regs.read_gpr(r, true)).collect();
    assert_eq!(left, [16, 16, 0x7000_0001_0000_0010, 16, 1, 0]);
}

/// Register 31 means sp in the extended form, so beside sp a shifted xzr
/// would read or write sp. GNU as 2.42 refuses xzr as the first source
/// and as the destination of add and sub; the flag-setting forms keep
/// xzr as their destination, which is how cmp and cmn are spelled.
#[test]
fn xzr_beside_sp_with_lsl_is_refused_as_gas_does() {
    use aarch64_emulator::assembler::assemble;

    for src in [
        "add xzr, sp, x1, lsl 2",
        "sub xzr, sp, x1, lsl 2",
        "add sp, xzr, x1, lsl 2",
        "sub sp, xzr, x1, lsl 2",
    ] {
        let err = match assemble(src) {
            Ok(words) => panic!("{src} must be refused, encoded {:#010x}", words[0]),
            Err(e) => e.to_string(),
        };
        assert!(err.contains("xzr"), "{src}: the message should name xzr, got: {err}");
    }

    for (src, expected) in [
        ("cmp sp, x1, lsl 2", 0xEB21_6BFFu32),
        ("cmn sp, x1, lsl 2", 0xAB21_6BFF),
        ("subs xzr, sp, x1, lsl 2", 0xEB21_6BFF),
        ("adds xzr, sp, x1, lsl 2", 0xAB21_6BFF),
    ] {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(got[0], expected, "{src}: got {:#010x}, GAS emits {expected:#010x}", got[0]);
    }
}

/// A stack array indexed with `add x1, sp, x20, lsl 2`, built with
/// `sub sp, sp, x21, lsl 4`. GNU as 2.42 and ld under qemu-aarch64 print
/// this line and exit 0.
#[test]
fn sp_with_lsl_indexes_a_stack_array() {
    let src = r#"
        .data
fmt:    .string "sum = %ld, a[3] = %d, a[2] = %d, hi = %d, eq = %d\n"

        .text
        .balign 4
        .global main
main:
        stp     x29, x30, [sp, -16]!
        mov     x29, sp
        mov     x21, 2
        sub     sp, sp, x21, lsl 4      // 32 bytes: eight words
        mov     x20, 0
fill:
        add     x1, sp, x20, lsl 2      // &a[i]
        add     w2, w20, 1
        mul     w2, w2, w2
        str     w2, [x1]
        add     x20, x20, 1
        cmp     x20, 8
        b.lt    fill
        mov     x20, 0
        mov     x19, 0
sum:
        add     x1, sp, x20, lsl #2
        ldr     w2, [x1]
        add     x19, x19, x2
        add     x20, x20, 1
        cmp     x20, 8
        b.lt    sum
        mov     x10, 3
        movk    x10, 1, lsl 32          // w10 is 3; the top half must not count
        add     x9, sp, w10, lsl 2
        ldr     w22, [x9]
        mov     x11, 1
        add     x12, sp, x11, lsl 3
        ldr     w23, [x12]
        cmp     sp, x11, lsl 4
        cset    w24, hi
        subs    x13, sp, x11, lsl 0
        adds    x14, x13, 1
        cmp     sp, x14
        cset    w25, eq
        add     sp, sp, x21, lsl 4
        ldr     x0, =fmt
        mov     x1, x19
        mov     w2, w22
        mov     w3, w23
        mov     w4, w24
        mov     w5, w25
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;
    let mut cpu = run(src);
    assert_eq!(
        String::from_utf8_lossy(&cpu.take_stdout()),
        "sum = 204, a[3] = 16, a[2] = 9, hi = 1, eq = 1\n"
    );
    assert_eq!(cpu.exit_code(), Some(0));
}

/// LDUR and STUR take a general register as well as a SIMD&FP one. They
/// spell the unscaled form out, so `stur x30, [sp, 8]` keeps it where `str`
/// would scale. Each word is what `aarch64-linux-gnu-as` 2.42 emits, and it
/// refuses each line in the second list.
#[test]
fn ldur_and_stur_take_general_registers_as_gas_does() {
    use aarch64_emulator::assembler::assemble;

    let cases = [
        ("stur x30, [sp, -8]", 0xF81F_83FEu32),
        ("stur x30, [x29, -8]", 0xF81F_83BE),
        ("stur lr, [sp, -8]", 0xF81F_83FE),
        ("ldur x30, [sp, 8]", 0xF840_83FE),
        ("stur x30, [sp, 8]", 0xF800_83FE),
        ("stur x30, [sp]", 0xF800_03FE),
        ("stur x0, [sp, 1]", 0xF800_13E0),
        ("stur w30, [sp, -4]", 0xB81F_C3FE),
        ("ldur w22, [sp, 12]", 0xB840_C3F6),
        ("stur xzr, [sp, 8]", 0xF800_83FF),
    ];
    for (src, expected) in cases {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(got[0], expected, "{src}: got {:#010x}, GAS emits {expected:#010x}", got[0]);
    }

    for (src, fragment) in [
        ("stur x0, [sp, -8]!", "writeback"),
        ("stur x0, [sp], 8", "writeback"),
        ("stur x0, [sp, 256]", "-256 to 255"),
        ("stur x0, [sp, -257]", "-256 to 255"),
        ("stur x0, [sp, x1]", "register offset"),
        ("ldur x0, [sp, x1, lsl 3]", "register offset"),
        ("stur sp, [x0]", "sp"),
    ] {
        let err = match assemble(src) {
            Ok(words) => panic!("{src} must be refused, encoded {:#010x}", words[0]),
            Err(e) => e.to_string(),
        };
        assert!(err.contains(fragment), "{src}: expected `{fragment}` in: {err}");
    }
}

/// A frame kept with STUR and LDUR alone: lr survives the printf call only
/// if `ldur x30` reads back what `stur x30` wrote. GNU as 2.42 and ld under
/// qemu-aarch64 print this line and exit 0.
#[test]
fn stur_and_ldur_keep_a_frame() {
    let src = r#"
        .data
fmt:    .string "%ld %d %ld\n"

        .text
        .balign 4
        .global main
main:
        sub     sp, sp, 48
        stur    x29, [sp, 32]
        stur    x30, [sp, 40]
        add     x29, sp, 32
        mov     x19, 1234
        stur    x19, [sp, 1]
        mov     w21, -7
        stur    w21, [sp, 12]
        mov     x23, -99
        stur    x23, [x29, -16]
        ldur    x20, [sp, 1]
        ldur    w22, [sp, 12]
        ldur    x24, [x29, -16]
        ldr     x0, =fmt
        mov     x1, x20
        mov     w2, w22
        mov     x3, x24
        bl      printf
        mov     w0, 0
        ldur    x29, [sp, 32]
        ldur    x30, [sp, 40]
        add     sp, sp, 48
        ret
"#;
    let mut cpu = run(src);
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "1234 -7 -99\n");
    assert_eq!(cpu.exit_code(), Some(0));
}

// ---------------------------------------------------------------------------
// Multi-precision arithmetic: the whole reason ADC/SBC exist. The low half
// runs through the flag-setting form, and the carry it leaves in NZCV is the
// carry-in of the high half.
// ---------------------------------------------------------------------------

#[test]
fn adc_chains_a_128_bit_add_across_two_registers() {
    // A = 0x0000000000000001_FFFFFFFFFFFFFFFF, B = 0x0000000000000002_0000000000000001.
    // The low halves wrap to 0 and carry, so the high halves sum to 1+2+1 = 4.
    let src = r#"
.text
.global main
main:
    movn    x1, 0
    mov     x2, 1
    mov     x3, 1
    mov     x4, 2
    adds    x5, x1, x3
    adc     x6, x2, x4
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.regs.read_gpr(5, true), 0, "low half wraps to zero");
    assert_eq!(cpu.regs.read_gpr(6, true), 4, "high half takes the carry in");
}

#[test]
fn sbc_chains_a_128_bit_subtract_across_two_registers() {
    // 0x0000000000000001_0000000000000000 - 1 = 0x0000000000000000_FFFFFFFFFFFFFFFF.
    // The low half borrows, which clears C, and sbc subtracts that borrow.
    let src = r#"
.text
.global main
main:
    mov     x1, 0
    mov     x2, 1
    mov     x3, 1
    mov     x4, 0
    subs    x5, x1, x3
    sbc     x6, x2, x4
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    assert_eq!(cpu.regs.read_gpr(5, true), u64::MAX, "low half borrows");
    assert_eq!(cpu.regs.read_gpr(6, true), 0, "high half pays the borrow");
}

/// Forms optimized gcc output reaches for that this encoder refused or
/// spelled differently. Every word is what GAS 2.46.1 on the course
/// servers emitted for the same line.
#[test]
fn optimized_gcc_forms_encode_to_the_words_the_servers_emit() {
    use aarch64_emulator::assembler::assemble;

    let cases: [(&str, u32); 24] = [
        ("fcmp d0, #0.0", 0x1e60_2008),
        ("fcmpe s3, #0.0", 0x1e20_2078),
        ("fcmp d5, 0.0", 0x1e60_20a8),
        ("fcmp s1, #0", 0x1e20_2028),
        ("fccmp s22, s23, 4, ne", 0x1e37_16c4),
        ("fccmp d1, d2, #15, nv", 0x1e62_f42f),
        ("fccmpe d0, d31, #0, al", 0x1e7f_e410),
        ("fccmpe s7, s8, 8, gt", 0x1e28_c4f8),
        // gcc writes a byte with its top bit set sign-extended to 64 bits.
        ("movi v30.8b, 0xffffffffffffffe0", 0x0f07_e41e),
        ("movi v0.8b, -1", 0x0f07_e7e0),
        ("movi v1.16b, -128", 0x4f04_e401),
        ("movi v2.4h, 0xffffffffffffff80", 0x0f04_8402),
        ("movi v3.2s, -1, lsl 8", 0x0f07_27e3),
        // A negative X immediate that is one shifted halfword is MOVZ.
        ("mov x2, -4607182418800017408", 0xd2f8_0202),
        ("mov x0, -9223372036854775808", 0xd2f0_0000),
        ("mov x1, -281474976710656", 0xd2ff_ffe1),
        ("mov w3, -2147483648", 0x52b0_0003),
        ("neg w0, w0, lsl 1", 0x4b00_07e0),
        ("extr x0, x1, x2, 12", 0x93c2_3020),
        ("ldpsw x3, x4, [x5, 8]", 0x6941_10a3),
        ("frintm d0, d1", 0x1e65_4020),
        ("frintn s2, s3", 0x1e24_4062),
        ("brk #1000", 0xd420_7d00),
        ("shl v0.4s, v1.4s, 3", 0x4f23_5420),
    ];
    for (src, expected) in cases {
        let got = assemble(src).unwrap_or_else(|e| panic!("{src}: {e}"));
        assert_eq!(got[0], expected, "{src}: got {:#010x}, GAS emits {expected:#010x}", got[0]);
    }

    // GAS refuses both of these, and so does this encoder, in GAS's words.
    for (src, reason) in [
        ("movi v0.8b, -129", "out of range -128 to 255 at operand 2 -- `movi v0.8b,-129'"),
        ("fcmp d0, #1.0", "immediate zero expected at operand 2 -- `fcmp d0,#1.0'"),
    ] {
        let msg = assemble(src).expect_err(src).to_string();
        assert!(msg.contains(reason), "{src}: {msg}");
    }
}

/// fcmp takes zero in any spelling GAS reads as +0.0, and refuses -0.0,
/// whose sign bit is set. The word and the refusal are GAS 2.46.1's on the
/// course servers; the hosted pipeline must pass each spelling through.
#[test]
fn fcmp_takes_every_spelling_of_positive_zero() {
    use aarch64_emulator::assembler::assemble as encode;

    for line in ["fcmp d0, #0.00", "fcmp d0, #0e0", "fcmp d0, #0x0"] {
        let got = encode(line).unwrap_or_else(|e| panic!("{line}: {e}"));
        assert_eq!(got[0], 0x1e60_2008, "{line}: got {:#010x}", got[0]);
        let src = format!(".text\n.global main\nmain:\n    {line}\n    ret\n");
        let image = assemble_hosted(&src, &Cpu::new().host).unwrap_or_else(|e| panic!("{line}: {e}"));
        let (_, text) = image.writes.iter().find(|(at, _)| *at == image.text_base).expect(".text");
        assert_eq!(text[..4], 0x1e60_2008u32.to_le_bytes(), "{line} in a program");
    }
    let msg = encode("fcmp d0, #-0.0").expect_err("-0.0").to_string();
    assert!(msg.contains("immediate zero expected at operand 2 -- `fcmp d0,#-0.0'"), "{msg}");
}

/// The same forms decode back and compute what the hardware computes.
#[test]
fn optimized_gcc_forms_run_to_the_right_values() {
    let src = r#"
.text
.global main
main:
    mov     x1, 0xab
    mov     x2, 0x1200
    extr    x3, x1, x2, 8
    sub     sp, sp, 16
    mov     w9, -5
    mov     w10, 7
    stp     w9, w10, [sp]
    ldpsw   x4, x5, [sp]
    add     sp, sp, 16
    mov     w6, 3
    neg     w6, w6, lsl 1
    fmov    d0, -2.5
    frintm  d1, d0
    frintn  d2, d0
    fcvtzs  x11, d1
    fcvtzs  x12, d2
    movi    v3.8b, 0xffffffffffffffe0
    umov    x13, v3.d[0]
    fcmp    d0, #0.0
    cset    w14, mi
    fmov    d4, 1.0
    fccmp   d4, d0, 0, mi
    cset    w15, gt
    fccmp   d4, d0, 4, eq
    cset    w16, eq
    mov     x17, -4607182418800017408
    fmov    d5, x17
    fcvtzs  x18, d5
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    let x = |r: u8| cpu.regs.read_gpr(r, true);
    // The pair shifted right by 8: xm's bits from 8 up, xn's low byte on top.
    assert_eq!(x(3), 0xab00_0000_0000_0012);
    assert_eq!(x(4) as i64, -5, "ldpsw sign-extends each word");
    assert_eq!(x(5), 7);
    assert_eq!(cpu.regs.read_gpr(6, false) as i32, -6);
    assert_eq!(x(11) as i64, -3, "frintm rounds toward minus infinity");
    assert_eq!(x(12) as i64, -2, "frintn breaks the tie to even");
    assert_eq!(x(13), 0xe0e0_e0e0_e0e0_e0e0);
    assert_eq!(x(14), 1, "fcmp against #0.0 sets N for a negative");
    assert_eq!(x(15), 1, "mi held, so fccmp compared 1.0 with -2.5");
    assert_eq!(x(16), 1, "eq failed, so fccmp wrote the literal Z");
    assert_eq!(x(18) as i64, -4, "the bit pattern of -4.0");
}

/// Scalar floating point follows AArch64's NaN and rounding rules, not the
/// host's: a signalling NaN beats a quiet one and comes back quiet, inf * 0
/// plus a quiet NaN is the default NaN, conversions keep a NaN's sign and
/// payload, and a 64-bit integer rounds to single precision once: through a
/// double it can land on a tie the integer never had.
#[test]
fn scalar_fp_follows_the_aarch64_nan_and_rounding_rules() {
    let src = r#"
.data
.balign 8
qnan_neg:   .quad 0xfff8000000000001
snan:       .quad 0x7ff0000000000002
inf:        .quad 0x7ff0000000000000
snan_d:     .quad 0x7ff4000000000000
snan_s:     .word 0x7fa00000
.text
.global main
main:
    ldr     x9, =qnan_neg
    ldr     d0, [x9]
    ldr     x9, =snan
    ldr     d1, [x9]
    ldr     x9, =inf
    ldr     d2, [x9]
    fmov    d3, 1.0
    fadd    d4, d3, d0
    fadd    d5, d0, d1
    movi    d6, #0
    fmadd   d7, d2, d6, d0
    ldr     x9, =snan_d
    ldr     d8, [x9]
    fcvt    s8, d8
    ldr     x9, =snan_s
    ldr     s10, [x9]
    fcvt    d10, s10
    ldr     x12, =0x1000001000000001
    scvtf   s9, x12
    mov     x8, 93
    svc     0
"#;
    let cpu = run(src);
    let d = |r: u8| cpu.regs.read_fpr_bits(r);
    assert_eq!(d(4), 0xfff8_0000_0000_0001, "a quiet NaN operand propagates as it is");
    assert_eq!(d(5), 0x7ff8_0000_0000_0002, "the signalling NaN wins, quieted");
    assert_eq!(d(7), 0x7ff8_0000_0000_0000, "inf * 0 + qNaN is the default NaN");
    assert_eq!(d(8) as u32, 0x7fe0_0000, "narrowing keeps the payload's top bits");
    assert_eq!(d(10), 0x7ffc_0000_0000_0000, "widening keeps the payload");
    // 2^60 + 2^36 + 1 is just past halfway between two singles; through a
    // double the +1 is lost and the tie goes to even.
    assert_eq!(d(9) as u32, 0x5d80_0001);
}
