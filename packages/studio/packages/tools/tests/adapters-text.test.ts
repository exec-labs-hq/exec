import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { FigmaAPI } from "@exec-studio/core/figma-api";
import { setTextStyle } from "../src/adapters/text";

function fixture(type: "TEXT" | "RECTANGLE" = "TEXT") {
  const graph = new SceneGraph();
  const node = graph.createNode(type, graph.getPages()[0].id, {
    text: "Before",
  });
  return { graph, node, figma: new FigmaAPI(graph) };
}

describe("canvas text adapter", () => {
  it("applies font, explicit weight, text metrics, alignment and color together", () => {
    const { node, figma } = fixture();
    expect(
      setTextStyle.execute(figma, {
        id: node.id,
        text: "After",
        style: {
          font: "Inter",
          size: 24,
          weight: 700,
          line_height: 32,
          letter_spacing: 1.5,
          align: "CENTER",
          color: "red",
        },
      }),
    ).toEqual({ ok: true });
    expect(node).toMatchObject({
      text: "After",
      fontFamily: "Inter",
      fontSize: 24,
      fontWeight: 700,
      lineHeight: 32,
      letterSpacing: 1.5,
      textAlignHorizontal: "CENTER",
    });
    expect(node.fills).toHaveLength(1);
    expect(node.fills[0].color).toEqual({ r: 1, g: 0, b: 0, a: 1 });
  });

  it("can clear text and restore automatic line height without changing unrelated paint", () => {
    const { node, figma } = fixture();
    node.lineHeight = 40;
    const strokes = structuredClone(node.strokes);
    setTextStyle.execute(figma, {
      id: node.id,
      text: "",
      style: { line_height: null },
    });
    expect(node.text).toBe("");
    expect(node.lineHeight).toBeNull();
    expect(node.strokes).toEqual(strokes);
  });

  it.each([
    { style: { size: "24" } },
    { style: { size: Infinity } },
    { style: { lineHeight: 32 } },
    { style: { color: "not-a-color" } },
    { style: { weight: 901 } },
    { style: { font: "界".repeat(86) } },
    { style: {} },
    {},
  ])("refuses invalid or empty style before changing text: %j", (args) => {
    const { node, figma } = fixture();
    expect(() =>
      setTextStyle.execute(figma, { id: node.id, ...args }),
    ).toThrow();
    expect(node.text).toBe("Before");
  });

  it("refuses a non-text target before changing its properties", () => {
    const { node, figma } = fixture("RECTANGLE");
    expect(() =>
      setTextStyle.execute(figma, { id: node.id, text: "After" }),
    ).toThrow();
    expect(node.text).toBe("Before");
  });
});
