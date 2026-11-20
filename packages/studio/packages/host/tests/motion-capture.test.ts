import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

const CAPTURE_MOTION_HTML = `<template>
  <style>
    #root { position: absolute; inset: 0; display: grid; place-items: center; }
    .headline { color: var(--p-accent, #ffffff); font-size: 72px; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <h1 class="headline" id="h">Launch</h1>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const headline = ExecKit.param('headline', 'Launch');
    const accent = ExecKit.param('accent', '#ff5a1f');
    document.querySelector('#h').textContent = headline;
    document.querySelector('#h').style.color = accent;
    tl.from('#h', { y: 32, opacity: 0, duration: 0.4, ease: 'power3.out' }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

it("compiles a motion clip to target='capture' HTML with vendor scripts, transparent root, and static findings", async () => {
  const fx = await hostFixture();
  await fx.call("run.begin", { runId: "run_mc1", actor: "agent:run_mc1" });

  const written = (await fx.call("tool.call", {
    actor: "agent:run_mc1",
    runId: "run_mc1",
    tool: "canvas_motion_write",
    args: {
      html: CAPTURE_MOTION_HTML,
      params: { headline: "Capture Ready", accent: "#38bdf8" },
      params_def: [
        { key: "headline", type: "text", label: "Headline", default: "Launch" },
        { key: "accent", type: "color", label: "Accent", default: "#ff5a1f" },
        { key: "unused_note", type: "text", label: "Unused", default: "warn" },
      ],
      place: { start: 30, dur: 90 },
      name: "Capture Clip",
    },
  })) as { clip: { id: string; source: { hash: string } } };

  const compiled = (await fx.call("timeline.compile_capture", {
    clipId: written.clip.id,
  })) as {
    html: string;
    width: number;
    height: number;
    fps: number;
    durationF: number;
    staticFindings: Array<{ level: string; code: string; message: string }>;
    assets: Array<{ hash: string; ext: string }>;
    assetKeys: Record<string, { hash: string; ext: string }>;
  };

  expect(compiled.durationF).toBe(90);
  expect(compiled.fps).toBe(30);
  expect(compiled.width).toBeGreaterThan(0);
  expect(compiled.height).toBeGreaterThan(0);
  expect(compiled.html).toContain("background: transparent;");
  expect(compiled.html).toContain('src="vendor/hf-runtime.iife.js"');
  expect(compiled.html).toContain('src="vendor/gsap.min.js"');
  expect(compiled.html).toContain('src="vendor/exec-kit.iife.js"');
  expect(compiled.html).toContain(`m_${written.clip.id}`);
  expect(compiled.html).toContain("Capture Ready");
  expect(compiled.staticFindings.some((f) => f.code === "exec_param_unused")).toBe(true);
});

it("rejects missing or non-motion clips and surfaces static sanitizer errors if stored blob is tampered", async () => {
  const fx = await hostFixture();
  await fx.call("run.begin", { runId: "run_mc2", actor: "agent:run_mc2" });

  await expect(
    fx.call("timeline.compile_capture", { clipId: "c_missing" }),
  ).rejects.toMatchObject({ code: "not_found" });

  await fx.call("tool.call", {
    actor: "agent:run_mc2",
    runId: "run_mc2",
    tool: "canvas_timeline_edit",
    args: {
      ops: [
        { op: "track_add", id: "t_cap", kind: "caption", name: "Captions" },
        {
          op: "place",
          track: "t_cap",
          start: 0,
          clip: {
            id: "c_cap1",
            type: "caption",
            dur: 60,
            style: "pop",
            position: "bottom",
            scale: 1,
            words: [{ text: "Hi", startMs: 0, endMs: 500 }],
          },
        },
      ],
    },
  });

  await expect(
    fx.call("timeline.compile_capture", { clipId: "c_cap1" }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });

  const written = (await fx.call("tool.call", {
    actor: "agent:run_mc2",
    runId: "run_mc2",
    tool: "canvas_motion_write",
    args: {
      html: CAPTURE_MOTION_HTML,
      place: { start: 0, dur: 60 },
    },
  })) as { clip: { id: string; source: { hash: string } } };

  const hash = written.clip.source.hash;
  await writeFile(
    join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.html`),
    `<template><iframe src="https://evil.example"></iframe></template>`,
    "utf8",
  );

  const tampered = (await fx.call("timeline.compile_capture", {
    clipId: written.clip.id,
  })) as {
    html: string;
    staticFindings: Array<{ level: string; code: string }>;
  };

  expect(tampered.staticFindings.some((f) => f.level === "error")).toBe(true);
  expect(tampered.html).not.toContain("<iframe");
});
