//! Runs the example programs from the same files the web loader serves
//! (web/public/examples/cpsc355/, not a copy), so what students get and
//! what is tested cannot drift. Line endings are normalized to LF because
//! a Windows checkout can hand these files back as CRLF.

#[path = "common/example_files.rs"]
mod example_files;

use std::path::PathBuf;

use aarch64_emulator::cpu::Cpu;
use example_files::example_files;
use aarch64_emulator::frontend::pipeline::assemble_hosted;

/// `web/public/examples/cpsc355/`, resolved relative to the emulator crate.
fn examples_root() -> PathBuf {
    let mut p = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    p.pop(); // emulator/ -> repo root
    p.push("web/public/examples/cpsc355");
    p
}

fn read(rel: &str) -> String {
    let path = examples_root().join(rel);
    let raw = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    raw.replace("\r\n", "\n")
}

/// Assemble, load, optionally feed stdin, run to halt, return (stdout, exit).
fn run_example(src_rel: &str, stdin: Option<&str>) -> (String, Option<i64>) {
    let source = read(src_rel);
    let mut cpu = Cpu::new();
    let image = assemble_hosted(&source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble {src_rel}: {e}"));
    cpu.load_linked_image(&image)
        .unwrap_or_else(|e| panic!("load {src_rel}: {e}"));
    if let Some(input) = stdin {
        cpu.push_stdin(input.as_bytes());
    }
    let r = cpu
        .run_until_break(1_000_000)
        .unwrap_or_else(|e| panic!("run {src_rel}: {e}"));
    assert!(
        r.halted,
        "{src_rel} did not halt (still blocked for input: {})",
        cpu.is_blocked()
    );
    let stdout = String::from_utf8_lossy(&cpu.take_stdout())
        .replace("\r\n", "\n");
    (stdout, cpu.exit_code())
}

/// Drive a line-at-a-time (cooked mode) program from one stdin push,
/// stepping over its sleeps. The sleep count proves an animation paced
/// itself instead of printing every frame at once. The source is passed in
/// because the multi-file programs arrive already joined, as the web joins
/// them.
fn run_cooked_session(
    label: &str,
    source: &str,
    args: &[&str],
    drive: &str,
) -> (String, Option<i64>, u32) {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble {label}: {e}"));
    cpu.load_linked_image_with_args(&image, args)
        .unwrap_or_else(|e| panic!("load {label}: {e}"));
    cpu.push_stdin(drive.as_bytes());
    cpu.close_stdin();
    let mut sleeps = 0u32;
    loop {
        let r = cpu
            .run_until_break(10_000_000)
            .unwrap_or_else(|e| panic!("run {label}: {e}"));
        if r.halted {
            break;
        }
        if cpu.take_pending_sleep_ns().is_some() {
            sleeps += 1;
            continue;
        }
        assert!(!cpu.is_blocked(), "{label} ran out of scripted input");
    }
    let stdout = String::from_utf8_lossy(&cpu.take_stdout()).replace("\r\n", "\n");
    (stdout, cpu.exit_code(), sleeps)
}

/// A program of several files as the web joins them: main first, then each
/// helper behind a `# 1 "name"` line, in the loader's order.
fn joined(stem: &str) -> String {
    let mut source = read(&format!("{stem}.s"));
    for name in example_files(stem) {
        source.push_str(&format!("\n# 1 \"{name}\"\n"));
        source.push_str(&read(&format!("{stem}/{name}")));
    }
    source
}

/// The example with `body` as its entry point in place of its own, to reach
/// a state that takes minutes of play. The functions under it are the game's.
fn with_entry(source: &str, entry: &str, body: &str) -> String {
    let own = format!("\n{entry}:\n");
    assert!(source.contains(&own), "the program has a line `{entry}:`");
    let kept = source.replacen(&own, "\nplayed_entry:\n", 1);
    format!("{kept}\n    .text\n    .balign 4\n{entry}:\n{body}")
}

/// Press one key for each second frame of a program that takes its keys in
/// raw mode, until it ends.
fn run_key_session(label: &str, source: &str, keys: &[&str]) -> (String, Option<i64>) {
    let mut cpu = Cpu::new();
    let image = assemble_hosted(source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble {label}: {e}"));
    cpu.load_linked_image(&image)
        .unwrap_or_else(|e| panic!("load {label}: {e}"));
    let mut stdout = String::new();
    for frame in 0..2000usize {
        let r = cpu
            .run_until_break(1_000_000)
            .unwrap_or_else(|e| panic!("run {label}: {e}"));
        stdout.push_str(&String::from_utf8_lossy(&cpu.take_stdout()));
        if r.halted {
            assert!(!cpu.term.raw_mode, "{label} must give the terminal back");
            return (stdout, cpu.exit_code());
        }
        let _ = cpu.take_pending_sleep_ns();
        if frame % 2 == 1 {
            if let Some(key) = keys.get(frame / 2) {
                cpu.push_stdin(key.as_bytes());
            }
        }
    }
    panic!("{label} did not end after its {} keys", keys.len());
}

/// In console mode one escape byte shows up as a control code to the
/// student who picked the console over the terminal pane.
fn assert_plain_text(label: &str, stdout: &str) {
    let escapes = stdout.bytes().filter(|b| *b == 0x1b).count();
    assert_eq!(
        escapes, 0,
        "{label} wrote {escapes} escape bytes; the console face must write none"
    );
}

#[test]
fn globals_filler_multiplies_data_and_stores_the_product() {
    let (stdout, exit) = run_example("globals.s", None);
    assert_eq!(stdout, read("fixtures/globals.stdout"));
    assert_eq!(exit, Some(0));
}

#[test]
fn locals_filler_reads_two_ints_and_prints_sum_and_product() {
    let stdin = read("fixtures/locals.stdin");
    let (stdout, exit) = run_example("locals.s", Some(&stdin));
    assert_eq!(stdout, read("fixtures/locals.stdout"));
    assert_eq!(exit, Some(0));
}

/// The snake game throws away unread input every frame, so input pushed up
/// front never reaches its menu. Press keys like a player instead, one each
/// time the run stops: start, turn once, quit to game over, quit the menu.
/// The empty strings are the gaps between presses.
#[test]
fn snake_arcade_plays_a_timed_session_and_exits_cleanly() {
    let source = read("snake.s");
    let mut cpu = aarch64_emulator::cpu::Cpu::new();
    let image = aarch64_emulator::frontend::pipeline::assemble_hosted(&source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble snake.s: {e}"));
    cpu.load_linked_image(&image).expect("load snake.s");

    let script = [
        "", "", "
", "", "", "w", "", "", "q", "q", "", "", "q", "", "", "q", "", "", "q",
    ];
    let mut tokens = script.iter();
    let mut boundaries = 0u64;
    let mut halted = false;
    for _ in 0..4000 {
        let r = cpu.run_until_break(1_000_000).expect("run snake.s");
        if r.halted {
            halted = true;
            break;
        }
        let _ = cpu.take_pending_sleep_ns();
        boundaries += 1;
        // one press per two boundaries: the game drains stdin every frame,
        // so a press on every boundary would arrive mid-drain
        if boundaries.is_multiple_of(2) {
            if let Some(tok) = tokens.next() {
                cpu.push_stdin(tok.as_bytes());
            }
        }
        assert!(!cpu.blocked, "the arcade game must never block on stdin");
    }
    assert!(halted, "the scripted session must reach a clean exit");
    assert_eq!(cpu.exit_code, Some(0));
    let stdout = String::from_utf8_lossy(&cpu.take_stdout()).into_owned();
    assert!(stdout.contains("GAME OVER"), "the quit path shows the game over screen");
    assert!(stdout.contains("Time Alive"), "the run stats panel prints");
    // The menu is 22 rows and the playground's pane is often shorter. The pane
    // scrolls, so each drawing erases what the one before left there.
    assert_eq!(
        stdout.matches("\x1b[J").count(),
        stdout.matches("SELECT A MODE:").count(),
        "the menu erases the last one each time"
    );
    // The game put the terminal in raw mode to play and restored it on
    // the way out; a clean exit leaves the flag lowered.
    assert!(!cpu.term.raw_mode, "exit must restore the terminal");
}

/// One mine right in front of the snake, then a hundred meals. The exit code
/// is ten for each life left, and one more once a power-up lay on the board.
#[test]
fn snake_loses_a_life_on_a_mine_and_drops_power_ups() {
    let body = "
    ldr     x0, =current_level
    mov     w1, LEVEL_MINEFIELD
    str     w1, [x0]
    bl      init_game

    // The head starts in the middle and goes right
    ldr     x0, =obstacle_positions
    mov     w1, GRID_WIDTH / 2 + 1
    mov     w2, GRID_HEIGHT / 2
    stp     w1, w2, [x0]
    ldr     x0, =obstacle_count
    mov     w1, 1
    str     w1, [x0]
    bl      update_grid
    bl      move_snake
    bl      check_collisions
    ldr     x0, =obstacle_count
    str     wzr, [x0]
    bl      update_grid

    mov     w28, 100
meal_loop:
    ldr     x0, =snake_length
    mov     w1, INITIAL_SNAKE_LENGTH
    str     w1, [x0]
    bl      move_snake
    bl      check_collisions
    ldr     x0, =snake_head_index
    ldr     w0, [x0]
    ldr     x1, =snake_body
    ldr     x1, [x1, x0, lsl 3]
    ldr     x0, =food_position
    str     x1, [x0]
    bl      check_food_collision
    ldr     x0, =powerup_spawned
    ldr     w0, [x0]
    cbnz    w0, meals_done
    subs    w28, w28, 1
    b.ne    meal_loop
meals_done:
    ldr     x1, =lives_remaining
    ldr     w1, [x1]
    mov     w2, 10
    madd    w0, w1, w2, w0
    mov     x8, SYS_EXIT
    svc     0
";
    let source = with_entry(&read("snake.s"), "_start", body);
    let (_, exit, _) = run_cooked_session("snake.s", &source, &[], "");
    assert_eq!(exit, Some(21), "two of three lives are left, and one power-up lies there");
}

/// The calculator reads each key as it is pressed and throws away unread
/// input every frame, so it is driven like the snake game. The script
/// checks both entry modes (typed expressions follow precedence; a unary
/// key acts on the display), the divide-by-zero error, and that C clears it.
#[test]
fn calc_device_plays_a_timed_session_and_exits_cleanly() {
    let source = read("calc.s");
    let mut cpu = Cpu::new();
    let image = assemble_hosted(&source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble calc.s: {e}"));
    cpu.load_linked_image(&image).expect("load calc.s");
    assert!(!cpu.term.raw_mode, "nothing has run yet, so the terminal is still cooked");

    // tab moves between immediate and expression entry, `v` is the sqrt
    // key, `C` clears the entry, `q` gives the terminal back. The empty
    // tokens are the gaps a person leaves between presses.
    let script = [
        "", "", "\t", "", "2", "+", "3", "*", "4", "=", "",
        "\t", "", "9", "v", "",
        "5", "/", "0", "=", "",
        "C", "",
        "q",
    ];
    let mut tokens = script.iter();
    let mut boundaries = 0u64;
    let mut halted = false;
    let mut raw_rose = false;
    let mut stdout = String::new();
    // Where the C press lands in the stream, so the frames painted after
    // it can be read apart from the ones that carried the error.
    let mut cleared_at: Option<usize> = None;
    for _ in 0..6000 {
        let r = cpu.run_until_break(1_000_000).expect("run calc.s");
        stdout.push_str(&String::from_utf8_lossy(&cpu.take_stdout()));
        if r.halted {
            halted = true;
            break;
        }
        let _ = cpu.take_pending_sleep_ns();
        raw_rose |= cpu.term.raw_mode;
        boundaries += 1;
        // one press per two boundaries: the program drains stdin every
        // frame, so a press on every boundary would arrive mid-drain
        if boundaries.is_multiple_of(2) {
            if let Some(tok) = tokens.next() {
                if *tok == "C" {
                    cleared_at = Some(stdout.len());
                }
                cpu.push_stdin(tok.as_bytes());
            }
        }
        assert!(!cpu.blocked, "the device polls its keys, it must never block on stdin");
    }
    assert!(halted, "the scripted session must reach a clean exit");
    assert_eq!(cpu.exit_code, Some(0));
    // The raw-mode flag is what hands the web build its terminal pane.
    assert!(raw_rose, "the device must take the terminal over to draw itself");
    assert!(
        stdout.contains("2+3*4 = 14"),
        "expression entry evaluates with precedence, not left to right"
    );
    assert!(
        stdout.contains("sqrt(9) = 3"),
        "immediate entry applies the unary to whatever the display holds"
    );
    let cleared_at = cleared_at.expect("the script presses C");
    assert!(
        stdout[..cleared_at].contains("div by zero"),
        "5 / 0 = must put the display in its error state"
    );
    assert!(
        !stdout[cleared_at..].contains("div by zero"),
        "C must clear the error state, not leave it painted"
    );
    // The device put the terminal in raw mode to draw and restored it on
    // the way out; a clean exit leaves the flag lowered.
    assert!(!cpu.term.raw_mode, "exit must restore the terminal");
}

/// Delete arrives as ESC [ 3 ~ and F5 as ESC [ 1 5 ~. Neither is a key of
/// the calculator, so no digit of theirs may land in the sum. The last keys
/// come in one burst with the q, and their answer is still painted.
#[test]
fn calc_reads_an_escape_code_as_one_key_and_paints_the_last_one() {
    let keys = ["", "1", "2", "\x1b[3~", "\x1b[15~", "+", "5", "=", "", "C", "7*8=q"];
    let (stdout, exit) = run_key_session("calc.s", &read("calc.s"), &keys);
    assert_eq!(exit, Some(0));
    assert!(stdout.contains("12 + 5 = 17"), "delete and f5 leave the 12 alone");
    assert!(stdout.contains("7 * 8 = 56"), "the answer is on the screen before q ends it");
}

/// The same calculator with `console` in its argv: no key grid, no raw
/// mode, one answer per typed line. The script walks precedence, a unary,
/// the trig mode word, the error state, and the quit word.
#[test]
fn calc_console_face_answers_typed_lines_in_plain_text() {
    let (stdout, exit, _) = run_cooked_session(
        "calc.s console",
        &read("calc.s"),
        &["console"],
        "2+3*4\nsqrt(9)\ndeg\nsin(30)\n5/0\nq\n",
    );
    assert_eq!(exit, Some(0));
    assert!(stdout.contains("calc> "), "the plain face prompts per line");
    assert!(stdout.contains("= 14"), "precedence holds on the console path too");
    assert!(stdout.contains("= 3"), "sqrt(9) answers");
    assert!(stdout.contains("DEG"), "the mode word echoes the mode it switched to");
    assert!(stdout.contains("= 0.5"), "sin(30) in degrees");
    assert!(stdout.contains("div by zero"), "5/0 names the error instead of printing a number");
    assert!(stdout.contains("bye"), "the quit word ends the session");
    assert_plain_text("calc.s console", &stdout);
}

/// Menu-driven and line-at-a-time, so one scripted input covers the
/// session: past the splash, [4] speed down to 100 ms, [1] [1] the classic
/// preset, [5] brute force, then [0] out; blank lines answer the "press
/// enter" waits. Colour codes split each painted row into pieces, so every
/// check looks for text the program writes in one piece.
#[test]
fn two_sum_visualizer_walks_the_menus_and_traces_a_preset() {
    let (stdout, exit, sleeps) = run_cooked_session(
        "two-sum.s",
        &read("two-sum.s"),
        &[],
        "\n\
         4\n100\n\n\
         1\n1\n\n\
         5\n\n\
         0\n",
    );
    assert_eq!(exit, Some(0));
    assert!(stdout.contains("TWO-SUM"), "the title bar carries the app mark");
    assert!(stdout.contains("TWO-SUM, TRACED"), "the welcome screen draws its box");
    assert!(stdout.contains("press enter to begin"), "the splash waits for a key");
    assert!(
        stdout.contains("two-sum, traced in ARMv8 assembly"),
        "the home screen carries the tagline beside the app mark"
    );
    assert!(
        stdout.contains("six arrays and targets worth watching"),
        "the home menu spells each entry out, dsav style"
    );
    assert!(
        stdout.contains("animation delay in ms (100 to 3000):"),
        "[4] opens the speed screen with its bounds named"
    );
    assert!(
        stdout.contains("PRESETS") && stdout.contains("arr=[2,7,11,15]"),
        "[1] opens the preset picker with the classic array on it"
    );
    assert!(
        stdout.contains("check every pair (i, j) with i < j"),
        "the brute force screen names what it is about to do"
    );
    assert!(
        stdout.contains("i=0  j=1   arr[0]+arr[1] = 2 + 7 = 9   target = 9"),
        "the narration panel reports the comparison it is on"
    );
    assert!(
        stdout.contains("result: arr[0] (2) + arr[1] (7) = 9.  comparisons: 1."),
        "brute force answers the classic preset on its first pair"
    );
    assert!(stdout.contains("thanks for watching."), "the exit path prints the goodbye line");
    assert!(sleeps > 0, "the animation paces itself through usleep");
}

/// [7] runs both solvers with a pause after each. One enter answers one
/// pause, so after two of them the 4 is the menu's and opens the speed screen.
#[test]
fn two_sum_takes_one_enter_at_every_pause() {
    let (stdout, exit, _) = run_cooked_session(
        "two-sum.s",
        &read("two-sum.s"),
        &[],
        "\n4\n100\n\n1\n1\n\n7\n\n\n4\n100\n\n0\n",
    );
    assert_eq!(exit, Some(0));
    let second_answer = stdout.rfind("probes: 3  inserts: 1.").expect("the second solver ran");
    assert!(
        stdout[second_answer..].contains("animation delay in ms (100 to 3000):"),
        "two enters after 7 lead back to the menu"
    );
    assert!(stdout.contains("thanks for watching."), "and the 0 there ends it");
}

/// The same program with `console` in its argv: no canvas, no colour, just
/// the two solvers over one typed array. The drive is the classic input.
#[test]
fn two_sum_console_face_solves_a_typed_array_in_plain_text() {
    // The 1000 is out of range: the input check should name it and ask
    // again before taking 7.
    let (stdout, exit, _) = run_cooked_session(
        "two-sum.s console",
        &read("two-sum.s"),
        &["console"],
        "4\n2\n1000\n7\n11\n15\n9\n",
    );
    assert_eq!(exit, Some(0));
    assert!(
        stdout.contains("1000 is out of range"),
        "an out-of-range element is refused with its value named"
    );
    assert!(
        stdout.contains("brute force:  arr[0] (2) + arr[1] (7) = 9   comparisons: 1"),
        "the brute force line is labelled and carries its comparison count"
    );
    assert!(
        stdout.contains("hash set:     arr[0] (2) + arr[1] (7) = 9   probes: 3"),
        "the hash set line lands under it with its probe count"
    );
    assert_plain_text("two-sum.s console", &stdout);
}

/// With no argv the temperature program runs its interactive loop, one
/// reading per line: a good one, junk, one below absolute zero, then quit.
/// Colour codes split the scale row, so its fill is checked on its own
/// rather than as the whole row.
#[test]
fn temp_convert_answers_readings_and_refuses_impossible_ones() {
    let drive = "36.6C\nhello\n-300C\nq\n";
    let (stdout, exit, _) =
        run_cooked_session("temp-convert.s", &read("temp-convert.s"), &[], drive);
    assert_eq!(exit, Some(0));
    assert!(
        stdout.contains("  reading -------------------------------------------------"),
        "each reading is asked for under its own labelled rule"
    );
    assert!(stdout.contains("  > "), "the caret marks where the answer goes");
    assert!(
        stdout.contains("      36.60 C  =     97.88 F  =    309.75 K"),
        "a good reading comes back on all three scales"
    );
    assert!(
        stdout.contains("(*)+=========================+===+"),
        "the instrument draws its bulb and fills to the reading"
    );
    assert!(
        stdout.contains("  right about human body temperature."),
        "the band under the scales names where the reading landed"
    );
    assert!(
        stdout.contains("  need a number and a unit: 36.6C, 98.6F, 310K."),
        "junk gets one line naming the shape that was expected"
    );
    assert!(
        stdout.contains("  -300 C is below absolute zero (-273.15 C)."),
        "the number is quoted the way it was typed, the floor in its unit"
    );
    assert!(stdout.contains("bye."), "the quit word ends the loop cleanly");
}

/// A space before the unit changes nothing, in the args box or at the prompt.
#[test]
fn temp_convert_reads_a_unit_with_or_without_a_space() {
    let source = read("temp-convert.s");
    let answer = "      36.60 C  =     97.88 F  =    309.75 K";
    for args in [&["36.6C"][..], &["36.6", "C"], &["36.6 C"]] {
        let (stdout, exit, _) = run_cooked_session("temp-convert.s", &source, args, "");
        assert_eq!(exit, Some(0), "{args:?} is a reading: {stdout}");
        assert!(stdout.contains(answer), "{args:?} answered {stdout}");
    }
    for line in ["36.6C", "36.6 C"] {
        let drive = format!("{line}\nq\n");
        let (stdout, exit, _) =
            run_cooked_session("temp-convert.s console", &source, &["console"], &drive);
        assert_eq!(exit, Some(0));
        assert!(stdout.contains(answer), "{line} answered {stdout}");
        assert!(!stdout.contains("need a number"), "{line} is one reading");
    }
}

/// The same program with `console` in its argv: the same loop with the
/// colours left out, so the layout stays and the escape codes go. Same
/// script as above, so both modes are checked at the same points.
#[test]
fn temp_convert_console_face_draws_the_same_readings_in_plain_text() {
    let drive = "36.6C\nhello\n-300C\nq\n";
    let (stdout, exit, _) = run_cooked_session(
        "temp-convert.s console",
        &read("temp-convert.s"),
        &["console"],
        drive,
    );
    assert_eq!(exit, Some(0));
    assert!(
        stdout.contains("  reading -------------------------------------------------"),
        "the labelled rule survives with the colour gone"
    );
    assert!(
        stdout.contains("      36.60 C  =     97.88 F  =    309.75 K"),
        "the trio of scales answers the same way"
    );
    assert!(
        stdout.contains(" C -273.15 (*)+=========================+===+-----+  100.00"),
        "with no escapes in the way the whole scale row is one run"
    );
    assert!(
        stdout.contains("  -300 C is below absolute zero (-273.15 C)."),
        "the refusal keeps its wording on the plain face"
    );
    assert!(stdout.contains("bye."), "the quit word ends the loop cleanly");
    assert_plain_text("temp-convert.s console", &stdout);
}

/// The multi-file visualizer, joined the way the web's files strip joins it
/// (main first, then each helper behind a `# 1 "name"` line, in the
/// loader's order). One operation per data structure, then out through
/// every menu, so every file assembles, links, and runs.
#[test]
fn dsav_visualizer_links_across_its_files_and_runs_the_menus() {
    let source = joined("dsav");
    // Every module is visited: a drive that skipped some once let a printf
    // conversion the runtime rejected (`%*s`) ship in the sorting module.
    // Each line below is one module in menu order (array, stack, queue,
    // list, bst, rbt, heap, hash, graph, sorting, searching, recursion),
    // then exit; blank lines answer the "press enter" waits.
    let drive = "1\n2\n3\n10\n20\n30\n\n3\n\n0\n\n\
                 2\n1\n5\n\n2\n\n0\n\n\
                 3\n1\n5\n\n2\n\n0\n\n\
                 4\n1\n5\n\n5\n\n0\n\n\
                 5\n1\n5\n\n3\n5\n\n0\n\n\
                 6\n1\n5\n\n2\n5\n\n0\n\n\
                 7\n1\n5\n\n5\n\n0\n\n\
                 8\n1\n42\n\n4\n\n0\n\n\
                 9\n0\n\
                 10\n0\n\
                 11\n0\n\
                 12\n0\n\
                 0\n";
    let (stdout, exit, sleeps) = run_cooked_session("dsav", &source, &[], drive);
    assert_eq!(exit, Some(0));
    // the home screen: the app mark and this screen's name on the title
    // bar, the two group headings, and the tagline the kernel sets beside
    // them
    assert!(stdout.contains("DSAV"), "the title bar carries the app mark");
    assert!(stdout.contains("STRUCTURES") && stdout.contains("ALGORITHMS"));
    assert!(stdout.contains("data structures & algorithms in ARMv8 assembly"));
    assert!(
        stdout.contains("thanks for using dsav"),
        "the exit path prints the goodbye line"
    );
    assert!(sleeps > 0, "the animations pace themselves through usleep");
}

/// Building a tree of n values is n inserts, each of them a walk down the
/// tree: never O(n), and O(n^2) in a search tree whose values came in order.
#[test]
fn dsav_names_what_building_each_tree_costs() {
    for (tree, build, costs) in [
        ("5", "8", ["O(n log n)", "O(n log n)", "O(n^2)"]),
        ("6", "5", ["O(n log n)", "O(n log n)", "O(n log n)"]),
    ] {
        let drive = format!("{tree}\n{build}\n\n0\n\n0\n");
        let (stdout, exit, _) = run_cooked_session("dsav", &joined("dsav"), &[], &drive);
        assert_eq!(exit, Some(0));
        let screen = stdout.find("build the sample tree\x1b").expect("the screen that builds one");
        let named: Vec<&str> = stdout[screen..]
            .split("\x1b[")
            .filter_map(|run| run.split_once('m').map(|(_, text)| text.trim()))
            .filter(|text| text.starts_with("O("))
            .take(3)
            .collect();
        assert_eq!(named, costs, "best, average and worst in module {tree}");
    }
}

/// The multi-file survivor game, joined the way the files strip joins it
/// (constants.s first among the helpers, since an equate only works below
/// its definition). Like the snake game it throws away unread input every
/// frame, so the presses are timed by frame: past the title, start a run,
/// move, pause, resume, quit.
#[test]
fn deadzone_survivor_links_across_its_files_and_plays_a_timed_session() {
    let source = joined("deadzone");
    let mut cpu = Cpu::new();
    let image = assemble_hosted(&source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble deadzone: {e}"));
    cpu.load_linked_image(&image).expect("load deadzone");
    assert!(!cpu.term.raw_mode, "nothing has run yet, so the terminal is still cooked");

    // (frame, key): the first enter leaves the title while it is still
    // drawing itself, the second starts the run from the menu.
    let script: [(u64, &str); 10] = [
        (5, "\n"),
        (10, "\n"),
        (20, "d"),
        (25, "s"),
        (30, "d"),
        (35, "s"),
        (45, "p"),
        (60, "p"),
        (70, "d"),
        (80, "q"),
    ];
    // The frame the game is moving again by: the resume press is ten
    // frames behind it and the field has been repainted since, so
    // everything printed from here on is the field, not the overlay.
    const MOVING_AGAIN_BY: u64 = 70;
    let mut pending = script.iter();
    let mut next = pending.next();
    let mut boundaries = 0u64;
    let mut halted = false;
    let mut wants_terminal = false;
    let mut stdout = String::new();
    // Where the resumed field starts in the stream, so the frames painted
    // after it can be read apart from the ones that carried the overlay.
    let mut resumed_at: Option<usize> = None;
    for _ in 0..4000 {
        let r = cpu.run_until_break(1_000_000).expect("run deadzone");
        stdout.push_str(&String::from_utf8_lossy(&cpu.take_stdout()));
        if r.halted {
            halted = true;
            break;
        }
        let _ = cpu.take_pending_sleep_ns();
        wants_terminal |= cpu.term.raw_mode;
        boundaries += 1;
        if boundaries == MOVING_AGAIN_BY {
            resumed_at = Some(stdout.len());
        }
        while let Some((at, key)) = next {
            if *at > boundaries {
                break;
            }
            cpu.push_stdin(key.as_bytes());
            next = pending.next();
        }
        assert!(!cpu.blocked, "the game polls its keys, it must never block on stdin");
    }
    assert!(halted, "the scripted session must reach a clean exit");
    assert_eq!(cpu.exit_code, Some(0));
    // The raw-mode flag is what hands the web build its terminal pane.
    assert!(wants_terminal, "the game must take the terminal over to draw itself");
    assert!(stdout.contains("DEADZONE"), "the title screen carries the game's name");
    assert!(stdout.contains("START GAME"), "the first key gets past the title to the menu");
    // The status bar is drawn field by field with a colour per field, so
    // the labels are what survive as contiguous runs; the numbers beside
    // them arrive after their own escape.
    assert!(
        stdout.contains("HEALTH") && stdout.contains("WAVE ") && stdout.contains("KILLS "),
        "the second key starts a run, so the field's status bar draws"
    );
    assert!(
        stdout.contains("W A V E  "),
        "a run opens on the wave splash over the field"
    );
    assert!(
        stdout.contains("PAUSED"),
        "p over a live game paints the pause overlay"
    );
    let resumed_at = resumed_at.expect("the scripted session outlives the pause");
    assert!(
        !stdout[resumed_at..].contains("PAUSED"),
        "the second p resumes: the overlay stops being painted"
    );
    assert!(
        stdout.contains("Terminal restored. Goodbye!"),
        "q leaves through the cleanup path, not out from under the terminal"
    );
    // The game put the terminal in raw mode to draw and restored it on the
    // way out; a clean exit leaves the flag lowered.
    assert!(!cpu.term.raw_mode, "exit must restore the terminal");
}

/// Raw mode turns ctrl-c into a plain byte 3, so each screen has to act on
/// it: the title, the menu, the field, and the pause over it.
#[test]
fn deadzone_leaves_on_ctrl_c_from_every_screen() {
    let source = joined("deadzone");
    for keys in [
        &["", "\x03"][..],
        &["\n", "", "\x03"],
        &["\n", "\n", "", "\x03"],
        &["\n", "\n", "", "p", "", "\x03"],
        &["\n", "", "q"],
    ] {
        let (stdout, exit) = run_key_session("deadzone", &source, keys);
        assert_eq!(exit, Some(0), "after {keys:?}");
        assert!(stdout.contains("Terminal restored. Goodbye!"), "after {keys:?}");
    }
}

/// Twenty levels: each costs 50 XP more than the one before, and gives ten
/// more health, past the 255 that one byte holds. Then thirty level-ups:
/// each choice offered has a level left to give, and at the end there is
/// none to offer.
#[test]
fn deadzone_levels_cost_more_each_time_and_health_passes_255() {
    let body = "
    stp     fp, lr, [sp, -16]!
    mov     fp, sp
    bl      player_init
    bl      upgrades_init
    mov     w19, 20
level_loop:
    mov     w20, 0
xp_loop:
    add     w20, w20, 10
    mov     w0, 10
    bl      player_add_xp
    cbz     w0, xp_loop
    bl      player_get_max_health
    mov     w21, w0
    bl      player_get_health
    mov     w3, w21
    mov     w2, w0
    mov     w1, w20
    ldr     x0, =level_text
    bl      printf
    subs    w19, w19, 1
    b.ne    level_loop

    mov     w19, 30
deal_loop:
    bl      upgrades_generate_choices
    mov     w1, w0
    ldr     x0, =deal_text
    bl      printf
    mov     w0, 0
    bl      upgrades_apply
    subs    w19, w19, 1
    b.ne    deal_loop

    mov     w0, 0
    ldp     fp, lr, [sp], 16
    ret

level_text: .string \"%d XP %d of %d\\n\"
deal_text:  .string \"deal %d\\n\"
";
    let source = joined("deadzone");
    let (stdout, exit, _) = run_cooked_session("deadzone", &with_entry(&source, "main", body), &[], "");
    assert_eq!(exit, Some(0));
    let mut want: Vec<String> = (1..=20)
        .map(|n| format!("{} XP {health} of {health}", n * 50, health = 100 + n * 10))
        .collect();
    // 21 levels in all: 4 of fire rate, 2 of bullet speed, 5 of each other
    want.extend((1..=30).map(|n| format!("deal {}", (22i32 - n).clamp(0, 3))));
    assert_eq!(stdout.lines().collect::<Vec<_>>(), want);
    assert!(!source.contains("Move Speed+"), "an upgrade that did nothing is not offered");
}

/// The Flappy remake, joined the way the files strip joins it: flappy.s
/// holds the shared definitions and main, and the helpers follow in the
/// order of the repo's one-file bundle. In a 36 by 32 pane it takes the
/// playground's profile (palette indexes set with OSC 4), draws in half
/// blocks, and q gives the palette back with OSC 104 and exits 0.
#[test]
fn flappy_links_across_its_files_draws_and_quits_on_q() {
    let source = joined("flappy");
    let mut cpu = Cpu::new();
    let image = assemble_hosted(&source, &cpu.host)
        .unwrap_or_else(|e| panic!("assemble flappy: {e}"));
    cpu.load_linked_image(&image).expect("load flappy");
    // Driven the way the terminal pane drives it: the ring paused (a load
    // clears the pause), then the pane's size.
    cpu.snapshots_paused = true;
    cpu.set_window_size(36, 32);
    let mut stdout: Vec<u8> = Vec::new();
    let mut halted = false;
    let mut wants_terminal = false;
    for boundary in 0..4000u32 {
        let r = cpu.run_until_break(1_000_000).expect("run flappy");
        stdout.extend(cpu.take_stdout());
        if r.halted {
            halted = true;
            break;
        }
        let _ = cpu.take_pending_sleep_ns();
        wants_terminal |= cpu.term.raw_mode;
        // About two seconds of ticks on the title, then quit.
        if boundary == 120 {
            cpu.push_stdin(b"q");
        }
        assert!(!cpu.blocked, "the game polls its keys, it must never block on stdin");
    }
    let has = |needle: &[u8]| stdout.windows(needle.len()).any(|w| w == needle);
    assert!(halted, "q must end the game");
    assert_eq!(cpu.exit_code, Some(0));
    assert!(wants_terminal, "the game must take the terminal over to draw itself");
    assert!(has(b"\x1b]4;"), "the playground's profile sets its palette with OSC 4");
    assert!(has("\u{2580}".as_bytes()) || has("\u{2584}".as_bytes()), "the picture is drawn in half blocks");
    assert!(has(b"\x1b]104"), "q gives the terminal its palette back");
    assert!(!cpu.term.raw_mode, "exit must restore the terminal");
}

/// Driving the menus cannot catch an unsupported printf conversion in a
/// branch the script never reaches, yet it still stops the program for the
/// student who does (how `%*s` once shipped). Scanning the format strings
/// covers every branch at once.
#[test]
fn shipped_examples_only_use_conversions_the_runtime_implements() {
    // What hosted/printf.rs accepts: flags, a width (digits or a `*`
    // taking it from the varargs), a .precision in either form, the
    // length modifiers, and one of these conversions.
    const CONVERSIONS: &str = "diouxXeEfgGcspn%";
    let mut offenders: Vec<String> = Vec::new();

    let mut names: Vec<String> = ["calc.s", "deadzone.s", "dsav.s", "temp-convert.s", "two-sum.s"]
        .iter()
        .map(|n| (*n).to_string())
        .collect();
    for dir in ["deadzone", "dsav"] {
        let mut extras: Vec<String> = std::fs::read_dir(examples_root().join(dir))
            .unwrap_or_else(|e| panic!("the {dir} helper directory is served from web/public: {e}"))
            .filter_map(|e| e.ok())
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.ends_with(".s"))
            .map(|n| format!("{dir}/{n}"))
            .collect();
        extras.sort();
        names.append(&mut extras);
    }
    assert!(
        names.len() >= 33,
        "expected both multi-file programs plus the three single-file ones, got {names:?}"
    );

    for rel in &names {
        let text = read(rel);
        for (n, line) in text.lines().enumerate() {
            // Only a NUL-terminated string (.string or .asciz) can be a
            // printf format. A `%` in a comment, a `msub`, or a plain
            // `.ascii` run (calc draws its keypad from one) is not, and
            // flagging those would raise false alarms.
            let Some(open) = line.find('"') else { continue };
            let trimmed = line.trim_start();
            if !(trimmed.starts_with(".string")
                || trimmed.starts_with(".asciz")
                || line[..open].contains(".string")
                || line[..open].contains(".asciz"))
            {
                continue;
            }
            let Some(close) = line.rfind('"') else { continue };
            if close <= open {
                continue;
            }
            let lit = &line[open + 1..close];
            let bytes = lit.as_bytes();
            let mut i = 0;
            while i < bytes.len() {
                if bytes[i] != b'%' {
                    i += 1;
                    continue;
                }
                // Walk the spec the way hosted/printf.rs does, then look at
                // whatever it stopped on.
                let mut j = i + 1;
                while j < bytes.len() && b"-+ #0".contains(&bytes[j]) {
                    j += 1;
                }
                if j < bytes.len() && bytes[j] == b'*' {
                    j += 1;
                } else {
                    while j < bytes.len() && bytes[j].is_ascii_digit() {
                        j += 1;
                    }
                }
                if j < bytes.len() && bytes[j] == b'.' {
                    j += 1;
                    if j < bytes.len() && bytes[j] == b'*' {
                        j += 1;
                    } else {
                        while j < bytes.len() && bytes[j].is_ascii_digit() {
                            j += 1;
                        }
                    }
                }
                while j < bytes.len() && b"hlLzjt".contains(&bytes[j]) {
                    j += 1;
                }
                if j >= bytes.len() {
                    break;
                }
                if !CONVERSIONS.contains(bytes[j] as char) {
                    offenders.push(format!(
                        "{}:{}: `%{}`: {}",
                        rel,
                        n + 1,
                        bytes[j] as char,
                        line.trim()
                    ));
                }
                // Step PAST the conversion, so the second `%` of an escaped
                // `%%` is consumed here instead of starting a fresh spec.
                i = j + 1;
            }
        }
    }

    assert!(
        offenders.is_empty(),
        "shipped examples use printf conversions the hosted runtime rejects:\n{}",
        offenders.join("\n")
    );
}
