// Level-up upgrades: five kinds of up to five levels each, the random
// three-way choice offered on level up, and the menu over the paused field.

// Upgrade types
UPGRADE_FIRE_RATE = 0                           // Faster firing
UPGRADE_DAMAGE = 1                              // More damage per hit
UPGRADE_PROJ_SPEED = 2                          // Faster projectiles
UPGRADE_MAX_HEALTH = 3                          // Increase max HP
UPGRADE_MULTI_SHOT = 4                          // Fire multiple projectiles
UPGRADE_COUNT = 5                               // Total upgrade types

NUM_CHOICES = 3                                 // Choices shown on level up
OFFERED_COUNT = NUM_CHOICES * 4                 // Offset of the count after them

// Upgrade base values
// Fire rate: base 10, -2 per level
BASE_FIRE_RATE = 10
FIRE_RATE_BONUS = 2

// Damage: base 1, +1 per level
BASE_DAMAGE = 1
DAMAGE_BONUS = 1

// Projectile speed: base 3 frames per move, -1 per level
BASE_PROJ_SPEED = 3

// Max health: +20 per level
HEALTH_BONUS = 20

// Multi-shot: +1 projectile per level
MULTI_SHOT_BONUS = 1

                .data

// Current upgrade levels (one byte per upgrade type)
                .balign 4
upgrade_levels: .skip   UPGRADE_COUNT           // All start at 0

// Levels each type can take, in the order above. Fire rate and projectile
// speed stop at the last level that still changes anything.
upgrade_caps:   .byte   4, 5, 2, 5, 5

// Types with a level left to give, while the choices are being dealt
open_upgrades:  .skip   UPGRADE_COUNT

// Currently offered upgrade choices
                .balign 4
offered_upgrades: .word 0, 0, 0                 // Upgrade types offered
                .word   0                       // OFFERED_COUNT: how many are real

                .text

// Upgrade names for UI display
upgrade_name_fire_rate:   .string "Fire Rate+"
upgrade_name_damage:      .string "Damage+"
upgrade_name_proj_speed:  .string "Bullet Speed+"
upgrade_name_max_health:  .string "Max Health+"
upgrade_name_multi_shot:  .string "Multi-Shot+"

// Level up UI strings
msg_levelup_title:  .string "LEVEL UP"
msg_levelup_choose: .string "Take one: press its number"

// The choice panel, centred on the play field
LEVELUP_PANEL_X = 18
LEVELUP_PANEL_Y = 6
LEVELUP_PANEL_W = 44
LEVELUP_PANEL_H = 10
msg_choice_1:       .string "[1] "
msg_choice_2:       .string "[2] "
msg_choice_3:       .string "[3] "
msg_level_indicator: .string " (Lv "
msg_close_paren:    .string ")"

                .balign 4

// upgrades_init - Initialize upgrade system
                .global upgrades_init
upgrades_init:
                stp     fp, lr, [sp, -16]!
                mov     fp, sp

                // Clear all upgrade levels
                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                mov     w1, 0
                mov     w2, UPGRADE_COUNT

upgrades_init_loop:
                cbz     w2, upgrades_init_done
                strb    w1, [x0], 1
                sub     w2, w2, 1
                b       upgrades_init_loop

upgrades_init_done:
                ldp     fp, lr, [sp], 16
                ret

// upgrades_generate_choices - Deal up to three different upgrades at random
// Returns: w0 = how many there are, 0 once every type is at its cap
                .global upgrades_generate_choices
upgrades_generate_choices:
                stp     fp, lr, [sp, -48]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]
                stp     x21, x22, [sp, 32]

                adrp    x19, open_upgrades
                add     x19, x19, :lo12:open_upgrades
                adrp    x21, offered_upgrades
                add     x21, x21, :lo12:offered_upgrades

                // List the types below their cap
                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                adrp    x1, upgrade_caps
                add     x1, x1, :lo12:upgrade_caps
                mov     w20, 0                  // Types listed
                mov     w2, 0                   // Type
list_open_loop:
                ldrb    w3, [x0, w2, uxtw]
                ldrb    w4, [x1, w2, uxtw]
                cmp     w3, w4
                b.ge    list_open_next
                strb    w2, [x19, w20, uxtw]
                add     w20, w20, 1
list_open_next:
                add     w2, w2, 1
                cmp     w2, UPGRADE_COUNT
                b.lt    list_open_loop

                mov     w22, 0                  // Choices dealt
deal_choice_loop:
                cbz     w20, deal_done
                cmp     w22, NUM_CHOICES
                b.ge    deal_done

                mov     w0, w20
                bl      random_range
                ldrb    w1, [x19, w0, uxtw]
                str     w1, [x21, w22, uxtw 2]
                add     w22, w22, 1

                // The last type listed takes the dealt one's place
                sub     w20, w20, 1
                ldrb    w1, [x19, w20, uxtw]
                strb    w1, [x19, w0, uxtw]
                b       deal_choice_loop

deal_done:
                str     w22, [x21, OFFERED_COUNT]
                mov     w0, w22

                ldp     x21, x22, [sp, 32]
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 48
                ret

// upgrades_apply - Apply the selected upgrade
// Parameters: w0 = choice index (0, 1, or 2)
// Returns: w0 = 1 if it was taken, 0 if there is no such choice
                .global upgrades_apply
upgrades_apply:
                stp     fp, lr, [sp, -32]!
                mov     fp, sp
                str     x19, [sp, 16]

                adrp    x1, offered_upgrades
                add     x1, x1, :lo12:offered_upgrades
                ldr     w2, [x1, OFFERED_COUNT]
                cmp     w0, w2
                b.hs    apply_not_offered       // Unsigned, so below 0 fails too
                ldr     w19, [x1, w0, uxtw 2]   // w19 = upgrade type

                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                ldrb    w1, [x0, w19, uxtw]
                add     w1, w1, 1
                strb    w1, [x0, w19, uxtw]

                cmp     w19, UPGRADE_MAX_HEALTH
                b.ne    apply_taken

                adrp    x0, player_data
                add     x0, x0, :lo12:player_data

                ldrh    w1, [x0, PLAYER_MAX_HP]
                add     w1, w1, HEALTH_BONUS
                strh    w1, [x0, PLAYER_MAX_HP]

                strh    w1, [x0, PLAYER_HEALTH]

apply_taken:
                mov     w0, 1
                b       apply_done

apply_not_offered:
                mov     w0, 0

apply_done:
                ldr     x19, [sp, 16]
                ldp     fp, lr, [sp], 32
                ret

// upgrades_get_fire_rate - Get current fire rate (lower = faster)
// Returns: w0 = fire rate in frames
                .global upgrades_get_fire_rate
upgrades_get_fire_rate:
                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                ldrb    w0, [x0, UPGRADE_FIRE_RATE]

                mov     w1, FIRE_RATE_BONUS
                mul     w0, w0, w1
                mov     w1, BASE_FIRE_RATE
                sub     w0, w1, w0
                ret

// upgrades_get_damage - Get current damage per projectile
// Returns: w0 = damage amount
                .global upgrades_get_damage
upgrades_get_damage:
                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                ldrb    w0, [x0, UPGRADE_DAMAGE]

                mov     w1, DAMAGE_BONUS
                mul     w0, w0, w1
                add     w0, w0, BASE_DAMAGE
                ret

// upgrades_get_proj_speed - Get projectile speed (lower = faster)
// Returns: w0 = speed in frames per move
                .global upgrades_get_proj_speed
upgrades_get_proj_speed:
                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                ldrb    w0, [x0, UPGRADE_PROJ_SPEED]

                // Calculate: BASE - level
                mov     w1, BASE_PROJ_SPEED
                sub     w0, w1, w0
                ret

// upgrades_get_multi_shot - Get number of extra projectiles
// Returns: w0 = extra projectile count
                .global upgrades_get_multi_shot
upgrades_get_multi_shot:
                adrp    x0, upgrade_levels
                add     x0, x0, :lo12:upgrade_levels
                ldrb    w0, [x0, UPGRADE_MULTI_SHOT]
                ret

// upgrades_get_name - Get upgrade name string address
// Parameters: w0 = upgrade type
// Returns: x0 = string address
upgrades_get_name:
                cmp     w0, UPGRADE_FIRE_RATE
                b.eq    name_fire_rate
                cmp     w0, UPGRADE_DAMAGE
                b.eq    name_damage
                cmp     w0, UPGRADE_PROJ_SPEED
                b.eq    name_proj_speed
                cmp     w0, UPGRADE_MAX_HEALTH
                b.eq    name_max_health
                cmp     w0, UPGRADE_MULTI_SHOT
                b.eq    name_multi_shot
                // Default
                adrp    x0, upgrade_name_damage
                add     x0, x0, :lo12:upgrade_name_damage
                ret

name_fire_rate:
                adrp    x0, upgrade_name_fire_rate
                add     x0, x0, :lo12:upgrade_name_fire_rate
                ret
name_damage:
                adrp    x0, upgrade_name_damage
                add     x0, x0, :lo12:upgrade_name_damage
                ret
name_proj_speed:
                adrp    x0, upgrade_name_proj_speed
                add     x0, x0, :lo12:upgrade_name_proj_speed
                ret
name_max_health:
                adrp    x0, upgrade_name_max_health
                add     x0, x0, :lo12:upgrade_name_max_health
                ret
name_multi_shot:
                adrp    x0, upgrade_name_multi_shot
                add     x0, x0, :lo12:upgrade_name_multi_shot
                ret

// upgrades_get_level - Get current level of an upgrade
// Parameters: w0 = upgrade type
// Returns: w0 = level (0-5)
upgrades_get_level:
                adrp    x1, upgrade_levels
                add     x1, x1, :lo12:upgrade_levels
                ldrb    w0, [x1, w0, uxtw]
                ret

// upgrades_draw_menu - Draw the level-up selection UI
                .global upgrades_draw_menu
upgrades_draw_menu:
                stp     fp, lr, [sp, -48]!
                mov     fp, sp
                stp     x19, x20, [sp, 16]
                stp     x21, x22, [sp, 32]

                // A framed box in the middle of the field, so the choice is
                // never read against whatever the field is doing behind it
                mov     w0, LEVELUP_PANEL_X
                mov     w1, LEVELUP_PANEL_Y
                mov     w2, LEVELUP_PANEL_W
                mov     w3, LEVELUP_PANEL_H
                mov     w4, LABEL_COLOR
                bl      fb_panel

                mov     w0, 36                  // X position (centered)
                mov     w1, LEVELUP_PANEL_Y + 1
                bl      cursor_move

                mov     w0, COLOR_BRIGHT_YELLOW
                bl      set_color

                adrp    x0, msg_levelup_title
                add     x0, x0, :lo12:msg_levelup_title
                bl      write_str

                mov     w0, 27
                mov     w1, LEVELUP_PANEL_Y + 3
                bl      cursor_move

                mov     w0, CHROME_COLOR
                bl      set_color

                adrp    x0, msg_levelup_choose
                add     x0, x0, :lo12:msg_levelup_choose
                bl      write_str

                adrp    x19, offered_upgrades
                add     x19, x19, :lo12:offered_upgrades

                mov     w0, LEVELUP_PANEL_X + 4
                mov     w1, LEVELUP_PANEL_Y + 5
                bl      cursor_move

                mov     w0, COLOR_BRIGHT_RED
                bl      set_color

                adrp    x0, msg_choice_1
                add     x0, x0, :lo12:msg_choice_1
                bl      write_str

                ldr     w20, [x19, 0]           // Upgrade type 0
                mov     w0, VALUE_COLOR
                bl      set_color
                mov     w0, w20
                bl      upgrades_get_name
                bl      write_str

                mov     w0, w20
                bl      upgrades_draw_level_indicator

                ldr     w0, [x19, OFFERED_COUNT]
                cmp     w0, 2
                b.lt    draw_menu_done
                mov     w0, LEVELUP_PANEL_X + 4
                mov     w1, LEVELUP_PANEL_Y + 6
                bl      cursor_move

                mov     w0, COLOR_BRIGHT_RED
                bl      set_color

                adrp    x0, msg_choice_2
                add     x0, x0, :lo12:msg_choice_2
                bl      write_str

                ldr     w20, [x19, 4]           // Upgrade type 1
                mov     w0, VALUE_COLOR
                bl      set_color
                mov     w0, w20
                bl      upgrades_get_name
                bl      write_str

                mov     w0, w20
                bl      upgrades_draw_level_indicator

                ldr     w0, [x19, OFFERED_COUNT]
                cmp     w0, 3
                b.lt    draw_menu_done
                mov     w0, LEVELUP_PANEL_X + 4
                mov     w1, LEVELUP_PANEL_Y + 7
                bl      cursor_move

                mov     w0, COLOR_BRIGHT_RED
                bl      set_color

                adrp    x0, msg_choice_3
                add     x0, x0, :lo12:msg_choice_3
                bl      write_str

                ldr     w20, [x19, 8]           // Upgrade type 2
                mov     w0, VALUE_COLOR
                bl      set_color
                mov     w0, w20
                bl      upgrades_get_name
                bl      write_str

                mov     w0, w20
                bl      upgrades_draw_level_indicator

draw_menu_done:
                bl      reset_color

                ldp     x21, x22, [sp, 32]
                ldp     x19, x20, [sp, 16]
                ldp     fp, lr, [sp], 48
                ret

// upgrades_draw_level_indicator - Draw " (Lv X)" for upgrade
// Parameters: w0 = upgrade type
upgrades_draw_level_indicator:
                stp     fp, lr, [sp, -32]!
                mov     fp, sp
                str     x19, [sp, 16]

                mov     w19, w0                 // Save upgrade type

                mov     w0, CHROME_COLOR
                bl      set_color

                adrp    x0, msg_level_indicator
                add     x0, x0, :lo12:msg_level_indicator
                bl      write_str

                mov     w0, w19
                bl      upgrades_get_level
                add     w0, w0, 1               // The level this choice would reach
                bl      write_num

                adrp    x0, msg_close_paren
                add     x0, x0, :lo12:msg_close_paren
                bl      write_str

                ldr     x19, [sp, 16]
                ldp     fp, lr, [sp], 32
                ret

