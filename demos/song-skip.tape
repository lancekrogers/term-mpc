# The first-song tape with step 4 (a second sequence) skipped: SONG chains
# SEQ 1 twice instead. It still exports and saves, so the checks run to the
# end, and they must FAIL: npm run demo:song -- --tape demos/song-skip.tape
# exits 1. After the skip it waits on the status line, not on guide steps.

Output "/tmp/term-mpc-demo-song/song.mp4"
Output "/tmp/term-mpc-demo-song/song.txt"

Set Shell bash
Set FontFamily "JetBrainsMono Nerd Font"
Set FontSize 16
Set Width 1300
Set Height 820
Set Padding 18
Set Framerate 25
Set TypingSpeed 70ms

Hide
Type@1ms `export PATH="$PWD/demos/bin:$PATH"; [ "$(command -v term-mpc-song)" = "$PWD/demos/bin/term-mpc-song" ] || exit 1`
Enter
Type@1ms `PS1='\[\e[38;5;204m\]❯\[\e[0m\] '; clear`
Enter
Sleep 300ms
Show

# An empty project: the intro, and the guide already open beside the pads.
Type "term-mpc-song"
Sleep 400ms
Enter
Wait+Screen@20s /GETTING STARTED/
Sleep 2.5s
Escape
Wait+Screen /FIRST SONG 1\/7 · SAMPLE/
Sleep 1.5s

# 1. Sounds on the pads: $ PROJECT, ⏎ Load Project, → Kits ⏎, 9 LOAD KIT.
Wait+Screen /▸ Sounds on the pads/
Wait+Screen /\$ PROJECT \(⇧PAD 16\)/
Type "$"
Wait+Screen /PROJECT: turn the encoder/
Sleep 700ms
Enter
Wait+Screen /LOAD PROJECT/
Sleep 500ms
Right
Sleep 400ms
Enter
Wait+Screen /Kits: push loads/
Sleep 700ms
Type "9"
Wait+Screen /✓ Sounds on the pads/
Sleep 800ms
Type@300ms "zxcv"
Sleep 800ms

# 2. A beat in SEQ 1: ^W SEQ, ^R arms, space plays and records, pads, . stops.
Wait+Screen /▸ A beat in SEQ 1/
Wait+Screen /\^W SEQ, \^R arms REC/
Ctrl+W
Wait+Screen /pads pick a sequence/
Sleep 900ms
Ctrl+R
Wait+Screen /armed — space starts recording/
Sleep 500ms
Space
Wait+Screen /▶ 1\.1/
Type@250ms "zcxczcxczcxczcxc"
Sleep 200ms
Type "."
Wait+Screen /notes recorded into SEQ 1/
Wait+Screen /✓ A beat in SEQ 1/
Sleep 1.5s

# 3. Record a sample: the guide names SAMPLE REC for a microphone, and
# Resample without one. No input device may open here, so: E, then pad 16.
Wait+Screen /▸ Record a sample/
Wait+Screen /no mic\? E then 4:/
Type "E"
Wait+Screen /RESAMPLE: tap a pad/
Sleep 700ms
Type "4"
Wait+Screen@15s /RESAMPLE: SEQ 1 → pad A16/
Wait+Screen /✓ Record a sample/
Sleep 1.5s

# 5. Chain them in SONG: R SONG, z then 9, x then 9, p plays the song.
Type "R"
Wait+Screen /pads pick a sequence · B3 inserts it/
Sleep 600ms
Type "z"
Wait+Screen /SEQ 1 picked/
Sleep 400ms
Type "9"
Wait+Screen /song: 1 part, 2 bars/
Sleep 400ms
Type "z"
Wait+Screen /SEQ 1 picked/
Sleep 400ms
Type "9"
Wait+Screen /song: 2 parts, 4 bars/
Sleep 500ms
Type "p"
Wait+Screen /▶ song/
Sleep 8.3s
Type "."
Wait+Screen /■ stop/
Sleep 800ms

# 6. Export a mixdown: 7 EXPORT, 8 AUDIO, a name, ⏎.
Type "7"
Wait+Screen /export the song: B2 audio mixdown/
Sleep 600ms
Type "8"
Wait+Screen /EXPORT SONG: type a name/
Sleep 300ms
Type "first-song"
Sleep 400ms
Enter
Wait+Screen@30s /song exported to/
Wait+Screen /✓ Export a mixdown/
Sleep 1.5s

# 7. Save the project: $ PROJECT, → Save Project ⏎, a name, ⏎.
Type "$"
Wait+Screen /PROJECT: turn the encoder/
Sleep 500ms
Right
Sleep 400ms
Enter
Wait+Screen /SAVE PROJECT: type a name/
Sleep 300ms
Type "First Song"
Sleep 400ms
Enter
Wait+Screen /saved project First Song/
Sleep 3s

# Quit, and the project comes back on the next launch.
Ctrl+Q
Wait+Screen@10s /❯\s*$/
Sleep 600ms
Type "term-mpc-song"
Sleep 300ms
Enter
Wait+Screen@20s /loaded First Song/
Sleep 1s
Ctrl+W
Wait+Screen /Sequence 01/
Sleep 2s
Ctrl+Q
Wait+Screen@10s /❯\s*$/
Sleep 500ms
