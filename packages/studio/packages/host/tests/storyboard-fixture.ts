import type { MotionClip, SceneStatus, StoryboardScene, Timeline } from "exec-video/model";
import { hostFixture } from "./fixtures";

export const html = (w: string) => `<template><style>#root{position:absolute;inset:0}</style><div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 id="t">${w}</h1></div><script>const tl = gsap.timeline({ paused: true }); const title = ExecKit.param('title', '${w}'); document.querySelector('#t').textContent = title; tl.from('#t', { opacity: 0, duration: 0.4 }, 0); window.__timelines["$ID"] = tl;</script></template>`;

export type Scene = StoryboardScene & { status: SceneStatus };

export async function film() {
  const fx = await hostFixture();
  const agent = (tool: string, args: Record<string, unknown>) =>
    fx.call("tool.call", { actor: "agent:mcp:sb", tool, args }) as Promise<any>;
  const ids: string[] = [];
  for (const [i, w] of ["Intro", "Demo", "Outro"].entries()) {
    ids.push((await agent("video_motion_write", { html: html(w), place: { start: i * 90, dur: 90 }, name: w })).clip.id);
  }
  const person = (edits: unknown[]) =>
    fx.call("timeline.edit", { actor: "person:test", clientId: "client-a", ops: edits.map((edit) => ({ op: "storyboard", edit })) }) as Promise<any>;
  const board = async () =>
    ((await agent("video_timeline_read", { include: ["storyboard"] })) as { storyboard: Scene[] }).storyboard;
  const clip = async (id: string) => ((await fx.call("timeline.read")) as Timeline).clips.find((c) => c.id === id) as MotionClip;
  await person(["Intro", "Demo", "Outro"].map((beat, i) => ({ kind: "add", id: `s${i + 1}`, beat, plannedDurF: 90, clipIds: [ids[i]] })));
  return { fx, agent, ids, person, board, clip };
}
