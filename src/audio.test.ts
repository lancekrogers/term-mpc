// Lifecycle tests for the audio engine. Children must never outlive the
// process, never exceed the cap, and die the moment the process is signalled —
// the failure mode that once left 531 orphaned afplay processes saturating
// coreaudiod. A fake afplay records its PID into a file and sleeps instead of
// playing, so no audio hardware is needed.
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const dir = mkdtempSync(join(tmpdir(), "term-mpc-proc-"));
const fake = join(dir, "afplay");
writeFileSync(fake, '#!/bin/sh\nprintf "%s\\n" "$$" >> "$TERM_MPC_TEST_PIDS"\nexec sleep 600\n');
chmodSync(fake, 0o755);
const audioUrl = new URL("./audio.ts", import.meta.url).href;

// Set before the dynamic import: proc.ts reads these at load.
process.env.TERM_MPC_AFPLAY = fake;
process.env.TERM_MPC_MAX_PROCS = "4";
process.env.TERM_MPC_STUCK_MS = "60000"; // no in-process watchdog; probes set their own
const inProcPids = join(dir, "pids-inproc");
process.env.TERM_MPC_TEST_PIDS = inProcPids;

const { defaultSound, triggerSample } = await import("./audio.ts");
const { stopAllChildren } = await import("./proc.ts");

const sample = {
  name: "t.wav",
  path: join(dir, "t.wav"),
  sampleRate: 44100,
  channels: 1,
  bits: 16,
  duration: 0.5,
  peaks: new Float32Array(0),
  gain: 1,
};

const pidsIn = (file: string): number[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter(Boolean)
        .map(Number)
    : [];
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check: () => boolean, ms: number, label: string): Promise<void> {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error(`timed out waiting for ${label}`);
    await delay(25);
  }
}
function exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null;
}
function waitExit(child: ChildProcess): Promise<{ code: number | null; signal: string | null }> {
  if (exited(child)) return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  return new Promise((resolve) =>
    child.once("exit", (code, signal) => resolve({ code, signal: signal ?? null })),
  );
}

const allPidsFiles: string[] = [inProcPids];
let probeNo = 0;

interface Probe {
  proc: ChildProcess;
  ready: Promise<void>;
  pids: string;
}

/** Runs a child that imports the engine, fires PROBE_HITS pads, and idles. */
function startProbe(env: Record<string, string>): Probe {
  const id = ++probeNo;
  const pids = join(dir, `pids-probe-${id}`);
  const script = join(dir, `probe-${id}.mts`);
  writeFileSync(
    script,
    `const audio = await import(${JSON.stringify(audioUrl)});\n` +
      `const sample = { name: "t.wav", path: "/nonexistent/t.wav", sampleRate: 44100, channels: 1, bits: 16, duration: 0.5, peaks: new Float32Array(0), gain: 1 };\n` +
      `const hits = Number(process.env.PROBE_HITS || "1");\n` +
      `for (let i = 0; i < hits; i++) audio.triggerSample(sample, audio.defaultSound(), () => {});\n` +
      `console.log("READY");\n` +
      `setInterval(() => {}, 1000);\n`,
  );
  const proc = spawn(process.execPath, [script], {
    env: { ...process.env, TERM_MPC_AFPLAY: fake, TERM_MPC_TEST_PIDS: pids, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  allPidsFiles.push(pids);
  let out = "";
  proc.stdout?.on("data", (chunk) => (out += String(chunk)));
  const ready = new Promise<void>((resolve, reject) => {
    proc.stdout?.on("data", () => {
      if (out.includes("READY")) resolve();
    });
    proc.once("exit", (code, signal) => reject(new Error(`probe exited before READY (${code}/${signal}): ${out}`)));
    setTimeout(() => reject(new Error(`probe never printed READY: ${out}`)), 5000).unref();
  });
  return { proc, ready, pids };
}

test("the concurrency cap holds at most MAX_PROCS voices alive", async () => {
  writeFileSync(inProcPids, "");
  for (let i = 0; i < 10; i++) triggerSample(sample, defaultSound(), () => {});
  await waitFor(() => pidsIn(inProcPids).filter(alive).length === 4, 5000, "four live voices");
  await delay(300);
  assert.equal(pidsIn(inProcPids).filter(alive).length, 4, "never more than the cap");
  stopAllChildren();
  await waitFor(() => pidsIn(inProcPids).filter(alive).length === 0, 5000, "all stopped");
});

test("a voice wedged past its expected end is killed by the watchdog", async () => {
  const probe = startProbe({ TERM_MPC_STUCK_MS: "300" });
  await probe.ready;
  await waitFor(() => pidsIn(probe.pids).filter(alive).length === 1, 3000, "voice started");
  // media is 0.5s, rate 1, grace 300ms: the kill is due ~0.8s after spawn.
  await waitFor(() => pidsIn(probe.pids).filter(alive).length === 0, 3000, "stuck voice killed");
  probe.proc.kill();
  await waitExit(probe.proc);
});

for (const [signal, code] of [
  ["SIGTERM", 143],
  ["SIGINT", 130],
] as const) {
  test(`${signal} kills the children and exits with code ${code}`, async () => {
    const probe = startProbe({ TERM_MPC_STUCK_MS: "60000", PROBE_HITS: "3" });
    await probe.ready;
    await waitFor(() => pidsIn(probe.pids).filter(alive).length === 3, 3000, "three voices");
    probe.proc.kill(signal);
    const result = await waitExit(probe.proc);
    assert.equal(result.code, code, `expected exit ${code}, got code=${result.code} signal=${result.signal}`);
    await waitFor(() => pidsIn(probe.pids).filter(alive).length === 0, 3000, "children reaped at exit");
  });
}

test("SIGKILL leaves at most MAX_PROCS orphans — never a pile", async () => {
  const probe = startProbe({ TERM_MPC_STUCK_MS: "60000", TERM_MPC_MAX_PROCS: "4", PROBE_HITS: "10" });
  await probe.ready;
  await waitFor(() => pidsIn(probe.pids).length >= 3, 3000, "voices recorded");
  probe.proc.kill("SIGKILL");
  await waitExit(probe.proc);
  await delay(300); // survivors record their PIDs after reparenting
  const orphans = pidsIn(probe.pids).filter(alive);
  assert.ok(orphans.length <= 4, `expected at most 4 orphans, saw ${orphans.length}`);
  for (const pid of orphans) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* already gone */
    }
  }
});

test("signal cleanup defers the exit code to a second handler (the TUI's)", async () => {
  assert.ok(process.listenerCount("SIGTERM") >= 1, "audio installed signal cleanup");
  let other = 0;
  const handler = () => {
    other++;
  };
  process.on("SIGTERM", handler);
  try {
    // With two handlers the engine must not exit the process itself; the
    // other handler (in the app: tui restoring the terminal) decides.
    process.emit("SIGTERM");
    assert.equal(other, 1, "the second handler still ran");
  } finally {
    process.off("SIGTERM", handler);
  }
});

after(() => {
  stopAllChildren();
  for (const file of allPidsFiles) {
    for (const pid of pidsIn(file)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
  }
});