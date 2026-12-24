//! Spellings GNU as takes that are easy to leave out of an assembler: the
//! aliases (`bics`, `ngc`, `bfc`, `lsrv`, `ldurb`, `mov` with a shift), `wsp`,
//! a shift amount that is a sum or a name, `.5` and `- 2.0`, `fcvt` with an
//! `h` register. gnu-spellings.txt holds the word GNU as writes for each line
//! and what the line does to one fixed state under qemu. The tests below it
//! are for what a table of lines cannot hold: a distance from the line
//! itself, a load that goes through memory, and the refusals.

use aarch64_emulator::assembler::assemble;
use aarch64_emulator::cpu::Cpu;
use aarch64_emulator::frontend::pipeline::assemble_hosted;
use aarch64_emulator::registers::NzcvFlags;

/// The state every line of the table starts from, which the script that
/// writes the table sets up under qemu too.
const X: [u64; 5] = [0x1111_1111_1111_1111, 0x8000_0001_8000_0005, 0xFFFF_FF07, 3, 0];
const D: [u64; 4] = [0x4444_4444_4444_4444, 0x4009_1EB8_51EB_851F, 0x4048_F5C3, 0x4248];

fn build(source: &str) -> Result<Cpu, String> {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host).map_err(|e| {
        let text = e.to_string();
        // "assembly error at line 4: ..." is the crate's own opening.
        text.split_once(": ").map_or(text.clone(), |(_, message)| message.to_string())
    })?;
    cpu.load_linked_image(&image).expect("load");
    Ok(cpu)
}

fn program(line: &str) -> String {
    format!(
        "ONE = 1\nSIZE = 8\nFAR = 4194305\n        .data\n        .balign 16\nbuf:    .skip 32\n        .text\n        \
         .balign 4\n        .global main\nmain:   {line}\n        ret\nlab:    ret\n"
    )
}

/// Register 0, or the bytes a store wrote, and the flags after one step.
fn step(line: &str, carry: bool) -> String {
    let mut cpu = build(&program(line)).unwrap_or_else(|e| panic!("`{line}`: {e}"));
    let buf = 0x60_0010;
    for (i, value) in X.into_iter().enumerate() {
        cpu.regs.write_gpr(i as u8, true, value);
    }
    cpu.regs.write_gpr(9, true, buf);
    for (i, value) in D.into_iter().enumerate() {
        cpu.regs.write_fpr_bits(i as u8, value);
    }
    let bytes: Vec<u8> = (0..32).map(|i| 0x81u8.wrapping_add(i * 3)).collect();
    cpu.mem.write_bytes(buf - 16, &bytes).unwrap();
    cpu.regs.set_nzcv(NzcvFlags::unpack(u8::from(carry) << 1));
    let sp = cpu.regs.read_sp();
    cpu.step().unwrap_or_else(|e| panic!("`{line}`: {e}"));
    let operands = line.split_once(' ').unwrap().1;
    let value = if line.starts_with("st") {
        cpu.mem.read_u64(buf - 4).unwrap()
    } else if operands.starts_with(['v', 'q', 'd', 's', 'h']) {
        cpu.regs.read_fpr_bits(0)
    } else if operands.contains("sp") {
        // sp starts elsewhere under qemu, so the table has the difference.
        (cpu.regs.read_gpr(0, true) as u32).wrapping_sub(sp as u32).into()
    } else {
        cpu.regs.read_gpr(0, true)
    };
    format!("{value:016x} {:04b}", cpu.regs.nzcv.pack())
}

#[test]
fn every_spelling_writes_the_word_gnu_as_does_and_does_what_it_does_under_qemu() {
    let mut wrong = Vec::new();
    let mut ran = 0;
    for row in include_str!("gnu-spellings.txt").lines().filter(|l| !l.starts_with('#')) {
        let cells: Vec<&str> = row.split('|').map(str::trim).collect();
        let (word, line) = (cells[0], cells[1]);
        let cpu = match build(&program(line)) {
            Ok(cpu) => cpu,
            Err(message) => {
                wrong.push(format!("`{line}`: {message}"));
                continue;
            }
        };
        let here = format!("{:08x}", cpu.mem.read_u32(0x40_0000).unwrap());
        if here != word {
            wrong.push(format!("`{line}`: GNU as writes {word}, here {here}"));
        } else if let [_, _, clear, set] = cells[..] {
            ran += 1;
            for (carry, server) in [(false, clear), (true, set)] {
                let here = step(line, carry);
                if here != server {
                    wrong.push(format!("`{line}` with C {carry}: qemu has {server}, here {here}"));
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} lines differ:\n{}", wrong.len(), wrong.join("\n"));
    assert!(ran > 100, "the table was not read whole: {ran}");
}

/// A number beside a branch or adr is a distance from the line, and a label
/// can have one added. The words are GNU as 2.42's for a program of its own.
#[test]
fn a_branch_and_adr_take_a_number_and_a_label_with_one_added() {
    for (line, word) in [
        ("b lab+4", 0x1400_0003u32),
        ("b lab - 4", 0x1400_0001),
        ("b .", 0x1400_0000),
        ("b . + 8", 0x1400_0002),
        ("b SIZE", 0x1400_0002),
        ("bl lab+4", 0x9400_0003),
        ("bl SIZE", 0x9400_0002),
        ("b.ne lab+4", 0x5400_0061),
        ("cbz x1, lab+4", 0xB400_0061),
        ("tbz x1, SIZE, lab", 0x3640_0041),
        ("tbnz x1, ONE + 2, lab + 4", 0x3718_0061),
        ("adr x1, 5", 0x3000_0021),
        ("adr x1, -3", 0x30FF_FFE1),
        ("adr x1, SIZE", 0x1000_0041),
        ("adr x1, lab+4", 0x1000_0061),
        ("adr x1, .", 0x1000_0001),
        ("adr x1, lab", 0x1000_0041),
    ] {
        let cpu = build(&program(line)).unwrap_or_else(|e| panic!("`{line}`: {e}"));
        assert_eq!(cpu.mem.read_u32(0x40_0000).unwrap(), word, "{line}");
    }
}

/// The word at `at` of a program with `line` there, between two labels in
/// each section, with names for them and for numbers above and below it.
fn word_among_names(line: &str) -> Result<u32, String> {
    let source = format!(
        "FAR = 4194312\n        .data\n        .balign 8\nlow:    .dword 1, 2\nhigh:   .dword 3\nINDATA = high\n        .text\n        \
         .balign 4\n        .global main\nmain:   nop\nnear:   nop\nnext:   nop\nNEAR = near\nMAIN = main\nGAP = next - near\n        \
         {line}\n        nop\nlater:  nop\nlast:   nop\nLATER = 3\nLAST = last\n        ret\n"
    );
    build(&source).map(|cpu| cpu.mem.read_u32(0x40_000C).unwrap())
}

/// A target above the program's first instruction is a distance from the
/// line like any other. The words are GNU as 2.42's with ld's relocation.
#[test]
fn a_target_before_the_first_instruction_is_as_near_as_it_is_written() {
    for (line, word) in [
        ("b main - 4", 0x17FF_FFFFu32),
        ("b . - 4", 0x17FF_FFFF),
        ("b START - 4", 0x17FF_FFFF),
        ("bl main-8", 0x97FF_FFFE),
        ("b.eq main - 4", 0x54FF_FFE0),
        ("cbz x1, main - 4", 0xB4FF_FFE1),
        ("tbz x1, 3, main - 4", 0x361F_FFE1),
        ("adr x0, main-8", 0x10FF_FFC0),
        ("adr x0, main - 4", 0x10FF_FFE0),
        ("adr x0, . - 4", 0x10FF_FFE0),
        ("adr x0, .-8", 0x10FF_FFC0),
        ("adr x0, START - 4", 0x10FF_FFE0),
        ("adr x0, -4 + main", 0x10FF_FFE0),
        ("adr x0, main - 8 - main", 0x10FF_FFC0),
        ("adr x0, -8", 0x10FF_FFC0),
    ] {
        let source = format!("        .text\n        .balign 4\n        .global main\nmain:   {line}\n        ret\nSTART = main\n");
        let cpu = build(&source).unwrap_or_else(|e| panic!("`{line}`: {e}"));
        assert_eq!(cpu.mem.read_u32(0x40_0000).unwrap(), word, "{line}");
    }
    assert_eq!(exit_code("ldr x0, =main - 8\nldr x1, =main\nsub x0, x1, x0"), Some(8));
}

/// `p = label` makes p an address: near enough to branch to, a distance from
/// its section's start where a number goes. A number past the start of the
/// code is still a number. The words are GNU as 2.42's.
#[test]
fn a_name_for_a_label_is_an_address_and_one_for_a_number_is_not() {
    for (line, word) in [
        ("b NEAR", 0x17FF_FFFEu32), ("b NEAR + 4", 0x17FF_FFFF), ("b MAIN", 0x17FF_FFFD), ("b LAST - 4", 0x1400_0002),
        ("b INDATA - high + near", 0x17FF_FFFE), ("adr x0, NEAR-4", 0x10FF_FFA0), ("adr x0, NEAR - MAIN", 0x1000_0020),
        ("adr x0, GAP", 0x1000_0020), ("cbz x0, LAST", 0xB400_0060),
        ("mov x0, NEAR", 0xD280_0080), ("mov x0, MAIN", 0xD280_0000), ("mov x0, INDATA+1", 0xD280_0220),
        ("add x0, x1, NEAR", 0x9100_1020), ("cmp x0, INDATA", 0xF100_401F), ("ldr x0, [x1, INDATA]", 0xF940_0820),
        ("and x0, x1, INDATA", 0x927C_0020), ("movz x0, NEAR", 0xD280_0080),
        // Less an address of this section, GNU as counts from the line.
        ("mov x0, low - near", 0xD280_0100), ("and x0, x1, low - near", 0x927D_0020), ("mov x0, low - later + 4", 0x9280_0060), ("add x0, x1, low - near + 32", 0x9100_A020),
        // A comparison asks about addresses too.
        ("mov x0, near < next", 0x9280_0000), ("mov x0, near == next", 0xD280_0000), ("mov x0, !near", 0xD280_0000),
        ("mov x0, last - later == 4", 0x9280_0000), ("mov x0, near + (5 == 5)", 0xD280_0060),
    ] {
        assert_eq!(word_among_names(line).unwrap_or_else(|e| panic!("`{line}`: {e}")), word, "{line}");
    }
    for line in [
        "adr x0, FAR", "b.eq FAR", "and x0, x1, MAIN", "adrp x0, 8 - near", "adrp x0, near == near", "adrp x0, !NEAR",
        "ldr w0, near < next", "ldr w0, near == near",
    ] {
        word_among_names(line).expect_err(line);
    }
    let message = word_among_names("b nosuch + 4").unwrap_err();
    assert!(message.starts_with("undefined reference to `nosuch'\n"), "{message}");
}

/// GNU as needs a shift amount, a bit number and a field's place while it
/// reads the line, so a name from further down is no use there.
#[test]
fn a_number_from_further_down_cannot_be_a_shift_amount() {
    for (line, operand) in [
        ("lsl x0, x1, last-later", 3), ("lsl x0, x1, LATER", 3), ("bfc x0, last-later, 3", 2), ("bfc x0, 3, last-later", 3),
        ("bfc x0, LATER, 3", 2), ("ubfx x0, x1, last-later, 3", 3), ("tbz x0, LATER, later", 2), ("extr x0, x1, x2, LATER", 4),
        ("ccmp x0, last-later, 0, eq", 2), ("shl v0.4s, v1.4s, LATER", 3), ("fcvtzs x0, d0, LATER", 3),
        ("lsl x0, x1, later - main + later", 3), ("lsl x0, x1, low - later", 3), ("lsl x0, x1, nosuch", 3),
        ("lsl x0, x1, near==next", 3), ("tbz x0, !near, later", 2),
    ] {
        let message = word_among_names(line).expect_err(line);
        let words = format!("constant expression required at operand {operand} -- `{}'\n", line.replace(", ", ","));
        assert!(message.starts_with(&words.replace(" - ", "-").replace(" + ", "+")), "`{line}`: {message}");
    }
    for line in [
        "add x0, x1, x2, lsl last-later", "add x0, x1, x2, lsl LATER", "add x0, x1, x2, lsl near", "and x0, x1, x2, lsl NEAR",
        "movz x0, 1, lsl later", "ldr x0, [x1, x2, lsl LATER]", "movi v0.4s, 1, lsl LATER+5", "mov x0, x1, lsl near",
    ] {
        let message = word_among_names(line).expect_err(line);
        assert!(message.contains("cannot be a shift amount: the assembler needs a number it knows on this line"), "`{line}`: {message}");
    }
    for (line, word) in [
        ("lsl x0, x1, next-near", 0xD37C_EC20u32), ("lsl x0, x1, GAP", 0xD37C_EC20), ("lsl x0, x1, INDATA - low", 0xD370_BC20),
        ("add x0, x1, x2, lsl next-near", 0x8B02_1020), ("lsl x0, x1, . - near", 0xD378_DC20),
        // Anywhere else the number can come later.
        ("mov x0, last-later", 0xD280_0080), ("add x0, x1, LATER", 0x9100_0C20), ("and x0, x1, last-later", 0x927E_0020),
        ("ldr x0, [x1, LATER+5]", 0xF940_0420),
    ] {
        assert_eq!(word_among_names(line).unwrap_or_else(|e| panic!("`{line}`: {e}")), word, "{line}");
    }
}

/// A d or s register takes from the literal pool what GNU as can put there.
#[test]
fn a_literal_for_an_fp_register_is_a_number_or_an_address() {
    for line in [
        "ldr d0, =NEAR*2", "ldr s0, =near*2", "ldr d0, =last-later", "ldr d0, =low - later", "ldr d0, =low - near",
        "ldr d0, =-near", "ldr s0, =near + next", "ldr d0, =later == later", "ldr d0, =near == next",
        "ldr d0, =!near", "ldr d0, =near + (last - later)", "ldr s0, =last - later + near",
    ] {
        let message = word_among_names(line).expect_err(line);
        let words = format!("constant expression expected at operand 2 -- `{}'\n", line.replace(", ", ",").replace(" - ", "-").replace(" + ", "+").replace(" == ", "=="));
        assert!(message.starts_with(&words) && message.contains("`ldr x9, =label`"), "`{line}`: {message}");
    }
    for line in [
        "ldr d0, =next-near", "ldr d0, =NEAR+4", "ldr s0, =4+near", "ldr d0, =LATER", "ldr d0, =LATER+5", "ldr d0, =.",
        "ldr d0, =(5 == 5)", "ldr d0, =last+4", "ldr d0, =near + (next - near)",
        // GNU as refuses these two, and the README lists them.
        "ldr x1, =near*2", "ldr x1, =last-later",
    ] {
        word_among_names(line).unwrap_or_else(|e| panic!("`{line}`: {e}"));
    }
    let message = word_among_names("ldr d0, =nosuch").unwrap_err();
    assert!(message.starts_with("undefined reference to `nosuch'"), "{message}");
}

/// The program's exit code, which `main` returns in w0.
fn exit_code(body: &str) -> Option<i64> {
    let source = format!(
        "        .data\n        .balign 8\nval:    .word -2, 7\nhalf:   .double 2.5\n        .text\n        .balign 4\n        \
         .global main\nmain:\n{}        ret\n",
        body.lines().map(|l| format!("        {}\n", l.trim())).collect::<String>()
    );
    let mut cpu = build(&source).unwrap_or_else(|e| panic!("{e}\n{source}"));
    cpu.run_until_break(10_000).unwrap();
    cpu.exit_code()
}

/// Each of these programs ends with the same code under qemu, built by gcc.
#[test]
fn a_literal_load_reaches_every_register_it_has_a_form_for() {
    for (body, code) in [
        ("ldr d0, =0x4004000000000000\nfcvtzs w0, d0", 2),
        ("ldr s0, =0x40e00000\nfcvtzs w0, s0", 7),
        ("ldr d1, =half\nfmov x1, d1\nldr d0, [x1]\nfcvtzs w0, d0", 2),
        ("ldr xzr, =5\nldr wzr, val\nmov w0, wzr", 0),
        ("ldrsw x1, val\nneg x0, x1", 2),
        ("ldrsw x0, val + 4", 7),
        ("mov x2, x29\nldr fp, =9\nmov x0, fp\nmov x29, x2", 9),
    ] {
        assert_eq!(exit_code(body), Some(code), "{body}");
    }
}

/// The server's words first, then one line that is the playground's own.
#[track_caller]
fn assert_refused(line: &str, words: &str, advice: &str) {
    let message = build(&program(line)).err().unwrap_or_else(|| panic!("`{line}` must be refused with `{words}`"));
    let (first, second) = message.split_once('\n').unwrap_or_else(|| panic!("`{line}`: no advice: {message}"));
    assert_eq!(first, words, "{line}");
    assert!(second.contains(advice) && !second.contains('\n'), "`{line}`: the advice does not say `{advice}`: {second}");
}

/// An address can have a number added and nothing else done to it.
#[test]
fn arithmetic_on_an_address_is_refused_in_the_words_of_gnu_as() {
    for (line, sides) in [
        ("mov w1, lab*2", "operands (.text and *ABS* sections) for `*'"),
        ("mov x1, 2*lab", "operands (*ABS* and .text sections) for `*'"),
        ("mov x1, lab<<1", "operands (.text and *ABS* sections) for `<<'"),
        ("mov x1, lab + main", "operands (.text and .text sections) for `+'"),
        ("mov x1, -lab", "operand (.text section) for `-'"),
        ("mov x1, ~buf", "operand (.data section) for `~'"),
        ("add x1, x2, .*2", "operands (.text and *ABS* sections) for `*'"),
        ("ldr x1, [x2, buf*2]", "operands (.data and *ABS* sections) for `*'"),
        ("ldr x1, lab*2", "operands (.text and *ABS* sections) for `*'"),
        ("b lab + lab", "operands (.text and .text sections) for `+'"),
        ("adr x1, lab*2", "operands (.text and *ABS* sections) for `*'"),
        ("adrp x1, buf*2", "operands (.data and *ABS* sections) for `*'"),
    ] {
        assert_refused(line, &format!("invalid {sides}"), "`ldr x9, =label`");
    }
    for line in ["mov x1, lab+4", "mov x1, 4+lab", "mov x1, buf - lab", "mov x1, SIZE - lab", "mov x1, (lab - main)*2", "mov x1, lab - main + lab", "mov x1, ~(lab - main)"] {
        build(&program(line)).unwrap_or_else(|e| panic!("`{line}`: {e}"));
    }
    // A label of another section taken away: GNU as names a symbol of its own there, so no words of its.
    for line in ["mov x1, SIZE - buf", "mov x1, lab - buf", "add x1, x2, 16 - buf", "adr x1, 8 - buf"] {
        let message = build(&program(line)).err().unwrap_or_else(|| panic!("`{line}` must be refused"));
        assert!(message.contains("`ldr x9, =label`") && !message.contains("invalid operand"), "`{line}`: {message}");
    }
}

/// An equate is judged by its own number, and one that names a label by
/// nothing, since Linux ignores svc's number.
#[test]
fn a_wide_equate_beside_svc_is_refused() {
    assert_refused("svc FAR", "immediate value out of range 0 to 65535 at operand 1 -- `svc FAR'", "write `svc 0`");
    build(&program("svc lab")).unwrap();
}

/// A number that does not fit 32 bits has no w register to go in, and mov
/// writes a repeating pattern with an instruction that cannot name xzr.
#[test]
fn a_number_too_wide_for_its_register_is_refused() {
    let words = "immediate cannot be moved by a single instruction";
    for line in ["mov w0, -4294967297", "mov w0, 4294967297", "mov w0, 0x1ffffffff", "mov w0, 0x5555555555555555"] {
        assert_refused(line, words, "does not fit in the 32 bits of `w0`");
    }
    assert_refused("mov wzr, 858993459", words, "`ldr wzr, =858993459`");
    assert_refused("mov xzr, 67108863", words, "`ldr xzr, =67108863`");
    for (line, operand) in [
        ("and w0, w1, 0x1ffffff00", 3),
        ("orr w0, w1, 0x100000001", 3),
        ("tst w0, 0x5555555555555555", 2),
        ("bic w0, w1, 0x100000001", 3),
    ] {
        let echo = line.replace(", ", ",");
        assert_refused(line, &format!("immediate out of range at operand {operand} -- `{echo}'"), "bits repeat");
    }
    // In a register of the line's width that the line does not use.
    let words = |echo: &str| format!("immediate out of range at operand 3 -- `{echo}'");
    assert_refused("bic w1, w9, 5", &words("bic w1,w9,5"), "`ldr w10, =5`");
    assert_refused("and x1, x2, 5", &words("and x1,x2,5"), "`ldr x9, =5`");
}

/// Lines with no address at all: a register where a label goes, which GNU as
/// leaves to ld, and a register with no such load.
#[test]
fn ldr_from_a_register_without_brackets_says_what_is_missing() {
    for (line, name, write) in [
        ("ldr x1, x2", "x2", "`ldr x1, [x2]`"),
        ("ldr w1, sp", "sp", "`ldr w1, [sp]`"),
        ("ldr d1, w2", "w2", "`ldr d1, [x2]`"),
        ("ldrsw x1, x2", "x2", "`ldrsw x1, [x2]`"),
    ] {
        assert_refused(line, &format!("undefined reference to `{name}'"), write);
    }
    assert_refused("ldr h1, buf", "operand mismatch -- `ldr h1,buf'", "write `ldr x9, =buf`, then `ldr h1, [x9]`");
    assert_refused("ldr h1, =buf", "operand mismatch -- `ldr h1,=buf'", "write `ldr x9, =buf`, then `ldr h1, [x9]`");
}

/// Registers, shifts and conditions come in two spellings, and a mix of the
/// two is a name of the program's own.
#[test]
fn a_name_in_mixed_case_is_not_the_register_or_the_shift() {
    for (line, words, write) in [
        ("add x0, x1, w2, Uxtb", "unexpected register in the immediate operand at operand 3", "`uxtb`"),
        ("cmp x1, x2, Lsl 2", "unexpected register in the immediate operand at operand 2", "`lsl`"),
        ("mvn x0, x1, Lsl 2", "shift operator expected at operand 2", "`lsl`"),
        ("mov x0, xzr, Uxtx 1", "shift operator expected at operand 2", "`uxtx`"),
        ("mov x0, x1, Lsl 2", "unexpected characters following instruction at operand 2", "`lsl`"),
        ("add x0, x1, 1, Lsl 12", "shift operator expected at operand 3", "`lsl`"),
        ("ldr x0, [x1, w2, Sxtw 3]", "shift operator expected at operand 2", "`sxtw`"),
        ("movi v0.4s, 1, Msl 8", "shift operator expected at operand 2", "`msl`"),
        ("csel x0, x1, x2, Eq", "invalid condition at operand 4", "`eq`"),
        ("cset w0, Ne", "invalid condition at operand 2", "`ne`"),
    ] {
        let echo = line.replace(", ", ",");
        assert_refused(line, &format!("{words} -- `{echo}'"), write);
    }
    for line in ["mov x0, Sp", "add Sp, Sp, 16", "mul x0, x1, Xzr", "ldr x0, [Fp, 8]"] {
        build(&program(line)).err().unwrap_or_else(|| panic!("`{line}` must be refused"));
    }
    for line in ["mov x0, SP", "ADD X0, X1, W2, UXTB", "csel x0, x1, x2, EQ", "Mov x0, x1", "B.Eq lab"] {
        build(&program(line)).unwrap_or_else(|e| panic!("`{line}`: {e}"));
    }
}

/// A word after the last operand, or a comma with nothing behind it.
#[test]
fn nothing_follows_the_last_operand() {
    let trailing = "unexpected characters following instruction";
    for (line, words) in [
        ("ret x1, x2", format!("{trailing} at operand 1 -- `ret x1,x2'")),
        ("ret x1,", format!("{trailing} at operand 1 -- `ret x1,'")),
        ("svc 0, 1", format!("{trailing} at operand 1 -- `svc 0,1'")),
        ("nop x1", format!("{trailing} -- `nop x1'")),
        ("svc", "missing immediate expression at operand 1 -- `svc'".to_string()),
    ] {
        assert_refused(line, &words, "");
    }
    for line in ["adc x0, x1, x2,", "neg w1, w2,", "cbz x1, lab,", "ldr x0, [x1],"] {
        build(&program(line)).err().unwrap_or_else(|| panic!("`{line}` must be refused"));
    }
}

/// `fcvt h0, d1` rounds once: this double is just past the middle of two
/// halves, and a single on the way would round it onto the middle and then
/// down to the even one.
#[test]
fn a_double_becomes_a_half_with_one_rounding() {
    let bits = (1.0f64 + 2f64.powi(-11) + 2f64.powi(-40)).to_bits();
    for (source, half) in [(bits, 0x3C01u64), ((1.0f64 + 2f64.powi(-11)).to_bits(), 0x3C00), (f64::NAN.to_bits() | 1 << 63, 0xFE00)] {
        let mut cpu = Cpu::new();
        cpu.load_program(&assemble("fcvt h0, d1").unwrap());
        cpu.regs.write_fpr_bits(1, source);
        cpu.step().unwrap();
        assert_eq!(cpu.regs.read_fpr_bits(0), half, "{source:#x}");
    }
}
