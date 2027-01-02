//! The recorder's own rules, on the array it hands over: a recording does not
//! depend on how many goes it was made in, each way a run can end has its
//! number, a stretch of a long run is that stretch of the whole, and what is
//! kept of one step has its limit. Then the two moves that go with it: taking
//! a program back to its start, and two machines changing places.
//!
//! What each step holds, against stepping, is web/lib/test/emulator/
//! recording.test.ts, over the reader the page uses.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;
use aarch64_emulator::record::{
    Recorder, END_EXITED, END_FAULT, END_INPUT, END_LIMIT, END_WALL, HEADER, MAX_RUNS, STEP_FIELDS,
};

const FAR: u32 = 1_000_000;
const ALL: (u32, u32) = (0, 2_500);

fn load(source: &str) -> (Cpu, Vec<u32>) {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).unwrap_or_else(|e| panic!("assemble: {e}"));
    cpu.load_linked_image(&image).expect("load");
    (cpu, image.line_map.iter().flat_map(|&(addr, line)| [addr as u32, line]).collect())
}

/// The whole recording, made in goes of `budget` steps of the machine.
fn recorded(source: &str, input: &str, window: (u32, u32), budget: u32, limit: u32) -> Vec<u32> {
    let (mut cpu, lines) = load(source);
    cpu.push_stdin(input.as_bytes());
    let mut recorder = Recorder::default();
    loop {
        if let Some(end) = recorder.record(&mut cpu, &lines, window, budget, limit) {
            return recorder.numbers(&cpu, end, 0);
        }
    }
}

/// Column `field` of the steps: line, pc, ran, depth, flags, three ends, how many
/// runs of bytes are not kept, and whether code that is not the program's ran.
fn column(numbers: &[u32], field: usize) -> &[u32] {
    let (steps, first, writes) = (numbers[1] as usize, numbers[8] as usize, numbers[10] as usize);
    let at = HEADER + first + writes * 8 + field * steps;
    &numbers[at..at + steps]
}

const PRINTS_AND_ASKS: &str = r#"
        .data
fmt:    .string "%d\n"
in:     .string "%d"
        .balign 4
n:      .word 0
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x29, sp
        ldr     x0, =in
        ldr     x1, =n
        bl      scanf
        ldr     x1, =n
        ldr     w1, [x1]
        ldr     x0, =fmt
        bl      printf
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;

#[test]
fn a_recording_does_not_depend_on_its_goes() {
    let whole = recorded(PRINTS_AND_ASKS, "42\n", ALL, FAR, FAR);
    assert_eq!(whole[0], END_EXITED);
    // 12 instructions, and on the machine three more steps for each call (its
    // trampoline's two words and its stub) and one for the exit.
    assert_eq!((whole[1], whole[2], whole[3]), (12, 12, 12 + 3 + 3 + 1));
    for budget in [1, 2, 3, 7] {
        assert_eq!(recorded(PRINTS_AND_ASKS, "42\n", ALL, budget, FAR), whole, "in goes of {budget}");
    }
}

#[test]
fn a_run_that_waits_ends_at_its_read_and_one_that_got_input_is_one_step() {
    let waits = recorded(PRINTS_AND_ASKS, "", ALL, FAR, FAR);
    assert_eq!((waits[0], waits[1]), (END_INPUT, 5), "the path stops at the bl");

    let (mut cpu, lines) = load(PRINTS_AND_ASKS);
    let mut recorder = Recorder::default();
    // The bl, the trampoline's two words and the read that finds nothing.
    assert_eq!(recorder.record(&mut cpu, &lines, ALL, 8, FAR), None);
    assert!(cpu.is_blocked());
    cpu.push_stdin(b"42\n");
    assert_eq!(recorder.record(&mut cpu, &lines, ALL, FAR, FAR), Some(END_EXITED));
    let numbers = recorder.numbers(&cpu, END_EXITED, 0);
    assert_eq!((numbers[1], numbers[3]), (12, 12 + 3 + 3 + 1 + 1), "the wait is a step of the machine's only");
}

#[test]
fn a_system_call_that_waited_is_one_step_with_its_second_go() {
    let source = ".bss\nbuf: .skip 8\n.text\n.global main\nmain:\n mov x0, 0\n ldr x1, =buf\n mov x2, 8\n mov x8, 63\n svc 0\n ret\n";
    let (mut cpu, lines) = load(source);
    let mut recorder = Recorder::default();
    assert_eq!(recorder.record(&mut cpu, &lines, ALL, 5, FAR), None);
    cpu.push_stdin(b"hi\n");
    let end = recorder.record(&mut cpu, &lines, ALL, FAR, FAR);
    let numbers = recorder.numbers(&cpu, end.expect("it ends"), 0);
    assert_eq!(column(&numbers, 2), [0, 1, 2, 3, 4, 6], "the svc took the machine's steps 4 and 5");
    let writes = column(&numbers, 6);
    assert_eq!(writes[4] - writes[3], 1, "and stored what it read");
}

/// main counts x9 down from `n`: three steps before the loop, two a pass.
fn countdown(n: u32) -> String {
    format!(".text\n.global main\nmain:\n mov x9, {n}\n mov x10, 0\n nop\ntop:\n subs x9, x9, 1\n b.ne top\n ret\n")
}

#[test]
fn a_stretch_of_a_long_run_is_that_stretch_of_the_whole() {
    let source = countdown(2_000);
    let whole = recorded(&source, "", (0, 10_000), FAR, FAR);
    assert_eq!((whole[0], whole[1], whole[2]), (END_EXITED, 4_004, 4_004));
    let part = recorded(&source, "", (1_000, 500), 700, FAR);
    assert_eq!((part[1], part[2], part[3], part[15]), (500, 4_004, whole[3], 1_000));
    for field in 0..5 {
        assert_eq!(column(&part, field), &column(&whole, field)[1_000..1_500], "field {field}");
    }
    // x9 where the stretch begins: 3 steps, then 997 of the loop's, 499 of them subs.
    assert_eq!(part[HEADER + 9 * 4], 2_000 - 499);
    // It begins with a subs, and the flags are the ones that one finds.
    let last = recorded(&source, "", (4_002, 500), FAR, FAR);
    assert_eq!((part[9], column(&part, 4)[0]), (0b0010, 0b0010));
    assert_eq!((last[9], column(&last, 4)[0]), (0b0110, 0b0110));
    let first = recorded(&source, "", (3, 500), FAR, FAR);
    assert_eq!((first[9], column(&first, 4)[0]), (0, 0b0010));
}

#[test]
fn each_end_has_its_number() {
    let end = |source: &str, limit| recorded(source, "", ALL, FAR, limit)[0];
    let endless = ".text\n.global main\nmain:\n b main\n";
    assert_eq!(end(&countdown(1), FAR), END_EXITED);
    assert_eq!(end(endless, 1_000), END_LIMIT);
    assert_eq!(end(".text\n.global main\nmain:\n mov x1, 0\n str x1, [x1]\n ret\n", FAR), END_FAULT);
    let jumps = recorded(".text\n.global main\nmain:\n mov x30, 8\n ret\n", "", ALL, FAR, FAR);
    assert_eq!((jumps[0], jumps[1]), (END_FAULT, 2), "a jump to nowhere belongs to the ret that made it");

    let (mut cpu, lines) = load(".text\n.global main\nmain:\n add x9, x9, 1\n b main\n");
    cpu.set_max_total_steps(101);
    let mut recorder = Recorder::default();
    assert_eq!(recorder.record(&mut cpu, &lines, ALL, FAR, FAR), Some(END_WALL));
    // The go that met the wall is a step to a run, though it did nothing.
    let numbers = recorder.numbers(&cpu, END_WALL, 0);
    assert_eq!((cpu.steps_taken(), numbers[3]), (101, 102));
    assert_eq!(column(&numbers, 5)[99..], [50, 51, 51], "the add before it wrote x9");
}

#[test]
fn a_library_call_has_the_values_from_before_it() {
    // The trampoline writes x16 on the way, and the call another value after it.
    let source = r#"
        .data
text:   .string "hi"
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     x16, 77
        ldr     x0, =text
        bl      puts
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;
    let numbers = recorded(source, "", ALL, FAR, FAR);
    let (steps, first, writes) = (numbers[1] as usize, numbers[8] as usize, numbers[10] as usize);
    let registers = &numbers[HEADER + first + writes * 8 + STEP_FIELDS * steps..][..writes];
    let ends = column(&numbers, 5);
    let (from, to) = (ends[2] as usize, ends[3] as usize);
    let x16 = from + registers[from..to].iter().position(|&r| r == 16).expect("the bl changes x16");
    assert_eq!(numbers[HEADER + first + x16 * 8], 77);

    // Only the bl and main's ret ran code that is not the program's.
    assert_eq!(column(&numbers, 9), [0, 0, 0, 1, 0, 0, 1]);
}

#[test]
fn a_step_after_a_call_has_its_own_writes_that_changed_nothing() {
    let source = ".text\n.global main\nmain:\n mov x20, x30\n mov x0, 5\n bl putchar\n mov x20, x20\n mov x30, x20\n ret\n";
    let numbers = recorded(source, "", ALL, FAR, FAR);
    let (steps, first, writes) = (numbers[1] as usize, numbers[8] as usize, numbers[10] as usize);
    let registers = &numbers[HEADER + first + writes * 8 + STEP_FIELDS * steps..][..writes];
    let ends = column(&numbers, 5);
    assert_eq!(registers[ends[2] as usize..ends[3] as usize], [20]);
}

#[test]
fn a_limit_is_met_between_two_steps_of_the_program_and_the_run_goes_on_from_it() {
    let (mut cpu, lines) = load(PRINTS_AND_ASKS);
    cpu.push_stdin(b"42\n");
    let mut recorder = Recorder::default();
    // Its fifth step is the scanf, the machine's 5th to 8th.
    assert_eq!(recorder.record(&mut cpu, &lines, ALL, FAR, 6), Some(END_LIMIT));
    let so_far = recorder.numbers(&cpu, END_LIMIT, 0);
    assert_eq!((so_far[1], so_far[2]), (5, 5));
    assert_eq!(recorder.record(&mut cpu, &lines, ALL, FAR, FAR), Some(END_EXITED));
    assert_eq!(recorder.numbers(&cpu, END_EXITED, 0), recorded(PRINTS_AND_ASKS, "42\n", ALL, FAR, FAR));
}

#[test]
fn one_step_keeps_sixteen_runs_of_bytes() {
    // Backwards by qsort with a library comparator: all in one bl.
    let source = r#"
        .data
words:  .string "z", "y", "x", "w", "v", "u", "t", "s", "r", "q", "p", "o", "n", "m", "l", "k", "j", "i", "h", "g"
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =words
        mov     x1, 20
        mov     x2, 2
        ldr     x3, =strcmp
        bl      qsort
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;
    let numbers = recorded(source, "", ALL, FAR, FAR);
    let ends = column(&numbers, 6);
    assert_eq!(ends[5] - ends[4], MAX_RUNS as u32, "the bl of the qsort");
    assert_eq!(ends[7] - ends[6], 0, "and the next step starts with room again");
    // Ten swaps write twenty words, and the middle two touch, so they are one run.
    let dropped = column(&numbers, 8);
    assert_eq!((dropped[5], dropped.iter().sum::<u32>()), (19 - MAX_RUNS as u32, 19 - MAX_RUNS as u32));
}

/// The runs of the recording's step `i`: address, length, and the bytes kept.
fn runs_of(numbers: &[u32], i: usize) -> Vec<(u32, u32, Vec<u8>)> {
    let ends = column(numbers, 6);
    let (from, to) = (if i == 0 { 0 } else { ends[i - 1] as usize }, ends[i] as usize);
    let writes = numbers[10] as usize;
    let runs = HEADER + numbers[8] as usize + writes * 8 + STEP_FIELDS * numbers[1] as usize + writes;
    let bytes = runs + (numbers[11] + numbers[12]) as usize;
    let kept: Vec<u8> = numbers[bytes..].iter().flat_map(|word| word.to_le_bytes()).collect();
    numbers[runs + from * 3..runs + to * 3]
        .as_chunks::<3>()
        .0
        .iter()
        .map(|&[at, length, place]| (at, length, kept[place as usize..][..length.min(64) as usize].to_vec()))
        .collect()
}

#[test]
fn bytes_a_call_writes_more_than_once_are_the_ones_it_leaves() {
    // The library's own sort swaps these many times over, in one bl.
    let source = r#"
        .data
words:  .string "g", "f", "e", "d", "c", "b", "a"
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =words
        mov     x1, 7
        mov     x2, 2
        ldr     x3, =strcmp
        bl      qsort
        mov     w0, 0
        ldp     x29, x30, [sp], 16
        ret
"#;
    let numbers = recorded(source, "", ALL, FAR, FAR);
    let (mut cpu, _) = load(source);
    cpu.run_until_break(1_000).expect("run");
    let runs = runs_of(&numbers, 5);
    assert!(runs.len() >= 6, "{runs:?}");
    for (at, length, bytes) in &runs {
        assert_eq!(*bytes, cpu.mem.read_bytes((*at).into(), *length as usize).unwrap(), "at {at:#x}");
    }
    let places: std::collections::HashSet<_> = runs.iter().map(|(at, length, _)| (at, length)).collect();
    assert_eq!(places.len(), runs.len(), "each place once");

    // Two numbers read into one word, by one call.
    let source = r#"
        .data
in:     .string "%d %d"
        .balign 4
n:      .word 0
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        ldr     x0, =in
        ldr     x1, =n
        mov     x2, x1
        bl      scanf
        ldp     x29, x30, [sp], 16
        ret
"#;
    let numbers = recorded(source, "1 2\n", ALL, FAR, FAR);
    let kept: Vec<_> = runs_of(&numbers, 4).into_iter().map(|(_, length, bytes)| (length, bytes)).collect();
    assert_eq!(kept, [(4, vec![2, 0, 0, 0])]);
}

#[test]
fn going_back_to_the_start_spends_no_budget() {
    let (mut cpu, _) = load(&countdown(400));
    cpu.set_max_total_steps(1_000);
    let start = cpu.saved();
    for _ in 0..20 {
        cpu.rewind(&start);
        let result = cpu.run_until_break(700).expect("run");
        assert_eq!((result.steps_executed, result.error), (700, None));
    }
    // A named restore does spend it, so a program cannot hop past the wall.
    cpu.rewind(&start);
    cpu.save_state("start");
    cpu.run_until_break(700).expect("run");
    cpu.load_state("start");
    assert!(cpu.run_until_break(700).expect("run").error.is_some());

    // Nor the one on output, 4 MiB: this prints 1.8 MB each time.
    let prints = ".data\nf: .string \"%900000d\"\n.text\n.global main\nmain:\n ldr x0, =f\n bl printf\n b main\n";
    let (mut cpu, _) = load(prints);
    let start = cpu.saved();
    for _ in 0..3 {
        cpu.rewind(&start);
        assert_eq!(cpu.run_until_break(12).expect("run").error, None);
        assert_eq!((cpu.stdout.len(), cpu.stdout_seen()), (1_800_000, 1_800_000));
    }
}

#[test]
fn a_machine_that_takes_a_program_over_runs_it_from_its_start() {
    let (mut page, lines) = load(PRINTS_AND_ASKS);
    let start = page.saved();
    page.push_stdin(b"1\n");
    page.run_until_break(1_000).expect("run");
    // Whatever program it held, and whatever it had said of that one.
    let (mut other, _) = load("\
        .data\nn: .word 7\n.text\n.global main\nmain:\n mov x20, x30\n mov x9, 1\n mov x0, 65\n bl putchar\n \
        add x9, x9, 1\n mov x30, x20\n ret\n");
    other.run_until_break(1_000).expect("run");
    assert!(other.saved().1.clobber_noted != 0);
    other.rewind(&start);
    assert!(other.take_clobber_notes().is_empty());
    assert_eq!(other.saved().1.clobber_noted, 0, "it says them of this program again");
    assert_eq!(other.resolve_label("fmt"), page.resolve_label("fmt"));
    assert_eq!(other.resolve_label("n"), page.resolve_label("n"));
    let stub = page.resolve_label("main").unwrap();
    assert_eq!(other.host_call_name(stub), page.host_call_name(stub));
    other.push_stdin(b"42\n");
    let mut recorder = Recorder::default();
    let end = recorder.record(&mut other, &lines, ALL, FAR, FAR).expect("it ends");
    assert_eq!(recorder.numbers(&other, end, 0), recorded(PRINTS_AND_ASKS, "42\n", ALL, FAR, FAR));
}

#[test]
fn machines_that_change_places_leave_the_page_what_is_the_pages() {
    let prints = r#"
        .data
fmt:    .string "%d\n"
        .text
        .global main
main:   stp     x29, x30, [sp, -16]!
        mov     w19, 0
top:    ldr     x0, =fmt
        mov     w1, w19
        bl      printf
        add     w19, w19, 1
        add     x9, x9, 1
        cmp     w19, 9
        b.lt    top
        ldp     x29, x30, [sp], 16
        ret
"#;
    let text = |cpu: &mut Cpu| String::from_utf8(cpu.take_stdout()).unwrap();
    let (mut page, _) = load(prints);
    let (mut other, _) = load(prints);
    page.save_state("mine");
    // 2 steps, then 10 a pass.
    page.run_until_break(2 + 20).unwrap();
    page.set_breakpoint(0x40_0010);
    (page.real_time, page.snapshots_paused) = (true, true);
    page.set_window_size(80, 24);
    assert_eq!(text(&mut page), "0\n1\n");
    assert_eq!(page.take_clobber_notes().len(), 4, "x9 after a printf is noted once");

    other.run_until_break(2 + 50).unwrap();
    page.trade(&mut other);
    assert_eq!((page.steps_taken(), page.stdout_seen()), (52, 10));
    assert_eq!(text(&mut page), "2\n3\n4\n", "what the page has not shown yet");
    assert!(page.take_clobber_notes().is_empty(), "a note it has is not made again");
    assert_eq!(page.state_names(), ["mine"]);
    assert!(other.state_names().is_empty());
    let of_the_terminal = |cpu: &Cpu| (cpu.real_time, cpu.snapshots_paused, cpu.window_size.is_some());
    assert_eq!((of_the_terminal(&page), of_the_terminal(&other)), ((true, true, true), (false, false, false)));
    assert!(page.run_until_break(100).unwrap().hit_breakpoint);

    // Back to before what it has shown: nothing comes, and the count says what to take away.
    text(&mut page);
    let (mut early, _) = load(prints);
    early.run_until_break(2 + 10).unwrap();
    page.trade(&mut early);
    assert_eq!((text(&mut page), page.stdout_seen()), (String::new(), 2));

    // What it wrote to stderr goes by the same rule, on a count of its own.
    let moans = r#"
        .data
no:     .string "no\n"
        .text
        .global main
main:   mov     w19, 3
top:    mov     x0, 2
        ldr     x1, =no
        mov     x2, 3
        mov     x8, 64
        svc     0
        subs    w19, w19, 1
        b.ne    top
        ret
"#;
    let errors = |cpu: &mut Cpu| String::from_utf8(cpu.take_stderr()).unwrap();
    let ((mut shows, _), (mut ahead, _)) = (load(moans), load(moans));
    shows.run_until_break(1 + 7).unwrap();
    assert_eq!(errors(&mut shows), "no\n");
    ahead.run_until_break(1 + 14).unwrap();
    shows.trade(&mut ahead);
    assert_eq!((errors(&mut shows), shows.stderr_seen()), ("no\n".into(), 6));

    // Nor does a note it has come again on the way from the start.
    let (mut fresh, _) = load(prints);
    page.trade(&mut fresh);
    for _ in 0..22 {
        page.step().unwrap();
    }
    assert_eq!(page.steps_taken(), 22);
    assert!(page.take_clobber_notes().is_empty());
}
