import { expect, it } from "vitest";
import { ViewportMemory } from "../src/ops/viewport-memory";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const rect = { x: 0, y: 0, width: 800, height: 600 };
const inspector = { x: 504, y: 64, width: 280, height: 460 };
const pageExists = (fx: Fx) => (pageId: string) =>
  fx.session.editor.graph.getNode(pageId)?.type === "CANVAS";
const report = (fx: Fx, obstacles?: unknown, clientId = "client-a") => fx.call("viewport.report", {
  clientId, pageId: fx.session.editor.state.currentPageId, rect,
  ...(obstacles === undefined ? {} : { obstacles }),
});
const open = (fx: Fx, clientId: string) => fx.runtime.dispatch("project.open", {
  projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir,
  clientId, actor: "person:test",
});
async function begin(fx: Fx, id: string, authority: Record<string, unknown> = { clientId: "client-a", actor: "person:test" }) {
  const result = await fx.call("generation.begin", {
    generationId: id, ...authority,
    request: { prompt: "warm sunrise", params: { aspect_ratio: "16:9" } },
  }) as { placeholders: string[] };
  const node = fx.session.editor.graph.getNode(result.placeholders[0])!;
  return { ...fx.session.editor.graph.getAbsolutePosition(node.id), width: node.width, height: node.height };
}
const overlaps = (a: typeof rect, b: typeof rect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

it("the actual viewport wire keeps generation clear of the visible Inspector", async () => {
  const fx = await hostFixture();
  await report(fx, [inspector]);
  expect(overlaps(await begin(fx, "gen_wire"), inspector)).toBe(false);
});

it("invalid obstacle reports leave the complete admitted snapshot unchanged", async () => {
  const fx = await hostFixture();
  await report(fx, Array.from({ length: 16 }, () => inspector));
  const before = fx.session.viewports.snapshot(fx.session.editor.state.currentPageId, pageExists(fx));
  for (const obstacles of [
    Array.from({ length: 17 }, () => inspector),
    [inspector, { ...inspector, width: 0 }],
    [{ ...inspector, x: Infinity }],
    [{ ...inspector, extra: true }],
    [{ x: 0, y: 1e308, width: 1000, height: 1e308 }],
    [{ x: 1e308, y: 0, width: 1e308, height: 1000 }],
    null,
  ]) {
    await expect(report(fx, obstacles)).rejects.toMatchObject({ code: "invalid_arguments" });
    expect(fx.session.viewports.snapshot(fx.session.editor.state.currentPageId, pageExists(fx))).toEqual(before);
    expect(fx.session.client("client-a").viewport).toEqual({ pageId: fx.session.editor.state.currentPageId, ...before });
  }
});

it("overflowing viewport extents are refused without replacing the previous snapshot", async () => {
  const fx = await hostFixture();
  await report(fx, [inspector]);
  const pageId = fx.session.editor.state.currentPageId;
  const before = fx.session.viewports.snapshot(pageId, pageExists(fx));
  await expect(fx.call("viewport.report", { clientId: "client-a", pageId,
    rect: { x: 0, y: 1e308, width: 1000, height: 1e308 }, obstacles: [],
  })).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(fx.session.viewports.snapshot(pageId, pageExists(fx))).toEqual(before);
});

it("unrepresentable final generation bounds do not change nodes or generation records", async () => {
  const fx = await hostFixture();
  const graph = fx.session.editor.graph;
  const target = graph.createNode("FRAME", fx.session.editor.state.currentPageId,
    { x: 1e308, y: 0, width: 1e308, height: 100 });
  const before = graph.getChildren(fx.session.editor.state.currentPageId).map(node => node.id);
  await expect(fx.call("generation.begin", { generationId: "gen_overflow", actor: "person:test", clientId: "client-a",
    request: { prompt: "warm sunrise", target: target.id },
  })).rejects.toMatchObject({ code: "invalid_arguments" });
  expect(graph.getChildren(fx.session.editor.state.currentPageId).map(node => node.id)).toEqual(before);
  expect(fx.session.project.generations.size).toBe(0);
  expect(graph.getNode(target.id)?.pluginData).toEqual([]);
});

it("omission and an empty array replace rather than merge prior obstacles", async () => {
  const fx = await hostFixture();
  const pageId = fx.session.editor.state.currentPageId;
  for (const cleared of [undefined, []]) {
    await report(fx, [inspector]);
    await report(fx, cleared);
    expect(fx.session.client("client-a").viewport?.obstacles).toEqual([]);
    expect(fx.session.viewports.snapshot(pageId, pageExists(fx))).toEqual({ rect, obstacles: [] });
  }
});

it("a person's viewport never borrows another client's chrome snapshot", async () => {
  const fx = await hostFixture();
  await report(fx);
  await open(fx, "client-b");
  await report(fx, [rect], "client-b");
  expect(await begin(fx, "gen_own_chrome")).toEqual({ x: 240, y: 210, width: 320, height: 180 });
});

it("a run retains the complete snapshot on its page after the reporting client detaches", async () => {
  const fx = await hostFixture();
  await open(fx, "client-b");
  await report(fx, [inspector], "client-b");
  await fx.call("project.close", { clientId: "client-b" });
  await fx.call("run.begin", { runId: "run_chrome", actor: "agent:run_chrome" });
  expect(overlaps(await begin(fx, "gen_run_chrome", {
    runId: "run_chrome", actor: "agent:run_chrome",
  }), inspector)).toBe(false);
});

it("exhausting the bounded ring search falls below chrome as well as scene content", async () => {
  const fx = await hostFixture();
  const chrome = { x: -1000, y: -1000, width: 4000, height: 4000 };
  await report(fx, [chrome]);
  const placed = await begin(fx, "gen_chrome_fallback");
  expect(overlaps(placed, chrome)).toBe(false);
  expect(placed.y).toBe(chrome.y + chrome.height + 24);
});

it("page memory clones both bounds and releases both when its page disappears", () => {
  const memory = new ViewportMemory();
  const source = { ...inspector };
  memory.remember("page", rect, () => true, [source]);
  source.x = 9000;
  const snapshot = memory.snapshot("page", () => true)!;
  snapshot.rect.x = 9000;
  snapshot.obstacles[0]!.x = 9000;
  expect(memory.snapshot("page", () => true)).toEqual({ rect, obstacles: [inspector] });
  expect(memory.snapshot("page", () => false)).toBeUndefined();
  expect(memory.size).toBe(0);
});
