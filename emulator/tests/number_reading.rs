//! What scanf, atof and atoi make of a number, held to the course server.
//! number-reading.txt holds one run of number-reading.asm a line, with what
//! the server printed: what scanf returned, the bytes it stored and the
//! input it left, since what stays is what a program's next scanf meets.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;

const PROBE: &str = include_str!("number-reading.asm");
const TABLE: &str = include_str!("number-reading.txt");

/// What the probe prints. With `typed`, the input comes a byte at a time to
/// a program that is already waiting, as from a keyboard: scanf must wait
/// wherever the next byte could change the answer.
fn run(args: &[&str], input: &str, typed: bool) -> String {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(PROBE, &cpu.host).expect("assemble");
    cpu.load_linked_image_with_args(&image, args).expect("load");
    if typed {
        for byte in input.bytes() {
            cpu.run_until_break(100_000).expect("run");
            assert!(cpu.is_blocked(), "{args:?} did not wait");
            cpu.push_stdin(&[byte]);
        }
    } else {
        cpu.push_stdin(input.as_bytes());
    }
    cpu.close_stdin();
    assert!(cpu.run_until_break(100_000).expect("run").halted, "{args:?} did not finish");
    String::from_utf8(cpu.take_stdout()).expect("the probe prints ASCII")
}

fn unescaped(text: &str) -> String {
    [("\\n", "\n"), ("\\t", "\t"), ("\\v", "\x0b"), ("\\f", "\x0c"), ("\\r", "\r")]
        .iter()
        .fold(text.to_string(), |text, (from, to)| text.replace(from, to))
}

#[test]
fn numbers_read_as_the_course_server_reads_them() {
    let mut wrong = Vec::new();
    let mut rows = 0;
    for row in TABLE.lines().filter(|line| !line.starts_with('#')) {
        let fields: Vec<String> = row.split('|').map(unescaped).collect();
        let [mode, text, input, want] = fields.as_slice() else {
            panic!("not a row: {row}");
        };
        rows += 1;
        for typed in [false, true] {
            let got = run(&[mode, text], input, typed);
            if got != format!("{want}\n") {
                wrong.push(format!("{row}\n    typed: {typed}, here: {got:?}"));
                break;
            }
        }
    }
    assert!(wrong.is_empty(), "{} of {rows} rows differ:\n{}", wrong.len(), wrong.join("\n"));
}
