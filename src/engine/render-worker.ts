// Offline render worker: renders one request and posts the result back.
import { parentPort, workerData } from "node:worker_threads";
import type { Project } from "../model.ts";
import { renderOffline, type RenderOptions } from "./render.ts";

const port = parentPort;
if (!port) throw new Error("render-worker.ts must run in a worker thread");
const { project, samples, opts } = workerData as {
  project: Project;
  samples: [string, Float32Array, Float32Array][];
  opts: RenderOptions;
};
const map = samples.map(([id, l, r]) => [id, { l, r }] as [string, { l: Float32Array; r: Float32Array }]);
const out = renderOffline(project, map, opts, (done, total) => port.postMessage({ t: "progress", done, total }));
port.postMessage({ t: "done", ...out }, [out.l.buffer as ArrayBuffer, out.r.buffer as ArrayBuffer]);
