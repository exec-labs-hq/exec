import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

it("starts a prepared host without invoking the build inside its readiness budget", async () => {
  const root = await mkdtemp(join(tmpdir(), "exec-studio-launch-"));
  try {
    const scripts = join(root, "packages/host/scripts");
    await mkdir(scripts, { recursive: true });
    await mkdir(join(root, "dist"));
    const source = await readFile(new URL("../scripts/dev.mjs", import.meta.url), "utf8");
    const entry = join(scripts, "dev.mjs");
    await writeFile(entry, source);
    await writeFile(join(scripts, "bundle.mjs"), 'throw new Error("build entered the runtime launch");');
    await writeFile(join(root, "dist/host.mjs"), 'process.stdout.write(JSON.stringify({t:"ready",v:1})+"\\n");');
    const result = await promisify(execFile)(process.execPath, [entry], {
      cwd: root, timeout: 4000, maxBuffer: 65536,
    });
    expect(JSON.parse(result.stdout)).toEqual({ t: "ready", v: 1 });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
