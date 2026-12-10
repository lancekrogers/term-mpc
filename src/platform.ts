// What differs between macOS and Linux in the app: where data, the config
// file and the cache live, which output sinks are tried, which one-shot player
// the fallback uses, and how input devices are captured. (The install scripts
// name the same folders in .justfiles/scripts/platform.sh.) Everything here is a pure function of the
// platform, the environment and the home folder, so tests can ask for either
// side.
//
// TERM_MPC_PLATFORM (darwin | linux) overrides process.platform; it reaches
// the engine's worker thread and child processes, which a parameter cannot.
import { accessSync, constants } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";

export type Os = "mac" | "linux";
type Env = Record<string, string | undefined>;

export function osOf(platform: string = process.env.TERM_MPC_PLATFORM ?? process.platform): Os {
  return platform === "darwin" ? "mac" : "linux";
}

/** An XDG base directory: only absolute values count (XDG Base Directory spec). */
function xdg(env: Env, name: string, fallback: string): string {
  const value = env[name];
  return value && isAbsolute(value) ? value : fallback;
}

/** Where the compiled output helper is kept. */
export function cacheDir(os: Os = osOf(), env: Env = process.env, home = homedir()): string {
  if (env.TERM_MPC_CACHE_DIR) return env.TERM_MPC_CACHE_DIR;
  if (os === "mac") return join(home, "Library", "Caches", "term-mpc");
  return join(xdg(env, "XDG_CACHE_HOME", join(home, ".cache")), "term-mpc");
}

/** Per-user data: projects and takes. The installer's launcher used the same folders. */
export function dataDir(os: Os = osOf(), env: Env = process.env, home = homedir()): string {
  if (os === "mac") return join(home, "Library", "Application Support", "term-mpc");
  return join(xdg(env, "XDG_DATA_HOME", join(home, ".local", "share")), "term-mpc-data");
}

/** The config file, on both platforms under XDG_CONFIG_HOME or ~/.config. */
export function configFile(env: Env = process.env, home = homedir()): string {
  return join(xdg(env, "XDG_CONFIG_HOME", join(home, ".config")), "term-mpc", "config.json");
}

/** The first `name` on PATH that is executable, or null. A name with a slash is checked as given. */
export function findBin(name: string, env: Env = process.env): string | null {
  const candidates = name.includes("/") ? [name] : (env.PATH ?? "").split(delimiter).filter(Boolean).map((d) => join(d, name));
  for (const path of candidates) {
    try {
      accessSync(path, constants.X_OK);
      return path;
    } catch {
      /* next */
    }
  }
  return null;
}

/** Output sinks `auto` tries, in order. */
export function autoSinks(os: Os = osOf()): string[] {
  return os === "mac" ? ["native", "ffmpeg"] : ["pw-cat", "pacat", "paplay", "ffmpeg-pulse", "ffmpeg-alsa", "aplay"];
}

/** What `ffmpeg` names: the platform's ffmpeg outputs, in order. */
export function ffmpegSinks(os: Os = osOf()): string[] {
  return os === "mac" ? ["ffmpeg"] : ["ffmpeg-pulse", "ffmpeg-alsa"];
}

/** A player for one file per hit, used when no sink opens. */
export interface Player {
  name: string;
  bin: string;
  /** argv for one file at a linear volume (1 = unity). */
  args(path: string, volume: number): string[];
  /** afplay alone can cut (-t) and change rate (-r); the others play the file as is. */
  full: boolean;
}

const PLAYERS: Record<string, (bin: string) => Player> = {
  afplay: (bin) => ({
    name: "afplay",
    bin,
    full: true,
    args: (path, volume) => [...(Math.abs(volume - 1) > 0.01 ? ["-v", Math.max(0, volume).toFixed(2)] : []), path],
  }),
  "pw-cat": (bin) => ({
    name: "pw-cat",
    bin,
    full: false,
    args: (path, volume) => ["-p", `--volume=${Math.max(0, volume).toFixed(3)}`, path],
  }),
  paplay: (bin) => ({
    name: "paplay",
    bin,
    full: false,
    args: (path, volume) => [`--volume=${Math.round(Math.min(1, Math.max(0, volume)) * 65536)}`, path],
  }),
  aplay: (bin) => ({ name: "aplay", bin, full: false, args: (path) => ["-q", path] }),
};

/**
 * The fallback player: TERM_MPC_AFPLAY when set (any platform), else afplay
 * on macOS, else the first of afplay (a compatible command on PATH), pw-cat,
 * paplay, aplay. Null when none.
 */
export function oneShotPlayer(os: Os = osOf(), env: Env = process.env): Player | null {
  if (env.TERM_MPC_AFPLAY) return PLAYERS.afplay(env.TERM_MPC_AFPLAY);
  if (os === "mac") return PLAYERS.afplay("afplay");
  for (const name of ["afplay", "pw-cat", "paplay", "aplay"]) {
    const bin = findBin(name, env);
    if (bin) return PLAYERS[name](bin);
  }
  return null;
}

/** What to install when nothing can play, for the status line. */
export function playerHint(os: Os = osOf()): string {
  return os === "mac" ? "afplay not found" : "no player found (install pipewire, pulseaudio-utils or alsa-utils)";
}

/** ffmpeg input arguments that open capture device `device`. */
export function captureInput(device: string | number, os: Os = osOf()): string[] {
  return os === "mac" ? ["-f", "avfoundation", "-i", `:${device}`] : ["-f", "pulse", "-i", String(device)];
}
