import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { applyTimelineState, readTimeline } from "@exec-studio/project";
import { expect, it } from "vitest";
import { buildTemplateOps, getTemplate } from "exec-video/templates";
import { planTimelineExportOp } from "../src/ops/timeline-export";
import { hostFixture } from "./fixtures";

const MOTION_HTML = `<template>
  <style>#root { position: absolute; inset: 0; display: grid; place-items: center; } .headline { color: #ffffff; font-size: 64px; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><h1 class="headline" id="title">Title</h1></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    document.querySelector('#title').textContent = ExecKit.param('headline', 'Export');
    tl.from('#title', { opacity: 0, duration: 0.3 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

async function stageFakeBlob(
  fx: Awaited<ReturnType<typeof hostFixture>>,
  label: string,
  ext: "mp4" | "m4a",
  kind: "video" | "audio",
  extra: Record<string, unknown>,
): Promise<string> {
  const payload = Buffer.from(`fake-${label}-${ext}-payload`);
  const hash = createHash("sha1").update(payload).digest("hex");
  const dir = join(fx.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.${ext}`), payload);
  await fx.call("media.register", {
    hash,
    ext,
    kind,
    mime: kind === "video" ? "video/mp4" : "audio/mp4",
    bytes: payload.length,
    source: "imported",
    ...extra,
  });
  return hash;
}

it("refuses export start with agent_busy while an agent run lease is active and succeeds after run.end", async () => {
  const fx = await hostFixture();
  const vidHash = await stageFakeBlob(fx, "intro", "mp4", "video", {
    width: 1920, height: 1080, durationMs: 4000, fps: 30, hasAudio: true,
  });

  await fx.call("run.begin", { runId: "run_exp1", actor: "agent:run_exp1" });
  await fx.call("timeline.edit", {
    actor: "agent:run_exp1",
    runId: "run_exp1",
    ops: [
      { op: "track_add", id: "t_vid", kind: "video", name: "Main Video" },
      {
        op: "place",
        track: "t_vid",
        start: 0,
        clip: {
          id: "c_intro",
          type: "media",
          mediaKind: "video",
          name: "Intro Clip",
          dur: 90,
          src: { hash: vidHash, ext: "mp4", durationMs: 4000, w: 1920, h: 1080, hasAudio: true },
        },
      },
    ],
  });

  const estWhileRunning = (await fx.call("timeline.export_plan", {
    mode: "estimate", size: "project", fps: 30, quality: "standard",
  })) as { estSeconds: number; estPeakMb: number; motionSeconds: number; bytes: number };
  expect(estWhileRunning.estPeakMb).toBe(220);
  expect(estWhileRunning.bytes).toBeGreaterThan(0);

  await expect(
    fx.call("timeline.export_plan", { mode: "start", size: "project", fps: 30, quality: "standard" }),
  ).rejects.toMatchObject({
    code: "agent_busy",
    message: "The agent is still editing the timeline.",
  });

  await fx.call("run.end", { runId: "run_exp1", outcome: "completed" });
  const planned = (await fx.call("timeline.export_plan", {
    mode: "start", size: "project", fps: 30, quality: "standard",
  })) as {
    projectTitle: string;
    planHash: string;
    spec: { durationF: number; settings: { width: number; height: number; videoKbps: number } };
    clips: Array<{ id: string; name: string; hash?: string; ext?: string }>;
    motionSpans: unknown[];
  };

  expect(planned.projectTitle).toBe("Canvas");
  expect(planned.spec.durationF).toBe(90);
  expect(planned.spec.settings).toMatchObject({ width: 1920, height: 1080, videoKbps: 8000 });
  expect(planned.motionSpans).toEqual([]);
  expect(planned.clips).toEqual([
    expect.objectContaining({ id: "c_intro", name: "Intro Clip", hash: vidHash, ext: "mp4" }),
  ]);
  expect(planned.planHash).toMatch(/^[0-9a-f]{64}$/);
});

it("builds motion + caption capturePage, applies peaks-v1.bin ducking, and scales Draft to 720p", async () => {
  const fx = await hostFixture();
  const vidHash = await stageFakeBlob(fx, "broll", "mp4", "video", {
    width: 1920, height: 1080, durationMs: 5000, fps: 30, hasAudio: false,
  });
  const musicHash = await stageFakeBlob(fx, "bed", "m4a", "audio", { durationMs: 5000, hasAudio: true });
  const voiceHash = await stageFakeBlob(fx, "vo", "m4a", "audio", { durationMs: 2000, hasAudio: true });

  const peaksDir = join(fx.projectDir, "media", "derived", voiceHash);
  await mkdir(peaksDir, { recursive: true });
  const peaks = new Uint8Array(100);
  peaks.fill(80, 10, 90);
  await writeFile(join(peaksDir, "peaks-v1.bin"), peaks);
  const proxyDir = join(fx.projectDir, "media", "derived", vidHash);
  await mkdir(proxyDir, { recursive: true });
  await writeFile(join(proxyDir, "proxy-v1.mp4"), new Uint8Array([1, 2, 3, 4]));

  await fx.call("run.begin", { runId: "run_exp2", actor: "agent:run_exp2" });
  await fx.call("tool.call", {
    actor: "agent:run_exp2",
    runId: "run_exp2",
    tool: "video_motion_write",
    args: {
      html: MOTION_HTML,
      params: { headline: "Draft Ready" },
      params_def: [{ key: "headline", type: "text", label: "Headline", default: "Export" }],
      place: { start: 0, dur: 60 },
      name: "Opening Title",
    },
  });
  await fx.call("timeline.edit", {
    actor: "agent:run_exp2",
    runId: "run_exp2",
    ops: [
      { op: "track_add", id: "t_vid", kind: "video", name: "Video", at: 0 },
      { op: "track_add", id: "t_mus", kind: "music", name: "Music" },
      { op: "track_set", id: "t_mus", duck: true },
      { op: "track_add", id: "t_vo", kind: "voice", name: "Voice" },
      { op: "track_add", id: "t_cap", kind: "caption", name: "Captions" },
      {
        op: "place", track: "t_vid", start: 0,
        clip: {
          id: "c_v1", type: "media", mediaKind: "video", name: "B-Roll", dur: 120,
          src: { hash: vidHash, ext: "mp4", durationMs: 5000, w: 1920, h: 1080, hasAudio: false },
        },
      },
      {
        op: "place", track: "t_mus", start: 0,
        clip: {
          id: "c_mus", type: "media", mediaKind: "audio", name: "Music Bed", dur: 120,
          src: { hash: musicHash, ext: "m4a", durationMs: 5000, hasAudio: true },
        },
      },
      {
        op: "place", track: "t_vo", start: 30,
        clip: {
          id: "c_vo", type: "media", mediaKind: "audio", name: "Voiceover", dur: 60,
          src: { hash: voiceHash, ext: "m4a", durationMs: 2000, hasAudio: true },
        },
      },
      {
        op: "place", track: "t_cap", start: 75,
        clip: {
          id: "c_cap", type: "caption", name: "VO Captions", dur: 45,
          style: "pop", position: "bottom", scale: 1, colorToken: "primary",
          words: [{ ms: 0, dur: 500, text: "Hello" }],
        },
      },
    ],
  });
  await fx.call("run.end", { runId: "run_exp2", outcome: "completed" });

  const draft = (await fx.call("timeline.export_plan", {
    mode: "start", size: "project", fps: 30, quality: "draft",
  })) as {
    spec: {
      settings: { width: number; height: number; videoKbps: number };
      audio: Array<{ id: string; points: Array<{ tMs: number; v: number }> }>;
    };
    estimate: { estPeakMb: number; motionSeconds: number };
    motionSpans: Array<{ startF: number; endF: number; opaque: boolean }>;
    capturePage?: { html: string; width: number; height: number; fps: number };
  };

  expect(draft.spec.settings).toMatchObject({ width: 1280, height: 720, videoKbps: 3000 });
  expect(draft.estimate).toMatchObject({ estPeakMb: 550, motionSeconds: 4 });
  expect(draft.motionSpans).toEqual([
    { index: 0, startF: 0, endF: 120, opaque: false, clipIds: expect.any(Array) },
  ]);
  expect(draft.capturePage).toMatchObject({ width: 1280, height: 720, fps: 30 });
  expect(draft.capturePage?.html).toContain("Draft Ready");
  expect(draft.capturePage?.html).toContain("Hello");
  expect(draft.capturePage?.html).toContain("transform: scale(");

  const musicAudio = draft.spec.audio.find((a) => a.id === "c_mus")!;
  expect(Math.min(...musicAudio.points.map((p) => p.v))).toBeLessThan(0.5);
  const plannedTimeline = (await fx.call("timeline.plan")) as { media: Record<string, { proxyReady?: boolean }> };
  expect(plannedTimeline.media[vidHash]?.proxyReady).toBe(true);
});

it("embeds Agent Relay sources without asking the native renderer to reopen them as media", async () => {
  const fx = await hostFixture();
  const template = getTemplate("agent-relay")!;
  const edit = await fx.call("timeline.edit", {
    actor: "person:test",
    clientId: "client-a",
    ops: buildTemplateOps(template),
  });
  expect(edit).not.toHaveProperty("error");
  const planned = await fx.call("timeline.export_plan", {
    mode: "start", size: "project", fps: 30, quality: "standard",
  });
  expect(planned).toMatchObject({
    spec: { durationF: 480 },
    media: [],
    clips: expect.arrayContaining([expect.objectContaining({
      name: "Dispersed terminals", kind: "motion", ext: "html",
    })]),
    capturePage: { html: expect.stringContaining("Parallel by design.") },
  });
});

it("refuses >64 audible clips with limit and names missing motion clip on corrupt_media", async () => {
  const fx = await hostFixture();
  const sfxHash = await stageFakeBlob(fx, "sfx", "m4a", "audio", { durationMs: 2000, hasAudio: true });
  applyTimelineState(fx.session!.project.doc, {
    settings: { width: 1920, height: 1080, fps: 30 },
    tracks: [
      { id: "t_sfx", kind: "sfx", name: "SFX", order: 0, muted: false, locked: false, gainDb: 0 },
    ],
    clips: Array.from({ length: 65 }, (_, i) => ({
      id: `c_sfx_${i}`,
      type: "media" as const,
      mediaKind: "audio" as const,
      track: "t_sfx",
      start: i * 10,
      dur: 5,
      inMs: 0,
      speed: 1,
      gain: 1,
      fadeInF: 0,
      fadeOutF: 0,
      fit: "cover" as const,
      muteSource: false,
      src: { hash: sfxHash, ext: "m4a", durationMs: 2000, hasAudio: true },
    })),
  });

  await expect(
    fx.call("timeline.export_plan", { mode: "start", size: "project", fps: 30, quality: "standard" }),
  ).rejects.toMatchObject({ code: "limit" });

  const fxMotion = await hostFixture();
  await fxMotion.call("run.begin", { runId: "run_exp4", actor: "agent:run_exp4" });
  const written = (await fxMotion.call("tool.call", {
    actor: "agent:run_exp4", runId: "run_exp4", tool: "video_motion_write",
    args: { html: MOTION_HTML, place: { start: 0, dur: 60 }, name: "Broken Lower Third" },
  })) as { clip: { source: { hash: string } } };
  await fxMotion.call("run.end", { runId: "run_exp4", outcome: "completed" });

  const motionHash = written.clip.source.hash;
  await rm(join(fxMotion.projectDir, "media", motionHash.slice(0, 2), `${motionHash}.html`));

  await expect(
    fxMotion.call("timeline.export_plan", { mode: "start", size: "project", fps: 30, quality: "standard" }),
  ).rejects.toMatchObject({
    code: "corrupt_media",
    message: "A clip could not be read: Broken Lower Third. Replace it and try again.",
  });
});

it("exports the revision visible at start when the timeline changes during plan preparation", async () => {
  const fx = await hostFixture();
  await fx.call("timeline.edit", {
    actor: "person:test", clientId: "client-a",
    ops: buildTemplateOps(getTemplate("agent-relay")!),
  });
  const session = fx.session!;
  const started = planTimelineExportOp(session, { mode: "start" });
  const edited = readTimeline(session.project.doc);
  edited.clips = [];
  applyTimelineState(session.project.doc, edited);
  await expect(started).resolves.toMatchObject({
    spec: { durationF: 480 },
    capturePage: { html: expect.stringContaining("Parallel by design.") },
  });
});
