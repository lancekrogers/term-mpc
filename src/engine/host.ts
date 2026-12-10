// Runs an Engine in real time for the app. By default the engine lives in a
// worker thread that writes to the sink itself; the main thread only posts
// commands and receives status (~30 Hz) and drained events.
// TERM_MPC_ENGINE=inline runs it on the main thread instead (tests, smoke,
// and the fallback when a worker cannot start).
//
// Sample buffers should be SharedArrayBuffer-backed (audiofile.ts makes them
// so): they then cross to the worker without a copy and stay usable here.
import { Worker } from "node:worker_threads";
import { envInt, trackPid, untrackPid } from "../proc.ts";
import { Engine, type EngineCommand, type EngineEvent } from "./engine.ts";
import { installFx } from "./fx/index.ts";
import { installRecorder } from "./record.ts";
import { idleStatus, Runner, type HostStatus } from "./runner.ts";
import { openSink, type SinkKind } from "./sink.ts";
import type { FromWorker, ToWorker } from "./worker.ts";

export type { HostStatus } from "./runner.ts";

export interface HostOptions {
  mode?: "worker" | "inline";
  /** auto | native | ffmpeg | null | file:<path> (default: TERM_MPC_SINK, else auto). */
  sink?: string;
  /** Target lead in frames (default: TERM_MPC_LEAD_FRAMES, else 1024). */
  lead?: number;
  /** In inline mode, render only when `render()` is called (no timer). */
  manual?: boolean;
}

const READY_TIMEOUT_MS = 15000;
const STOP_TIMEOUT_MS = 1500;

type StatusListener = (status: HostStatus) => void;
type EventListener = (events: EngineEvent[]) => void;

export class EngineHost {
  status: HostStatus;
  private statusListeners: StatusListener[] = [];
  private eventListeners: EventListener[] = [];
  private worker: Worker | null = null;
  private runner: Runner | null = null;
  private sinkPid: number | null = null;
  private closed = false;
  private stopped: Promise<void> | null = null;
  private closeSink: () => Promise<void> = () => Promise.resolve();

  readonly mode: "worker" | "inline";
  readonly sinkKind: SinkKind;
  readonly sinkError: string | null;

  private constructor(mode: "worker" | "inline", sinkKind: SinkKind, sinkError: string | null, lead: number) {
    this.mode = mode;
    this.sinkKind = sinkKind;
    this.sinkError = sinkError;
    this.status = idleStatus(sinkKind, lead);
    this.status.sinkError = sinkError;
  }

  /** True when no real sink could start (callers may fall back to afplay). */
  get silent(): boolean {
    return this.sinkKind === "none";
  }

  static async start(opts: HostOptions = {}): Promise<EngineHost> {
    const pref = opts.sink ?? process.env.TERM_MPC_SINK ?? "auto";
    const lead = opts.lead ?? envInt("TERM_MPC_LEAD_FRAMES", 1024);
    const mode = opts.mode ?? (process.env.TERM_MPC_ENGINE === "inline" ? "inline" : "worker");
    if (mode === "worker") {
      const host = await EngineHost.startWorker(pref, lead).catch(() => null);
      if (host) return host;
    }
    return EngineHost.startInline(pref, lead, opts.manual === true);
  }

  private static async startInline(pref: string, lead: number, manual: boolean): Promise<EngineHost> {
    const sink = await openSink(pref, lead);
    const host = new EngineHost("inline", sink.kind, sink.error, lead);
    const engine = new Engine();
    const fx = installFx(engine);
    installRecorder(engine).inputFx = fx.inputFx;
    host.runner = new Runner(engine, sink, lead, (status, events) => host.publish(status, events));
    host.closeSink = () => sink.close();
    if (!manual) host.runner.start();
    return host;
  }

  private static startWorker(pref: string, lead: number): Promise<EngineHost> {
    return new Promise((resolve, reject) => {
      const worker = new Worker(new URL("./worker.ts", import.meta.url), { workerData: { sink: pref, lead } });
      let host: EngineHost | null = null;
      const timer = setTimeout(() => {
        void worker.terminate();
        reject(new Error("engine worker did not start"));
      }, READY_TIMEOUT_MS);
      let resolveStopped: () => void = () => {};
      const stopped = new Promise<void>((r) => (resolveStopped = r));
      worker.on("message", (msg: FromWorker) => {
        if (msg.t === "ready") {
          clearTimeout(timer);
          host = new EngineHost("worker", msg.sink as SinkKind, msg.error, lead);
          host.worker = worker;
          host.stopped = stopped;
          if (msg.pid !== null) {
            host.sinkPid = msg.pid;
            trackPid(msg.pid);
          }
          resolve(host);
        } else if (msg.t === "status") {
          host?.publish(msg.status, msg.events);
        } else if (msg.t === "sinkExit") {
          untrackPid(msg.pid);
          if (host && host.sinkPid === msg.pid) host.sinkPid = null;
        } else if (msg.t === "stopped") {
          resolveStopped();
        }
      });
      worker.on("error", (err) => {
        clearTimeout(timer);
        if (!host) reject(err);
        resolveStopped();
      });
      worker.on("exit", () => {
        clearTimeout(timer);
        if (!host) reject(new Error("engine worker exited"));
        resolveStopped();
      });
      worker.unref();
    });
  }

  private publish(status: HostStatus, events: EngineEvent[]): void {
    this.status = status;
    for (const listener of this.statusListeners) listener(status);
    if (events.length > 0) for (const listener of this.eventListeners) listener(events);
  }

  onStatus(listener: StatusListener): void {
    this.statusListeners.push(listener);
  }
  onEvents(listener: EventListener): void {
    this.eventListeners.push(listener);
  }

  send(cmd: EngineCommand): void {
    if (this.closed) return;
    if (this.worker) {
      this.worker.postMessage({ t: "cmd", cmd } satisfies ToWorker);
      return;
    }
    // The engine keeps what it is given; a structured clone matches what the
    // worker would see and stops later edits to the caller's objects leaking in.
    this.runner?.engine.apply(structuredClone(cmd));
  }

  /** Inline only: render `frames` now and publish status synchronously. */
  render(frames: number): void {
    this.runner?.renderNow(frames);
  }

  /** Stops the engine and closes the sink; the sink process is gone after. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.runner) {
      this.runner.stop();
      await this.closeSink();
      return;
    }
    const worker = this.worker;
    if (!worker) return;
    // Hold the process open until the worker has shut its sink.
    worker.ref();
    worker.postMessage({ t: "stop" } satisfies ToWorker);
    const timeout = new Promise<void>((r) => setTimeout(r, STOP_TIMEOUT_MS));
    await Promise.race([this.stopped, timeout]);
    await worker.terminate();
    if (this.sinkPid !== null) {
      // The worker never confirmed the sink exited: kill it from here.
      try {
        process.kill(this.sinkPid, "SIGKILL");
      } catch {
        /* already gone */
      }
      untrackPid(this.sinkPid);
      this.sinkPid = null;
    }
  }
}
