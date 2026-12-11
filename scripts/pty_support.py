"""Shared pieces of the loopback pty check: the scratch guard, a terminal
screen, process tracking, the loopback player and signal analysis."""
import errno
import math
import os
import re
import select
import signal
import struct
import subprocess
import threading

DEVICE = os.environ.get("TERM_MPC_LOOPBACK_DEVICE", "BlackHole 16ch")
FFMPEG = os.environ.get("TERM_MPC_FFMPEG", "ffmpeg")
PATH_VARS = ("TERM_MPC_STATE", "TERM_MPC_RECORD_DIR", "TERM_MPC_PROJECTS_DIR", "TERM_MPC_SAMPLES_DIR", "TERM_MPC_CACHE_DIR")
TEMP_ROOTS = ("/tmp/", "/private/tmp/", "/private/var/folders/", "/var/folders/")


def inside(path, root):
    path, root = os.path.realpath(path), os.path.realpath(root)
    return path == root or path.startswith(root.rstrip("/") + "/")


def scratch_root():
    """The scratch root every path must sit in; raises when the environment would touch anything else."""
    root = os.environ.get("TERM_MPC_TEST_SCRATCH", "")
    if not root or not os.path.isabs(root):
        raise SystemExit("refusing to run: TERM_MPC_TEST_SCRATCH must name an absolute scratch directory")
    real = os.path.realpath(root) + "/"
    if not real.startswith(TEMP_ROOTS):
        raise SystemExit(f"refusing to run: {root} is not under a temporary directory")
    os.makedirs(root, exist_ok=True)
    for var in PATH_VARS:
        value = os.environ.get(var, "")
        if not value or not inside(value, root):
            raise SystemExit(f"refusing to run: {var} must be set inside {root} (is {value or 'unset'})")
    afplay = os.environ.get("TERM_MPC_AFPLAY", "")
    if afplay != "/usr/bin/true" and not (afplay and inside(afplay, root)):
        raise SystemExit("refusing to run: TERM_MPC_AFPLAY must be /usr/bin/true or a stand-in inside the scratch root")
    sink = os.environ.get("TERM_MPC_SINK", "")
    if sink != "null" and not (sink.startswith("file:") and inside(sink[5:], root)):
        raise SystemExit("refusing to run: TERM_MPC_SINK must be null or file:<path inside the scratch root>")
    return root


PROCS = []


def kill_all():
    """Kills every process this script started, and everything they started."""
    for p in list(PROCS):
        pid = p if isinstance(p, int) else p.pid
        for child, _ in descendants(pid):
            kill(child)
        kill(pid)


def kill(pid):
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass


def descendants(pid):
    out = subprocess.run(["ps", "-A", "-o", "pid=,ppid=,command="], capture_output=True, text=True).stdout
    kids, names = {}, {}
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
    # An out-of-range index makes ffmpeg list the outputs and fail before it writes anything.
    args = [FFMPEG, "-hide_banner", "-f", "lavfi", "-i", "anullsrc", "-t", "0.01", "-f", "audiotoolbox", "-list_devices", "true", "-audio_device_index", "999999", "-"]
    for line in subprocess.run(args, capture_output=True, text=True).stderr.split("\n"):
        m = re.search(r"\[(\d+)\]\s+(.+?), \S+\s*$", line)
        if m and m.group(2).strip() == name:
            return int(m.group(1))
    return None


def play(seconds, hz=1000, amp=0.5, wait=True):
    """Plays a stereo tone into the loopback output only; the index is looked up again each time."""
    index = output_index()
    if index is None:
        raise AssertionError(f"{DEVICE} output disappeared")
    wave = f"{amp}*sin(2*PI*{hz}*t)"
    src = f"aevalsrc={wave}|{wave}:s=48000:d={min(seconds, 30)}"
    p = subprocess.Popen([FFMPEG, "-hide_banner", "-loglevel", "error", "-nostdin", "-f", "lavfi", "-i", src, "-f", "audiotoolbox", "-audio_device_index", str(index), "-"])
    PROCS.append(p)
    if wait:
        p.wait(timeout=seconds + 10)
    return p


def read_wav(path):
    data = open(path, "rb").read()
    assert data[:4] == b"RIFF" and data[8:12] == b"WAVE", "not a WAV"
    at, fmt = 12, None
    while at + 8 <= len(data):
        cid, size = data[at : at + 4], struct.unpack("<I", data[at + 4 : at + 8])[0]
        body = data[at + 8 : at + 8 + size]
        if cid == b"fmt ":
            fmt = struct.unpack("<HHIIHH", body[:16])
        elif cid == b"data":
            _, ch, rate, _, _, bits = fmt
            width = bits // 8
            n = len(body) // (width * ch)
            scale = float(1 << (bits - 1))
            left = [int.from_bytes(body[i * width * ch : i * width * ch + width], "little", signed=True) / scale for i in range(n)]
            return {"rate": rate, "channels": ch, "bits": bits, "left": left}
        at += 8 + size + (size & 1)
    raise AssertionError("no data chunk")


def read_s16_stereo(path, start_byte=0):
    with open(path, "rb") as f:
        f.seek(start_byte)
        data = f.read()
    n = len(data) // 4
    v = struct.unpack(f"<{2 * n}h", data[: n * 4])
    return [x / 32768 for x in v[0::2]], [x / 32768 for x in v[1::2]]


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
    """Samples where a pure tone breaks its own recurrence: a lost or repeated block shows up as one or two."""
    k = 2 * math.cos(2 * math.pi * hz / rate)
    return sum(1 for i in range(a + 2, b) if abs(k * x[i - 1] - x[i - 2] - x[i]) > tol)


def peak(x, a=0, b=None):
    return max((abs(v) for v in x[a:b]), default=0.0)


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
                    if len(chunk) - (cut - 1) < need and esc < 0:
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
    """Keeps the PTY drained (the app's writes block otherwise) and keeps the screen; the raw log is capped."""

    LOG_CAP = 1 << 20

    def __init__(self, master, rows, cols):
        super().__init__(daemon=True)
        self.master = master
        self.written = 0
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
                self.written += len(data)
                self.screen.feed(data)

    def text(self):
        with self.lock:
            return self.screen.dump()
