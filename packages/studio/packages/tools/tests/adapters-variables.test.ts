import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { FigmaAPI } from "@exec-studio/core/figma-api";
import { createCanvasVariable } from "../src/adapters/variables";

function fixture() {
  const graph = new SceneGraph();
  return { graph, figma: new FigmaAPI(graph) };
}

describe("canvas variable bootstrap adapter", () => {
  it("creates and then reuses one default collection with copied mode records", () => {
    const { graph, figma } = fixture();
    const first = createCanvasVariable.execute(figma, {
      name: "Accent",
      type: "COLOR",
      value: "red",
    });
    const second = createCanvasVariable.execute(figma, {
      name: "Gap",
      type: "FLOAT",
      value: "12",
    });
    expect(graph.variableCollections.size).toBe(1);
    const collection = [...graph.variableCollections.values()][0];
    expect(collection.name).toBe("Canvas variables");
    expect(collection.modes).toHaveLength(1);
    expect(first).toMatchObject({
      collectionId: collection.id,
      valuesByMode: { [collection.defaultModeId]: { r: 1, g: 0, b: 0, a: 1 } },
    });
    expect(second).toMatchObject({
      collectionId: collection.id,
      valuesByMode: { [collection.defaultModeId]: 12 },
    });
  });

  it("allows an explicit collection and preserves the copied default value", () => {
    const { graph, figma } = fixture();
    const collection = figma.createVariableCollection("Existing");
    const variable = createCanvasVariable.execute(figma, {
      name: "Visible",
      type: "BOOLEAN",
      collection_id: collection.id,
    });
    expect(graph.variableCollections.size).toBe(1);
    expect(variable).toMatchObject({
      collectionId: collection.id,
      valuesByMode: { [collection.defaultModeId]: false },
    });
  });

  it.each([
    { name: "Bad", type: "FLOAT", value: "NaN" },
    { name: "Bad", type: "FLOAT", value: " " },
    { name: "Bad", type: "FLOAT", value: "1e1000" },
    { name: "Bad", type: "BOOLEAN", value: "yes" },
    { name: "Bad", type: "COLOR", value: "not-a-color" },
    { name: "Bad", type: "STRING", collection_id: "missing" },
    { name: "Bad", type: "STRING", path: "/tmp/variables" },
  ])("refuses invalid values or collection before bootstrap: %j", (args) => {
    const { graph, figma } = fixture();
    expect(() => createCanvasVariable.execute(figma, args)).toThrow();
    expect(graph.variableCollections.size).toBe(0);
    expect(graph.variables.size).toBe(0);
  });

  it("requires an explicit id for ambiguous default collection names", () => {
    const { graph, figma } = fixture();
    const first = figma.createVariableCollection("Canvas variables");
    figma.createVariableCollection("Canvas variables");
    expect(() =>
      createCanvasVariable.execute(figma, { name: "Gap", type: "FLOAT" }),
    ).toThrow();
    expect(graph.variables.size).toBe(0);
    createCanvasVariable.execute(figma, {
      name: "Gap",
      type: "FLOAT",
      collection_id: first.id,
    });
    expect(graph.variables.size).toBe(1);
  });
});
