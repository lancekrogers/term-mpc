import { appConfig } from "../config.ts";
import { EngineLink } from "../link.ts";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

export const SAMPLE_DIR = join(import.meta.dirname, "..", "..", "samples");
export const PROJECT_ROOT = join(import.meta.dirname, "..", "..");
/** Takes and imports: the current project's samples/, or the recordings folder when no project folder is in use. */
export let RECORD_DIR = appConfig().recordingsDir.value;
/** New recordings follow the current project's folder unless TERM_MPC_RECORD_DIR names one. */
export function setRecordDir(dir: string): void {
  if (!process.env.TERM_MPC_RECORD_DIR) RECORD_DIR = dir;
}
/** Song and sequence exports: the exportDir setting, else where the takes go. */
export function exportDir(): string {
  return appConfig().exportDir.value ?? RECORD_DIR;
}
const within = (rel: string) => rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);

/** How a file is written in a project's library: relative to the app root inside it, else absolute. */
export function libraryPath(path: string): string {
  const rel = relative(PROJECT_ROOT, resolve(PROJECT_ROOT, path));
  return within(rel) ? rel : resolve(PROJECT_ROOT, path);
}

/** A file as the status line names it: relative inside the app, ~/… inside the home folder, else absolute. */
export function shownPath(path: string): string {
  const abs = resolve(PROJECT_ROOT, path);
  const rel = relative(PROJECT_ROOT, abs);
  if (within(rel)) return rel;
  const home = relative(homedir(), abs);
  return within(home) ? `~/${home}` : abs;
}
export const SAMPLE_FILES = ["kick.wav", "snare.wav", "hihat.wav", "clap.wav"];
export const TICK_PATH = join(SAMPLE_DIR, "tick.wav");
export const SMOKE = process.env.TERM_MPC_SMOKE === "1";
export const rt: {
  appRef: { redraw: () => void; exit: (code?: number) => void } | null;
  backend: { afplay: boolean; ffmpeg: boolean; player: string; hint: string };
} = { appRef: null, backend: { afplay: true, ffmpeg: true, player: "afplay", hint: "" } };

export const link = new EngineLink({ root: PROJECT_ROOT, onChange: () => rt.appRef?.redraw() });
