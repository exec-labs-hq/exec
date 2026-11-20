import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { hostFixture } from "./fixtures";

async function registerTestPng(fx: Awaited<ReturnType<typeof hostFixture>>, label = "Logo") {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, label.charCodeAt(0)]);
  const hash = computeImageHash(png);
  const dir = join(fx.projectDir, "media", hash.slice(0, 2));
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${hash}.png`), png);
  await fx.call("media.register", {
    hash,
    ext: "png",
    mime: "image/png",
    bytes: png.length,
    width: 240,
    height: 120,
    source: "imported",
  });
  const graph = fx.session.editor.graph;
  const pageId = graph.getPages()[0]!.id;
  const node = graph.createNode("RECTANGLE", pageId, {
    name: label,
    width: 240,
    height: 120,
    fills: [{ type: "IMAGE", imageHash: hash, imageScaleMode: "FIT", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }],
  });
  fx.session.binding.flush();
  return { hash, node };
}

it("canvas_motion_blocks returns metadata-only rows (<= 50), filters by family and query, and omits html", async () => {
  const fx = await hostFixture();

  const all = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    expect: "read",
    tool: "canvas_motion_blocks",
    args: {},
  })) as { blocks: Array<Record<string, unknown>> };

  expect(all.blocks.length).toBe(12);
  expect(all.blocks.length).toBeLessThanOrEqual(50);
  for (const row of all.blocks) {
    expect(row).not.toHaveProperty("html");
    expect(typeof row.id).toBe("string");
    expect(typeof row.name).toBe("string");
    expect(typeof row.family).toBe("string");
    expect(typeof row.blurb).toBe("string");
    expect(typeof row.default_ms).toBe("number");
    expect(Array.isArray(row.params)).toBe(true);
    expect(Array.isArray(row.aspects)).toBe(true);
  }

  const brandOnly = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "canvas_motion_blocks",
    args: { family: "brand", query: "card", limit: 5 },
  })) as { blocks: Array<{ id: string; family: string }> };

  expect(brandOnly.blocks.map((b) => b.id)).toEqual(["quote-card", "end-card"]);

  await expect(
    fx.call("tool.call", {
      actor: "agent:mcp:test",
      expect: "write",
      tool: "canvas_motion_blocks",
      args: {},
    }),
  ).rejects.toMatchObject({ code: "invalid_arguments" });
});

it("ui-demo host op exports a canvas frame to sanitized HTML/SVG with data-name layers and validates steps", async () => {
  const fx = await hostFixture();
  fx.session.autosave.paused = true;
  const graph = fx.session.editor.graph;
  const pageId = graph.getPages()[0]!.id;

  const screen = graph.createNode("FRAME", pageId, {
    name: "Signup Screen",
    width: 1280,
    height: 800,
    fills: [{ type: "SOLID", color: { r: 0.06, g: 0.09, b: 0.16, a: 1 }, opacity: 1, visible: true }],
    effects: [{ type: "BACKGROUND_BLUR", radius: 16, color: { r: 0, g: 0, b: 0, a: 0 }, offset: { x: 0, y: 0 }, spread: 0, visible: true }],
  });
  graph.createNode("RECTANGLE", screen.id, {
    name: "EmailField",
    x: 80,
    y: 120,
    width: 360,
    height: 48,
    fills: [{ type: "SOLID", color: { r: 0.12, g: 0.16, b: 0.24, a: 1 }, opacity: 1, visible: true }],
  });
  graph.createNode("TEXT", screen.id, {
    name: "SubmitBtn",
    x: 80,
    y: 200,
    width: 180,
    height: 44,
    text: "Start Trial",
  });
  graph.createNode("STAR", screen.id, {
    name: "BadgeStar",
    x: 300,
    y: 200,
    width: 32,
    height: 32,
    fills: [{ type: "SOLID", color: { r: 1, g: 0.4, b: 0.1, a: 1 }, opacity: 1, visible: true }],
  });
  fx.session.binding.flush();

  const beforeDoc = Y.encodeStateAsUpdate(fx.session.project.doc);

  // 1. Missing target layer in steps blocks write and lists available data-name layers
  const badSteps = JSON.stringify([
    { t: 0.2, do: "move", to: { name: "NonExistentButton" }, dur: 0.5 },
  ]);
  const badRes = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "canvas_motion_write",
    args: {
      from_block: "ui-demo",
      params: { frame: screen.id, steps: badSteps },
      place: { start: 0, dur: 240 },
    },
  })) as { clip?: unknown; findings: Array<{ level: string; code: string; message: string }> };

  expect(badRes.clip).toBeUndefined();
  const missingFinding = badRes.findings.find((f) => f.code === "exec_uidemo_target_not_found");
  expect(missingFinding).toBeDefined();
  expect(missingFinding?.message).toContain("EmailField");
  expect(missingFinding?.message).toContain("SubmitBtn");
  expect(Y.encodeStateAsUpdate(fx.session.project.doc)).toEqual(beforeDoc);

  // 2. Valid cursor, typing, click, highlight, and zoom steps succeed and inject data-name markup + SVG
  const validSteps = JSON.stringify([
    { t: 0.2, do: "move", to: { name: "EmailField" }, dur: 0.5 },
    { t: 0.8, do: "type", into: { name: "EmailField" }, text: "founder@exec.app", cps: 16 },
    { t: 2.0, do: "click", on: { name: "SubmitBtn" } },
    { t: 2.4, do: "highlight", on: { name: "BadgeStar" }, label: "Verified", dur: 0.8 },
    { t: 3.4, do: "zoom", to: { name: "SubmitBtn" }, scale: 1.35, dur: 0.7 },
  ]);
  const okRes = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "canvas_motion_write",
    args: {
      from_block: "ui-demo",
      params: { frame: screen.id, steps: validSteps, cursor: "hand", zoom: 1.05 },
      place: { start: 0, dur: 240 },
    },
  })) as {
    clip: { id: string; blockId: string; source: { hash: string }; assets: Record<string, { hash: string; ext: string }> };
    source_hash: string;
    findings: Array<{ level: string; code: string }>;
  };

  expect(okRes.findings.filter((f) => f.level === "error")).toEqual([]);
  expect(okRes.clip.blockId).toBe("ui-demo");
  const writtenHtml = await readFile(
    join(fx.projectDir, "media", okRes.source_hash.slice(0, 2), `${okRes.source_hash}.html`),
    "utf8",
  );
  expect(writtenHtml).toContain('data-name="EmailField"');
  expect(writtenHtml).toContain('data-name="SubmitBtn"');
  expect(writtenHtml).toContain("<svg");
  expect(writtenHtml).not.toContain("backdrop-filter");
});

it("falls back to image asset for ui-demo image nodes, resolves logo assets, and instantiates blocks via timeline.edit with brand tokens", async () => {
  const fx = await hostFixture();
  fx.session.autosave.paused = true;
  const { hash: logoHash, node: logoNode } = await registerTestPng(fx, "BrandLogo");
  const { hash: screenHash, node: screenImgNode } = await registerTestPng(fx, "ScreenShot");

  // Seed brand color variable in session.project.variables
  fx.session.project.doc.transact(() => {
    const varMap = new Y.Map<unknown>();
    varMap.set("id", "var_accent");
    varMap.set("name", "accent");
    varMap.set("type", "COLOR");
    varMap.set("value", { r: 0.133, g: 0.773, b: 0.369, a: 1 });
    fx.session.project.variables.set("var_accent", varMap);
  });

  // 1. ui-demo with image node falls back to assets.frame image SourceRef
  const imgDemo = (await fx.call("tool.call", {
    actor: "agent:mcp:test",
    tool: "canvas_motion_write",
    args: {
      from_block: "ui-demo",
      params: {
        frame: screenImgNode.id,
        steps: JSON.stringify([{ t: 0.3, do: "zoom", to: { x: 120, y: 60 }, scale: 1.3, dur: 0.6 }]),
      },
      place: { start: 0, dur: 180 },
    },
  })) as { clip: { assets: Record<string, { hash: string; ext: string; node?: string }> }; findings: Array<{ level: string }> };

  expect(imgDemo.findings.filter((f) => f.level === "error")).toEqual([]);
  expect(imgDemo.clip.assets.frame).toMatchObject({ hash: screenHash, ext: "png", node: screenImgNode.id });

  // 2. timeline.edit place with blockId instantiates with brand colors, writes .html blob, and set updates assets
  const editRes = (await fx.call("timeline.edit", {
    actor: "person:test",
    clientId: "client-a",
    ops: [
      {
        op: "place",
        track: (await fx.call("timeline.read") as { tracks: Array<{ id: string }> }).tracks[0]!.id,
        start: 180,
        clip: { type: "motion", blockId: "logo-sting", dur: 75, name: "Logo Sting", scope: "full" },
      },
    ],
  })) as { created: string[] };

  const stingId = editRes.created[0]!;
  await fx.call("timeline.edit", {
    actor: "person:test",
    clientId: "client-a",
    ops: [{ op: "set", id: stingId, patch: { params: { logo: logoNode.id } } }],
  });

  const readAfter = (await fx.call("timeline.read")) as {
    clips: Array<{
      id: string;
      source: { hash: string; ext: string };
      params: Record<string, unknown>;
      assets: Record<string, { hash: string; ext: string; node?: string }>;
    }>;
  };
  const stingClip = readAfter.clips.find((c) => c.id === stingId)!;
  expect(stingClip.source.hash).toMatch(/^[0-9a-f]{40}$/);
  expect(stingClip.params.accent).toBe("#22c55e");
  expect(stingClip.assets.logo).toMatchObject({ hash: logoHash, ext: "png", node: logoNode.id });

  const stingDisk = await readFile(
    join(fx.projectDir, "media", stingClip.source.hash.slice(0, 2), `${stingClip.source.hash}.html`),
    "utf8",
  );
  expect(stingDisk).toContain("--brand-accent: #22c55e;");
});
