import type { Timeline } from "exec-video/model";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";
import { film, html, type Scene } from "./storyboard-fixture";

it("persists scenes, binds approvals to the reviewed revision and marks only the changed scene stale", async () => {
  const { fx, agent, ids, person, board, clip } = await film();
  const first = await board();
  expect(first.map((s) => s.id)).toEqual(["s1", "s2", "s3"]);
  expect(first.map((s) => s.status.actual)).toEqual([{ startF: 0, durF: 90 }, { startF: 90, durF: 90 }, { startF: 180, durF: 90 }]);
  expect(await person(first.map((s) => ({ kind: "approve", id: s.id, reviewed: s.status.revision })))).toMatchObject({ applied: 3 });
  expect((await board()).map((s) => s.status.approval)).toEqual(["approved", "approved", "approved"]);

  const middle = first[1]!;
  await person([{ kind: "comment", id: "s2", text: "Keep the zoom, pan right after the click", reviewed: middle.status.revision }]);
  const intro = await clip(ids[0]!);
  const outro = await clip(ids[2]!);

  const plan = async () => (await fx.call("timeline.export_plan", { mode: "start", quality: "draft" })) as { spec: { durationF: number }; capturePage: { html: string } };
  const planBefore = await plan();
  expect(planBefore.capturePage.html).not.toContain("Demo, panned");
  const src = await agent("video_timeline_read", { clip: ids[1], source: true });
  const written = await agent("video_motion_write", { clip: ids[1], html: html("Demo, panned"), expected_version: src.motion.version });
  expect(written.conflict).toBeUndefined();

  const planAfter = await plan();
  expect(planAfter.capturePage.html).toContain("Demo, panned");
  expect(planAfter.spec.durationF).toBe(planBefore.spec.durationF);
  for (const word of ["Intro", "Outro"]) expect(planAfter.capturePage.html).toContain(word);

  const after = await board();
  expect(after.map((s) => s.status.approval)).toEqual(["approved", "stale", "approved"]);
  expect(after[1]!.status.feedback[0]).toMatchObject({ text: expect.stringContaining("pan right"), outdated: true, revision: middle.status.revision });
  expect(await clip(ids[0]!)).toEqual(intro);
  expect(await clip(ids[2]!)).toEqual(outro);

  // Approving the version the person saw, not the revised one, is refused.
  expect(await person([{ kind: "approve", id: "s2", reviewed: middle.status.revision }])).toMatchObject({ error: { code: "violation" } });
  expect(await person([{ kind: "approve", id: "s2", reviewed: after[1]!.status.revision }])).toMatchObject({ applied: 1 });

  await person([{ kind: "reorder", ids: ["s3", "s1", "s2"] }]);
  const before = await board();
  await fx.call("project.close", { clientId: "client-a" });
  await fx.call("project.unload");
  await fx.runtime.dispatch("project.open", { projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-b", actor: "person:test" });
  expect(await board()).toEqual(before);
  expect((await board()).map((s) => s.id)).toEqual(["s3", "s1", "s2"]);
  expect((await board()).map((s) => s.status.approval)).toEqual(["approved", "approved", "approved"]);
  expect((await board()).find((s) => s.id === "s2")!.feedback).toHaveLength(1);
});

it("marks a scene stale when its timing changes, and rejects invalid edits atomically", async () => {
  const { fx, ids, person, board } = await film();
  const first = await board();
  await person(first.map((s) => ({ kind: "approve", id: s.id, reviewed: s.status.revision })));
  await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops: [{ op: "move", id: ids[2], start: 200 }] });
  expect((await board()).map((s) => s.status.approval)).toEqual(["approved", "approved", "stale"]);

  const sizeBefore = (await board()).length;
  expect(await person([{ kind: "add", beat: "ok", plannedDurF: 30 }, { kind: "reorder", ids: ["s1"] }])).toMatchObject({ error: { code: "invalid_op", op_index: 1 } });
  expect(await person([{ kind: "update", id: "nope", patch: { beat: "x" } }])).toMatchObject({ error: { code: "not_found" } });
  expect(await person([{ kind: "add", beat: "   ", plannedDurF: 30 }])).toMatchObject({ error: { code: "invalid_op" } });
  expect((await board()).length).toBe(sizeBefore);

  await fx.call("undo.person", { clientId: "client-a" });
  expect((await board()).map((s) => s.status.approval)).toEqual(["approved", "approved", "approved"]);
});

it("lets an agent edit the plan before clips exist, with the draft duration as the plan", async () => {
  const fx = await hostFixture();
  const res = await fx.call("tool.call", {
    actor: "agent:mcp:sb", tool: "video_timeline_edit",
    args: { ops: [{ op: "storyboard", edit: { kind: "add", id: "hook", beat: "Hook", copy: "Ship faster", plannedDurF: 120 } }] },
  }) as { applied: number };
  expect(res.applied).toBe(1);
  const read = await fx.call("tool.call", { actor: "agent:mcp:sb", tool: "video_timeline_read", args: { include: ["storyboard"] } }) as { storyboard: Scene[] };
  expect(read.storyboard[0]).toMatchObject({ id: "hook", plannedDurF: 120, status: { approval: "none", missingClipIds: [] } });
  expect(read.storyboard[0]!.status.actual).toBeUndefined();
});

it("takes approval and note authorship from the caller, never the payload", async () => {
  const { fx, agent, person, board } = await film();
  const [first] = await board();
  const asAgent = (edit: unknown) =>
    agent("video_timeline_edit", { ops: [{ op: "storyboard", edit }] }) as Promise<any>;
  await expect(asAgent({ kind: "approve", id: "s1", reviewed: first!.status.revision })).rejects.toThrow(/only a person/);
  await expect(fx.call("tool.call", { actor: "agent:mcp:sb", tool: "video_timeline_edit", args: { ops: [{ op: "storyboard", edit: { kind: "approve", id: "s1", reviewed: first!.status.revision } }] } })).rejects.toThrow(/only a person/);
  expect((await board())[0]!.status.approval).toBe("none");

  await asAgent({ kind: "comment", id: "s1", by: "person", text: "Agent note", reviewed: first!.status.revision });
  await person([{ kind: "comment", id: "s1", by: "agent", text: "Person note", reviewed: first!.status.revision }]);
  expect((await board())[0]!.feedback.map((f) => [f.by, f.text])).toEqual([["agent", "Agent note"], ["person", "Person note"]]);
});

it("binds the still to the revision it shows, and track settings and reorder follow the review rules", async () => {
  const { fx, ids, person, board, clip } = await film();
  const first = await board();
  const rev = first[1]!.status.revision;
  const still = { hash: "c".repeat(40), ext: "png", atF: 135, revision: rev };
  await person(first.map((s) => ({ kind: "approve", id: s.id, reviewed: s.status.revision })));
  expect(await person([{ kind: "update", id: "s2", patch: { keyframe: still } }])).toMatchObject({ applied: 1 });
  let now = await board();
  expect(now.map((s) => s.status.approval)).toEqual(["approved", "approved", "approved"]);
  expect(now[1]!.status.keyframe).toMatchObject({ hash: still.hash, revision: rev, current: true });
  expect(await person([{ kind: "update", id: "s1", patch: { keyframe: { ...still, revision: "sr2:0000000000000000" } } }])).toMatchObject({ error: { code: "violation" } });

  const timing = [ids[0], ids[1], ids[2]].map(async (id) => (await clip(id!)).start);
  await person([{ kind: "reorder", ids: ["s3", "s2", "s1"] }]);
  expect(await Promise.all([ids[0], ids[1], ids[2]].map(async (id) => (await clip(id!)).start))).toEqual(await Promise.all(timing));

  const trackId = ((await fx.call("timeline.read")) as Timeline).clips.find((c) => c.id === ids[1])!.track;
  await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops: [{ op: "track_set", id: trackId, muted: true }] });
  now = await board();
  expect(now.map((s) => s.status.approval)).toEqual(["stale", "stale", "stale"]);
  expect(now.find((s) => s.id === "s2")!.status.keyframe!.current).toBe(false);
});
