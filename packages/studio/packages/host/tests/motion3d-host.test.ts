import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import type { MotionClip, SourceRef, Timeline } from "exec-video/model";
import { expect, it } from "vitest";
import { HostError } from "../src";
import { hostFixture } from "./fixtures";
import { BASE_SCENE_3D, buildMinimalGlb, editTl, readMotion3D, registerAudio, SIMPLE_2D_HTML, stageDir, writeGlb, writeMotion } from "./motion3d-fixtures";

it("writes .motion3d with .glb asset and schema: 3, reads 3D source metadata, and rejects corrupt .glb or invalid Scene3D", async () => {
  const fx = await hostFixture();
  expect(fx.session!.project.meta.get("schema")).toBe(1);

  const corruptGlb = await writeGlb(fx, Buffer.from("corrupt-not-a-gltf-v2-binary-file"));
  const badGlbRes = await writeMotion<{ clip?: unknown; findings: Array<{ level: string; code: string }> }>(fx, {
    scene3d: BASE_SCENE_3D, assets: { device: corruptGlb.hash }, place: { start: 0, dur: 120 },
  });
  expect(badGlbRes.clip).toBeUndefined();
  expect(badGlbRes.findings).toEqual([expect.objectContaining({ level: "error", code: "glb_magic" })]);

  const validGlb = await writeGlb(fx, buildMinimalGlb());
  const badSceneRes = await writeMotion<{ clip?: unknown; findings: Array<{ level: string; code: string }> }>(fx, {
    scene3d: { ...BASE_SCENE_3D, camera: { ...BASE_SCENE_3D.camera, fovDeg: 500 } }, assets: { device: validGlb.hash }, place: { start: 0, dur: 120 },
  });
  expect(badSceneRes.clip).toBeUndefined();
  expect(badSceneRes.findings.some((f) => f.level === "error" && f.code === "range")).toBe(true);
  expect(fx.session!.project.meta.get("schema")).toBe(1);

  const created = await writeMotion<{ clip: MotionClip; version: string; source_hash: string; findings: Array<{ level: string }> }>(fx, {
    scene3d: BASE_SCENE_3D, assets: { device: validGlb.hash }, place: { id: "c3d", start: 0, dur: 120 }, name: "Device Orbit",
  });
  expect(fx.session!.project.meta.get("schema")).toBe(3);
  expect(created.findings.filter((f) => f.level === "error")).toEqual([]);
  expect(created.clip.source).toMatchObject({ hash: created.source_hash, ext: "motion3d" });
  expect(created.clip.assets.device).toEqual({ hash: validGlb.hash, ext: "glb", bytes: validGlb.bytes });
  expect(created.clip.beats).toEqual([
    { id: "cue-reveal", label: "Reveal", startMs: 1000, durationMs: 2000 },
    { id: "cue-settle", label: "Settle", startMs: 3000, durationMs: 1000 },
  ]);
  const diskBytes = await readFile(join(fx.projectDir, "media", created.source_hash.slice(0, 2), `${created.source_hash}.motion3d`));
  expect(computeImageHash(diskBytes)).toBe(created.source_hash);

  expect((await readMotion3D(fx, "c3d")).motion).toMatchObject({
    clip: "c3d", kind: "motion3d", renderer_abi: "motion3d-v1", version: created.version,
    source_hash: created.source_hash, assets: { device: { hash: validGlb.hash, ext: "glb", bytes: validGlb.bytes } },
    cues: BASE_SCENE_3D.cues, audio_binding: null,
    scene3d: expect.objectContaining({ version: 1, rendererAbi: "motion3d-v1", durationMs: 4000 }),
  });
});

it("patches .motion3d, detects expectedVersion conflicts, propagates sharedScope: 'all' across split/duplicated clips, and undoes/redoes", async () => {
  const fx = await hostFixture(), glb = await writeGlb(fx, buildMinimalGlb());
  const seed = await writeMotion<{ clip: MotionClip; source_hash: string }>(fx, {
    scene3d: BASE_SCENE_3D, assets: { device: glb.hash }, place: { id: "seed3d", start: 0, dur: 120 },
  });
  const setup = await editTl<{ created: string[] }>(fx, [
    { op: "remove", id: "seed3d" },
    { op: "place", track: seed.clip.track, start: 0, clip: {
      id: "c1", type: "motion", name: "Orbit", blockId: null, source: seed.clip.source, revision: 1, dur: 120,
      scope: "full", paramDefs: seed.clip.paramDefs, params: seed.clip.params, assets: seed.clip.assets,
      sourceDurationMs: 4000, beats: seed.clip.beats, sourceGroupId: "grp_orbit",
    } },
    { op: "split", id: "c1", at: 60, right_id: "c2" },
    { op: "duplicate", id: "c1", start: 120 },
  ]);
  const dupId = setup.created[setup.created.length - 1]!;
  const initialRead = await readMotion3D(fx, "c1");
  expect(initialRead.motion.shared_clip_ids).toEqual(["c1", "c2", dupId].sort());

  const conflictErr = await fx.call("motion3d.patch", {
    clientId: "client-a", actor: "person:test", clipId: "c1", expectedVersion: "mv1:0000000000000000",
    ops: [{ op: "set_camera", patch: { fovDeg: 52 } }],
  }).catch((err: unknown) => err);
  expect(conflictErr).toBeInstanceOf(HostError);
  expect(conflictErr).toMatchObject({ code: "conflict" });

  const patched = (await fx.call("motion3d.patch", {
    clientId: "client-a", actor: "person:test", clipId: "c1", expectedVersion: initialRead.motion.version, sharedScope: "all",
    ops: [
      { op: "set_camera", patch: { fovDeg: 52 } },
      { op: "set_material", materialId: "mat-accent", patch: { roughness: 0.42, color: "#f97316" } },
      { op: "upsert_keyframe", channelId: "ch-cam-fov", targetKind: "camera", targetId: "camera", property: "fovDeg", at: 5000, ease: "ease-in-out", value: 48 },
    ],
  })) as { sourceHash: string; revision: number; affectedClips: string[] };
  expect(patched.sourceHash).not.toBe(seed.source_hash);
  expect(patched.revision).toBe(2);
  expect([...patched.affectedClips].sort()).toEqual(["c1", "c2", dupId].sort());
  const rev2Disk = await readFile(join(fx.projectDir, "media", patched.sourceHash.slice(0, 2), `${patched.sourceHash}.motion3d`));
  expect(computeImageHash(rev2Disk)).toBe(patched.sourceHash);

  const tlPatched = (await fx.call("timeline.read")) as Timeline;
  for (const id of ["c1", "c2", dupId]) {
    expect(tlPatched.clips.find((x): x is MotionClip => x.id === id)).toMatchObject({ source: { hash: patched.sourceHash }, revision: 2 });
  }
  expect((tlPatched.clips.find((x) => x.id === "c2") as MotionClip).inMs).toBe(2000);
  const rev2Read = await readMotion3D(fx, "c1");
  expect(rev2Read.motion.scene3d.camera.fovDeg).toBe(52);
  expect(rev2Read.motion.scene3d.materials[0]?.roughness).toBe(0.42);
  expect(rev2Read.motion.scene3d.channels).toContainEqual(expect.objectContaining({ id: "ch-cam-fov" }));

  await fx.call("undo.person", { clientId: "client-a" });
  expect((await readMotion3D(fx, "c1")).motion).toMatchObject({ source_hash: seed.source_hash, scene3d: expect.objectContaining({ camera: expect.objectContaining({ fovDeg: 38 }) }) });
  expect((await readMotion3D(fx, "c2")).motion.source_hash).toBe(seed.source_hash);

  await fx.call("redo.person", { clientId: "client-a" });
  expect((await readMotion3D(fx, "c1")).motion).toMatchObject({ source_hash: patched.sourceHash, scene3d: expect.objectContaining({ camera: expect.objectContaining({ fovDeg: 52 }) }) });
  expect((await readMotion3D(fx, dupId)).motion.source_hash).toBe(patched.sourceHash);
});

it("auto-links music on motion3d.place_preset ('audio-pulse'), stages peaks-v1.bin + targetWidth x targetHeight spec, and blocks when required audio is removed", async () => {
  const fx = await hostFixture(), music = await registerAudio(fx, "pulse-soundtrack", true);
  await editTl(fx, [
    { op: "track_add", id: "trk_music", kind: "music", name: "Music" },
    { op: "place", track: "trk_music", start: 0, clip: { id: "music_1", type: "media", mediaKind: "audio", dur: 150, src: { hash: music.hash, ext: "m4a" } } },
  ]);
  const pulseScene = {
    ...BASE_SCENE_3D,
    nodes: [{ id: "pulse-core", name: "Pulse core", parentId: null, visible: true, kind: "primitive", shape: "sphere", size: [1.2, 1.2, 1.2], position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], materialId: "mat-accent" }],
    audioBinding: { clipId: "unbound-audio", mode: "amplitude", required: true, analyzerVersion: "peaks-v1", smoothingFrames: 2, gain: 1.25, targetKind: "node", targetId: "pulse-core", property: "scaleUniform", min: 0.85, max: 1.45 },
  };
  const placed = (await fx.call("motion3d.place_preset", {
    clientId: "client-a", actor: "person:test", presetId: "audio-pulse", playheadFrame: 0, scene: pulseScene, name: "Audio Pulse",
  })) as { clipId: string };
  expect((await readMotion3D(fx, placed.clipId)).motion.audio_binding).toMatchObject({ clipId: "music_1", required: true });

  const plan = (await fx.call("timeline.export_plan", { mode: "start", size: { width: 1280, height: 720 } })) as {
    media: SourceRef[]; capturePage: { html: string; width: number; height: number; assets: SourceRef[] };
  };
  expect(plan.media).toContainEqual({ hash: music.hash, ext: "peaks-v1.bin" });
  expect(plan.capturePage).toMatchObject({ width: 1280, height: 720, assets: expect.arrayContaining([{ hash: music.hash, ext: "peaks-v1.bin" }]) });
  const specMatch = /<script type="application\/json" id="exec-motion3d-spec">([\s\S]*?)<\/script>/.exec(plan.capturePage.html);
  const spec = JSON.parse(specMatch![1]!) as { width: number; height: number; clips: Array<{ audio: Record<string, unknown> }> };
  expect(spec).toMatchObject({ width: 1280, height: 720, clips: [expect.objectContaining({ audio: expect.objectContaining({ clipId: "music_1", peaksUrl: `assets/${music.hash}.peaks-v1.bin`, missing: false, required: true }) })] });
  expect(plan.capturePage.html).toMatch(/<canvas[^>]*data-motion3d-slot="[^"]+"[^>]*width="1280"[^>]*height="720"/);

  await editTl(fx, [{ op: "remove", id: "music_1" }]);
  await expect(fx.call("timeline.export_plan", { mode: "start", size: { width: 1280, height: 720 } }))
    .rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("missing soundtrack") });
});

it("round-trips a mixed 2D + 3D + .glb + music project as .exec-motion v2 (schema: 3) while keeping 2D-only projects on v1", async () => {
  const fx2d = await hostFixture(), out2d = await stageDir(fx2d.root);
  await writeMotion(fx2d, { html: SIMPLE_2D_HTML, place: { id: "c2d_only", start: 0, dur: 60 } });
  await fx2d.call("project.packageVideo", out2d);
  expect(JSON.parse(await readFile(join(out2d.stageDirectory, "motion-project.json"), "utf8"))).toEqual({ format: "exec-motion", version: 1 });
  expect(JSON.parse(await readFile(join(out2d.stageDirectory, "canvas.json"), "utf8")).schema).toBe(1);

  const fxMix = await hostFixture(), music = await registerAudio(fxMix, "mix-music"), glb = await writeGlb(fxMix, buildMinimalGlb());
  await writeMotion(fxMix, { html: SIMPLE_2D_HTML, place: { id: "c_2d", start: 0, dur: 60 }, name: "Intro 2D" });
  await editTl(fxMix, [
    { op: "track_add", id: "trk_m", kind: "music", name: "Music" },
    { op: "place", track: "trk_m", start: 0, clip: { id: "music_mix", type: "media", mediaKind: "audio", dur: 180, src: { hash: music.hash, ext: "m4a" } } },
  ]);
  await writeMotion(fxMix, { scene3d: BASE_SCENE_3D, assets: { device: glb.hash }, place: { id: "c_3d", start: 60, dur: 120 }, name: "Orbit 3D" });

  const outMix = await stageDir(fxMix.root), saved = (await fxMix.call("project.packageVideo", outMix)) as { snapshotHash: string };
  expect(JSON.parse(await readFile(join(outMix.stageDirectory, "motion-project.json"), "utf8"))).toEqual({ format: "exec-motion", version: 2, rendererAbi: "motion3d-v1" });
  expect(JSON.parse(await readFile(join(outMix.stageDirectory, "canvas.json"), "utf8")).schema).toBe(3);
  expect(await readFile(join(outMix.stageDirectory, glb.rel))).toHaveLength(glb.bytes);

  expect(await fxMix.runtime.dispatch("editor.inspectMotionImport", { sourceDirectory: outMix.stageDirectory })).toMatchObject({
    kind: "plan",
    plan: {
      snapshotHash: saved.snapshotHash,
      placements: expect.arrayContaining([expect.objectContaining({ name: "Intro 2D" }), expect.objectContaining({ name: "Orbit 3D", beatsCount: 2 })]),
      soundtracks: [expect.objectContaining({ id: "music_mix" })],
    },
  });

  const reopenStage = join(fxMix.root, "reopen-mix"), wiringDir = join(fxMix.root, "reopen-wiring");
  await Promise.all([mkdir(reopenStage), mkdir(wiringDir)]);
  expect(await fxMix.runtime.dispatch("editor.prepareMotionImport", {
    sourceDirectory: outMix.stageDirectory, stageDirectory: reopenStage, expectedSnapshotHash: saved.snapshotHash,
  })).toMatchObject({ kind: "project", projectId: expect.stringMatching(/^cp_/), snapshotHash: saved.snapshotHash });

  const opened = (await fxMix.runtime.dispatch("project.open", {
    projectDir: join(reopenStage, "project"), wiringDir, blobDir: fxMix.blobDir, clientId: "client-b", actor: "person:test",
  })) as { projectId: string };
  expect(fxMix.runtime.projects.get(opened.projectId)!.project.meta.get("schema")).toBe(3);
  expect((await readMotion3D(fxMix, "c_3d", opened.projectId)).motion).toMatchObject({
    kind: "motion3d", renderer_abi: "motion3d-v1", assets: { device: { hash: glb.hash, ext: "glb", bytes: glb.bytes } },
  });
});

it("clamps linked soundtrack duration during timeline.compile_capture and supports patch_3d id/binding/size ops", async () => {
  const fx = await hostFixture(), music = await registerAudio(fx, "long-bed", true);
  await editTl(fx, [
    { op: "track_add", id: "trk_m", kind: "music", name: "Music" },
    { op: "place", track: "trk_m", start: 0, clip: { id: "bed_long", type: "media", mediaKind: "audio", dur: 450, src: { hash: music.hash, ext: "m4a" } } },
  ]);
  const audioScene = {
    ...BASE_SCENE_3D,
    nodes: [{ id: "card-1", name: "Card", parentId: null, visible: true, kind: "primitive", shape: "rounded-card", size: [1.8, 1.0, 0.06], position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], materialId: "mat-accent" }],
    channels: [],
    paramBindings: [],
    audioBinding: { clipId: "bed_long", mode: "amplitude", required: false, analyzerVersion: "peaks-v1", smoothingFrames: 2, gain: 1, targetKind: "material", targetId: "mat-accent", property: "emissiveIntensity", min: 0, max: 1.5 },
  };
  const w1 = (await writeMotion(fx, { scene3d: audioScene, place: { id: "c_short3d", start: 90, dur: 120 }, name: "Short 3D" })) as { version: string };
  const cap = (await fx.call("timeline.compile_capture", { clipId: "c_short3d" })) as { durationF: number; html: string };
  expect(cap.durationF).toBe(120);
  expect(cap.html).toContain('data-duration="4"');

  const w2 = (await writeMotion(fx, {
    clip: "c_short3d",
    expected_version: w1.version,
    patch_3d: [
      { op: "set_node", id: "card-1", patch: { size: [1.2, 0.75, 0.04], position: [0, 0.5, 0] } },
      { op: "set_audio_binding", patch: null },
    ],
  })) as { clip: { id: string }; version: string };
  expect(w2.clip.id).toBe("c_short3d");
  const after = (await readMotion3D(fx, "c_short3d")).motion as { scene3d: { nodes: Array<{ size: number[] }>; audioBinding?: unknown } };
  expect(after.scene3d.nodes[0]!.size).toEqual([1.2, 0.75, 0.04]);
  expect(after.scene3d.audioBinding ?? null).toBeNull();
});
