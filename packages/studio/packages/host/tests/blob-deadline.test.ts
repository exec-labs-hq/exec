import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { bundleHost, startChild } from "./blob-deadline-child";

it("uses one original request deadline across a real bundled file exchange and mutation", async () => {
  const root = await fs.realpath(
    await fs.mkdtemp(join(tmpdir(), "canvas-blob-deadline-")),
  );
  const runtimeDir = join(root, "runtime"),
    projectDir = join(root, "project"),
    wiringDir = join(root, "wiring"),
    blobDir = join(root, "blobs");
  let child: ReturnType<typeof startChild> | undefined;
  try {
    await bundleHost(runtimeDir);
    await Promise.all(
      [projectDir, wiringDir, blobDir].map((dir) => fs.mkdir(dir)),
    );
    const file = randomUUID();
    const target = join(blobDir, file);
    const preload = join(root, "clock.mjs");
    // A trusted test preload advances only the wall clock during this exact read.
    await fs.writeFile(
      preload,
      `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
const target = ${JSON.stringify(target)};
const open = fs.promises.open.bind(fs.promises);
const now = Date.now.bind(Date);
let offset = 0;
Date.now = () => now() + offset;
fs.promises.open = async (...args) => {
  const handle = await open(...args);
  if (String(args[0]) === target) {
    const read = handle.read.bind(handle);
    let first = true;
    handle.read = async (...args) => {
      if (first) { first = false; offset = 1000; }
      return read(...args);
    };
  }
  return handle;
};
syncBuiltinESMExports();
`,
    );
    child = startChild(blobDir, runtimeDir, preload);
    await child.ready;
    const created = await child.request("project.create", {
      projectDir,
      title: "Fixture",
    });
    const projectId = created.projectId;
    const binding = {
      projectDir,
      wiringDir,
      blobDir,
      clientId: "client-a",
      actor: "person:test",
    };
    await child.request("project.open", binding);
    const bytes = Buffer.from(
      JSON.stringify({
        projectId,
        clientId: "client-a",
        edit: { kind: "title", title: "Late title" },
      }),
    );
    await fs.writeFile(target, bytes, { mode: 0o600, flag: "wx" });
    const result = await child.message({
      t: "req",
      op: "project.edit",
      deadlineMs: 50,
      args: {
        file,
        projectId,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    });
    expect(result).toMatchObject({ ok: false, error: { code: "timeout" } });
    expect(await child.request("project.open", binding)).toMatchObject({
      title: "Fixture",
    });
    await expect(fs.lstat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await child.message({ t: "ping" })).toMatchObject({ t: "pong" });
    expect(await child.shutdown()).toBe(0);
  } finally {
    child?.kill();
    await child?.exited;
    await fs.rm(root, { recursive: true, force: true });
  }
}, 30000);
