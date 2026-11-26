import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { MotionClip, Timeline } from "exec-video/model";
import { buildTemplateOps, getTemplate } from "exec-video/templates";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

it("persists a revision-checked scene edit, keeps its source immutable, and renders the edited scene", async () => {
  const fx = await hostFixture();
  const edit = (ops: readonly unknown[]) => fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops });
  const read = async () => (await fx.call("timeline.read")) as Timeline;
  const relay = getTemplate("agent-relay")!;
  await edit(buildTemplateOps(relay));
  const original = (await read()).clips.find((clip): clip is MotionClip => clip.type === "motion" && clip.name === "Focus on a request")!;
  expect(original.scene?.layers.some((layer) => layer.name === "Review card")).toBe(true);
  const scene = original.scene!;
  const layers = scene.layers.map((layer) => layer.name === "Review card" ? { ...layer, start: 5_000 } : layer);
  const patch = { op: "set", id: original.id, patch: { params: { headline: "Decide together." }, scene: { expectedRevision: scene.revision, layers } } };
  expect(await edit([patch])).toMatchObject({ applied: 1, changed: [original.id] });

  const edited = (await read()).clips.find((clip) => clip.id === original.id);
  expect(edited).toMatchObject({ scene: { ...scene, revision: scene.revision + 1, layers }, params: { headline: "Decide together." }, source: original.source });
  expect(await edit([patch])).toMatchObject({ error: { code: "violation" } });
  expect(await edit([{ ...patch, patch: { params: { phase: "scatter" } } }])).toMatchObject({ error: { code: "invalid_op" } });
  const nudgedAnchor = layers.map((layer) => layer.kind === "element" && layer.id === "headline" ? { ...layer, y: layer.y - 10 } : layer);
  const badAnchorEdit = await edit([{ op: "set", id: original.id, patch: { scene: { expectedRevision: scene.revision + 1, layers: nudgedAnchor } } }]) as { error?: { code: string; message: string } };
  expect(badAnchorEdit.error?.code).toBe("invalid_op");
  expect(badAnchorEdit.error?.message).toContain("keyframes");
  const image = {
    kind: "image", id: "missing_image", name: "Missing", source: { hash: "c".repeat(40), ext: "png" },
    x: 0, y: 0, width: 100, height: 100, start: 0, end: 10000,
    keyframes: [{ at: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: "linear" }],
  };
  const missing = { ...patch, patch: { scene: { expectedRevision: scene.revision + 1, layers: [...layers, image] } } };
  expect(await edit([missing])).toMatchObject({ error: { code: "invalid_op", message: "Choose an image from this video's media library." } });
  expect((await read()).clips.find((clip) => clip.id === original.id)).toEqual(edited);

  await fx.call("undo.person", { clientId: "client-a" });
  expect((await read()).clips.find((clip) => clip.id === original.id)).toEqual(original);
  await fx.call("redo.person", { clientId: "client-a" });
  await fx.call("project.close", { clientId: "client-a" });
  await fx.call("project.unload");
  await fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-b", actor: "person:test",
  });
  expect((await read()).clips.find((clip) => clip.id === original.id)).toEqual(edited);

  const exported = await fx.call("timeline.export_plan", { mode: "start", quality: "draft" }) as {
    spec: { durationF: number }; capturePage: { html: string };
  };
  expect(exported.spec.durationF).toBe(480);
  expect(exported.capturePage.html).toContain("Decide together.");
  expect(exported.capturePage.html).toContain('visibility: "visible" }, 2.15)');
  const source = await readFile(join(fx.projectDir, "media", original.source.hash.slice(0, 2), `${original.source.hash}.html`), "utf8");
  expect(source).not.toContain("Decide together.");
});
