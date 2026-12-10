// Worker entry: owns the Engine and the sink, paced by the Runner. Talks to
// the host only through messages (see host.ts for the protocol).
import { parentPort, workerData } from "node:worker_threads";
import { Engine } from "./engine.ts";
import { installFx } from "./fx/index.ts";
import { installRecorder } from "./record.ts";
import { Runner } from "./runner.ts";
import { openSink } from "./sink.ts";

export type ToWorker = { t: "cmd"; cmd: import("./engine.ts").EngineCommand } | { t: "stop" };
export type FromWorker =
  | { t: "ready"; sink: string; pid: number | null; error: string | null }
  | { t: "status"; status: import("./runner.ts").HostStatus; events: import("./engine.ts").EngineEvent[] }
  | { t: "sinkExit"; pid: number }
  | { t: "stopped" };

const port = parentPort;
if (!port) throw new Error("worker.ts must run in a worker thread");
const { sink: pref, lead } = workerData as { sink: string; lead: number };

const engine = new Engine();
const fx = installFx(engine);
installRecorder(engine).inputFx = fx.inputFx;
const sink = await openSink(pref, lead);
const post = (msg: FromWorker) => port.postMessage(msg);
if (sink.pid !== null) {
  const pid = sink.pid;
  sink.onExit(() => post({ t: "sinkExit", pid }));
}
const runner = new Runner(engine, sink, lead, (status, events) => post({ t: "status", status, events }));
post({ t: "ready", sink: sink.kind, pid: sink.pid, error: sink.error });

port.on("message", (msg: ToWorker) => {
  if (msg.t === "cmd") {
    // A bad command must not take the audio thread down with it.
    try {
      engine.apply(msg.cmd);
    } catch {}
    return;
  }
  runner.stop();
  // Wait for the sink to exit here: only this thread can reap it.
  void sink.close().then(() => {
    if (sink.pid !== null) post({ t: "sinkExit", pid: sink.pid });
    post({ t: "stopped" });
    port.close();
  });
});
runner.start();
