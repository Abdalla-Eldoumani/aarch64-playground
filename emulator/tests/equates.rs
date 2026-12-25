//! Names set with `=`, against GNU as 2.42. equates.txt holds a few hundred
//! programs that a script wrote: two to six names, each set one to three
//! times, that read each other above and below, in one file or two, some of
//! the lines written by m4 macros. A row is `program | answer`: ` ~ ` stands
//! between the program's lines, ` ~~ ` between its files, and the answer is
//! every byte of `.data` or the assembler's first word on why it refuses. The
//! tests below the table are for what it cannot hold.

use std::time::{Duration, Instant};

use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::{assemble_hosted, LinkedImage};
use aarch64_emulator::layout::DATA_BASE;

const HEAD: &str = "        .text\n        .global main\nmain:   ret\n        .data\n";

fn build(source: &str) -> Result<(LinkedImage, Cpu), String> {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).map_err(|e| e.to_string())?;
    cpu.load_linked_image(&image).expect("load");
    Ok((image, cpu))
}

/// Every byte of `.data`.
fn data(source: &str) -> Result<Vec<u8>, String> {
    let (image, cpu) = build(source)?;
    let end = image.data_spans.iter().find(|(from, _)| *from == DATA_BASE).map_or(DATA_BASE, |(_, to)| *to);
    Ok(cpu.mem.read_bytes(DATA_BASE, (end - DATA_BASE) as usize).unwrap())
}

/// The eight-byte numbers that `lines` lay down in `.data`.
fn numbers(lines: &str) -> Result<Vec<i64>, String> {
    let bytes = data(&format!("{HEAD}{lines}"))?;
    Ok(bytes.as_chunks().0.iter().map(|slot| i64::from_le_bytes(*slot)).collect())
}

#[test]
fn every_name_of_the_table_is_worth_what_gnu_as_makes_of_it() {
    let mut wrong = Vec::new();
    let mut read = 0;
    for row in include_str!("equates.txt").lines().filter(|row| !row.starts_with('#')) {
        let (program, answer) = row.split_once(" | ").unwrap();
        read += 1;
        let source = format!("{HEAD}{}\n", program.replace(" ~~ ", "\n# 1 \"helper.s\"\n.data\n").replace(" ~ ", "\n"));
        let here = data(&source).map(|bytes| bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>());
        let same = match &here {
            Ok(bytes) => bytes == answer,
            Err(_) => answer.starts_with("refused: "),
        };
        if !same {
            wrong.push(format!("{program}\n    there {answer}\n    here  {here:?}"));
        }
    }
    assert!(wrong.is_empty(), "{} of {read} programs differ:\n{}", wrong.len(), wrong.join("\n"));
    assert!(read > 300, "the table was not read whole: {read}");
}

/// The values are GNU as and ld 2.42's.
#[test]
fn a_name_read_above_its_line_is_the_one_its_own_file_sets() {
    let table = "table: .word 1, 2, 3, 4\nend:\n";
    for helper in ["", "\n# 1 \"helper.s\"\ncount = 0\n", "\n# 1 \"helper.s\"\ncount = 5\n.data\n.balign 8\n.quad count\n"] {
        let main = format!(".quad share\nshare = 120/count\n{table}count = (end - table)/4\n{helper}");
        let read = numbers(&main).unwrap();
        assert_eq!(read[0], 30, "{main}");
        assert_eq!(read.get(3).copied(), helper.contains("quad").then_some(5), "{main}");
    }
    // A file that sets the name reads its own, above or below, and one that does not reads another file's.
    assert_eq!(numbers(".quad K\nK = 7\n# 1 \"b.s\"\n.data\n.quad K\nK = 9\n.quad K\n# 1 \"c.s\"\n.data\n.quad K\n"), Ok(vec![7, 9, 9, 9]));
}

/// `=` on a name that has a value starts another: what stands above keeps the
/// one it read, and a line whose names have no value yet waits for them.
#[test]
fn an_equate_waits_for_the_definition_it_reads() {
    assert_eq!(numbers("B = 0\nB = A+1\nQ = 10/B\nA = 2\n.quad Q\n"), Ok(vec![3]));
    assert_eq!(numbers("A = 8\nA = N\nD = A+1\n.quad D\nN = 3\n"), Ok(vec![4]));
    assert_eq!(numbers("A = 1\nB = A*2\nA = 5\nC = A*2\n.quad B, C\n"), Ok(vec![2, 10]));
    let circle = numbers("C = C+1\n.quad C\nC = 3\n").unwrap_err();
    assert!(circle.contains("symbol definition loop encountered at `C'"), "{circle}");
    // An older definition that nothing reads is no mistake.
    assert_eq!(numbers("A = 1/Z\nA = 4\nZ = 0\n.quad A\n"), Ok(vec![4]));
    let read = numbers("A = 1/Z\n.quad A\nA = 4\nZ = 0\n").unwrap_err();
    assert!(read.contains("line 5: division by zero\n`Z` has its value from a line further down"), "{read}");
}

/// A name that is set again is another constant, also in the literal pool.
/// One macro that sets a name and loads it was the first number at each call.
#[test]
fn each_load_of_a_name_has_the_value_of_its_own_line() {
    let main = "define(load, `K = $1\n        ldr x$2, =K')dnl\n        .text\n        .global main\nmain:\n        \
                load(1, 0)\n        load(0x12345, 1)\n        ldr x2, =K + 1\n        load(1, 3)\n        ret\n";
    let (_, mut cpu) = build(main).unwrap();
    for _ in 0..4 {
        cpu.step().unwrap();
    }
    assert_eq!([0, 1, 2, 3].map(|n| cpu.regs.read_gpr(n, true)), [1, 0x12345, 0x12346, 1]);
}

/// GAS starts to count again where code follows data in .text, so a distance
/// over that place is no number on its line. A copy of it takes what GAS has
/// by then, and the lines below, instructions too, read the same number. The
/// values are GNU as 2.42's.
#[test]
fn code_after_data_starts_a_stretch_of_its_own() {
    let words = |lines: &str| {
        let (image, cpu) = build(&format!("        .text\n        .global main\nmain:\n{lines}")).unwrap();
        let bytes = cpu.mem.read_bytes(image.symbols["here"], 8).unwrap();
        [0, 4].map(|at| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()))
    };
    let mov = |value: u32| 0xd280_0000 | value << 5;
    let nop = 0xd503_201f;
    let after = "msg: .string \"hello, \"\n.balign 8\ntable: .word 3, 5\nf: nop\n";
    assert_eq!(words(&format!("{after}len = f\nnop\nlen = (fend - f)/4\nfend:\nhere: mov x0, len\nnop\n")), [mov(2), nop]);
    assert_eq!(words("table: .word 3, 5\nf: nop\nfend:\nsize = fend - f\nn = size\nhere: mov x0, size + 8\nmov x0, n + 8\n"), [mov(4), mov(4)]);
    // Code alone, and code after an alignment, are a known way apart.
    for data in ["", ".word 1\n.balign 4\n", ".balign 8\n"] {
        let lines = format!("{data}f: nop\nfend:\nsize = fend - f\nn = size\nhere: mov x0, size\nmov x0, n\n");
        assert_eq!(words(&lines), [mov(4), mov(4)], "{data}");
    }
    let shift = build("        .text\n        .global main\nmain: nop\ns: .word 5\nnop\ne:\nsize = e - s\nlsl x0, x1, size\n").err().unwrap_or_default();
    assert!(shift.contains("constant expression required at operand 3"), "{shift}");
}

/// A fill past a byte places its bytes one by one, so the lines below are a
/// known way from the ones above. One that is a byte starts a stretch.
#[test]
fn a_fill_past_a_byte_starts_no_stretch() {
    for (fill, total) in [("0x1ff", 16), ("-200", 16), ("0xff", 0), ("5", 0)] {
        let lines = format!("buf: .space 16, {fill}\nlen = end - buf\nend:\ntotal = len\n.quad total, len\n");
        assert_eq!(numbers(&lines).unwrap()[2..], [total, total], "{fill}");
    }
}

/// A name that was a place still counts from it when it is set to something
/// from further down, in any section, until a `.balign` or a `.skip` comes
/// after that place in its own.
#[test]
fn a_name_that_was_a_place_counts_from_it_while_its_stretch_is_open() {
    for (after, total) in [("", 24), (".quad 3\n", 24), (".balign 32\n", 8)] {
        let lines = format!(
            ".quad 1\n.balign 16\nd: .quad 2\nX = d\n{after}.text\nX = (b-a)&56\n.data\n.quad X\n.text\na: nop\nnop\nb:\n"
        );
        assert_eq!(numbers(&lines).unwrap().last(), Some(&total), "{after}");
    }
}

/// `==` can tell a name with no value yet from everything but itself, and a
/// size that goes round is worked out all the same.
#[test]
fn a_size_can_ask_about_a_name_from_further_down() {
    assert_eq!(data(&format!("{HEAD}.fill 2, 1, A!=4\nA = 4\n")), Ok(vec![255, 255]));
    assert_eq!(data(&format!("{HEAD}.fill 1, (A==A)&1, 7\nA = 4\n")), Ok(vec![7]));
    assert_eq!(data(&format!("{HEAD}.skip (C!=A)&1\n.byte 7\nA = A\nA = 4\nC = 5\n")), Ok(vec![0, 7]));
    // What went round was a number by the line that reads it, and a later line sets the name again.
    assert_eq!(numbers("C = C==A\nn = C\n.text\nmov x0, C\n.data\nC = 2\nA = 1\n.quad n, C\n"), Ok(vec![0, 2]));
    let refused = data(&format!("{HEAD}.fill 2, 1, A<4\nA = 4\n")).unwrap_err();
    assert!(refused.contains("bad or irreducible absolute expression"), "{refused}");
}

/// Two sizes made from one name that is set below them, with a line between
/// that reads the name: the second one still has its number.
#[test]
fn a_name_read_on_its_own_stays_a_number_for_the_next_size() {
    let sizes = "half = count*2\nwhole = count*4\ncount = 4\n";
    for lines in [
        ".comm ages, half, 8\n.comm seen, count\n.comm sums, whole, 8\n",
        ".lcomm ages, half\n.word count\n.lcomm sums, whole\n",
    ] {
        build(&format!("{HEAD}{sizes}{lines}")).unwrap_or_else(|refused| panic!("{lines}{refused}"));
    }
    let bytes = |lines: &str| data(&format!("{HEAD}{sizes}{lines}")).unwrap_or_else(|refused| panic!("{lines}{refused}"));
    let run = |byte: u8, times: usize| vec![byte; times];
    assert_eq!(bytes(".fill 1, half, count\n.fill 1, whole/4, count\n"), [vec![4], run(0, 7), vec![4], run(0, 3)].concat());
    assert_eq!(bytes(".balign half\n.byte count\n.balign whole\n.byte count\n"), [vec![4], run(0, 15), vec![4]].concat());
    let skips = bytes(".skip half, MARK\n.byte count\n.skip whole, MARK\n.byte count\nMARK = 7\n");
    assert_eq!(skips, [run(7, 8), vec![4], run(7, 16), vec![4]].concat());
}

/// GAS writes a fill it has no byte for yet as `.byte` would, so it is
/// refused where a `.byte` is, and it needs the count on the line.
#[test]
fn a_fill_from_further_down_has_to_be_a_byte() {
    for name in [".skip", ".space", ".zero"] {
        assert_eq!(data(&format!("{HEAD}{name} 4, A\n.byte 1\nA = 200\n")), Ok(vec![200, 200, 200, 200, 1]));
        for (lines, words) in [
            ("4, A\nA = 300", "value of 300 too large for field of 1 byte"),
            ("4, 10/A\nA = 0", "division by zero"),
            ("4, main", "cannot represent BFD_RELOC_8"),
            ("B, A\nA = 5\nB = 4", "unsupported variable size or fill value"),
        ] {
            let refused = data(&format!("{HEAD}{name} {lines}\n")).unwrap_err();
            assert!(refused.contains(words), "{name} {lines}: {refused}");
        }
        // A size is worked out before the division is looked at, and a number at hand is cut.
        assert_eq!(data(&format!("{HEAD}{name} 4/A\n.byte 1\nA = 0\n")), Ok(vec![0, 0, 0, 0, 1]));
        assert_eq!(data(&format!("{HEAD}A = 300\n{name} 2, A\n")), Ok(vec![44, 44]));
    }
}

/// Neither a long chain nor one that every line asks for again may take the
/// page down with it.
#[test]
fn a_long_chain_of_names_costs_what_its_length_does() {
    let started = Instant::now();
    let chain = |n: usize, body: &str| (0..n).map(|k| format!("a{k} = {}\n", body.replace('?', &(k + 1).to_string()))).collect::<String>();
    let n = 50_000;
    assert_eq!(numbers(&format!("{}a{n} = 7\n.quad a0\n", chain(n, "a?+1"))), Ok(vec![n as i64 + 7]));
    let circle = numbers(&format!("{}a{n} = -a0\n", chain(n, "-a?"))).unwrap_err();
    assert!(circle.contains("symbol definition loop"), "{circle}");
    // Each `u` that is set may have changed the chain, for all the assembler knows, and the copy asks for it.
    let read: String = (0..2000).map(|k| format!("r{k} = -u{k}\n")).collect();
    let again: String = (0..2000).map(|k| format!("u{k} = 1\nb = -a0\nc = b\n")).collect();
    let refused = numbers(&format!("{}{read}{again}a2000 = 1\n", chain(2000, "-a?"))).unwrap_err();
    assert!(refused.contains("take too long to work out"), "{refused}");
    assert!(started.elapsed() < Duration::from_secs(20), "{:?}", started.elapsed());
}
