//! Tests for fopen, fprintf and fclose writing to the emulator's in-memory
//! files, the way assignment programs write a log file: fopen("file", "w"),
//! one fprintf per record, one fclose. Also covers stdin, stdout and
//! stderr, which are symbols for words the loader fills in, not handles
//! that fopen returned.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;
use aarch64_emulator::hosted::stdio::STDIO_GLOBALS_BASE;

fn run(source: &str) -> Cpu {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).expect("assemble");
    cpu.load_linked_image(&image).expect("load");
    cpu.close_stdin();
    let result = cpu.run_until_break(2_000_000).expect("run");
    assert!(result.halted, "program did not halt");
    cpu
}

#[test]
fn fopen_fprintf_fclose_write_the_log_file() {
    let source = r#"
define(fp, x29)
define(lr, x30)
define(file_r, x19)

        .data
log_name:       .string "out.log"
log_mode:       .string "w"
rec_fmt:        .string "%d\t%s\t%.2f\n"
word:           .string "mid"
ret_fmt:        .string "fclose says %d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =log_name
        ldr     x1, =log_mode
        bl      fopen
        mov     file_r, x0

        mov     x0, file_r
        ldr     x1, =rec_fmt
        mov     w2, 7
        ldr     x3, =word
        fmov    d0, 2.5
        bl      fprintf

        mov     x0, file_r
        bl      fclose
        mov     w1, w0
        ldr     x0, =ret_fmt
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(
        cpu.vfs.get("out.log").map(|b| b.as_slice()),
        Some(b"7\tmid\t2.50\n".as_slice())
    );
    assert_eq!(
        String::from_utf8_lossy(&cpu.take_stdout()),
        "fclose says 0\n"
    );
}

#[test]
fn fopen_missing_file_for_reading_answers_null() {
    let source = r#"
define(fp, x29)
define(lr, x30)

        .data
name:           .string "absent.txt"
mode_r:         .string "r"
msg:            .string "got NULL\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =name
        ldr     x1, =mode_r
        bl      fopen
        cbnz    x0, done
        ldr     x0, =msg
        bl      printf

done:
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "got NULL\n");
}

#[test]
fn fopen_through_a_missing_folder_answers_null_and_makes_no_file() {
    let source = r#"
        .data
name:   .string "out/scores.txt"
mode_w: .string "w"
fmt:    .string "%ld\n"

        .text
        .balign 4
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =name
        ldr     x1, =mode_w
        bl      fopen
        mov     x1, x0
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "0\n");
    assert!(cpu.vfs.is_empty());
}

#[test]
fn append_mode_continues_after_the_first_close() {
    let source = r#"
define(fp, x29)
define(lr, x30)
define(file_r, x19)

        .data
name:           .string "notes.txt"
mode_w:         .string "w"
mode_a:         .string "a"
first:          .string "one\n"
second:         .string "two\n"
plain:          .string "%s"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =name
        ldr     x1, =mode_w
        bl      fopen
        mov     file_r, x0
        mov     x0, file_r
        ldr     x1, =plain
        ldr     x2, =first
        bl      fprintf
        mov     x0, file_r
        bl      fclose

        ldr     x0, =name
        ldr     x1, =mode_a
        bl      fopen
        mov     file_r, x0
        mov     x0, file_r
        ldr     x1, =plain
        ldr     x2, =second
        bl      fprintf
        mov     x0, file_r
        bl      fclose

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let cpu = run(source);
    assert_eq!(
        cpu.vfs.get("notes.txt").map(|b| b.as_slice()),
        Some(b"one\ntwo\n".as_slice())
    );
}

#[test]
fn fclose_twice_answers_eof_the_second_time() {
    let source = r#"
define(fp, x29)
define(lr, x30)
define(file_r, x19)

        .data
name:           .string "twice.txt"
mode_w:         .string "w"
fmt:            .string "%d %d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =name
        ldr     x1, =mode_w
        bl      fopen
        mov     file_r, x0

        mov     x0, file_r
        bl      fclose
        mov     w20, w0
        mov     x0, file_r
        bl      fclose
        mov     w2, w0
        mov     w1, w20
        ldr     x0, =fmt
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "0 -1\n");
}

#[test]
fn the_standard_stream_symbols_name_the_loader_written_words() {
    // gcc-compiled code reaches `stdout` as an address and loads the
    // FILE* out of it, so the symbols have to resolve to the three words
    // the loader writes, not to the handles themselves.
    let source = r#"
        .text
        .balign 4
        .global main
main:
        mov     w0, 0
        ret
"#;
    let cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).expect("assemble");
    assert_eq!(image.symbols.get("stdin"), Some(&STDIO_GLOBALS_BASE));
    assert_eq!(image.symbols.get("stdout"), Some(&(STDIO_GLOBALS_BASE + 8)));
    assert_eq!(image.symbols.get("stderr"), Some(&(STDIO_GLOBALS_BASE + 16)));
}

#[test]
fn fprintf_through_the_stream_symbols_splits_stdout_from_stderr() {
    let source = r#"
define(fp, x29)
define(lr, x30)

        .data
err_fmt:        .string "error: code %d\n"
out_fmt:        .string "ok: %d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =stderr
        ldr     x0, [x0]
        ldr     x1, =err_fmt
        mov     w2, 7
        bl      fprintf

        ldr     x0, =stdout
        ldr     x0, [x0]
        ldr     x1, =out_fmt
        mov     w2, 9
        bl      fprintf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(
        String::from_utf8_lossy(&cpu.take_stderr()),
        "error: code 7\n"
    );
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "ok: 9\n");
}

#[test]
fn fflush_of_the_stdout_stream_answers_zero_and_keeps_going() {
    let source = r#"
define(fp, x29)
define(lr, x30)

        .data
fmt:            .string "fflush says %d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =stdout
        ldr     x0, [x0]
        bl      fflush
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(
        String::from_utf8_lossy(&cpu.take_stdout()),
        "fflush says 0\n"
    );
}

#[test]
fn fclose_of_a_standard_stream_succeeds_without_closing_it() {
    // A student who calls fclose on stdout must not lose the rest of the
    // program's output: fopen never opened stdout, so there is nothing to
    // close.
    let source = r#"
define(fp, x29)
define(lr, x30)

        .data
fmt:            .string "fclose says %d\n"
after:          .string "still printing\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        ldr     x0, =stdout
        ldr     x0, [x0]
        bl      fclose
        mov     w1, w0
        ldr     x0, =fmt
        bl      printf

        ldr     x0, =after
        bl      printf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = run(source);
    assert_eq!(
        String::from_utf8_lossy(&cpu.take_stdout()),
        "fclose says 0\nstill printing\n"
    );
}

#[test]
fn fprintf_to_a_wild_pointer_halts_calmly() {
    let source = r#"
define(fp, x29)
define(lr, x30)

        .data
fmt:            .string "%d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp

        mov     x0, 12345
        ldr     x1, =fmt
        mov     w2, 1
        bl      fprintf

        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).expect("assemble");
    cpu.load_linked_image(&image).expect("load");
    let result = cpu.run_until_break(2_000_000).expect("run never panics");
    assert!(result.halted, "the wild stream is a calm halt");
    let message = cpu.abort_message.clone().unwrap_or_default();
    assert!(
        message.contains("fprintf") && message.contains("fopen"),
        "message names the cause and the fix: {message}"
    );
}

/// Optimized gcc output calls the stream forms of putchar and getchar and
/// turns a constant fputs into fwrite. Each answers what glibc answers:
/// the byte as an unsigned char, EOF at the end of input, and the count of
/// whole items written.
#[test]
fn putc_getc_and_fwrite_move_bytes_through_the_streams() {
    let source = r#"
define(fp, x29)
define(lr, x30)

        .data
block:          .string "block"
fmt:            .string "|%d %d %d %d\n"

        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        stp     x19, x20, [sp, -16]!
        stp     x21, x22, [sp, -16]!

        ldr     x0, =stdin
        ldr     x0, [x0]
        bl      getc
        mov     w19, w0                 // 'h'
        ldr     x1, =stdout
        ldr     x1, [x1]
        bl      putc
        mov     w20, w0                 // putc answers the byte

        mov     w0, 'E'
        ldr     x1, =stderr
        ldr     x1, [x1]
        bl      fputc

        ldr     x0, =block
        mov     x1, 1
        mov     x2, 5
        ldr     x3, =stdout
        ldr     x3, [x3]
        bl      fwrite
        mov     w21, w0                 // 5 items

        ldr     x0, =stdin
        ldr     x0, [x0]
        bl      getc                    // 'i'
        ldr     x0, =stdin
        ldr     x0, [x0]
        bl      getc                    // end of input: EOF
        mov     w4, w0

        ldr     x0, =fmt
        mov     w1, w19
        mov     w2, w20
        mov     w3, w21
        bl      printf

        ldp     x21, x22, [sp], 16
        ldp     x19, x20, [sp], 16
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
"#;
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).expect("assemble");
    cpu.load_linked_image(&image).expect("load");
    cpu.push_stdin(b"hi");
    cpu.close_stdin();
    let result = cpu.run_until_break(2_000_000).expect("run");
    assert!(result.halted, "program did not halt: {:?}", cpu.abort_message);
    assert_eq!(String::from_utf8_lossy(&cpu.take_stdout()), "hblock|104 104 5 -1\n");
    assert_eq!(String::from_utf8_lossy(&cpu.take_stderr()), "E");
}
