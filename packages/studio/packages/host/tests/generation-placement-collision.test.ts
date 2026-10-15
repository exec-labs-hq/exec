// A generated group never overlaps an earlier one: the collision search measures a group by what it
// holds, not by the default size a freshly created GROUP node carries.
import { expect, it } from "vitest";
import { createOrigin } from "@exec-studio/sync";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const begin = (fx: Fx, id: string) =>
  fx.call("generation.begin", {
    generationId: id,
    actor: "person:test",
    clientId: "client-a",
    request: { prompt: "warm sunrise", params: { aspect_ratio: "16:9" } },
  }) as Promise<{ placeholders: string[] }>;
const bounds = (fx: Fx, id: string) => {
  const { graph } = fx.session.editor;
  const node = graph.getNode(id)!;
  return { ...graph.getAbsolutePosition(id), width: node.width, height: node.height };
};
const overlap = (a: ReturnType<typeof bounds>, b: ReturnType<typeof bounds>) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

it("three free generations in the same view land beside each other, never on top", async () => {
  const fx = await hostFixture();
  const page = fx.session.editor.state.currentPageId;
  await fx.call("viewport.report", { clientId: "client-a", pageId: page, rect: { x: 0, y: 0, width: 1200, height: 800 } });
  const placed: string[] = [];
  for (const id of ["gen_c1", "gen_c2", "gen_c3"]) placed.push((await begin(fx, id)).placeholders[0]);
  const boxes = placed.map((id) => bounds(fx, id));
  expect(boxes[0].width).toBeGreaterThan(100); // the placeholder really is image sized, so the group default of 100 is wrong
  for (let first = 0; first < boxes.length; first++)
    for (let second = first + 1; second < boxes.length; second++)
      expect(overlap(boxes[first], boxes[second]), `placeholder ${first + 1} overlaps ${second + 1}`).toBe(false);
});

it("the group around generated images is exactly as large as the images it holds", async () => {
  const fx = await hostFixture();
  const { graph } = fx.session.editor;
  const { placeholders } = (await fx.call("generation.begin", {
    generationId: "gen_fit",
    actor: "person:test",
    clientId: "client-a",
    request: { prompt: "warm sunrise", count: 2, params: { aspect_ratio: "16:9" } },
  })) as { placeholders: string[] };
  const group = graph.getNode(graph.getNode(placeholders[0])!.parentId!)!;
  const children = placeholders.map((id) => graph.getNode(id)!);
  const right = Math.max(...children.map((child) => child.x + child.width));
  const bottom = Math.max(...children.map((child) => child.y + child.height));
  expect(group.type).toBe("GROUP");
  expect({ width: group.width, height: group.height }).toEqual({ width: right, height: bottom });
});

it("when the view's centre is taken the new group lands at the nearest free spot, below the obstacle, not in a far corner", async () => {
  const fx = await hostFixture();
  const { graph, state } = fx.session.editor;
  await fx.call("viewport.report", { clientId: "client-a", pageId: state.currentPageId, rect: { x: 0, y: 0, width: 1200, height: 800 } });
  const obstacle = fx.session.binding.transact(createOrigin({ actor: "system:test", label: "fixture" }), () =>
    graph.createNode("FRAME", state.currentPageId, { x: 500, y: 300, width: 200, height: 200 }),
  );
  const { placeholders } = await begin(fx, "gen_near");
  const placed = bounds(fx, placeholders[0]);
  // The 16:9 group would be centred at x 440; its column is kept and it drops just below the obstacle (plus gap).
  expect(placed.x).toBe(440);
  expect(placed.y).toBeGreaterThanOrEqual(obstacle.y + obstacle.height);
  expect(placed.y - (obstacle.y + obstacle.height)).toBeLessThan(100);
});

it("a free generation avoids its admitted viewport's floating Inspector", async () => {
  const fx = await hostFixture();
  const pageId = fx.session.editor.state.currentPageId;
  await fx.call("viewport.report", {
    clientId: "client-a", pageId,
    rect: { x: 0, y: 0, width: 800, height: 600 },
  });
  const inspector = { x: 504, y: 64, width: 280, height: 460 };
  // Supply the measured chrome snapshot to the existing admitted viewport. This proves
  // placement behavior independently of the new optional wire field's admission.
  Object.assign(fx.session.client("client-a").viewport!, { obstacles: [inspector] });
  const placed = await begin(fx, "gen_inspector");
  expect(overlap(bounds(fx, placed.placeholders[0]), inspector)).toBe(false);
});
