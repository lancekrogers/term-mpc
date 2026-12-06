#!/usr/bin/env python3
"""End-to-end lifecycle check: the real term-mpc app in a PTY never leaves children.

Runs the actual app (tui + src/proc.ts together) with a fake afplay that
records its PID and sleeps, so no audio hardware is needed:

  A: SIGTERM  - engine and tui both handle it; the engine must defer the exit
                code to tui (terminal restored) and reap every child (143).
  B: esc quit - children reaped, exit 0.

A background reader keeps draining the master PTY, the way a real terminal
does: tui's synchronous stdout writes block the JS thread otherwise, so
signal handlers never run.

Usage: python3 scripts/lifecycle-pty.py   (or: npm run test:pty)
"""
import errno
import fcntl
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
STATE = os.path.join(ROOT, "state.json")


def pids(path):
    if not os.path.exists(path):
        return []
    return [int(x) for x in open(path).read().split("\n") if x.strip().isdigit()]


def alive(pid):
    try:
        os.kill(pid, 0)
        return True
    except OSError:
        return False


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


def spawn_app(fake, pids_file):
    master, slave = pty.openpty()
    fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 100, 100, 0))
    env = dict(
        os.environ,
        TERM="xterm-256color",
        TERM_MPC_AFPLAY=fake,
        TERM_MPC_TEST_PIDS=pids_file,
        TERM_MPC_STUCK_MS="60000",
    )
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


def main():
    tmp = tempfile.mkdtemp(prefix="term-mpc-pty-")
    fake = os.path.join(tmp, "afplay")
    with open(fake, "w") as f:
        f.write('#!/bin/sh\nprintf "%s\\n" "$$" >> "$TERM_MPC_TEST_PIDS"\nexec sleep 600\n')
    os.chmod(fake, 0o755)
    state_backup = os.path.join(tmp, "state.json.bak")
    if os.path.exists(STATE):
        shutil.copy(STATE, state_backup)

    failures = []
    try:
        # --- A: SIGTERM with tui also handling it ---------------------------
        print("A: SIGTERM (tui + engine both handle it)")
        pids_a = os.path.join(tmp, "pids-a")
        open(pids_a, "w").close()
        proc, master, slave, reader = spawn_app(fake, pids_a)
        try:
            wait_for(lambda: b"term-mpc" in reader.log, 10, "UI up")
            os.write(master, b"1")  # trigger pad 1 -> fake afplay
            wait_for(lambda: any(alive(p) for p in pids(pids_a)), 3, "voice spawned")
            os.kill(proc.pid, signal.SIGTERM)
            code = proc.wait(timeout=5)
            time.sleep(0.3)
            live = [p for p in pids(pids_a) if alive(p)]
            restored = b"\x1b[?1049l" in reader.log
            print(f"   exit={code} live_children={len(live)} terminal_restored={restored}")
            if code != 143:
                failures.append(f"SIGTERM exit {code}, want 143")
            if live:
                failures.append(f"SIGTERM left live children: {live}")
            if not restored:
                failures.append("SIGTERM: terminal not restored (engine exited before tui?)")
        finally:
            reap(pids_a)
            if proc.poll() is None:
                proc.kill()
            os.close(master)
            os.close(slave)

        # --- B: interactive esc quit ----------------------------------------
        print("B: esc quit")
        pids_b = os.path.join(tmp, "pids-b")
        open(pids_b, "w").close()
        proc, master, slave, reader = spawn_app(fake, pids_b)
        try:
            wait_for(lambda: b"term-mpc" in reader.log, 10, "UI up")
            os.write(master, b"1")
            wait_for(lambda: any(alive(p) for p in pids(pids_b)), 3, "voice spawned")
            os.write(master, b"\x1b")  # esc = quit (saves)
            code = proc.wait(timeout=5)
            time.sleep(0.3)
            live = [p for p in pids(pids_b) if alive(p)]
            restored = b"\x1b[?1049l" in reader.log
            print(f"   exit={code} live_children={len(live)} terminal_restored={restored}")
            if code != 0:
                failures.append(f"esc quit exit {code}, want 0")
            if live:
                failures.append(f"esc quit left live children: {live}")
            if not restored:
                failures.append("esc quit: terminal not restored")
        finally:
            reap(pids_b)
            if proc.poll() is None:
                proc.kill()
            os.close(master)
            os.close(slave)
    finally:
        if os.path.exists(state_backup):
            shutil.copy(state_backup, STATE)
        shutil.rmtree(tmp, ignore_errors=True)

    if failures:
        print("FAIL:")
        for failure in failures:
            print("  -", failure)
        return 1
    print("PASS: SIGTERM defers to tui (143 + restore + children reaped); esc quit reaped children")
    return 0


if __name__ == "__main__":
    sys.exit(main())