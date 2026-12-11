#!/usr/bin/env python3
"""Real-device sampling check: the real app in a PTY records from BlackHole 16ch.

Known signals are played into the loopback with ffmpeg's audiotoolbox output
(by that device's index, looked up again before every tone, never the default
output) while the app runs on a file sink, so nothing is audible and no
microphone is opened. Opt-in: runs only with TERM_MPC_LOOPBACK=1 and skips
when not on macOS or when the loopback device is missing. Refuses to run
unless every TERM_MPC_* path sits inside TERM_MPC_TEST_SCRATCH (see
pty_support.scratch_root); `just test input` sets them.

  takes    - the input picked in the ctrl+d picker; Sample Record level on
             screen, a pad-tapped take (24-bit, length, pitch, no lost blocks,
             alignment), the take played back from its pad through the file
             sink, threshold start, chops while recording, Rec Length SEQ,
             Recall, Monitor, Input Config, ctrl+t, quit.
  failures - TERM_MPC_INPUT naming a missing device, a capture helper that
             fails to start, a capture that ends before any audio, a helper
             that never sends audio (ctrl+t and a take).
  endings  - SIGTERM, SIGHUP, the terminal closing, SIGKILL during a take:
             every process the app started is gone after.

Usage: just test input
"""
import fcntl
import glob
import json
import os
import pty
import re
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time

sys.dont_write_bytecode = True
from pty_support import (  # noqa: E402
    DEVICE,
    FFMPEG,
    PROCS,
    Reader,
    alive,
    breaks,
    descendants,
    extent,
    frequency,
    input_index,
    kill,
    kill_all,
    output_index,
    peak,
    play,
    read_s16_stereo,
    read_wav,
    scratch_root,
)

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROWS, COLS = 40, 110
DEADLINE_SEC = 540
results = []
IN = None
BASE = None


def report(check, value, ok):
    results.append((check, value, ok))
    print(f"{'PASS' if ok else 'FAIL'}  {check}: {value}", flush=True)


def write_exec(path, body):
    with open(path, "w") as f:
        f.write(body)
    os.chmod(path, 0o755)


class Reference(threading.Thread):
    """The capture helper read directly, capped at `seconds`: when each frame arrived, on this script's clock."""

    def __init__(self, seconds=10):
        super().__init__(daemon=True)
        cache = os.environ["TERM_MPC_CACHE_DIR"]
        helper = sorted(glob.glob(os.path.join(cache, "capture-*")), key=os.path.getmtime)[-1]
        self.proc = subprocess.Popen([helper, DEVICE, str(seconds)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        PROCS.append(self.proc)
        self.limit = seconds * 48000
        self.left = []
        self.reads = []

    def run(self):
        while len(self.left) < self.limit:
            data = self.proc.stdout.read1(65536)
            if not data:
                return
            now = time.monotonic()
            n = len(data) // 8
            self.left.extend(struct.unpack(f"<{2 * n}f", data[: n * 8])[0::2])
            self.reads.append((now, len(self.left)))

    def arrival(self, after, level=0.01):
        """Clock time at which the first frame above `level` arriving after `after` was captured."""
        start = next((end for t, end in self.reads if t >= after), None)
        if start is None:
            return None
        on = next((i for i in range(start, len(self.left)) if abs(self.left[i]) > level), None)
        if on is None:
            return None
        t, end = next((t, end) for t, end in self.reads if end > on)
        return t - (end - on) / 48000

    def stop(self):
        self.proc.kill()
        self.proc.wait()


class App:
    def __init__(self, name, ctty=False, env=None, state=None):
        self.dir = os.path.join(BASE, name)
        os.makedirs(self.dir, exist_ok=True)
        self.rec = os.path.join(self.dir, "rec")
        self.out = os.path.join(self.dir, "out.s16")
        state_path = os.path.join(self.dir, "state.json")
        with open(state_path, "w") as f:
            json.dump(state or {"version": 2, "bpm": 120, "introSeen": True, "kit": {"pads": [0] * 16}, "library": ["samples/kick.wav"]}, f)
        full = dict(
            os.environ,
            TERM="xterm-256color",
            TERM_MPC_STATE=state_path,
            TERM_MPC_RECORD_DIR=self.rec,
            TERM_MPC_PROJECTS_DIR=os.path.join(self.dir, "projects"),
            TERM_MPC_SAMPLES_DIR=os.path.join(self.dir, "samples"),
            TERM_MPC_SINK=f"file:{self.out}",
            TERM_MPC_SINK_FILE_MAX_SEC="600",
            TERM_MPC_CAPTURE_MAX_SEC="120",
            TERM_MPC_AFPLAY="/usr/bin/true",
        )
        for var in ("TERM_MPC_SMOKE", "TERM_MPC_INPUT", "TERM_MPC_CAPTURE", "TERM_MPC_CAPTURE_BIN"):
            full.pop(var, None)
        full.update(env or {})
        self.seen = {}
        self.master, slave = pty.openpty()
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))

        def child_setup():
            os.setsid()
            if ctty:
                # The PTY becomes the controlling terminal, so closing it hangs the app up.
                fcntl.ioctl(0, termios.TIOCSCTTY, 0)

        self.proc = subprocess.Popen(
            [os.environ.get("NODE", "node"), "--experimental-strip-types", "src/app.ts"],
            stdin=slave,
            stdout=slave,
            stderr=slave,
            env=full,
            cwd=ROOT,
            preexec_fn=child_setup,
        )
        PROCS.append(self.proc)
        os.close(slave)
        self.reader = Reader(self.master, ROWS, COLS)
        self.reader.start()

    def up(self):
        wait_for(lambda: "SAMPLE REC" in self.text() or "MPC" in self.text(), 20, "UI up")
        return self

    def text(self):
        return self.reader.text()

    def key(self, data, pause=0.15):
        os.write(self.master, data)
        time.sleep(pause)

    def track(self):
        for pid, cmd in descendants(self.proc.pid):
            self.seen[pid] = cmd

    def capture_pids(self):
        self.track()
        return [p for p, c in self.seen.items() if os.path.basename(c.split()[0]).startswith(("capture", "ffmpeg"))]

    def live_captures(self):
        return [p for p in self.capture_pids() if alive(p)]

    def wait_text(self, pattern, seconds=6):
        rx = re.compile(pattern)
        wait_for(lambda: rx.search(self.text()) is not None, seconds, f"screen shows /{pattern}/")
        return rx.search(self.text())

    def takes(self):
        return sorted(glob.glob(os.path.join(self.rec, "*.wav")), key=os.path.getmtime)

    def out_size(self):
        try:
            return os.path.getsize(self.out)
        except OSError:
            return 0

    def close(self):
        self.track()
        if self.proc.poll() is None:
            self.proc.kill()
            self.proc.wait(timeout=10)
        for pid in self.seen:
            if alive(pid):
                kill(pid)
        try:
            os.close(self.master)
        except OSError:
            pass


def wait_for(check, seconds, label):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if check():
            return
        time.sleep(0.05)
    raise AssertionError(f"timed out: {label}")


def wait_quiet(app, seconds=3):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        live = app.live_captures()
        if not live:
            return []
        time.sleep(0.1)
    return live


def new_take(app, before):
    wait_for(lambda: len(app.takes()) > len(before), 6, "take written")
    return [t for t in app.takes() if t not in before][-1]


def pick_input(app):
    """ctrl+d, arrow down to the loopback, enter: the way a user chooses an input."""
    app.key(b"\x04", 0.3)
    wait_for(lambda: f"] {DEVICE}" in app.text(), 10, "picker lists the loopback")
    for _ in range(64):
        line = next((l for l in app.text().split("\n") if "▸" in l), "")
        if f"[{IN}] {DEVICE}" in line:
            break
        app.key(b"\x1b[B", 0.08)
    else:
        raise AssertionError("loopback never selected in the picker")
    app.key(b"\r", 0.3)
    return app.wait_text(rf"input: \[{IN}\] {re.escape(DEVICE)}")


def case_takes():
    app = None
    try:
        app = App("takes").up()
        status = pick_input(app)
        report("input picked in the ctrl+d picker", status.group(0), not app.live_captures())
        app.key(b"\x05", 0.3)  # SAMPLE RECORD
        app.wait_text(r"SAMPLE RECORD")
        app.wait_text(DEVICE.upper())
        wait_for(lambda: app.capture_pids(), 8, "input stream started")
        caps = [c for p, c in app.seen.items() if p in app.capture_pids()]
        report("stream process", caps[0][:120], all("capture-" in c and DEVICE in c for c in caps))
        time.sleep(1.0)

        def levels(seconds):
            seen = set()
            until = time.monotonic() + seconds
            while time.monotonic() < until:
                row = next((l for l in app.text().split("\n") if "INPUT" in l and "dB" in l or "-inf" in l), "")
                seen.update(re.findall(r"(-?\d+dB|-inf)", row))
                time.sleep(0.05)
            return seen

        quiet = levels(0.6)
        player = play(1.5, wait=False)
        loud = levels(1.4)
        player.wait()
        report("Sample Record input level", f"silent shows {sorted(quiet)}; a -6 dBFS tone shows {sorted(loud)}", quiet == {"-inf"} and "-6dB" in loud)
        time.sleep(1.0)

        # A pad-tapped take: the tone starts 0.3 s after the tap, the second tap is at 2.0 s.
        ref = Reference(10)
        try:
            ref.start()
            time.sleep(0.5)
            before = app.takes()
            t0 = time.monotonic()
            app.key(b"z", 0)
            time.sleep(0.3)
            player = play(1.0, wait=False)
            while time.monotonic() < t0 + 2.0:
                time.sleep(0.005)
            app.key(b"z", 0)
            t1 = time.monotonic()
            player.wait()
            arrived = ref.arrival(t0)
        finally:
            ref.stop()
        path = new_take(app, before)
        w = read_wav(path)
        x = w["left"]
        on, off = extent(x)
        dur = len(x) / w["rate"]
        report("take file", f"{os.path.basename(path)} {w['bits']}-bit {w['channels']}ch {w['rate']} Hz", w["bits"] == 24 and w["rate"] == 44100)
        report("take length", f"{dur:.3f} s for taps {t1 - t0:.3f} s apart", abs(dur - (t1 - t0)) < 0.1)
        hz = frequency(x, w["rate"], on + 2205, off - 2205)
        lost = breaks(x, 1000, w["rate"], on + 2205, off - 2205)
        tone_sec = (off - on) / w["rate"]
        report("take tone", f"{hz:.2f} Hz, peak {peak(x, on, off):.3f}, {lost} breaks, tone {tone_sec:.3f} s of 1.000", abs(hz - 1000) < 1 and lost == 0 and abs(peak(x, on, off) - 0.5) < 0.02)
        in_take = on / w["rate"] * 1000
        heard = (arrived - t0) * 1000 if arrived else float("nan")
        report("tap alignment", f"tone {in_take:.0f} ms into the take; a direct reader got it {heard:.0f} ms after the tap: {in_take - heard:+.0f} ms", arrived is not None and -30 < in_take - heard < 80)
        app.take_tone = (tone_sec, peak(x, on, off))
        time.sleep(0.5)

        # Threshold start: K3 to -40 dB, arm, 0.8 s of silence, then the burst.
        for _ in range(56):
            app.key(b"i", 0.01)
        app.wait_text(r"-40dB")
        before = app.takes()
        app.key(b"x", 0.2)
        app.wait_text(r"ARMED")
        time.sleep(0.8)
        play(1.0)
        time.sleep(0.3)
        app.key(b"x", 0)
        path = new_take(app, before)
        w = read_wav(path)
        on, off = extent(w["left"], 0.01)
        report("threshold start", f"first sample above -40 dB at {on / w['rate'] * 1000:.1f} ms of a {len(w['left']) / w['rate']:.2f} s take", 0 <= on < w["rate"] * 0.005)
        for _ in range(56):
            app.key(b"k", 0.01)
        app.wait_text(r"-96dB")

        # Chops: start on A3, chop at 0.8 s and 1.6 s, stop at 2.4 s.
        before = app.takes()
        player = play(2.6, wait=False)
        t0 = time.monotonic()
        app.key(b"c", 0)
        stamps = []
        for at, k in ((0.8, b"v"), (1.6, b"a"), (2.4, b"c")):
            while time.monotonic() < t0 + at:
                time.sleep(0.002)
            app.key(k, 0)
            stamps.append(time.monotonic() - t0)
        player.wait()
        new_take(app, before)
        slices = app.wait_text(r"(\d+) slices")
        want = [round(s / stamps[-1], 3) for s in stamps[:2]]
        report("chops while recording", f"status shows {slices.group(1)} slices; taps at {[round(s, 3) for s in stamps]} s, so points near {want}", slices.group(1) == "3")

        # Rec Length SEQ: one pass of the sequence, then FREE again.
        app.key(b"u", 0.3)
        seq = app.wait_text(r"SEQ \((\d+\.\d)s\)")
        before = app.takes()
        player = play(float(seq.group(1)) + 1.5, wait=False)
        app.key(b"s", 0)
        path = new_take(app, before)
        player.wait()
        w = read_wav(path)
        dur = len(w["left"]) / w["rate"]
        report("Rec Length SEQ", f"{dur:.3f} s take for SEQ ({seq.group(1)}s)", abs(dur - float(seq.group(1))) < 0.06)
        app.key(b"j", 0.3)

        # Recall: the source's last 25 s onto the next free pad.
        before = app.takes()
        app.key(b"\t", 0.1)
        app.key(b"\x05", 0)
        path = new_take(app, before)
        w = read_wav(path)
        dur = len(w["left"]) / w["rate"]
        report("Recall", f"{os.path.basename(path)}: {dur:.2f} s, peak {peak(w['left']):.3f}", 5 < dur <= 25.01 and abs(peak(w["left"]) - 0.5) < 0.02)

        def monitor(want):
            for _ in range(3):
                app.key(b"7", 0.3)
                if f"monitor {want}" in app.text():
                    return
            raise AssertionError(f"monitor {want} not reached")

        monitor("ON")
        app.key(b"\x01", 0.5)  # Sample Mode
        play(0.5)
        running = app.live_captures()
        report("Monitor On", f"app alive={app.proc.poll() is None}, input stream alive outside Sample Record={bool(running)}", app.proc.poll() is None and bool(running))
        app.key(b"\x05", 0.4)
        monitor("AUTO")
        app.key(b"\x01", 0.5)
        live = wait_quiet(app)
        report("Monitor Auto outside Sample Record", f"capture processes alive after leaving: {live}", not live)

        # The first take, played from its pad through the file sink.
        time.sleep(0.5)
        mark = app.out_size()
        app.key(b"z", 0)
        time.sleep(3.0)
        left, right = read_s16_stereo(app.out, mark)
        on, off = extent(left)
        played = (off - on) / 44100 if on >= 0 else 0
        hz = frequency(left, 44100, on + 2205, off - 2205) if on >= 0 else 0
        lost = breaks(left, 1000, 44100, on + 2205, off - 2205) if on >= 0 else -1
        want_sec, want_peak = app.take_tone
        # A key hit is velocity 100; at full velocity sensitivity that is (100/127)^2 of the take.
        want_out = want_peak * (100 / 127) ** 2
        report(
            "take played back from its pad (file sink)",
            f"tone {played:.3f} s (take has {want_sec:.3f}), {hz:.2f} Hz, {lost} breaks, peak L {peak(left, on, off):.3f} R {peak(right, on, off):.3f} (take {want_peak:.3f} x velocity 100 = {want_out:.3f})",
            on >= 0 and abs(played - want_sec) < 0.02 and abs(hz - 1000) < 1 and lost == 0 and abs(peak(left, on, off) - want_out) < 0.01 and abs(peak(left, on, off) - peak(right, on, off)) < 0.01,
        )

        # Input Config: the stream runs while it is open and the level is drawn.
        app.key(b"\t", 0.1)
        app.key(b"\x01", 0.4)
        app.wait_text(r"INPUT CONFIG")
        wait_for(lambda: app.live_captures(), 5, "stream in Input Config")
        silent = [app.text()]
        time.sleep(0.5)
        silent.append(app.text())
        player = play(1.0, wait=False)
        time.sleep(0.6)
        loud = app.text()
        player.wait()
        diff = lambda a, b: sum(1 for p, q in zip(a, b) if p != q)
        report("Input Config level", f"{diff(*silent)} cells change while silent, {diff(silent[1], loud)} once a tone plays", diff(*silent) == 0 and diff(silent[1], loud) > 3)
        app.key(b"\x1b", 0.3)

        # ctrl+t: the app's test sound goes to the file sink; the loopback carries our own tone.
        app.key(b"\x14", 0.2)
        app.wait_text(r"testing")
        play(1.2)
        ok = app.wait_text(r"input test (OK|: )[^\n]*", 8)
        report("ctrl+t input test, our tone playing", ok.group(0)[:90], ok.group(1) == "OK")
        time.sleep(0.5)
        app.key(b"\x14", 0.2)
        app.wait_text(r"testing")
        heard = app.wait_text(r"input test[^\n]*", 8)
        report("ctrl+t input test, nothing playing", heard.group(0)[:90], "SILENT" in heard.group(0))

        app.track()
        app.key(b"\x03", 0)
        code = app.proc.wait(timeout=10)
        time.sleep(0.5)
        left = [p for p in app.seen if alive(p)]
        report("quit (ctrl+c)", f"exit {code}; started {len(app.seen)} processes, {len(left)} left", code == 0 and not left)

        saved = json.load(open(os.path.join(app.dir, "state.json")))
        points = saved["pads"][2].get("chop", {}).get("points")
        err = max(abs(a - b) for a, b in zip(points[1:], want)) * stamps[-1] * 1000 if points and len(points) == 3 else -1
        report("chop points saved", f"{[round(v, 3) for v in points] if points else None}; worst {err:.0f} ms from the tap times", points is not None and len(points) == 3 and err < 60)
    except AssertionError as e:
        report("takes", f"{e}\n{app.text() if app else ''}", False)
    finally:
        if app:
            app.close()


FFMPEG_STUB = """#!/bin/sh
# Lists devices with the real ffmpeg; logs and refuses everything else.
case "$*" in
  *list_devices*) exec "{ffmpeg}" "$@" ;;
esac
echo "$*" >> "{log}"
echo "stub ffmpeg: refused" >&2
exit 1
"""

HELPERS = {
    "fails": 'echo "capture: start (-10851)" >&2\nexit 1\n',
    "ends": 'echo "ready 48000 2" >&2\nexit 0\n',
    "mute": 'echo "ready 48000 2" >&2\nexec sleep 20\n',
}


def case_failures():
    stub_dir = os.path.join(BASE, "stubs")
    os.makedirs(stub_dir, exist_ok=True)
    log = os.path.join(stub_dir, "ffmpeg.log")
    real = subprocess.run(["/bin/sh", "-c", f"command -v {FFMPEG}"], capture_output=True, text=True).stdout.strip()
    stub = os.path.join(stub_dir, "ffmpeg")
    write_exec(stub, FFMPEG_STUB.format(ffmpeg=real, log=log))
    for name, body in HELPERS.items():
        write_exec(os.path.join(stub_dir, f"capture-{name}"), f'#!/bin/sh\necho "$$ $*" >> "{stub_dir}/helpers.log"\n{body}')
    by_name = {"TERM_MPC_INPUT": DEVICE, "TERM_MPC_FFMPEG": stub}

    def run(name, env, act, state=None):
        app = None
        try:
            app = App(name, env=env, state=state).up()
            act(app)
        except AssertionError as e:
            logs = {f: open(os.path.join(stub_dir, f)).read().strip() for f in ("helpers.log", "ffmpeg.log") if os.path.exists(os.path.join(stub_dir, f))}
            report(name, f"{e}; logs {logs}; processes {app.seen if app else {}}\n{app.text() if app else ''}", False)
        finally:
            if app:
                app.close()

    def missing(app):
        status = app.wait_text(r'TERM_MPC_INPUT: no input named "[^"]+"', 10)
        app.key(b"\x05", 1.5)
        report("named device missing", f"{status.group(0)}; capture processes in Sample Record: {app.capture_pids()}", not app.capture_pids())

    run("missing", {"TERM_MPC_INPUT": "No Such Input 99", "TERM_MPC_FFMPEG": stub}, missing)

    def gone(app):
        before = open(log).read() if os.path.exists(log) else ""
        app.key(b"\x05", 0.3)
        status = app.wait_text(r"input Gone Device 7 is not connected[^\n]*", 10)
        time.sleep(1.0)
        streams = app.capture_pids()
        app.key(b"\x01", 0.3)
        app.key(b"\x14", 0.2)
        test = app.wait_text(r"input test[^\n]*", 10)
        after = open(log).read() if os.path.exists(log) else ""
        opened = [l for l in after[len(before):].split("\n") if "avfoundation" in l]
        report(
            "saved device gone",
            f"Sample Record: {status.group(0).strip()[:70]}, streams {streams}; ctrl+t: {test.group(0).strip()[:100]}; ffmpeg captures tried: {len(opened)}",
            not streams and "no input device named" in test.group(0) and not opened,
        )

    gone_state = {"version": 2, "bpm": 120, "introSeen": True, "inputIndex": IN, "inputName": "Gone Device 7", "kit": {"pads": [0] * 16}, "library": ["samples/kick.wav"]}
    run("gone", {"TERM_MPC_FFMPEG": stub}, gone, gone_state)

    def helper_fails(app):
        app.key(b"\x05", 0.3)
        status = app.wait_text(rf"input {re.escape(DEVICE)}: [^\n]*", 20)
        time.sleep(0.5)
        logged = open(log).read().strip().split("\n") if os.path.exists(log) else []
        refused = [line for line in logged if "avfoundation" in line]
        only = all(f"-i :{IN} " in line for line in refused)
        report("capture helper fails to start", f"{status.group(0).strip()}; ffmpeg fallback tried {len(refused)}x, only on [{IN}] {DEVICE}: {only}", bool(refused) and only and app.proc.poll() is None)

    run("helper-fails", {**by_name, "TERM_MPC_CAPTURE_BIN": os.path.join(stub_dir, "capture-fails")}, helper_fails)

    def ends(app):
        app.key(b"\x05", 0.3)
        status = app.wait_text(rf"input {re.escape(DEVICE)}: [^\n]*", 10)
        report("capture ends before any audio", f"{status.group(0).strip()}; app alive={app.proc.poll() is None}", "capture exit 0" in status.group(0) and app.proc.poll() is None)

    run("helper-ends", {**by_name, "TERM_MPC_CAPTURE_BIN": os.path.join(stub_dir, "capture-ends")}, ends)

    def mute(app):
        time.sleep(1.5)
        app.key(b"\x14", 0.2)
        heard = app.wait_text(r"input test[^\n]*", 10)
        report("ctrl+t, helper sends no audio", heard.group(0)[:100], "SILENT" in heard.group(0))
        app.key(b"\x05", 0.5)
        before = app.takes()
        app.key(b"z", 0.1)
        app.key(b"z", 1.5)
        after = [t for t in app.takes() if t not in before]
        lens = [round(len(read_wav(t)["left"]) / 44100, 3) for t in after]
        report("take stopped before any audio arrived", f"new takes {lens}; status: {app.text().strip().split(chr(10))[-1][:90]}; app alive={app.proc.poll() is None}", app.proc.poll() is None and not after)

    run("helper-mute", {**by_name, "TERM_MPC_CAPTURE_BIN": os.path.join(stub_dir, "capture-mute")}, mute)


def case_ending(name, end, want):
    app = None
    try:
        app = App(name, ctty=(name == "closed"), env={"TERM_MPC_INPUT": DEVICE}).up()
        app.key(b"\x05", 0.3)
        wait_for(lambda: app.capture_pids(), 8, f"{name}: stream started")
        app.key(b"z", 0.5)  # a take running
        app.track()
        end(app)
        try:
            code = app.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            code = "still running"
        gone_at = None
        t0 = time.monotonic()
        while time.monotonic() - t0 < 3:
            if not [p for p in app.seen if alive(p)]:
                gone_at = time.monotonic() - t0
                break
            time.sleep(0.05)
        left = [(p, c[:60]) for p, c in app.seen.items() if alive(p)]
        kinds = ", ".join(sorted({os.path.basename(c.split()[0]) for c in app.seen.values()}))
        when = f"all gone {gone_at:.2f} s after exit" if gone_at is not None else f"left {left}"
        report(name, f"exit {code}; started {len(app.seen)} ({kinds}); {when}", code in want and not left)
    except AssertionError as e:
        report(name, str(e), False)
    finally:
        if app:
            app.close()


class Deadline(Exception):
    pass


def on_deadline(signum, frame):
    raise Deadline(f"the whole check passed its {DEADLINE_SEC} s deadline")


def main():
    global IN, BASE
    if os.environ.get("TERM_MPC_LOOPBACK") != "1":
        print("skipped: set TERM_MPC_LOOPBACK=1 to record from the loopback device")
        return 0
    if sys.platform != "darwin":
        print("skipped: the loopback check is macOS only")
        return 0
    root = scratch_root()
    IN, out = input_index(), output_index()
    if IN is None or out is None:
        print(f'skipped: no "{DEVICE}" {"input" if IN is None else "output"} device')
        return 0
    BASE = tempfile.mkdtemp(prefix="loopback-pty-", dir=root)
    print(f"input [{IN}] and output [{out}] {DEVICE}; scratch {BASE}")
    signal.signal(signal.SIGALRM, on_deadline)
    signal.alarm(DEADLINE_SEC)
    try:
        case_takes()
        case_failures()
        for name, end, want in (
            ("SIGTERM", lambda a: os.kill(a.proc.pid, signal.SIGTERM), (143,)),
            ("SIGHUP", lambda a: os.kill(a.proc.pid, signal.SIGHUP), (129,)),
            # tui's crash handler exits 1 when an uncaught error beats the hangup (129).
            ("closed", lambda a: os.close(a.master), (129, 1)),
            ("SIGKILL", lambda a: os.kill(a.proc.pid, signal.SIGKILL), (-9,)),
        ):
            case_ending(name, end, want)
    except (AssertionError, Deadline) as e:
        report("loopback app check", str(e), False)
    finally:
        signal.alarm(0)
        kill_all()
    failed = [c for c, _, ok in results if not ok]
    print(f"FAIL: {', '.join(failed)}" if failed else f"PASS: {len(results)} loopback app checks")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
