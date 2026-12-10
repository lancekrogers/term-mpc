// For tests that load UI modules: every path the app writes points into a
// fresh temp folder (the config file too), audio goes to the null sink and no
// input device is opened. Import it before any UI module (load those with `import()`).
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const TEST_ROOT = mkdtempSync(join(tmpdir(), "term-mpc-ui-"));

Object.assign(process.env, {
  TERM_MPC_STATE: join(TEST_ROOT, "state.json"),
  TERM_MPC_RECORD_DIR: join(TEST_ROOT, "recordings"),
  TERM_MPC_PROJECTS_DIR: join(TEST_ROOT, "projects"),
  TERM_MPC_SAMPLES_DIR: join(TEST_ROOT, "samples"),
  TERM_MPC_SINK: "null",
  XDG_CONFIG_HOME: join(TEST_ROOT, "config"),
  XDG_DATA_HOME: join(TEST_ROOT, "data"),
  TERM_MPC_SMOKE: "1",
});
