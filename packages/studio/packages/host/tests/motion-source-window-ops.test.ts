import { writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import type { MotionBeat, MotionClip, Timeline } from "exec-video/model";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

const BASE_HTML = `<template>
  <style>#root { position: absolute; inset: 0; color: var(--p-accent, #ffffff); }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <h1 id="title">Launch</h1>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const title = ExecKit.param('title', 'Launch');
    const accent = ExecKit.param('accent', '#3129ff');
    document.querySelector('#title').textContent = title;
    document.querySelector('#title').style.color = accent;
    tl.to('#title', { opacity: 1, duration: 4 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

const REVISED_HTML = `<template>
  <style>#root { position: absolute; inset: 0; color: var(--p-accent, #ffffff); }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <h1 id="title">Launch V2</h1>
    <p id="sub">Revised</p>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const title = ExecKit.param('title', 'Launch V2');
    const accent = ExecKit.param('accent', '#3129ff');
    document.querySelector('#title').textContent = title;
    document.querySelector('#title').style.color = accent;
    tl.to('#sub', { opacity: 1, duration: 4 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

const BEATS: MotionBeat[] = [
  { id: "b1", label: "Hook", startMs: 0, durationMs: 1000 },
  { id: "b2", label: "Reveal", startMs: 1000, durationMs: 2000 },
  { id: "b3", label: "Outro", startMs: 3000, durationMs: 1000 },
];

async function seedMotionClip(
  fx: Awaited<ReturnType<typeof hostFixture>>,
  opts: { id: string; track?: string; start: number; dur: number; inMs?: number; title?: string; accent?: string },
) {
  const bytes = Buffer.from(BASE_HTML, "utf8");
  const hash = computeImageHash(bytes);
  await writeOnce(fx.projectDir, `media/${hash.slice(0, 2)}/${hash}.html`, BASE_HTML);
  const track = opts.track ?? "m1";
  const tl = (await fx.call("timeline.read")) as Timeline;
  const ops: unknown[] = [];
  if (!tl.tracks.some((t) => t.id === track)) {
    ops.push({ op: "track_add", id: track, kind: "motion", name: track });
  }
  ops.push({
    op: "place",
    track,
    start: opts.start,
    clip: {
      id: opts.id,
      type: "motion",
      name: opts.id,
      blockId: null,
      source: { hash, ext: "html", bytes: bytes.length },
      revision: 1,
      dur: opts.dur,
      scope: "full",
      paramDefs: [
        { key: "title", type: "text", label: "Title", default: "Launch" },
        { key: "accent", type: "color", label: "Accent", default: "#3129ff" },
      ],
      params: { title: opts.title ?? "Launch", accent: opts.accent ?? "#3129ff" },
      assets: {},
      ...(opts.inMs !== undefined ? { inMs: opts.inMs } : {}),
      sourceDurationMs: 4000,
      sourcePath: "scenes/hero.html",
      beats: BEATS,
    },
  });
  const res = await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops });
  expect(res).toMatchObject({ applied: ops.length });
  return hash;
}

it("advances motion inMs on split and start-trim, preserves on end-trim/move/duplicate, and reverts on undo/redo", async () => {
  const fx = await hostFixture();
  await seedMotionClip(fx, { id: "c1", start: 30, dur: 120 }); // 1s..5s @ 30fps

  const edit = (ops: unknown[]) =>
    fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops }) as Promise<any>;
  const getClip = async (id: string) =>
    ((await fx.call("timeline.read")) as Timeline).clips.find((c) => c.id === id) as MotionClip;

  // Split at frame 60 (1s into clip) -> right clip gets inMs = 1000
  expect(await edit([{ op: "split", id: "c1", at: 60, right_id: "c2" }])).toMatchObject({ applied: 1 });
  expect((await getClip("c1")).inMs).toBeUndefined();
  expect((await getClip("c2"))).toMatchObject({ start: 60, dur: 90, inMs: 1000, sourceDurationMs: 4000, sourcePath: "scenes/hero.html" });

  // Start-trim right clip forward by 15f (+500ms) -> inMs = 1500
  expect(await edit([{ op: "trim", id: "c2", edge: "start", to: 75 }])).toMatchObject({ applied: 1 });
  expect(await getClip("c2")).toMatchObject({ start: 75, dur: 75, inMs: 1500 });

  // Start-trim backward past 0ms fails cleanly
  expect(await edit([{ op: "trim", id: "c1", edge: "start", to: 15 }])).toMatchObject({
    error: { code: "invalid_op", message: expect.stringContaining("precedes motion start") },
  });

  // End-trim, move, and duplicate preserve inMs & metadata
  expect(await edit([{ op: "trim", id: "c2", edge: "end", to: 135 }])).toMatchObject({ applied: 1 });
  expect((await getClip("c2")).inMs).toBe(1500);
  expect(await edit([{ op: "move", id: "c2", start: 90 }])).toMatchObject({ applied: 1 });
  expect(await getClip("c2")).toMatchObject({ start: 90, dur: 60, inMs: 1500 });
  const dup = await edit([{ op: "duplicate", id: "c2", start: 180 }]);
  const dupClip = await getClip(dup.created[0]!);
  expect(dupClip).toMatchObject({ start: 180, dur: 60, inMs: 1500, sourceDurationMs: 4000, sourcePath: "scenes/hero.html" });

  // Undo duplicate + move + end-trim + start-trim restores c2.inMs === 1000, redo re-applies
  await fx.call("undo.person", { clientId: "client-a" });
  await fx.call("undo.person", { clientId: "client-a" });
  await fx.call("undo.person", { clientId: "client-a" });
  await fx.call("undo.person", { clientId: "client-a" });
  expect(await getClip("c2")).toMatchObject({ start: 60, dur: 90, inMs: 1000 });
  await fx.call("redo.person", { clientId: "client-a" });
  expect(await getClip("c2")).toMatchObject({ start: 75, dur: 75, inMs: 1500 });
});

it("returns in_ms, shared_clip_ids, and visible beats on source read, and respects shared_scope and stale version conflicts", async () => {
  const fx = await hostFixture();
  const baseHash = await seedMotionClip(fx, { id: "c1", track: "m1", start: 0, dur: 60, title: "Part One", accent: "#ff0000" });
  await seedMotionClip(fx, { id: "c2", track: "m1", start: 60, dur: 60, inMs: 1500, title: "Part Two", accent: "#00ff00" });
  await seedMotionClip(fx, { id: "c3", track: "m_locked", start: 0, dur: 60, title: "Locked Peer", accent: "#0000ff" });
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: [{ op: "track_set", id: "m_locked", locked: true }],
  });

  // Add & approve storyboard scenes for c1 and c2
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: [
      { op: "storyboard", edit: { kind: "add", id: "s1", beat: "Scene 1", plannedDurF: 60, clipIds: ["c1"] } },
      { op: "storyboard", edit: { kind: "add", id: "s2", beat: "Scene 2", plannedDurF: 60, clipIds: ["c2"] } },
    ],
  });
  const board0 = ((await fx.call("timeline.read", { include: ["storyboard"] })) as { storyboard: Array<{ id: string; status: { revision: string } }> }).storyboard;
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: board0.map((s) => ({ op: "storyboard", edit: { kind: "approve", id: s.id, reviewed: s.status.revision } })),
  });

  const readSource = (clip: string) =>
    fx.call("tool.call", { actor: "agent:mcp:test", tool: "video_timeline_read", args: { clip, source: true } }) as Promise<{
      motion: {
        version: string; in_ms: number; source_duration_ms?: number; source_path?: string;
        shared_clip_ids?: string[]; beats?: Array<{ id: string; startF: number; endF: number; clippedStart: boolean; clippedEnd: boolean }>;
      };
    }>;

  const src2 = await readSource("c2");
  expect(src2.motion.in_ms).toBe(1500);
  expect(src2.motion.source_duration_ms).toBe(4000);
  expect(src2.motion.source_path).toBe("scenes/hero.html");
  expect(src2.motion.shared_clip_ids).toEqual(["c1", "c2", "c3"]);
  // Window [1500ms..3500ms] overlaps b2 (1000..3000, clippedStart=true) and b3 (3000..4000, clippedEnd=true)
  expect(src2.motion.beats?.map((b) => ({ id: b.id, cs: b.clippedStart, ce: b.clippedEnd }))).toEqual([
    { id: "b2", cs: true, ce: false },
    { id: "b3", cs: false, ce: true },
  ]);

  // Changing inMs changes motionVersion -> stale_version conflict
  await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops: [{ op: "trim", id: "c2", edge: "start", to: 75 }] });
  const staleRes = await fx.call("tool.call", {
    actor: "agent:mcp:test", tool: "video_motion_write",
    args: { clip: "c2", html: REVISED_HTML, expected_version: src2.motion.version, shared_scope: "all" },
  }) as { conflict?: { code: string } };
  expect(staleRes.conflict?.code).toBe("stale_version");

  // Re-read fresh version and write with shared_scope: "all" -> updates c2 + c1, preserves c1's instance params, skips locked c3
  const freshSrc2 = await readSource("c2");
  const allRes = await fx.call("tool.call", {
    actor: "agent:mcp:test", tool: "video_motion_write",
    args: { clip: "c2", html: REVISED_HTML, expected_version: freshSrc2.motion.version, shared_scope: "all" },
  }) as { clip: MotionClip; source_hash: string; affected_clips?: string[] };
  expect(allRes.affected_clips).toEqual(["c2", "c1"]);
  const tlAfterAll = (await fx.call("timeline.read")) as Timeline;
  const c1 = tlAfterAll.clips.find((c) => c.id === "c1") as MotionClip;
  const c2 = tlAfterAll.clips.find((c) => c.id === "c2") as MotionClip;
  const c3 = tlAfterAll.clips.find((c) => c.id === "c3") as MotionClip;
  expect(c1.source.hash).toBe(allRes.source_hash);
  expect(c2.source.hash).toBe(allRes.source_hash);
  expect(c3.source.hash).toBe(baseHash); // locked track untouched
  expect(c1.params).toEqual({ title: "Part One", accent: "#ff0000" }); // peer overrides preserved
  expect(c2.params).toEqual({ title: "Part Two", accent: "#00ff00" });
  expect(c2.inMs).toBe(2000);

  // Approved storyboard scenes linked to c1 and c2 are now stale
  const boardAfter = ((await fx.call("timeline.read", { include: ["storyboard"] })) as { storyboard: Array<{ id: string; status: { approval: string } }> }).storyboard;
  expect(boardAfter.map((s) => s.status.approval)).toEqual(["stale", "stale"]);

  // Write with shared_scope: "single" detaches c1 from c2 without changing c2
  const freshSrc1 = await readSource("c1");
  const singleRes = await fx.call("tool.call", {
    actor: "agent:mcp:test", tool: "video_motion_write",
    args: { clip: "c1", html: REVISED_HTML.replace("Revised", "Solo"), expected_version: freshSrc1.motion.version, shared_scope: "single" },
  }) as { source_hash: string; affected_clips?: string[] };
  expect(singleRes.affected_clips).toBeUndefined();
  const afterSingle = await readSource("c1");
  expect(afterSingle.motion.shared_clip_ids).toBeUndefined();
});
