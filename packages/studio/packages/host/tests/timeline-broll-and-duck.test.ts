import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaRelativePath } from "@exec-studio/project";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

async function registerMedia(
  fx: Awaited<ReturnType<typeof hostFixture>>,
  kind: "image" | "video" | "audio",
  ext: string,
  mime: string,
  tag: string,
  extra: Record<string, unknown> = {},
) {
  const bytes = Buffer.from(`broll-${tag}-${kind}-${ext}`);
  const hash = kind === "image" ? computeImageHash(bytes) : createHash("sha1").update(bytes).digest("hex");
  const rel = mediaRelativePath(hash, ext);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, rel), bytes);
  await fx.call("media.register", {
    kind,
    hash,
    ext,
    mime,
    bytes: bytes.length,
    ...(kind === "audio" ? {} : { width: 1920, height: 1080 }),
    source: "imported",
    ...extra,
  });
  return { hash, ext };
}

it("persists track duck and duckDb via track_set and suppresses speech_over_music warning when ducking is enabled", async () => {
  const fx = await hostFixture();
  const voice = await registerMedia(fx, "audio", "mp3", "audio/mpeg", "voice", { durationMs: 4_000, hasAudio: true });
  const music = await registerMedia(fx, "audio", "mp3", "audio/mpeg", "music", { durationMs: 8_000, hasAudio: true });

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "t_voice", kind: "voice", name: "Voice" },
      { op: "track_add", id: "t_music", kind: "music", name: "Music" },
      { op: "track_set", id: "t_music", gainDb: -4, duck: true, duckDb: -14 },
      { op: "place", track: "t_voice", start: 0, clip: { id: "c_voice", type: "media", mediaKind: "audio", dur: 120, src: voice } },
      { op: "place", track: "t_music", start: 0, clip: { id: "c_music", type: "media", mediaKind: "audio", dur: 240, src: music } },
    ],
  });

  const read = (await fx.call("timeline.read", {})) as {
    tracks: Array<{ id: string; duck?: boolean; duckDb?: number }>;
  };
  const musicTrack = read.tracks.find((t) => t.id === "t_music");
  expect(musicTrack?.duck).toBe(true);
  expect(musicTrack?.duckDb).toBe(-14);

  const verified = (await fx.call("timeline.verify", {})) as {
    findings: Array<{ code: string }>;
  };
  expect(verified.findings.some((f) => f.code === "speech_over_music")).toBe(false);
});

it("places from_nodes in sequence with dissolves, fits to music by trimming the tail without stretching, and reverts in one undo step", async () => {
  const fx = await hostFixture();
  const vid1 = await registerMedia(fx, "video", "mp4", "video/mp4", "v1", { durationMs: 4_000, fps: 30, hasAudio: false });
  const img1 = await registerMedia(fx, "image", "png", "image/png", "i1");
  const vid2 = await registerMedia(fx, "video", "mp4", "video/mp4", "v2", { durationMs: 5_000, fps: 30, hasAudio: false });
  const song = await registerMedia(fx, "audio", "mp3", "audio/mpeg", "song", { durationMs: 8_000, hasAudio: true });

  const placedNodes = (await fx.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes: [vid1.hash, img1.hash, vid2.hash],
  })) as { nodeIds: string[] };
  expect(placedNodes.nodeIds).toHaveLength(3);

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "settings", width: 1920, height: 1080, fps: 30 },
      { op: "track_add", id: "v_main", kind: "video", name: "Main" },
      { op: "track_add", id: "m_bed", kind: "music", name: "Music" },
      { op: "place", track: "m_bed", start: 0, clip: { id: "c_song", type: "media", mediaKind: "audio", dur: 240, src: song } },
    ],
  });

  // 1 atomic batch: sequence of 3 nodes (120f + 90f + 150f - 2*10f dissolves = 340f > 240f song) -> trimmed to 240f!
  const seqRes = (await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      {
        op: "place",
        track: "v_main",
        start: 0,
        from_nodes: placedNodes.nodeIds,
        layout: "sequence",
        stillMotion: "zoom-in",
        transition: { kind: "dissolve", frames: 10 },
        fit_to_music: "c_song",
      },
    ],
  })) as { applied: number; created: string[]; durationF: number };

  expect(seqRes.applied).toBe(1);
  expect(seqRes.created).toHaveLength(3);
  expect(seqRes.durationF).toBe(240);

  const afterSeq = (await fx.call("timeline.read", {})) as {
    clips: Array<{ id: string; track: string; start: number; dur: number; mediaKind?: string; stillMotion?: string; transition?: { kind: string; frames: number } }>;
  };
  const vClips = afterSeq.clips.filter((c) => c.track === "v_main");
  expect(vClips).toHaveLength(3);
  expect(vClips[0]).toMatchObject({ start: 0, dur: 120, mediaKind: "video" });
  expect(vClips[1]).toMatchObject({ start: 110, dur: 90, mediaKind: "image", stillMotion: "zoom-in", transition: { kind: "dissolve", frames: 10 } });
  expect(vClips[2]).toMatchObject({ start: 190, dur: 50, mediaKind: "video", transition: { kind: "dissolve", frames: 10 } });
  expect(vClips[2]!.start + vClips[2]!.dur).toBe(240);

  // One person undo reverts all 3 placed sequence clips at once, and redo restores them
  await fx.call("undo.person", { clientId: "client-a" });
  const afterUndo = (await fx.call("timeline.read", {})) as { clips: Array<{ track: string }> };
  expect(afterUndo.clips.filter((c) => c.track === "v_main")).toHaveLength(0);
  await fx.call("redo.person", { clientId: "client-a" });
  const afterRedo = (await fx.call("timeline.read", {})) as { clips: Array<{ track: string }> };
  expect(afterRedo.clips.filter((c) => c.track === "v_main")).toHaveLength(3);
});
