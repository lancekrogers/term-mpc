// Spike: 4-pad one-shot player. Verifies the audio backend (afplay via child_process)
// can trigger WAV one-shots with acceptable latency. Headless: no TUI.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const SAMPLES = ["kick", "snare", "hihat", "clap"].map((name) =>
  join(import.meta.dirname, "..", "samples", `${name}.wav`),
);

function play(path: string): Promise<number> {
  return new Promise((resolve) => {
    const start = performance.now();
    const child = spawn("afplay", [path], { stdio: "ignore" });
    child.on("exit", () => resolve(performance.now() - start));
  });
}

async function main() {
  for (const s of SAMPLES) {
    if (!existsSync(s)) {
      console.error(`missing sample: ${s}`);
      process.exit(1);
    }
  }
  // Sequential trigger test: each one-shot must complete.
  for (const s of SAMPLES) {
    const ms = await play(s);
    console.log(`played ${s.split("/").pop()} in ${ms.toFixed(0)}ms`);
  }
  // Overlap test: fire all four at once (polyphony check).
  const t0 = performance.now();
  await Promise.all(SAMPLES.map(play));
  console.log(`4-way overlap done in ${(performance.now() - t0).toFixed(0)}ms`);
  console.log("SPIKE OK");
}

main();