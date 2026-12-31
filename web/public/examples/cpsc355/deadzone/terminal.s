// Terminal control and rendering. Puts the terminal in raw mode (each key
// arrives as soon as it is pressed, with no echo), then stages each frame in
// a cell buffer and sends only the cells that changed, so a frame costs one
// write instead of one per glyph (the character shown in one cell).

                .data

// termios is the struct that holds the terminal's settings (60 bytes)
                .balign 8
old_termios:    .skip   TERMIOS_SIZE            // Original terminal settings

// New termios storage
                .balign 8
new_termios:    .skip   TERMIOS_SIZE            // Modified terminal settings

// Terminal initialized flag
term_init:      .word   0                       // 0 = not initialized

// Status flags stdin came with
old_stdin_flags: .word  0

// Where the next staged glyph lands, and the colour it is staged in.
// Three adjacent words: cursor_move and write_char reach fb_y and
// fb_attr_cur at [fb_x, 4] and [fb_x, 8].
fb_x:           .word   0                       // Column 0..SCREEN_WIDTH-1
fb_y:           .word   0                       // Row 0..SCREEN_HEIGHT-1
fb_attr_cur:    .word   COLOR_RESET             // Colour applied to new cells

// Frame buffer
// Drawing stages a whole frame in fb_*, and screen_flush sends only the cells
// that differ from pv_* (what the terminal is already showing).
FLUSH_BUF_SIZE = 4096                           // Bytes per outgoing write

                .bss
                .balign 8
fb_char:        .skip   SCREEN_SIZE             // Glyph staged for each cell
fb_attr:        .skip   SCREEN_SIZE             // Colour staged for each cell
pv_char:        .skip   SCREEN_SIZE             // Glyph the terminal shows
pv_attr:        .skip   SCREEN_SIZE             // Colour the terminal shows
flush_buf:      .skip   FLUSH_BUF_SIZE          // Bytes on their way to stdout
fill_pattern:   .skip   8                       // Scratch: eight copies of a byte, reloaded as one doubleword

                .text

// ANSI escape sequences: byte strings the terminal reads as commands
ansi_clear:     .string "\x1b[2J"               // Clear entire screen
ansi_clear_len = . - ansi_clear - 1

ansi_home:      .string "\x1b[H"                // Cursor to home (1,1)
ansi_home_len = . - ansi_home - 1

ansi_hide:      .string "\x1b[?25l"             // Hide cursor
ansi_hide_len = . - ansi_hide - 1

ansi_show:      .string "\x1b[?25h"             // Show cursor
ansi_show_len = . - ansi_show - 1

ansi_reset:     .string "\x1b[0m"               // Reset all attributes
ansi_reset_len = . - ansi_reset - 1

ansi_last_row:  .string "\x1b[24;1H"            // Cursor to the bottom row
ansi_last_row_len = . - ansi_last_row - 1

                .balign 4

// terminal_init - Initialize terminal in raw mode
// Saves current settings and configures for game input
// Returns: 0 on success, -1 on failure
                .global terminal_init
terminal_init:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                mov     x0, STDIN
                mov     x1, TCGETS
                adrp    x2, old_termios
                add     x2, x2, :lo12:old_termios
                mov     x8, SYS_IOCTL
                svc     0
                cmp     x0, 0
                b.lt    terminal_init_fail

                adrp    x0, old_termios
                add     x0, x0, :lo12:old_termios
                adrp    x1, new_termios
                add     x1, x1, :lo12:new_termios
                mov     x2, TERMIOS_SIZE
                bl      memcpy_simple

                // Local flags: turn off line-at-a-time input (ICANON), echo
                // (ECHO), Ctrl-C and Ctrl-Z signals (ISIG) and Ctrl-V (IEXTEN)
                adrp    x0, new_termios
                add     x0, x0, :lo12:new_termios
                ldr     w1, [x0, TERMIOS_LFLAG]
                mov     w2, ICANON
                orr     w2, w2, ECHO
                orr     w2, w2, ISIG
                orr     w2, w2, IEXTEN
                bic     w1, w1, w2
                str     w1, [x0, TERMIOS_LFLAG]

                // Input flags: keep Enter as \r rather than \n (ICRNL), and
                // stop Ctrl-S and Ctrl-Q from pausing and resuming output (IXON)
                ldr     w1, [x0, TERMIOS_IFLAG]
                mov     w2, ICRNL
                orr     w2, w2, IXON
                bic     w1, w1, w2
                str     w1, [x0, TERMIOS_IFLAG]

                // Set VMIN = 0, VTIME = 0 for non-blocking reads: read()
                // returns at once, even when no key is waiting
                add     x1, x0, TERMIOS_CC
                mov     w2, 0
                strb    w2, [x1, TERMIOS_CC_VMIN]  // VMIN = 0
                strb    w2, [x1, TERMIOS_CC_VTIME] // VTIME = 0

                // Apply new terminal attributes
                mov     x0, STDIN
                mov     x1, TCSETS
                adrp    x2, new_termios
                add     x2, x2, :lo12:new_termios
                mov     x8, SYS_IOCTL
                svc     0
                cmp     x0, 0
                b.lt    terminal_init_fail

                // VMIN/VTIME above is a terminal setting, so a host that
                // checks only stdin's own file flags would still wait in
                // read(). Ask for non-blocking stdin both ways.
                mov     x0, STDIN
                mov     x1, F_GETFL
                mov     x8, SYS_FCNTL
                svc     0

                adrp    x1, old_stdin_flags
                add     x1, x1, :lo12:old_stdin_flags
                str     w0, [x1]

                orr     x2, x0, O_NONBLOCK      // Add the non-blocking bit
                mov     x0, STDIN
                mov     x1, F_SETFL
                mov     x8, SYS_FCNTL
                svc     0

                adrp    x0, term_init
                add     x0, x0, :lo12:term_init
                mov     w1, 1
                str     w1, [x0]

                // Hide the cursor, wipe the physical screen once, then start
                // the staged frame from a blank slate. pv_* is still all
                // zeroes, which no staged glyph matches, so the first flush
                // repaints every cell.
                bl      cursor_hide
                bl      term_clear_raw
                bl      screen_clear
                bl      screen_invalidate

                mov     x0, 0
                ldp     fp, lr, [sp], 16
                ret

terminal_init_fail:
                mov     x0, -1
                ldp     fp, lr, [sp], 16
                ret

// terminal_restore - Restore original terminal settings
// Should be called before program exit
// Returns: 0 on success, -1 on failure
                .global terminal_restore
terminal_restore:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                adrp    x0, term_init
                add     x0, x0, :lo12:term_init
                ldr     w0, [x0]
                cbz     w0, restore_done

                bl      cursor_show

                bl      reset_color

                // The shell reads through this same descriptor, so a leftover
                // O_NONBLOCK would make the next program's read() fail
                mov     x0, STDIN
                mov     x1, F_SETFL
                adrp    x2, old_stdin_flags
                add     x2, x2, :lo12:old_stdin_flags
                ldr     w2, [x2]
                mov     x8, SYS_FCNTL
                svc     0

                // Restore original terminal attributes
                mov     x0, STDIN
                mov     x1, TCSETS
                adrp    x2, old_termios
                add     x2, x2, :lo12:old_termios
                mov     x8, SYS_IOCTL
                svc     0
                cmp     x0, 0
                b.lt    restore_fail

                adrp    x0, term_init
                add     x0, x0, :lo12:term_init
                mov     w1, 0
                str     w1, [x0]

restore_done:
                mov     x0, 0
                ldp     fp, lr, [sp], 16
                ret

restore_fail:
                mov     x0, -1
                ldp     fp, lr, [sp], 16
                ret

// term_clear_raw - Physically clear the terminal, bypassing the frame buffer
// Used once at startup; gameplay clears the staged frame instead.
term_clear_raw:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                mov     x0, STDOUT
                adrp    x1, ansi_clear
                add     x1, x1, :lo12:ansi_clear
                mov     x2, ansi_clear_len
                mov     x8, SYS_WRITE
                svc     0

                mov     x0, STDOUT
                adrp    x1, ansi_home
                add     x1, x1, :lo12:ansi_home
                mov     x2, ansi_home_len
                mov     x8, SYS_WRITE
                svc     0

                ldp     fp, lr, [sp], 16
                ret

// term_write_raw - Send bytes straight to the terminal
// Parameters: x0 = pointer, x1 = length
// For the bell and for the messages printed once the game hands the terminal
// back; everything else belongs in the frame buffer.
                .global term_write_raw
term_write_raw:
                mov     x2, x1
                mov     x1, x0
                mov     x0, STDOUT
                mov     x8, SYS_WRITE
                svc     0
                ret

// write_str_raw - Send a null-terminated string straight to the terminal
// Parameters: x0 = pointer to string
                .global write_str_raw
write_str_raw:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                mov     x1, x0                  // Walk the string
raw_strlen_loop:
                ldrb    w2, [x1], 1
                cbnz    w2, raw_strlen_loop
                sub     x1, x1, x0              // Length + 1
                sub     x1, x1, 1               // Drop the terminator
                cbz     x1, write_str_raw_done  // Nothing to send

                bl      term_write_raw          // Hand it to the terminal

write_str_raw_done:
                ldp     fp, lr, [sp], 16
                ret

// screen_end - Park the cursor on the last row and reset colour, raw
// Called on the way out so the exit message lands on the bottom row.
                .global screen_end
screen_end:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                adrp    x0, ansi_last_row       // ESC [ 24 ; 1 H
                add     x0, x0, :lo12:ansi_last_row
                mov     x1, ansi_last_row_len
                bl      term_write_raw

                adrp    x0, ansi_reset          // ESC [ 0 m
                add     x0, x0, :lo12:ansi_reset
                mov     x1, ansi_reset_len
                bl      term_write_raw

                ldp     fp, lr, [sp], 16
                ret

// screen_clear - Blank the staged frame and send the cursor home
                .global screen_clear
screen_clear:
                stp     fp, lr, [sp, -32]!
                mov     fp, sp
                str     x19, [sp, 16]

                mov     w19, 0
screen_clear_loop:
                cmp     w19, SCREEN_HEIGHT
                b.ge    screen_clear_done
                mov     w0, w19
                mov     w1, ' '
                mov     w2, COLOR_RESET
                bl      fb_fill_row
                add     w19, w19, 1
                b       screen_clear_loop

screen_clear_done:
                bl      cursor_home             // Staged cursor back to 0,0

                ldr     x19, [sp, 16]
                ldp     fp, lr, [sp], 32
                ret

// screen_invalidate - Force the next flush to repaint every cell
// The diff alone keeps the screen right; this is for a state change that
// wants a clean repaint (first frame, menu <-> play, pause, level-up, boss).
// Both pv_ buffers are written because the flush reads both before writing
// either, and some hosts leave memory unreadable until it is first written.
                .global screen_invalidate
screen_invalidate:
                adrp    x0, pv_char
                add     x0, x0, :lo12:pv_char
                adrp    x3, pv_attr
                add     x3, x3, :lo12:pv_attr
                mov     w1, SCREEN_SIZE / 8     // Eight cells per store
invalidate_loop:
                str     xzr, [x0], 8            // No glyph is ever zero
                str     xzr, [x3], 8
                subs    w1, w1, 1
                b.ne    invalidate_loop
                ret

// fb_fill_row - Fill one whole screen row with a glyph and colour
// Parameters: w0 = row, w1 = glyph, w2 = colour
// Eight cells a store: ten stores a row instead of eighty.
                .global fb_fill_row
fb_fill_row:
                cmp     w0, SCREEN_HEIGHT
                b.ge    fb_fill_row_done
                cmp     w0, 0
                b.lt    fb_fill_row_done

                mov     w3, SCREEN_WIDTH
                mul     w3, w0, w3

                // Copy the glyph, then the colour, into all eight bytes
                adrp    x6, fill_pattern
                add     x6, x6, :lo12:fill_pattern
                strb    w1, [x6, 0]
                strb    w1, [x6, 1]
                strb    w1, [x6, 2]
                strb    w1, [x6, 3]
                strb    w1, [x6, 4]
                strb    w1, [x6, 5]
                strb    w1, [x6, 6]
                strb    w1, [x6, 7]
                ldr     x7, [x6]                // Eight copies of the glyph
                strb    w2, [x6, 0]
                strb    w2, [x6, 1]
                strb    w2, [x6, 2]
                strb    w2, [x6, 3]
                strb    w2, [x6, 4]
                strb    w2, [x6, 5]
                strb    w2, [x6, 6]
                strb    w2, [x6, 7]
                ldr     x8, [x6]                // Eight copies of the colour

                adrp    x4, fb_char
                add     x4, x4, :lo12:fb_char
                add     x4, x4, x3, uxtw
                adrp    x5, fb_attr
                add     x5, x5, :lo12:fb_attr
                add     x5, x5, x3, uxtw

                mov     w9, SCREEN_WIDTH / 8
fb_fill_row_loop:
                str     x7, [x4], 8
                str     x8, [x5], 8
                subs    w9, w9, 1
                b.ne    fb_fill_row_loop

fb_fill_row_done:
                ret

// fb_fill_row_pattern - Fill one screen row from an eight-glyph pattern
// Parameters: w0 = row, x1 = eight glyphs, byte 0 landing in column 0,
//             w2 = colour
// SCREEN_WIDTH is a multiple of eight, so the pattern tiles the row exactly
// and a textured row costs the same ten stores a flat fill does.
                .global fb_fill_row_pattern
fb_fill_row_pattern:
                cmp     w0, SCREEN_HEIGHT
                b.ge    fb_fill_pattern_done
                cmp     w0, 0
                b.lt    fb_fill_pattern_done

                mov     w3, SCREEN_WIDTH
                mul     w3, w0, w3

                adrp    x6, fill_pattern
                add     x6, x6, :lo12:fill_pattern
                strb    w2, [x6, 0]
                strb    w2, [x6, 1]
                strb    w2, [x6, 2]
                strb    w2, [x6, 3]
                strb    w2, [x6, 4]
                strb    w2, [x6, 5]
                strb    w2, [x6, 6]
                strb    w2, [x6, 7]
                ldr     x8, [x6]                // Eight copies of the colour

                adrp    x4, fb_char
                add     x4, x4, :lo12:fb_char
                add     x4, x4, x3, uxtw
                adrp    x5, fb_attr
                add     x5, x5, :lo12:fb_attr
                add     x5, x5, x3, uxtw

                mov     w9, SCREEN_WIDTH / 8
fb_fill_pattern_loop:
                str     x1, [x4], 8
                str     x8, [x5], 8
                subs    w9, w9, 1
                b.ne    fb_fill_pattern_loop

fb_fill_pattern_done:
                ret

// fb_panel - A filled, framed box staged into the frame buffer
// Parameters: w0 = x, w1 = y, w2 = width, w3 = height, w4 = frame colour
// The interior is blanked, so a box put over the play field hides what is
// under it instead of letting the field show through the gaps. Cells outside
// the screen are dropped, the way write_char drops them.
PANEL_GLYPH = '#'                               // Frame of every overlay box

                .global fb_panel
fb_panel:
                stp     fp, lr, [sp, -80]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]
                stp     x21, x22, [sp, 32]
                stp     x23, x24, [sp, 48]
                stp     x25, x26, [sp, 64]

                mov     w19, w0                 // Left column
                mov     w20, w1                 // Top row
                mov     w21, w2                 // Width
                mov     w22, w3                 // Height
                mov     w23, w4                 // Frame colour

                adrp    x24, fb_char
                add     x24, x24, :lo12:fb_char
                adrp    x25, fb_attr
                add     x25, x25, :lo12:fb_attr

                mov     w26, 0                  // Row within the box
fb_panel_row:
                cmp     w26, w22
                b.ge    fb_panel_done

                add     w0, w20, w26            // Screen row
                cmp     w0, 0
                b.lt    fb_panel_next_row
                cmp     w0, SCREEN_HEIGHT
                b.ge    fb_panel_done

                mov     w1, SCREEN_WIDTH
                madd    w1, w0, w1, w19         // Cell index of the left edge

                mov     w2, 0                   // Column within the box
fb_panel_col:
                cmp     w2, w21
                b.ge    fb_panel_next_row

                add     w3, w19, w2             // Screen column
                cmp     w3, 0
                b.lt    fb_panel_next_col
                cmp     w3, SCREEN_WIDTH
                b.ge    fb_panel_next_row

                // Edges carry the frame glyph, everything inside is blanked
                mov     w4, PANEL_GLYPH
                mov     w5, w23
                cbz     w26, fb_panel_put
                sub     w6, w22, 1
                cmp     w26, w6
                b.eq    fb_panel_put
                cbz     w2, fb_panel_put
                sub     w6, w21, 1
                cmp     w2, w6
                b.eq    fb_panel_put
                mov     w4, ' '
                mov     w5, COLOR_RESET

fb_panel_put:
                add     w7, w1, w2
                strb    w4, [x24, w7, uxtw]
                strb    w5, [x25, w7, uxtw]

fb_panel_next_col:
                add     w2, w2, 1
                b       fb_panel_col

fb_panel_next_row:
                add     w26, w26, 1
                b       fb_panel_row

fb_panel_done:
                ldp     x25, x26, [sp, 64]
                ldp     x23, x24, [sp, 48]
                ldp     x21, x22, [sp, 32]
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 80
                ret

// fb_meter - A bracketed bar of filled and empty segments
// Parameters: w0 = x, w1 = y, w2 = segments, w3 = segments filled,
//             w4 = colour of the filled part
// One bar style for every gauge on screen: health, the two ability charges.
METER_FULL = '#'                                // A charged segment
METER_EMPTY = '-'                               // A spent one

                .global fb_meter
fb_meter:
                stp     fp, lr, [sp, -64]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]
                stp     x21, x22, [sp, 32]
                str     x23, [sp, 48]

                mov     w21, w2                 // Segments
                mov     w22, w3                 // Filled
                mov     w23, w4                 // Filled colour
                bl      cursor_move

                cmp     w22, 0
                csel    w22, wzr, w22, lt
                cmp     w22, w21
                csel    w22, w21, w22, gt

                mov     w0, COLOR_BRIGHT_BLACK
                bl      set_color
                mov     w0, '['
                bl      write_char

                mov     w0, w23
                bl      set_color
                mov     w19, w22
fb_meter_full_loop:
                cbz     w19, fb_meter_empty
                mov     w0, METER_FULL
                bl      write_char
                sub     w19, w19, 1
                b       fb_meter_full_loop

fb_meter_empty:
                mov     w0, COLOR_BRIGHT_BLACK
                bl      set_color
                sub     w20, w21, w22
fb_meter_empty_loop:
                cbz     w20, fb_meter_close
                mov     w0, METER_EMPTY
                bl      write_char
                sub     w20, w20, 1
                b       fb_meter_empty_loop

fb_meter_close:
                mov     w0, ']'
                bl      write_char

                ldr     x23, [sp, 48]
                ldp     x21, x22, [sp, 32]
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 64
                ret

// cursor_home - Stage the next glyph at the top-left corner
                .global cursor_home
cursor_home:
                adrp    x0, fb_x
                add     x0, x0, :lo12:fb_x
                str     wzr, [x0]               // Column 0
                str     wzr, [x0, 4]            // Row 0
                ret

// cursor_move - Stage the next glyph at position (x, y)
// Parameters: w0 = x (column, 0-based), w1 = y (row, 0-based)
                .global cursor_move
cursor_move:
                adrp    x2, fb_x
                add     x2, x2, :lo12:fb_x
                str     w0, [x2]
                str     w1, [x2, 4]
                ret

// cursor_hide - Hide the cursor
                .global cursor_hide
cursor_hide:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                mov     x0, STDOUT
                adrp    x1, ansi_hide
                add     x1, x1, :lo12:ansi_hide
                mov     x2, ansi_hide_len
                mov     x8, SYS_WRITE
                svc     0

                ldp     fp, lr, [sp], 16
                ret

// cursor_show - Show the cursor
                .global cursor_show
cursor_show:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                mov     x0, STDOUT
                adrp    x1, ansi_show
                add     x1, x1, :lo12:ansi_show
                mov     x2, ansi_show_len
                mov     x8, SYS_WRITE
                svc     0

                ldp     fp, lr, [sp], 16
                ret

// set_color - Colour applied to every cell staged from here on
// Parameters: w0 = color code (30-37 or 90-97)
                .global set_color
set_color:
                adrp    x1, fb_attr_cur
                add     x1, x1, :lo12:fb_attr_cur
                str     w0, [x1]
                ret

// reset_color - Go back to the terminal default colour
                .global reset_color
reset_color:
                adrp    x1, fb_attr_cur
                add     x1, x1, :lo12:fb_attr_cur
                mov     w0, COLOR_RESET
                str     w0, [x1]
                ret

// write_char - Stage one glyph at the current position
// Parameters: w0 = character to write
// A newline moves to the start of the next row; anything outside the screen
// is dropped rather than wrapped, so a long string cannot shift the layout.
                .global write_char
write_char:
                adrp    x1, fb_x
                add     x1, x1, :lo12:fb_x
                ldr     w2, [x1]
                ldr     w3, [x1, 4]

                cmp     w0, '\n'
                b.eq    write_char_newline

                cmp     w3, 0
                b.lt    write_char_done
                cmp     w3, SCREEN_HEIGHT
                b.ge    write_char_done
                cmp     w2, 0
                b.lt    write_char_done
                cmp     w2, SCREEN_WIDTH
                b.ge    write_char_done

                mov     w4, SCREEN_WIDTH
                madd    w4, w3, w4, w2          // Cell index = row * 80 + col

                adrp    x5, fb_char
                add     x5, x5, :lo12:fb_char
                strb    w0, [x5, w4, uxtw]

                ldr     w6, [x1, 8]             // Current colour
                adrp    x5, fb_attr
                add     x5, x5, :lo12:fb_attr
                strb    w6, [x5, w4, uxtw]

                add     w2, w2, 1
                str     w2, [x1]

write_char_done:
                ret

write_char_newline:
                str     wzr, [x1]               // Back to column 0
                add     w3, w3, 1
                str     w3, [x1, 4]
                ret

// write_str - Stage a null-terminated string at the current position
// Parameters: x0 = pointer to string
                .global write_str
write_str:
                stp     fp, lr, [sp, -32]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]

                mov     x19, x0

write_str_loop:
                ldrb    w20, [x19], 1
                cbz     w20, write_str_done
                mov     w0, w20
                bl      write_char
                b       write_str_loop

write_str_done:
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 32
                ret

// write_num - Stage an integer at the current position
// Parameters: w0 = number to write
                .global write_num
write_num:
                stp     fp, lr, [sp, -64]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]
                str     x21, [sp, 32]

                mov     w1, w0
                add     x19, sp, 56
                mov     x20, x19

                cmp     w1, 0                   // Negative?
                b.ge    write_num_positive
                neg     w1, w1                  // Convert magnitude
                mov     w21, 1                  // Remember the sign
                b       write_num_convert

write_num_positive:
                mov     w21, 0

write_num_convert:
                mov     w4, 10
write_num_loop:
                udiv    w5, w1, w4
                msub    w6, w5, w4, w1
                add     w6, w6, '0'
                sub     x19, x19, 1
                strb    w6, [x19]
                mov     w1, w5
                cbnz    w1, write_num_loop

                cbz     w21, write_num_output   // Positive, nothing to prefix
                sub     x19, x19, 1
                mov     w6, '-'
                strb    w6, [x19]

write_num_output:
                cmp     x19, x20
                b.ge    write_num_done
                ldrb    w0, [x19], 1
                bl      write_char
                b       write_num_output

write_num_done:
                ldr     x21, [sp, 32]
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 64
                ret

// fb_emit_num - Append a small decimal to the outgoing byte buffer
// Parameters: w0 = value (0..999), x23 = write pointer
// Returns: x23 advanced. Changes only w0, w1 and w2, so the flush
// loop can keep its row and column in higher registers across the call.
fb_emit_num:
                cmp     w0, 10
                b.lt    fb_emit_num_ones
                cmp     w0, 100
                b.lt    fb_emit_num_tens

                mov     w1, 100
                udiv    w2, w0, w1
                msub    w0, w2, w1, w0
                add     w2, w2, '0'
                strb    w2, [x23], 1

fb_emit_num_tens:
                mov     w1, 10
                udiv    w2, w0, w1
                msub    w0, w2, w1, w0
                add     w2, w2, '0'
                strb    w2, [x23], 1

fb_emit_num_ones:
                add     w0, w0, '0'
                strb    w0, [x23], 1
                ret

// flush_buf_write - Hand the pending bytes to the terminal and start over
// Parameters: x23 = write pointer, x24 = buffer base
// Returns: x23 reset to x24. Clobbers x0, x1, x2, x8 and x9.
// In a terminal stdout is the descriptor stdin made non-blocking, so a slow
// one can take part of a frame or none of it. The rest waits its turn, or
// pv_* would describe cells the terminal never got.
flush_buf_write:
                mov     x9, x24                 // Next byte to send
flush_buf_write_loop:
                subs    x2, x23, x9             // Bytes pending
                b.eq    flush_buf_write_done
                mov     x1, x9
                mov     x0, STDOUT
                mov     x8, SYS_WRITE
                svc     0
                cmp     x0, 0
                b.lt    flush_buf_write_wait
                add     x9, x9, x0
                b       flush_buf_write_loop

flush_buf_write_wait:
                cmn     x0, EAGAIN
                b.ne    flush_buf_write_done    // No terminal left to wait for
                adrp    x0, sleep_req           // One frame
                add     x0, x0, :lo12:sleep_req
                mov     x1, 0
                mov     x8, SYS_NANOSLEEP
                svc     0
                b       flush_buf_write_loop

flush_buf_write_done:
                mov     x23, x24                // Buffer is empty again
                ret

// screen_flush - Send the cells that changed since the last frame
// Compares eight cells at a time so an unchanged group costs one check, and
// batches the bytes so a normal frame is a single write call.
// A run skips its cursor move only while it stays in one row, so the output
// looks the same at any terminal width.
                .global screen_flush
screen_flush:
                stp     fp, lr, [sp, -112]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]
                stp     x21, x22, [sp, 32]
                stp     x23, x24, [sp, 48]
                stp     x25, x26, [sp, 64]
                stp     x27, x28, [sp, 80]

                adrp    x19, fb_char
                add     x19, x19, :lo12:fb_char
                adrp    x20, pv_char
                add     x20, x20, :lo12:pv_char
                adrp    x21, fb_attr
                add     x21, x21, :lo12:fb_attr
                adrp    x22, pv_attr
                add     x22, x22, :lo12:pv_attr
                adrp    x24, flush_buf
                add     x24, x24, :lo12:flush_buf
                mov     x23, x24

                mov     w25, -1                 // Colour last sent
                mov     w26, 0                  // Index of the current cell
                mov     w28, -1                 // Where the cursor now sits
                mov     w27, SCREEN_SIZE / 8

flush_group_loop:
                ldr     x0, [x19]
                ldr     x1, [x20]
                ldr     x2, [x21]
                ldr     x3, [x22]
                eor     x0, x0, x1              // Glyph differences
                eor     x2, x2, x3              // Colour differences
                orr     x0, x0, x2
                cbnz    x0, flush_group_dirty

flush_group_next:
                add     x19, x19, 8
                add     x20, x20, 8
                add     x21, x21, 8
                add     x22, x22, 8
                add     w26, w26, 8
                subs    w27, w27, 1
                b.ne    flush_group_loop
                b       flush_finish

flush_group_dirty:
                mov     w7, 0

flush_cell_loop:
                ldrb    w5, [x19, w7, uxtw]     // Staged glyph
                ldrb    w6, [x20, w7, uxtw]     // Glyph on screen
                ldrb    w4, [x21, w7, uxtw]     // Staged colour
                ldrb    w8, [x22, w7, uxtw]     // Colour on screen
                cmp     w5, w6
                b.ne    flush_cell_emit
                cmp     w4, w8
                b.eq    flush_cell_next

flush_cell_emit:
                // Keep at least one cell's worth of headroom in the buffer
                sub     x0, x23, x24
                cmp     x0, FLUSH_BUF_SIZE - 32
                b.lt    flush_cell_room
                bl      flush_buf_write

flush_cell_room:
                add     w9, w26, w7             // Absolute cell index
                cmp     w9, w28                 // Already under the cursor?
                b.eq    flush_cell_color

                mov     w1, SCREEN_WIDTH
                udiv    w10, w9, w1
                msub    w11, w10, w1, w9
                mov     w1, 0x1b
                strb    w1, [x23], 1
                mov     w1, '['
                strb    w1, [x23], 1
                add     w0, w10, 1              // ANSI rows are 1-based
                bl      fb_emit_num
                mov     w1, ';'
                strb    w1, [x23], 1
                add     w0, w11, 1              // ANSI columns are 1-based
                bl      fb_emit_num
                mov     w1, 'H'
                strb    w1, [x23], 1

flush_cell_color:
                cmp     w4, w25                 // Colour already in effect?
                b.eq    flush_cell_glyph
                mov     w1, 0x1b
                strb    w1, [x23], 1
                mov     w1, '['
                strb    w1, [x23], 1
                mov     w0, w4
                bl      fb_emit_num
                mov     w1, 'm'
                strb    w1, [x23], 1
                mov     w25, w4

flush_cell_glyph:
                strb    w5, [x23], 1
                strb    w5, [x20, w7, uxtw]     // Screen now shows this
                strb    w4, [x22, w7, uxtw]
                add     w9, w26, w7
                add     w28, w9, 1              // Cursor advanced one cell

                // At the end of a row, forget the cursor position: only an
                // exactly-80-column terminal wraps there, and a wider one
                // would print the next row shifted right. A row can only end
                // on a group's last cell, as SCREEN_WIDTH is a multiple of 8.
                cmp     w7, 7
                b.ne    flush_cell_next
                mov     w10, SCREEN_WIDTH
                udiv    w11, w28, w10
                msub    w11, w11, w10, w28
                cbnz    w11, flush_cell_next
                mov     w28, -1                 // Position no longer known

flush_cell_next:
                add     w7, w7, 1
                cmp     w7, 8
                b.lt    flush_cell_loop
                b       flush_group_next

flush_finish:
                bl      flush_buf_write         // Send whatever is left

                ldp     x27, x28, [sp, 80]
                ldp     x25, x26, [sp, 64]
                ldp     x23, x24, [sp, 48]
                ldp     x21, x22, [sp, 32]
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 112
                ret

// memcpy_simple - Byte-at-a-time copy
// Parameters: x0 = source, x1 = dest, x2 = count
memcpy_simple:
                cbz     x2, memcpy_done
memcpy_loop:
                ldrb    w3, [x0], 1
                strb    w3, [x1], 1
                subs    x2, x2, 1
                b.ne    memcpy_loop
memcpy_done:
                ret
