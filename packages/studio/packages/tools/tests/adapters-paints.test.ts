import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { FigmaAPI } from "@exec-studio/core/figma-api";
import { setPaints } from "../src/adapters/paints";

function fixture() {
  const graph = new SceneGraph();
  const node = graph.createNode("RECTANGLE", graph.getPages()[0].id);
  return { node, figma: new FigmaAPI(graph) };
}

describe("canvas paint adapter", () => {
  it("retains multiple fills and each stroke's explicit or default geometry", () => {
    const { node, figma } = fixture();
    setPaints.execute(figma, {
      id: node.id,
      fills: [
        { color: "red" },
        { color: "blue", color_end: "white", gradient: "left-right" },
      ],
      strokes: [
        { color: "red", weight: 4, align: "OUTSIDE" },
        { color: "blue" },
      ],
    });
    expect(node.fills).toHaveLength(2);
    expect(node.fills.map((fill) => fill.type)).toEqual([
      "SOLID",
      "GRADIENT_LINEAR",
    ]);
    expect(node.fills[1].gradientStops).toHaveLength(2);
    expect(node.strokes).toHaveLength(2);
    expect(
      node.strokes.map(({ weight, align }) => ({ weight, align })),
    ).toEqual([
      { weight: 4, align: "OUTSIDE" },
      { weight: 1, align: "INSIDE" },
    ]);
  });

  it("replaces effects on repeat and preserves omitted fills and strokes", () => {
    const { node, figma } = fixture();
    const before = structuredClone({
      fills: node.fills,
      strokes: node.strokes,
    });
    const args = {
      id: node.id,
      effects: [
        { type: "DROP_SHADOW", color: "black", radius: 8 },
        { type: "FOREGROUND_BLUR", radius: 2 },
      ],
    };
    setPaints.execute(figma, args);
    const effects = structuredClone(node.effects);
    setPaints.execute(figma, args);
    expect(node.effects).toEqual(effects);
    expect(node.effects).toHaveLength(2);
    expect({ fills: node.fills, strokes: node.strokes }).toEqual(before);
  });

  it("clears supplied arrays and applies independent corners and opacity", () => {
    const { node, figma } = fixture();
    setPaints.execute(figma, {
      id: node.id,
      fills: [],
      strokes: [],
      effects: [],
      radius: { radius: 4, top_left: 8 },
      opacity: 0.4,
    });
    expect(node.fills).toEqual([]);
    expect(node.strokes).toEqual([]);
    expect(node.effects).toEqual([]);
    expect(node).toMatchObject({
      opacity: 0.4,
      topLeftRadius: 8,
      topRightRadius: 4,
      bottomLeftRadius: 4,
      bottomRightRadius: 4,
      independentCorners: true,
    });
  });

  it.each([
    { fills: [{ color: "not-a-color" }] },
    { fills: [{ color: "red", gradient: "left-right" }] },
    { fills: [{ color: "red", color_end: "blue" }] },
    { fills: [{ color: "red", path: "/tmp/image.png" }] },
    { strokes: [{ color: "red", weight: "4" }] },
    { effects: [{ type: "DROP_SHADOW", radius: -1 }] },
    { radius: {} },
    { opacity: 1.1 },
    { fills: Array.from({ length: 101 }, () => ({ color: "red" })) },
    {},
  ])("refuses invalid paints before editing existing arrays: %j", (args) => {
    const { node, figma } = fixture();
    const before = structuredClone({
      fills: node.fills,
      strokes: node.strokes,
      effects: node.effects,
    });
    expect(() => setPaints.execute(figma, { id: node.id, ...args })).toThrow();
    expect({
      fills: node.fills,
      strokes: node.strokes,
      effects: node.effects,
    }).toEqual(before);
  });
});
