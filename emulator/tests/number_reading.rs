//! What scanf, atof and atoi make of a number, and scanf of its other
//! conversions, held to the course server.
//! number-reading.txt holds one run of number-reading.asm a line, with what
//! the server printed: what scanf returned, the bytes it stored and the
//! input it left, since what stays is what a program's next scanf meets.
//! number-waiting.txt holds what it had printed while the input was still
//! open: a line typed at a prompt is answered without another.
//! scanf-formats.txt holds both for the length modifiers, the text and
//! character conversions, plain and wide, and the white space in a format.

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;

const PROBE: &str = include_str!("number-reading.asm");
const TABLE: &str = include_str!("number-reading.txt");
const WAITING: &str = include_str!("number-waiting.txt");
const FORMATS: &str = include_str!("scanf-formats.txt");

fn started(args: &[&str]) -> Cpu {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(PROBE, &cpu.host).expect("assemble");
    cpu.load_linked_image_with_args(&image, args).expect("load");
    cpu
}

/// What the probe prints. With `typed`, the input comes a byte at a time to
/// a program that is already waiting, as from a keyboard: scanf must wait
/// wherever the next byte could change the answer.
fn run(args: &[&str], input: &str, typed: bool) -> String {
    let mut cpu = started(args);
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
    printed(&mut cpu)
}

/// What the probe has printed once `text` is typed and the input stays open.
fn run_open(args: &[&str], text: &str) -> String {
    let mut cpu = started(args);
    cpu.run_until_break(100_000).expect("run");
    cpu.push_stdin(text.as_bytes());
    cpu.run_until_break(100_000).expect("run");
    assert!(cpu.is_blocked(), "{args:?} reads on until its input ends");
    printed(&mut cpu)
}

/// The probe's output, half a letter it left unread shown as the tables show it.
fn printed(cpu: &mut Cpu) -> String {
    String::from_utf8_lossy(&cpu.take_stdout()).into_owned()
}

/// A table's rows: the mode, the format or text, the input, and the output
/// (in scanf-formats.txt two of them, with the input open and at its end).
fn rows<const FIELDS: usize>(table: &'static str) -> impl Iterator<Item = [String; FIELDS]> {
    table.lines().filter(|line| !line.starts_with('#')).map(|row| {
        let fields: Vec<String> = row.split('|').map(unescaped).collect();
        fields.try_into().unwrap_or_else(|_| panic!("not a row: {row}"))
    })
}

fn unescaped(text: &str) -> String {
    [("\\n", "\n"), ("\\t", "\t"), ("\\v", "\x0b"), ("\\f", "\x0c"), ("\\r", "\r")]
        .iter()
        .fold(text.to_string(), |text, (from, to)| text.replace(from, to))
}

#[test]
fn numbers_read_as_the_course_server_reads_them() {
    let mut wrong = Vec::new();
    for [mode, text, input, want] in rows(TABLE) {
        for typed in [false, true] {
            let got = run(&[&mode, &text], &input, typed);
            if got != format!("{want}\n") {
                wrong.push(format!("{mode} {text} {input:?}, typed: {typed}\n    {want:?}\n    {got:?}"));
                break;
            }
        }
    }
    assert!(wrong.is_empty(), "{} rows differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn every_format_reads_stores_and_waits_as_on_the_course_server() {
    let mut wrong = Vec::new();
    for [mode, format, input, open, end] in rows(FORMATS) {
        let args = [mode.as_str(), format.as_str()];
        let end = format!("{end}\n");
        let got = [run(&args, &input, false), run(&args, &input, true), run_open(&args, &input)];
        if got != [end.as_str(), end.as_str(), open.as_str()] {
            wrong.push(format!("{mode} {format:?} {input:?}\n    {end:?}\n    {open:?}\n    {got:?}"));
        }
    }
    assert!(wrong.is_empty(), "{} rows differ:\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn a_typed_line_is_answered_without_another() {
    // Enter ends every number, so of the lines in the table scanf waits only
    // on one it read to the end of the input, which is when it returns -1.
    let lines = rows(TABLE).filter(|[_, _, input, _]| input.ends_with('\n')).map(|mut row| {
        let shown = row[3].find("ret=-1").unwrap_or(row[3].len() - "]".len());
        row[3].truncate(shown);
        row
    });
    let mut wrong = Vec::new();
    for [mode, text, input, want] in lines.chain(rows(WAITING)) {
        let got = run_open(&[&mode, &text], &input);
        if got != want {
            wrong.push(format!("{mode} {text} {input:?}\n    {want:?}\n    {got:?}"));
        }
    }
    assert!(wrong.is_empty(), "{} rows differ:\n{}", wrong.len(), wrong.join("\n"));
}
