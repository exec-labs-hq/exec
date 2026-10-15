import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const studio = fileURLToPath(new URL("../../../", import.meta.url));
const bundleScript = join(studio, "packages/host/scripts/bundle.mjs");
const execute = (args: string[]) =>
  promisify(execFile)(process.execPath, [bundleScript, ...args], {
    cwd: studio,
    timeout: 30000,
    maxBuffer: 1024 * 1024,
  });

it("writes the complete runtime only to an explicit private output directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "exec-studio-output-"));
  const output = join(root, "private runtime");
  try {
    await execute(["--out-dir", output]);
    for (const file of ["host.mjs", "realm.js", "fonts/Inter-Regular.ttf"]) {
      expect((await stat(join(output, file))).size).toBeGreaterThan(100);
    }
    expect(
      (
        await stat(
          join(output, "node_modules/canvaskit-wasm/bin/full/canvaskit.wasm"),
        )
      ).size,
    ).toBeGreaterThan(1024);
    expect(
      JSON.parse(await readFile(join(output, "package.json"), "utf8")),
    ).toEqual({
      type: "module",
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}, 30000);

it.each([
  ["--out-dir"],
  ["--out-dir", "relative/output"],
  ["--unknown"],
  ["--out-dir", ""],
  ["--out-dir", "/tmp/exec-studio-unused", "extra"],
])(
  "refuses malformed CLI arguments before starting a build: %j",
  async (...args) => {
    await expect(execute(args)).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Usage: bundle.mjs"),
    });
  },
);
