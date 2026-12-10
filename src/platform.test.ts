// Platform choices for both sides, decided on this machine by passing the
// platform, environment and home folder in. Fake players on a private PATH.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { autoSinks, cacheDir, captureInput, ffmpegSinks, findBin, oneShotPlayer, osOf, playerHint } from "./platform.ts";

const HOME = "/home/pat";
const dir = mkdtempSync(join(tmpdir(), "term-mpc-platform-"));

/** A PATH folder holding executable stubs with these names. */
function fakeBins(sub: string, names: string[]): string {
  const bin = join(dir, sub);
  mkdirSync(bin, { recursive: true });
  for (const name of names) {
    writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(bin, name), 0o755);
  }
  return bin;
}

describe("platform", () => {
  test("darwin is mac; linux and anything else take the Linux side", () => {
    assert.equal(osOf("darwin"), "mac");
    assert.equal(osOf("linux"), "linux");
    assert.equal(osOf("freebsd"), "linux");
  });

  test("cache: ~/Library/Caches on macOS, XDG_CACHE_HOME or ~/.cache on Linux, TERM_MPC_CACHE_DIR first", () => {
    assert.equal(cacheDir("mac", {}, HOME), "/home/pat/Library/Caches/term-mpc");
    assert.equal(cacheDir("mac", { XDG_CACHE_HOME: "/x" }, HOME), "/home/pat/Library/Caches/term-mpc");
    assert.equal(cacheDir("linux", {}, HOME), "/home/pat/.cache/term-mpc");
    assert.equal(cacheDir("linux", { XDG_CACHE_HOME: "/var/cache/pat" }, HOME), "/var/cache/pat/term-mpc");
    assert.equal(cacheDir("linux", { XDG_CACHE_HOME: "relative/cache" }, HOME), "/home/pat/.cache/term-mpc", "relative XDG paths are ignored");
    assert.equal(cacheDir("linux", { XDG_CACHE_HOME: "" }, HOME), "/home/pat/.cache/term-mpc");
    assert.equal(cacheDir("linux", { TERM_MPC_CACHE_DIR: "/c", XDG_CACHE_HOME: "/x" }, HOME), "/c");
    assert.equal(cacheDir("mac", { TERM_MPC_CACHE_DIR: "/c" }, HOME), "/c");
  });

  test("sink order: native then ffmpeg on macOS; PipeWire, Pulse, ffmpeg, ALSA on Linux", () => {
    assert.deepEqual(autoSinks("mac"), ["native", "ffmpeg"]);
    assert.deepEqual(autoSinks("linux"), ["pw-cat", "pacat", "paplay", "ffmpeg-pulse", "ffmpeg-alsa", "aplay"]);
    assert.deepEqual(ffmpegSinks("mac"), ["ffmpeg"]);
    assert.deepEqual(ffmpegSinks("linux"), ["ffmpeg-pulse", "ffmpeg-alsa"]);
  });

  test("findBin searches PATH for executables only", () => {
    const bin = fakeBins("find", ["pw-cat"]);
    writeFileSync(join(bin, "not-exec"), "");
    assert.equal(findBin("pw-cat", { PATH: `/nonexistent:${bin}` }), join(bin, "pw-cat"));
    assert.equal(findBin("not-exec", { PATH: bin }), null);
    assert.equal(findBin("aplay", { PATH: bin }), null);
    assert.equal(findBin(join(bin, "pw-cat"), { PATH: "" }), join(bin, "pw-cat"));
  });

  test("the fallback player: afplay on macOS; on Linux an afplay on PATH, else pw-cat, paplay, aplay", () => {
    assert.equal(oneShotPlayer("mac", { PATH: "" })?.bin, "afplay");
    assert.equal(oneShotPlayer("linux", { PATH: "", TERM_MPC_AFPLAY: "/fake/afplay" })?.name, "afplay", "the override works anywhere");
    const shim = fakeBins("shim", ["afplay", "pw-cat", "paplay", "aplay"]);
    assert.equal(oneShotPlayer("linux", { PATH: shim })?.bin, join(shim, "afplay"), "an afplay-compatible command keeps working");
    assert.equal(oneShotPlayer("linux", { PATH: shim })?.full, true);
    const all = fakeBins("all", ["pw-cat", "paplay", "aplay"]);
    const two = fakeBins("two", ["paplay", "aplay"]);
    const one = fakeBins("one", ["aplay"]);
    assert.equal(oneShotPlayer("linux", { PATH: all })?.bin, join(all, "pw-cat"));
    assert.equal(oneShotPlayer("linux", { PATH: two })?.bin, join(two, "paplay"));
    assert.equal(oneShotPlayer("linux", { PATH: one })?.bin, join(one, "aplay"));
    assert.equal(oneShotPlayer("linux", { PATH: join(dir, "empty") }), null);
    assert.match(playerHint("linux"), /pipewire.*pulseaudio-utils.*alsa-utils/);
    assert.equal(playerHint("mac"), "afplay not found");
  });

  test("player argv: afplay -v, pw-cat --volume float, paplay --volume 0..65536, aplay plain", () => {
    const all = fakeBins("argv", ["pw-cat", "paplay", "aplay"]);
    const afplay = oneShotPlayer("mac", {})!;
    assert.deepEqual(afplay.args("/s/k.wav", 1), ["/s/k.wav"]);
    assert.deepEqual(afplay.args("/s/k.wav", 0.5), ["-v", "0.50", "/s/k.wav"]);
    assert.equal(afplay.full, true);
    const pw = oneShotPlayer("linux", { PATH: all })!;
    assert.deepEqual(pw.args("/s/k.wav", 0.5), ["-p", "--volume=0.500", "/s/k.wav"]);
    assert.equal(pw.full, false);
    const pa = oneShotPlayer("linux", { PATH: fakeBins("pa", ["paplay"]) })!;
    assert.deepEqual(pa.args("/s/k.wav", 0.5), ["--volume=32768", "/s/k.wav"]);
    assert.deepEqual(pa.args("/s/k.wav", 3), ["--volume=65536", "/s/k.wav"], "paplay caps at 100%");
    const ap = oneShotPlayer("linux", { PATH: fakeBins("ap", ["aplay"]) })!;
    assert.deepEqual(ap.args("/s/k.wav", 0.5), ["-q", "/s/k.wav"]);
  });

  test("capture input: avfoundation by index on macOS, pulse by source name on Linux", () => {
    assert.deepEqual(captureInput(3, "mac"), ["-f", "avfoundation", "-i", ":3"]);
    assert.deepEqual(captureInput("alsa_input.usb-mic.analog-stereo", "linux"), ["-f", "pulse", "-i", "alsa_input.usb-mic.analog-stereo"]);
  });
});
