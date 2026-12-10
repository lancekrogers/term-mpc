import { EngineLink } from "../link.ts";
import { join } from "node:path";

export const SAMPLE_DIR = join(import.meta.dirname, "..", "..", "samples");
export const PROJECT_ROOT = join(import.meta.dirname, "..", "..");
export let RECORD_DIR = process.env.TERM_MPC_RECORD_DIR ?? join(PROJECT_ROOT, "recordings");
/** New recordings follow the current project's folder unless TERM_MPC_RECORD_DIR names one. */
export function setRecordDir(dir: string): void {
  if (!process.env.TERM_MPC_RECORD_DIR) RECORD_DIR = dir;
}
export const STATE_PATH = process.env.TERM_MPC_STATE ?? join(PROJECT_ROOT, "state.json");
export const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
export const TICK_PATH = join(SAMPLE_DIR, "tick.wav");
export const SMOKE = process.env.TERM_MPC_SMOKE === "1";
export const rt: {
  appRef: { redraw: () => void; exit: (code?: number) => void } | null;
  backend: { afplay: boolean; ffmpeg: boolean };
} = { appRef: null, backend: { afplay: true, ffmpeg: true } };

export const link = new EngineLink({ root: PROJECT_ROOT, onChange: () => rt.appRef?.redraw() });
