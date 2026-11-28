import { access } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { MotionClip } from "exec-video/model";
import { planMotion3DSweep, removeMotion3DBlobs } from "../src/ops/motion3d-blob-sweep";
import { hostFixture } from "./fixtures";
import { BASE_SCENE_3D, buildMinimalGlb, readMotion3D, writeGlb, writeMotion } from "./motion3d-fixtures";

const exists = (path: string) => access(path).then(() => true, () => false);
const blobPath = (dir: string, hash: string) => join(dir, "media", hash.slice(0, 2), `${hash}.motion3d`);

it("sweeps superseded scene blobs outside the undo window and never the live or recent ones", async () => {
  const fx = await hostFixture(), glb = await writeGlb(fx, buildMinimalGlb());
  const first = await writeMotion<{ clip: MotionClip; source_hash: string }>(fx, { scene3d: BASE_SCENE_3D, assets: { device: glb.hash }, place: { id: "c1", start: 0, dur: 120 } });
  const hashes = [first.source_hash];
  for (const fov of [40, 45, 50, 55]) {
    const read = await readMotion3D(fx, "c1");
    const patched = (await fx.call("motion3d.patch", {
      clientId: "client-a", actor: "person:test", clipId: "c1", expectedVersion: read.motion.version, ops: [{ op: "set_camera", patch: { fovDeg: fov } }],
    })) as { sourceHash: string };
    hashes.push(patched.sourceHash);
  }
  expect(new Set(hashes).size).toBe(5);
  const live = hashes.at(-1)!, session = fx.session!;
  expect(planMotion3DSweep(session, 5)).toEqual([]);
  const stale = planMotion3DSweep(session, 2);
  expect(stale).toEqual(hashes.slice(0, 3));
  await removeMotion3DBlobs(fx.projectDir, stale);
  for (const hash of stale) expect(await exists(blobPath(fx.projectDir, hash))).toBe(false);
  for (const hash of hashes.slice(3)) expect(await exists(blobPath(fx.projectDir, hash))).toBe(true);
  expect(planMotion3DSweep(session, 0)).toEqual([hashes[3]]);
  expect(await exists(blobPath(fx.projectDir, live))).toBe(true);
});
