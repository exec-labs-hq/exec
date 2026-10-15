import { expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { renderCandidate } from "../src/render";
import { executeTool } from "../src/tool-execution";
import { hostFixture } from "./fixtures";

it("lists every rendered node, nested ones included, with its parent", async () => {
  const graph = new SceneGraph();
  const pageId = graph.getPages()[0].id;
  const result = (await renderCandidate(graph, pageId, {
    jsx: '<Frame name="Card" width={240} height={120} layout="VERTICAL"><Rect name="Card image" width={240} height={80} /><Text fontFamily="Inter" fontSize={16}>Hi</Text></Frame>',
  })) as { id: string; nodes: any[]; nodesTruncated: boolean };
  const byName = new Map(result.nodes.map((node) => [node.name, node]));
  expect(result.nodesTruncated).toBe(false);
  expect(byName.get("Card")).toMatchObject({ id: result.id, type: "FRAME" });
  expect(byName.get("Card image")).toMatchObject({
    type: "RECTANGLE",
    width: 240,
    parentId: result.id,
  });
  for (const node of result.nodes) expect(graph.getNode(node.id)).toBeDefined();
});

// The agent reads this list to find layers to edit and to check layout, so it must hold only the layers the
// render made, as the page laid them out. These go through the host door because icons need its provider.

const ACTOR = "agent:mcp:test";
type Listed = { id: string; name: string; type: string; width: number; height: number; parentId: string };
async function renderList(jsx: string) {
  const fx = await hostFixture();
  return (await executeTool(fx.session, "render", { jsx }, ACTOR)) as {
    id: string;
    nodes: Listed[];
    nodesTruncated: boolean;
  };
}

it("lists only the layers it made, never the document or the page", async () => {
  const { id, nodes } = await renderList('<Frame name="Card" w={320} h={120}><Text name="Label" size={14}>Hi</Text></Frame>');
  expect(nodes.map((node) => node.name)).toEqual(["Card", "Label"]);
  expect(nodes[0].id).toBe(id);
  expect(nodes.some((node) => node.name === "Document" || node.type === "CANVAS")).toBe(false);
});

it("lists an icon as one layer without its drawing paths", async () => {
  const { nodes } = await renderList(
    '<Frame name="Row" w={200} h={40} flex="row"><Icon name="lucide:check" size={16} color="#fff" /><Text name="Label" size={14}>Done</Text></Frame>',
  );
  expect(nodes.map((node) => `${node.type}:${node.name}`)).toEqual(["FRAME:Row", "FRAME:check", "TEXT:Label"]);
});

it("reports sizes after layout, not the placeholder size a node has before it", async () => {
  const { nodes } = await renderList(
    '<Frame name="Card" w={320} h="hug" flex="col" gap={8} p={16}><Frame name="Slot" w="fill" h={40} /><Frame name="Tall" w="fill" h={60} /></Frame>',
  );
  const byName = new Map(nodes.map((node) => [node.name, node]));
  expect(byName.get("Card")).toMatchObject({ width: 320, height: 16 + 40 + 8 + 60 + 16 });
  expect(byName.get("Slot")).toMatchObject({ width: 320 - 32, height: 40 });
});

it("keeps the layers after the first screen's icons within the listing cap", async () => {
  // 40 icon rows = 40 frames + 40 icons + 40 labels + root; unfiltered, the icon paths push later layers out.
  const rows = Array.from({ length: 40 }, (_, i) => `<Frame name="Row ${i}" w="fill" h={24} flex="row"><Icon name="lucide:check" size={16} /><Text name="Item ${i}" size={12}>Item ${i}</Text></Frame>`).join("");
  const { nodes, nodesTruncated } = await renderList(`<Frame name="List" w={300} h="hug" flex="col">${rows}</Frame>`);
  expect(nodesTruncated).toBe(false);
  expect(nodes.at(-1)?.name).toBe("Item 39");
  expect(nodes.length).toBe(1 + 40 * 3);
});

it("still reports a render larger than the cap as truncated", async () => {
  const rows = Array.from({ length: 320 }, (_, i) => `<Frame name="Cell ${i}" w={8} h={8} />`).join("");
  const { nodes, nodesTruncated } = await renderList(`<Frame name="Grid" w={300} h="hug" flex="col">${rows}</Frame>`);
  expect(nodes.length).toBe(300);
  expect(nodesTruncated).toBe(true);
});
