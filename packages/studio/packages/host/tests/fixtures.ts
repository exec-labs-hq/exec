import { mkdtemp, rm, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { HostRuntime } from "../src";
import type { HostEvent } from "../src";
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
export async function hostFixture(
  beforeOpen?: (dir: string) => Promise<void>,
) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "exec-studio-host-")),
  );
  const projectDir = join(root, "canvases", "canvas"),
    wiringDir = join(root, ".exec", "design", "canvas"),
    blobDir = join(root, "blobs");
  await Promise.all([
    mkdir(projectDir, { recursive: true }),
    mkdir(wiringDir, { recursive: true }),
    mkdir(blobDir),
  ]);
  const events: HostEvent[] = [];
  const runtime = new HostRuntime({ emit: (event) => events.push(event) });
  cleanups.push(async () => {
    await runtime.shutdown().catch(() => undefined);
    await rm(root, { recursive: true, force: true });
  });
  const created = (await runtime.dispatch("project.create", {
    projectDir,
    title: "Canvas",
  })) as { projectId: string };
  await beforeOpen?.(projectDir);
  await runtime.dispatch("project.open", {
    projectDir,
    wiringDir,
    blobDir,
    clientId: "client-a",
    actor: "person:test",
  });
  return {
    root,
    runtime,
    events,
    projectDir,
    wiringDir,
    blobDir,
    projectId: created.projectId,
    session: runtime.projects.get(created.projectId),
    call: (op: string, args: Record<string, unknown> = {}) =>
      runtime.dispatch(op, { projectId: created.projectId, ...args }),
  };
}
