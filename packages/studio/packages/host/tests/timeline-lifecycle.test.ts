import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaRelativePath, readProject, readTimeline } from "@exec-studio/project";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

async function writeImageBlob(fx: Awaited<ReturnType<typeof hostFixture>>, tag: string) {
  const bytes = Buffer.from(`png-${tag}`);
  const hash = computeImageHash(bytes);
  const rel = mediaRelativePath(hash, "png");
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, rel), bytes);
  await fx.call("media.register", {
    kind: "image",
    hash,
    ext: "png",
    mime: "image/png",
    bytes: bytes.length,
    width: 640,
    height: 360,
    source: "generated",
  });
  return { hash, ext: "png", bytes, rel };
}

async function writeAudioBlob(fx: Awaited<ReturnType<typeof hostFixture>>, tag: string, durationMs: number) {
  const bytes = Buffer.from(`mp3-${tag}`);
  const hash = createHash("sha1").update(bytes).digest("hex");
  const rel = mediaRelativePath(hash, "mp3");
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, rel), bytes);
  await fx.call("media.register", {
    kind: "audio",
    hash,
    ext: "mp3",
    mime: "audio/mpeg",
    bytes: bytes.length,
    durationMs,
    hasAudio: true,
    source: "imported",
  });
  return { hash, ext: "mp3", bytes, rel };
}

it("fills pending clips on generation.complete in an undo-neutral step and sets failed on generation.fail", async () => {
  const fx = await hostFixture();
  await fx.call("generation.begin", {
    generationId: "gen_ok",
    actor: "person:test",
    clientId: "client-a",
    request: { prompt: "Sunrise over mountains" },
  });
  await fx.call("generation.begin", {
    generationId: "gen_fail",
    actor: "person:test",
    clientId: "client-a",
    request: { prompt: "Storm clouds" },
  });
  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "v1", kind: "video" },
      { op: "place", track: "v1", start: 0, clip: { id: "c_ok", type: "media", mediaKind: "image", dur: 90, src: null, pending: "gen_ok" } },
      { op: "place", track: "v1", start: 90, clip: { id: "c_bad", type: "media", mediaKind: "image", dur: 60, src: null, pending: "gen_fail" } },
    ],
  });

  const beforeComplete = (await fx.call("timeline.read")) as {
    pending: Array<{ clip: string; generation: string }>;
  };
  expect(beforeComplete.pending).toEqual([
    { clip: "c_ok", generation: "gen_ok" },
    { clip: "c_bad", generation: "gen_fail" },
  ]);

  const img = await writeImageBlob(fx, "sunrise");
  await fx.call("generation.complete", {
    generationId: "gen_ok",
    outputs: [{ hash: img.hash, ext: "png", width: 640, height: 360 }],
  });
  await fx.call("generation.fail", {
    generationId: "gen_fail",
    code: "provider_rejected",
    message: "Failed",
  });

  const after = (await fx.call("timeline.read")) as {
    pending: unknown[];
    clips: Array<{ id: string; src: { hash: string } | null; pending?: string; failed?: boolean; dur: number }>;
  };
  expect(after.pending).toEqual([]);
  expect(after.clips.find((c) => c.id === "c_ok")).toMatchObject({
    src: { hash: img.hash },
    dur: 90,
  });
  expect(after.clips.find((c) => c.id === "c_ok")?.pending).toBeUndefined();
  expect(after.clips.find((c) => c.id === "c_bad")).toMatchObject({
    src: null,
    failed: true,
  });
  expect(after.clips.find((c) => c.id === "c_bad")?.pending).toBeUndefined();
});

it("project.duplicate copies timeline and retains media, motion source, and motion asset hashes", async () => {
  const fx = await hostFixture();
  const img = await writeImageBlob(fx, "clip-image");
  const asset = await writeImageBlob(fx, "motion-logo");
  const htmlBytes = Buffer.from("<div>Motion Title</div>");
  const htmlHash = computeImageHash(htmlBytes);
  const htmlRel = `media/${htmlHash.slice(0, 2)}/${htmlHash}.html`;
  await mkdir(join(fx.projectDir, "media", htmlHash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, htmlRel), htmlBytes);

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "v1", kind: "video" },
      { op: "track_add", id: "m1", kind: "motion" },
      { op: "place", track: "v1", start: 0, clip: { id: "c1", type: "media", mediaKind: "image", dur: 60, src: { hash: img.hash, ext: "png" } } },
      {
        op: "place",
        track: "m1",
        start: 0,
        clip: {
          id: "m_clip",
          type: "motion",
          dur: 60,
          blockId: "title-kinetic",
          source: { hash: htmlHash, ext: "html" },
          revision: 1,
          params: { title: "Hello" },
          paramDefs: [{ key: "title", type: "text", label: "Title", default: "Hi" }],
          assets: { logo: { hash: asset.hash, ext: "png" } },
          scope: "overlay",
        },
      },
    ],
  });

  const stageDir = join(fx.root, `stage-${randomUUID()}`);
  const token = randomUUID();
  await mkdir(stageDir);
  await writeFile(join(stageDir, ".studio-duplicate-lease"), token, { flag: "wx" });
  await fx.call("project.duplicate", {
    clientId: "client-a",
    projectDir: stageDir,
    wiringDir: join(fx.root, `wiring-${randomUUID()}`),
    title: "Copied Video",
    slug: "copied-video",
    stageLease: { token },
  });

  const loaded = await readProject(stageDir);
  try {
    const tl = readTimeline(loaded.project.doc);
    expect(tl.clips.map((c) => c.id)).toEqual(["c1", "m_clip"]);
    expect(await readFile(join(stageDir, img.rel))).toEqual(img.bytes);
    expect(await readFile(join(stageDir, asset.rel))).toEqual(asset.bytes);
    expect(await readFile(join(stageDir, htmlRel))).toEqual(htmlBytes);
  } finally {
    loaded.project.doc.destroy();
  }
});

it("timeline.verify reports gaps, past-end, silent, missing src/media, loud music under voice, short clips, param mismatch, and muted tracks", async () => {
  const fx = await hostFixture();
  const img = await writeImageBlob(fx, "shot1");
  const gone = await writeImageBlob(fx, "vanished");
  const voice = await writeAudioBlob(fx, "voice", 4000);
  const music = await writeAudioBlob(fx, "music", 8000);

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "v1", kind: "video" },
      { op: "track_add", id: "m_trk", kind: "motion" },
      { op: "track_add", id: "vo", kind: "voice" },
      { op: "track_add", id: "mu", kind: "music" },
      { op: "track_add", id: "mute_trk", kind: "sfx" },
      { op: "track_set", id: "mute_trk", muted: true },
      { op: "place", track: "v1", start: 0, clip: { id: "c_short", type: "media", mediaKind: "image", dur: 2, src: { hash: img.hash, ext: "png" } } },
      { op: "place", track: "v1", start: 30, clip: { id: "c_gone", type: "media", mediaKind: "image", dur: 30, src: { hash: gone.hash, ext: "png" } } },
      { op: "place", track: "v1", start: 60, clip: { id: "c_pend", type: "media", mediaKind: "image", dur: 30, src: null, pending: "gen_missing" } },
      {
        op: "place",
        track: "m_trk",
        start: 0,
        clip: {
          id: "c_mot_bad",
          type: "motion",
          dur: 30,
          blockId: null,
          source: { hash: img.hash, ext: "png" },
          params: { count: 999 },
          paramDefs: [{ key: "count", type: "number", label: "Count", default: 5, min: 0, max: 10 }],
        },
      },
      { op: "place", track: "vo", start: 0, clip: { id: "c_vo", type: "media", mediaKind: "audio", dur: 60, src: { hash: voice.hash, ext: "mp3" } } },
      { op: "place", track: "mu", start: 0, clip: { id: "c_mu", type: "media", mediaKind: "audio", dur: 150, src: { hash: music.hash, ext: "mp3" }, gain: 1 } },
      { op: "place", track: "mute_trk", start: 0, clip: { id: "c_sfx", type: "media", mediaKind: "audio", dur: 30, src: { hash: voice.hash, ext: "mp3" } } },
    ],
  });
  await unlink(join(fx.projectDir, gone.rel));

  const verified = (await fx.call("timeline.verify")) as {
    findings: Array<{ level: "error" | "warn"; code: string; clip?: string }>;
  };
  const codes = new Set(verified.findings.map((f) => f.code));
  expect(codes.has("gap")).toBe(true);
  expect(codes.has("past_end")).toBe(true);
  expect(codes.has("missing_src")).toBe(true);
  expect(codes.has("missing_media")).toBe(true);
  expect(codes.has("speech_over_music")).toBe(true);
  expect(codes.has("short_clip")).toBe(true);
  expect(codes.has("motion_params")).toBe(true);
  expect(codes.has("muted_track")).toBe(true);

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_set", id: "vo", muted: true },
      { op: "track_set", id: "mu", muted: true },
    ],
  });
  const silentCheck = (await fx.call("timeline.verify")) as typeof verified;
  expect(silentCheck.findings.some((f) => f.code === "silent")).toBe(true);

  // MCP tools: canvas_timeline_read, canvas_timeline_edit, canvas_tools category 'timeline', door-only timeline_verify
  const catalog = (await fx.runtime.dispatch("tool.discover", {
    tool: "tool_catalog",
    args: { category: "timeline" },
  })) as { tools: Array<{ name: string }> };
  expect(catalog.tools.map((t) => t.name)).toContain("timeline_verify");

  const mcpRead = (await fx.call("tool.call", {
    actor: "agent:mcp:1",
    tool: "canvas_timeline_read",
    args: { limit: 2 },
  })) as { duration_f: number; truncated?: boolean; clips: unknown[] };
  expect(mcpRead.duration_f).toBe(150);
  expect(mcpRead.truncated).toBe(true);
  expect(mcpRead.clips).toHaveLength(2);

  const mcpErr = (await fx.call("tool.call", {
    actor: "agent:mcp:1",
    tool: "canvas_timeline_edit",
    args: { ops: [{ op: "move", id: "unknown_id", start: 0 }] },
  })) as { error?: { code: string; op_index: number } };
  expect(mcpErr.error).toMatchObject({ code: "not_found", op_index: 0 });

  const doorVerify = (await fx.call("tool.call", {
    actor: "agent:mcp:1",
    tool: "timeline_verify",
    args: {},
    expect: "read",
  })) as { findings: unknown[] };
  expect(doorVerify.findings.length).toBeGreaterThan(0);
});
