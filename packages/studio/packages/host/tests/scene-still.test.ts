import { computeImageHash } from "@exec-studio/scene-graph";
import { mediaRelativePath } from "@exec-studio/project";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { film, html } from "./storyboard-fixture";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGP4zwACTGQA/wH/l2u8sAAAAABJRU5ErkJggg==", "base64");
const HASH = computeImageHash(new Uint8Array(PNG));

async function setup() {
  const f = await film();
  const board = f.board;
  const commitArgs = (revision: string, atF = 135) => ({
    clientId: "client-a", actor: "person:test", sceneId: "s2", expectedRevision: revision, atF,
    hash: HASH, ext: "png", mime: "image/png", bytes: PNG.length, width: 2, height: 2, source: "derived",
  });
  const blob = async () => {
    const path = join(f.fx.projectDir, mediaRelativePath(HASH, "png"));
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, PNG);
  };
  const hasRecord = () => f.fx.runtime.projects.get(f.fx.projectId)!.project.media.has(HASH);
  return { ...f, board, commitArgs, blob, hasRecord };
}

it("renders, registers and attaches a still for the revision the person is viewing, and keeps approval", async () => {
  const s = await setup();
  const first = await s.board();
  await s.person(first.map((x) => ({ kind: "approve", id: x.id, reviewed: x.status.revision })));
  const rev = first[1]!.status.revision;
  const begun = await s.fx.call("timeline.still_begin", { sceneId: "s2", expectedRevision: rev, atF: 135 }) as any;
  expect(begun.stale).toBe(false);
  expect(begun.look.html).toContain("Demo");
  await s.blob();
  const done = await s.fx.call("timeline.still_commit", s.commitArgs(rev)) as any;
  expect(done.stale).toBe(false);
  expect(s.hasRecord()).toBe(true);
  let now = await s.board();
  expect(now[1]!.status.keyframe).toMatchObject({ hash: HASH, atF: 135, revision: rev, current: true });
  expect(now.map((x) => x.status.approval)).toEqual(["approved", "approved", "approved"]);
  // Rendering again keeps the approval too.
  expect((await s.fx.call("timeline.still_commit", s.commitArgs(rev, 120)) as any).stale).toBe(false);
  expect((await s.board())[1]!.status).toMatchObject({ approval: "approved", keyframe: { atF: 120, current: true } });

  await s.fx.call("project.close", { clientId: "client-a" });
  await s.fx.call("project.unload");
  await s.fx.runtime.dispatch("project.open", { projectDir: s.fx.projectDir, wiringDir: s.fx.wiringDir, blobDir: s.fx.blobDir, clientId: "client-b", actor: "person:test" });
  now = await s.board();
  expect(now[1]!.status.keyframe).toMatchObject({ hash: HASH, current: true });
  expect(s.hasRecord()).toBe(true);
});

it("refuses a still for a stale revision or a frame outside the scene, and publishes nothing", async () => {
  const s = await setup();
  const first = await s.board();
  const rev = first[1]!.status.revision;
  expect(await s.fx.call("timeline.still_begin", { sceneId: "s2", expectedRevision: first[0]!.status.revision, atF: 135 })).toMatchObject({ stale: true, revision: rev });
  await expect(s.fx.call("timeline.still_begin", { sceneId: "s2", expectedRevision: rev, atF: 10 })).rejects.toThrow(/not in this scene/);
  await expect(s.fx.call("timeline.still_begin", { sceneId: "nope", expectedRevision: rev, atF: 135 })).rejects.toThrow(/no longer exists/);

  // The scene is revised while the frame is being captured.
  await s.fx.call("timeline.still_begin", { sceneId: "s2", expectedRevision: rev, atF: 135 });
  await s.blob();
  const src = await s.agent("video_timeline_read", { clip: s.ids[1], source: true });
  await s.agent("video_motion_write", { clip: s.ids[1], html: html("Demo, revised"), expected_version: src.motion.version });
  expect(await s.fx.call("timeline.still_commit", s.commitArgs(rev))).toMatchObject({ stale: true });
  expect(s.hasRecord()).toBe(false);
  expect((await s.board())[1]!.status.keyframe).toBeUndefined();
  await expect(s.fx.call("timeline.still_commit", { ...s.commitArgs(rev), hash: "e".repeat(40) })).rejects.toThrow(/does not match/);
  expect(s.hasRecord()).toBe(false);
});
