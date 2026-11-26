import type { MotionClip, Timeline } from "exec-video/model";
import { expect, it, vi } from "vitest";
import { applyTimelineState, readTimeline } from "@exec-studio/project";
import { createOrigin, transact } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

const gate = vi.hoisted(() => ({ hold: false, entered: undefined as undefined | (() => void), release: undefined as undefined | Promise<void> }));
vi.mock("@exec-studio/project/files", async (orig) => {
  const real = await orig<typeof import("@exec-studio/project/files")>();
  return {
    ...real,
    writeOnce: async (...args: Parameters<typeof real.writeOnce>) => {
      if (gate.hold && String(args[1]).endsWith(".html")) {
        gate.entered?.();
        await gate.release;
      }
      return real.writeOnce(...args);
    },
  };
});

const html = (w: string) => `<template><style>#root{position:absolute;inset:0}</style><div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 id="t">${w}</h1></div><script>const tl = gsap.timeline({ paused: true }); const title = ExecKit.param('title', '${w}'); document.querySelector('#t').textContent = title; tl.from('#t', { opacity: 0, duration: 0.4 }, 0); window.__timelines["$ID"] = tl;</script></template>`;

async function setup() {
  const fx = await hostFixture();
  const call = (tool: string, args: Record<string, unknown>) =>
    fx.call("tool.call", { actor: "agent:mcp:race", tool, args }) as Promise<{ clip: MotionClip; conflict?: { code: string } }>;
  const ids: string[] = [];
  for (const [i, w] of ["A", "B", "C"].entries()) ids.push((await call("video_motion_write", { html: html(w), place: { start: i * 90, dur: 90 } })).clip.id);
  const read = async () => (await fx.call("timeline.read")) as Timeline;
  const clipOf = async (id: string) => (await read()).clips.find((c) => c.id === id) as MotionClip;
  // A synced remote edit lands directly in the shared doc, outside the host's dispatch queue.
  const remote = async (change: (t: Timeline) => void) => {
    const next = structuredClone(readTimeline(fx.session.project.doc));
    change(next);
    transact(fx.session.project, createOrigin({ actor: "person:remote", clientId: "remote", label: "Remote edit" }), () =>
      applyTimelineState(fx.session.project.doc, next));
  };
  const version = async (id: string) =>
    ((await fx.call("tool.call", { actor: "agent:mcp:race", tool: "video_timeline_read", args: { clip: id, source: true } })) as { motion: { version: string } }).motion.version;
  const duringWrite = async (args: Record<string, unknown>, edit: () => Promise<unknown>) => {
    const entered = new Promise<void>((r) => (gate.entered = r));
    let free!: () => void;
    gate.release = new Promise<void>((r) => (free = r));
    gate.hold = true;
    const pending = call("video_motion_write", args);
    pending.catch(() => undefined);
    await entered;
    await edit();
    gate.hold = false;
    free();
    return pending;
  };
  return { fx, call, ids, read, clipOf, remote, version, duringWrite };
}

it("keeps edits to other clips, and reports a conflict for the target, when they land during the write", async () => {
  const { ids, read, clipOf, remote, version, duringWrite } = await setup();
  const ok = await duringWrite({ clip: ids[1], html: html("B2"), expected_version: await version(ids[1]!) },
    () => remote((t) => { t.clips.find((c) => c.id === ids[2])!.start = 200; }));
  expect(ok.conflict).toBeUndefined();
  const after = await read();
  expect(after.clips.find((c) => c.id === ids[2])!.start).toBe(200);
  expect((after.clips.find((c) => c.id === ids[1]) as MotionClip).revision).toBe(2);

  const stale = await duringWrite({ clip: ids[1], html: html("B3"), expected_version: await version(ids[1]!) },
    () => remote((t) => { (t.clips.find((c) => c.id === ids[1]) as MotionClip).params.title = "Human"; }));
  expect(stale.conflict?.code).toBe("stale_version");
  const final = await clipOf(ids[1]!);
  expect(final.revision).toBe(2);
  expect(final.params.title).toBe("Human");
});

it("does not undo a move to another track at the same frame", async () => {
  const { ids, clipOf, remote, version, duringWrite } = await setup();
  const before = await clipOf(ids[1]!);
  const res = await duringWrite({ clip: ids[1], html: html("B2"), expected_version: await version(ids[1]!) }, () =>
    remote((t) => {
      t.tracks.push({ ...structuredClone(t.tracks.find((x) => x.id === before.track)!), id: "trk_other" });
      t.clips.find((c) => c.id === ids[1])!.track = "trk_other";
    }));
  expect(res.conflict?.code).toBe("stale_version");
  const after = await clipOf(ids[1]!);
  expect(after.track).toBe("trk_other");
  expect(after.start).toBe(before.start);
  expect(after.revision).toBe(1);
});

it("refuses to write into a track that was locked during the replacement", async () => {
  const { ids, clipOf, remote, version, duringWrite } = await setup();
  const before = await clipOf(ids[1]!);
  await expect(
    duringWrite({ clip: ids[1], html: html("B2"), expected_version: await version(ids[1]!) }, () =>
      remote((t) => { t.tracks.find((x) => x.id === before.track)!.locked = true; })),
  ).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("locked") });
  expect(await clipOf(ids[1]!)).toEqual(before);
});

it("a stale ui-demo replacement publishes no derived media record or clip change", async () => {
  const { fx, call, ids, clipOf, remote, version, duringWrite } = await setup();
  fx.session.autosave.paused = true;
  const graph = fx.session.editor.graph;
  const screen = graph.createNode("FRAME", graph.getPages()[0]!.id, {
    name: "Screen", width: 1280, height: 800,
    fills: [{ type: "SOLID", color: { r: 0.1, g: 0.1, b: 0.2, a: 1 }, opacity: 1, visible: true }],
    effects: [{ type: "BACKGROUND_BLUR", radius: 16, color: { r: 0, g: 0, b: 0, a: 0 }, offset: { x: 0, y: 0 }, spread: 0, visible: true }],
  });
  const field = graph.createNode("RECTANGLE", screen.id, { name: "Field", x: 40, y: 60, width: 300, height: 40 });
  // Enough layers that the exported markup exceeds the frame budget and falls back to a PNG.
  for (let i = 0; i < 400; i++) graph.createNode("RECTANGLE", screen.id, { name: `Row ${i}`, x: 10, y: i, width: 100, height: 1 });
  fx.session.binding.flush();
  const demo = await call("video_motion_write", { from_block: "ui-demo", params: { frame: screen.id, steps: "[]" }, place: { track: (await clipOf(ids[2]!)).track, start: 300, dur: 90 } });
  expect(demo.clip.blockId).toBe("ui-demo");
  expect(demo.clip.assets.frame).toMatchObject({ ext: "png" });
  // The screen changes, so a successful re-write would derive and register a new PNG.
  graph.updateNode(screen.id, { fills: [{ type: "SOLID", color: { r: 0.9, g: 0.2, b: 0.2, a: 1 }, opacity: 1, visible: true }] });
  graph.updateNode(field.id, { width: 200 });
  fx.session.binding.flush();
  const mediaBefore = [...fx.session.project.media.keys()];
  const before = await clipOf(demo.clip.id);

  // Re-rasterize the frame (a changed screen) while a human edits the clip.
  const res = await duringWrite({ clip: demo.clip.id, from_block: "ui-demo", params: { frame: screen.id, steps: "[]" }, expected_version: await version(demo.clip.id) },
    () => remote((t) => { (t.clips.find((c) => c.id === demo.clip.id) as MotionClip).params.steps = "[]  "; }));
  expect(res.conflict?.code).toBe("stale_version");
  expect([...fx.session.project.media.keys()]).toEqual(mediaBefore);
  expect(mediaBefore.length).toBeGreaterThan(0);
  expect((await clipOf(demo.clip.id)).revision).toBe(before.revision);
});

it("keeps a rename and other unrelated clip fields made during the write", async () => {
  const { ids, clipOf, remote, version, duringWrite } = await setup();
  const res = await duringWrite({ clip: ids[1], html: html("B2"), expected_version: await version(ids[1]!) }, () =>
    remote((t) => {
      const clip = t.clips.find((c) => c.id === ids[1])! as MotionClip & { failed?: boolean };
      clip.name = "Renamed in the timeline";
      clip.failed = false;
    }));
  expect(res.conflict).toBeUndefined();
  const after = await clipOf(ids[1]!);
  expect(after.name).toBe("Renamed in the timeline");
  expect(after.revision).toBe(2);
  expect(after.source.hash).toBe(res.clip.source.hash);
  expect((await duringWrite({ clip: ids[1], name: "Agent name", html: html("B3"), expected_version: await version(ids[1]!) }, () =>
    remote((t) => { t.clips.find((c) => c.id === ids[1])!.name = "Late rename"; }))).conflict).toBeUndefined();
  expect((await clipOf(ids[1]!)).name).toBe("Agent name");
});
