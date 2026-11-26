import { writeOnce } from "@exec-studio/project/files";
import { computeImageHash } from "@exec-studio/scene-graph";
import type { MotionClip, Timeline } from "exec-video/model";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

const html = (extra: string) => `<template>
  <style>#root { position: absolute; inset: 0; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 id="title">x</h1></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const size = ExecKit.param('size', 10);
    ${extra}
    document.querySelector('#title').textContent = ExecKit.param('title', 'T');
    tl.to('#title', { opacity: 1, duration: 4 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;
const DEFS = [
  { key: "title", type: "text", label: "Title", default: "T" },
  { key: "size", type: "number", label: "Size", default: 10, min: 0, max: 100 },
];
const defsNarrow = [DEFS[0], { ...DEFS[1], max: 20 }];

type Fx = Awaited<ReturnType<typeof hostFixture>>;
async function seed(fx: Fx, id: string, track: string, start: number, body: string, extra: Record<string, unknown>, params: Record<string, unknown>) {
  const text = html(body);
  const bytes = Buffer.from(text, "utf8");
  const hash = computeImageHash(bytes);
  await writeOnce(fx.projectDir, `media/${hash.slice(0, 2)}/${hash}.html`, text);
  const tl = (await fx.call("timeline.read")) as Timeline;
  const ops: unknown[] = tl.tracks.some((t) => t.id === track) ? [] : [{ op: "track_add", id: track, kind: "motion", name: track }];
  ops.push({
    op: "place", track, start,
    clip: {
      id, type: "motion", name: id, blockId: null, source: { hash, ext: "html", bytes: bytes.length }, revision: 1, dur: 60,
      scope: "full", paramDefs: DEFS, params, assets: {}, ...extra,
    },
  });
  await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops });
}
const edit = (fx: Fx, ops: unknown[]) => fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops }) as Promise<any>;
const clipOf = async (fx: Fx, id: string) => ((await fx.call("timeline.read")) as Timeline).clips.find((c) => c.id === id) as MotionClip;
const write = (fx: Fx, args: Record<string, unknown>) =>
  fx.call("tool.call", { actor: "agent:mcp:test", tool: "video_motion_write", args }) as Promise<any>;
const version = async (fx: Fx, clip: string) =>
  ((await fx.call("tool.call", { actor: "agent:mcp:test", tool: "video_timeline_read", args: { clip, source: true } })) as any).motion.version as string;

it("keeps identical-markup sources in different groups apart", async () => {
  const fx = await hostFixture();
  await seed(fx, "a1", "m1", 0, "", { sourceGroupId: "gA", sourcePath: "a.html" }, { title: "A", size: 10 });
  await seed(fx, "b1", "m2", 0, "", { sourceGroupId: "gB", sourcePath: "b.html" }, { title: "B", size: 10 });
  expect((await clipOf(fx, "a1")).sourceGroupId).toBe("gA"); // persisted
  const res = await write(fx, { clip: "a1", html: html("// v2"), expected_version: await version(fx, "a1"), shared_scope: "all" });
  expect(res.affected_clips).toBeUndefined();
  expect((await clipOf(fx, "b1")).source.hash).not.toBe((await clipOf(fx, "a1")).source.hash);
  expect((await clipOf(fx, "b1")).sourceGroupId).toBe("gB");
});

it("does not group legacy clips that have neither group id nor path", async () => {
  const fx = await hostFixture();
  await seed(fx, "l1", "m1", 0, "", {}, { title: "A", size: 10 });
  await seed(fx, "l2", "m2", 0, "", {}, { title: "B", size: 10 });
  const res = await write(fx, { clip: "l1", html: html("// v2"), expected_version: await version(fx, "l1"), shared_scope: "all" });
  expect(res.affected_clips).toBeUndefined();
});

it("propagates by group, clears stale source metadata and regroups; single writes detach", async () => {
  const fx = await hostFixture();
  const beats = [{ id: "b", label: "B", startMs: 0, durationMs: 1000 }];
  const meta = { sourceGroupId: "gA", sourcePath: "a.html", sourceDurationMs: 4000, beats };
  await seed(fx, "a1", "m1", 0, "", meta, { title: "A1", size: 10 });
  await seed(fx, "a2", "m2", 0, "", meta, { title: "A2", size: 10 });
  const res = await write(fx, { clip: "a1", html: html("// v2"), expected_version: await version(fx, "a1"), shared_scope: "all" });
  expect(res.affected_clips).toEqual(["a1", "a2"]);
  const [a1, a2] = [await clipOf(fx, "a1"), await clipOf(fx, "a2")];
  for (const c of [a1, a2]) expect(c).not.toHaveProperty("beats");
  for (const c of [a1, a2]) expect(c).not.toHaveProperty("sourceDurationMs");
  for (const c of [a1, a2]) expect(c).not.toHaveProperty("sourcePath");
  expect(a1.sourceGroupId).toBeDefined();
  expect(a2.sourceGroupId).toBe(a1.sourceGroupId);
  const single = await write(fx, { clip: "a1", html: html("// v3"), expected_version: await version(fx, "a1") });
  expect(single.affected_clips).toBeUndefined();
  expect((await clipOf(fx, "a1")).sourceGroupId).toBeUndefined();
  expect((await clipOf(fx, "a2")).sourceGroupId).toBe(a1.sourceGroupId);
});

it("checks peers: peer-only layers/params and invalid peer values conflict, and nothing changes", async () => {
  const fx = await hostFixture();
  const meta = { sourceGroupId: "gA" };
  await seed(fx, "a1", "m1", 0, "", meta, { title: "A1", size: 10 });
  await seed(fx, "a2", "m2", 0, "", meta, { title: "Peer text", size: 50 });
  const before = await clipOf(fx, "a2");
  const res = await write(fx, {
    clip: "a1", html: html("// v2"), params_def: defsNarrow, expected_version: await version(fx, "a1"), shared_scope: "all",
  });
  expect(res.conflict).toMatchObject({ code: "would_discard", params: ["size"], clips: ["a2"] });
  expect(await clipOf(fx, "a2")).toEqual(before);
  expect((await clipOf(fx, "a1")).revision).toBe(1);
  const ok = await write(fx, {
    clip: "a1", html: html("// v2"), params_def: defsNarrow, expected_version: await version(fx, "a1"), shared_scope: "all", allow_discard: true,
  });
  expect(ok.affected_clips).toEqual(["a1", "a2"]);
  expect((await clipOf(fx, "a2")).params).toEqual({ title: "Peer text", size: 10 }); // only the invalid key resets
});

it("keeps source metadata and grouping for an all-placements control edit", async () => {
  const fx = await hostFixture();
  const beats = [{ id: "intro", label: "Intro", startMs: 250, durationMs: 500 }];
  const meta = { sourceGroupId: "gA", sourcePath: "a.html", sourceDurationMs: 4000, beats };
  await seed(fx, "a1", "m1", 0, "", meta, { title: "A1", size: 10 });
  await seed(fx, "a2", "m2", 0, "", meta, { title: "A2", size: 20 });
  const res = await write(fx, {
    clip: "a1", html: html(""), params: { size: 30 }, expected_version: await version(fx, "a1"), shared_scope: "all",
  });
  expect(res.affected_clips).toEqual(["a1", "a2"]);
  expect(await clipOf(fx, "a1")).toMatchObject({ ...meta, params: { title: "A1", size: 30 } });
  expect(await clipOf(fx, "a2")).toMatchObject({ ...meta, params: { title: "A2", size: 30 } });
});

it("pins legacy source length on split and trim, and bounds end-trim by the source", async () => {
  const fx = await hostFixture();
  await seed(fx, "l1", "m1", 0, "", {}, { title: "A", size: 10 }); // 60f = 2000ms @30fps
  expect(await edit(fx, [{ op: "split", id: "l1", at: 30, right_id: "l2" }])).toMatchObject({ applied: 1 });
  expect(await clipOf(fx, "l1")).toMatchObject({ dur: 30, sourceDurationMs: 2000 });
  expect(await clipOf(fx, "l2")).toMatchObject({ start: 30, dur: 30, inMs: 1000, sourceDurationMs: 2000 });
  expect(await edit(fx, [{ op: "trim", id: "l1", edge: "end", to: 90 }])).toMatchObject({
    error: { code: "invalid_op", message: expect.stringContaining("past the end") },
  });
  expect(await edit(fx, [{ op: "trim", id: "l2", edge: "end", to: 45 }])).toMatchObject({ applied: 1 });
  expect(await clipOf(fx, "l2")).toMatchObject({ dur: 15, sourceDurationMs: 2000 });
});
