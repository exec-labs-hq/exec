import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

const LOOK_MOTION_HTML = `<template>
  <style>#root { position: absolute; inset: 0; display: grid; place-items: center; } .badge { color: #ffffff; font-size: 56px; }</style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H"><div class="badge" id="badge">Look</div></div>
  <script>
    const tl = gsap.timeline({ paused: true });
    document.querySelector('#badge').textContent = ExecKit.param('label', 'Frame Check');
    tl.from('#badge', { opacity: 0, duration: 0.25 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

async function stageBlob(
  fx: Awaited<ReturnType<typeof hostFixture>>,
  tag: string,
  ext: "mp4" | "png",
  kind: "video" | "image",
  extra: Record<string, unknown>,
): Promise<string> {
  const bytes = Buffer.from(`look-${tag}-${ext}`);
  const hash = createHash("sha1").update(bytes).digest("hex");
  const dir = join(fx.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.${ext}`), bytes);
  await fx.call("media.register", {
    hash,
    ext,
    kind,
    mime: kind === "video" ? "video/mp4" : "image/png",
    bytes: bytes.length,
    source: "imported",
    ...extra,
  });
  return hash;
}

it("timeline.compile_look compiles full player composition including video, image, motion, and captions even during an active agent run", async () => {
  const fx = await hostFixture();
  const vidHash = await stageBlob(fx, "shot1", "mp4", "video", {
    width: 1920,
    height: 1080,
    durationMs: 3000,
    fps: 30,
    hasAudio: false,
  });
  const imgHash = await stageBlob(fx, "still1", "png", "image", {
    width: 1920,
    height: 1080,
  });

  await fx.call("run.begin", { runId: "run_look1", actor: "agent:run_look1" });
  await fx.call("tool.call", {
    actor: "agent:run_look1",
    runId: "run_look1",
    tool: "canvas_motion_write",
    args: {
      html: LOOK_MOTION_HTML,
      params: { label: "Hero Callout" },
      params_def: [{ key: "label", type: "text", label: "Label", default: "Frame Check" }],
      place: { start: 0, dur: 90 },
      name: "Callout",
    },
  });
  await fx.call("timeline.edit", {
    actor: "agent:run_look1",
    runId: "run_look1",
    ops: [
      { op: "track_add", id: "t_vid", kind: "video", name: "Main" },
      { op: "track_add", id: "t_cap", kind: "caption", name: "Captions" },
      {
        op: "place",
        track: "t_vid",
        start: 0,
        clip: {
          id: "c_vid",
          type: "media",
          mediaKind: "video",
          dur: 60,
          src: { hash: vidHash, ext: "mp4", durationMs: 3000, w: 1920, h: 1080, hasAudio: false },
        },
      },
      {
        op: "place",
        track: "t_vid",
        start: 60,
        clip: {
          id: "c_img",
          type: "media",
          mediaKind: "image",
          dur: 60,
          stillMotion: "zoom-in",
          src: { hash: imgHash, ext: "png", w: 1920, h: 1080 },
        },
      },
      {
        op: "place",
        track: "t_cap",
        start: 0,
        clip: {
          id: "c_cap",
          type: "caption",
          dur: 60,
          style: "pop",
          position: "bottom",
          scale: 1,
          colorToken: "primary",
          words: [{ ms: 0, dur: 500, text: "Watch" }],
        },
      },
    ],
  });

  const compiled = (await fx.call("timeline.compile_look", {})) as {
    html: string;
    width: number;
    height: number;
    fps: number;
    durationF: number;
    assets: Array<{ hash: string; ext: string }>;
  };

  expect(compiled.width).toBe(1920);
  expect(compiled.height).toBe(1080);
  expect(compiled.fps).toBe(30);
  expect(compiled.durationF).toBe(120);
  expect(compiled.html).toContain(`assets/${vidHash}.mp4`);
  expect(compiled.html).toContain(`assets/${imgHash}.png`);
  expect(compiled.html).toContain("Hero Callout");
  expect(compiled.html).toContain("Watch");
  expect(compiled.assets.map((a) => a.hash)).toEqual(expect.arrayContaining([vidHash, imgHash]));

  // Same agent callerActor is allowed to plan export, while a different callerActor gets agent_busy
  await expect(
    fx.call("timeline.export_plan", {
      mode: "start",
      callerActor: "agent:other_run",
      size: "project",
      fps: 30,
      quality: "standard",
    }),
  ).rejects.toMatchObject({ code: "agent_busy" });

  const ownStart = (await fx.call("timeline.export_plan", {
    mode: "start",
    callerActor: "agent:run_look1",
    size: "project",
    fps: 30,
    quality: "standard",
  })) as { spec: { durationF: number } };
  expect(ownStart.spec.durationF).toBe(120);
});
