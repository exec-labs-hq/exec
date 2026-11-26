import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaRelativePath } from "@exec-studio/project";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

async function registerBlob(
  fx: Awaited<ReturnType<typeof hostFixture>>,
  kind: "image" | "video" | "audio",
  ext: string,
  mime: string,
  extra: Record<string, unknown> = {},
) {
  const bytes = Buffer.from(`blob-${kind}-${ext}-${JSON.stringify(extra)}`);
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

it("executes every Op happy path including start:'end', stillMotion, fps rescale, split, ripple remove, and replace_source {node}", async () => {
  const fx = await hostFixture();
  const vidA = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 10_000, fps: 30, hasAudio: true });
  const vidB = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 8_000, fps: 30, hasAudio: false });
  const imgA = await registerBlob(fx, "image", "png", "image/png");
  const audA = await registerBlob(fx, "audio", "mp3", "audio/mpeg", { durationMs: 12_000, hasAudio: true });
  const placed = (await fx.call("media.place", {
    clientId: "client-a",
    actor: "person:test",
    hashes: [vidB.hash],
  })) as { nodeIds: string[] };

  // track_add, track_set, track_move, track_remove, settings
  const setup = (await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "settings", width: 1280, height: 720, fps: 30 },
      { op: "track_add", id: "v1", kind: "video", name: "Primary" },
      { op: "track_add", id: "m1", kind: "music", name: "Bed" },
      { op: "track_add", id: "temp", kind: "sfx", name: "Temp" },
      { op: "track_set", id: "m1", name: "Music Bed", gainDb: -12, muted: false },
      { op: "track_move", id: "m1", to: 0 },
      { op: "track_remove", id: "temp" },
    ],
  })) as { applied: number; created: string[] };
  expect(setup.applied).toBe(7);
  expect(setup.created).toEqual(["v1", "m1", "temp"]);

  // place (with start: 0 and start: 'end' + stillMotion), move, trim (start advances inMs), split, duplicate, set, replace_source ({node}), remove (with & without ripple)
  const edits = (await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      {
        op: "place",
        track: "v1",
        start: 0,
        clip: { id: "c_vid", type: "media", mediaKind: "video", dur: 90, src: { hash: vidA.hash, ext: "mp4" } },
      },
      {
        op: "place",
        track: "v1",
        start: "end",
        clip: {
          id: "c_img",
          type: "media",
          mediaKind: "image",
          dur: 60,
          src: { hash: imgA.hash, ext: "png" },
          stillMotion: "zoom-in",
        },
      },
      {
        op: "place",
        track: "m1",
        start: 0,
        clip: { id: "c_aud", type: "media", mediaKind: "audio", dur: 120, src: { hash: audA.hash, ext: "mp3" } },
      },
    ],
  })) as { durationF: number };
  expect(edits.durationF).toBe(150);

  // trim start by 30 frames at 30fps -> advances inMs by 1000ms
  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "trim", id: "c_vid", edge: "start", to: 30 },
      { op: "move", id: "c_vid", start: 0 },
      { op: "move", id: "c_img", start: 60 },
    ],
  });
  let state = (await fx.call("timeline.read")) as {
    clips: Array<{ id: string; start: number; dur: number; inMs?: number; gain?: number; src?: { hash: string; node?: string } }>;
  };
  expect(state.clips.find((c) => c.id === "c_vid")).toMatchObject({ start: 0, dur: 60, inMs: 1000 });

  // A specified right-half id can be referred to during the same edit batch.
  const splitRes = (await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [{ op: "split", id: "c_vid", at: 30, right_id: "c_right" }, { op: "set", id: "c_right", patch: { gain: 0.8 } }],
  })) as { created: string[] };
  expect(splitRes.created).toEqual(["c_right"]);
  const rightId = splitRes.created[0]!;
  state = (await fx.call("timeline.read")) as typeof state;
  expect(state.clips.find((c) => c.id === rightId)).toMatchObject({ start: 30, dur: 30, inMs: 2000, gain: 0.8 });

  // duplicate, set, replace_source with { node }, remove with ripple
  const dupRes = (await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "duplicate", id: "c_img", start: 120 },
      { op: "set", id: "c_aud", patch: { gain: 0.5, fadeInF: 10, fadeOutF: 15 } },
      { op: "replace_source", id: "c_vid", src: { node: placed.nodeIds[0]! } },
      { op: "remove", id: rightId, ripple: true },
    ],
  })) as { created: string[] };
  expect(dupRes.created).toHaveLength(1);

  // fps rescale 30 -> 60 doubles start and dur
  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [{ op: "settings", fps: 60 }],
  });
  state = (await fx.call("timeline.read")) as typeof state;
  expect(state.clips.find((c) => c.id === "c_vid")).toMatchObject({
    start: 0,
    dur: 60,
    src: { hash: vidB.hash, node: placed.nodeIds[0] },
  });
  expect(state.clips.find((c) => c.id === "c_img")).toMatchObject({ start: 60, dur: 120 });

  // non-ripple remove leaves following clips in place; timeline.plan returns deterministic planHash
  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [{ op: "remove", id: "c_vid" }],
  });
  state = (await fx.call("timeline.read")) as typeof state;
  expect(state.clips.find((c) => c.id === "c_img")?.start).toBe(60);
  const plan = (await fx.call("timeline.plan")) as { planHash: string; media: Record<string, unknown> };
  expect(plan.planHash).toMatch(/^[0-9a-f]{64}$/);
  expect(plan.media[imgA.hash]).toBeDefined();
});

it("returns exact error codes (invalid_op, not_found, overlap, track_kind, locked, limit, violation) with all-or-nothing atomicity", async () => {
  const fx = await hostFixture();
  const vid = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 5000 });
  const aud = await registerBlob(fx, "audio", "mp3", "audio/mpeg", { durationMs: 5000 });

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "v1", kind: "video" },
      { op: "track_add", id: "v_locked", kind: "video" },
      { op: "track_set", id: "v_locked", locked: true },
      { op: "place", track: "v1", start: 0, clip: { id: "c1", type: "media", mediaKind: "video", dur: 60, src: vid } },
    ],
  });

  const expectErr = async (ops: unknown[], code: string, opIndex = 0) => {
    const res = (await fx.call("timeline.edit", { clientId: "client-a", actor: "person:test", ops })) as {
      error?: { code: string; op_index: number; message: string };
    };
    expect(res.error).toMatchObject({ code, op_index: opIndex });
  };

  await expectErr([{ op: "track_remove", id: "v1" }], "invalid_op");
  await expectErr([{ op: "move", id: "missing_clip", start: 10 }], "not_found");
  await expectErr(
    [{ op: "place", track: "v1", start: 30, clip: { type: "media", mediaKind: "video", dur: 60, src: vid } }],
    "overlap",
  );
  await expectErr(
    [{ op: "place", track: "v1", start: 60, clip: { type: "media", mediaKind: "audio", dur: 60, src: aud } }],
    "track_kind",
  );
  await expectErr(
    [{ op: "place", track: "v_locked", start: 0, clip: { type: "media", mediaKind: "video", dur: 30, src: vid } }],
    "locked",
  );
  await expectErr(
    Array.from({ length: 65 }, (_, i) => ({ op: "track_add", kind: "caption", name: `C${i}` })),
    "limit",
    64,
  );
  await expectErr([{ op: "set", id: "c1", patch: { gain: 99 } }], "violation");

  // Batch atomicity: valid op #0 + failing op #1 leaves zero changes from op #0
  await expectErr(
    [
      { op: "track_add", id: "should_rollback", kind: "music" },
      { op: "move", id: "does_not_exist", start: 0 },
    ],
    "not_found",
    1,
  );
  const after = (await fx.call("timeline.read")) as { tracks: Array<{ id: string }> };
  expect(after.tracks.map((t) => t.id)).toEqual(["v1", "v_locked"]);
});

it("restores exact state including src across person undo/redo and reverts agent batches on run.undo", async () => {
  const fx = await hostFixture();
  const vidA = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 5000, bitrateKbps: 1000 });
  const vidB = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 6000, bitrateKbps: 2000 });

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "v1", kind: "video" },
      { op: "place", track: "v1", start: 0, clip: { id: "c1", type: "media", mediaKind: "video", dur: 60, src: vidA } },
    ],
  });
  const snap1 = await fx.call("timeline.read");

  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [{ op: "replace_source", id: "c1", src: vidB }],
  });
  const snap2 = await fx.call("timeline.read");
  expect(snap2).not.toEqual(snap1);

  await fx.call("undo.person", { clientId: "client-a" });
  expect(await fx.call("timeline.read")).toEqual(snap1);

  await fx.call("redo.person", { clientId: "client-a" });
  expect(await fx.call("timeline.read")).toEqual(snap2);

  // Agent run batch + run.undo
  await fx.call("run.begin", { runId: "run_1", actor: "agent:run_1" });
  await fx.call("timeline.edit", {
    actor: "agent:run_1",
    runId: "run_1",
    ops: [{ op: "place", track: "v1", start: 60, clip: { id: "c_agent", type: "media", mediaKind: "video", dur: 45, src: vidA } }],
  });
  await fx.call("run.end", { runId: "run_1", outcome: "completed" });
  expect(((await fx.call("timeline.read")) as { clips: unknown[] }).clips).toHaveLength(2);

  await fx.call("run.undo", { runId: "run_1" });
  expect(await fx.call("timeline.read")).toEqual(snap2);
});

it("validates a transition macro batch [move B earlier by F, set B.transition] as a whole in one undo step", async () => {
  const fx = await hostFixture();
  const vidA = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 5000 });
  const vidB = await registerBlob(fx, "video", "mp4", "video/mp4", { durationMs: 5000 });
  await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "track_add", id: "v1", kind: "video" },
      { op: "place", track: "v1", start: 0, clip: { id: "c1", type: "media", mediaKind: "video", dur: 60, src: vidA } },
      { op: "place", track: "v1", start: 60, clip: { id: "c2", type: "media", mediaKind: "video", dur: 60, src: vidB } },
    ],
  });
  const before = await fx.call("timeline.read");
  const res = (await fx.call("timeline.edit", {
    clientId: "client-a",
    actor: "person:test",
    ops: [
      { op: "move", id: "c2", start: 48 },
      { op: "set", id: "c2", patch: { transition: { kind: "dissolve", frames: 12 } } },
    ],
  })) as { applied?: number; error?: unknown };
  expect(res.error).toBeUndefined();
  expect(res.applied).toBe(2);
  await fx.call("undo.person", { clientId: "client-a" });
  expect(await fx.call("timeline.read")).toEqual(before);
});
