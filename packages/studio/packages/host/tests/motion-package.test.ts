import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, readdir, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { canonicalJSON, mediaRelativePath, readProject, readTimeline } from "@exec-studio/project";
import type { MotionClip, Timeline } from "exec-video/model";
import { buildTemplateOps, getTemplate } from "exec-video/templates";
import { expect, it, vi } from "vitest";
import * as copy from "../src/copy-checked-media";
import { hostFixture } from "./fixtures";

type Fixture = Awaited<ReturnType<typeof hostFixture>>;
type Stage = { stageDirectory: string; stageLease: { token: string } };

async function stage(folder: string): Promise<Stage> {
  const stageDirectory = join(folder, randomUUID());
  const token = randomUUID();
  await mkdir(stageDirectory);
  await writeFile(join(stageDirectory, ".studio-duplicate-lease"), token);
  return { stageDirectory, stageLease: { token } };
}

const edit = (fixture: Fixture, ops: readonly unknown[]) => fixture.call("timeline.edit", {
  clientId: "client-a", actor: "person:test", ops,
});

async function register(fixture: Fixture, kind: "audio" | "image", label: string) {
  const bytes = Buffer.from(label);
  const ext = kind === "audio" ? "m4a" : "png";
  const hash = createHash("sha1").update(bytes).digest("hex");
  const file = mediaRelativePath(hash, ext);
  await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fixture.projectDir, file), bytes);
  await fixture.call("media.register", {
    kind, hash, ext, bytes: bytes.length, source: "generated",
    ...(kind === "audio"
      ? { mime: "audio/mp4", durationMs: 10_000, hasAudio: true }
      : { mime: "image/png", width: 5, height: 5 }),
  });
  return { hash, ext, bytes, file };
}

async function originalFilm() {
  const fixture = await hostFixture();
  fixture.session.autosave.paused = true;
  const template = getTemplate("agent-relay")!;
  await edit(fixture, buildTemplateOps(template));
  return fixture;
}

it("collects the current edited film with sources and all media, then reopens the exact timeline under a new ID", async () => {
  const fixture = await originalFilm();
  const image = await register(fixture, "image", "original-generated-portrait");
  const music = await register(fixture, "audio", "original-music");
  const voice = await register(fixture, "audio", "original-voice");
  const sfx = await register(fixture, "audio", "original-sound-effect");
  const timeline = (await fixture.call("timeline.read")) as Timeline;
  const target = timeline.clips.find((clip): clip is MotionClip => clip.type === "motion" && clip.name === "Focus on a request")!;
  const imageLayer = {
    id: "portrait", kind: "image", name: "Portrait", source: { hash: image.hash, ext: image.ext },
    x: 30, y: 160, width: 400, height: 400, start: 0, end: 10_000,
    keyframes: [{ at: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ease: "linear" }],
  };
  const outcome = await edit(fixture, [
    { op: "set", id: target.id, patch: { params: { headline: "Make the next step clear" }, scene: {
      expectedRevision: target.scene!.revision,
      layers: [...target.scene!.layers, imageLayer],
    } } },
    ...([["music", music, 0, 240], ["voice", voice, 90, 60], ["sfx", sfx, 148, 15]] as const)
      .flatMap(([kind, media, start, dur]) => [
        { op: "track_add", id: `gen_${kind}`, kind, name: kind },
        { op: "place", track: `gen_${kind}`, start, clip: {
          id: `take_${kind}`, type: "media", mediaKind: "audio", name: `Original ${kind}`, dur,
          src: { hash: media.hash, ext: media.ext },
          gain: kind === "music" ? 0.35 : 1,
        } },
      ]),
  ]);
  expect(outcome).toMatchObject({ applied: 7 });
  const before = readTimeline(fixture.session.project.doc);
  const first = await stage(fixture.root);
  const result = await fixture.call("project.packageVideo", { ...first, clientId: "client-a" }) as { snapshotHash: string };
  expect(result).toMatchObject({ title: "Canvas", fps: 30, durationFrames: 480, snapshotHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
  const second = await stage(fixture.root);
  expect(await fixture.call("project.packageVideo", second)).toEqual(result);
  expect((await readdir(first.stageDirectory)).sort()).toEqual([
    ".studio-duplicate-lease", "canvas.json", "media", "motion-project.json", "pages",
  ]);
  for (const media of [image, music, voice, sfx]) {
    expect(await readFile(join(first.stageDirectory, media.file))).toEqual(media.bytes);
  }

  const loaded = await readProject(first.stageDirectory);
  try {
    expect(loaded.project.meta.get("id")).toBe(fixture.projectId);
    expect(canonicalJSON(readTimeline(loaded.project.doc))).toBe(canonicalJSON(before));
  } finally {
    loaded.project.doc.destroy();
  }
  const inspected = await fixture.runtime.dispatch("editor.inspectMotionImport", { sourceDirectory: first.stageDirectory });
  expect(inspected).toMatchObject({
    kind: "plan",
    plan: {
      snapshotHash: result.snapshotHash,
      placements: expect.arrayContaining([expect.objectContaining({ name: "Focus on a request" })]),
      soundtracks: expect.arrayContaining([expect.objectContaining({ path: "Original voice", startSeconds: 3 })]),
      controls: expect.arrayContaining([expect.objectContaining({ key: "headline" })]),
    },
  });

  const reopenStage = join(fixture.root, "reopen-stage");
  await mkdir(reopenStage);
  const reopened = await fixture.runtime.dispatch("editor.prepareMotionImport", {
    sourceDirectory: first.stageDirectory, stageDirectory: reopenStage, expectedSnapshotHash: result.snapshotHash,
  });
  expect(reopened).toMatchObject({ kind: "project", projectId: expect.stringMatching(/^cp_/), snapshotHash: result.snapshotHash });
  const wiringDir = join(fixture.root, "new-wiring");
  await mkdir(wiringDir);
  const opened = await fixture.runtime.dispatch("project.open", {
    projectDir: join(reopenStage, "project"), wiringDir, blobDir: fixture.blobDir,
    clientId: "client-b", actor: "person:test",
  }) as { projectId: string };
  expect(opened.projectId).not.toBe(fixture.projectId);
  // A fresh wiring directory reads the canonical text without restoring the live recovery snapshot.
  await fixture.session.save();
  await fixture.call("project.close", { clientId: "client-a" });
  await fixture.call("project.unload");
  await fixture.runtime.dispatch("project.open", {
    projectDir: fixture.projectDir, wiringDir: join(fixture.root, "reference-wiring"), blobDir: fixture.blobDir,
    clientId: "client-a", actor: "person:test",
  });
  const checkBefore = await fixture.call("timeline.export_plan", { mode: "start" }) as { planHash: string; capturePage?: { html: string } };
  const checkAfter = await fixture.runtime.dispatch("timeline.export_plan", { projectId: opened.projectId, mode: "start" });
  expect(checkAfter).toMatchObject({ planHash: checkBefore.planHash, capturePage: { html: checkBefore.capturePage?.html } });
  expect(checkBefore.capturePage?.html).toContain("Make the next step clear");
});

it("rejects a stale revision and same-size corrupted media without staging an import manifest", async () => {
  const fixture = await originalFilm();
  const image = await register(fixture, "image", "original image");
  const exported = await stage(fixture.root);
  const saved = await fixture.call("project.packageVideo", exported) as { snapshotHash: string };
  const reopenStage = join(fixture.root, "reopen-stage");
  await mkdir(reopenStage);

  const manifestPath = join(exported.stageDirectory, "canvas.json");
  const manifest = await readFile(manifestPath, "utf8");
  await writeFile(manifestPath, manifest.replace('"title": "Canvas"', '"title": "Changed"'));
  const args = { sourceDirectory: exported.stageDirectory, stageDirectory: reopenStage, expectedSnapshotHash: saved.snapshotHash };
  expect(await fixture.runtime.dispatch("editor.prepareMotionImport", args)).toMatchObject({ kind: "error", reason: "stale_source" });
  await writeFile(manifestPath, manifest);
  await writeFile(join(exported.stageDirectory, image.file), Buffer.alloc(image.bytes.length));
  expect(await fixture.runtime.dispatch("editor.inspectMotionImport", { sourceDirectory: exported.stageDirectory })).toMatchObject({
    kind: "error", reason: "missing_asset",
  });
  expect(await fixture.runtime.dispatch("editor.prepareMotionImport", args)).toMatchObject({ kind: "error", reason: "stale_source" });
  expect(await readdir(join(reopenStage, "project"))).not.toContain("canvas.json");
});

it("fences active edits, expired stage ownership and missing dependencies", async () => {
  const fixture = await originalFilm();
  const args = await stage(fixture.root);
  await fixture.call("run.begin", { runId: "run-cut", actor: "agent:run-cut" });
  await expect(fixture.call("project.packageVideo", args)).rejects.toMatchObject({ code: "agent_busy" });
  await expect(fixture.call("project.packageVideo", { ...args, stageLease: { token: randomUUID() }, callerActor: "agent:run-cut" }))
    .rejects.toMatchObject({ code: "unavailable" });
  await fixture.call("run.end", { runId: "run-cut", outcome: "completed" });
  const image = await register(fixture, "image", "portrait");
  await writeFile(join(fixture.projectDir, image.file), Buffer.from("changed but same size".slice(0, image.bytes.length)));
  await expect(fixture.call("project.packageVideo", args)).rejects.toMatchObject({ code: "corrupt_media" });
  expect(await readdir(args.stageDirectory)).not.toContain("canvas.json");
});

it("captures one revision and streams media without blocking a newer edit", async () => {
  const fixture = await originalFilm();
  const target = await stage(fixture.root);
  const second = await stage(fixture.root);
  const writeStarted = Promise.withResolvers<void>();
  const mayFinish = Promise.withResolvers<void>();
  const normalCopy = copy.copyCheckedMedia;
  const pause = vi.spyOn(copy, "copyCheckedMedia").mockImplementationOnce(async (...args) => {
    writeStarted.resolve();
    await mayFinish.promise;
    await normalCopy(...args);
  });
  const saving = fixture.call("project.packageVideo", target);
  try {
    await writeStarted.promise;
    await expect(fixture.call("project.packageVideo", second)).rejects.toMatchObject({ code: "busy" });
    await fixture.call("project.edit", { clientId: "client-a", edit: { kind: "title", title: "A newer edit" } });
    expect(fixture.session.project.meta.get("title")).toBe("A newer edit");
  } finally {
    pause.mockRestore();
    mayFinish.resolve();
    await saving;
  }
  expect(await saving).toMatchObject({ title: "Canvas" });
});

it("rejects a folder over the total media budget before writing files to the stage", async () => {
  const fixture = await originalFilm();
  const assetBytes = 300 * 1024 * 1024;
  for (const hash of ["1".repeat(40), "2".repeat(40)]) {
    const file = join(fixture.projectDir, mediaRelativePath(hash, "m4a"));
    await mkdir(join(fixture.projectDir, "media", hash.slice(0, 2)), { recursive: true });
    await writeFile(file, "");
    await truncate(file, assetBytes);
    await fixture.call("media.register", {
      hash, kind: "audio", ext: "m4a", bytes: assetBytes, source: "generated",
      mime: "audio/mp4", durationMs: 10_000, hasAudio: true,
    });
  }
  const target = await stage(fixture.root);
  await expect(fixture.call("project.packageVideo", target)).rejects.toMatchObject({ code: "limit" });
  expect(await readdir(target.stageDirectory)).toEqual([".studio-duplicate-lease"]);
});

it("reports media that disappears after the package snapshot as changed media", async () => {
  const fixture = await originalFilm();
  const image = await register(fixture, "image", "an ephemeral image");
  const target = await stage(fixture.root);
  const normalCopy = copy.copyCheckedMedia;
  const removeBeforeCopy = vi.spyOn(copy, "copyCheckedMedia").mockImplementation(async (...args) => {
    if (args[2].hash === image.hash) await unlink(join(fixture.projectDir, image.file));
    await normalCopy(...args);
  });
  try {
    await expect(fixture.call("project.packageVideo", target)).rejects.toMatchObject({ code: "corrupt_media" });
    expect(await readdir(target.stageDirectory)).not.toContain("canvas.json");
  } finally {
    removeBeforeCopy.mockRestore();
  }
});

it("holds a complete original film while an asset-only generation is pending, then packages once it is cancelled", async () => {
  const fixture = await originalFilm();
  fixture.session.autosave.paused = false;
  const request = { kind: "image", prompt: "A red sphere in a matte black studio", assetOnly: true };
  const assetClaim = { key: "a".repeat(64), fingerprint: "b".repeat(64) };
  await fixture.call("generation.begin", {
    generationId: "gen_asset_video", request, assetClaim, actor: "person:test", clientId: "client-a",
  });
  expect(await fixture.call("timeline.read")).toMatchObject({ pending: [] });

  const blocked = await stage(fixture.root);
  await expect(fixture.call("project.packageVideo", blocked)).rejects.toMatchObject({ code: "busy" });
  expect(await readdir(blocked.stageDirectory)).not.toContain("canvas.json");

  await fixture.call("generation.cancel", { generationId: "gen_asset_video" });
  const ready = await stage(fixture.root);
  expect(await fixture.call("project.packageVideo", ready)).toMatchObject({ title: "Canvas", durationFrames: 480 });
  expect(await readdir(ready.stageDirectory)).toContain("canvas.json");
});
