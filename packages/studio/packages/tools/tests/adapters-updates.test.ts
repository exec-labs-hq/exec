import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { FigmaAPI } from "@exec-studio/core/figma-api";
import { updateCanvasNodes } from "../src/adapters/updates";

function fixture(type: "FRAME" | "TEXT" = "FRAME") {
  const graph = new SceneGraph();
  const node = graph.createNode(type, graph.getPages()[0].id);
  return { graph, node, figma: new FigmaAPI(graph) };
}

describe("canvas node update adapter", () => {
  it("applies geometry, naming, opacity and copied auto-layout initialization", () => {
    const { node, figma } = fixture();
    const result = updateCanvasNodes.execute(figma, {
      updates: [
        {
          id: node.id,
          props: {
            x: 20,
            y: 30,
            width: 400,
            height: 200,
            name: "Hero",
            opacity: 0.6,
            direction: "HORIZONTAL",
            spacing: 8,
            padding: 4,
            padding_horizontal: 12,
            flow_direction: "RTL",
            align: "CENTER",
            counter_align: "STRETCH",
          },
        },
      ],
    });
    expect(result).toEqual({ updated: 1 });
    expect(node).toMatchObject({
      x: 20,
      y: 30,
      width: 400,
      height: 200,
      name: "Hero",
      opacity: 0.6,
      layoutMode: "HORIZONTAL",
      primaryAxisSizing: "HUG",
      counterAxisSizing: "HUG",
      itemSpacing: 8,
      paddingTop: 4,
      paddingBottom: 4,
      paddingLeft: 12,
      paddingRight: 12,
      layoutDirection: "RTL",
    });
  });

  it("preserves repeated-node order across text and auto-resize calls", () => {
    const { node, figma } = fixture("TEXT");
    const modesAtContent: string[] = [];
    graphSubscribe(figma.graph, node.id, modesAtContent);
    const result = updateCanvasNodes.execute(figma, {
      updates: [
        { id: node.id, props: { auto_resize: "HEIGHT" } },
        { id: node.id, props: { text: "First", font_size: 24 } },
        { id: node.id, props: { auto_resize: "NONE" } },
        { id: node.id, props: { text: "Last", font_weight: 600 } },
      ],
    });
    expect(result).toEqual({ updated: 4 });
    expect(modesAtContent).toEqual(["HEIGHT", "NONE"]);
    expect(node).toMatchObject({
      text: "Last",
      fontSize: 24,
      fontWeight: 600,
      textAutoResize: "NONE",
    });
  });

  it("accepts 100 updates as one adapter call", () => {
    const { node, figma } = fixture();
    expect(
      updateCanvasNodes.execute(figma, {
        updates: Array.from({ length: 100 }, (_, index) => ({
          id: node.id,
          props: { x: index },
        })),
      }),
    ).toEqual({ updated: 100 });
    expect(node.x).toBe(99);
  });

  it.each([
    { updates: [] },
    { updates: [{ id: "unused", props: {} }] },
    { updates: [{ id: "unused", props: { width: "400" } }] },
    { updates: [{ id: "unused", props: { font_weight: 99 } }] },
    { updates: [{ id: "unused", props: { locked: true } }] },
    { updates: [{ id: "unused", props: { direction: "GRID" } }] },
    {
      updates: Array.from({ length: 101 }, () => ({
        id: "unused",
        props: { x: 0 },
      })),
    },
  ])("refuses unsupported fields and bounds: %j", (args) => {
    const { node, figma } = fixture();
    expect(() => updateCanvasNodes.execute(figma, args)).toThrow();
    expect(node.x).toBe(0);
  });

  it("throws copied partial-result errors rather than reporting success", () => {
    const { figma } = fixture();
    expect(() =>
      updateCanvasNodes.execute(figma, {
        updates: [{ id: "missing", props: { auto_resize: "HEIGHT" } }],
      }),
    ).toThrow("could not complete");
  });
});

function graphSubscribe(graph: SceneGraph, id: string, modes: string[]) {
  graph.emitter.on("node:updated", (changedId, changes) => {
    if (changedId === id && changes.text !== undefined)
      modes.push(graph.getNode(id)!.textAutoResize);
  });
}
