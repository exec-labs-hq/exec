import { expect, it } from "vitest";
import { hostFixture } from "./fixtures";

type Fx = Awaited<ReturnType<typeof hostFixture>>;
const page = (fx: Fx) => fx.session.editor.state.currentPageId;
const frame = (fx: Fx, name: string) =>
  fx.session.editor.graph.createNode("FRAME", page(fx), { name, width: 10, height: 10 }).id;
const open = (fx: Fx, clientId: string, actor: string) =>
  fx.runtime.dispatch("project.open", {
    projectDir: fx.projectDir, wiringDir: fx.wiringDir, blobDir: fx.blobDir, clientId, actor,
  });
const read = (fx: Fx) => fx.call("selection.read") as Promise<{ count: number; truncated?: true; nodes: unknown[] }>;

// New interface: nothing earlier to be RED against.
it("an empty selection reads as an empty list, never an error", async () => {
  const fx = await hostFixture();
  expect(await read(fx)).toEqual({ count: 0, nodes: [] });
});

it("returns the person's selected layers with name and type", async () => {
  const fx = await hostFixture();
  const id = frame(fx, "Hero");
  await fx.call("selection.report", { clientId: "client-a", nodeIds: [id] });
  expect(await read(fx)).toEqual({ count: 1, nodes: [{ id, name: "Hero", type: "FRAME" }] });
});

it("merges every window's selection without duplicates", async () => {
  const fx = await hostFixture();
  const [a, b] = [frame(fx, "A"), frame(fx, "B")];
  await open(fx, "client-b", "person:other");
  await fx.call("selection.report", { clientId: "client-a", nodeIds: [a, b] });
  await fx.call("selection.report", { clientId: "client-b", nodeIds: [b] });
  const result = await read(fx);
  expect(result.nodes.map((node) => (node as { id: string }).id)).toEqual([a, b]);
});

it("skips a layer deleted after it was reported", async () => {
  const fx = await hostFixture();
  const [a, b] = [frame(fx, "A"), frame(fx, "B")];
  await fx.call("selection.report", { clientId: "client-a", nodeIds: [a, b] });
  fx.session.editor.graph.deleteNode(a);
  expect((await read(fx)).count).toBe(1);
});

it("caps the reply and says so", async () => {
  const fx = await hostFixture();
  const ids = Array.from({ length: 60 }, (_, index) => frame(fx, `N${index}`));
  await fx.call("selection.report", { clientId: "client-a", nodeIds: ids });
  const result = await read(fx);
  expect(result.nodes).toHaveLength(50);
  expect(result).toMatchObject({ count: 60, truncated: true });
});
