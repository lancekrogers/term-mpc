# Keys

Every key, by control. These tables come from the binding table in
`src/ui/bindings.ts`, and a test (`src/ui/bindings.test.ts`) fails if they drift apart.

In the app, `?` lists the same keys page by page, and the bottom line shows
what is live on the current screen.

## Panel controls

| Control | Key | SHIFT | SHIFT key |
| --- | --- | --- | --- |
| SAMPLE | `f1` `ctrl+a` | INPUT CONFIG | `shift+f1` |
| SEQ | `f2` `ctrl+w` | STEP EDIT | `shift+f2` |
| PAD FX | `f3` `ctrl+p` | FLEX BEAT | `shift+f3` |
| KNOB FX | `f4` `ctrl+k` | FX SELECT | `shift+f4` |
| CHOP | `5` `f5` | NOTE ON | `%` `shift+f5` |
| LOOP | `g` `f6` | REVERSE | `G` `shift+f6` |
| MUTE | `m` `f7` | UNMUTE ALL | `M` `shift+f7` |
| 16 LEVELS | `6` `f8` | TYPE | `^` `shift+f8` |
| SAMPLE REC | `f9` `ctrl+e` | RECALL | `shift+f9` |
| SEQ REC | `f10` `ctrl+r` | RECALL | `shift+f10` |
| PLAY | `p` | CONTINUE | `P` |
| STOP (twice quickly: all audio off) | `.` | | |
| PLAY/STOP | `space` | CONTINUE | `shift+space` |
| ERASE | `backspace` | COPY | `shift+backspace` |
| NOTE REPEAT | `n` | TRIPLET | `N` |
| PAD BANK | `b` | PREV BANK | `B` |
| SAMPLE SEL | `;` | SAVE SAMPLE | `:` |
| TAP TEMPO | `t` | METRO | `T` |
| SHIFT (sticky: tap, then the control) | `tab` `shift+tab` | | |
| − | `-` | UNDO | `_` `ctrl+z` |
| + | `=` | REDO | `+` `ctrl+y` |
| B1 · B2 · B3 | `7` · `8` · `9` | | `&` · `*` · `(` |
| K1 (turn up / down) | `y` / `h` | | `Y` / `H` |
| K2 (turn up / down) | `u` / `j` | | `U` / `J` |
| K3 (turn up / down) | `i` / `k` | | `I` / `K` |
| FADER (up / down) | `o` / `l` | | |
| ENCODER (turn / push) | `→` / `←` · `enter` | | `shift+→` / `shift+←` · `shift+enter` |
| MAIN VOLUME (up / down) | `]` / `[` | | |

The `ctrl` keys beside `f1`-`f4` are for keyboards whose function keys are
media keys.

## Pads

Numbered as on the hardware (pad 1 bottom-left), with the SHIFT function
printed under each:

| Pad | Key | SHIFT | SHIFT key |
| --- | --- | --- | --- |
| 13 14 15 16 | `1` `2` `3` `4` | TRIM SAMPLE · TIME CORRECT · WARP · PROJECT | `!` `@` `#` `$` |
| 9 10 11 12 | `q` `w` `e` `r` | FADER · REC QUANTIZE · RESAMPLE · SONG | `Q` `W` `E` `R` |
| 5 6 7 8 | `a` `s` `d` `f` | COMPRESSOR · HALF SPEED · DOUBLE SPEED · MIDI CONFIG | `A` `S` `D` `F` |
| 1 2 3 4 | `z` `x` `c` `v` | FULL LEVEL · HALF SEQ · DOUBLE SEQ · COUNT-IN | `Z` `X` `C` `V` |

## The app's own keys

| Control | Key | Does |
| --- | --- | --- |
| HELP | `?` | every key, page by page |
| EXPLAIN | `\` `ctrl+/` | explain mode: the next control says what it does on this screen instead of doing it; `\` again or `esc` leaves |
| ↑/↓ | `↑` `↓` | up and down a list or menu (the highlight moves the way the arrow points); on a value, raise or lower it like + and − |
| GUIDE | `ctrl+g` | the lessons: pick one, skip or go back a step |
| BACK | `esc` | close / disarm / back to SAMPLE |
| SAVE | `ctrl+s` | save the project now (it also auto-saves) |
| RELOAD | `ctrl+o` | reload the project from disk |
| INPUT TEST | `ctrl+t` | play a sound and check the input hears it |
| INPUT | `ctrl+d` | choose the input device |
| QUIT | `ctrl+c` `ctrl+q` | quit (saves) |

Inside a lesson, `ctrl+n` skips a step and `ctrl+b` goes back one.

## Holding, mouse and takeover

**SHIFT**: tap `tab`, then a control, for its red function. A shifted key
(`Z`, `!` and so on) does both at once.

**Held buttons** (SHIFT, ERASE, MUTE, NOTE REPEAT, PAD BANK, TAP TEMPO,
SAMPLE, SEQ):
- They act while held where the terminal reports key release (kitty keyboard
  protocol).
- Everywhere they also work as one-shot toggles: press ERASE, then a pad.
- A key with no release report counts as held for about half a second.
- Holding one with the mouse always works.

**Mouse:**
- Every control is clickable.
- Click a pad higher for a harder hit; drag on it for pressure (Pad FX amount).
- Drag a knob (sideways) or the fader.
- The wheel turns whatever is under the pointer.

**Takeover.** Dragged knobs and the fader follow the takeover mode set in
MIDI CONFIG (Pickup, Scaled or Instant). An arrow beside the control points
toward the parameter's value until the control catches it. Keys always change
the value directly.

**Arrows.** `↑`/`↓` move through any list or menu (the sample browser, the
Project menu, FX SELECT, the Song list, the Fader menu, Input Config and MIDI
Config). The encoder (`←`/`→`) turns as the hardware's does: right is the
next item, further down a list. The wheel over the display scrolls a list the
same way.
