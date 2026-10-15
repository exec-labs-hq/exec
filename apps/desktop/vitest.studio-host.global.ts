// Vitest globalSetup (contracts 11.10.1): builds the bundled Studio host ONCE per run with the existing
// `bundle.mjs --out-dir <absolute>` into an owned temporary directory and provides it as `studioHostDir`.
// Bounds: 60 s process timeout (SIGKILL), 1 MiB captured output. Teardown removes ONLY the directory created here.
// It never writes packages/studio/dist and is never invoked through the copied relative `bundleHost` function.
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";

const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const studio = join(repositoryRoot, "packages/studio");
const BUILD_TIMEOUT_MS = 60_000;
const OUTPUT_LIMIT_BYTES = 1024 * 1024;

export default async function setup(project: TestProject) {
  const output = await realpath(await mkdtemp(join(tmpdir(), "exec-studio-ui-host-bundle-")));
  try {
    await promisify(execFile)(process.execPath, [join(studio, "packages/host/scripts/bundle.mjs"), "--out-dir", output], {
      cwd: studio, timeout: BUILD_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: OUTPUT_LIMIT_BYTES,
    });
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
  project.provide("studioHostDir", output);
  return async () => { await rm(output, { recursive: true, force: true }); };
}
