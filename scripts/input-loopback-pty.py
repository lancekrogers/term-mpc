#!/usr/bin/env python3
"""Real-device sampling check: the real app in a PTY records from BlackHole 16ch.

Known signals are played into the loopback with ffmpeg's audiotoolbox output
(by that device's index, never the default output) while the app runs on the
null sink, so nothing is audible and no microphone is opened. Opt-in: runs
only with TERM_MPC_LOOPBACK=1 and skips when not on macOS or when the loopback
device is missing. Every run uses scratch state, record, projects, samples and
cache paths under TERM_MPC_LOOPBACK_DIR (else a temporary directory).

  A: Sample Record takes  - level on screen, a pad-tapped take (24-bit, length,
                            pitch, no lost blocks, alignment), threshold start,
                            chops while recording, Rec Length SEQ, Recall,
                            Monitor On, Input Config, ctrl+t, quit.
  B: endings              - SIGTERM, SIGHUP, the terminal closing, SIGKILL:
                            every process the app started is gone after.

Usage: TERM_MPC_LOOPBACK=1 python3 scripts/input-loopback-pty.py
"""
import errno
import fcntl
import glob
import json
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time
import math

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEVICE = os.environ.get("TERM_MPC_LOOPBACK_DEVICE", "BlackHole 16ch")
FFMPEG = os.environ.get("TERM_MPC_FFMPEG", "ffmpeg")
ROWS, COLS = 40, 110

results = []


def report(check, value, ok):
    results.append((check, value, ok))
    print(f"{'PASS' if ok else 'FAIL'}  {check}: {value}", flush=True)


def input_index(name=DEVICE):
    out = subprocess.run([FFMPEG, "-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""], capture_output=True, text=True).stderr
    audio = False
    for line in out.split("\n"):
        if "AVFoundation audio devices:" in line:
            audio = True
        elif "AVFoundation video devices:" in line:
            audio = False
        elif audio:
            m = re.search(r"\[(\d+)\]\s+(.+?)\s*$", line)
            if m and m.group(2) == name:
                return int(m.group(1))
    return None


def output_index(name=DEVICE):
    # An out-of-range index makes ffmpeg list the outputs and fail before opening any.
    args = [FFMPEG, "-hide_banner", "-f", "lavfi", "-i", "anullsrc", "-t", "0.01", "-f", "audiotoolbox", "-list_devices", "true", "-audio_device_index", "999999", "-"]
    for line in subprocess.run(args, capture_output=True, text=True).stderr.split("\n"):
        m = re.search(r"\[(\d+)\]\s+(.+?), \S+\s*$", line)
        if m and m.group(2).strip() == name:
            return int(m.group(1))
    return None


OUT = None


def sine(hz, amp):
    return f"{amp}*sin(2*PI*{hz}*t)"


def play(seconds, hz=1000, amp=0.5, wait=True):
    """Plays a stereo tone into the loopback output only."""
    src = f"aevalsrc={sine(hz, amp)}|{sine(hz, amp)}:s=48000:d={seconds}"
    p = subprocess.Popen([FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", src, "-f", "audiotoolbox", "-audio_device_index", str(OUT), "-"])
    if wait:
        p.wait()
    return p


def read_wav(path):
    data = open(path, "rb").read()
    assert data[:4] == b"RIFF" and data[8:12] == b"WAVE", "not a WAV"
    at = 12
    fmt = None
    while at + 8 <= len(data):
        cid, size = data[at : at + 4], struct.unpack("<I", data[at + 4 : at + 8])[0]
        body = data[at + 8 : at + 8 + size]
        if cid == b"fmt ":
            fmt = struct.unpack("<HHIIHH", body[:16])
        elif cid == b"data":
            _, ch, rate, _, _, bits = fmt
            width = bits // 8
            n = len(body) // (width * ch)
            left = [0.0] * n
            scale = float(1 << (bits - 1))
            for i in range(n):
                o = i * width * ch
                left[i] = int.from_bytes(body[o : o + width], "little", signed=True) / scale
            return {"rate": rate, "channels": ch, "bits": bits, "left": left}
        at += 8 + size + (size & 1)
    raise AssertionError("no data chunk")


def extent(x, level=0.01):
    on = next((i for i, v in enumerate(x) if abs(v) > level), -1)
    off = next((len(x) - 1 - i for i, v in enumerate(reversed(x)) if abs(v) > level), -1)
    return on, off


def frequency(x, rate, a, b):
    first = last = None
    count = 0
    for i in range(max(1, a), b):
        if x[i - 1] < 0 <= x[i]:
            at = i - 1 + -x[i - 1] / (x[i] - x[i - 1])
            first = at if first is None else first
            last = at
            count += 1
    return (count - 1) * rate / (last - first) if count > 1 else 0.0


def breaks(x, hz, rate, a, b, tol=0.02):
    k = 2 * math.cos(2 * math.pi * hz / rate)
    return sum(1 for i in range(a + 2, b) if abs(k * x[i - 1] - x[i - 2] - x[i]) > tol)


def peak(x, a=0, b=None):
    return max((abs(v) for v in x[a:b]), default=0.0)


def descendants(pid):
    out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,command="], capture_output=True, text=True).stdout
    kids = {}
    names = {}
    for line in out.split("\n"):
        parts = line.split(None, 2)
        if len(parts) >= 2 and parts[0].isdigit():
            kids.setdefault(int(parts[1]), []).append(int(parts[0]))
            names[int(parts[0])] = parts[2] if len(parts) > 2 else ""
    found, todo = [], [pid]
    while todo:
        for c in kids.get(todo.pop(), []):
            found.append((c, names.get(c, "")))
            todo.append(c)
    return found


def alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    out = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(out) and not out.startswith("Z")


class Screen:
    """Just enough of a terminal for tui's output: cursor positioning, text, clears."""

    SEQ = re.compile(rb"\x1b\[([?<>=]?)([0-9;]*)([ -/]*[@-~])|\x1b[^\[]")

    def __init__(self, rows, cols):
        self.rows, self.cols = rows, cols
        self.grid = [[" "] * cols for _ in range(rows)]
        self.y = self.x = 0
        self.pending = b""

    def feed(self, data):
        data = self.pending + data
        self.pending = b""
        at = 0
        while at < len(data):
            esc = data.find(b"\x1b", at)
            chunk = data[at : esc if esc >= 0 else len(data)]
            if chunk:
                cut = len(chunk)
                while cut > 0 and (chunk[cut - 1] & 0xC0) == 0x80:
                    cut -= 1
                if cut > 0 and chunk[cut - 1] >= 0xC0:
                    need = 2 if chunk[cut - 1] < 0xE0 else 3 if chunk[cut - 1] < 0xF0 else 4
                    if len(chunk) - (cut - 1) < need:
                        if esc < 0:
                            self.pending = chunk[cut - 1 :]
                            chunk = chunk[: cut - 1]
                self.text(chunk.decode("utf8", "replace"))
            if esc < 0:
                return
            m = self.SEQ.match(data, esc)
            if not m:
                self.pending = data[esc:]
                return
            if m.group(3) is not None and not m.group(1):
                nums = [int(n) if n else 0 for n in m.group(2).split(b";")] if m.group(2) else []
                final = m.group(3)[-1:]
                if final in (b"H", b"f"):
                    self.y = max(1, nums[0] if nums else 1) - 1
                    self.x = max(1, nums[1] if len(nums) > 1 else 1) - 1
                elif final == b"J":
                    self.grid = [[" "] * self.cols for _ in range(self.rows)]
                elif final == b"K" and 0 <= self.y < self.rows:
                    self.grid[self.y][self.x :] = [" "] * (self.cols - self.x)
            at = m.end()

    def text(self, chars):
        for ch in chars:
            if ch == "\r":
                self.x = 0
            elif ch == "\n":
                self.y = min(self.rows - 1, self.y + 1)
            elif ch >= " " and 0 <= self.y < self.rows:
                if self.x < self.cols:
                    self.grid[self.y][self.x] = ch
                self.x += 1

    def dump(self):
        return "\n".join("".join(row).rstrip() for row in self.grid)


class Reader(threading.Thread):
    """Keeps the PTY drained (the app's writes block otherwise) and keeps the screen."""

    def __init__(self, master, rows, cols):
        super().__init__(daemon=True)
        self.master = master
        self.log = bytearray()
        self.screen = Screen(rows, cols)
        self.lock = threading.Lock()

    def run(self):
        while True:
            try:
                ready, _, _ = select.select([self.master], [], [], 0.05)
            except (OSError, ValueError):
                return
            if not ready:
                continue
            try:
                data = os.read(self.master, 65536)
            except OSError as e:
                if e.errno in (errno.EIO, errno.EBADF):
                    return
                raise
            if not data:
                return
            with self.lock:
                self.log.extend(data)
                self.screen.feed(data)

    def mark(self):
        with self.lock:
            return len(self.log)

    def text(self, since=0):
        with self.lock:
            return self.screen.dump()


class Reference(threading.Thread):
    """The capture helper read directly: when each frame arrived, on this script's clock."""

    def __init__(self, cache):
        super().__init__(daemon=True)
        helper = sorted(glob.glob(os.path.join(cache, "capture-*")), key=os.path.getmtime)[-1]
        self.proc = subprocess.Popen([helper, DEVICE], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        self.left = []
        self.reads = []

    def run(self):
        while True:
            data = self.proc.stdout.read1(65536)
            if not data:
                return
            now = time.monotonic()
            n = len(data) // 8
            self.left.extend(struct.unpack(f"<{2 * n}f", data[: n * 8])[0::2])
            self.reads.append((now, len(self.left)))

    def arrival(self, after, level=0.01):
        """Clock time at which the first frame above `level` arriving after `after` was captured into the pipe."""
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
    def __init__(self, base, name, ctty=False):
        self.dir = os.path.join(base, name)
        os.makedirs(self.dir, exist_ok=True)
        self.rec = os.path.join(self.dir, "rec")
        state = os.path.join(self.dir, "state.json")
        with open(state, "w") as f:
            json.dump({"version": 2, "bpm": 120, "introSeen": True, "inputIndex": IN, "inputName": DEVICE, "kit": {"pads": [0] * 16}, "library": ["samples/kick.wav"]}, f)
        env = dict(
            os.environ,
            TERM="xterm-256color",
            TERM_MPC_STATE=state,
            TERM_MPC_RECORD_DIR=self.rec,
            TERM_MPC_PROJECTS_DIR=os.path.join(self.dir, "projects"),
            TERM_MPC_SAMPLES_DIR=os.path.join(self.dir, "samples"),
            TERM_MPC_CACHE_DIR=os.path.join(os.path.dirname(BASE), "cache"),
            TERM_MPC_SINK="null",
            TERM_MPC_AFPLAY="/usr/bin/true",
            TERM_MPC_INPUT=f":{IN}",
        )
        env.pop("TERM_MPC_SMOKE", None)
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
            env=env,
            cwd=ROOT,
            preexec_fn=child_setup,
        )
        os.close(slave)
        self.reader = Reader(self.master, ROWS, COLS)
        self.reader.start()
        self.seen = {}
        wait_for(lambda: "MPC" in self.reader.text() or "term-mpc" in self.reader.text(), 20, f"{name}: UI up")

    def key(self, data, pause=0.15):
        os.write(self.master, data)
        time.sleep(pause)

    def track(self):
        for pid, cmd in descendants(self.proc.pid):
            self.seen[pid] = cmd

    def capture_pids(self):
        self.track()
        return [p for p, c in self.seen.items() if os.path.basename(c.split()[0]).startswith(("capture-", "ffmpeg"))] if self.seen else []

    def wait_text(self, pattern, since, seconds=6):
        rx = re.compile(pattern)
        wait_for(lambda: rx.search(self.reader.text(since)) is not None, seconds, f"screen shows /{pattern}/")
        return rx.search(self.reader.text(since))

    def takes(self):
        return sorted(glob.glob(os.path.join(self.rec, "*.wav")), key=os.path.getmtime)

    def close(self):
        if self.proc.poll() is None:
            self.proc.kill()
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


def new_take(app, before):
    wait_for(lambda: len(app.takes()) > len(before), 6, "take written")
    return [t for t in app.takes() if t not in before][-1]


def case_takes(base):
    app = App(base, "takes")
    try:
        app.key(b"\x05", 0.3)  # SAMPLE RECORD
        app.wait_text(r"SAMPLE RECORD", 0)
        app.wait_text(r"BLACKHOLE 16CH", 0)
        wait_for(lambda: app.capture_pids(), 5, "input stream started")
        caps = [c for p, c in app.seen.items() if p in app.capture_pids()]
        report("stream process", caps[0][:120], "capture-" in caps[0] and DEVICE in caps[0])
        time.sleep(1.0)

        # Level on screen: silent, then a -6 dBFS tone.
        def levels(seconds):
            seen = set()
            until = time.monotonic() + seconds
            while time.monotonic() < until:
                row = next((l for l in app.reader.text().split("\n") if "INPUT" in l and "dB" in l or "-inf" in l), "")
                seen.update(re.findall(r"(-?\d+dB|-inf)", row))
                time.sleep(0.05)
            return seen

        quiet = levels(0.6)
        player = play(1.5, wait=False)
        loud = levels(1.4)
        player.wait()
        report("Sample Record input level", f"silent shows {sorted(quiet)}; a -6 dBFS tone shows {sorted(loud)}", quiet == {"-inf"} and "-6dB" in loud)
        time.sleep(1.0)  # the tone's tail clears the output and input buffers

        # A pad-tapped take: tone starts 0.3 s after the tap, second tap at 2.0 s.
        # A second reader of the same device times the tone's arrival, which
        # is where the take should put it relative to the tap.
        ref = Reference(os.path.join(os.path.dirname(BASE), "cache"))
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
        report("take tone", f"{hz:.2f} Hz, peak {peak(x, on, off):.3f}, {lost} breaks, tone {(off - on) / w['rate']:.3f} s of 1.000", abs(hz - 1000) < 1 and lost == 0 and abs(peak(x, on, off) - 0.5) < 0.02)
        in_take = on / w["rate"] * 1000
        heard = (arrived - t0) * 1000 if arrived else float("nan")
        report("tap alignment", f"tone {in_take:.0f} ms into the take; it reached a direct reader {heard:.0f} ms after the tap, so the take sits {in_take - heard:+.0f} ms from real time", arrived is not None and -30 < in_take - heard < 80)
        time.sleep(0.5)

        # Threshold start: K3 to -40 dB, arm, 0.8 s of silence, then the burst.
        for _ in range(56):
            app.key(b"i", 0.01)
        app.wait_text(r"-40dB", 0)
        before = app.takes()
        app.key(b"x", 0.2)
        app.wait_text(r"ARMED", 0)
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
        app.wait_text(r"-96dB", 0)

        # Chops: start on A3, chop at 0.8 s and 1.6 s, stop at 2.4 s.
        before = app.takes()
        m = app.reader.mark()
        t0 = time.monotonic()
        player = play(2.6, wait=False)
        app.key(b"c", 0)
        stamps = []
        for at, k in ((0.8, b"v"), (1.6, b"a"), (2.4, b"c")):
            while time.monotonic() < t0 + at:
                time.sleep(0.002)
            app.key(k, 0)
            stamps.append(time.monotonic() - t0)
        player.wait()
        path = new_take(app, before)
        slices = app.wait_text(r"(\d+) slices", m)
        want = [round(s / stamps[-1], 3) for s in stamps[:2]]
        report("chops while recording", f"status shows {slices.group(1)} slices; taps at {[round(s, 3) for s in stamps]} s, so points near {want}", slices.group(1) == "3")
        app.chop_expect = want

        # Rec Length SEQ: one pass of the sequence, then FREE again.
        app.key(b"u", 0.3)
        seq = app.wait_text(r"SEQ \((\d+\.\d)s\)", 0)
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
        m = app.reader.mark()
        app.key(b"\t", 0.1)
        app.key(b"\x05", 0)
        path = new_take(app, before)
        w = read_wav(path)
        dur = len(w["left"]) / w["rate"]
        report("Recall", f"{os.path.basename(path)}: {dur:.2f} s, peak {peak(w['left']):.3f}", 5 < dur <= 25.01 and abs(peak(w["left"]) - 0.5) < 0.02)

        # Monitor On on the null sink, then leave: the stream keeps running.
        def monitor(want):
            for _ in range(3):
                m = app.reader.mark()
                app.key(b"7", 0.3)
                if f"monitor {want}" in app.reader.text(m):
                    return
            raise AssertionError(f"monitor {want} not reached")

        monitor("ON")
        app.key(b"\x01", 0.5)  # Sample Mode
        play(0.5)
        running = [p for p in app.capture_pids() if alive(p)]
        report("Monitor On (null sink)", f"app alive={app.proc.poll() is None}, input stream alive outside Sample Record={bool(running)}", app.proc.poll() is None and bool(running))
        app.key(b"\x05", 0.4)
        monitor("AUTO")
        app.key(b"\x01", 0.5)
        live = wait_quiet(app)
        report("Monitor Auto outside Sample Record", f"capture processes alive after leaving: {live}", not live)

        # Input Config: the stream runs while it is open and the level is drawn.
        app.key(b"\t", 0.1)
        app.key(b"\x01", 0.4)
        app.wait_text(r"INPUT CONFIG", 0)
        wait_for(lambda: [p for p in app.capture_pids() if alive(p)], 5, "stream in Input Config")
        silent = [app.reader.text()]
        time.sleep(0.5)
        silent.append(app.reader.text())
        player = play(1.0, wait=False)
        time.sleep(0.6)
        loud = app.reader.text()
        player.wait()
        diff = lambda a, b: sum(1 for p, q in zip(a, b) if p != q)
        report("Input Config level", f"IN meter: {diff(*silent)} cells change while silent, {diff(silent[1], loud)} once a tone plays; label IN shown={' IN ' in loud or 'IN ' in loud}", diff(*silent) == 0 and diff(silent[1], loud) > 3)
        app.key(b"\x1b", 0.3)

        # ctrl+t: the app's test sound goes to the null sink; the loopback carries our own tone.
        m = app.reader.mark()
        app.key(b"\x14", 0.2)
        app.wait_text(r"testing", m)
        play(1.2)
        ok = app.wait_text(r"input test (OK|: )[^\n]*", m, 8)
        report("ctrl+t input test (listening half, our tone)", ok.group(0)[:90], ok.group(1) == "OK")
        for label, amp in (("nothing playing", 0), ("a -54 dBFS hiss-level tone", 0.002)):
            time.sleep(0.5)
            app.key(b"\x14", 0.2)
            app.wait_text(r"testing", 0)
            player = play(1.2, amp=amp, wait=False) if amp else None
            heard = app.wait_text(r"input test[^\n]*", 0, 8)
            if player:
                player.wait()
            report(f"ctrl+t input test, {label}", heard.group(0)[:90], "SILENT" in heard.group(0))

        app.track()
        app.key(b"\x03", 0)
        code = app.proc.wait(timeout=10)
        time.sleep(0.5)
        left = [p for p in app.seen if alive(p)]
        report("quit (ctrl+c)", f"exit {code}; started {len(app.seen)} processes, {len(left)} left", code == 0 and not left)

        saved = json.load(open(os.path.join(app.dir, "state.json")))
        points = saved["pads"][2].get("chop", {}).get("points")
        err = max(abs(a - b) for a, b in zip(points[1:], app.chop_expect)) * stamps[-1] * 1000 if points and len(points) == 3 else -1
        report("chop points saved", f"{[round(v, 3) for v in points] if points else None}; worst {err:.0f} ms from the tap times", points is not None and len(points) == 3 and err < 60)
    finally:
        app.close()


def wait_quiet(app, seconds=3):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        live = [p for p in app.capture_pids() if alive(p)]
        if not live:
            return []
        time.sleep(0.1)
    return live


def case_ending(base, name, end, want):
    app = App(base, name, ctty=(name == "closed"))
    try:
        app.key(b"\x05", 0.3)
        wait_for(lambda: app.capture_pids(), 6, f"{name}: stream started")
        app.key(b"z", 0.5)  # a take running
        app.track()
        end(app)
        try:
            code = app.proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            code = "still running"
        time.sleep(0.6)
        left = [(p, c[:60]) for p, c in app.seen.items() if alive(p)]
        report(f"{name}", f"exit {code}; started {len(app.seen)} ({', '.join(sorted({os.path.basename(c.split()[0]) for c in app.seen.values()}))}), left {left}", code == want and not left)
    finally:
        for p in app.seen:
            if alive(p):
                os.kill(p, signal.SIGKILL)
        app.close()


def main():
    global OUT, IN, BASE
    if os.environ.get("TERM_MPC_LOOPBACK") != "1":
        print("skipped: set TERM_MPC_LOOPBACK=1 to record from the loopback device")
        return 0
    if sys.platform != "darwin":
        print("skipped: the loopback check is macOS only")
        return 0
    IN, OUT = input_index(), output_index()
    if IN is None or OUT is None:
        print(f'skipped: no "{DEVICE}" {"input" if IN is None else "output"} device')
        return 0
    base = os.environ.get("TERM_MPC_LOOPBACK_DIR")
    if base:
        os.makedirs(base, exist_ok=True)
    BASE = tempfile.mkdtemp(prefix="loopback-pty-", dir=base)
    print(f"input [{IN}] and output [{OUT}] {DEVICE}; scratch {BASE}")
    try:
        case_takes(BASE)
    except AssertionError as e:
        report("Sample Record takes", str(e), False)
    endings = [
        ("SIGTERM", lambda a: os.kill(a.proc.pid, signal.SIGTERM), 143),
        ("SIGHUP", lambda a: os.kill(a.proc.pid, signal.SIGHUP), 129),
        ("closed", lambda a: os.close(a.master), 129),
        ("SIGKILL", lambda a: os.kill(a.proc.pid, signal.SIGKILL), -9),
    ]
    for name, end, want in endings:
        try:
            case_ending(BASE, name, end, want)
        except AssertionError as e:
            report(name, str(e), False)
    failed = [c for c, _, ok in results if not ok]
    print(f"FAIL: {', '.join(failed)}" if failed else f"PASS: {len(results)} loopback app checks")
    return 1 if failed else 0


IN = None
BASE = None

if __name__ == "__main__":
    sys.exit(main())
