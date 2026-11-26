import type { Timeline } from "exec-video/model";
import { expect, it } from "vitest";
import { film, html } from "./storyboard-fixture";

async function approved() {
  const f = await film();
  const edit = (ops: unknown[]) =>
    f.fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops }) as Promise<any>;
  const read = () => f.fx.call("timeline.read") as Promise<Timeline>;
  const states = async () => (await f.board()).map((s) => s.status.approval);
  const approveAll = async () => {
    const b = await f.board();
    await f.person(b.map((s) => ({ kind: "approve", id: s.id, reviewed: s.status.revision })));
  };
  const overlay = async (track: string, start: number, dur: number) => {
    await edit([{ op: "track_add", id: track, kind: "motion", name: track }]);
    return (await f.agent("video_motion_write", { html: html(track), place: { track, start, dur }, name: track })).clip.id as string;
  };
  return { ...f, edit, read, states, approveAll, overlay };
}

it("an unlinked overlay on the scene's range changes that scene's approval and nothing else", async () => {
  const s = await approved();
  await s.approveAll();
  const id = await s.overlay("t_over", 100, 30);
  expect(await s.states()).toEqual(["approved", "stale", "approved"]);
  await s.approveAll();
  await s.edit([{ op: "set", id, patch: { name: "Renamed overlay" } }]);
  expect(await s.states()).toEqual(["approved", "stale", "approved"]);
  await s.approveAll();
  await s.edit([{ op: "move", id, start: 200 }]);
  expect(await s.states()).toEqual(["approved", "stale", "stale"]);
});

it("relative stacking order of overlapping tracks matters, unrelated track moves do not", async () => {
  const s = await approved();
  await s.overlay("t_over", 100, 30);
  await s.overlay("t_early", 0, 30);
  await s.approveAll();
  // t_early only overlaps scene 1. Moving it between the two tracks that overlap scene 2 changes nothing for scene 2.
  const order = (await s.read()).tracks.map((t) => t.id);
  const main = order.find((id) => id !== "t_over" && id !== "t_early")!;
  await s.edit([{ op: "track_move", id: "t_early", to: order.indexOf(main) + 1 }]);
  expect((await s.states())[1]).toBe("approved");
  await s.approveAll();
  await s.edit([{ op: "track_move", id: "t_over", to: 0 }]);
  expect((await s.states())[1]).toBe("stale");
});

it("output size and a visible track's mute mark rendered scenes, track names and locks do not", async () => {
  const s = await approved();
  await s.approveAll();
  const track = (await s.read()).tracks[0]!.id;
  await s.edit([{ op: "track_set", id: track, name: "Renamed", locked: true }]);
  expect(await s.states()).toEqual(["approved", "approved", "approved"]);
  await s.edit([{ op: "settings", width: 1280, height: 720 }]);
  expect(await s.states()).toEqual(["stale", "stale", "stale"]);
});

it("distinguishes a plan approval from a rendered approval, and records whether a still was seen", async () => {
  const s = await approved();
  await s.person([{ kind: "add", id: "p1", beat: "Plan only", plannedDurF: 60 }]);
  let plan = (await s.board()).find((x) => x.id === "p1")!;
  expect(plan.status).toMatchObject({ kind: "plan", approval: "none" });
  await s.person([{ kind: "approve", id: "p1", reviewed: plan.status.revision }]);
  expect((await s.board()).find((x) => x.id === "p1")!.status).toMatchObject({ kind: "plan", approval: "approved" });
  await s.person([{ kind: "update", id: "p1", patch: { plannedDurF: 90 } }]);
  expect((await s.board()).find((x) => x.id === "p1")!.status.approval).toBe("stale");
  await s.person([{ kind: "update", id: "p1", patch: { plannedDurF: 60, clipIds: [s.ids[0]] } }]);
  plan = (await s.board()).find((x) => x.id === "p1")!;
  expect(plan.status).toMatchObject({ kind: "visual", approval: "stale" });
  const first = (await s.board())[0]!;
  await s.person([{ kind: "approve", id: "s1", reviewed: first.status.revision }]);
  expect((await s.board())[0]!.status).toMatchObject({ kind: "visual", approval: "approved", approvedWithStill: false });
  // Planned length of a rendered scene is not a render input.
  await s.person([{ kind: "update", id: "s1", patch: { plannedDurF: 45 } }]);
  expect((await s.board())[0]!.status.approval).toBe("approved");
});

it("only a person can approve or unapprove", async () => {
  const s = await approved();
  await s.approveAll();
  const asAgent = (edit: unknown) => s.agent("video_timeline_edit", { ops: [{ op: "storyboard", edit }] });
  await expect(asAgent({ kind: "unapprove", id: "s1" })).rejects.toThrow(/only a person/);
  expect(await s.states()).toEqual(["approved", "approved", "approved"]);
});

it("refuses an edit that would make the board too large, with a useful message, and keeps the board", async () => {
  const s = await approved();
  const reviewed = (await s.board())[0]!.status.revision;
  const note = "x".repeat(1900);
  let refusal: any;
  let added = 0;
  for (let i = 0; i < 400 && !refusal; i++) {
    const id = `s${(i % 3) + 1}`;
    const res = await s.person([{ kind: "comment", id, text: note + i, reviewed }]);
    if (res.error) refusal = res.error; else added++;
  }
  expect(refusal).toMatchObject({ code: "invalid_op", message: expect.stringMatching(/too large \(\d+ of 256 KiB\)/) });
  expect(added).toBeGreaterThan(50);
  const board = await s.board();
  expect(board.reduce((n, x) => n + x.feedback.length, 0)).toBe(added);
  // Removing a note room is possible: resolving and removing a scene still works.
  expect(await s.person([{ kind: "remove", id: "s3" }])).toMatchObject({ applied: 1 });
});
