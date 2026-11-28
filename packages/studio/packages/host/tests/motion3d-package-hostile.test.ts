import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";
import { BASE_SCENE_3D, buildMinimalGlb, stageDir, writeGlb, writeMotion } from "./motion3d-fixtures";

async function packaged3d() {
  const fx = await hostFixture(), glb = await writeGlb(fx, buildMinimalGlb());
  await writeMotion(fx, { scene3d: BASE_SCENE_3D, assets: { device: glb.hash }, place: { id: "c_3d", start: 0, dur: 120 } });
  const out = await stageDir(fx.root);
  await fx.call("project.packageVideo", out);
  return { fx, out, glb };
}

it("rejects an .exec-motion v2 package whose GLB was swapped for a hostile one of the same size", async () => {
  const { fx, out, glb } = await packaged3d();
  const file = join(out.stageDirectory, glb.rel), bytes = Buffer.from(await readFile(file));
  const patched = Buffer.from(bytes.toString("latin1").replace('"version":"2.0"', '"version":"2.1"'), "latin1");
  expect(patched.length).toBe(bytes.length);
  await writeFile(file, patched);
  await expect(fx.runtime.dispatch("editor.inspectMotionImport", { sourceDirectory: out.stageDirectory }))
    .resolves.toMatchObject({ kind: "error", message: expect.stringContaining("3D model") });
});

it("rejects an .exec-motion v2 package whose .motion3d scene is invalid", async () => {
  const { fx, out } = await packaged3d();
  const name = (await readdir(join(out.stageDirectory, "media"), { recursive: true })).find((f) => f.endsWith(".motion3d"))!;
  const file = join(out.stageDirectory, "media", name), text = await readFile(file, "utf8");
  await writeFile(file, text.replace('"fovDeg":38', '"fovDeg":-8'));
  await expect(fx.runtime.dispatch("editor.inspectMotionImport", { sourceDirectory: out.stageDirectory }))
    .resolves.toMatchObject({ kind: "error", message: expect.stringContaining("3D scene") });
});
