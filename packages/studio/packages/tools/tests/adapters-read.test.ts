import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { FigmaAPI } from "@exec-studio/core/figma-api";
import {
  describeCanvasNodes,
  queryCanvasNodes,
  readCanvasTree,
  xpathLiteral,
} from "../src/adapters/read";

function page() {
  const graph = new SceneGraph();
  const figma = new FigmaAPI(graph);
  const outer = figma.createFrame();
  outer.name = "Hero";
  const inner = figma.createRectangle();
  inner.name = "Hero image";
  outer.appendChild(inner);
  const quoted = figma.createFrame();
  quoted.name = `It's "x"`;
  return { figma, outer, inner, quoted };
}

describe("read_canvas_tree", () => {
  it("lists every nested id with its parent in one call", () => {
    const { figma, outer, inner } = page();
    const { nodes, truncated } = readCanvasTree.execute(figma, {}) as any;
    expect(truncated).toBe(false);
    expect(nodes.find((n: any) => n.id === outer.id)).toMatchObject({ name: "Hero", parentId: null });
    expect(nodes.find((n: any) => n.id === inner.id)).toMatchObject({
      name: "Hero image",
      type: "RECTANGLE",
      parentId: outer.id,
    });
  });

  it("scopes to a root and reports truncation", () => {
    const { figma, outer, inner } = page();
    const scoped = readCanvasTree.execute(figma, { root: outer.id }) as any;
    expect(scoped.nodes.map((n: any) => n.id)).toEqual([outer.id, inner.id]);
    const cut = readCanvasTree.execute(figma, { limit: 1 }) as any;
    expect(cut.nodes).toHaveLength(1);
    expect(cut.truncated).toBe(true);
  });

  it("stops at the requested depth", () => {
    const { figma, inner } = page();
    const flat = readCanvasTree.execute(figma, { depth: 1 }) as any;
    expect(flat.nodes.some((n: any) => n.id === inner.id)).toBe(false);
  });
});

describe("describe_canvas_nodes", () => {
  it("describes several nodes in one call", () => {
    const { figma, outer, inner } = page();
    const result = describeCanvasNodes.execute(figma, { ids: [outer.id, inner.id] }) as any;
    expect(result.nodes).toHaveLength(2);
  });
});

describe("query_canvas_nodes", () => {
  it("finds by type and by a name that contains both quote kinds", async () => {
    const { figma, inner, quoted } = page();
    const byType = (await queryCanvasNodes.execute(figma, { type: "RECTANGLE" })) as any;
    expect(byType.nodes.map((n: any) => n.id)).toEqual([inner.id]);
    const byName = (await queryCanvasNodes.execute(figma, { name: `It's "x"` })) as any;
    expect(byName.nodes.map((n: any) => n.id)).toEqual([quoted.id]);
  });

  it("takes a raw xpath, but not an xpath mixed with name or type, nor nothing", async () => {
    const { figma } = page();
    const raw = (await queryCanvasNodes.execute(figma, { xpath: "//FRAME" })) as any;
    expect(raw.count).toBe(2);
    await expect(queryCanvasNodes.execute(figma, { xpath: "//FRAME", type: "FRAME" })).rejects.toThrow(/xpath/i);
    await expect(queryCanvasNodes.execute(figma, {})).rejects.toThrow(/xpath/i);
  });
});

describe("xpathLiteral", () => {
  it("quotes any text", () => {
    expect(xpathLiteral("a")).toBe("'a'");
    expect(xpathLiteral("it's")).toBe(`"it's"`);
    expect(xpathLiteral(`it's "x"`)).toBe(`concat('it', "'", 's "x"')`);
  });
});
