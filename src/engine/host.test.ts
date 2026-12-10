// Host, pacing and sink lifecycle. No test plays audio: sinks are null or
// fakes that record their pid. The real CoreAudio helper is only built and
// fed silence when TERM_MPC_TEST_NATIVE_SINK=1.
import assert from "node:assert";
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { sharedAudio } from "../audiofile.ts";
import { EngineHost, type HostStatus } from "./host.ts";
import { buildHelper } from "./sink.ts";

const dir = mkdtempSync(join(tmpdir(), "term-mpc-host-"));
const hosts: EngineHost[] = [];
after(async () => {
  for (const h of hosts) await h.close();
  for (const pid of allPids()) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      /* gone */
    }
  }
});

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(check: () => boolean, ms: number, label: string): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${label}`);
    await delay(10);
  }
}
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// A sink that records its pid, reports ready, and ignores EOF.
const pidsFile = join(dir, "pids");
const stubborn = join(dir, "stubborn-sink");
writeFileSync(stubborn, `#!/bin/sh\nprintf "%s\\n" "$$" >> "${pidsFile}"\necho "ready 512"\nexec sleep 600\n`);
chmodSync(stubborn, 0o755);
const allPids = () => (existsSync(pidsFile) ? readFileSync(pidsFile, "utf8").split("\n").filter(Boolean).map(Number) : []);

// A sink that consumes at a fixed rate and reports like the helper does.
const pacer = join(dir, "pacer.mjs");
writeFileSync(
  pacer,
  `const rate = Number(process.env.FAKE_RATE);
const t0 = performance.now();
let got = 0;
process.stdout.write("ready 0\\n");
process.stdin.on("data", (d) => (got += d.length));
process.stdin.on("end", () => process.exit(0));
setInterval(() => {
  const c = Math.min(Math.floor(got / 4), Math.floor(((performance.now() - t0) * rate) / 1000));
  process.stdout.write(c + "\\n");
}, 5);
`,
);
const pacerBin = join(dir, "pacer-sink");
writeFileSync(pacerBin, `#!/bin/sh\nexec "${process.execPath}" "${pacer}"\n`);
chmodSync(pacerBin, 0o755);

function loadTone(host: EngineHost): void {
  const a = sharedAudio(44100);
  for (let i = 0; i < a.frames; i++) a.l[i] = a.r[i] = 0.5 * Math.sin((2 * Math.PI * 441 * i) / 44100);
  host.send({ type: "loadSample", id: "t", l: a.l, r: a.r });
  host.send({ type: "setPad", pad: 37, params: { sample: "t" } });
  host.send({ type: "padDown", pad: 37, vel: 127 });
}

test("inline host round trip with the null sink (manual render)", async () => {
  const host = await EngineHost.start({ mode: "inline", sink: "null", manual: true });
  hosts.push(host);
  let seen: HostStatus | null = null;
  host.onStatus((s) => (seen = s));
  loadTone(host);
  host.render(4410);
  assert.equal(host.mode, "inline");
  assert.equal(host.sinkKind, "null");
  assert.equal(host.silent, false);
  assert.ok(seen, "status listener called");
  assert.equal(host.status.voices, 1);
  assert.deepEqual(host.status.activePads, [0, 1 << 5, 0, 0]);
  assert.ok(host.status.peakL > 0.4);
  assert.equal(host.status.frame, 4410);
  await host.close();
});

test("inline host runs on its own clock", async () => {
  const host = await EngineHost.start({ mode: "inline", sink: "null" });
  hosts.push(host);
  loadTone(host);
  await until(() => host.status.frame > 8000 && host.status.voices === 1, 2000, "inline engine advancing");
  await host.close();
});

test("worker host round trip: commands in, status out", async () => {
  const host = await EngineHost.start({ mode: "worker", sink: "null" });
  hosts.push(host);
  assert.equal(host.mode, "worker");
  loadTone(host);
  await until(() => host.status.voices === 1 && host.status.activePads[1] === 1 << 5, 3000, "worker status");
  const before = Date.now();
  await host.close();
  assert.ok(Date.now() - before < 1500, "close is prompt");
});

test("pacing follows the sink's consumed reports and holds the lead", async () => {
  process.env.TERM_MPC_SINK_BIN = pacerBin;
  process.env.FAKE_RATE = "30000"; // not the wall clock's 44100: pacing must follow the sink
  try {
    const host = await EngineHost.start({ mode: "worker", sink: "native", lead: 1024 });
    hosts.push(host);
    assert.equal(host.sinkKind, "native");
    const leads: number[] = [];
    const t0 = Date.now();
    host.onStatus((s) => {
      if (Date.now() - t0 > 300) leads.push(s.lead);
    });
    const startFrame = host.status.frame;
    await delay(3000);
    const elapsed = (Date.now() - t0) / 1000;
    const rendered = host.status.frame - startFrame;
    await host.close();
    assert.ok(leads.length > 50, `status at ~30 Hz (${leads.length})`);
    const min = Math.min(...leads);
    const max = Math.max(...leads);
    assert.ok(min >= 512 && max <= 2048, `lead ${min}..${max} within 0.5x-2x of 1024`);
    const rate = rendered / elapsed;
    assert.ok(Math.abs(rate - 30000) / 30000 < 0.08, `engine ran at ${Math.round(rate)} frames/s, the sink's rate`);
  } finally {
    delete process.env.TERM_MPC_SINK_BIN;
    delete process.env.FAKE_RATE;
  }
});

test("close() leaves no sink process, even one that ignores EOF", async () => {
  process.env.TERM_MPC_SINK_BIN = stubborn;
  try {
    for (const mode of ["worker", "inline"] as const) {
      const before = allPids().length;
      const host = await EngineHost.start({ mode, sink: "native" });
      hosts.push(host);
      assert.equal(host.sinkKind, "native", mode);
      await until(() => allPids().length > before, 2000, "sink pid recorded");
      const pid = allPids().at(-1) as number;
      assert.ok(alive(pid));
      await host.close();
      await until(() => !alive(pid), 2000, `${mode}: sink reaped`);
    }
  } finally {
    delete process.env.TERM_MPC_SINK_BIN;
  }
});

test("a sink that cannot start falls to a silent null sink, never another device", async () => {
  for (const bin of [join(dir, "missing"), "/usr/bin/false"]) {
    process.env.TERM_MPC_SINK_BIN = bin;
    const host = await EngineHost.start({ mode: "inline", sink: "native", manual: true });
    hosts.push(host);
    assert.equal(host.sinkKind, "none", bin);
    assert.equal(host.silent, true);
    assert.ok(host.sinkError);
    await host.close();
  }
  delete process.env.TERM_MPC_SINK_BIN;
});

function waitExit(child: ChildProcess): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode);
  return new Promise((r) => child.once("exit", (code) => r(code)));
}

for (const [signal, code] of [
  ["SIGTERM", 143],
  ["SIGINT", 130],
] as const) {
  test(`${signal} reaps the worker's sink and exits ${code}`, async () => {
    const probe = join(dir, `probe-${signal}.mts`);
    const hostUrl = new URL("./host.ts", import.meta.url).href;
    writeFileSync(
      probe,
      `const { EngineHost } = await import(${JSON.stringify(hostUrl)});\n` +
        `const host = await EngineHost.start({ mode: "worker", sink: "native" });\n` +
        `console.log("READY " + host.sinkKind);\n` +
        `setInterval(() => {}, 1000);\n`,
    );
    const before = allPids().length;
    const child = spawn(process.execPath, [probe], {
      env: { ...process.env, TERM_MPC_SINK_BIN: stubborn },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout?.on("data", (d) => (out += String(d)));
    await until(() => out.includes("READY"), 5000, "probe ready");
    assert.ok(out.includes("READY native"), out);
    await until(() => allPids().length > before, 2000, "sink started");
    const pid = allPids().at(-1) as number;
    child.kill(signal);
    assert.equal(await waitExit(child), code);
    await until(() => !alive(pid), 2000, "sink reaped");
  });
}

test("the CoreAudio helper builds once and exits within 1 s of EOF", { skip: process.env.TERM_MPC_TEST_NATIVE_SINK !== "1" }, async () => {
  process.env.TERM_MPC_CACHE_DIR = join(dir, "cache");
  try {
    const built = buildHelper();
    assert.ok("bin" in built, "error" in built ? built.error : "");
    const mtime = statSync(built.bin).mtimeMs;
    const again = buildHelper();
    assert.ok("bin" in again && again.bin === built.bin && statSync(again.bin).mtimeMs === mtime, "reused by hash");
    const child = spawn(built.bin, [], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    child.stdout?.on("data", (d) => (out += String(d)));
    await until(() => /^ready \d+/.test(out), 3000, "ready line");
    child.stdin?.write(Buffer.alloc(44100 * 4 * 0.25)); // 250 ms of silence
    await delay(100);
    const closedAt = Date.now();
    child.stdin?.end();
    const code = await waitExit(child);
    const took = Date.now() - closedAt;
    assert.equal(code, 0);
    assert.ok(took < 1000, `exited ${took} ms after EOF`);
    assert.ok(/\n\d+\n/.test(out), `consumed counts reported: ${JSON.stringify(out.slice(0, 80))}`);
  } finally {
    delete process.env.TERM_MPC_CACHE_DIR;
  }
});
