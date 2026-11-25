import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

const VALID_MOTION_HTML = `<template>
  <style>
    #root { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; }
    .title { color: var(--p-accent, #ffffff); font-size: 64px; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <h1 class="title" id="t">Launch</h1>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const title = ExecKit.param('title', 'Launch');
    const accent = ExecKit.param('accent', '#ff5a1f');
    const stagger = ExecKit.param('stagger', 0.08);
    document.querySelector('#t').textContent = title;
    document.querySelector('#t').style.color = accent;
    tl.from('#t', { y: 40, opacity: 0, duration: 0.5, ease: 'power3.out' }, stagger);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

const UPDATED_MOTION_HTML = `<template>
  <style>
    #root { position: absolute; inset: 0; }
    .title { opacity: 1; }
  </style>
  <div id="root" data-composition-id="$ID" data-width="$W" data-height="$H">
    <h1 class="title" id="t">Ship Now</h1>
  </div>
  <script>
    const tl = gsap.timeline({ paused: true });
    const title = ExecKit.param('title', 'Ship Now');
    document.querySelector('#t').textContent = title;
    tl.to('#t', { y: 0, opacity: 1, duration: 0.4 }, 0);
    window.__timelines["$ID"] = tl;
  </script>
</template>`;

it("places a motion clip on an auto-created motion track, stores <hash[..2]>/<hash>.html, infers params, updates revision, and reverts in 1 undo step", async () => {
  const fx = await hostFixture();

  await fx.call("run.begin", { runId: "run_m1", actor: "agent:run_m1" });
  const created = (await fx.call("tool.call", {
    actor: "agent:run_m1",
    runId: "run_m1",
    tool: "video_motion_write",
    args: {
      html: VALID_MOTION_HTML,
      params: { title: "Exec Video", accent: "#22d3ee" },
      place: { start: 0, dur: 90 },
      name: "Kinetic Title",
    },
  })) as {
    clip: {
      id: string;
      track: string;
      start: number;
      dur: number;
      revision: number;
      name?: string;
      source: { hash: string; ext: string; bytes?: number };
      paramDefs: Array<{ key: string; type: string; default: unknown }>;
      params: Record<string, unknown>;
    };
    source_hash: string;
    findings: Array<{ level: string; code: string }>;
    duration_f: number;
  };

  expect(created.source_hash).toMatch(/^[0-9a-f]{40}$/);
  expect(created.duration_f).toBe(90);
  expect(created.findings.filter((f) => f.level === "error")).toEqual([]);
  expect(created.clip.revision).toBe(1);
  expect(created.clip.name).toBe("Kinetic Title");
  expect(created.clip.source).toMatchObject({ hash: created.source_hash, ext: "html" });
  expect(created.clip.paramDefs).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: "title", type: "text", default: "Launch" }),
      expect.objectContaining({ key: "accent", type: "color", default: "#ff5a1f" }),
      expect.objectContaining({ key: "stagger", type: "number", default: 0.08 }),
    ]),
  );
  expect(created.clip.params).toMatchObject({
    title: "Exec Video",
    accent: "#22d3ee",
    stagger: 0.08,
  });

  // Stored on disk at media/<hash[..2]>/<hash>.html with matching SHA-1, and NOT in Yjs media or doc strings
  const diskPath = join(fx.projectDir, "media", created.source_hash.slice(0, 2), `${created.source_hash}.html`);
  const diskBytes = await readFile(diskPath);
  expect(computeImageHash(diskBytes)).toBe(created.source_hash);
  expect(fx.session.project.media.has(created.source_hash)).toBe(false);
  const encodedYjs = Buffer.from(Y.encodeStateAsUpdate(fx.session.project.doc)).toString("utf8");
  expect(encodedYjs).not.toContain("gsap.timeline");

  // Update existing clip by id -> bumps revision to 2 in one step
  const updated = (await fx.call("tool.call", {
    actor: "agent:run_m1",
    runId: "run_m1",
    tool: "video_motion_write",
    args: {
      clip: created.clip.id,
      expected_version: (
        (await fx.call("tool.call", { actor: "agent:run_m1", runId: "run_m1", tool: "video_timeline_read", args: { clip: created.clip.id, source: true } })) as { motion: { version: string } }
      ).motion.version,
      html: UPDATED_MOTION_HTML,
      // The update drops the "accent" parameter the first write set, so the person's value is replaced on purpose.
      allow_discard: true,
      params: { title: "Updated Copy" },
    },
  })) as typeof created;
  expect(updated.clip.id).toBe(created.clip.id);
  expect(updated.clip.revision).toBe(2);
  expect(updated.source_hash).not.toBe(created.source_hash);
  expect(updated.clip.params).toEqual({ title: "Updated Copy" });
  await fx.call("run.end", { runId: "run_m1", outcome: "completed" });

  // run.undo reverts the entire run (both motion update and auto-created track + placement)
  await fx.call("run.undo", { runId: "run_m1" });
  const afterUndo = (await fx.call("timeline.read")) as { tracks: unknown[]; clips: unknown[]; durationF: number };
  expect(afterUndo.tracks).toEqual([]);
  expect(afterUndo.clips).toEqual([]);
  expect(afterUndo.durationF).toBe(0);
});

it("blocks writes on sanitizer or lint errors without leaking blobs, while allowing warnings through", async () => {
  const fx = await hostFixture();
  const beforeDoc = Y.encodeStateAsUpdate(fx.session.project.doc);

  // 1. Hostile sanitizer error (onclick + fetch + iframe)
  const hostileRes = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: {
      html: `<template><div id="root" onclick="alert(1)"><iframe src="https://evil.example"></iframe></div><script>fetch('https://evil.example'); window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>`,
      place: { start: 0, dur: 60 },
    },
  })) as { clip?: unknown; source_hash?: unknown; findings: Array<{ level: string; code: string }> };

  expect(hostileRes.clip).toBeUndefined();
  expect(hostileRes.source_hash).toBeUndefined();
  expect(hostileRes.findings.some((f) => f.level === "error")).toBe(true);

  // 2. Lint error (exec_webkit_unsupported: backdrop-filter + missing $ID timeline)
  const lintErrRes = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: {
      html: `<template><style>#root { backdrop-filter: blur(12px); }</style><div id="root" data-composition-id="$ID">Hi</div><script>const tl = gsap.timeline({ paused: true });</script></template>`,
      place: { start: 0, dur: 60 },
    },
  })) as { clip?: unknown; findings: Array<{ level: string; code: string }> };

  expect(lintErrRes.clip).toBeUndefined();
  expect(lintErrRes.findings.some((f) => f.level === "error" && f.code === "exec_webkit_unsupported")).toBe(true);

  // 2b. Oversize 128..256 KiB fragment returns structured exec_size finding + duration_f (no throw, no blob); >256 KiB throws hard DoS cap
  const oversize150k = `<template><div id="root" data-composition-id="$ID">${"x".repeat(150_000)}</div><script>window.__timelines["$ID"] = gsap.timeline({ paused: true });</script></template>`;
  const sizeFindingRes = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: { html: oversize150k, place: { start: 0, dur: 60 } },
  })) as { clip?: unknown; source_hash?: unknown; duration_f: number; findings: Array<{ level: string; code: string }> };
  expect(sizeFindingRes.clip).toBeUndefined();
  expect(sizeFindingRes.source_hash).toBeUndefined();
  expect(sizeFindingRes.duration_f).toBe(0);
  expect(sizeFindingRes.findings.some((f) => f.level === "error" && f.code === "exec_size")).toBe(true);

  await expect(
    fx.call("tool.call", {
      actor: "agent:mcp:test",
      tool: "video_motion_write",
      args: { html: "x".repeat(262_145), place: { start: 0, dur: 60 } },
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });

  // Verify zero blobs written under projectDir/media and Yjs unchanged
  const mediaEntries = await readdir(join(fx.projectDir, "media")).catch(() => [] as string[]);
  expect(mediaEntries).toEqual([]);
  expect(Y.encodeStateAsUpdate(fx.session.project.doc)).toEqual(beforeDoc);

  // 3. Warning finding (declared param never read -> exec_param_unused) allows the write
  const warnRes = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "video_motion_write",
    args: {
      html: UPDATED_MOTION_HTML,
      params_def: [
        { key: "title", type: "text", label: "Title", default: "Ship Now" },
        { key: "unused_sub", type: "text", label: "Unused", default: "Idle" },
      ],
      place: { start: 0, dur: 60 },
    },
  })) as { clip?: { id: string }; source_hash?: string; findings: Array<{ level: string; code: string }> };

  expect(warnRes.clip?.id).toBeTruthy();
  expect(warnRes.source_hash).toMatch(/^[0-9a-f]{40}$/);
  expect(warnRes.findings.some((f) => f.level === "warn" && f.code === "exec_param_unused")).toBe(true);
});

it("discovers door tool motion_params under category motion, enforces canvas_apply, validates types, and undoes in 1 step", async () => {
  const fx = await hostFixture();
  const catalog = (await fx.runtime.dispatch("tool.discover", {
    tool: "tool_catalog",
    args: { category: "motion" },
  })) as { category: string; tools: Array<{ name: string; mutates: boolean }> };
  expect(catalog.category).toBe("motion");
  expect(catalog.tools).toEqual([expect.objectContaining({ name: "motion_params", mutates: true })]);

  const schema = (await fx.runtime.dispatch("tool.discover", {
    tool: "tool_schema",
    args: { name: "motion_params" },
  })) as { door: string; mutates: boolean };
  expect(schema).toMatchObject({ door: "canvas_apply", mutates: true });

  await fx.call("run.begin", { runId: "run_setup", actor: "agent:run_setup" });
  const placed = (await fx.call("tool.call", {
    actor: "agent:run_setup",
    runId: "run_setup",
    tool: "video_motion_write",
    args: { html: VALID_MOTION_HTML, place: { start: 0, dur: 90 } },
  })) as { clip: { id: string } };
  await fx.call("run.end", { runId: "run_setup", outcome: "completed" });

  // Refused through read-only door (canvas_call -> expect: "read")
  await expect(
    fx.call("tool.call", {
      actor: "agent:mcp:test",
      expect: "read",
      tool: "motion_params",
      args: { clip: placed.clip.id, values: { title: "Nope" } },
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments", message: expect.stringContaining("canvas_apply") });

  // Refuses undeclared key and wrong parameter type / out-of-bounds number
  await expect(
    fx.call("tool.call", {
      actor: "agent:mcp:test",
      expect: "write",
      tool: "motion_params",
      args: { clip: placed.clip.id, values: { undeclared_key: "x" } },
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });

  await expect(
    fx.call("tool.call", {
      actor: "agent:mcp:test",
      expect: "write",
      tool: "motion_params",
      args: { clip: placed.clip.id, values: { stagger: "not-a-number" } },
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });

  // Valid update of defs + values in one undoable run step
  await fx.call("run.begin", { runId: "run_params", actor: "agent:run_params" });
  const paramRes = (await fx.call("tool.call", {
    actor: "agent:run_params",
    runId: "run_params",
    expect: "write",
    tool: "motion_params",
    args: {
      clip: placed.clip.id,
      defs: [
        { key: "title", type: "text", label: "Headline", default: "Launch" },
        { key: "align", type: "enum", label: "Align", default: "center", options: ["left", "center", "right"] },
        { key: "stagger", type: "number", label: "Stagger", default: 0.08, min: 0, max: 1 },
      ],
      values: { title: "Precision Motion", align: "right", stagger: 0.2 },
    },
  })) as { params: Record<string, unknown> };
  expect(paramRes.params).toEqual({ title: "Precision Motion", align: "right", stagger: 0.2 });
  await fx.call("run.end", { runId: "run_params", outcome: "completed" });

  await fx.call("run.undo", { runId: "run_params" });
  const state = (await fx.call("timeline.read")) as { clips: Array<{ id: string; params: Record<string, unknown> }> };
  expect(state.clips.find((c) => c.id === placed.clip.id)?.params.title).toBe("Launch");
});
