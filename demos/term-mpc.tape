# term-mpc demo. Run it with `npm run demo`, never with vhs directly: the
# runner seeds /tmp/term-mpc-demo, and demos/bin/term-mpc refuses to start
# without it. What this tape plays is checked by demos/check.ts.

Output "/tmp/term-mpc-demo/video.mp4"
Output "/tmp/term-mpc-demo/screen.txt"

Set Shell bash
Set FontFamily "JetBrainsMono Nerd Font"
Set FontSize 16
Set Width 1300
Set Height 820
Set Padding 18
Set Framerate 25
Set TypingSpeed 70ms

Hide
Type@1ms `export PATH="$PWD/demos/bin:$PATH"; [ "$(command -v term-mpc)" = "$PWD/demos/bin/term-mpc" ] || exit 1`
Enter
Type@1ms `s() { clear; perl -MTime::HiRes=time -e 'printf qq(%.3f\n), time' > "/tmp/term-mpc-demo/$1.stamp"; }; PS1='\[\e[38;5;204m\]❯\[\e[0m\] '; clear`
Enter
Sleep 300ms
Type@1ms "s show"
Enter
Show

# Start the device.
Type "term-mpc"
Sleep 500ms
Enter
Wait+Screen@15s /SEQ 1  94\.0 BPM/
Sleep 1.2s

# A few pads: kick, hat, snare, hat, kick, clap.
Type "z"
Sleep 450ms
Type "c"
Sleep 450ms
Type "x"
Sleep 450ms
Type "c"
Sleep 450ms
Type "z"
Sleep 450ms
Type "v"
Sleep 900ms

# Sequence 2 of the Starter Beat.
Ctrl+W
Sleep 900ms
Type "x"
Wait+Screen /SEQ 2/
Sleep 600ms
Space
Wait+Screen /▶ \d/
Sleep 4.5s

# KNOB FX: load the LP filter onto every pad, then sweep it shut and open.
Tab
Ctrl+K
Wait+Screen /FX SELECT/
Sleep 700ms
Type@110ms "========="
Wait+Screen /▸.{0,2} LP Filter/
Sleep 300ms
Enter
Sleep 300ms
Type "8"
Wait+Screen /128 of 128/
Sleep 400ms
Ctrl+K
Wait+Screen /LP FILTER\s+ON/
Sleep 500ms
Type@30ms "uuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuuu"
Type@50ms "hhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhhh"
Sleep 1.8s
Type@45ms "yyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyyy"
Sleep 1s
Ctrl+K
Wait+Screen /KNOB FX off/
Sleep 600ms

# PAD FX: latch Beat Repeat for a bar, then let it go.
Ctrl+P
Sleep 700ms
Type "7"
Wait+Screen /LATCH ON/
Sleep 300ms
Type "1"
Wait+Screen /L Beat Repeat/
Sleep 2.6s
Type "1"
Wait+Screen /Beat Repeat released/
Sleep 500ms

# SEQ RECORD: four pitched claps, quantized, punched in while playing.
Ctrl+W
Sleep 900ms
Type "9"
Wait+Screen /rec quantize on/
Sleep 400ms
Ctrl+R
Wait+Screen /● REC/
Sleep 300ms
Type "3"
Sleep 640ms
Type "3"
Sleep 1280ms
Type "3"
Sleep 640ms
Type "3"
Sleep 700ms
Ctrl+R
Wait+Screen /record off/
Sleep 300ms

# The next loop plays the claps back, over SAMPLE and then CHOP, which cuts
# the clap into eight regions.
Ctrl+A
Wait+Screen /Trim +Tune +Filter/
Sleep 1.8s
Type "5"
Wait+Screen /Chop Type/
Sleep 800ms
Type@300ms "ii"
Wait+Screen /REGIONS 8/
Sleep 2.5s

# Stop, one last hit, quit.
Type "."
Wait+Screen /■ /
Sleep 300ms
Escape
Sleep 300ms
Escape
Sleep 900ms
Type "z"
Sleep 1.2s
Ctrl+Q
Wait+Screen /❯\s*$/
Sleep 1.2s

Hide
Type@1ms "s hide"
Enter
Sleep 300ms
