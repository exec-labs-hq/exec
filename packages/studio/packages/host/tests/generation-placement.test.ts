// Where a generated image lands: new nodes, fill targets and groups.
import { expect, it } from "vitest";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { computeImageHash } from "@exec-studio/scene-graph";
import { createOrigin } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const system = () => createOrigin({ actor: "system:test", label: "fixture" });
const solid = {
  type: "SOLID",
  color: { r: 1, g: 1, b: 1, a: 1 },
  opacity: 1,
  visible: true,
} as never;

function node(fx: Fx, type: string, props: Record<string, unknown>) {
  const { graph, state } = fx.session.editor;
  return fx.session.binding.transact(system(), () =>
    graph.createNode(type as never, state.currentPageId, props as never),
  ).id;
}
async function png(fx: Fx) {
  const bytes = new Uint8Array([9, 8, 7, 6]);
  const hash = computeImageHash(bytes);
  await mkdir(join(fx.projectDir, "media", hash.slice(0, 2)), { recursive: true });
  await writeFile(join(fx.projectDir, "media", hash.slice(0, 2), `${hash}.png`), bytes);
  await fx.call("media.register", {
    hash, ext: "png", mime: "image/png", bytes: bytes.length, width: 64, height: 64, source: "generated",
  });
  return hash;
}
const begin = (fx: Fx, id: string, request: Record<string, unknown>, clientId = "client-a") =>
  fx.call("generation.begin", { generationId: id, actor: "person:test", clientId, request }) as Promise<{
    placeholders: string[];
  }>;
const done = (fx: Fx, id: string, hash: string, count = 1) =>
  fx.call("generation.complete", {
    generationId: id,
    outputs: Array.from({ length: count }, () => ({ hash, ext: "png", width: 64, height: 64 })),
  });
function fixture<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`FIXTURE ERROR (not RED): ${what}`);
  return value;
}
const get = (fx: Fx, id: string) => fx.session.editor.graph.getNode(id)!;
const pageOf = (fx: Fx, id: string) =>
  fx.session.editor.graph.closest(id, (n) => n.type === "CANVAS")?.id;
const abs = (fx: Fx, id: string) => ({
  ...fx.session.editor.graph.getAbsolutePosition(id),
  width: get(fx, id).width,
});

it("V1 places a person's request on the page its client is viewing, not the host's current page", async () => {
  const fx = await hostFixture();
  const created = (await fx.call("project.edit", {
    clientId: "client-a",
    edit: { kind: "page_create", name: "Two" },
  })) as { id?: string };
  const second = fixture(created.id, "page_create returned no id");
  fx.session.binding.flush(); // viewport.report requires the page in project.pages
  await fx.call("viewport.report", {
    clientId: "client-a", pageId: second, rect: { x: 0, y: 0, width: 1000, height: 800 },
  });
  expect(fx.session.editor.state.currentPageId).not.toBe(second); // precondition, else V1 is not reproducible this way
  const { placeholders } = await begin(fx, "gen_v1", { prompt: "sunrise" });
  expect(pageOf(fx, placeholders[0])).toBe(second);
});

it("V2 centres a free group in the ORIGINATING client's viewport", async () => {
  const fx = await hostFixture();
  const page = fx.session.editor.state.currentPageId;
  await fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId: "client-b", actor: "person:test",
  });
  await fx.call("viewport.report", { clientId: "client-a", pageId: page, rect: { x: 0, y: 0, width: 400, height: 400 } });
  await fx.call("viewport.report", { clientId: "client-b", pageId: page, rect: { x: 5000, y: 5000, width: 400, height: 400 } });
  const { placeholders } = await begin(fx, "gen_v2", { prompt: "sunrise" }, "client-b");
  const a = abs(fx, placeholders[0]);
  expect(a.x).toBeGreaterThanOrEqual(5000);
  expect(a.x).toBeLessThan(5400);
});

it("V3 a frame target gets a TOP image fill and keeps its other paints and children", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  const frame = node(fx, "FRAME", { name: "Hero", x: 0, y: 0, width: 600, height: 400, fills: [solid] });
  const child = node(fx, "RECTANGLE", { name: "Child", width: 10, height: 10 });
  fx.session.binding.transact(system(), () => fx.session.editor.graph.reparentNode(child, frame));
  await begin(fx, "gen_v3", { prompt: "sunrise", target: frame });
  await done(fx, "gen_v3", hash);
  const fills = get(fx, frame).fills;
  expect(fills).toHaveLength(2);
  expect(fills[0]).toMatchObject({ type: "SOLID" });
  expect(fills[1]).toMatchObject({ type: "IMAGE", imageHash: hash });
  expect(get(fx, child).parentId).toBe(frame);
});

it("V4 an image target yields a same-size sibling named '<name> v2' beside it", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  const source = node(fx, "RECTANGLE", {
    name: "Hero", x: 100, y: 50, width: 400, height: 300,
    fills: [{ type: "IMAGE", imageHash: hash, imageScaleMode: "FILL", color: { r: 1, g: 1, b: 1, a: 1 }, opacity: 1, visible: true }],
  });
  const { placeholders } = await begin(fx, "gen_v4", { prompt: "more fog", target: source });
  await done(fx, "gen_v4", hash);
  const made = get(fx, placeholders[0]);
  expect(made.name).toBe("Hero v2");
  expect([made.width, made.height]).toEqual([400, 300]);
  expect(made.x).toBe(100 + 400 + 24);
  expect(made.parentId).toBe(get(fx, source).parentId);
});

it("V5 results beside a wide target use their actual widths plus the 24 pixel gap", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  const frame = node(fx, "FRAME", { name: "Wide", x: 0, y: 0, width: 800, height: 200 });
  const { placeholders } = await begin(fx, "gen_v5", { prompt: "sunrise", target: frame, count: 3 });
  await done(fx, "gen_v5", hash, 3);
  const row = placeholders.slice(1).map((id) => abs(fx, id)).sort((a, b) => a.x - b.x);
  expect(row[0].x).toBeGreaterThanOrEqual(800 + 24);
  expect(row[1].x).toBeGreaterThanOrEqual(row[0].x + row[0].width + 24);
});

it("V6 refuses ambiguous or incompatible placement arguments before mutating anything", async () => {
  const fx = await hostFixture();
  const frame = node(fx, "FRAME", { name: "A", width: 100, height: 100 });
  const group = node(fx, "GROUP", { name: "G" });
  const text = node(fx, "TEXT", { name: "T", width: 50, height: 20 });
  const before = fx.session.project.nodes.size;
  for (const [index, request] of [
    { prompt: "x", target: frame, group },
    { prompt: "x", target: frame, near: text },
    { prompt: "x", near: text, group },
    { prompt: "x", target: text },
    { prompt: "x", target: group },
  ].entries())
    await expect(begin(fx, `gen_v6_${index}`, request)).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(fx.session.project.nodes.size).toBe(before);
  expect(fx.session.project.generations.size).toBe(0);
});

it("V7 a person's begin and its completion are two separate person undo steps (no manual stopCapturing)", async () => {
  const fx = await hostFixture();
  const hash = await png(fx);
  const { placeholders } = await begin(fx, "gen_v7", { prompt: "history" });
  const placeholder = fixture(placeholders[0], "begin returned no placeholder");
  // Deliberately NO session.history...stopCapturing(): the existing generation.test.ts needs it, which is the defect.
  await done(fx, "gen_v7", hash);
  await fx.call("undo.person", { clientId: "client-a" });
  // Contract: the first undo reverts only the completion; the placeholder and its record remain.
  expect(fx.session.editor.graph.getNode(placeholder)).toBeDefined();
  expect(fx.session.editor.graph.getNode(placeholder)?.fills).toEqual([]);
  await fx.call("undo.person", { clientId: "client-a" });
  expect(fx.session.editor.graph.getNode(placeholder)).toBeUndefined();
});

it("V8 refuses a second nonterminal generation on the same fill target", async () => {
  const fx = await hostFixture();
  const frame = node(fx, "FRAME", { name: "A", width: 100, height: 100 });
  await begin(fx, "gen_v8a", { prompt: "first", target: frame });
  await expect(begin(fx, "gen_v8b", { prompt: "second", target: frame })).rejects.toMatchObject({ code: "busy" });
});
