//! When qsort calls the program's comparator, with which two elements, and
//! what the array holds then, held to the course server. qsort-calls.txt
//! holds the runs of qsort-calls.asm, with what the server printed.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;

const PROBE: &str = include_str!("qsort-calls.asm");
const TABLE: &str = include_str!("qsort-calls.txt");

/// The program run to its end or its fault.
fn run(source: &str, args: &[&str]) -> Cpu {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).expect("assemble");
    cpu.load_linked_image_with_args(&image, args).expect("load");
    assert!(cpu.run_until_break(5_000_000).expect("run").halted, "{args:?} did not finish");
    cpu
}

fn printed(cpu: &mut Cpu) -> String {
    String::from_utf8_lossy(&cpu.take_stdout()).into_owned()
}

#[test]
fn the_comparator_is_called_as_on_the_course_server() {
    let mut wrong = Vec::new();
    for row in TABLE.lines().filter(|line| !line.starts_with('#')) {
        let [mode, sizes, count, want] = row.split('|').collect::<Vec<_>>().try_into().expect("a row");
        for size in sizes.split(',') {
            let got = printed(&mut run(PROBE, &[mode, size, count]));
            if got != format!("{want} \n") {
                wrong.push(format!("{mode} {size} {count}\n    {want}\n    {got}"));
            }
        }
    }
    assert!(wrong.is_empty(), "{} runs differ:\n{}", wrong.len(), wrong.join("\n"));
}

const NESTED: &str = r#"// The comparator sorts two numbers of its own with qsort before it answers.
define(fp, x29)
define(lr, x30)
        .data
        .balign 8
list_m: .dword  50, 20, 40, 10, 30
pair_m: .dword  0, 0
outer_m: .string "%ld %ld\n"
inner_m: .string "  %ld %ld\n"
out_m:  .string "%ld "
end_m:  .string "\n"
        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        str     x19, [fp, 16]
        ldr     x0, =list_m
        mov     x1, 5
        mov     x2, 8
        ldr     x3, =outer
        bl      qsort
        mov     x19, 0
next:   ldr     x9, =list_m
        ldr     x1, [x9, x19, lsl 3]
        ldr     x0, =out_m
        bl      printf
        add     x19, x19, 1
        cmp     x19, 5
        b.lt    next
        ldr     x0, =end_m
        bl      printf
        mov     w0, 0
        ldr     x19, [fp, 16]
        ldp     fp, lr, [sp], 32
        ret
        .balign 4
outer:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        ldr     x1, [x1]
        ldr     x0, [x0]
        stp     x0, x1, [fp, 16]
        ldr     x9, =pair_m
        stp     x0, x1, [x9]
        mov     x2, x1
        mov     x1, x0
        ldr     x0, =outer_m
        bl      printf
        ldr     x0, =pair_m
        mov     x1, 2
        mov     x2, 8
        ldr     x3, =inner
        bl      qsort
        ldr     x9, =pair_m
        ldr     x9, [x9]                // the smaller of the two
        ldr     x10, [fp, 16]
        cmp     x9, x10
        cset    w0, ne                  // 1 when the first is the larger
        ldp     fp, lr, [sp], 32
        ret
        .balign 4
inner:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        ldr     x1, [x1]
        ldr     x0, [x0]
        stp     x0, x1, [fp, 16]
        mov     x2, x1
        mov     x1, x0
        ldr     x0, =inner_m
        bl      printf
        ldp     x9, x10, [fp, 16]
        sub     w0, w9, w10
        ldp     fp, lr, [sp], 32
        ret
"#;

/// The course server's output, glibc 2.43.
const NESTED_OUTPUT: &str = "50 20\n  50 20\n10 30\n  10 30\n40 10\n  40 10\n40 30\n  40 30\n20 10\n  20 10\n\
    20 30\n  20 30\n50 30\n  50 30\n50 40\n  50 40\n10 20 30 40 50 \n";

#[test]
fn a_comparator_that_sorts_leaves_the_sort_it_answers_as_it_was() {
    assert_eq!(printed(&mut run(NESTED, &[])), NESTED_OUTPUT);
}

const READ_ONLY: &str = r#"// Sorts a table in .rodata that is already in order.
define(fp, x29)
define(lr, x30)
        .section .rodata
        .balign 8
table_m: .dword 1, 2, 3, 4
call_m: .string "call %ld %ld\n"
done_m: .string "sorted\n"
        .text
        .balign 4
        .global main
main:
        stp     fp, lr, [sp, -16]!
        mov     fp, sp
        ldr     x0, =table_m
        mov     x1, 4
        mov     x2, 8
        ldr     x3, =compare
        bl      qsort
        ldr     x0, =done_m
        bl      printf
        mov     w0, 0
        ldp     fp, lr, [sp], 16
        ret
        .balign 4
compare:
        stp     fp, lr, [sp, -32]!
        mov     fp, sp
        stp     x0, x1, [fp, 16]
        ldr     x1, [x0]
        ldr     x9, [fp, 24]
        ldr     x2, [x9]
        ldr     x0, =call_m
        bl      printf
        ldp     x9, x10, [fp, 16]
        ldr     x9, [x9]
        ldr     x10, [x10]
        sub     w0, w9, w10
        ldp     fp, lr, [sp], 32
        ret
"#;

/// glibc writes a merged pair back even where nothing moved: the course
/// server prints this one line, then `Segmentation fault`.
#[test]
fn a_sorted_table_in_rodata_stops_the_sort_at_its_first_merge() {
    let mut cpu = run(READ_ONLY, &[]);
    assert_eq!(printed(&mut cpu), "call 1 2\n");
    let stop = cpu.abort_message.expect("a stop");
    assert!(stop.starts_with("Segmentation fault\nqsort tried to write to 0x500000, read-only data"), "{stop}");
}
