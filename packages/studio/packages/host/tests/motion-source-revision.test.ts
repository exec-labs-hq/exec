import type { MotionClip, Timeline } from "exec-video/model";
import { buildTemplateOps, getTemplate } from "exec-video/templates";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

const html = (word: string, extra = "") => `<template>
  <style>#root { position: absolute; inset: 0; } .t { font-size: 64px; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 class="t" id="t">${word}</h1></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const title = ExecKit.param('title', '${word}');
    ${extra}
    document.querySelector('#t').textContent = title;
    tl.from('#t', { y: 40, opacity: 0, duration: 0.4 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

type Written = { clip: MotionClip; version?: string; conflict?: { code: string; version?: string; layers?: string[]; params?: string[] } };
type Source = { motion: { version: string; html: string; clip: string; params: Record<string, unknown> } };

async function threeClips() {
  const fx = await hostFixture();
  const tool = (runId: string, name: string, args: Record<string, unknown>) =>
    runId === "run_a" || runId === "run_b"
      ? fx.call("tool.call", { actor: `agent:${runId}`, runId, tool: name, args })
      : fx.call("tool.call", { actor: `agent:mcp:${runId}`, tool: name, args });
  await fx.call("run.begin", { runId: "run_a", actor: "agent:run_a" });
  const ids: string[] = [];
  for (const [i, word] of ["Intro", "Demo", "Outro"].entries()) {
    const w = (await tool("run_a", "video_motion_write", {
      html: html(word), place: { start: i * 90, dur: 90 }, name: word,
    })) as Written;
    ids.push(w.clip.id);
  }
  await fx.call("run.end", { runId: "run_a", outcome: "completed" });
  const read = async () => (await fx.call("timeline.read")) as Timeline;
  const clip = async (id: string) => (await read()).clips.find((c) => c.id === id) as MotionClip;
  const source = async (id: string) =>
    (await fx.call("tool.call", { actor: "agent:mcp:r", tool: "video_timeline_read", args: { clip: id, source: true } })) as Source;
  return { fx, tool, ids, read, clip, source };
}

it("reads bounded source by clip id and replaces only the middle clip, undoably", async () => {
  const { fx, tool, ids, clip, source } = await threeClips();
  const [intro, , outro] = [await clip(ids[0]!), 0, await clip(ids[2]!)];
  const src = await source(ids[1]!);
  expect(src.motion.html).toContain("Demo");

  await fx.call("run.begin", { runId: "run_b", actor: "agent:run_b" });
  const w = (await tool("run_b", "video_motion_write", {
    clip: ids[1], html: html("Demo, faster"), expected_version: src.motion.version,
  })) as Written;
  await fx.call("run.end", { runId: "run_b", outcome: "completed" });
  expect(w.conflict).toBeUndefined();
  expect(w.clip.revision).toBe(2);
  expect(await clip(ids[0]!)).toEqual(intro);
  expect(await clip(ids[2]!)).toEqual(outro);
  expect((await source(ids[1]!)).motion.html).toContain("Demo, faster");

  await fx.call("run.undo", { runId: "run_b" });
  expect((await clip(ids[1]!)).revision).toBe(1);
  expect(await clip(ids[0]!)).toEqual(intro);
  expect((await source(ids[1]!)).motion.html).toContain("Demo");
  expect((await source(ids[1]!)).motion.html).not.toContain("faster");
});

it("rejects a stale write, then preserves the human parameter override on retry", async () => {
  const { fx, tool, ids, clip, source } = await threeClips();
  const stale = await source(ids[1]!);
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: [{ op: "set", id: ids[1], patch: { params: { title: "Human title" } } }],
  });
  const before = await clip(ids[1]!);

  const rejected = (await tool("run_s", "video_motion_write", {
    clip: ids[1], html: html("Agent"), expected_version: stale.motion.version,
  })) as Written;
  expect(rejected.conflict?.code).toBe("stale_version");
  expect(await clip(ids[1]!)).toEqual(before);

  const fresh = await source(ids[1]!);
  expect(fresh.motion.version).toBe(rejected.conflict?.version);
  const ok = (await tool("run_s", "video_motion_write", {
    clip: ids[1], html: html("Agent"), expected_version: fresh.motion.version,
  })) as Written;
  expect(ok.clip.params.title).toBe("Human title");
});

it("refuses to drop edited params when the new source no longer declares them", async () => {
  const { fx, tool, ids, clip, source } = await threeClips();
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: [{ op: "set", id: ids[1], patch: { params: { title: "Kept?" } } }],
  });
  const now = await source(ids[1]!);
  const refused = (await tool("run_c", "video_motion_write", {
    clip: ids[1], html: `<template><style>#root{position:absolute;inset:0}</style><div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"></div><script>const tl = gsap.timeline({ paused: true }); window.__timelines["$ID"] = tl;</script></template>`,
    expected_version: now.motion.version,
  })) as Written;
  expect(refused.conflict).toMatchObject({ code: "would_discard", params: ["title"] });
  expect((await clip(ids[1]!)).params.title).toBe("Kept?");
});

it("refuses to discard scene layers when replacing a templated clip's source", async () => {
  const fx = await hostFixture();
  await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops: buildTemplateOps(getTemplate("agent-relay")!) });
  const tl = (await fx.call("timeline.read")) as Timeline;
  const c = tl.clips.find((x): x is MotionClip => x.type === "motion" && x.scene !== undefined)!;
  const s = (await fx.call("tool.call", { actor: "agent:mcp:r", tool: "video_timeline_read", args: { clip: c.id, source: true } })) as Source;
  const res = (await fx.call("tool.call", {
    actor: "agent:mcp:w", tool: "video_motion_write",
    args: { clip: c.id, html: html("Plain"), expected_version: s.motion.version },
  })) as Written;
  expect(res.conflict?.code).toBe("would_discard");
  expect(res.conflict?.layers?.length).toBeGreaterThan(0);
  expect(((await fx.call("timeline.read")) as Timeline).clips.find((x) => x.id === c.id)).toEqual(c);
});

async function snapshot(fx: Awaited<ReturnType<typeof hostFixture>>) {
  const files = async (dir: string): Promise<string[]> => (await readdir(dir, { withFileTypes: true, recursive: true }).catch(() => []))
    .filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort();
  return { doc: Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("base64"), media: await files(join(fx.projectDir, "media")) };
}

it("refuses an existing-clip write without a current token, even with allow_discard, and changes nothing", async () => {
  const { fx, tool, ids, read, clip, source } = await threeClips();
  const stale = await source(ids[1]!);
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: [{ op: "set", id: ids[1], patch: { params: { title: "Human title" } } }],
  });
  const before = { timeline: await read(), state: await snapshot(fx) };
  const attempts: Record<string, unknown>[] = [
    { clip: ids[1], html: html("Agent") },
    { clip: ids[1], html: html("Agent"), allow_discard: true },
    { clip: ids[1], from_block: "title-kinetic", allow_discard: true },
    { clip: ids[1], html: html("Agent"), expected_version: stale.motion.version, allow_discard: true },
  ];
  for (const args of attempts) {
    const outcome = await tool("w", "video_motion_write", args).then((r) => r as Written, (e: Error) => e);
    if (outcome instanceof Error) expect(outcome.message).toMatch(/expected_version|video_timeline_read/);
    else expect(outcome.conflict?.code).toBe("stale_version");
    expect(await read()).toEqual(before.timeline);
    expect(await snapshot(fx)).toEqual(before.state);
  }
  expect((await clip(ids[1]!)).params.title).toBe("Human title");
  expect((await source(ids[1]!)).motion.html).toContain("Demo");
});

it("tells the caller how to get the token when it is missing", async () => {
  const { tool, ids } = await threeClips();
  await expect(tool("w", "video_motion_write", { clip: ids[1], html: html("Agent") }))
    .rejects.toThrow(/video_timeline_read with clip and source set to true/);
});

it("lets a current token plus allow_discard replace edited layers", async () => {
  const fx = await hostFixture();
  await fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops: buildTemplateOps(getTemplate("agent-relay")!) });
  const tl = (await fx.call("timeline.read")) as Timeline;
  const c = tl.clips.find((x): x is MotionClip => x.type === "motion" && x.scene !== undefined)!;
  const s = (await fx.call("tool.call", { actor: "agent:mcp:r", tool: "video_timeline_read", args: { clip: c.id, source: true } })) as Source;
  const res = (await fx.call("tool.call", {
    actor: "agent:mcp:w", tool: "video_motion_write",
    args: { clip: c.id, html: html("Plain"), expected_version: s.motion.version, allow_discard: true },
  })) as Written;
  expect(res.conflict).toBeUndefined();
  expect(res.clip.revision).toBe(c.revision + 1);
});
