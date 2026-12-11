#!/usr/bin/env python3
"""End-to-end lifecycle check: the real term-mpc app in a PTY never leaves children.

Runs the actual app (tui, the engine worker and src/proc.ts together) with
stand-ins that record their PIDs, so no audio hardware is touched:

  - a fake output sink (TERM_MPC_SINK_BIN) that speaks the helper's protocol
    at 44.1 kHz and records the loudest sample it is sent, and
  - a fake afplay for the fallback used when no sink starts.

  A: SIGTERM   - exit 143, terminal restored, the sink reaped.
  B: ctrl+c    - a pad hit reaches the sink as PCM; exit 0, the sink reaped,
                 a version 2 state.json saved back as version 3 (with the app
                 settings kept).
  C: no sink   - the sink binary is missing, so pads fall back to afplay;
                 ctrl+c reaps the afplay children.
  D: SIGKILL   - nothing in the app runs; the sink exits on its own once
                 its stdin closes, within 3 s.

Every run uses its own state file, record and projects directory under a
temporary directory (or TERM_MPC_PTY_DIR); the project's state.json is never
read or written.

A background reader keeps draining the master PTY, the way a real terminal
does: tui's synchronous stdout writes block the JS thread otherwise, so
signal handlers never run.

Usage: python3 scripts/lifecycle-pty.py   (or: npm run test:pty)
"""
import errno
import fcntl
import json
import os
import pty
import select
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import termios
import threading
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Speaks the CoreAudio helper's protocol: "ready <frames>", then the running
# count of frames consumed, paced at 44.1 kHz. It records the loudest s16
# sample it was sent in $TERM_MPC_TEST_PIDS.peak.
FAKE_SINK = """#!/usr/bin/env python3
import os, struct, sys, time
pids = os.environ["TERM_MPC_TEST_PIDS"]
open(pids, "a").write(f"{os.getpid()}\\n")
print("ready 256", flush=True)
start = time.monotonic()
consumed = 0
peak = 0
while True:
    data = sys.stdin.buffer.read1(4096)
    if not data:
        break
    n = len(data) // 2
    samples = struct.unpack(f"<{n}h", data[: n * 2])
    loud = max(abs(x) for x in samples)
    if loud > peak:
        peak = loud
        open(pids + ".peak", "w").write(str(peak))
    consumed += n // 2
    ahead = consumed / 44100 - (time.monotonic() - start)
    if ahead > 0:
        time.sleep(ahead)
    print(consumed, flush=True)
"""
FAKE_AFPLAY = """#!/bin/sh
printf "%s\\n" "$$" >> "$TERM_MPC_TEST_PIDS"
exec sleep 600
"""

# What the version 2 app saved: the kick on its top-left pad, the snare elsewhere.
V2_STATE = {
    "version": 2,
    "bpm": 100,
    "introSeen": True,
    "inputIndex": 3,
    "inputName": "pty test input",
    "kit": {"pads": [0] + [1] * 15},
    "patterns": [[[False] * 16 for _ in range(16)] for _ in range(8)],
    "library": ["samples/kick.wav", "samples/snare.wav"],
}


def pids(path):
    if not os.path.exists(path):
        return []
    return [int(x) for x in open(path).read().split("\n") if x.strip().isdigit()]


def alive(pid):
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    # A zombie still answers kill(0); it is dead for our purposes only once reaped,
    # and it is never our child, so ask ps.
    out = subprocess.run(["ps", "-o", "stat=", "-p", str(pid)], capture_output=True, text=True).stdout.strip()
    return bool(out) and not out.startswith("Z")


class Reader(threading.Thread):
    """Keeps the PTY drained so the app's writes never block."""

    def __init__(self, master):
        super().__init__(daemon=True)
        self.master = master
        self.log = bytearray()

    def run(self):
        while True:
            try:
                ready, _, _ = select.select([self.master], [], [], 0.1)
            except OSError:
                return
            if not ready:
                continue
            try:
                data = os.read(self.master, 65536)
            except OSError as e:
                if e.errno == errno.EIO:
                    return
                raise
            if not data:
                return
            self.log.extend(data)


def write_exec(path, body):
    with open(path, "w") as f:
        f.write(body)
    os.chmod(path, 0o755)


def spawn_app(case_dir, pids_file, sink_bin, afplay):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 100, 0))
    env = dict(
        os.environ,
        TERM="xterm-256color",
        TERM_MPC_STATE=os.path.join(case_dir, "state.json"),
        TERM_MPC_RECORD_DIR=os.path.join(case_dir, "rec"),
        TERM_MPC_PROJECTS_DIR=os.path.join(case_dir, "projects"),
        XDG_CONFIG_HOME=os.path.join(case_dir, "config"),
        XDG_DATA_HOME=os.path.join(case_dir, "data"),
        TERM_MPC_SINK="native",
        TERM_MPC_SINK_BIN=sink_bin,
        TERM_MPC_AFPLAY=afplay,
        TERM_MPC_TEST_PIDS=pids_file,
        TERM_MPC_STUCK_MS="60000",
    )
    env.pop("TERM_MPC_SMOKE", None)
    proc = subprocess.Popen(
        [os.environ.get("NODE", "node"), "--experimental-strip-types", "src/app.ts"],
        stdin=slave,
        stdout=slave,
        stderr=slave,
        env=env,
        cwd=ROOT,
        preexec_fn=os.setsid,
    )
    reader = Reader(master)
    reader.start()
    return proc, master, slave, reader


def wait_for(check, seconds, label):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if check():
            return
        time.sleep(0.05)
    raise AssertionError(f"timed out: {label}")


def reap(path):
    for pid in pids(path):
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass


def peak(pids_file):
    try:
        return int(open(pids_file + ".peak").read() or 0)
    except (OSError, ValueError):
        return 0


def run_case(name, tmp, sink_bin, afplay, seed, act, failures, want_code, restores=True):
    case_dir = os.path.join(tmp, name)
    os.makedirs(case_dir)
    state_path = os.path.join(case_dir, "state.json")
    with open(state_path, "w") as f:
        json.dump(seed, f)
    pids_file = os.path.join(case_dir, "pids")
    open(pids_file, "w").close()
    proc, master, slave, reader = spawn_app(case_dir, pids_file, sink_bin, afplay)
    try:
        wait_for(lambda: b"term-mpc" in reader.log or b"MPC SAMPLE" in reader.log, 15, f"{name}: UI up")
        act(proc, master, pids_file)
        code = proc.wait(timeout=8)
        exited = time.monotonic()
        live = [p for p in pids(pids_file) if alive(p)]
        while live and time.monotonic() - exited < 3:
            time.sleep(0.05)
            live = [p for p in pids(pids_file) if alive(p)]
        gone = time.monotonic() - exited
        restored = b"\x1b[?1049l" in reader.log
        print(f"   exit={code} children_seen={len(pids(pids_file))} live_children={len(live)} gone_after={gone:.2f}s terminal_restored={restored}")
        if code != want_code:
            failures.append(f"{name}: exit {code}, want {want_code}")
        if live:
            failures.append(f"{name}: left live children: {live}")
        if restores and not restored:
            failures.append(f"{name}: terminal not restored")
        return state_path
    finally:
        reap(pids_file)
        if proc.poll() is None:
            proc.kill()
        os.close(master)
        os.close(slave)


def main():
    base = os.environ.get("TERM_MPC_PTY_DIR")
    if base:
        os.makedirs(base, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="term-mpc-pty-", dir=base)
    sink = os.path.join(tmp, "fake-sink")
    afplay = os.path.join(tmp, "afplay")
    write_exec(sink, FAKE_SINK)
    write_exec(afplay, FAKE_AFPLAY)

    failures = []
    try:
        print("A: SIGTERM with the engine and its sink running")

        def act_a(proc, master, pids_file):
            wait_for(lambda: any(alive(p) for p in pids(pids_file)), 10, "A: sink started")
            os.write(master, b"1")
            time.sleep(0.2)
            os.kill(proc.pid, signal.SIGTERM)

        run_case("a", tmp, sink, afplay, V2_STATE, act_a, failures, 143)

        print("B: ctrl+c quit, version 2 state saved as version 3")

        def act_b(proc, master, pids_file):
            wait_for(lambda: any(alive(p) for p in pids(pids_file)), 10, "B: sink started")
            time.sleep(0.3)
            silent = peak(pids_file)
            os.write(master, b"z")  # pad 1: the kick reaches the sink as PCM
            wait_for(lambda: peak(pids_file) > 1000, 3, "B: the pad hit reached the sink")
            print(f"   sink peak before={silent} after={peak(pids_file)}")
            if silent != 0:
                failures.append(f"B: sink heard {silent} before any pad was hit")
            os.write(master, b"\x03")

        state_b = run_case("b", tmp, sink, afplay, V2_STATE, act_b, failures, 0)
        saved = json.load(open(state_b))
        app = saved.get("app", {})
        print(f"   saved version={saved.get('version')} pad1={saved['pads'][0].get('sample')} pad13={saved['pads'][12].get('sample')} app={app}")
        if saved.get("version") != 3:
            failures.append(f"B: saved version {saved.get('version')}, want 3")
        if saved["pads"][12].get("sample") != "kick" or saved["pads"][0].get("sample") != "snare":
            failures.append("B: the v2 top-left kick is not on pad 13 (with the snare on pad 1)")
        if app.get("inputIndex") != 3 or app.get("introSeen") is not True:
            failures.append(f"B: app settings lost: {app}")

        print("C: no sink, afplay fallback")

        def act_c(proc, master, pids_file):
            time.sleep(0.5)
            os.write(master, b"1")
            wait_for(lambda: any(alive(p) for p in pids(pids_file)), 5, "C: afplay voice spawned")
            os.write(master, b"\x03")

        run_case("c", tmp, os.path.join(tmp, "no-such-sink"), afplay, V2_STATE, act_c, failures, 0)

        print("D: SIGKILL: no handler runs, the sink sees stdin close and exits")

        def act_d(proc, master, pids_file):
            wait_for(lambda: any(alive(p) for p in pids(pids_file)), 10, "D: sink started")
            os.write(master, b"z")
            time.sleep(0.3)
            os.kill(proc.pid, signal.SIGKILL)

        run_case("d", tmp, sink, afplay, V2_STATE, act_d, failures, -9, restores=False)
    finally:
        shutil.rmtree(tmp, ignore_errors=True)

    if failures:
        print("FAIL:")
        for failure in failures:
            print("  -", failure)
        return 1
    print("PASS: SIGTERM 143 and ctrl+c 0 both reap the sink; v2 state saved as v3; afplay fallback reaped; a SIGKILLed app leaves no sink behind")
    return 0


if __name__ == "__main__":
    sys.exit(main())
