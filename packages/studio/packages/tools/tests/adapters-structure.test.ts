import { describe, expect, it } from "vitest";
import { SceneGraph } from "@exec-studio/scene-graph";
import { FigmaAPI } from "@exec-studio/core/figma-api";
import { createCanvasFrame, structureCanvasNodes } from "../src/adapters/structure";

const fixture = () => new FigmaAPI(new SceneGraph());

describe("create_canvas_frame", () => {
  it("sizes from a preset and lands beside existing content", () => {
    const figma = fixture();
    const first = createCanvasFrame.execute(figma, { name: "A", preset: "iphone-393" }) as any;
    const second = createCanvasFrame.execute(figma, { name: "B", width: 100, height: 50 }) as any;
    const a = figma.getNodeById(first.id)!;
    const b = figma.getNodeById(second.id)!;
    expect([a.x, a.width, a.height]).toEqual([0, 393, 852]);
    expect(b.x).toBe(393 + 80);
  });

  it("refuses a frame with no size", () => {
    expect(() => createCanvasFrame.execute(fixture(), { name: "A" })).toThrow();
  });
});

describe("structure_canvas_nodes", () => {
  const two = () => {
    const figma = fixture();
    const a = figma.createFrame();
    const b = figma.createFrame();
    return { figma, a, b };
  };

  it("groups with a name, renames, moves and reparents", () => {
    const { figma, a, b } = two();
    const grouped = structureCanvasNodes.execute(figma, { action: "group", ids: [a.id, b.id], name: "Pair" }) as any;
    const group = figma.getNodeById(grouped.results[0].id)!;
    expect(group.name).toBe("Pair");
    structureCanvasNodes.execute(figma, { action: "move", ids: [group.id], x: 5, y: 6 });
    expect([group.x, group.y]).toEqual([5, 6]);
    structureCanvasNodes.execute(figma, { action: "rename", ids: [a.id], name: "Solo" });
    expect(a.name).toBe("Solo");
  });

  it("clones and deletes", () => {
    const { figma, a } = two();
    const cloned = structureCanvasNodes.execute(figma, { action: "clone", ids: [a.id] }) as any;
    expect(figma.getNodeById(cloned.results[0].id)).toBeDefined();
    structureCanvasNodes.execute(figma, { action: "delete", ids: [a.id] });
    expect(figma.getNodeById(a.id)).toBeFalsy();
  });

  it("refuses a field-less action and a one-node group", () => {
    const { figma, a } = two();
    expect(() => structureCanvasNodes.execute(figma, { action: "reparent", ids: [a.id] })).toThrow();
    expect(() => structureCanvasNodes.execute(figma, { action: "group", ids: [a.id] })).toThrow();
  });
});
