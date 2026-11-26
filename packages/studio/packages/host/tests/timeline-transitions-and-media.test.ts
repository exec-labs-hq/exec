import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyTimelineState, mediaRelativePath, readTimeline } from "@exec-studio/project";
import { computeImageHash } from "@exec-studio/scene-graph";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

interface TestHost {
  projectDir: string;
  call: (op: string, args?: Record<string, unknown>) => Promise<unknown>;
}

interface ReadClipRow {
  id: string;
  track: string;
  start: number;
  dur: number;
  inMs?: number;
  fadeInF?: number;
  transition?: { frames: number };
  src?: { hash: string; ext: string; node?: string };
}

interface ReadResult {
  tracks: Array<{ id: string }>;
  clips: ReadClipRow[];
}

async function readState(fx: TestHost): Promise<ReadResult> {
  return (await fx.call("timeline.read")) as ReadResult;
}

async function registerProjectMedia(
  fx: TestHost,
  kind: "image" | "video" | "audio",
  ext: string,
  mime: string,
  tag: string,
  extra: Record<string, unknown> = {},
) {
  const bytes = Buffer.from(`media-${tag}-${kind}-${ext}`);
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

describe("Editor-native media sources, transition clamping, speed clamping, and surgical Yjs timeline state (F15.1, F18.2, F21.3, F23)", () => {
  it("resolves Editor-native project.media hashes in from_nodes, place, and replace_source without Canvas nodes", async () => {
    const fx = await hostFixture();
    const vid1 = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "e1", { durationMs: 4_000, fps: 30, hasAudio: false });
    const img1 = await registerProjectMedia(fx, "image", "png", "image/png", "e2");
    const vid2 = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "e3", { durationMs: 3_000, fps: 30, hasAudio: true });

    expect(fx.session.editor.graph.getPages()[0]!.childIds).toHaveLength(0);

    const res = (await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [
        { op: "track_add", id: "v1", kind: "video" },
        { op: "track_add", id: "v2", kind: "overlay" },
        {
          op: "place",
          track: "v1",
          start: 0,
          from_nodes: [vid1.hash, `media:${img1.hash}`],
          layout: "sequence",
          transition: { kind: "dissolve", frames: 10 },
        },
        {
          op: "place",
          track: "v2",
          start: 0,
          clip: { id: "c_hash_only", type: "media", dur: 60, src: { hash: vid1.hash } },
        },
        {
          op: "replace_source",
          id: "c_hash_only",
          src: { node: vid2.hash },
        },
      ],
    })) as { applied?: number; error?: unknown };

    expect(res.error).toBeUndefined();
    expect(res.applied).toBe(5);

    const tl = await readState(fx);
    const v1Clips = tl.clips.filter((c) => c.track === "v1");
    expect(v1Clips).toHaveLength(2);
    expect(v1Clips[0]!.src).toMatchObject({ hash: vid1.hash, ext: "mp4" });
    expect(v1Clips[0]!.src?.node).toBeUndefined();
    expect(v1Clips[1]!.src).toMatchObject({ hash: img1.hash, ext: "png" });
    expect(tl.clips.find((c) => c.id === "c_hash_only")?.src).toMatchObject({ hash: vid2.hash, ext: "mp4" });
  });

  it("clamps or clears transitions on trim, move, split, and remove without failing validate()", async () => {
    const fx = await hostFixture();
    const vidA = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "trA", { durationMs: 10_000, fps: 30 });
    const vidB = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "trB", { durationMs: 10_000, fps: 30 });
    const vidC = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "trC", { durationMs: 10_000, fps: 30 });

    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [
        { op: "track_add", id: "v1", kind: "video" },
        { op: "place", track: "v1", start: 0, clip: { id: "cA", type: "media", dur: 60, src: vidA } },
        { op: "place", track: "v1", start: 48, clip: { id: "cB", type: "media", dur: 60, src: vidB, transition: { kind: "dissolve", frames: 12 } } },
        { op: "place", track: "v1", start: 96, clip: { id: "cC", type: "media", dur: 60, src: vidC, transition: { kind: "dissolve", frames: 12 } } },
      ],
    });

    let edit = (await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "trim", id: "cA", edge: "end", to: 54 }],
    })) as { error?: unknown };
    expect(edit.error).toBeUndefined();
    let tl = await readState(fx);
    expect(tl.clips.find((c) => c.id === "cB")?.transition?.frames).toBe(6);

    edit = (await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "split", id: "cB", at: 60 }],
    })) as { error?: unknown };
    expect(edit.error).toBeUndefined();

    edit = (await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "move", id: "cC", start: 180 }],
    })) as { error?: unknown };
    expect(edit.error).toBeUndefined();
    tl = await readState(fx);
    expect(tl.clips.find((c) => c.id === "cC")?.transition).toBeUndefined();

    edit = (await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "remove", id: "cA", ripple: true }],
    })) as { error?: unknown };
    expect(edit.error).toBeUndefined();
    tl = await readState(fx);
    expect(tl.clips[0]!.start).toBe(0);
    expect(tl.clips[0]!.transition).toBeUndefined();
  });

  it("clamps clip.dur and inMs on speed increase and replace_source with keepTrim: true", async () => {
    const fx = await hostFixture();
    const vid4s = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "s4", { durationMs: 4_000, fps: 30 });
    const vid2s = await registerProjectMedia(fx, "video", "mp4", "video/mp4", "s2", { durationMs: 2_000, fps: 30 });

    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [
        { op: "track_add", id: "v1", kind: "video" },
        { op: "place", track: "v1", start: 0, clip: { id: "c1", type: "media", dur: 120, inMs: 1_000, src: vid4s } },
      ],
    });

    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "set", id: "c1", patch: { speed: 2, fadeInF: 20, fadeOutF: 20 } }],
    });
    let c1 = (await readState(fx)).clips[0]!;
    expect(c1).toMatchObject({ dur: 45, inMs: 1_000 });

    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "replace_source", id: "c1", src: { hash: vid2s.hash }, keepTrim: true }],
    });
    c1 = (await readState(fx)).clips[0]!;
    expect(c1.dur).toBe(15);
    expect(c1.fadeInF).toBeLessThanOrEqual(7);
  });

  it("diffs trackOrder surgically across interleaved person + agent Undo and guards JSON.parse shapes", async () => {
    const fx = await hostFixture();
    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "track_add", id: "t_person_1", kind: "video" }],
    });

    await fx.call("run.begin", { runId: "run_trk", actor: "agent:run_trk" });
    await fx.call("timeline.edit", {
      actor: "agent:run_trk",
      runId: "run_trk",
      ops: [{ op: "track_add", id: "t_agent_1", kind: "music" }],
    });
    await fx.call("run.end", { runId: "run_trk", outcome: "completed" });

    await fx.call("timeline.edit", {
      clientId: "client-a",
      actor: "person:test",
      ops: [{ op: "track_add", id: "t_person_top", kind: "caption", at: 0 }],
    });

    await fx.call("run.undo", { runId: "run_trk" });
    let tl = await readState(fx);
    expect(tl.tracks.map((t) => t.id)).toEqual(["t_person_top", "t_person_1"]);
    const rawOrder = (fx.session.project.doc.getMap("timeline").get("trackOrder") as Y.Array<string>).toArray();
    expect(rawOrder).toEqual(["t_person_top", "t_person_1"]);

    await fx.call("undo.person", { clientId: "client-a" });
    tl = await readState(fx);
    expect(tl.tracks.map((t) => t.id)).toEqual(["t_person_1"]);

    const doc = new Y.Doc();
    try {
      applyTimelineState(doc, {
        settings: { width: 1920, height: 1080, fps: 30 },
        tracks: [{ id: "t1", kind: "motion", name: "M", order: 0, muted: false, locked: false, gainDb: 0 }],
        clips: [],
      });
      const clipsMap = doc.getMap("timeline").get("clips") as Y.Map<Y.Map<unknown>>;
      doc.transact(() => {
        clipsMap.set(
          "c_corrupt_json",
          new Y.Map<unknown>([
            ["type", "motion"],
            ["track", "t1"],
            ["start", 0],
            ["dur", 30],
            ["source", "null"],
            ["params", "[1,2,3]"],
            ["paramDefs", '{"bad":true}'],
            ["assets", "42"],
            ["scene", "null"],
          ]),
        );
      });
      const parsed = readTimeline(doc);
      const firstClip = parsed.clips[0]!;
      expect(firstClip).toMatchObject({
        id: "c_corrupt_json",
        source: { hash: "", ext: "" },
        params: {},
        paramDefs: [],
        assets: {},
      });
      expect("scene" in firstClip ? firstClip.scene : undefined).toBeUndefined();
    } finally {
      doc.destroy();
    }
  });
});
